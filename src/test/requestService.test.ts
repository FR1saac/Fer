import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'http';
import * as zlib from 'zlib';
import { AddressInfo } from 'net';
import { matchesNoProxy, parseHttpUrl, RequestCancelledError, RequestService } from '../services/RequestService';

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

      if (url.startsWith('/echo')) return json(200, { method: req.method, url, body });
      if (url === '/redirect-302') { res.writeHead(302, { Location: '/echo?from=302' }); return res.end(); }
      if (url === '/redirect-307') { res.writeHead(307, { Location: '/echo?from=307' }); return res.end(); }
      if (url === '/redirect-303') { res.writeHead(303, { Location: '/echo?from=303' }); return res.end(); }
      if (url === '/loop') { res.writeHead(302, { Location: '/loop' }); return res.end(); }
      if (url === '/gzip') { res.writeHead(200, { 'Content-Encoding': 'gzip' }); return res.end(zlib.gzipSync('{"gz":true}')); }
      if (url === '/brotli') { res.writeHead(200, { 'Content-Encoding': 'br' }); return res.end(zlib.brotliCompressSync('{"br":true}')); }
      if (url === '/fake-gzip') { res.writeHead(200, { 'Content-Encoding': 'gzip' }); return res.end('plain text'); }
      if (url === '/latin1') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=iso-8859-1' }); return res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); }
      if (url === '/cookies') { res.writeHead(204, { 'Set-Cookie': ['a=1', 'b=2'] }); return res.end(); }
      if (url === '/slow') { setTimeout(() => json(200, { slow: true }), 3000); return undefined; }
      return json(404, { error: 'not found' });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

function lastSeen(): SeenRequest {
  return seen[seen.length - 1];
}

test('parseHttpUrl adds http:// and rejects other protocols', () => {
  assert.equal(parseHttpUrl('localhost:3000/users').toString(), 'http://localhost:3000/users');
  assert.equal(parseHttpUrl('  example.com/a?b=1 ').toString(), 'http://example.com/a?b=1');
  assert.equal(parseHttpUrl('HTTPS://Example.com').protocol, 'https:');
  assert.throws(() => parseHttpUrl('ftp://example.com'), /Unsupported protocol/);
  assert.throws(() => parseHttpUrl(''), /empty/);
  assert.throws(() => parseHttpUrl('http://'), /not a valid URL/);
});

test('matchesNoProxy', () => {
  assert.equal(matchesNoProxy('api.example.com', 'localhost, .example.com'), true);
  assert.equal(matchesNoProxy('api.example.com', '*.example.com'), true);
  assert.equal(matchesNoProxy('example.com', 'example.com:8080'), true);
  assert.equal(matchesNoProxy('notexample.com', 'example.com'), false);
  assert.equal(matchesNoProxy('anything', '*'), true);
});

test('sends method, headers and body, with sensible default headers', async () => {
  const service = new RequestService();
  service.setUserAgent('Fer/test');
  const body = JSON.stringify({ name: 'Ada', emoji: 'caf' + String.fromCharCode(0xe9) });
  const result = await service.send({ method: 'post', url: `${baseUrl}/echo`, headers: { 'X-Test': 'yes' }, body });

  assert.equal(result.status, 200);
  assert.equal(result.statusText, 'OK');
  assert.equal(result.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(result.body).body, body);
  assert.equal(result.size, Buffer.byteLength(result.body));

  const request = lastSeen();
  assert.equal(request.method, 'POST');
  assert.equal(request.headers['x-test'], 'yes');
  assert.equal(request.headers['user-agent'], 'Fer/test');
  assert.equal(request.headers.accept, '*/*');
  assert.equal(request.headers['content-length'], String(Buffer.byteLength(body)));
  assert.equal(request.headers['transfer-encoding'], undefined);
});

test('DELETE requests: with a body, without a body, and with a query string', async () => {
  const service = new RequestService();

  // With a body: the server must be able to read it, which needs a Content-Length.
  // (Node sends no length at all for DELETE unless it is set explicitly.)
  const body = JSON.stringify({ reason: 'cleanup', ids: [1, 2, 3] });
  const withBody = await service.send({ method: 'DELETE', url: `${baseUrl}/echo/users/7`, headers: { 'Content-Type': 'application/json' }, body });
  assert.equal(withBody.status, 200);
  assert.deepEqual(JSON.parse(withBody.body), { method: 'DELETE', url: '/echo/users/7', body });
  assert.equal(lastSeen().headers['content-length'], String(Buffer.byteLength(body)));
  assert.equal(lastSeen().headers['content-type'], 'application/json');

  // Without a body: nothing is sent and no length is claimed.
  const withoutBody = await service.send({ method: 'delete', url: `${baseUrl}/echo/users/8?force=true`, headers: {} });
  assert.deepEqual(JSON.parse(withoutBody.body), { method: 'DELETE', url: '/echo/users/8?force=true', body: '' });
  assert.equal(lastSeen().headers['content-length'], undefined);
  assert.equal(lastSeen().headers['transfer-encoding'], undefined);

  // An empty text body counts as no body.
  await service.send({ method: 'DELETE', url: `${baseUrl}/echo/users/9`, headers: {}, body: '' });
  assert.equal(lastSeen().body, '');
  assert.equal(lastSeen().headers['content-length'], undefined);

  // Several in a row on fresh connections all arrive intact.
  for (const id of [1, 2, 3]) {
    const result = await service.send({ method: 'DELETE', url: `${baseUrl}/echo/items/${id}`, headers: {}, body: `{"id":${id}}` });
    assert.equal(JSON.parse(result.body).body, `{"id":${id}}`);
  }
});

test('every method delivers its body: GET, PUT, PATCH, OPTIONS, DELETE', async () => {
  const service = new RequestService();
  for (const method of ['GET', 'PUT', 'PATCH', 'OPTIONS', 'DELETE']) {
    const result = await service.send({ method, url: `${baseUrl}/echo`, headers: {}, body: `body of ${method}` });
    assert.deepEqual(JSON.parse(result.body), { method, url: '/echo', body: `body of ${method}` }, method);
  }
  const head = await service.send({ method: 'HEAD', url: `${baseUrl}/echo`, headers: {} });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('a redirect keeps a DELETE a DELETE (only 303 turns it into GET)', async () => {
  const service = new RequestService();
  const kept = await service.send({ method: 'DELETE', url: `${baseUrl}/redirect-302`, headers: {}, body: '{"a":1}' });
  assert.deepEqual(JSON.parse(kept.body), { method: 'DELETE', url: '/echo?from=302', body: '{"a":1}' });
  const changed = await service.send({ method: 'DELETE', url: `${baseUrl}/redirect-303`, headers: {}, body: '{"a":1}' });
  assert.deepEqual(JSON.parse(changed.body), { method: 'GET', url: '/echo?from=303', body: '' });
});

test('user supplied headers win over the defaults', async () => {
  await new RequestService().send({ method: 'GET', url: `${baseUrl}/echo`, headers: { 'user-agent': 'mine', ACCEPT: 'text/plain' } });
  assert.equal(lastSeen().headers['user-agent'], 'mine');
  assert.equal(lastSeen().headers.accept, 'text/plain');
});

test('a 302 turns a POST into a GET without a body', async () => {
  const result = await new RequestService().send({
    method: 'POST',
    url: `${baseUrl}/redirect-302`,
    headers: { 'Content-Type': 'application/json' },
    body: '{"a":1}'
  });
  assert.deepEqual(JSON.parse(result.body), { method: 'GET', url: '/echo?from=302', body: '' });
  assert.equal(lastSeen().headers['content-type'], undefined);
  assert.equal(result.finalUrl, `${baseUrl}/echo?from=302`);
});

test('a 307 replays the request unchanged', async () => {
  const result = await new RequestService().send({ method: 'POST', url: `${baseUrl}/redirect-307`, headers: {}, body: '{"a":1}' });
  assert.deepEqual(JSON.parse(result.body), { method: 'POST', url: '/echo?from=307', body: '{"a":1}' });
});

test('a 303 turns a PUT into a GET', async () => {
  const result = await new RequestService().send({ method: 'PUT', url: `${baseUrl}/redirect-303`, headers: {}, body: 'x' });
  assert.equal(JSON.parse(result.body).method, 'GET');
});

test('redirect loops stop with an error', async () => {
  await assert.rejects(new RequestService().send({ method: 'GET', url: `${baseUrl}/loop`, headers: {} }), /Too many redirects/);
});

test('compressed responses are decoded', async () => {
  const service = new RequestService();
  assert.equal((await service.send({ method: 'GET', url: `${baseUrl}/gzip`, headers: {} })).body, '{"gz":true}');
  assert.equal((await service.send({ method: 'GET', url: `${baseUrl}/brotli`, headers: {} })).body, '{"br":true}');
  assert.equal((await service.send({ method: 'GET', url: `${baseUrl}/fake-gzip`, headers: {} })).body, 'plain text');
});

test('the response charset is respected', async () => {
  const result = await new RequestService().send({ method: 'GET', url: `${baseUrl}/latin1`, headers: {} });
  assert.equal(result.body, 'caf' + String.fromCharCode(0xe9));
});

test('multiple Set-Cookie headers stay separate lines', async () => {
  const result = await new RequestService().send({ method: 'GET', url: `${baseUrl}/cookies`, headers: {} });
  assert.equal(result.status, 204);
  assert.equal(result.headers['set-cookie'], 'a=1\nb=2');
  assert.equal(result.body, '');
});

test('a request can be cancelled', async () => {
  const controller = new AbortController();
  const pending = new RequestService().send({ method: 'GET', url: `${baseUrl}/slow`, headers: {} }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(pending, (error: unknown) => error instanceof RequestCancelledError);

  controller.abort();
  await assert.rejects(
    new RequestService().send({ method: 'GET', url: `${baseUrl}/echo`, headers: {} }, { signal: controller.signal }),
    (error: unknown) => error instanceof RequestCancelledError
  );
});

test('the timeout produces a helpful message', async () => {
  const service = new RequestService();
  service.setTimeoutMs(200);
  await assert.rejects(service.send({ method: 'GET', url: `${baseUrl}/slow`, headers: {} }), /timed out after 200 ms/);
});

test('connection errors are explained', async () => {
  await assert.rejects(new RequestService().send({ method: 'GET', url: 'http://127.0.0.1:1/x', headers: {} }), /Connection refused/);
});
