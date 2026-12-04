import { test, before, after, beforeEach, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { CookieJar } from '../services/CookieJar';
import { EnvironmentService } from '../services/EnvironmentService';
import { FileSystemService } from '../services/FileSystemService';
import { FolderRunner } from '../services/FolderRunner';
import { FolderScripts, RequestRunner } from '../services/RequestRunner';
import { RequestService } from '../services/RequestService';
import { ScriptEngine } from '../services/ScriptEngine';
import { FolderRunEntry, RequestFile, RequestTreeNode } from '../types';

let server: http.Server;
let baseUrl: string;
let seen: string[] = [];

before(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push(`${req.method} ${req.url}${req.headers['x-from'] ? ` [${req.headers['x-from']}]` : ''}`);
      const status = req.url?.startsWith('/status/') ? Number(req.url.split('/')[2]) : 200;
      if (req.url === '/slow') {
        setTimeout(() => { res.writeHead(200); res.end('{}'); }, 3000);
        return;
      }
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ path: req.url, token: 'tok-1' }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

let root: string;
let files: FileSystemService;
let environment: EnvironmentService;
let requestRunner: RequestRunner;
let folderRunner: FolderRunner;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-run-'));
  files = new FileSystemService(root);
  environment = new EnvironmentService();
  environment.setEnvironments([{ id: 'dev', values: { baseUrl } }]);
  environment.setActiveEnvironment('dev');
  requestRunner = new RequestRunner(environment, new ScriptEngine(), new RequestService());
  folderRunner = new FolderRunner(requestRunner);
  seen = [];
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function request(name: string, url: string, scripts: Partial<RequestFile['scripts']> = {}, method = 'GET'): RequestFile {
  return {
    name,
    request: { method, url: `{{baseUrl}}${url}`, headers: {}, body: '' },
    scripts: { pre: '', after: '', ...scripts },
    ignoreSsl: false
  };
}

async function write(relativePath: string, file: RequestFile) {
  await files.writeRequestFile(relativePath, file);
}

function listPaths(nodes: RequestTreeNode[]): string[] {
  return nodes.flatMap(node => (node.type === 'request' ? [node.relativePath] : listPaths(node.children ?? [])));
}

/** The scripts of the folders around a request, the way the extension collects them. */
async function folderScriptsFor(requestPath: string): Promise<FolderScripts[]> {
  const result: FolderScripts[] = [];
  for (const folderPath of FileSystemService.ancestorFolders(requestPath)) {
    const scripts = (await files.readFolderSettings(folderPath)).scripts;
    if (scripts.pre.trim() || scripts.after.trim()) {
      result.push({ name: path.posix.basename(folderPath), pre: scripts.pre, after: scripts.after });
    }
  }
  return result;
}

async function runFolder(folderPath: string, extra: { iterations?: number; stopOnFailure?: boolean; signal?: AbortSignal; cookieJar?: CookieJar } = {}) {
  const tree = await files.readRequestTree();
  const find = (nodes: RequestTreeNode[]): RequestTreeNode | undefined => {
    for (const node of nodes) {
      if (node.relativePath === folderPath) return node;
      const inner = find(node.children ?? []);
      if (inner) return inner;
    }
    return undefined;
  };
  const requestPaths = listPaths(folderPath === '.request' ? tree : find(tree)?.children ?? []);
  const entries: FolderRunEntry[] = [];
  const started: string[] = [];
  const summary = await folderRunner.run({
    folderPath,
    requestPaths,
    iterations: extra.iterations,
    stopOnFailure: extra.stopOnFailure,
    signal: extra.signal,
    readRequest: requestPath => files.readRequestFile(requestPath),
    requestOptions: async requestPath => ({ folderScripts: await folderScriptsFor(requestPath), cookieJar: extra.cookieJar }),
    onRequestStart: info => started.push(`${info.index}:${info.requestPath.split('/').pop()}`),
    onEntry: entry => entries.push(entry)
  });
  return { summary, entries, started };
}

// ------------------------------------------------------- folder settings --

test('folder scripts are stored in the folder and removed again when emptied', async () => {
  await files.createRequestFolder('.request/auth');
  assert.deepEqual(await files.readFolderSettings('.request/auth'), { scripts: { pre: '', after: '' } });

  await files.writeFolderSettings('.request/auth', { scripts: { pre: "print('pre');", after: '' } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.request', 'auth', '_folder.json'), 'utf8')), { scripts: { pre: "print('pre');", after: '' } });
  assert.deepEqual(await files.readFolderSettings('.request/auth'), { scripts: { pre: "print('pre');", after: '' } });

  // the root folder can have scripts too
  await files.writeFolderSettings('.request', { scripts: { pre: '', after: "print('after');" } });
  assert.equal((await files.readFolderSettings('.request')).scripts.after, "print('after');");

  await files.writeFolderSettings('.request/auth', { scripts: { pre: '  ', after: '' } });
  assert.equal(fs.existsSync(path.join(root, '.request', 'auth', '_folder.json')), false);

  fs.writeFileSync(path.join(root, '.request', 'auth', '_folder.json'), '{ broken');
  assert.deepEqual(await files.readFolderSettings('.request/auth'), { scripts: { pre: '', after: '' } }, 'a broken file counts as no scripts');
  assert.throws(() => files.folderSettingsAbsolutePath('.request/../x'));
});

test('the settings file is not a request, and the tree marks folders that have scripts', async () => {
  await write('.request/auth/login.json', request('login', '/login'));
  await write('.request/plain/one.json', request('one', '/one'));
  await files.writeFolderSettings('.request/auth', { scripts: { pre: "print('x');", after: '' } });

  const tree = await files.readRequestTree();
  assert.deepEqual(tree.map(node => [node.name, node.hasScripts, node.children?.map(child => child.name)]), [
    ['auth', true, ['login']],
    ['plain', undefined, ['one']]
  ]);
});

test('duplicating a folder copies its scripts', async () => {
  await write('.request/auth/login.json', request('login', '/login'));
  await files.writeFolderSettings('.request/auth', { scripts: { pre: "print('pre');", after: "print('after');" } });
  const copy = await files.duplicateRequestFolder('.request/auth');
  assert.deepEqual(await files.readFolderSettings(copy), { scripts: { pre: "print('pre');", after: "print('after');" } });
});

test('ancestorFolders lists the folders from the root down', () => {
  assert.deepEqual(FileSystemService.ancestorFolders('.request/a/b/c.json'), ['.request', '.request/a', '.request/a/b']);
  assert.deepEqual(FileSystemService.ancestorFolders('.request/c.json'), ['.request']);
});

// ----------------------------------------------- folder scripts on a send --

test('folder scripts wrap a request: outer pre, inner pre, request pre ... outer after, inner after, request after', async () => {
  const file = request('leaf', '/leaf', { pre: "print('request pre');", after: "print('request after', response.status);" });
  const result = await requestRunner.run(file, {
    folderScripts: [
      { name: 'outer', pre: "print('outer pre'); fer.variables.set('fromOuter', 'yes');", after: "print('outer after');" },
      { name: 'inner', pre: "print('inner pre', fer.variables.get('fromOuter'));", after: "print('inner after');" }
    ]
  });
  assert.deepEqual(result.payload.scriptOutput.logs, [
    'outer pre', 'inner pre yes', 'request pre',
    'outer after', 'inner after', 'request after 200'
  ]);
  assert.deepEqual(seen, ['GET /leaf']);
});

test('a folder pre script can change the request and the folder after script can test the response', async () => {
  const result = await requestRunner.run(request('leaf', '/leaf'), {
    folderScripts: [{
      name: 'auth',
      pre: "fer.request.headers.upsert({ key: 'X-From', value: 'folder' }); fer.request.url.addQueryParams({ stamped: 1 });",
      after: "fer.test('folder check', () => { fer.response.to.have.status(200); }); fer.test('folder fail', () => { fer.expect(1).to.equal(2); });"
    }]
  });
  assert.deepEqual(seen, ['GET /leaf?stamped=1 [folder]']);
  assert.deepEqual(result.payload.tests.map(t => [t.name, t.passed]), [['folder check', true], ['folder fail', false]]);
  assert.equal(result.status, 'error', 'a failed folder test marks the request');
});

test('errors in folder scripts say which folder; a folder can skip the request', async () => {
  const preError = await requestRunner.run(request('leaf', '/leaf', { pre: "print('never');" }), {
    folderScripts: [{ name: 'auth', pre: "\nthrow new Error('no token');", after: '' }]
  });
  assert.equal(preError.payload.body, 'Pre script error in folder "auth" (line 2): no token');
  assert.deepEqual(seen, [], 'the request was not sent');

  const afterError = await requestRunner.run(request('leaf', '/leaf', { after: "print('request after still runs');" }), {
    folderScripts: [{ name: 'auth', pre: '', after: 'missing.call();' }]
  });
  assert.deepEqual(afterError.payload.scriptOutput.logs, [
    'After script error in folder "auth" (line 1): ReferenceError: missing is not defined',
    'request after still runs'
  ]);
  assert.equal(afterError.status, 'error');
  assert.equal(afterError.payload.status, 200);

  seen = [];
  const skipped = await requestRunner.run(request('leaf', '/leaf'), { folderScripts: [{ name: 'auth', pre: 'fer.execution.skipRequest();', after: '' }] });
  assert.equal(skipped.skipped, true);
  assert.deepEqual(seen, []);
});

// ------------------------------------------------------------ folder runs --

test('runs every request of a folder in tree order, including sub-folders', async () => {
  await write('.request/shop/b-list.json', request('b-list', '/list'));
  await write('.request/shop/a-create.json', request('a-create', '/create', {}, 'POST'));
  await write('.request/shop/admin/stats.json', request('stats', '/stats'));
  await write('.request/outside.json', request('outside', '/outside'));
  await files.reorderChildren('.request/shop', ['b-list.json', 'admin', 'a-create.json']);

  const { summary, entries, started } = await runFolder('.request/shop');
  assert.deepEqual(seen, ['GET /list', 'GET /stats', 'POST /create']);
  assert.deepEqual(entries.map(entry => [entry.index, entry.name, entry.method, entry.status, entry.outcome]), [
    [0, 'b-list', 'GET', 200, 'success'],
    [1, 'stats', 'GET', 200, 'success'],
    [2, 'a-create', 'POST', 200, 'success']
  ]);
  assert.deepEqual(started, ['0:b-list.json', '1:stats.json', '2:a-create.json']);
  assert.equal(summary.requests, 3);
  assert.equal(summary.failedRequests, 0);
  assert.equal(summary.cancelled, false);
  assert.equal(summary.stoppedBecause, undefined);

  seen = [];
  const whole = await runFolder('.request');
  assert.equal(whole.summary.requests, 4);
  assert.deepEqual(seen, ['GET /list', 'GET /stats', 'POST /create', 'GET /outside']);
});

test('folder scripts run for every request of the run, and tests are counted', async () => {
  await write('.request/shop/one.json', request('one', '/one', { after: "fer.test('own test', () => { fer.response.to.be.ok; });" }));
  await write('.request/shop/deep/two.json', request('two', '/status/404', { after: "fer.test.skip('later', () => {});" }));
  await files.writeFolderSettings('.request', { scripts: { pre: "fer.request.headers.upsert({ key: 'X-From', value: 'root' });", after: '' } });
  await files.writeFolderSettings('.request/shop', { scripts: { pre: '', after: "fer.test('answered', () => { fer.expect(fer.response.code).to.be.below(500); });" } });
  await files.writeFolderSettings('.request/shop/deep', { scripts: { pre: '', after: "fer.test('is ok', () => { fer.response.to.be.ok; });" } });

  const { summary, entries } = await runFolder('.request/shop');
  assert.deepEqual(seen, ['GET /status/404 [root]', 'GET /one [root]']);
  assert.deepEqual(entries.map(entry => [entry.name, entry.outcome, entry.tests.map(t => `${t.skipped ? 'SKIP' : t.passed ? 'PASS' : 'FAIL'} ${t.name}`)]), [
    ['two', 'error', ['PASS answered', 'FAIL is ok', 'SKIP later']],
    ['one', 'success', ['PASS answered', 'PASS own test']]
  ]);
  assert.deepEqual([summary.requests, summary.failedRequests, summary.passedTests, summary.failedTests, summary.skippedTests], [2, 1, 3, 1, 1]);
});

test('variables set with fer.variables travel from request to request; environment changes too', async () => {
  await write('.request/flow/1-login.json', request('1-login', '/login', { after: "fer.variables.set('token', fer.response.json().token); fer.environment.set('saved', 'in-env');" }));
  await write('.request/flow/2-use.json', request('2-use', '/use?t={{token}}&e={{saved}}', { pre: "print('token is', fer.variables.get('token'));" }));

  const { entries } = await runFolder('.request/flow');
  assert.deepEqual(seen, ['GET /login', 'GET /use?t=tok-1&e=in-env']);
  assert.deepEqual(entries[1].logs, ['token is tok-1']);
  assert.equal(environment.getValue('token'), undefined, 'fer.variables values are not saved anywhere');
});

test('iterations repeat the folder and scripts can see which pass they are in', async () => {
  await write('.request/loop/a.json', request('a', '/a', { pre: "print(fer.info.iteration, 'of', fer.info.iterationCount, fer.info.requestName);" }));
  await write('.request/loop/b.json', request('b', '/b'));

  const { summary, entries } = await runFolder('.request/loop', { iterations: 3 });
  assert.equal(summary.requests, 6);
  assert.deepEqual(seen, ['GET /a', 'GET /b', 'GET /a', 'GET /b', 'GET /a', 'GET /b']);
  assert.deepEqual(entries.filter(entry => entry.name === 'a').map(entry => entry.logs[0]), ['0 of 3 a', '1 of 3 a', '2 of 3 a']);
  assert.deepEqual(entries.map(entry => `${entry.iteration}:${entry.index}`), ['0:0', '0:1', '1:2', '1:3', '2:4', '2:5']);
});

test('setNextRequest jumps to a request by name, and null ends the run', async () => {
  await write('.request/jump/a.json', request('a', '/a', { after: "fer.execution.setNextRequest('c');" }));
  await write('.request/jump/b.json', request('b', '/b'));
  await write('.request/jump/c.json', request('c', '/c', { after: 'fer.execution.setNextRequest(null);' }));
  await write('.request/jump/d.json', request('d', '/d'));

  const { summary, entries } = await runFolder('.request/jump');
  assert.deepEqual(seen, ['GET /a', 'GET /c']);
  assert.equal(summary.stoppedBecause, '"c" ended the run with setNextRequest(null).');
  assert.ok(!entries.some(entry => entry.logs.some(line => line.startsWith('WARN'))), 'no warning about setNextRequest during a run');
});

test('setNextRequest can build a loop (poll until ready), within a limit', async () => {
  await write('.request/poll/check.json', request('check', '/check', {
    after: "const tries = (fer.variables.get('tries') || 0) + 1; fer.variables.set('tries', tries); if (tries < 4) { fer.execution.setNextRequest('check'); }"
  }));
  await write('.request/poll/done.json', request('done', '/done', { pre: "print('after', fer.variables.get('tries'), 'tries');" }));

  const { summary, entries } = await runFolder('.request/poll');
  assert.deepEqual(seen, ['GET /check', 'GET /check', 'GET /check', 'GET /check', 'GET /done']);
  assert.equal(summary.requests, 5);
  assert.deepEqual(entries[4].logs, ['after 4 tries']);
});

test('setNextRequest to an unknown name stops the run and says so', async () => {
  await write('.request/jump/a.json', request('a', '/a', { after: "fer.execution.setNextRequest('nowhere');" }));
  await write('.request/jump/b.json', request('b', '/b'));
  const { summary } = await runFolder('.request/jump');
  assert.deepEqual(seen, ['GET /a']);
  assert.equal(summary.stoppedBecause, '"a" asked for the request "nowhere", which is not in this folder.');
});

test('a failing request does not stop the run, unless asked to', async () => {
  await write('.request/mixed/1-bad.json', request('1-bad', '/status/500'));
  await write('.request/mixed/2-test.json', request('2-test', '/two', { after: "fer.test('fails', () => { fer.expect(1).to.equal(2); });" }));
  await write('.request/mixed/3-ok.json', request('3-ok', '/three'));
  await write('.request/mixed/4-notfound.json', request('4-notfound', '/status/404'));

  const all = await runFolder('.request/mixed');
  assert.deepEqual(all.entries.map(entry => entry.outcome), ['error', 'error', 'success', 'warning']);
  assert.deepEqual([all.summary.requests, all.summary.failedRequests], [4, 2]);

  seen = [];
  const stopping = await runFolder('.request/mixed', { stopOnFailure: true });
  assert.deepEqual(seen, ['GET /status/500']);
  assert.equal(stopping.summary.stoppedBecause, 'Stopped at the first failure: "1-bad".');
});

test('a 404 alone is not a failure for "stop at the first failure"', async () => {
  await write('.request/soft/1-notfound.json', request('1-notfound', '/status/404'));
  await write('.request/soft/2-ok.json', request('2-ok', '/ok'));
  const { summary } = await runFolder('.request/soft', { stopOnFailure: true });
  assert.equal(summary.requests, 2);
  assert.equal(summary.stoppedBecause, undefined);
});

test('broken request files, script errors and skipped requests are reported per request', async () => {
  await write('.request/odd/1-skip.json', request('1-skip', '/skip', { pre: 'fer.execution.skipRequest();' }));
  await write('.request/odd/2-error.json', request('2-error', '/error', { pre: "throw new Error('pre broke');" }));
  await write('.request/odd/3-ok.json', request('3-ok', '/ok'));
  fs.writeFileSync(path.join(root, '.request', 'odd', '4-broken.json'), '{ nope');

  const tree = await files.readRequestTree();
  // The tree lists the broken file too (marked invalid); here it is run on purpose.
  const requestPaths = listPaths(tree);
  const entries: FolderRunEntry[] = [];
  const summary = await folderRunner.run({
    folderPath: '.request/odd',
    requestPaths,
    readRequest: requestPath => files.readRequestFile(requestPath),
    requestOptions: () => ({}),
    onEntry: entry => entries.push(entry)
  });

  assert.deepEqual(seen, ['GET /ok']);
  assert.deepEqual(entries.map(entry => [entry.name, entry.outcome]), [['1-skip', 'skipped'], ['2-error', 'error'], ['3-ok', 'success'], ['4-broken', 'error']]);
  assert.match(entries[1].message ?? '', /Pre script error \(line 1\): pre broke/);
  assert.match(entries[3].message ?? '', /is not valid JSON/);
  assert.deepEqual([summary.requests, summary.failedRequests], [4, 2]);
});

test('a run can be cancelled while a request is in flight', async () => {
  await write('.request/slow/1-fast.json', request('1-fast', '/fast'));
  await write('.request/slow/2-slow.json', request('2-slow', '/slow'));
  await write('.request/slow/3-never.json', request('3-never', '/never'));

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 400);
  const started = Date.now();
  const { summary, entries } = await runFolder('.request/slow', { signal: controller.signal });
  assert.ok(Date.now() - started < 2500);
  assert.equal(summary.cancelled, true);
  assert.deepEqual(entries.map(entry => entry.outcome), ['success', 'cancelled']);
  assert.ok(!seen.includes('GET /never'));
});

test('an empty folder runs nothing', async () => {
  await files.createRequestFolder('.request/empty');
  const { summary, entries } = await runFolder('.request/empty');
  assert.deepEqual(entries, []);
  assert.equal(summary.requests, 0);
});
