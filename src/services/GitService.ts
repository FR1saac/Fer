import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GitBranch, GitState } from '../types';

const LOCAL_TIMEOUT_MS = 15000;
/** Pull, push and fetch talk to a server, which may be slow. */
const NETWORK_TIMEOUT_MS = 120000;

interface GitResult {
  stdout: string;
  stderr: string;
}

/** A git command that failed, with git's own explanation as the message. */
export class GitError extends Error {
  constructor(message: string, public readonly notInstalled = false) {
    super(message);
    this.name = 'GitError';
  }
}

/**
 * Branches, pull and push for the repository Fer is assigned to.
 * It runs the `git` program, so whatever sign-in git already uses keeps working.
 */
export class GitService {
  private executable = 'git';
  /** Folders with Fer's own files (the requests and the environments), as absolute paths. */
  private ownFolders: string[] = [];

  constructor(private folder: string) {}

  /** The folder whose repository is used. It may be any folder inside the repository. */
  public setFolder(folder: string) {
    this.folder = folder;
  }

  /**
   * The program to run: "git" from the PATH unless a path is given. Any program that
   * takes git's commands works (e.g. a git build installed somewhere else).
   */
  public setExecutable(executable: string | undefined) {
    this.executable = executable && executable.trim() ? executable.trim() : 'git';
  }

  /**
   * The folders Fer keeps its own files in. New files are only ever committed by Fer when
   * they are inside these folders; everywhere else it only commits changes to files that
   * are already part of the branch.
   */
  public setOwnFolders(folders: string[]) {
    this.ownFolders = folders.map(folder => path.resolve(folder));
  }

  /** The same git program, looking at another folder. */
  public forFolder(folder: string): GitService {
    const other = new GitService(folder);
    other.executable = this.executable;
    other.ownFolders = [...this.ownFolders];
    return other;
  }

  public getFolder(): string {
    return this.folder;
  }

  /** The repository, its branches and how far each is ahead of / behind its remote branch. */
  public async readState(): Promise<GitState> {
    let root: string;
    try {
      root = path.resolve((await this.git(['rev-parse', '--show-toplevel'])).stdout.trim());
    } catch (error) {
      const notInstalled = error instanceof GitError && error.notInstalled;
      return {
        available: false,
        reason: notInstalled ? 'Git is not installed, or it is not on the PATH.' : 'This folder is not in a git repository.',
        branches: [],
        hasRemote: false
      };
    }

    const [heads, remotes, remoteHeads, head] = await Promise.all([
      this.git(['for-each-ref', '--format=%(refname:lstrip=2)%09%(upstream:lstrip=2)%09%(upstream:track)%09%(HEAD)', 'refs/heads']),
      this.git(['remote']),
      this.git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/remotes']),
      // The branch HEAD points at, also when it has no commit yet. Fails when a commit is checked out.
      this.git(['symbolic-ref', '-q', 'HEAD']).catch(() => ({ stdout: '', stderr: '' }))
    ]);

    const branches: GitBranch[] = lines(heads.stdout).map(line => {
      const [name, upstream, track, marker] = line.split('\t');
      return {
        name,
        current: marker === '*',
        upstream: upstream || undefined,
        // "[ahead 1, behind 2]", "[gone]" or nothing when the branch is level.
        ahead: Number(/ahead (\d+)/.exec(track ?? '')?.[1] ?? 0),
        behind: Number(/behind (\d+)/.exec(track ?? '')?.[1] ?? 0),
        upstreamGone: /gone/.test(track ?? '') || undefined
      };
    });
    branches.sort((left, right) => left.name.localeCompare(right.name));

    const remoteNames = lines(remotes.stdout);
    // Branches that exist on a remote only: "origin/feature" -> "feature".
    const localNames = new Set(branches.map(branch => branch.name));
    const tracked = new Set(branches.map(branch => branch.upstream).filter(Boolean));
    const remoteOnly = new Map<string, GitBranch>();
    for (const ref of lines(remoteHeads.stdout)) {
      const remote = remoteNames.find(name => ref.startsWith(`${name}/`));
      const name = remote ? ref.slice(remote.length + 1) : '';
      if (!remote || !name || name === 'HEAD' || tracked.has(ref) || localNames.has(name) || remoteOnly.has(name)) {
        continue;
      }
      remoteOnly.set(name, { name, current: false, upstream: ref, ahead: 0, behind: 0, remoteOnly: true });
    }

    const current = branches.find(branch => branch.current);
    const headName = head.stdout.trim().replace(/^refs\/heads\//, '');
    return {
      available: true,
      repositoryPath: root,
      repositoryName: path.basename(root),
      currentBranch: current?.name,
      // No branch is checked out (a commit is), or the repository has no commit yet.
      detached: !current && !headName,
      unbornBranch: !current && headName ? headName : undefined,
      branches: [...branches, ...Array.from(remoteOnly.values()).sort((left, right) => left.name.localeCompare(right.name))],
      hasRemote: remoteNames.length > 0
    };
  }

  /**
   * Switches to a branch. A branch that only exists on the remote gets a local copy first.
   *
   * Changes that are not committed would stop git from switching (or would be carried
   * along to the other branch), so they are committed on the branch that is left.
   * Returns how many changed files were committed, and on which branch.
   */
  public async checkout(branchName: string): Promise<{ committed: number; from?: string }> {
    const state = await this.readState();
    const branch = this.findBranch(state, branchName);
    if (branch.current) {
      return { committed: 0 };
    }

    const from = state.currentBranch ?? state.unbornBranch;
    let committed = 0;
    // Without a branch (a commit is checked out) a new commit would belong to nothing.
    if (from) {
      committed = await this.commitChanges(`Fer: changes on ${from} before switching to ${branch.name}`, state);
    }
    const ignoredHere = await this.ignoredOwnFiles(state);
    // The "--" tells git that this is a branch, also when a file or folder has the same name.
    await this.git(branch.remoteOnly ? ['checkout', '--track', String(branch.upstream), '--'] : ['checkout', branch.name, '--']);
    await this.keepIgnored(ignoredHere, state);
    return { committed, from };
  }

  /**
   * Commits what is waiting on the current branch. Returns how many files were committed
   * (0: there was nothing to commit).
   *
   * What goes in:
   *  - every change to a file that is already part of the branch (edited, deleted, renamed),
   *    anywhere in the repository: such a change is what stops git from switching;
   *  - whatever the user staged themselves;
   *  - new files, but only inside Fer's own folders (the requests and the environments).
   *
   * What never goes in: files that git ignores, and new files outside of Fer's folders
   * (build output, notes, secrets...). Those stay where they are, as git leaves them.
   */
  private async commitChanges(message: string, state: GitState): Promise<number> {
    const changes = lines((await this.git(['status', '--porcelain', '--untracked-files=all'])).stdout);
    if (!changes.length) {
      return 0;
    }
    // "UU", "AA", "DD", "AU"...: something outside of Fer stopped halfway and left conflicts.
    // Committing them would keep the conflict marks in the files.
    if (changes.some(line => /^(U.|.U|AA|DD) /.test(line))) {
      throw new GitError('Some files have conflicts that are not resolved yet. Resolve them before switching the branch.');
    }

    // Without a path this covers the whole repository, from whatever folder git is run in.
    await this.git(['add', '--update']);
    const ownFolders = this.ownPathspecs(state);
    if (ownFolders.length) {
      await this.git(['add', '--all', '--', ...ownFolders]);
    }
    const staged = zeroSeparated((await this.git(['diff', '--cached', '--name-only', '-z'])).stdout);
    if (!staged.length) {
      return 0;
    }
    await this.git([...(await this.identityArguments()), 'commit', '-q', '-m', message]);
    return staged.length;
  }

  /** Fer's own folders as git pathspecs (only the ones that exist and are inside the repository). */
  private ownPathspecs(state: GitState): string[] {
    const root = state.repositoryPath;
    if (!root) {
      return [];
    }
    return this.ownFolders
      .filter(folder => fs.existsSync(folder))
      .map(folder => path.relative(root, folder).replace(/\\/g, '/'))
      .filter(relative => relative && !relative.startsWith('..') && !path.isAbsolute(relative))
      .map(relative => `:(top,literal)${relative}`);
  }

  /** Files in Fer's folders that the current branch tells git to ignore (paths from the repository root). */
  private async ignoredOwnFiles(state: GitState): Promise<string[]> {
    const ownFolders = this.ownPathspecs(state);
    if (!ownFolders.length) {
      return [];
    }
    return zeroSeparated((await this.git(['ls-files', '--others', '--ignored', '--exclude-standard', '--full-name', '-z', '--', ...ownFolders])).stdout);
  }

  /**
   * A file that one branch ignores (an environment with passwords, say) is still in the
   * folder after switching to a branch that does not ignore it, and there it would look
   * like a new file of Fer's. So that Fer never commits it on that branch, it is added to
   * the repository's own ignore list (.git/info/exclude), which belongs to this computer
   * and is not part of any branch.
   */
  private async keepIgnored(ignoredBefore: string[], state: GitState): Promise<void> {
    if (!ignoredBefore.length) {
      return;
    }
    const ownFolders = this.ownPathspecs(state);
    if (!ownFolders.length) {
      return;
    }
    const wasIgnored = new Set(ignoredBefore);
    const exposed = zeroSeparated((await this.git(['ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ...ownFolders])).stdout)
      .filter(file => wasIgnored.has(file));
    if (!exposed.length) {
      return;
    }

    const excludeFile = path.resolve(this.folder, (await this.git(['rev-parse', '--git-path', 'info/exclude'])).stdout.trim());
    const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
    const known = new Set(lines(existing));
    const patterns = exposed.map(excludePattern).filter(pattern => !known.has(pattern));
    if (!patterns.length) {
      return;
    }
    const heading = '# Added by Fer: ignored on another branch, so Fer does not commit them here either.';
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    fs.writeFileSync(
      excludeFile,
      existing + (existing && !existing.endsWith('\n') ? '\n' : '') + (known.has(heading) ? '' : `${heading}\n`) + patterns.join('\n') + '\n'
    );
  }

  /** A name for the commit when git was never told who the user is. */
  private async identityArguments(): Promise<string[]> {
    const configured = (key: string) => this.git(['config', key]).then(result => !!result.stdout.trim(), () => false);
    const [name, email] = await Promise.all([configured('user.name'), configured('user.email')]);
    return [
      ...(name ? [] : ['-c', 'user.name=Fer']),
      ...(email ? [] : ['-c', 'user.email=fer@localhost'])
    ];
  }

  /** Gets what is new on the remotes, so the list shows new branches and what there is to pull. */
  public async fetch(): Promise<void> {
    await this.git(['fetch', '--all', '--prune'], NETWORK_TIMEOUT_MS);
  }

  /** Brings a branch up to date with its remote branch. */
  public async pull(branchName: string): Promise<{ committed: number; current: boolean }> {
    const branch = await this.requireBranch(branchName);
    if (branch.remoteOnly) {
      throw new GitError(`"${branch.name}" only exists on the remote. Click it to switch to it.`);
    }
    if (branch.current) {
      if (!branch.upstream || branch.upstreamGone) {
        throw new GitError(`"${branch.name}" has no branch on the remote to pull from. Push it first.`);
      }
      return { committed: await this.pullCurrent(branch.name), current: true };
    }

    // A branch that is not checked out can only move forward to the remote's commits.
    const target = await this.upstreamOf(branch.name);
    if (!target) {
      throw new GitError(`"${branch.name}" has no branch on the remote to pull from. Push it first.`);
    }
    try {
      await this.git(['fetch', target.remote, `${target.ref}:refs/heads/${branch.name}`], NETWORK_TIMEOUT_MS);
    } catch (error: any) {
      if (/non-fast-forward|rejected/.test(String(error?.message))) {
        throw new GitError(`"${branch.name}" has commits of its own that the remote does not have. Switch to it and pull there.`);
      }
      throw error;
    }
    return { committed: 0, current: false };
  }

  /**
   * Pulls the branch that is checked out. Fer never merges: when both sides have new
   * commits, the local ones are put on top of the remote's (a rebase), so the history
   * stays one line. Changes that are not committed are committed first, like when
   * switching the branch. Returns how many changed files that were.
   *
   * When a local commit and a remote commit change the same lines, the pull is undone
   * and the branch is left as it was.
   */
  private async pullCurrent(branchName: string): Promise<number> {
    const committed = await this.commitChanges(`Fer: changes on ${branchName} before pulling`, await this.readState());
    try {
      await this.git([...(await this.identityArguments()), 'pull', '--rebase'], NETWORK_TIMEOUT_MS);
      return committed;
    } catch (error) {
      if (!(await this.isRebasing())) {
        throw error;
      }
      const files = lines((await this.git(['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '', stderr: '' }))).stdout);
      await this.git(['rebase', '--abort']);
      throw new GitError(
        `"${branchName}" was not pulled: your commits and the commits on the remote change the same lines`
        + `${files.length ? ` in ${files.join(', ')}` : ''}. The branch was left as it was`
        + (committed ? `; your ${committed} changed file${committed === 1 ? ' was' : 's were'} committed on it.` : '.')
      );
    }
  }

  /** True while a rebase has stopped halfway. */
  private async isRebasing(): Promise<boolean> {
    for (const name of ['rebase-merge', 'rebase-apply']) {
      const folder = (await this.git(['rev-parse', '--git-path', name]).catch(() => ({ stdout: '', stderr: '' }))).stdout.trim();
      if (folder && fs.existsSync(path.resolve(this.folder, folder))) {
        return true;
      }
    }
    return false;
  }

  /** Sends the commits of a branch to its remote branch (creating that one when needed). */
  public async push(branchName: string): Promise<void> {
    const branch = await this.requireBranch(branchName);
    if (branch.remoteOnly) {
      throw new GitError(`"${branch.name}" only exists on the remote. Click it to switch to it.`);
    }

    const target = await this.upstreamOf(branch.name);
    if (target) {
      await this.git(['push', target.remote, `refs/heads/${branch.name}:${target.ref}`], NETWORK_TIMEOUT_MS);
      return;
    }

    const remoteNames = lines((await this.git(['remote'])).stdout);
    const remote = remoteNames.includes('origin') ? 'origin' : remoteNames[0];
    if (!remote) {
      throw new GitError('This repository has no remote to push to.');
    }
    await this.git(['push', '--set-upstream', remote, `refs/heads/${branch.name}:refs/heads/${branch.name}`], NETWORK_TIMEOUT_MS);
  }

  // ------------------------------------------------------------- helpers --

  /** Only names from the branch list are ever handed to git. */
  private async requireBranch(name: string): Promise<GitBranch> {
    return this.findBranch(await this.readState(), name);
  }

  private findBranch(state: GitState, name: string): GitBranch {
    if (!state.available) {
      throw new GitError(state.reason ?? 'No git repository.');
    }
    const branch = state.branches.find(candidate => candidate.name === name);
    if (!branch) {
      throw new GitError(`There is no branch named "${name}".`);
    }
    return branch;
  }

  /** The remote and the full ref a branch follows, e.g. { remote: "origin", ref: "refs/heads/main" }. */
  private async upstreamOf(branchName: string): Promise<{ remote: string; ref: string } | undefined> {
    const output = (await this.git(['for-each-ref', '--format=%(upstream:remotename)%09%(upstream:remoteref)', `refs/heads/${branchName}`])).stdout;
    const [remote, ref] = (lines(output)[0] ?? '').split('\t');
    return remote && ref ? { remote, ref } : undefined;
  }

  private git(args: string[], timeoutMs = LOCAL_TIMEOUT_MS): Promise<GitResult> {
    return new Promise((resolve, reject) => {
      execFile(this.executable, args, {
        cwd: this.folder,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          // There is no terminal to answer a question in: fail instead of waiting forever.
          GIT_TERMINAL_PROMPT: '0',
          GIT_EDITOR: 'true',
          GIT_SEQUENCE_EDITOR: 'true',
          LC_ALL: 'C'
        }
      }, (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr });
          return;
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new GitError('Git is not installed, or it is not on the PATH.', true));
          return;
        }
        if (error.killed) {
          reject(new GitError(`git ${args[0]} took too long and was stopped.`));
          return;
        }
        reject(new GitError(describeFailure(stderr, stdout) || error.message));
      });
    });
  }
}

/** The entries of a list git printed with -z (file names exactly as they are). */
function zeroSeparated(text: string): string[] {
  return text.split('\0').filter(Boolean);
}

/** A line for an ignore file that matches exactly this file (path from the repository root). */
function excludePattern(file: string): string {
  return '/' + file.replace(/[\\*?[\]]/g, character => `\\${character}`).replace(/ $/, '\\ ');
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
}

/** Git's explanation of a failure, without its "hint:" lines. */
function describeFailure(stderr: string, stdout: string): string {
  const text = (stderr.trim() || stdout.trim());
  return lines(text)
    .filter(line => !/^hint:/i.test(line))
    .map(line => line.replace(/^(error|fatal):\s*/i, ''))
    .join('\n')
    .trim();
}
