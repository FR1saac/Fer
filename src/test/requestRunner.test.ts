import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'http';
import { AddressInfo } from 'net';
import { CookieJar } from '../services/CookieJar';
import { EnvironmentService } from '../services/EnvironmentService';
import {
  looksLikeGraphqlQuery,
  normalizeGraphqlRequest,
  parseHeadersText,
  RequestRunner,
  toHeaderObject
} from '../services/RequestRunner';
import { RequestService } from '../services/RequestService';
import { ScriptEngine } from '../services/ScriptEngine';
import { RequestFile } from '../types';

let server: http.Server;
let baseUrl: string;
let lastRequest: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string } | undefined;

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      lastRequest = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      const status = req.url?.startsWith('/status/') ? Number(req.url.split('/')[2]) : 200;
      const extraHeaders: http.OutgoingHttpHeaders = req.url === '/cookie' ? { 'Set-Cookie': 'sid=s1; Path=/' } : {};
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
      res.end(JSON.stringify({ token: 'tok-123', path: req.url }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

function setup(values: Record<string, string> | undefined = { apiKey: 'secret' }) {
  const environmentService = new EnvironmentService();
  if (values) {
    environmentService.setEnvironments([{ id: 'dev', values: { baseUrl, ...values } }]);
    environmentService.setActiveEnvironment('dev');
  }
  const runner = new RequestRunner(environmentService, new ScriptEngine(), new RequestService());
  return { environmentService, runner };
}

function request(overrides: Partial<RequestFile['request']> = {}, scripts: Partial<RequestFile['scripts']> = {}): RequestFile {
  return {
    name: 'test',
    request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '', ...overrides },
    scripts: { pre: '', after: '', ...scripts },
    ignoreSsl: false
  };
}

test('resolves variables in the URL, headers and body', async () => {
  const { runner } = setup();
  const result = await runner.run(request({
    method: 'POST',
    url: '{{baseUrl}}/users?key={{ apiKey }}',
    headers: { 'x-api-key': '{{apiKey}}', 'Content-Type': 'text/plain' },
    body: 'key={{apiKey}}'
  }));

  assert.equal(result.payload.status, 200);
  assert.equal(result.status, 'success');
  assert.equal(lastRequest?.url, '/users?key=secret');
  assert.equal(lastRequest?.headers['x-api-key'], 'secret');
  assert.equal(lastRequest?.body, 'key=secret');
  assert.deepEqual(result.payload.scriptOutput.logs, []);
});

test('undefined variables are reported in the script output', async () => {
  const { runner } = setup();
  const result = await runner.run(request({ url: '{{baseUrl}}/users?x={{nope}}' }));
  assert.equal(lastRequest?.url, '/users?x=');
  assert.deepEqual(result.payload.scriptOutput.logs, ['WARN: Undefined variable(s) were replaced with an empty value: nope']);
});

test('the pre script changes what is sent but never the request file', async () => {
  const { runner } = setup();
  const file = request(
    { method: 'POST', headers: { 'x-keep': '1' }, body: '{"original":true}' },
    { pre: "request.body = JSON.stringify({ injected: true }); request.headers['x-added'] = 'yes'; request.url = request.url + '?pre=1'; request.method = 'put';" }
  );
  const snapshot = structuredClone(file);

  await runner.run(file);

  assert.equal(lastRequest?.method, 'PUT');
  assert.equal(lastRequest?.url, '/users?pre=1');
  assert.equal(lastRequest?.body, '{"injected":true}');
  assert.equal(lastRequest?.headers['x-added'], 'yes');
  assert.equal(lastRequest?.headers['x-keep'], '1');
  assert.deepEqual(file, snapshot);
});

test('scripts share variables and the environment is persisted when it changed', async () => {
  const { runner, environmentService } = setup();
  let persisted = 0;
  const result = await runner.run(
    request({ url: '{{baseUrl}}/users?id={{id}}' }, {
      pre: "env.set('id', '42');",
      after: "env.set('token', response.json().token); assert.equal(response.status, 200, 'status');"
    }),
    { persistVariables: async () => { persisted++; } }
  );

  assert.equal(lastRequest?.url, '/users?id=42');
  assert.equal(environmentService.getValue('token'), 'tok-123');
  assert.equal(persisted, 2, 'once after the pre script, once after the after script');
  assert.deepEqual(result.payload.scriptOutput.logs, ['status - OK (expected=200, actual=200)']);
});

test('nothing is persisted when no variable changed', async () => {
  const { runner } = setup();
  let persisted = 0;
  await runner.run(request({}, { pre: "env.set('apiKey', 'secret'); env.get('apiKey');" }), { persistVariables: async () => { persisted++; } });
  assert.equal(persisted, 0);
});

test('a persistence failure is reported, not thrown', async () => {
  const { runner } = setup();
  const result = await runner.run(request({}, { pre: "env.set('x', '1');" }), {
    persistVariables: async () => { throw new Error('disk full'); }
  });
  assert.equal(result.payload.status, 200);
  assert.ok(result.payload.scriptOutput.logs.includes('Variables save error: disk full'));
});

test('the environment is saved only after the script that changed it', async () => {
  const { runner, environmentService } = setup();
  let persisted = 0;
  await runner.run(
    request({ url: '{{baseUrl}}/users' }, {
      pre: "fer.variables.set('onlyNow', 'x');",
      after: "fer.environment.set('fromAfter', 'E');"
    }),
    { persistVariables: async () => { persisted++; } }
  );
  assert.equal(persisted, 1);
  assert.equal(environmentService.getEnvironmentValues().fromAfter, 'E');
});

test('there are no global or collection variables', async () => {
  const { runner } = setup();
  const result = await runner.run(request({}, {
    after: "print(typeof fer.globals, typeof fer.collectionVariables, typeof postman.setGlobalVariable, typeof globals);"
  }));
  assert.deepEqual(result.payload.scriptOutput.logs, ['undefined undefined undefined undefined']);
});

test('fer.variables set in the pre script fill the request and reach the after script, without being saved', async () => {
  const { runner, environmentService } = setup();
  let persisted = 0;
  const result = await runner.run(
    request({ url: '{{baseUrl}}/users?once={{once}}', headers: { 'X-Once': '{{once}}' } }, {
      pre: "fer.variables.set('once', 'only-now');",
      after: "print('after sees', fer.variables.get('once'));"
    }),
    { persistVariables: async () => { persisted++; } }
  );
  assert.equal(lastRequest?.url, '/users?once=only-now');
  assert.equal(lastRequest?.headers['x-once'], 'only-now');
  assert.deepEqual(result.payload.scriptOutput.logs, ['after sees only-now']);
  assert.equal(persisted, 0);
  assert.equal(environmentService.getValue('once'), undefined);
});

test('test results from both scripts are returned, and a failed test marks the request', async () => {
  const { runner } = setup();
  const passing = await runner.run(request({}, {
    pre: "fer.test('pre check', () => { fer.expect(fer.request.method).to.equal('GET'); });",
    after: "fer.test('status', () => { fer.response.to.have.status(200); }); fer.test.skip('later', () => {});"
  }));
  assert.deepEqual(passing.payload.tests, [
    { name: 'pre check', passed: true },
    { name: 'status', passed: true },
    { name: 'later', passed: true, skipped: true }
  ]);
  assert.equal(passing.status, 'success');

  const failing = await runner.run(request({}, { after: "fer.test('wrong', () => { fer.response.to.have.status(201); });" }));
  assert.equal(failing.payload.status, 200);
  assert.equal(failing.status, 'error');
  assert.equal(failing.payload.tests[0].passed, false);
  assert.match(failing.payload.tests[0].error ?? '', /expected response to have status code 201 but got 200/);
});

test('fer.execution.skipRequest prevents the send', async () => {
  const { runner } = setup();
  lastRequest = undefined;
  const result = await runner.run(request({}, { pre: 'fer.execution.skipRequest();', after: "print('never');" }));
  assert.equal(lastRequest, undefined);
  assert.equal(result.payload.failed, true);
  assert.match(result.payload.body, /skipRequest/);
  assert.equal(result.status, undefined);
});

test('the pre script can use fer.request, and send its own requests first', async () => {
  const { runner } = setup();
  await runner.run(request({ method: 'POST', body: '{}' }, {
    pre: [
      "const login = await fer.sendRequest({ url: '{{baseUrl}}/login', method: 'POST' });",
      "fer.request.headers.upsert({ key: 'Authorization', value: 'Bearer ' + login.json().token });",
      "fer.request.url.addQueryParams({ signed: 'yes' });",
      "fer.request.body.update({ stamped: true });"
    ].join('\n')
  }));
  assert.equal(lastRequest?.url, '/users?signed=yes');
  assert.equal(lastRequest?.headers.authorization, 'Bearer tok-123');
  assert.equal(lastRequest?.body, '{"stamped":true}');
});

test('dynamic variables are filled in when sending', async () => {
  const { runner } = setup();
  await runner.run(request({ url: '{{baseUrl}}/users?id={{$guid}}&n={{$randomInt}}', method: 'POST', body: '{"email":"{{$randomEmail}}"}' }));
  assert.match(lastRequest?.url ?? '', /^\/users\?id=[0-9a-f-]{36}&n=\d+$/);
  assert.match(JSON.parse(lastRequest?.body ?? '{}').email, /^[^@ ]+@[^@ ]+$/);
});

test('cookies are remembered between sends when a jar is given', async () => {
  const { runner } = setup();
  const cookieJar = new CookieJar();
  await runner.run(request({ url: '{{baseUrl}}/cookie' }), { cookieJar });
  assert.equal(lastRequest?.headers.cookie, undefined);
  await runner.run(request({ url: '{{baseUrl}}/users' }, { after: "print('cookie', fer.cookies.get('sid'));" }), { cookieJar });
  assert.equal(lastRequest?.headers.cookie, 'sid=s1');

  const own = await runner.run(request({ url: '{{baseUrl}}/users', headers: { Cookie: 'mine=1' } }), { cookieJar });
  assert.equal(lastRequest?.headers.cookie, 'mine=1', 'a Cookie header written by hand is left alone');
  assert.equal(own.payload.status, 200);
});

test('a script that never ends is stopped and reported', async () => {
  const environmentService = new EnvironmentService();
  const scriptEngine = new ScriptEngine();
  scriptEngine.setTimeoutMs(300);
  const slowRunner = new RequestRunner(environmentService, scriptEngine, new RequestService());
  lastRequest = undefined;
  const result = await slowRunner.run(request({ url: `${baseUrl}/users` }, { pre: "print('started'); while (true) {}" }));
  assert.equal(lastRequest, undefined);
  assert.match(result.payload.body, /^Pre script error: The script was stopped because it ran longer than 300 ms/);
  assert.deepEqual(result.payload.scriptOutput.logs.slice(0, 1), ['started']);
});

test('works without any environment', async () => {
  const { runner } = setup(undefined);
  const result = await runner.run(request({ url: `${baseUrl}/users?v={{v}}` }, { pre: "env.set('v', 'runtime');" }));
  assert.equal(result.payload.status, 200);
  assert.equal(lastRequest?.url, '/users?v=runtime');
});

test('a failing pre script stops the send', async () => {
  const { runner } = setup();
  lastRequest = undefined;
  const result = await runner.run(request({}, { pre: "print('hello');\n\nthrow new Error('nope');" }));
  assert.equal(lastRequest, undefined);
  assert.equal(result.payload.failed, true);
  assert.equal(result.payload.body, 'Pre script error (line 3): nope');
  assert.deepEqual(result.payload.scriptOutput.logs, ['hello', 'Pre script error (line 3): nope']);
  assert.equal(result.status, 'error');
});

test('a failing after script marks the request as failed but keeps the response', async () => {
  const { runner } = setup();
  const result = await runner.run(request({}, { after: "assert.equal(response.status, 201, 'want 201');" }));
  assert.equal(result.payload.status, 200);
  assert.equal(result.status, 'error');
  assert.deepEqual(result.payload.scriptOutput.logs, [
    'want 201 - FAIL (expected=201, actual=200)',
    'After script error (line 1): want 201'
  ]);
});

test('status classification', async () => {
  const { runner } = setup();
  assert.equal((await runner.run(request({ url: '{{baseUrl}}/status/404' }))).status, 'warning');
  assert.equal((await runner.run(request({ url: '{{baseUrl}}/status/503' }))).status, 'error');
  assert.equal((await runner.run(request({ url: '{{baseUrl}}/status/201' }))).status, 'success');
});

test('validation problems are reported without sending', async () => {
  const { runner } = setup();
  lastRequest = undefined;
  const result = await runner.run(request({ method: 'FETCH', url: '  ', headers: '{ broken' }));
  assert.equal(lastRequest, undefined);
  assert.equal(result.payload.failed, true);
  assert.match(result.payload.body, /Request method must be one of/);
  assert.match(result.payload.body, /Request URL is required/);
  assert.match(result.payload.body, /Headers must be a valid JSON object/);
  assert.equal(result.status, undefined);
});

test('network failures mention undefined variables', async () => {
  const { runner } = setup();
  const result = await runner.run(request({ url: 'http://127.0.0.1:1/{{missingPath}}' }));
  assert.equal(result.payload.failed, true);
  assert.match(result.payload.body, /^Request failed: /);
  assert.match(result.payload.body, /Undefined variable\(s\): missingPath/);
});

test('cancelling reports a cancelled result', async () => {
  const { runner } = setup();
  const controller = new AbortController();
  controller.abort();
  const result = await runner.run(request(), { signal: controller.signal });
  assert.equal(result.cancelled, true);
  assert.equal(result.payload.body, 'Request cancelled.');
  assert.equal(result.status, undefined);
});

test('headers saved as text are parsed, including unquoted placeholders', async () => {
  const { runner } = setup();
  await runner.run(request({ headers: '{ "x-api-key": {{apiKey}}, "x-n": 5 }' }));
  assert.equal(lastRequest?.headers['x-api-key'], 'secret');
  assert.equal(lastRequest?.headers['x-n'], '5');
});

test('parseHeadersText and toHeaderObject', () => {
  assert.deepEqual(parseHeadersText('{"a":"1","b":2}'), { a: '1', b: '2' });
  assert.deepEqual(parseHeadersText('{ "k": {{ apiKey }} }'), { k: '{{ apiKey }}' });
  assert.throws(() => parseHeadersText('[]'), /valid JSON object/);
  assert.throws(() => parseHeadersText('nope'), /valid JSON object/);
  assert.deepEqual(toHeaderObject(''), {});
  assert.deepEqual(toHeaderObject(undefined), {});
  assert.deepEqual(toHeaderObject({ a: 1 as unknown as string }), { a: '1' });
});

test('GraphQL detection', () => {
  assert.equal(looksLikeGraphqlQuery('query { users { id } }'), true);
  assert.equal(looksLikeGraphqlQuery('  mutation Add($n: String!) { add(name: $n) { id } }'), true);
  assert.equal(looksLikeGraphqlQuery('{ users { id } }'), true);
  assert.equal(looksLikeGraphqlQuery('{"query":"{ users { id } }"}'), false);
  assert.equal(looksLikeGraphqlQuery('{"name": "Ada",}'), false, 'broken JSON is not GraphQL');
  assert.equal(looksLikeGraphqlQuery('{name: "Ada"}'), false, 'JSON with an unquoted key is not GraphQL');
  assert.equal(looksLikeGraphqlQuery('{ me: user { id } }'), true, 'a GraphQL alias is still GraphQL');
  assert.equal(looksLikeGraphqlQuery('[1, 2'), false);
  assert.equal(looksLikeGraphqlQuery('hello'), false);
});

test('GraphQL bodies are wrapped into a JSON envelope', () => {
  const wrapped = normalizeGraphqlRequest('query { users { id } }', { Authorization: 'Bearer x' });
  assert.deepEqual(JSON.parse(wrapped.body), { query: 'query { users { id } }' });
  assert.deepEqual(wrapped.headers, { Authorization: 'Bearer x', 'Content-Type': 'application/json', Accept: 'application/json' });

  const untouched = normalizeGraphqlRequest('query { users { id } }', { 'content-type': 'text/plain' });
  assert.equal(untouched.body, 'query { users { id } }');

  const json = normalizeGraphqlRequest('{"a":1}', {});
  assert.deepEqual(json, { body: '{"a":1}', headers: {} });
});
