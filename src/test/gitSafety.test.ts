import { after, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GitService } from '../services/GitService';

// Safety scenarios for the git actions: after each action, every branch (here and on
// the remote) and every file is compared with how it was before, so that anything that
// ended up in the wrong place, or changed without a reason, makes the test fail.
//
// Everything happens in throwaway repositories; the "remote" is a folder on this computer.

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-git-safety-'));
after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

let counter = 0;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\r?\n$/, '');
}

function write(repo: string, file: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
}

function commit(repo: string, file: string, content: string | Buffer, message = `change ${file}`) {
  write(repo, file, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

function identify(repo: string, autocrlf: string) {
  git(repo, 'config', 'user.name', 'Fer Test');
  git(repo, 'config', 'user.email', 'fer@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.autocrlf', autocrlf);
}

interface Options {
  /** Line ending conversion of the repositories ("false": files are kept byte for byte). */
  autocrlf?: string;
  /** Name of the folder everything is created in. */
  folderName?: string;
}

/**
 * A remote with the branches main, feature and other, and two clones of it: "work"
 * (where Fer runs) and "mate" (a teammate, to put new commits on the remote).
 */
function setup(options: Options = {}) {
  const autocrlf = options.autocrlf ?? 'false';
  const base = path.join(sandbox, options.folderName ?? `case-${++counter}`);
  fs.mkdirSync(base, { recursive: true });
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', 'remote.git');

  const mate = path.join(base, 'mate');
  git(base, 'clone', '-q', '-c', `core.autocrlf=${autocrlf}`, remote, 'mate');
  identify(mate, autocrlf);
  git(mate, 'checkout', '-q', '-b', 'main');
  commit(mate, '.request/users/list.json', '{\n  "name": "list"\n}\n', 'first');
  write(mate, '.request/users/get.json', '{\n  "name": "get"\n}\n');
  write(mate, '.environments/dev.json', '{\n  "values": {}\n}\n');
  write(mate, 'src/app.js', 'console.log(1);\n');
  git(mate, 'add', '-A');
  git(mate, 'commit', '-q', '-m', 'more');
  git(mate, 'push', '-q', '-u', 'origin', 'main');
  git(mate, 'checkout', '-q', '-b', 'feature');
  commit(mate, '.request/payments/pay.json', '{\n  "name": "pay"\n}\n', 'payments');
  commit(mate, '.request/users/list.json', '{\n  "name": "list",\n  "on": "feature"\n}\n', 'list on feature');
  git(mate, 'push', '-q', '-u', 'origin', 'feature');
  git(mate, 'checkout', '-q', 'main');
  git(mate, 'checkout', '-q', '-b', 'other');
  commit(mate, 'other.txt', 'other\n', 'other');
  git(mate, 'push', '-q', '-u', 'origin', 'other');
  git(mate, 'checkout', '-q', 'main');

  const work = path.join(base, 'work');
  git(base, 'clone', '-q', '-c', `core.autocrlf=${autocrlf}`, remote, 'work');
  identify(work, autocrlf);
  git(work, 'branch', '-q', '--track', 'feature', 'origin/feature');
  git(work, 'branch', '-q', '--track', 'other', 'origin/other');
  return { base, remote, mate, work, service: serviceFor(work) };
}

/** Fer looking at a folder that holds its requests and environments. */
function serviceFor(folder: string): GitService {
  const service = new GitService(folder);
  service.setOwnFolders([path.join(folder, '.request'), path.join(folder, '.environments')]);
  return service;
}

/** Every ref of a repository with the commit it points at. */
function refs(repo: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of git(repo, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter(Boolean)) {
    const [name, hash] = line.split(' ');
    // "origin/HEAD" is only a pointer to origin's main branch, not a branch of its own.
    if (!name.endsWith('/HEAD')) {
      result[name] = hash;
    }
  }
  return result;
}

/** Names of the refs that differ between two snapshots (added, removed or moved). */
function changedRefs(before: Record<string, string>, afterwards: Record<string, string>): string[] {
  return Array.from(new Set([...Object.keys(before), ...Object.keys(afterwards)]))
    .filter(name => before[name] !== afterwards[name])
    .sort();
}

/** Every file of the working folder (not .git) with a hash of its bytes. */
function files(repo: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.name === '.git') continue;
      if (entry.isDirectory()) walk(full);
      else result[path.relative(repo, full).replace(/\\/g, '/')] = createHash('sha1').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(repo);
  return result;
}

/** Files of a commit: "path" -> blob id. */
function tree(repo: string, rev: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of git(repo, '-c', 'core.quotepath=false', 'ls-tree', '-r', rev).split('\n').filter(Boolean)) {
    const [meta, file] = line.split('\t');
    result[file] = meta.split(' ')[2];
  }
  return result;
}

const head = (repo: string) => git(repo, 'symbolic-ref', '-q', 'HEAD').replace(/^refs\/heads\//, '');
const status = (repo: string) => git(repo, '-c', 'core.quotepath=false', 'status', '--porcelain', '--untracked-files=all');
const changedIn = (repo: string, rev: string) => git(repo, '-c', 'core.quotepath=false', 'show', '--name-status', '--format=', rev).split('\n').filter(Boolean).sort();

// ============================================================ switching ====

test('switch: the commit lands on the branch that is left, and nothing else moves', async () => {
  const { remote, work, service } = setup();
  write(work, '.request/users/list.json', '{\n  "name": "list",\n  "edited": true\n}\n');
  write(work, '.request/users/new.json', '{\n  "name": "new"\n}\n');
  fs.rmSync(path.join(work, '.request', 'users', 'get.json'));
  write(work, 'src/app.js', 'console.log(2);\n');

  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  const featureTree = tree(work, 'feature');

  assert.deepEqual(await service.checkout('feature'), { committed: 4, from: 'main' });

  assert.equal(head(work), 'feature');
  assert.deepEqual(changedRefs(localBefore, refs(work)), ['refs/heads/main'], 'only main got a commit');
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), [], 'nothing is pushed by a switch');
  assert.equal(git(work, 'rev-list', '--count', `${localBefore['refs/heads/main']}..main`), '1', 'exactly one commit');
  assert.deepEqual(changedIn(work, 'main'), ['A\t.request/users/new.json', 'D\t.request/users/get.json', 'M\t.request/users/list.json', 'M\tsrc/app.js']);
  assert.deepEqual(tree(work, 'feature'), featureTree, 'the branch that is switched to is untouched');
  assert.equal(status(work), '', 'and it starts clean: nothing of main is waiting to be committed on it');
  assert.deepEqual(Object.keys(files(work)).sort(), Object.keys(featureTree).sort(), 'the folder holds exactly the files of feature');
  assert.equal(fs.readFileSync(path.join(work, '.request', 'users', 'list.json'), 'utf8'), '{\n  "name": "list",\n  "on": "feature"\n}\n');
});

test('switch: going away and coming back gives every file back, byte for byte', async () => {
  const { work, service } = setup();
  write(work, '.request/users/list.json', '{\r\n  "name": "list",\r\n\t"tabs and CRLF": true\r\n}\r\n');
  write(work, '.request/with space/שלום request.json', '{ "name": "שלום" }');
  write(work, '.request/empty.json', '');
  write(work, '.request/assets/logo.bin', Buffer.from([0, 1, 2, 255, 254, 13, 10, 0, 10, 13]));
  write(work, '.request/no-newline-at-end.txt', 'last line');
  write(work, '.request/deep/a/b/c/d/file.txt', 'deep\n');
  write(work, 'src/app.js', 'console.log("edited");');
  const before = files(work);

  await service.checkout('feature');
  assert.equal(status(work), '');
  assert.equal(fs.existsSync(path.join(work, '.request', 'assets')), false);
  await service.checkout('other');
  await service.checkout('main');

  assert.deepEqual(files(work), before);
  assert.equal(status(work), '');
});

test('switch: with line ending conversion on (the Windows default) nothing is lost and nothing shows as changed', async () => {
  const { work, service } = setup({ autocrlf: 'true' });
  const text = (file: string) => fs.readFileSync(path.join(work, file), 'utf8').replace(/\r\n/g, '\n');
  // Fer writes its files with "\n"; git may hand them back with "\r\n".
  write(work, '.request/users/list.json', '{\n  "name": "list",\n  "edited": true\n}\n');
  write(work, '.request/users/new.json', '{\n  "name": "new"\n}\n');
  const binary = Buffer.from([0, 13, 10, 255, 10]);
  write(work, '.request/logo.bin', binary);

  await service.checkout('feature');
  assert.equal(status(work), '');
  await service.checkout('main');
  assert.equal(status(work), '', 'nothing looks modified after the round trip');
  assert.equal(text('.request/users/list.json'), '{\n  "name": "list",\n  "edited": true\n}\n');
  assert.equal(text('.request/users/new.json'), '{\n  "name": "new"\n}\n');
  assert.deepEqual(fs.readFileSync(path.join(work, '.request', 'logo.bin')), binary, 'binary files are never converted');
  assert.equal(JSON.parse(text('.request/users/list.json')).edited, true);
});

test('switch: ignored files are never committed and stay where they are', async () => {
  const { work, service } = setup();
  commit(work, '.gitignore', '.environments/local.json\n*.log\nsecrets/\n', 'ignore');
  write(work, '.environments/local.json', '{ "values": { "token": "SECRET" } }');
  write(work, 'debug.log', 'log');
  write(work, 'secrets/key.txt', 'KEY');
  write(work, '.request/users/list.json', '{ "edited": true }');

  assert.deepEqual(await service.checkout('feature'), { committed: 1, from: 'main' });
  const committed = Object.keys(tree(work, 'main'));
  for (const ignored of ['.environments/local.json', 'debug.log', 'secrets/key.txt']) {
    assert.ok(!committed.includes(ignored), `${ignored} was not committed`);
    assert.equal(fs.existsSync(path.join(work, ignored)), true, `${ignored} is still on disk`);
  }
  assert.equal(git(work, 'log', '--all', '-S', 'SECRET', '--format=%H'), '', 'the secret is in no commit');
  assert.equal(fs.readFileSync(path.join(work, '.environments', 'local.json'), 'utf8'), '{ "values": { "token": "SECRET" } }');
  // feature has no ignore list of its own. Coming back from it must not commit them there.
  write(work, '.request/payments/pay.json', '{ "edited on": "feature" }');
  assert.deepEqual(await service.checkout('main'), { committed: 1, from: 'feature' });
  assert.deepEqual(changedIn(work, 'feature'), ['M\t.request/payments/pay.json']);
  for (const round of [1, 2, 3]) {
    await service.checkout('other');
    await service.checkout('feature');
    await service.checkout('main');
    assert.equal(status(work), '', `round ${round}`);
  }
  const everCommitted = git(work, '-c', 'core.quotepath=false', 'log', '--all', '--name-only', '--format=').split('\n');
  for (const ignored of ['.environments/local.json', 'debug.log', 'secrets/key.txt']) {
    assert.ok(!everCommitted.includes(ignored), `${ignored} is in no commit of any branch`);
  }
  assert.equal(git(work, 'log', '--all', '-S', 'SECRET', '--format=%H'), '');
  assert.equal(git(work, 'log', '--all', '-S', 'KEY', '--format=%H'), '');
  assert.equal(fs.readFileSync(path.join(work, 'secrets', 'key.txt'), 'utf8'), 'KEY');
  assert.equal(fs.readFileSync(path.join(work, '.environments', 'local.json'), 'utf8'), '{ "values": { "token": "SECRET" } }');
  assert.equal(fs.readFileSync(path.join(work, 'debug.log'), 'utf8'), 'log');
  const exclude = fs.readFileSync(path.join(work, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter(line => line === '/.environments/local.json').length, 1, 'remembered once, not once per switch');
});

test('switch: a new file that also exists on the other branch keeps both versions apart', async () => {
  const { work, service } = setup();
  // Not committed here, committed with other content on feature: git alone would refuse.
  write(work, '.request/payments/pay.json', '{ "name": "my own pay" }');
  const featureBefore = git(work, 'rev-parse', 'feature');

  await service.checkout('feature');
  assert.equal(fs.readFileSync(path.join(work, '.request', 'payments', 'pay.json'), 'utf8'), '{\n  "name": "pay"\n}\n');
  assert.equal(git(work, 'rev-parse', 'feature'), featureBefore);
  assert.equal(git(work, 'show', 'main:.request/payments/pay.json'), '{ "name": "my own pay" }');
  await service.checkout('main');
  assert.equal(fs.readFileSync(path.join(work, '.request', 'payments', 'pay.json'), 'utf8'), '{ "name": "my own pay" }');
});

test('switch: staged, partly staged, renamed and deleted changes all go into the one commit', async () => {
  const { work, service } = setup();
  write(work, 'staged.txt', 'staged');
  git(work, 'add', 'staged.txt');
  write(work, 'src/app.js', 'console.log("staged part");\n');
  git(work, 'add', 'src/app.js');
  write(work, 'src/app.js', 'console.log("staged part");\nconsole.log("not staged part");\n');
  git(work, 'mv', '.request/users/get.json', '.request/users/fetch.json');
  git(work, 'rm', '-q', '.environments/dev.json');
  const mainBefore = git(work, 'rev-parse', 'main');

  await service.checkout('other');
  assert.equal(git(work, 'rev-list', '--count', `${mainBefore}..main`), '1');
  assert.equal(git(work, 'show', 'main:src/app.js'), 'console.log("staged part");\nconsole.log("not staged part");');
  assert.equal(git(work, 'show', 'main:staged.txt'), 'staged');
  const names = Object.keys(tree(work, 'main'));
  assert.ok(names.includes('.request/users/fetch.json') && !names.includes('.request/users/get.json') && !names.includes('.environments/dev.json'));
  assert.equal(status(work), '');
});

test('switch: a clean folder makes no commit at all', async () => {
  const { remote, work, service } = setup();
  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  for (const branch of ['feature', 'other', 'main', 'feature', 'main']) {
    assert.equal((await service.checkout(branch)).committed, 0);
  }
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
});

test('switch: a branch named like a folder, a file or a tag is still treated as a branch', async () => {
  const { work, service } = setup();
  // "src" and ".request" are folders, "other.txt" will be a file, "v1" is also a tag on an old commit.
  git(work, 'branch', 'src');
  git(work, 'tag', 'v1', 'HEAD~1');
  git(work, 'branch', 'v1');
  git(work, 'checkout', '-q', 'other');
  git(work, 'branch', 'other.txt');
  git(work, 'checkout', '-q', 'main');
  commit(work, 'only-on-main.txt', 'main', 'main moves on');

  await service.checkout('src');
  assert.equal(head(work), 'src');
  assert.equal(fs.existsSync(path.join(work, 'only-on-main.txt')), false);
  assert.equal(fs.existsSync(path.join(work, 'src', 'app.js')), true, 'the folder with the same name is untouched');

  await service.checkout('v1');
  assert.equal(head(work), 'v1', 'on the branch, not on the tag');
  assert.equal(git(work, 'rev-parse', 'HEAD'), git(work, 'rev-parse', 'refs/heads/v1'));
  assert.notEqual(git(work, 'rev-parse', 'HEAD'), git(work, 'rev-parse', 'refs/tags/v1'));

  await service.checkout('other.txt');
  assert.equal(head(work), 'other.txt');
  assert.equal(fs.readFileSync(path.join(work, 'other.txt'), 'utf8'), 'other\n');

  const state = await service.readState();
  assert.deepEqual(state.branches.map(branch => branch.name), ['feature', 'main', 'other', 'other.txt', 'src', 'v1']);
  assert.equal(state.currentBranch, 'other.txt');
});

test('switch: branch names with slashes, dots, dashes and other alphabets', async () => {
  const { work, service } = setup();
  const namesToTry = ['feat/api/v2.1-beta', 'fix_#123', 'ענף-בעברית', 'release/2026.12'];
  for (const name of namesToTry) {
    git(work, 'branch', name);
  }
  for (const name of namesToTry) {
    write(work, 'src/app.js', `// before ${name}\n`);
    const from = head(work);
    assert.deepEqual(await service.checkout(name), { committed: 1, from });
    assert.equal(head(work), name);
    assert.equal(git(work, 'log', '-1', '--format=%s', from), `Fer: changes on ${from} before switching to ${name}`);
  }
  const listed = (await service.readState()).branches.map(branch => branch.name);
  assert.ok(namesToTry.every(name => listed.includes(name)));
});

test('switch: to a branch that is only on the remote, with changes waiting', async () => {
  const { remote, mate, work, service } = setup();
  git(mate, 'checkout', '-q', '-b', 'hotfix');
  commit(mate, 'hotfix.txt', 'hotfix\n', 'hotfix');
  git(mate, 'push', '-q', '-u', 'origin', 'hotfix');
  await service.fetch();
  write(work, '.request/mine.json', 'mine');
  const localBefore = refs(work);
  const remoteBefore = refs(remote);

  assert.deepEqual(await service.checkout('hotfix'), { committed: 1, from: 'main' });
  assert.deepEqual(changedRefs(localBefore, refs(work)), ['refs/heads/hotfix', 'refs/heads/main']);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.equal(git(work, 'rev-parse', 'hotfix'), remoteBefore['refs/heads/hotfix'], 'the new branch is exactly the remote one');
  assert.equal(fs.existsSync(path.join(work, '.request', 'mine.json')), false, 'the change stayed on main');
  assert.equal(git(work, 'show', 'main:.request/mine.json'), 'mine');
  assert.equal((await service.readState()).branches.find(branch => branch.name === 'hotfix')?.upstream, 'origin/hotfix');
});

test('switch: with no branch checked out nothing is committed and no change is lost', async () => {
  const { remote, work, service } = setup();
  git(work, 'checkout', '-q', '--detach');
  write(work, 'mine.txt', 'mine');
  write(work, 'src/app.js', 'console.log("edited");\n');
  const localBefore = refs(work);

  // A commit made here would belong to no branch, so Fer makes none; git carries the changes along.
  const result = await service.checkout('other').then(value => value, error => error);
  assert.deepEqual(changedRefs(localBefore, refs(work)), [], 'no commit anywhere');
  assert.deepEqual(changedRefs(refs(remote), refs(remote)), []);
  assert.equal(fs.readFileSync(path.join(work, 'mine.txt'), 'utf8'), 'mine');
  assert.equal(fs.readFileSync(path.join(work, 'src', 'app.js'), 'utf8'), 'console.log("edited");\n');
  if (!(result instanceof Error)) {
    assert.deepEqual(result, { committed: 0, from: undefined });
    assert.equal(head(work), 'other');
  }
});

test('switch: a repository that has no commit yet', async () => {
  const { base, remote } = setup();
  const fresh = path.join(base, 'fresh');
  fs.mkdirSync(fresh);
  git(fresh, 'init', '-q', '-b', 'scratch');
  identify(fresh, 'false');
  git(fresh, 'remote', 'add', 'origin', remote);
  const service = serviceFor(fresh);
  await service.fetch();
  write(fresh, '.request/idea.json', 'idea');

  assert.deepEqual(await service.checkout('main'), { committed: 1, from: 'scratch' });
  assert.equal(head(fresh), 'main');
  assert.equal(git(fresh, 'rev-parse', 'main'), git(remote, 'rev-parse', 'main'));
  assert.deepEqual(Object.keys(tree(fresh, 'scratch')), ['.request/idea.json']);
  assert.equal(fs.existsSync(path.join(fresh, '.request', 'idea.json')), false);
});

test('switch: when git is busy (a lock file) nothing changes, and it works afterwards', async () => {
  const { work, service } = setup();
  write(work, 'src/app.js', 'console.log("mine");\n');
  const lock = path.join(work, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  const localBefore = refs(work);
  const filesBefore = files(work);

  await assert.rejects(service.checkout('feature'), /index\.lock/);
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);
  assert.deepEqual(files(work), filesBefore);
  assert.equal(head(work), 'main');

  fs.rmSync(lock);
  assert.deepEqual(await service.checkout('feature'), { committed: 1, from: 'main' });
});

test('switch: when a commit hook refuses the commit, the switch does not happen and no change is lost', async () => {
  const { work, service } = setup();
  const hook = path.join(work, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho "the team hook says no" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  write(work, 'mine.txt', 'mine');
  write(work, 'src/app.js', 'console.log("edited");\n');
  const localBefore = refs(work);
  const filesBefore = files(work);

  await assert.rejects(service.checkout('feature'), /the team hook says no/);
  assert.deepEqual(changedRefs(localBefore, refs(work)), [], 'no commit was made behind the back of the hook');
  assert.equal(head(work), 'main');
  assert.deepEqual(files(work), filesBefore);
});

test('switch: a folder with spaces and other alphabets in its path', async () => {
  const { work, remote, service } = setup({ folderName: 'my projects (ניסוי) & more' });
  const state = await service.readState();
  assert.equal(path.resolve(String(state.repositoryPath)), path.resolve(work));
  write(work, '.request/שלום.json', 'mine');
  assert.deepEqual(await service.checkout('feature'), { committed: 1, from: 'main' });
  await service.push('main');
  assert.equal(git(remote, 'rev-parse', 'main'), git(work, 'rev-parse', 'main'));
  await service.checkout('main');
  assert.deepEqual(await service.pull('main'), { committed: 0, current: true });
});

test('switch: an unknown or made-up branch name never reaches git', async () => {
  const { remote, work, service } = setup();
  write(work, 'mine.txt', 'mine');
  const localBefore = refs(work);
  const filesBefore = files(work);
  for (const name of ['', 'nope', '--force', '-f', 'main --', 'origin/feature', 'HEAD', 'HEAD~1', 'refs/heads/feature', '../x', 'feature;rm -rf .']) {
    await assert.rejects(service.checkout(name), /There is no branch named/, name);
    await assert.rejects(service.pull(name), /There is no branch named/, name);
    await assert.rejects(service.push(name), /There is no branch named/, name);
  }
  assert.deepEqual(changedRefs(localBefore, refs(work)), [], 'a refused name commits nothing');
  assert.deepEqual(changedRefs(refs(remote), refs(remote)), []);
  assert.deepEqual(files(work), filesBefore);
  assert.equal(head(work), 'main');
});

test('switch: only one of name and e-mail is known to git', async () => {
  const { base, work, service } = setup();
  git(work, 'config', '--unset', 'user.email');
  const emptyConfig = path.join(base, 'empty-gitconfig');
  fs.writeFileSync(emptyConfig, '');
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = emptyConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    write(work, 'src/app.js', 'console.log("mine");\n');
    await service.checkout('feature');
  } finally {
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.global;
    if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = saved.system;
  }
  assert.equal(git(work, 'log', '-1', '--format=%an <%ae>', 'main'), 'Fer Test <fer@localhost>', 'the name that is known is kept');
});

// ================================================================= push ====

test('push: sends one branch, commits nothing, and leaves files that are not committed alone', async () => {
  const { remote, work, service } = setup();
  commit(work, 'done.txt', 'done', 'done');
  write(work, 'draft.txt', 'draft');
  write(work, 'src/app.js', 'console.log("draft");\n');
  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  const filesBefore = files(work);
  const statusBefore = status(work);

  await service.push('main');
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), ['refs/heads/main'], 'only main moved on the remote');
  assert.equal(git(remote, 'rev-parse', 'main'), localBefore['refs/heads/main']);
  assert.deepEqual(changedRefs(localBefore, refs(work)), ['refs/remotes/origin/main'], 'no local branch moved');
  assert.deepEqual(files(work), filesBefore);
  assert.equal(status(work), statusBefore, 'the drafts are still drafts');
  assert.equal(git(remote, 'log', '--all', '-S', 'draft', '--format=%H'), '', 'no draft reached the remote');
});

test('push: a branch that is not checked out goes to its own remote branch', async () => {
  const { remote, work, service } = setup();
  git(work, 'checkout', '-q', 'feature');
  commit(work, 'feature-2.txt', 'f2', 'feature 2');
  git(work, 'checkout', '-q', 'main');
  commit(work, 'main-2.txt', 'm2', 'main 2');
  const remoteBefore = refs(remote);
  const filesBefore = files(work);

  await service.push('feature');
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), ['refs/heads/feature']);
  assert.equal(git(remote, 'rev-parse', 'feature'), git(work, 'rev-parse', 'feature'));
  assert.equal(git(remote, 'rev-parse', 'main'), remoteBefore['refs/heads/main'], 'the commit on main was not sent along');
  assert.equal(head(work), 'main');
  assert.deepEqual(files(work), filesBefore);
});

test('push: a branch that follows a remote branch with another name goes there, and makes no new branch', async () => {
  const { remote, work, service } = setup();
  git(work, 'checkout', '-q', '-b', 'my-feature', '--track', 'origin/feature');
  commit(work, 'more.txt', 'more', 'more');
  const remoteBefore = refs(remote);

  await service.push('my-feature');
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), ['refs/heads/feature']);
  assert.equal(refs(remote)['refs/heads/my-feature'], undefined);
  assert.equal(git(remote, 'rev-parse', 'feature'), git(work, 'rev-parse', 'my-feature'));
});

test('push: with two remotes each branch goes to the remote it follows; a new branch goes to origin', async () => {
  const { base, remote, work, service } = setup();
  const backup = path.join(base, 'backup.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', 'backup.git');
  git(work, 'remote', 'add', 'backup', backup);
  git(work, 'push', '-q', 'backup', 'main:archive');
  git(work, 'checkout', '-q', '-b', 'archive', '--track', 'backup/archive');
  commit(work, 'archived.txt', 'a', 'archived');
  git(work, 'checkout', '-q', '-b', 'brand-new');
  commit(work, 'new.txt', 'n', 'new');
  const originBefore = refs(remote);
  const backupBefore = refs(backup);

  await service.push('archive');
  assert.deepEqual(changedRefs(backupBefore, refs(backup)), ['refs/heads/archive']);
  assert.deepEqual(changedRefs(originBefore, refs(remote)), [], 'origin got nothing');

  await service.push('brand-new');
  assert.deepEqual(changedRefs(originBefore, refs(remote)), ['refs/heads/brand-new']);
  assert.deepEqual(changedRefs(backupBefore, refs(backup)), ['refs/heads/archive'], 'backup got nothing more');
});

test('push: never overwrites what is on the remote', async () => {
  const { remote, mate, work, service } = setup();
  // The remote moved on.
  commit(mate, 'theirs.txt', 'theirs', 'theirs');
  git(mate, 'push', '-q');
  commit(work, 'mine.txt', 'mine', 'mine');
  let remoteBefore = refs(remote);
  let localBefore = refs(work);
  await assert.rejects(service.push('main'), /rejected|fetch first|non-fast-forward/);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);

  // History that was already pushed is rewritten here.
  git(work, 'checkout', '-q', 'feature');
  git(work, 'commit', '-q', '--amend', '-m', 'rewritten');
  remoteBefore = refs(remote);
  localBefore = refs(work);
  await assert.rejects(service.push('feature'), /rejected|non-fast-forward/);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), [], 'the remote keeps its commit');
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);
});

test('push: when there is nothing to push nothing changes', async () => {
  const { remote, work, service } = setup();
  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  await service.push('main');
  await service.push('feature');
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);
});

// ================================================================= pull ====

test('pull: a branch that is not checked out moves alone; the files and the drafts are untouched', async () => {
  const { remote, mate, work, service } = setup();
  git(mate, 'checkout', '-q', 'feature');
  commit(mate, 'theirs.txt', 'theirs', 'theirs');
  git(mate, 'push', '-q');
  write(work, 'draft.txt', 'draft');
  write(work, 'src/app.js', 'console.log("draft");\n');
  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  const filesBefore = files(work);
  const statusBefore = status(work);

  assert.deepEqual(await service.pull('feature'), { committed: 0, current: false });
  assert.deepEqual(changedRefs(localBefore, refs(work)), ['refs/heads/feature', 'refs/remotes/origin/feature']);
  assert.equal(git(work, 'rev-parse', 'feature'), remoteBefore['refs/heads/feature']);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.deepEqual(files(work), filesBefore);
  assert.equal(status(work), statusBefore);
  assert.equal(head(work), 'main');
});

test('pull: the current branch, with drafts: they are committed here, the remote commits come first, no merge', async () => {
  const { remote, mate, work, service } = setup();
  commit(mate, 'theirs.txt', 'theirs', 'theirs');
  git(mate, 'push', '-q');
  commit(work, 'mine.txt', 'mine', 'mine');
  write(work, '.request/draft.json', 'draft');
  const localBefore = refs(work);
  const remoteBefore = refs(remote);

  assert.deepEqual(await service.pull('main'), { committed: 1, current: true });
  assert.deepEqual(changedRefs(localBefore, refs(work)), ['refs/heads/main', 'refs/remotes/origin/main']);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), [], 'a pull never sends anything');
  assert.equal(git(work, 'rev-list', '--merges', '--count', '--all'), '0');
  assert.deepEqual(git(work, 'log', '--format=%s', '-3', 'main').split('\n'), ['Fer: changes on main before pulling', 'mine', 'theirs']);
  assert.equal(git(work, 'merge-base', '--is-ancestor', remoteBefore['refs/heads/main'], 'main') === '', true, 'the remote commits are part of main');
  for (const [file, content] of [['mine.txt', 'mine'], ['.request/draft.json', 'draft'], ['theirs.txt', 'theirs']]) {
    assert.equal(fs.readFileSync(path.join(work, file), 'utf8'), content);
  }
  assert.equal(status(work), '');
});

test('pull: a clash is undone completely: no half-done state, the remote untouched, every file as it was', async () => {
  const { remote, mate, work, service } = setup();
  commit(mate, '.request/users/list.json', '{ "name": "theirs" }', 'their list');
  commit(mate, 'unrelated.txt', 'u', 'unrelated');
  git(mate, 'push', '-q');
  commit(work, '.request/users/list.json', '{ "name": "mine" }', 'my list');
  write(work, '.request/draft.json', 'draft');
  const mainBefore = git(work, 'rev-parse', 'main');
  const remoteBefore = refs(remote);
  const filesBefore = files(work);

  await assert.rejects(service.pull('main'), /was not pulled: .* change the same lines in \.request\/users\/list\.json\. The branch was left as it was; your 1 changed file was committed on it\./);
  assert.equal(head(work), 'main');
  assert.equal(git(work, 'rev-parse', 'main~1'), mainBefore, 'main is where it was, plus the commit of the draft');
  assert.deepEqual(changedIn(work, 'main'), ['A\t.request/draft.json']);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.deepEqual(files(work), filesBefore);
  assert.equal(status(work), '');
  assert.equal(fs.existsSync(path.join(work, '.git', 'rebase-merge')), false);
  assert.equal(fs.existsSync(path.join(work, '.git', 'rebase-apply')), false);
  assert.equal(git(work, 'stash', 'list'), '', 'nothing was put aside and forgotten');
  // The repository is fully usable afterwards.
  assert.deepEqual(await service.checkout('feature'), { committed: 0, from: 'main' });
});

test('pull: a clash in a file with spaces and other alphabets in its name is named readably', async () => {
  const { mate, work, service } = setup();
  commit(mate, '.request/שלום עולם.json', '{}', 'base');
  git(mate, 'push', '-q');
  await service.pull('main');
  commit(mate, '.request/שלום עולם.json', '{ "theirs": 1 }', 'theirs');
  git(mate, 'push', '-q');
  commit(work, '.request/שלום עולם.json', '{ "mine": 1 }', 'mine');
  await assert.rejects(service.pull('main'), /change the same lines in \.request\/שלום עולם\.json\./);
  assert.equal(status(work), '');
});

test('pull: nothing new on the remote and nothing waiting here changes nothing', async () => {
  const { remote, work, service } = setup();
  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  const filesBefore = files(work);
  assert.deepEqual(await service.pull('main'), { committed: 0, current: true });
  assert.deepEqual(await service.pull('feature'), { committed: 0, current: false });
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.deepEqual(files(work), filesBefore);
});

test('pull: a branch whose remote branch was deleted is refused before anything is committed', async () => {
  const { remote, work, service } = setup();
  git(remote, 'branch', '-D', 'feature');
  await service.fetch();
  git(work, 'checkout', '-q', 'feature');
  write(work, 'draft.txt', 'draft');
  const localBefore = refs(work);
  const statusBefore = status(work);

  assert.equal((await service.readState()).branches.find(branch => branch.name === 'feature')?.upstreamGone, true);
  await assert.rejects(service.pull('feature'), /has no branch on the remote to pull from/);
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);
  assert.equal(status(work), statusBefore, 'the draft is still a draft');
  // Pushing it puts the branch back on the remote.
  await service.push('feature');
  assert.equal(git(remote, 'rev-parse', 'feature'), git(work, 'rev-parse', 'feature'));
});

test('pull: works whatever the user set git to do on pull (merge, fast-forward only)', async () => {
  for (const [key, value] of [['pull.rebase', 'false'], ['pull.ff', 'only'], ['pull.ff', 'false'], ['merge.ff', 'false']]) {
    const { mate, work, service } = setup();
    git(work, 'config', key, value);
    commit(mate, 'theirs.txt', 'theirs', 'theirs');
    git(mate, 'push', '-q');
    commit(work, 'mine.txt', 'mine', 'mine');
    await service.pull('main');
    assert.equal(git(work, 'rev-list', '--merges', '--count', 'main'), '0', `${key}=${value}: no merge commit`);
    assert.deepEqual(git(work, 'log', '--format=%s', '-2', 'main').split('\n'), ['mine', 'theirs'], `${key}=${value}`);
  }
});

// ================================================================ fetch ====

test('fetch: only what Fer knows about the remote changes; branches, files and drafts stay', async () => {
  const { remote, mate, work, service } = setup();
  commit(mate, 'theirs.txt', 'theirs', 'theirs');
  git(mate, 'push', '-q');
  git(mate, 'checkout', '-q', '-b', 'brand-new');
  git(mate, 'push', '-q', '-u', 'origin', 'brand-new');
  git(remote, 'branch', '-D', 'other');
  write(work, 'draft.txt', 'draft');
  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  const filesBefore = files(work);
  const statusBefore = status(work);

  await service.fetch();
  const moved = changedRefs(localBefore, refs(work));
  assert.ok(moved.length > 0 && moved.every(name => name.startsWith('refs/remotes/')), `only remote-tracking refs moved: ${moved.join(', ')}`);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.deepEqual(files(work), filesBefore);
  assert.equal(status(work), statusBefore);

  const state = await service.readState();
  const byName = Object.fromEntries(state.branches.map(branch => [branch.name, branch]));
  assert.equal(byName.main.behind, 1);
  assert.equal(byName['brand-new'].remoteOnly, true);
  assert.equal(byName.other.upstreamGone, true, 'the local branch is kept when its remote branch is gone');
  assert.equal(byName.other.remoteOnly, undefined);
});

// ============================================================ read only ====

test('looking at the branches changes nothing, not even with drafts and a half-staged file', async () => {
  const { remote, work, service } = setup();
  write(work, 'draft.txt', 'draft');
  write(work, 'src/app.js', 'console.log("a");\n');
  git(work, 'add', 'src/app.js');
  write(work, 'src/app.js', 'console.log("a");\nconsole.log("b");\n');
  const localBefore = refs(work);
  const remoteBefore = refs(remote);
  const filesBefore = files(work);
  const statusBefore = status(work);
  const index = () => createHash('sha1').update(fs.readFileSync(path.join(work, '.git', 'index'))).digest('hex');
  const indexBefore = index();

  for (let round = 0; round < 5; round++) {
    await service.readState();
  }
  assert.equal(index(), indexBefore, 'what is staged is exactly as it was');
  assert.deepEqual(changedRefs(localBefore, refs(work)), []);
  assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
  assert.deepEqual(files(work), filesBefore);
  assert.equal(status(work), statusBefore);
});

// ============================================================== stories ====

test('a working day: edit, switch, pull, push, in many orders, and every change is where it was made', async () => {
  const { remote, mate, work, service } = setup();

  // Work on main, then look at feature.
  write(work, '.request/users/list.json', '{ "name": "list", "step": 1 }');
  await service.checkout('feature');
  // Work on feature, then back to main.
  write(work, '.request/payments/pay.json', '{ "name": "pay", "step": 2 }');
  write(work, '.request/payments/refund.json', '{ "name": "refund" }');
  await service.checkout('main');
  assert.equal(fs.readFileSync(path.join(work, '.request', 'users', 'list.json'), 'utf8'), '{ "name": "list", "step": 1 }');
  assert.equal(fs.existsSync(path.join(work, '.request', 'payments')), false);

  // A teammate pushes to both branches meanwhile.
  commit(mate, 'docs/readme.md', 'docs', 'docs on main');
  git(mate, 'push', '-q');
  git(mate, 'checkout', '-q', 'feature');
  commit(mate, 'docs/feature.md', 'feature docs', 'docs on feature');
  git(mate, 'push', '-q');

  // Pull main (current), push it, then pull and push feature.
  write(work, '.request/users/get.json', '{ "name": "get", "step": 3 }');
  await service.pull('main');
  await service.push('main');
  await service.checkout('feature');
  await service.pull('feature');
  await service.push('feature');
  await service.checkout('other');
  await service.checkout('main');

  // Everything is on the remote, in the right branch, without a merge.
  assert.equal(git(remote, 'rev-parse', 'main'), git(work, 'rev-parse', 'main'));
  assert.equal(git(remote, 'rev-parse', 'feature'), git(work, 'rev-parse', 'feature'));
  assert.equal(git(remote, 'rev-list', '--merges', '--count', '--all'), '0');
  assert.equal(git(remote, 'show', 'main:.request/users/list.json'), '{ "name": "list", "step": 1 }');
  assert.equal(git(remote, 'show', 'main:.request/users/get.json'), '{ "name": "get", "step": 3 }');
  assert.equal(git(remote, 'show', 'main:docs/readme.md'), 'docs');
  assert.equal(git(remote, 'show', 'feature:.request/payments/pay.json'), '{ "name": "pay", "step": 2 }');
  assert.equal(git(remote, 'show', 'feature:.request/payments/refund.json'), '{ "name": "refund" }');
  assert.equal(git(remote, 'show', 'feature:docs/feature.md'), 'feature docs');
  const mainFiles = Object.keys(tree(remote, 'main'));
  const featureFiles = Object.keys(tree(remote, 'feature'));
  assert.ok(!mainFiles.some(file => file.includes('payments') || file.includes('feature.md')), 'nothing of feature is on main');
  assert.ok(!featureFiles.includes('docs/readme.md'), 'nothing of main was carried to feature');
  assert.equal(git(remote, 'show', 'feature:.request/users/list.json'), '{\n  "name": "list",\n  "on": "feature"\n}', "feature kept its own version of a file that was edited on main");
  assert.equal(git(remote, 'rev-parse', 'other'), git(work, 'rev-parse', 'origin/other'), 'a branch that was only visited did not change');
  assert.equal(status(work), '');
  assert.equal(git(work, 'fsck', '--no-dangling', '--no-progress'), '');
});

test('twenty quick switches with an edit before each: nothing is lost, nothing is mixed up', async () => {
  const { work, service } = setup();
  const order = ['feature', 'other', 'main'];
  const expected: Record<string, string> = {};
  for (let step = 0; step < 20; step++) {
    const from = head(work);
    const text = `step ${step} on ${from}`;
    write(work, `.request/journal-${from}.json`, text);
    expected[from] = text;
    await service.checkout(order[step % order.length] === from ? order[(step + 1) % order.length] : order[step % order.length]);
    assert.equal(status(work), '');
  }
  for (const branch of order) {
    if (expected[branch] !== undefined) {
      assert.equal(git(work, 'show', `${branch}:.request/journal-${branch}.json`), expected[branch]);
    }
    const names = Object.keys(tree(work, branch)).filter(file => file.includes('journal-'));
    assert.deepEqual(names, expected[branch] !== undefined ? [`.request/journal-${branch}.json`] : [], `${branch} only has its own journal`);
  }
  assert.equal(git(work, 'fsck', '--no-dangling', '--no-progress'), '');
});

// ============================================== what is never committed ====

test('new files outside of Fer\'s folders are never committed; they stay exactly as they are', async () => {
  const { remote, work, service } = setup();
  write(work, 'notes.txt', 'my notes');
  write(work, 'build/output.js', 'compiled');
  write(work, 'src/new-module.js', 'export {};');
  write(work, '.env', 'PASSWORD=hunter2');
  write(work, 'src/app.js', 'console.log("edited");\n');
  write(work, '.request/users/new.json', '{}');
  const strays = ['notes.txt', 'build/output.js', 'src/new-module.js', '.env'];
  const before = files(work);

  assert.deepEqual(await service.checkout('feature'), { committed: 2, from: 'main' });
  assert.deepEqual(changedIn(work, 'main'), ['A\t.request/users/new.json', 'M\tsrc/app.js']);
  for (const round of [1, 2]) {
    write(work, '.request/payments/pay.json', `{ "round": ${round} }`);
    await service.checkout('other');
    await service.checkout('main');
    await service.pull('main');
    await service.push('main');
    await service.checkout('feature');
  }
  await service.checkout('main');

  const everCommitted = git(work, 'log', '--all', '--name-only', '--format=').split('\n');
  for (const stray of strays) {
    assert.ok(!everCommitted.includes(stray), `${stray} is in no commit`);
    assert.equal(files(work)[stray], before[stray], `${stray} is untouched`);
  }
  assert.equal(git(remote, 'log', '--all', '-S', 'hunter2', '--format=%H'), '', 'the password never reached the remote');
  assert.deepEqual(status(work).split('\n').sort(), ['?? .env', '?? build/output.js', '?? notes.txt', '?? src/new-module.js'], 'they are still plain new files for git');
});

test('what one branch ignores (node_modules, build output, passwords) is never committed on a branch that does not', async () => {
  const { remote, work, service } = setup();
  commit(work, '.gitignore', 'node_modules/\nout/\n.env\n.environments/local.json\n.request/scratch/\n', 'ignore');
  for (let index = 0; index < 30; index++) {
    write(work, `node_modules/pkg-${index}/index.js`, 'module.exports = 1;');
  }
  write(work, 'out/extension.js', 'compiled');
  write(work, '.env', 'PASSWORD=hunter2');
  write(work, '.environments/local.json', '{ "values": { "token": "hunter2" } }');
  write(work, '.request/scratch/try.json', '{ "token": "hunter2" }');
  const before = files(work);
  const sizeOf = (branch: string) => Object.keys(tree(work, branch)).length;
  const featureSize = sizeOf('feature');
  const otherSize = sizeOf('other');

  // feature and other were made before the ignore list existed.
  for (const round of [1, 2, 3]) {
    await service.checkout('feature');
    write(work, '.request/payments/pay.json', `{ "round": ${round} }`);
    await service.checkout('other');
    write(work, 'other.txt', `round ${round}\n`);
    await service.pull('other');
    await service.push('other');
    await service.checkout('main');
  }
  await service.push('feature');
  await service.push('main');

  assert.equal(sizeOf('feature'), featureSize, 'feature has the same files as before');
  assert.equal(sizeOf('other'), otherSize);
  const everCommitted = git(work, 'log', '--all', '--name-only', '--format=').split('\n');
  assert.ok(!everCommitted.some(file => /^(node_modules|out)\/|^\.env$|local\.json$|scratch\//.test(file)), 'none of it is in any commit');
  assert.equal(git(remote, 'log', '--all', '-S', 'hunter2', '--format=%H'), '');
  assert.deepEqual(files(work), { ...before, '.request/users/list.json': files(work)['.request/users/list.json'] }, 'and every one of those files is still there, unchanged');
  assert.equal(status(work), '');
});

test('the opened folder is a folder inside the repository: only its requests count as Fer\'s own', async () => {
  const { work } = setup();
  // The API project sits in "services/api"; Fer was opened on that folder.
  const api = path.join(work, 'services', 'api');
  commit(work, 'services/api/.request/ping.json', '{ "name": "ping" }', 'api requests');
  const service = serviceFor(api);
  assert.equal(path.resolve(String((await service.readState()).repositoryPath)), path.resolve(work));

  write(work, 'services/api/.request/ping.json', '{ "name": "ping", "edited": true }');
  write(work, 'services/api/.request/new.json', '{ "name": "new" }');
  write(work, 'services/api/notes.txt', 'notes');
  write(work, 'todo.txt', 'todo');
  write(work, '.request/users/root-level-new.json', '{}');
  write(work, 'src/app.js', 'console.log("edited");\n');

  assert.deepEqual(await service.checkout('other'), { committed: 3, from: 'main' });
  assert.deepEqual(changedIn(work, 'main'), ['A\tservices/api/.request/new.json', 'M\tservices/api/.request/ping.json', 'M\tsrc/app.js']);
  assert.deepEqual(status(work).split('\n').sort(), ['?? .request/users/root-level-new.json', '?? services/api/notes.txt', '?? todo.txt']);
});

test('Fer assigned to a repository that does not hold its requests: only files of that repository that changed are committed', async () => {
  const { base, work } = setup();
  const elsewhere = path.join(base, 'fer-workspace');
  fs.mkdirSync(path.join(elsewhere, '.request'), { recursive: true });
  const service = new GitService(work);
  service.setOwnFolders([path.join(elsewhere, '.request'), path.join(elsewhere, '.environments')]);

  write(work, '.request/users/new.json', '{}');
  write(work, 'notes.txt', 'notes');
  write(work, 'src/app.js', 'console.log("edited");\n');
  assert.deepEqual(await service.checkout('other'), { committed: 1, from: 'main' });
  assert.deepEqual(changedIn(work, 'main'), ['M\tsrc/app.js']);
  assert.deepEqual(files(elsewhere), {});
});

test('the ignore list of the computer keeps what was already in it', async () => {
  const { work, service } = setup();
  const excludeFile = path.join(work, '.git', 'info', 'exclude');
  const own = '# my own rules\n*.tmp\n/keep-me-out';
  fs.writeFileSync(excludeFile, own);
  commit(work, '.gitignore', '.environments/local.json\n.environments/odd \\[name\\] #1.json\n', 'ignore');
  write(work, '.environments/local.json', '{}');
  write(work, '.environments/odd [name] #1.json', '{}');
  write(work, 'x.tmp', 'tmp');

  await service.checkout('feature');
  const text = fs.readFileSync(excludeFile, 'utf8');
  assert.ok(text.startsWith(`${own}\n`), 'the existing lines are kept');
  assert.equal(status(work), '', 'both files are hidden from git on this branch, also the one with the odd name');
  await service.checkout('main');
  await service.checkout('feature');
  assert.equal(fs.readFileSync(excludeFile, 'utf8'), text, 'nothing is added twice');
  assert.equal(git(work, 'log', '--all', '--name-only', '--format=').split('\n').some(file => file.includes('.environments/local') || file.includes('odd')), false);
});
