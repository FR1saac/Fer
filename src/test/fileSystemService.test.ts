import { test, beforeEach, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileSystemService, isSafeFileName, sanitizeFileName } from '../services/FileSystemService';
import { RequestFile } from '../types';

let root: string;
let service: FileSystemService;

function write(relativePath: string, content: unknown) {
  const filePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

function readJson(relativePath: string): any {
  return JSON.parse(fs.readFileSync(path.join(root, relativePath), 'utf8'));
}

function exists(relativePath: string): boolean {
  return fs.existsSync(path.join(root, relativePath));
}

function sampleRequest(name: string, method = 'GET'): RequestFile {
  return {
    name,
    request: { method, url: '{{baseUrl}}/x', headers: { Accept: 'application/json' }, body: '' },
    scripts: { pre: '', after: '' },
    ignoreSsl: false
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-test-'));
  service = new FileSystemService(root);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

test('paths outside .request are rejected', () => {
  const invalid = [
    '../evil.json',
    '.request/../evil.json',
    '.request/a/../../evil.json',
    '.requests/a.json',
    'C:/Windows/a.json',
    '/etc/passwd',
    '.request//a.json',
    '.request/./a.json',
    '.request/a.txt',
    '.request',
    '.request/_order.json'
  ];
  for (const candidate of invalid) {
    assert.throws(() => service.resolveRequestPath(candidate, 'file'), /Invalid request|reserved file name/, candidate);
  }
  for (const candidate of ['.request/..', '.request/a/../..', '..', '']) {
    assert.throws(() => service.resolveRequestPath(candidate, 'folder'), /Invalid request/, candidate);
  }
  assert.equal(service.resolveRequestPath('.request\\a\\b.json', 'file'), path.join(root, '.request', 'a', 'b.json'));
  assert.equal(service.resolveRequestPath('.request', 'folder'), path.join(root, '.request'));
});

test('sanitizeFileName and isSafeFileName', () => {
  assert.equal(sanitizeFileName('  get users!  '), 'get-users-');
  assert.equal(sanitizeFileName('..'), '');
  assert.equal(sanitizeFileName('???'), '');
  assert.equal(sanitizeFileName('v1.2_final'), 'v1.2_final');
  assert.equal(isSafeFileName('dev'), true);
  assert.equal(isSafeFileName('..'), false);
  assert.equal(isSafeFileName('a/b'), false);
});

test('an empty workspace has an empty tree and no environments', async () => {
  assert.deepEqual(await service.readRequestTree(), []);
  assert.deepEqual(await service.readEnvironments(), { environments: [], errors: [] });
});

test('write and read a request round trip', async () => {
  await service.writeRequestFile('.request/users/list.json', sampleRequest('list'));
  const loaded = await service.readRequestFile('.request/users/list.json');
  assert.deepEqual(loaded, { ...sampleRequest('list'), relativePath: '.request/users/list.json' });
  assert.ok(!('relativePath' in readJson('.request/users/list.json')), 'relativePath must not be stored in the file');
});

test('request files written by hand are normalized', async () => {
  write('.request/legacy.json', {
    request: { method: 'post', url: 'http://x', headers: { 'X-Count': 5 }, body: { a: 1 } },
    scripts: { tests: "print('t')", after: "print('a')" }
  });
  const loaded = await service.readRequestFile('.request/legacy.json');
  assert.equal(loaded.name, 'legacy');
  assert.equal(loaded.request.method, 'POST');
  assert.deepEqual(loaded.request.headers, { 'X-Count': '5' });
  assert.equal(loaded.request.body, '{\n  "a": 1\n}');
  assert.equal(loaded.scripts.pre, '');
  assert.equal(loaded.scripts.after, "print('t')\n\nprint('a')");
  assert.equal(loaded.ignoreSsl, false);
});

test('invalid JSON gives a readable error', async () => {
  write('.request/broken.json', '{ nope');
  await assert.rejects(service.readRequestFile('.request/broken.json'), /is not valid JSON/);
});

test('the tree lists folders first, includes methods and flags broken files', async () => {
  await service.writeRequestFile('.request/zeta.json', sampleRequest('zeta', 'DELETE'));
  await service.writeRequestFile('.request/alpha/one.json', sampleRequest('one', 'POST'));
  write('.request/broken.json', '{ nope');
  write('.request/notes.txt', 'ignored');

  const tree = await service.readRequestTree();
  assert.deepEqual(tree, [
    {
      name: 'alpha', type: 'folder', relativePath: '.request/alpha',
      children: [{ name: 'one', type: 'request', relativePath: '.request/alpha/one.json', method: 'POST' }]
    },
    { name: 'broken', type: 'request', relativePath: '.request/broken.json', invalid: true },
    { name: 'zeta', type: 'request', relativePath: '.request/zeta.json', method: 'DELETE' }
  ]);
});

test('custom order is stored, applied and tolerant of stale entries', async () => {
  for (const name of ['a', 'b', 'c']) {
    await service.writeRequestFile(`.request/${name}.json`, sampleRequest(name));
  }
  await service.reorderChildren('.request', ['c.json', 'ghost.json', 'a.json', 'c.json']);
  assert.deepEqual(readJson('.request/_order.json'), { '.request': ['c.json', 'a.json', 'b.json'] });

  await service.writeRequestFile('.request/d.json', sampleRequest('d'));
  const names = (await service.readRequestTree()).map(node => node.name);
  assert.deepEqual(names, ['c', 'a', 'b', 'd']);
});

test('renaming a request keeps its position and rewrites its name', async () => {
  for (const name of ['a', 'b', 'c']) {
    await service.writeRequestFile(`.request/${name}.json`, sampleRequest(name));
  }
  await service.reorderChildren('.request', ['c.json', 'b.json', 'a.json']);

  await service.renameRequestFile('.request/b.json', '.request/renamed.json', sampleRequest('renamed'));
  assert.equal(exists('.request/b.json'), false);
  assert.equal(readJson('.request/renamed.json').name, 'renamed');
  assert.deepEqual(readJson('.request/_order.json')['.request'], ['c.json', 'renamed.json', 'a.json']);
});

test('a case-only rename does not delete the file', async () => {
  await service.writeRequestFile('.request/users.json', sampleRequest('users'));
  await service.renameRequestFile('.request/users.json', '.request/Users.json', sampleRequest('Users'));
  assert.deepEqual(fs.readdirSync(path.join(root, '.request')).filter(name => name !== '_order.json'), ['Users.json']);
  assert.equal(readJson('.request/Users.json').name, 'Users');
});

test('moving requests and folders keeps the order of what moved', async () => {
  await service.writeRequestFile('.request/src/one.json', sampleRequest('one'));
  await service.writeRequestFile('.request/src/two.json', sampleRequest('two'));
  await service.createRequestFolder('.request/dst');
  await service.reorderChildren('.request/src', ['two.json', 'one.json']);
  await service.reorderChildren('.request', ['src', 'dst']);

  assert.equal(await service.moveRequestFile('.request/src/one.json', '.request/dst'), '.request/dst/one.json');
  assert.equal(exists('.request/dst/one.json'), true);
  assert.deepEqual(readJson('.request/_order.json')['.request/src'], ['two.json']);

  assert.equal(await service.moveRequestFolder('.request/src', '.request/dst'), '.request/dst/src');
  const manifest = readJson('.request/_order.json');
  assert.deepEqual(manifest['.request'], ['dst']);
  assert.deepEqual(manifest['.request/dst/src'], ['two.json']);
  assert.equal(manifest['.request/src'], undefined);
  assert.equal(exists('.request/dst/src/two.json'), true);
});

test('deleting uses the trash function and cleans the order file', async () => {
  const trashed: string[] = [];
  service = new FileSystemService(root, async absolutePath => {
    trashed.push(absolutePath);
    fs.rmSync(absolutePath, { recursive: true, force: true });
  });
  await service.writeRequestFile('.request/keep.json', sampleRequest('keep'));
  await service.writeRequestFile('.request/folder/gone.json', sampleRequest('gone'));
  await service.reorderChildren('.request', ['keep.json', 'folder']);
  await service.reorderChildren('.request/folder', ['gone.json']);

  await service.deleteRequestFolder('.request/folder');
  assert.deepEqual(trashed, [path.join(root, '.request', 'folder')]);
  assert.deepEqual(readJson('.request/_order.json'), { '.request': ['keep.json'] });

  await assert.rejects(service.deleteRequestFolder('.request'), /cannot be deleted/);
  assert.equal(exists('.request/keep.json'), true);
});

test('deleting falls back to a permanent delete when the trash fails', async () => {
  service = new FileSystemService(root, async () => { throw new Error('no trash here'); });
  await service.writeRequestFile('.request/a.json', sampleRequest('a'));
  await service.deleteRequestFile('.request/a.json');
  assert.equal(exists('.request/a.json'), false);
});

test('duplicating a folder copies everything in it, keeps its order and sits after the original', async () => {
  await service.writeRequestFile('.request/auth/login.json', sampleRequest('login', 'POST'));
  await service.writeRequestFile('.request/auth/logout.json', sampleRequest('logout', 'POST'));
  await service.writeRequestFile('.request/auth/admin/list.json', sampleRequest('list'));
  await service.writeRequestFile('.request/auth/admin/audit/export.json', sampleRequest('export'));
  await service.createRequestFolder('.request/auth/empty');
  await service.writeRequestFile('.request/other.json', sampleRequest('other'));
  await service.reorderChildren('.request', ['other.json', 'auth']);
  await service.reorderChildren('.request/auth', ['logout.json', 'login.json', 'empty', 'admin']);

  const copy = await service.duplicateRequestFolder('.request/auth');
  assert.equal(copy, '.request/auth-copy');

  // every file and folder is there, with the same content
  for (const file of ['login.json', 'logout.json', 'admin/list.json', 'admin/audit/export.json']) {
    assert.deepEqual(readJson(`.request/auth-copy/${file}`), readJson(`.request/auth/${file}`), file);
  }
  assert.equal(exists('.request/auth-copy/empty'), true, 'empty folders are copied too');

  // the copy is independent of the original
  await service.writeRequestFile('.request/auth-copy/login.json', sampleRequest('login', 'DELETE'));
  assert.equal(readJson('.request/auth/login.json').request.method, 'POST');

  const manifest = readJson('.request/_order.json');
  assert.deepEqual(manifest['.request'], ['other.json', 'auth', 'auth-copy'], 'the copy sits right after the original');
  assert.deepEqual(manifest['.request/auth-copy'], ['logout.json', 'login.json', 'empty', 'admin'], 'the order inside is kept');
  assert.deepEqual(manifest['.request/auth'], ['logout.json', 'login.json', 'empty', 'admin'], 'the original is untouched');

  const tree = await service.readRequestTree();
  assert.deepEqual(tree.map(node => node.name), ['other', 'auth', 'auth-copy']);
  assert.deepEqual(tree[2].children?.map(node => node.name), ['logout', 'login', 'empty', 'admin']);
});

test('duplicating a folder again picks the next free name, also for nested folders', async () => {
  await service.writeRequestFile('.request/a/b/one.json', sampleRequest('one'));

  assert.equal(await service.duplicateRequestFolder('.request/a'), '.request/a-copy');
  assert.equal(await service.duplicateRequestFolder('.request/a'), '.request/a-copy-2');
  assert.equal(await service.duplicateRequestFolder('.request/a'), '.request/a-copy-3');
  assert.equal(await service.duplicateRequestFolder('.request/a-copy'), '.request/a-copy-copy');
  assert.equal(await service.duplicateRequestFolder('.request/a/b'), '.request/a/b-copy');
  assert.equal(exists('.request/a/b-copy/one.json'), true);
  assert.equal(exists('.request/a-copy-3/b/one.json'), true);
  assert.equal(exists('.request/a-copy/b-copy'), false, 'copies made earlier are not changed later');
});

test('only real folders inside .request can be duplicated', async () => {
  await service.writeRequestFile('.request/a/one.json', sampleRequest('one'));
  await assert.rejects(service.duplicateRequestFolder('.request'), /cannot be duplicated/);
  await assert.rejects(service.duplicateRequestFolder('.request/..'), /Invalid request folder path/);
  await assert.rejects(service.duplicateRequestFolder('.request/missing'));
  await assert.rejects(service.duplicateRequestFolder('.request/a/one.json'), /is not a folder/);
  assert.deepEqual(fs.readdirSync(path.join(root, '.request')), ['a']);
});

test('placeAfter puts a new item next to the original only when the folder has a custom order', async () => {
  for (const name of ['a', 'b', 'c']) {
    await service.writeRequestFile(`.request/${name}.json`, sampleRequest(name));
  }
  await service.writeRequestFile('.request/a-copy.json', sampleRequest('a-copy'));
  await service.placeAfter('.request/a.json', '.request/a-copy.json');
  assert.equal(exists('.request/_order.json'), false, 'no custom order: nothing is written');

  await service.reorderChildren('.request', ['c.json', 'a.json', 'b.json', 'a-copy.json']);
  await service.placeAfter('.request/a.json', '.request/a-copy.json');
  assert.deepEqual(readJson('.request/_order.json')['.request'], ['c.json', 'a.json', 'a-copy.json', 'b.json']);
});

test('findAvailableRequestPath skips taken names', async () => {
  await service.writeRequestFile('.request/a-copy.json', sampleRequest('a-copy'));
  await service.writeRequestFile('.request/a-copy-2.json', sampleRequest('a-copy-2'));
  assert.deepEqual(await service.findAvailableRequestPath('.request', 'a-copy'), {
    relativePath: '.request/a-copy-3.json',
    name: 'a-copy-3'
  });
});

test('environments: broken files are skipped and reported, values become strings', async () => {
  write('.environments/dev.json', { name: 'Development', values: { baseUrl: 'http://x', port: 8080, flags: { a: true } } });
  write('.environments/bad.json', '{ nope');
  write('.environments/list.json', '[]');

  const result = await service.readEnvironments();
  assert.deepEqual(result.environments, [
    { id: 'dev', name: 'Development', values: { baseUrl: 'http://x', port: '8080', flags: '{"a":true}' } }
  ]);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /bad\.json/);
});

test('environment id always comes from the file name', async () => {
  write('.environments/local.json', { id: 'something-else', values: {} });
  const { environments } = await service.readEnvironments();
  assert.equal(environments[0].id, 'local');

  await service.writeEnvironmentFile({ id: 'local', values: { token: 'abc' } });
  assert.deepEqual(readJson('.environments/local.json'), { id: 'local', values: { token: 'abc' } });
  assert.throws(() => service.environmentAbsolutePath('../x'));
});
