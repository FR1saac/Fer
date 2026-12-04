import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'http';
import { AddressInfo } from 'net';
import { ScriptCancelledError, ScriptEngine, ScriptExecutionError, ScriptRunInput, ScriptRunResult } from '../services/ScriptEngine';

interface SeenRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let server: http.Server;
let baseUrl: string;
const seen: SeenRequest[] = [];

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = req.url ?? '';
      seen.push({ method: req.method ?? '', url, headers: req.headers, body });
      const json = (status: number, value: unknown, headers: http.OutgoingHttpHeaders = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify(value));
      };
      if (url.startsWith('/echo')) return json(200, { method: req.method, url, headers: req.headers, body });
      if (url === '/login') return json(200, { token: 'tok-123' }, { 'Set-Cookie': ['session=abc; Path=/', 'theme=dark; Path=/'] });
      if (url === '/me') return json(req.headers.cookie?.includes('session=abc') ? 200 : 401, { cookie: req.headers.cookie ?? null });
      if (url === '/slow') { setTimeout(() => json(200, { slow: true }), 3000); return undefined; }
      if (url === '/users') return json(200, { users: [{ id: 1, name: 'Ada' }, { id: 2, name: 'Linus' }], total: 2 });
      return json(404, { error: 'not found' });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

const engine = new ScriptEngine();

function input(script: string, overrides: Partial<ScriptRunInput> = {}): ScriptRunInput {
  return {
    script,
    phase: 'test',
    variables: {
      environmentName: 'dev',
      environment: { baseUrl, apiKey: 'env-key', shared: 'from-environment' },
      globals: { shared: 'from-globals', onlyGlobal: 'g' },
      collection: { shared: 'from-collection', onlyCollection: 'c' },
      local: {}
    },
    request: { method: 'POST', url: '{{baseUrl}}/users?page=1&size=20', headers: { 'Content-Type': 'application/json', 'X-Old': '1' }, body: '{"name":"Ada"}' },
    response: {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json', 'x-request-id': 'abc', 'set-cookie': 'sid=1; Path=/\nlang=en' },
      body: '{"id":7,"user":{"name":"Ada","tags":["a","b"]},"ok":true}',
      timeMs: 120,
      size: 57
    },
    info: { requestName: 'create-user', requestId: '.request/create-user.json' },
    network: {},
    cookies: [],
    ...overrides
  };
}

const run = (script: string, overrides: Partial<ScriptRunInput> = {}) => engine.run(input(script, overrides));

/** Runs a script that is expected to fail and returns the error. */
async function failure(script: string, overrides: Partial<ScriptRunInput> = {}, runner = engine): Promise<ScriptExecutionError> {
  try {
    await runner.run(input(script, overrides));
  } catch (error) {
    assert.ok(error instanceof ScriptExecutionError, `expected a ScriptExecutionError, got ${error}`);
    return error;
  }
  throw new assert.AssertionError({ message: 'the script was expected to fail' });
}

const testNames = (result: ScriptRunResult) => result.tests.map(item => `${item.skipped ? 'SKIP' : item.passed ? 'PASS' : 'FAIL'} ${item.name}`);

// ------------------------------------------------------------- language --

test('an empty script does nothing', async () => {
  const result = await run('   ');
  assert.deepEqual(result.logs, []);
  assert.deepEqual(result.tests, []);
});

test('loops of every kind', async () => {
  const result = await run(`
    let sum = 0;
    for (let i = 1; i <= 100; i++) { sum += i; }
    print('for', sum);

    let n = 0;
    while (n < 5) { n++; }
    print('while', n);

    let d = 10;
    do { d--; } while (d > 7);
    print('do-while', d);

    const names = [];
    for (const user of [{ name: 'Ada' }, { name: 'Linus' }]) { names.push(user.name); }
    print('for-of', names.join(','));

    const keys = [];
    for (const key in { a: 1, b: 2 }) { keys.push(key); }
    print('for-in', keys.join(','));

    const grid = [];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        if (col === row) continue;
        if (row === 2) break;
        grid.push(row + ':' + col);
      }
    }
    print('nested', grid.join(' '));

    outer: for (let a = 0; a < 5; a++) {
      for (let b = 0; b < 5; b++) {
        if (a * b === 6) { print('label', a, b); break outer; }
      }
    }

    print('array', [1, 2, 3, 4].filter(x => x % 2 === 0).map(x => x * 10).reduce((total, x) => total + x, 0));
    let big = 0;
    for (let i = 0; i < 2000000; i++) { big += i % 7; }
    print('big', big);
  `);
  assert.deepEqual(result.logs, [
    'for 5050', 'while 5', 'do-while 7', 'for-of Ada,Linus', 'for-in a,b',
    'nested 0:1 0:2 1:0 1:2', 'label 2 3', 'array 60', 'big 5999995'
  ]);
});

test('modern JavaScript: functions, classes, destructuring, closures, error handling', async () => {
  const result = await run(`
    function factorial(n) { return n <= 1 ? 1 : n * factorial(n - 1); }
    const counter = (() => { let count = 0; return () => ++count; })();
    counter(); counter();

    class Shape { constructor(side) { this.side = side; } get area() { return this.side ** 2; } static of(side) { return new this(side); } }
    class Cube extends Shape { get volume() { return this.area * this.side; } }

    const { user: { name, tags: [first, ...rest] }, missing = 'default' } = response.json();
    const merged = { ...{ a: 1 }, b: 2, [name.toLowerCase()]: true };

    let caught;
    try { JSON.parse('{nope'); } catch (error) { caught = error.name; } finally { print('finally'); }

    function* numbers() { yield 1; yield 2; yield 3; }
    const map = new Map([['a', 1]]);
    const set = new Set([1, 1, 2]);

    print(factorial(10), counter(), Cube.of(3).volume, name, first, rest.length, missing);
    print(JSON.stringify(merged), caught, [...numbers()].join(''), map.get('a'), set.size);
    print(\`template \${1 + 1}\`, 'abc'.padStart(5, '*'), /a(\\d+)/.exec('a42')[1], response.json()?.nope?.deep ?? 'fallback');
    print(typeof BigInt(10), new Date(0).toISOString(), Math.max(...[1, 5, 3]), Number('12.5').toFixed(1), Symbol('s').toString());
  `);
  assert.deepEqual(result.logs, [
    'finally',
    '3628800 3 27 Ada a 1 default',
    '{"a":1,"b":2,"ada":true} SyntaxError 123 1 2',
    'template 2 **abc 42 fallback',
    'bigint 1970-01-01T00:00:00.000Z 5 12.5 Symbol(s)'
  ]);
});

test('async code: await at the top level, promises, timers', async () => {
  const result = await run(`
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    print('start');
    await wait(30);
    print('after wait');

    const values = await Promise.all([1, 2, 3].map(async n => { await wait(5); return n * 2; }));
    print('all', values.join(','));

    let ticks = 0;
    const interval = setInterval(() => {
      ticks++;
      if (ticks === 3) { clearInterval(interval); print('interval done', ticks); }
    }, 5);

    setTimeout(() => print('timeout fired'), 40);
    const cancelled = setTimeout(() => print('must not appear'), 10);
    clearTimeout(cancelled);

    Promise.resolve('micro').then(value => print(value));
    print('end of script');
  `);
  assert.deepEqual(result.logs, ['start', 'after wait', 'all 2,4,6', 'end of script', 'micro', 'interval done 3', 'timeout fired']);
});

test('the script waits for work it started, even without await', async () => {
  const result = await run(`
    setTimeout(() => {
      fer.environment.set('late', 'yes');
      print('late callback');
    }, 60);
  `);
  assert.deepEqual(result.logs, ['late callback']);
  assert.equal(result.variables.environment.late, 'yes');
});

test('console output formats values readably', async () => {
  const result = await run(`
    console.log('text', 1, true, null, undefined, { a: [1, 2] }, [1, 'b']);
    console.info('info'); console.debug('debug'); console.warn('careful'); console.error('bad', new Error('boom'));
    print(() => 1, new Error('plain'));
  `);
  assert.deepEqual(result.logs, [
    'text 1 true null undefined {"a":[1,2]} [1,"b"]',
    'info', 'debug', 'WARN: careful', 'ERROR: bad Error: boom',
    '[Function] Error: plain'
  ]);
});

// --------------------------------------------------------------- errors --

test('an endless loop is stopped and what was logged before is kept', async () => {
  const quick = new ScriptEngine();
  quick.setTimeoutMs(300);
  const started = Date.now();
  const error = await failure("print('before'); while (true) {}", {}, quick);
  assert.match(error.message, /stopped because it ran longer than 300 ms/);
  assert.deepEqual(error.partial?.logs, ['before']);
  assert.ok(Date.now() - started < 3000);
});

test('an endless loop inside a timer callback is stopped too', async () => {
  const quick = new ScriptEngine();
  quick.setTimeoutMs(300);
  const error = await failure("setTimeout(() => { print('in timer'); for (;;) {} }, 10);", {}, quick);
  assert.match(error.message, /stopped because it ran longer/);
  assert.deepEqual(error.partial?.logs, ['in timer']);
});

test('a timer that is never cleared and a promise that never settles run into the time limit', async () => {
  const quick = new ScriptEngine();
  quick.setTimeoutMs(250);
  assert.match((await failure('setInterval(() => {}, 20);', {}, quick)).message, /stopped because it ran longer/);
  assert.match((await failure('await new Promise(() => {});', {}, quick)).message, /waiting \(await\) for a promise that is never resolved/);
});

test('errors say what happened and on which line', async () => {
  const runtime = await failure("const a = 1;\n\nnotDefined.call();");
  assert.equal(runtime.message, 'ReferenceError: notDefined is not defined');
  assert.equal(runtime.line, 3);
  assert.equal(runtime.where, ' (line 3)');

  const thrown = await failure("print('x');\nthrow new Error('custom problem');");
  assert.equal(thrown.message, 'custom problem');
  assert.equal(thrown.line, 2);
  assert.deepEqual(thrown.partial?.logs, ['x']);

  const syntax = await failure('const = ;');
  assert.match(syntax.message, /^Syntax error: /);

  const firstLine = await failure('undefinedFunction();');
  assert.equal(firstLine.line, 1);
});

test('errors in callbacks and rejected promises fail the script', async () => {
  const inTimer = await failure("setTimeout(() => {\n  throw new Error('in timer');\n}, 5);");
  assert.equal(inTimer.message, 'in timer');
  assert.equal(inTimer.line, 2);

  const rejected = await failure("Promise.reject(new Error('nobody caught me'));");
  assert.equal(rejected.message, 'nobody caught me');

  const awaited = await failure("await Promise.reject(new TypeError('awaited'));");
  assert.equal(awaited.message, 'TypeError: awaited');
});

test('a running script can be cancelled', async () => {
  const controller = new AbortController();
  const pending = engine.run(input('await new Promise(resolve => setTimeout(resolve, 5000));'), controller.signal);
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(pending, (error: unknown) => error instanceof ScriptCancelledError);
});

// ------------------------------------------------------------ variables --

test('fer.environment: get, set, has, unset, toObject, replaceIn, name', async () => {
  const result = await run(`
    print(fer.environment.name, fer.environment.get('apiKey'), fer.environment.has('apiKey'), fer.environment.has('nope'), fer.environment.get('nope'));
    fer.environment.set('token', 'abc');
    fer.environment.set('count', 5);
    fer.environment.set('obj', { a: [1, 2] });
    fer.environment.set('flag', true);
    print(typeof fer.environment.get('count'), fer.environment.get('obj').a.length);
    fer.environment.unset('apiKey');
    print(Object.keys(fer.environment.toObject()).sort().join(','));
    print(fer.environment.replaceIn('{{token}}-{{count}}-{{missing}}'));
  `);
  assert.deepEqual(result.logs, [
    'dev env-key true false undefined',
    'number 2',
    'baseUrl,count,flag,obj,shared,token',
    'abc-5-'
  ]);
  assert.deepEqual(result.variables.environment, { baseUrl, shared: 'from-environment', token: 'abc', count: '5', obj: '{"a":[1,2]}', flag: 'true' });
});

test('fer.environment.clear, fer.globals and fer.collectionVariables', async () => {
  const result = await run(`
    fer.globals.set('g2', 'two');
    fer.globals.unset('onlyGlobal');
    fer.collectionVariables.set('c2', 2);
    print(fer.globals.get('shared'), fer.collectionVariables.get('shared'), fer.collectionVariables.has('c2'));
    fer.environment.clear();
    print(JSON.stringify(fer.environment.toObject()));
  `);
  assert.deepEqual(result.logs, ['from-globals from-collection true', '{}']);
  assert.deepEqual(result.variables.environment, {});
  assert.deepEqual(result.variables.globals, { shared: 'from-globals', g2: 'two' });
  assert.deepEqual(result.variables.collection, { shared: 'from-collection', onlyCollection: 'c', c2: '2' });
});

test('fer.variables: the narrowest scope wins, and set() is local to this send', async () => {
  const result = await run(`
    print(fer.variables.get('shared'), fer.variables.get('onlyCollection'), fer.variables.get('onlyGlobal'), fer.variables.get('nope'));
    fer.variables.set('shared', 'from-local');
    fer.variables.set('temp', { deep: true });
    print(fer.variables.get('shared'), fer.variables.has('temp'), fer.variables.has('nope'));
    print(fer.variables.replaceIn('{{shared}}/{{onlyGlobal}}/{{apiKey}}'));
    const all = fer.variables.toObject();
    print(all.shared, all.onlyGlobal, all.onlyCollection, all.apiKey);
    fer.variables.unset('shared');
    print(fer.variables.get('shared'));
  `);
  assert.deepEqual(result.logs, [
    'from-environment c g undefined',
    'from-local true false',
    'from-local/g/env-key',
    'from-local g c env-key',
    'from-environment'
  ]);
  assert.deepEqual(result.variables.local, { temp: { deep: true } });
  assert.equal(result.variables.environment.shared, 'from-environment', 'local values never leak into the environment');
});

test('local variables arrive from the pre script', async () => {
  const result = await run("print(fer.variables.get('fromPre'), fer.variables.replaceIn('{{fromPre}}'));", {
    variables: { environment: {}, globals: {}, collection: {}, local: { fromPre: 'hello' } }
  });
  assert.deepEqual(result.logs, ['hello hello']);
});

test('dynamic variables work in replaceIn', async () => {
  const result = await run(`
    const guid = fer.variables.replaceIn('{{$guid}}');
    const stamp = Number(fer.variables.replaceIn('{{$timestamp}}'));
    const number = Number(fer.variables.replaceIn('{{$randomInt}}'));
    const email = fer.environment.replaceIn('{{$randomEmail}}');
    print(/^[0-9a-f-]{36}$/.test(guid), Math.abs(stamp - Date.now() / 1000) < 5, number >= 0 && number <= 1000, /^[^@ ]+@[^@ ]+$/.test(email));
    print(fer.variables.replaceIn('{{$randomFirstName}} {{$randomLastName}}').split(' ').length >= 2, fer.variables.replaceIn('[{{$nothingLikeThis}}]'));
  `);
  assert.deepEqual(result.logs, ['true true true true', 'true []']);
});

// -------------------------------------------------------------- request --

test('fer.request: read and change method, URL, query, headers and body', async () => {
  const result = await run(`
    print(fer.request.method, fer.request.url.toString(), fer.request.name, fer.request.id);
    print(fer.request.url.getHost(), fer.request.url.getPath(), fer.request.url.getQueryString(), fer.request.url.query.get('size'));
    print(fer.request.headers.get('content-type'), fer.request.headers.has('X-Old'), fer.request.headers.count(), fer.request.body.raw);

    fer.request.method = 'put';
    fer.request.url.query.add({ key: 'sort', value: 'name' });
    fer.request.url.query.remove('page');
    fer.request.url.query.upsert({ key: 'size', value: '50' });
    fer.request.url.addQueryParams('a=1&b=2');
    fer.request.url.removeQueryParams(['b']);
    fer.request.headers.add({ key: 'X-New', value: 'yes' });
    fer.request.headers.upsert({ key: 'content-type', value: 'text/plain' });
    fer.request.headers.remove('x-old');
    fer.request.headers.add('X-Text: from text');
    fer.request.body.update({ changed: true });

    print(fer.request.url.toString());
    print(fer.request.headers.all().map(h => h.key + '=' + h.value).join('|'));
    const seenHeaders = [];
    fer.request.headers.each(header => seenHeaders.push(header.key));
    print(seenHeaders.length, JSON.stringify(fer.request.headers.toObject()['X-New']), fer.request.body.toString());
  `, { phase: 'prerequest', response: undefined });

  assert.deepEqual(result.logs, [
    'POST {{baseUrl}}/users?page=1&size=20 create-user .request/create-user.json',
    '{{baseUrl}} /users page=1&size=20 20',
    'application/json true 2 {"name":"Ada"}',
    '{{baseUrl}}/users?size=50&sort=name&a=1',
    'Content-Type=text/plain|X-New=yes|X-Text=from text',
    '3 "yes" {"changed":true}'
  ]);
  assert.deepEqual(result.request, {
    method: 'PUT',
    url: '{{baseUrl}}/users?size=50&sort=name&a=1',
    headers: { 'Content-Type': 'text/plain', 'X-New': 'yes', 'X-Text': 'from text' },
    body: '{"changed":true}'
  });
});

test('fer.request.url can be replaced and taken apart', async () => {
  const result = await run(`
    fer.request.url = 'https://user:pw@api.example.com:8443/v1/items/5?x=1#frag';
    const url = fer.request.url;
    print(url.protocol, url.host.join('.'), url.port, url.path.join('/'), url.hash, url.getRemote(), url.getPathWithQuery());
    url.update('http://localhost/a');
    url.port = 3000;
    url.path = ['b', 'c'];
    url.protocol = 'https';
    print(String(fer.request.url), JSON.stringify(fer.request.url));
  `, { phase: 'prerequest', response: undefined });
  assert.deepEqual(result.logs, [
    'https api.example.com 8443 v1/items/5 frag api.example.com:8443 /v1/items/5?x=1',
    'https://localhost:3000/b/c "https://localhost:3000/b/c"'
  ]);
  assert.equal(result.request.url, 'https://localhost:3000/b/c');
});

test("Fer's original request object still works next to fer.request", async () => {
  const result = await run(`
    request.headers['X-Legacy'] = 'kept';
    request.body = JSON.stringify({ legacy: true });
    request.url = request.url + '&legacy=1';
    print(fer.request.headers.get('x-legacy'), fer.request.body.raw, fer.request.url.query.get('legacy'));
  `, { phase: 'prerequest', response: undefined });
  assert.deepEqual(result.logs, ['kept {"legacy":true} 1']);
  assert.equal(result.request.headers['X-Legacy'], 'kept');
});

// ------------------------------------------------------------- response --

test('fer.response: code, status, headers, body, time, size, cookies', async () => {
  const result = await run(`
    print(fer.response.code, fer.response.status, fer.response.reason(), fer.response.responseTime, fer.response.responseSize);
    print(fer.response.headers.get('Content-Type'), fer.response.headers.has('X-Request-Id'), fer.response.headers.count());
    print(fer.response.text().length, fer.response.json().user.name, fer.response.json().user.tags.length);
    print(fer.response.cookies.get('sid'), fer.response.cookies.has('lang'), fer.response.size().body);
    print(response.status, response.statusText, response.json().id, responseBody.length, responseCode.code, responseTime);
  `);
  assert.deepEqual(result.logs, [
    '200 OK OK 120 57',
    'application/json true 3',
    '57 Ada 2',
    '1 true 57',
    '200 OK 7 57 200 120'
  ]);
});

test('fer.response is not available in the pre script, and json() explains bad JSON', async () => {
  const pre = await run("print(typeof fer.response, fer.info.eventName);", { phase: 'prerequest', response: undefined });
  assert.deepEqual(pre.logs, ['undefined prerequest']);

  const error = await failure('fer.response.json();', { response: { status: 200, statusText: 'OK', headers: {}, body: '<html>', timeMs: 1, size: 6 } });
  assert.match(error.message, /^JSONError: The response body is not valid JSON/);
});

// ---------------------------------------------------------------- tests --

test('fer.test records passes and failures and keeps going', async () => {
  const result = await run(`
    fer.test('status is 200', () => { fer.expect(fer.response.code).to.equal(200); });
    fer.test('this one fails', () => { fer.expect(fer.response.code).to.equal(201); });
    fer.test('throws a plain error', () => { throw new Error('plain'); });
    fer.test('still runs after failures', function () { fer.expect(true).to.be.true; });
    fer.test.skip('not ready yet', () => { throw new Error('never runs'); });
    print('tests so far', fer.test.index());
  `);
  assert.deepEqual(testNames(result), [
    'PASS status is 200', 'FAIL this one fails', 'FAIL throws a plain error', 'PASS still runs after failures', 'SKIP not ready yet'
  ]);
  assert.equal(result.tests[1].error, 'AssertionError: expected 200 to equal 201');
  assert.equal(result.tests[2].error, 'plain');
  assert.deepEqual(result.logs, ['tests so far 5']);
});

test('fer.test supports async functions and done callbacks', async () => {
  const result = await run(`
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    fer.test('async pass', async () => { await wait(20); fer.expect(1).to.equal(1); });
    fer.test('async fail', async () => { await wait(10); fer.expect(1).to.equal(2); });
    fer.test('done pass', done => { setTimeout(() => done(), 15); });
    fer.test('done fail', done => { setTimeout(() => done(new Error('told to fail')), 5); });
  `);
  assert.deepEqual(testNames(result), ['PASS async pass', 'FAIL async fail', 'PASS done pass', 'FAIL done fail']);
  assert.equal(result.tests[3].error, 'told to fail');
});

test('fer.expect: the Chai assertions', async () => {
  const result = await run(`
    const data = fer.response.json();
    fer.test('chai', () => {
      fer.expect(data.id).to.equal(7).and.to.be.a('number').and.to.be.above(5).and.below(10);
      fer.expect(data).to.have.property('user').that.is.an('object');
      fer.expect(data).to.have.nested.property('user.tags[1]', 'b');
      fer.expect(data.user).to.deep.equal({ name: 'Ada', tags: ['a', 'b'] });
      fer.expect(data.user.tags).to.be.an('array').that.includes('a').and.has.lengthOf(2);
      fer.expect(data.user.name).to.be.a('string').and.match(/^A/).and.include('da').and.not.be.empty;
      fer.expect(data).to.include.keys('id', 'ok');
      fer.expect(data.ok).to.be.true;
      fer.expect(data.nope).to.be.undefined;
      fer.expect(null).to.be.null;
      fer.expect([1, 2, 3]).to.have.members([3, 2, 1]);
      fer.expect(data.id).to.be.oneOf([5, 6, 7]);
      fer.expect(() => { throw new TypeError('bad'); }).to.throw(TypeError, 'bad');
      fer.expect({ a: 1 }).to.eql({ a: 1 });
      fer.expect(0.1 + 0.2).to.be.closeTo(0.3, 0.0001);
      fer.expect('x', 'custom message').to.be.ok;
    });
    fer.test('message', () => { fer.expect(data.id, 'the id').to.equal(8); });
    fer.test('fail', () => { fer.expect.fail('forced'); });
  `);
  assert.deepEqual(testNames(result), ['PASS chai', 'FAIL message', 'FAIL fail']);
  assert.equal(result.tests[1].error, 'AssertionError: the id: expected 7 to equal 8');
  assert.equal(result.tests[2].error, 'AssertionError: forced');
});

test('fer.response.to: the response assertions', async () => {
  const result = await run(`
    fer.test('positive', () => {
      fer.response.to.have.status(200);
      fer.response.to.have.status('OK');
      fer.response.to.be.ok;
      fer.response.to.be.success;
      fer.response.to.be.json;
      fer.response.to.be.withBody;
      fer.response.to.have.header('Content-Type');
      fer.response.to.have.header('content-type', 'application/json');
      fer.response.to.have.body();
      fer.response.to.have.body(/"id":7/);
      fer.response.to.have.jsonBody();
      fer.response.to.have.jsonBody('user.name');
      fer.response.to.have.jsonBody('user.tags[0]', 'a');
      fer.response.to.have.jsonBody({ id: 7, user: { name: 'Ada', tags: ['a', 'b'] }, ok: true });
      fer.response.to.have.jsonSchema({ type: 'object', required: ['id', 'user'], properties: { id: { type: 'number' }, user: { type: 'object', properties: { name: { type: 'string' } } } } });
      fer.response.to.have.responseTime.below(200);
      fer.expect(fer.response.responseTime).to.be.below(200);
      fer.expect(fer.response).to.have.status(200);
    });
    fer.test('negative', () => {
      fer.response.to.not.have.status(404);
      fer.response.to.not.be.error;
      fer.response.to.not.be.notFound;
      fer.response.to.not.have.header('X-Missing');
      fer.response.to.not.have.jsonBody('user.missing');
    });
    fer.test('wrong status', () => { fer.response.to.have.status(201); });
    fer.test('wrong header', () => { fer.response.to.have.header('X-Missing'); });
    fer.test('wrong json path', () => { fer.response.to.have.jsonBody('user.name', 'Bob'); });
    fer.test('wrong schema', () => { fer.response.to.have.jsonSchema({ type: 'object', properties: { id: { type: 'string' } } }); });
    fer.test('not an error', () => { fer.response.to.be.error; });
    fer.test('too slow', () => { fer.response.to.have.responseTime.below(100); });
  `);
  assert.deepEqual(testNames(result), [
    'PASS positive', 'PASS negative', 'FAIL wrong status', 'FAIL wrong header', 'FAIL wrong json path', 'FAIL wrong schema', 'FAIL not an error', 'FAIL too slow'
  ]);
  assert.equal(result.tests[2].error, 'AssertionError: expected response to have status code 201 but got 200');
  assert.equal(result.tests[3].error, "AssertionError: expected response to have header with key 'X-Missing'");
  assert.match(result.tests[4].error ?? '', /expected response body json at "user.name" to equal "Bob" but got "Ada"/);
  assert.match(result.tests[5].error ?? '', /expected data to satisfy schema/);
  assert.match(result.tests[7].error ?? '', /expected 120 to be below 100/);
});

test('old style tests[...] and postman.* helpers', async () => {
  const result = await run(`
    tests['status is 200'] = responseCode.code === 200;
    tests['body has id'] = responseBody.indexOf('"id"') !== -1;
    tests['this is false'] = responseCode.code === 500;
    postman.setEnvironmentVariable('legacyEnv', 'e');
    postman.setGlobalVariable('legacyGlobal', 'g');
    postman.clearEnvironmentVariable('apiKey');
    print(postman.getEnvironmentVariable('legacyEnv'), postman.getGlobalVariable('legacyGlobal'), postman.getResponseHeader('X-Request-Id'), environment.legacyEnv, JSON.parse(responseBody).id);
  `);
  assert.deepEqual(testNames(result), ['PASS status is 200', 'PASS body has id', 'FAIL this is false']);
  assert.deepEqual(result.logs, ['e g abc e 7']);
  assert.equal(result.variables.environment.legacyEnv, 'e');
  assert.equal(result.variables.environment.apiKey, undefined);
  assert.equal(result.variables.globals.legacyGlobal, 'g');
});

test("Fer's original helpers: env, assert, random, print", async () => {
  const result = await run(`
    env.set('id', String(random.int(5, 5)));
    env.set('gone', 'x'); env.delete('gone');
    assert.equal(response.status, 200, 'status');
    assert.true(true); assert.false(false); assert.exists(0); assert.notEqual(1, 2); assert.contains('abc', 'b');
    print(env.get('id'), random.uuid().length, random.string(8).length);
  `);
  assert.equal(result.logs[0], 'status - OK (expected=200, actual=200)');
  assert.equal(result.logs.length, 7);
  assert.equal(result.logs[6], '5 36 8');
  assert.equal(result.variables.environment.id, '5');
  assert.equal(result.variables.environment.gone, undefined);

  const error = await failure("print('before'); assert.equal(response.status, 201, 'want 201'); print('after');");
  assert.equal(error.message, 'want 201');
  assert.deepEqual(error.partial?.logs, ['before', 'want 201 - FAIL (expected=201, actual=200)']);
});

test('pm is the same object as fer', async () => {
  const result = await run(`
    pm.test('pasted from Postman', function () { pm.response.to.have.status(200); pm.expect(pm.response.json().id).to.eql(7); });
    pm.environment.set('fromPm', '1');
    print(pm === fer, pm.info.requestName, pm.variables.get('fromPm'));
  `);
  assert.deepEqual(testNames(result), ['PASS pasted from Postman']);
  assert.deepEqual(result.logs, ['true create-user 1']);
});

// ---------------------------------------------------------- sendRequest --

test('fer.sendRequest with a URL and a callback', async () => {
  const result = await run(`
    fer.sendRequest('{{baseUrl}}/users', (error, res) => {
      print(error, res.code, res.status, res.json().total, res.headers.get('content-type'), res.responseTime >= 0, res.responseSize > 0);
      fer.test('inner request', () => { fer.expect(res).to.have.status(200); res.to.have.jsonBody('users[1].name', 'Linus'); });
      fer.environment.set('firstUser', res.json().users[0].name);
    });
    print('sent');
  `);
  assert.deepEqual(result.logs, ['sent', 'null 200 OK 2 application/json true true']);
  assert.deepEqual(testNames(result), ['PASS inner request']);
  assert.equal(result.variables.environment.firstUser, 'Ada');
});

test('fer.sendRequest with await, and a full request object', async () => {
  const result = await run(`
    const res = await fer.sendRequest({
      url: '{{baseUrl}}/echo?key={{apiKey}}',
      method: 'post',
      header: { 'Content-Type': 'application/json', 'X-Key': '{{apiKey}}' },
      body: { mode: 'raw', raw: JSON.stringify({ name: 'Ada', key: '{{apiKey}}' }) }
    });
    const echoed = res.json();
    print(echoed.method, echoed.url, echoed.headers['x-key'], echoed.body);

    const list = await pm.sendRequest({ url: fer.environment.get('baseUrl') + '/echo', method: 'PUT', header: [{ key: 'X-A', value: '1' }, { key: 'X-Off', value: 'no', disabled: true }], body: { mode: 'raw', raw: { object: true } } });
    print(list.json().method, list.json().headers['x-a'], list.json().headers['x-off'], list.json().headers['content-type'], list.json().body);
  `);
  assert.deepEqual(result.logs, [
    'POST /echo?key=env-key env-key {"name":"Ada","key":"env-key"}',
    'PUT 1 undefined application/json {"object":true}'
  ]);
});

test('fer.sendRequest body modes: urlencoded, formdata, graphql, plain object', async () => {
  const result = await run(`
    const form = await fer.sendRequest({ url: '{{baseUrl}}/echo', method: 'POST', body: { mode: 'urlencoded', urlencoded: [{ key: 'user name', value: 'Ada & co' }, { key: 'key', value: '{{apiKey}}' }] } });
    print(form.json().headers['content-type'], form.json().body);

    const multi = await fer.sendRequest({ url: '{{baseUrl}}/echo', method: 'POST', body: { mode: 'formdata', formdata: [{ key: 'field', value: 'value 1' }] } });
    print(multi.json().headers['content-type'].startsWith('multipart/form-data; boundary='), multi.json().body.includes('name="field"'), multi.json().body.includes('value 1'));

    const gql = await fer.sendRequest({ url: '{{baseUrl}}/echo', method: 'POST', body: { mode: 'graphql', graphql: { query: 'query { users { id } }', variables: '{"a":1}' } } });
    print(gql.json().body);

    const plain = await fer.sendRequest({ url: '{{baseUrl}}/echo', method: 'POST', body: { a: 1 } });
    print(plain.json().headers['content-type'], plain.json().body);

    const text = await fer.sendRequest({ url: '{{baseUrl}}/echo', method: 'POST', header: 'X-One: 1', body: 'raw text {{apiKey}}' });
    print(text.json().headers['x-one'], text.json().body);
  `);
  assert.deepEqual(result.logs, [
    'application/x-www-form-urlencoded user%20name=Ada%20%26%20co&key=env-key',
    'true true true',
    '{"query":"query { users { id } }","variables":{"a":1}}',
    'application/json {"a":1}',
    '1 raw text env-key'
  ]);
});

test('fer.sendRequest reports failures to the callback, or rejects', async () => {
  const result = await run(`
    fer.sendRequest('http://127.0.0.1:1/nope', (error, res) => { print('callback', error.message.includes('Connection refused'), res); });
    try { await fer.sendRequest('http://127.0.0.1:1/nope'); } catch (error) { print('rejected', error.message.includes('Connection refused')); }
    const notFound = await fer.sendRequest('{{baseUrl}}/missing');
    print(notFound.code, notFound.status);
  `);
  assert.deepEqual(result.logs.sort(), ['404 Not Found', 'callback true undefined', 'rejected true']);

  const error = await failure('fer.sendRequest({ method: "GET" });');
  assert.match(error.message, /the request has no url/);
});

test('requests can be chained and run in loops', async () => {
  const result = await run(`
    const login = await fer.sendRequest({ url: '{{baseUrl}}/login', method: 'POST' });
    fer.environment.set('token', login.json().token);

    const names = [];
    for (const id of [1, 2, 3]) {
      const res = await fer.sendRequest({ url: '{{baseUrl}}/echo?id=' + id, header: { Authorization: 'Bearer {{token}}' } });
      names.push(res.json().url + ':' + res.json().headers.authorization);
    }
    print(names.join(' '));

    const parallel = await Promise.all([1, 2].map(n => fer.sendRequest('{{baseUrl}}/echo?p=' + n)));
    print(parallel.map(res => res.code).join(','));
  `);
  assert.deepEqual(result.logs, ['/echo?id=1:Bearer tok-123 /echo?id=2:Bearer tok-123 /echo?id=3:Bearer tok-123', '200,200']);
});

test('an error thrown inside a sendRequest callback fails the script', async () => {
  const error = await failure("fer.sendRequest('{{baseUrl}}/users', () => {\n  throw new Error('in callback');\n});");
  assert.equal(error.message, 'in callback');
  assert.equal(error.line, 2);
});

// -------------------------------------------------------------- cookies --

test('cookies set by a server are kept, sent back and readable', async () => {
  const result = await run(`
    const before = await fer.sendRequest('{{baseUrl}}/me');
    await fer.sendRequest({ url: '{{baseUrl}}/login', method: 'POST' });
    const afterLogin = await fer.sendRequest('{{baseUrl}}/me');
    print(before.code, afterLogin.code, afterLogin.json().cookie);

    const jar = fer.cookies.jar();
    print(await jar.get('{{baseUrl}}', 'session'));
    await jar.set('{{baseUrl}}', 'extra', 'value');
    jar.getAll('{{baseUrl}}', (error, cookies) => print(error, cookies.map(c => c.name).sort().join(',')));
    await jar.unset('{{baseUrl}}', 'theme');
    print((await jar.getAll('{{baseUrl}}')).map(c => c.name).sort().join(','));
  `);
  assert.deepEqual(result.logs, ['401 200 session=abc; theme=dark', 'abc', 'null extra,session,theme', 'extra,session']);
  assert.deepEqual(result.cookies.map(cookie => cookie.name).sort(), ['extra', 'session']);
});

test('fer.cookies shows the cookies that go with the request', async () => {
  const result = await run("print(fer.cookies.get('session'), fer.cookies.has('nope'), JSON.stringify(fer.cookies.toObject()));", {
    cookies: [
      { name: 'session', value: 'abc', domain: '127.0.0.1', hostOnly: true, path: '/', secure: false, httpOnly: false },
      { name: 'other', value: 'x', domain: 'example.com', hostOnly: true, path: '/', secure: false, httpOnly: false }
    ]
  });
  assert.deepEqual(result.logs, ['abc false {"session":"abc"}']);
});

// ------------------------------------------------------------ libraries --

test('the libraries Postman scripts use are available', async () => {
  const result = await run(`
    const _ = require('lodash');
    print(_.chunk([1, 2, 3, 4, 5], 2).length, _.get({ a: { b: [{ c: 3 }] } }, 'a.b[0].c'), _.uniq([1, 1, 2]).length, _.camelCase('hello world'));

    const moment = require('moment');
    print(moment('2024-01-31').add(1, 'month').format('YYYY-MM-DD'), moment.utc(0).format('YYYY'));

    const CryptoJS = require('crypto-js');
    print(CryptoJS.HmacSHA256('message', 'secret').toString(CryptoJS.enc.Hex));
    print(CryptoJS.MD5('hello').toString(), CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse('hello')));

    const { v4: uuidv4, validate } = require('uuid');
    print(validate(uuidv4()));

    const Ajv = require('ajv');
    const ajv = new Ajv();
    print(ajv.validate({ type: 'object', required: ['a'] }, { a: 1 }), ajv.validate({ type: 'object', required: ['a'] }, {}));

    const tv4 = require('tv4');
    print(tv4.validate({ a: 'x' }, { properties: { a: { type: 'string' } } }), tv4.validate({ a: 1 }, { properties: { a: { type: 'string' } } }));

    const cheerio = require('cheerio');
    const $ = cheerio.load('<ul><li class="x">one</li><li>two</li></ul>');
    print($('li').length, $('li.x').text());

    const { parse } = require('csv-parse/sync');
    print(JSON.stringify(parse('a,b\\n1,2', { columns: true })));

    const xml2js = require('xml2js');
    xml2js.parseString('<root><item id="1">text</item></root>', (error, parsed) => print(parsed.root.item[0]._, parsed.root.item[0].$.id));
    print(JSON.stringify(xml2Json('<user><name>Ada</name><age>36</age></user>')));

    const chai = require('chai');
    print(typeof chai.expect, btoa('hello'), atob('aGVsbG8='), Buffer.from('hi').toString('hex'), new URL('http://a.b/c?d=1').searchParams.get('d'));
    print(require('util').format('%s-%d', 'x', 5), require('path').posix.join('a', 'b'), require('querystring').stringify({ a: 1 }));
  `);
  assert.deepEqual(result.logs, [
    '3 3 2 helloWorld',
    '2024-02-29 1970',
    '8b5f48702995c1598c573db1e21866a9b825d4a794d169d7060a03605796360b',
    '5d41402abc4b2a76b9719d911017c592 aGVsbG8=',
    'true',
    'true false',
    'true false',
    '2 one',
    '[{"a":"1","b":"2"}]',
    'text 1',
    '{"user":{"name":"Ada","age":"36"}}',
    'function aGVsbG8= hello 6869 1',
    'x-5 a/b a=1'
  ]);
});

test('global shortcuts load on first use, and only listed modules can be required', async () => {
  const result = await run("print(_.sum([1, 2, 3]), CryptoJS.SHA1('a').toString().length, typeof moment, typeof tv4.validate, typeof cheerio.load);");
  assert.deepEqual(result.logs, ['6 40 function function function']);

  const error = await failure("require('fs');");
  assert.match(error.message, /Cannot find module 'fs'. Available: /);
  const noProcess = await run('print(typeof process, typeof module, typeof __dirname, typeof globalThis.fer);');
  assert.deepEqual(noProcess.logs, ['undefined undefined undefined object']);
});

// ------------------------------------------------------------ execution --

test('fer.execution.skipRequest stops the pre script and skips the send', async () => {
  const result = await run("print('before'); fer.execution.skipRequest(); print('never');", { phase: 'prerequest', response: undefined });
  assert.equal(result.skipRequest, true);
  assert.deepEqual(result.logs, ['before']);

  const error = await failure('fer.execution.skipRequest();');
  assert.match(error.message, /can only be used in the pre script/);
});

test('features Fer does not have say so clearly', async () => {
  const result = await run(`
    fer.execution.setNextRequest('other');
    fer.visualizer.set('<b>{{x}}</b>', { x: 1 });
    print(fer.iterationData.get('x'), JSON.stringify(fer.iterationData.toObject()), fer.info.iteration, fer.info.iterationCount);
    try { fer.vault.get('secret'); } catch (error) { print(error.message); }
    try { fer.require('@team/package'); } catch (error) { print(error.message); }
  `);
  assert.equal(result.nextRequest, 'other');
  assert.deepEqual(result.logs, [
    'WARN: fer.execution.setNextRequest("other") has no effect: Fer sends one request at a time.',
    'WARN: fer.visualizer is not available in Fer.',
    'undefined {} 0 1',
    'fer.vault is not available in Fer.',
    'fer.require (the Postman package library) is not available in Fer.'
  ]);
});
