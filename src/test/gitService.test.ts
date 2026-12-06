import { after, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GitService } from '../services/GitService';

// Every test works on throwaway repositories: a "remote" (a bare repository in a
// temp folder) and one or two clones of it. Nothing leaves this computer.

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-git-'));
after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

let counter = 0;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commit(repo: string, file: string, text: string, message = `add ${file}`) {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', message);
}

function clone(remote: string, name: string): string {
  const folder = path.join(path.dirname(remote), name);
  git(path.dirname(remote), 'clone', '-q', remote, name);
  git(folder, 'config', 'user.name', 'Fer Test');
  git(folder, 'config', 'user.email', 'fer@example.invalid');
  git(folder, 'config', 'commit.gpgsign', 'false');
  return folder;
}

/** A remote with one commit on "main", and a clone of it. */
function setup() {
  const base = path.join(sandbox, `case-${++counter}`);
  fs.mkdirSync(base, { recursive: true });
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', 'remote.git');

  const seed = clone(remote, 'seed');
  git(seed, 'checkout', '-q', '-b', 'main');
  commit(seed, '.request/hello.json', '{ "name": "hello" }');
  git(seed, 'push', '-q', '-u', 'origin', 'main');

  const work = clone(remote, 'work');
  const service = new GitService(work);
  service.setOwnFolders([path.join(work, '.request'), path.join(work, '.environments')]);
  return { base, remote, seed, work, service };
}

const names = (state: { branches: { name: string }[] }) => state.branches.map(branch => branch.name);

test('a folder outside a repository has no git state', async () => {
  const folder = fs.mkdtempSync(path.join(sandbox, 'plain-'));
  const state = await new GitService(folder).readState();
  if (state.available) {
    // The temp folder itself sits inside some repository on this computer.
    assert.notEqual(path.resolve(String(state.repositoryPath)), path.resolve(folder));
    return;
  }
  assert.equal(state.reason, 'This folder is not in a git repository.');
  assert.deepEqual(state.branches, []);
});

test('a missing git program is reported, not thrown', async () => {
  const { work } = setup();
  const service = new GitService(work);
  service.setExecutable(path.join(sandbox, 'no-such-git-program'));
  const state = await service.readState();
  assert.equal(state.available, false);
  assert.match(String(state.reason), /not installed/);
  await assert.rejects(service.push('main'), /not installed/);
});

test('readState lists the branches, the current one and the repository', async () => {
  const { work, service } = setup();
  git(work, 'branch', 'feature/login');

  const state = await service.readState();
  assert.equal(state.available, true);
  assert.equal(state.repositoryName, 'work');
  assert.equal(path.resolve(String(state.repositoryPath)), path.resolve(work));
  assert.equal(state.currentBranch, 'main');
  assert.equal(state.hasRemote, true);
  assert.deepEqual(names(state), ['feature/login', 'main']);
  assert.deepEqual(state.branches.find(branch => branch.name === 'main'), {
    name: 'main', current: true, upstream: 'origin/main', ahead: 0, behind: 0, upstreamGone: undefined
  });
  assert.equal(state.branches[0].upstream, undefined);

  // It works from any folder inside the repository.
  const inner = await service.forFolder(path.join(work, '.request')).readState();
  assert.equal(path.resolve(String(inner.repositoryPath)), path.resolve(work));
});

test('ahead and behind are counted against the remote branch', async () => {
  const { seed, work, service } = setup();
  commit(work, 'mine.txt', 'mine');
  commit(seed, 'theirs-1.txt', '1');
  commit(seed, 'theirs-2.txt', '2');
  git(seed, 'push', '-q');

  let main = (await service.readState()).branches.find(branch => branch.name === 'main');
  assert.deepEqual([main?.ahead, main?.behind], [1, 0], 'what the remote has is unknown until a fetch');

  await service.fetch();
  main = (await service.readState()).branches.find(branch => branch.name === 'main');
  assert.deepEqual([main?.ahead, main?.behind], [1, 2]);
});

test('checkout switches the branch and the files', async () => {
  const { work, service } = setup();
  git(work, 'checkout', '-q', '-b', 'feature');
  commit(work, '.request/only-on-feature.json', '{}');
  git(work, 'checkout', '-q', 'main');
  assert.equal(fs.existsSync(path.join(work, '.request', 'only-on-feature.json')), false);

  await service.checkout('feature');
  assert.equal((await service.readState()).currentBranch, 'feature');
  assert.equal(fs.existsSync(path.join(work, '.request', 'only-on-feature.json')), true);

  await service.checkout('feature');
  await service.checkout('main');
  assert.equal(fs.existsSync(path.join(work, '.request', 'only-on-feature.json')), false);
});

test('checkout refuses names that are not branches', async () => {
  const { service } = setup();
  await assert.rejects(service.checkout('nope'), /There is no branch named "nope"/);
  await assert.rejects(service.checkout('--force'), /There is no branch named/);
});

test('checkout commits what is not committed yet, so the switch always works', async () => {
  const { work, service } = setup();
  const hello = path.join(work, '.request', 'hello.json');
  git(work, 'checkout', '-q', '-b', 'feature');
  commit(work, '.request/hello.json', '{ "name": "changed on feature" }', 'change hello');
  git(work, 'checkout', '-q', 'main');

  // A change git would refuse to switch with, a new file in a new folder, and a deleted file.
  commit(work, 'old.txt', 'old');
  fs.writeFileSync(hello, '{ "name": "not committed" }');
  fs.mkdirSync(path.join(work, '.request', 'new'), { recursive: true });
  fs.writeFileSync(path.join(work, '.request', 'new', 'a.json'), '{}');
  fs.writeFileSync(path.join(work, '.request', 'new', 'b.json'), '{}');
  fs.rmSync(path.join(work, 'old.txt'));

  assert.deepEqual(await service.checkout('feature'), { committed: 4, from: 'main' });
  assert.equal((await service.readState()).currentBranch, 'feature');
  assert.equal(git(work, 'status', '--porcelain'), '');
  assert.equal(fs.readFileSync(hello, 'utf8'), '{ "name": "changed on feature" }');
  assert.equal(fs.existsSync(path.join(work, '.request', 'new')), false, 'the new files stayed on main');
  assert.equal(git(work, 'log', '-1', '--format=%s', 'main'), 'Fer: changes on main before switching to feature');
  assert.equal(git(work, 'log', '-1', '--format=%an', 'main'), 'Fer Test', "the user's own git name is used");

  // Nothing to commit: no commit is made.
  const before = git(work, 'rev-parse', 'feature');
  assert.deepEqual(await service.checkout('main'), { committed: 0, from: 'feature' });
  assert.equal(git(work, 'rev-parse', 'feature'), before);
  assert.equal(fs.readFileSync(hello, 'utf8'), '{ "name": "not committed" }', 'the change is back with its branch');
  assert.equal(fs.existsSync(path.join(work, '.request', 'new', 'b.json')), true);
  assert.equal(fs.existsSync(path.join(work, 'old.txt')), false);
  assert.equal((await service.readState()).branches.find(branch => branch.name === 'main')?.ahead, 2, 'the commits can be pushed');
});

test('checkout commits also when git does not know who the user is', async () => {
  const { base, work, service } = setup();
  git(work, 'branch', 'feature');
  git(work, 'config', '--unset', 'user.name');
  git(work, 'config', '--unset', 'user.email');
  fs.writeFileSync(path.join(work, '.request', 'note.json'), '{}');

  // Hide the name and e-mail that are set for this computer.
  const emptyConfig = path.join(base, 'empty-gitconfig');
  fs.writeFileSync(emptyConfig, '');
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = emptyConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    assert.deepEqual(await service.checkout('feature'), { committed: 1, from: 'main' });
  } finally {
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.global;
    if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = saved.system;
  }
  assert.equal(git(work, 'log', '-1', '--format=%an <%ae>', 'main'), 'Fer <fer@localhost>');
  assert.equal(git(work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature');
});

test('checkout does not commit files with conflicts that were left by something outside of Fer', async () => {
  const { work, service } = setup();
  git(work, 'checkout', '-q', '-b', 'feature');
  commit(work, '.request/hello.json', '{ "name": "feature" }', 'feature change');
  git(work, 'checkout', '-q', 'main');
  commit(work, '.request/hello.json', '{ "name": "main" }', 'main change');
  assert.throws(() => git(work, 'merge', 'feature'));

  await assert.rejects(service.checkout('feature'), /conflicts that are not resolved yet/);
  assert.equal((await service.readState()).currentBranch, 'main');
  assert.equal(git(work, 'log', '-1', '--format=%s', 'main'), 'main change', 'nothing was committed');
});

test('a branch that is only on the remote is listed after a fetch and can be switched to', async () => {
  const { seed, work, service } = setup();
  git(seed, 'checkout', '-q', '-b', 'teammate');
  commit(seed, '.request/from-teammate.json', '{}');
  git(seed, 'push', '-q', '-u', 'origin', 'teammate');

  assert.deepEqual(names(await service.readState()), ['main']);
  await service.fetch();
  const state = await service.readState();
  assert.deepEqual(names(state), ['main', 'teammate']);
  assert.deepEqual(state.branches[1], { name: 'teammate', current: false, upstream: 'origin/teammate', ahead: 0, behind: 0, remoteOnly: true });
  await assert.rejects(service.pull('teammate'), /only exists on the remote/);

  await service.checkout('teammate');
  const after = await service.readState();
  assert.equal(after.currentBranch, 'teammate');
  assert.equal(after.branches.find(branch => branch.name === 'teammate')?.remoteOnly, undefined);
  assert.equal(after.branches.find(branch => branch.name === 'teammate')?.upstream, 'origin/teammate');
  assert.equal(fs.existsSync(path.join(work, '.request', 'from-teammate.json')), true);
});

test('push sends the commits of the current branch', async () => {
  const { remote, work, service } = setup();
  commit(work, 'new.txt', 'new');
  assert.equal((await service.readState()).branches[0].ahead, 1);

  await service.push('main');
  assert.equal(git(remote, 'rev-parse', 'main'), git(work, 'rev-parse', 'main'));
  assert.equal((await service.readState()).branches[0].ahead, 0);
});

test('push creates the remote branch for a new branch, also when it is not checked out', async () => {
  const { remote, work, service } = setup();
  git(work, 'checkout', '-q', '-b', 'feature');
  commit(work, 'feature.txt', 'feature');
  git(work, 'checkout', '-q', 'main');

  await service.push('feature');
  assert.equal(git(remote, 'rev-parse', 'feature'), git(work, 'rev-parse', 'feature'));
  const feature = (await service.readState()).branches.find(branch => branch.name === 'feature');
  assert.equal(feature?.upstream, 'origin/feature', 'the branch follows its remote branch from now on');
  assert.equal((await service.readState()).currentBranch, 'main');
});

test('a push the remote refuses is reported', async () => {
  const { seed, work, service } = setup();
  commit(seed, 'theirs.txt', 'theirs');
  git(seed, 'push', '-q');
  commit(work, 'mine.txt', 'mine');
  await assert.rejects(service.push('main'), /rejected|fetch first|non-fast-forward/);
});

test('pull updates the current branch', async () => {
  const { seed, work, service } = setup();
  commit(seed, '.request/new-request.json', '{}');
  git(seed, 'push', '-q');

  assert.deepEqual(await service.pull('main'), { committed: 0, current: true });
  assert.equal(fs.existsSync(path.join(work, '.request', 'new-request.json')), true);
  assert.equal(git(work, 'rev-parse', 'main'), git(seed, 'rev-parse', 'main'));
});

test('pull never merges: local commits are put on top of the remote ones', async () => {
  const { seed, work, service } = setup();
  commit(seed, 'theirs.txt', 'theirs', 'their commit');
  git(seed, 'push', '-q');
  commit(work, 'mine.txt', 'mine', 'my commit');
  // Also when the user's git is set up to merge on pull.
  git(work, 'config', 'pull.rebase', 'false');
  fs.writeFileSync(path.join(work, '.request', 'not-committed.json'), 'draft');

  assert.deepEqual(await service.pull('main'), { committed: 1, current: true });
  assert.equal(git(work, 'rev-list', '--merges', '--count', 'main'), '0', 'no merge commit');
  assert.deepEqual(git(work, 'log', '--format=%s', '-3', 'main').split('\n'), ['Fer: changes on main before pulling', 'my commit', 'their commit']);
  assert.equal(git(work, 'status', '--porcelain'), '');
  assert.equal(fs.readFileSync(path.join(work, '.request', 'not-committed.json'), 'utf8'), 'draft');
  const main = (await service.readState()).branches.find(branch => branch.name === 'main');
  assert.deepEqual([main?.ahead, main?.behind], [2, 0]);

  // And the result can be pushed as it is.
  await service.push('main');
  assert.equal(git(seed, 'ls-remote', 'origin', 'main').split(/\s/)[0], git(work, 'rev-parse', 'main'));
});

test('a pull that cannot be done is undone completely', async () => {
  const { seed, work, service } = setup();
  commit(seed, '.request/hello.json', '{ "name": "theirs" }', 'their change');
  git(seed, 'push', '-q');
  commit(work, '.request/hello.json', '{ "name": "mine" }', 'my change');
  const before = git(work, 'rev-parse', 'main');

  await assert.rejects(service.pull('main'), /was not pulled: your commits and the commits on the remote change the same lines in \.request\/hello\.json/);
  assert.equal(git(work, 'rev-parse', 'main'), before);
  assert.equal(git(work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'not stuck halfway');
  assert.equal(git(work, 'status', '--porcelain'), '');
  assert.equal(fs.readFileSync(path.join(work, '.request', 'hello.json'), 'utf8'), '{ "name": "mine" }');
  // Switching away still works afterwards.
  git(work, 'branch', 'other');
  assert.deepEqual(await service.checkout('other'), { committed: 0, from: 'main' });
});

test('pull updates a branch that is not checked out, without touching the files', async () => {
  const { seed, work, service } = setup();
  git(work, 'checkout', '-q', '-b', 'feature');
  commit(seed, 'theirs.txt', 'theirs');
  git(seed, 'push', '-q');

  await service.pull('main');
  assert.equal(git(work, 'rev-parse', 'main'), git(seed, 'rev-parse', 'main'));
  assert.equal((await service.readState()).currentBranch, 'feature');
  assert.equal(fs.existsSync(path.join(work, 'theirs.txt')), false);
});

test('pull explains what it cannot do', async () => {
  const { seed, work, service } = setup();
  git(work, 'branch', 'local-only');
  await assert.rejects(service.pull('local-only'), /has no branch on the remote to pull from/);
  git(work, 'checkout', '-q', 'local-only');
  await assert.rejects(service.pull('local-only'), /has no branch on the remote to pull from/);

  // main moved on both sides, and it is not checked out: it cannot simply move forward.
  commit(seed, 'theirs.txt', 'theirs');
  git(seed, 'push', '-q');
  git(work, 'checkout', '-q', 'main');
  commit(work, 'mine.txt', 'mine');
  git(work, 'checkout', '-q', 'local-only');
  await assert.rejects(service.pull('main'), /has commits of its own/);
});

test('a repository without a remote can switch branches but not push', async () => {
  const folder = path.join(sandbox, `solo-${++counter}`);
  fs.mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.name', 'Fer Test');
  git(folder, 'config', 'user.email', 'fer@example.invalid');
  git(folder, 'config', 'commit.gpgsign', 'false');
  const service = new GitService(folder);

  const empty = await service.readState();
  assert.equal(empty.available, true);
  assert.deepEqual([empty.currentBranch, empty.unbornBranch, empty.detached, empty.hasRemote], [undefined, 'main', false, false]);

  commit(folder, 'a.txt', 'a');
  git(folder, 'branch', 'other');
  await service.checkout('other');
  assert.equal((await service.readState()).currentBranch, 'other');
  await assert.rejects(service.push('other'), /no remote to push to/);

  git(folder, 'checkout', '-q', '--detach');
  const detached = await service.readState();
  assert.deepEqual([detached.currentBranch, detached.detached], [undefined, true]);
});
