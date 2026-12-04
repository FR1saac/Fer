import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { URL } from 'url';
import { CookieJar, parseSetCookie } from '../services/CookieJar';
import { joinUrl, splitUrl } from '../services/script/lists';
import { extractVariableNames, listDynamicVariableNames, replaceVariables, resolveDynamicVariable } from '../services/variables';

// ------------------------------------------------------------ variables --

test('replaceVariables fills values, trims names and reports what is missing', () => {
  const values: Record<string, unknown> = { a: 'A', n: 5, o: { x: 1 }, empty: '', nothing: null };
  const result = replaceVariables('{{a}}-{{ n }}-{{o}}-[{{empty}}]-[{{nothing}}]-{{missing}}-{{missing}}', name => values[name]);
  assert.equal(result.text, 'A-5-{"x":1}-[]-[]--');
  assert.deepEqual(result.missing, ['missing']);
});

test('a real variable wins over a dynamic one with the same name', () => {
  assert.equal(replaceVariables('{{$guid}}', name => (name === '$guid' ? 'mine' : undefined)).text, 'mine');
});

test('every dynamic variable produces a value', () => {
  const names = listDynamicVariableNames();
  assert.ok(names.length > 100, `only ${names.length} dynamic variables`);
  for (const name of names) {
    const value = resolveDynamicVariable(name);
    assert.equal(typeof value, 'string', name);
    assert.ok((value as string).length > 0, `${name} is empty`);
  }
  for (const expected of ['$guid', '$timestamp', '$isoTimestamp', '$randomUUID', '$randomInt', '$randomEmail', '$randomFirstName', '$randomPassword', '$randomIP', '$randomLoremSentence']) {
    assert.ok(names.includes(expected), `${expected} is missing`);
  }
});

test('dynamic variables have the expected shape and change every time', () => {
  assert.match(resolveDynamicVariable('$guid') as string, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.match(resolveDynamicVariable('$timestamp') as string, /^\d{10}$/);
  assert.ok(!Number.isNaN(Date.parse(resolveDynamicVariable('$isoTimestamp') as string)));
  assert.match(resolveDynamicVariable('$randomIP') as string, /^\d+\.\d+\.\d+\.\d+$/);
  assert.match(resolveDynamicVariable('$randomHexColor') as string, /^#[0-9a-f]{6}$/);
  assert.match(resolveDynamicVariable('$randomBoolean') as string, /^(true|false)$/);
  assert.notEqual(resolveDynamicVariable('$guid'), resolveDynamicVariable('$guid'));
  assert.equal(resolveDynamicVariable('$noSuchThing'), undefined);
  assert.equal(resolveDynamicVariable('$constructor'), undefined);
  assert.equal(resolveDynamicVariable('guid'), undefined, 'the $ is required');
});

test('extractVariableNames lists distinct trimmed names', () => {
  assert.deepEqual(extractVariableNames('{{a}} {{ b }} {{a}} {{$guid}} {single} {{}}'), ['a', 'b', '$guid']);
});

// -------------------------------------------------------------- cookies --

const at = (url: string) => new URL(url);

test('cookies are parsed with their attributes', () => {
  const cookie = parseSetCookie('sid=abc123; Path=/api; Domain=.example.com; Secure; HttpOnly; Max-Age=60', at('https://app.example.com/api/login'));
  assert.ok(cookie);
  assert.equal(cookie.name, 'sid');
  assert.equal(cookie.value, 'abc123');
  assert.equal(cookie.domain, 'example.com');
  assert.equal(cookie.hostOnly, false);
  assert.equal(cookie.path, '/api');
  assert.equal(cookie.secure, true);
  assert.equal(cookie.httpOnly, true);
  assert.ok((cookie.expires as number) > Date.now() + 50000);

  const simple = parseSetCookie('a=1', at('http://example.com/shop/cart'));
  assert.deepEqual(simple, { name: 'a', value: '1', domain: 'example.com', hostOnly: true, path: '/shop', secure: false, httpOnly: false });
  assert.equal(parseSetCookie('novalue', at('http://example.com/')), undefined);
  assert.equal(parseSetCookie('a=1; Domain=other.com', at('http://example.com/')), undefined, 'a server cannot set cookies for another site');
  assert.equal(parseSetCookie('token=a=b=c', at('http://example.com/'))?.value, 'a=b=c');
});

test('the jar sends cookies only where they belong', () => {
  const jar = new CookieJar();
  jar.storeFromResponse('https://app.example.com/login', ['host=1; Path=/', 'wide=2; Domain=example.com; Path=/', 'deep=3; Path=/admin', 'safe=4; Secure; Path=/']);

  assert.equal(jar.cookieHeaderFor('https://app.example.com/'), 'host=1; wide=2; safe=4');
  assert.equal(jar.cookieHeaderFor('https://app.example.com/admin/users'), 'deep=3; host=1; wide=2; safe=4');
  assert.equal(jar.cookieHeaderFor('http://app.example.com/'), 'host=1; wide=2', 'Secure cookies stay off plain http');
  assert.equal(jar.cookieHeaderFor('https://other.example.com/'), 'wide=2', 'only the Domain cookie reaches a sibling host');
  assert.equal(jar.cookieHeaderFor('https://example.org/'), undefined);
  assert.equal(jar.cookieHeaderFor('https://app.example.com/administrator'), 'host=1; wide=2; safe=4', '/admin does not match /administrator');
});

test('cookies are replaced, expire and can be removed', () => {
  const jar = new CookieJar();
  jar.storeFromResponse('http://example.com/', 'a=1; Path=/');
  jar.storeFromResponse('http://example.com/', 'a=2; Path=/');
  assert.equal(jar.cookieHeaderFor('http://example.com/'), 'a=2');

  jar.storeFromResponse('http://example.com/', 'a=gone; Path=/; Max-Age=0');
  assert.equal(jar.cookieHeaderFor('http://example.com/'), undefined, 'Max-Age=0 deletes the cookie');

  jar.storeFromResponse('http://example.com/', ['old=1; Path=/; Expires=Wed, 01 Jan 2020 00:00:00 GMT', 'keep=1; Path=/', 'drop=1; Path=/']);
  assert.deepEqual(jar.all().map(cookie => cookie.name), ['keep', 'drop']);
  jar.remove('http://example.com/', 'drop');
  assert.deepEqual(jar.all().map(cookie => cookie.name), ['keep']);

  const copy = new CookieJar(jar.all());
  assert.equal(copy.cookieHeaderFor('http://example.com/x'), 'keep=1');
  jar.removeAll('http://example.com/');
  assert.deepEqual(jar.all(), []);
  assert.equal(copy.all().length, 1, 'a copied jar is independent');
});

// ----------------------------------------------------------------- URLs --

test('splitUrl takes any URL apart, including ones with {{variables}}', () => {
  assert.deepEqual(splitUrl('https://user:pw@api.example.com:8443/v1/items?x=1&y=2#top'), {
    protocol: 'https', auth: 'user:pw', host: 'api.example.com', port: '8443', path: '/v1/items', query: 'x=1&y=2', hash: 'top'
  });
  assert.deepEqual(splitUrl('{{baseUrl}}/users?id={{id}}'), {
    protocol: '', auth: '', host: '{{baseUrl}}', port: '', path: '/users', query: 'id={{id}}', hash: ''
  });
  assert.deepEqual(splitUrl('localhost:3000'), { protocol: '', auth: '', host: 'localhost', port: '3000', path: '', query: '', hash: '' });
  assert.deepEqual(splitUrl('http://{{host}}:{{port}}/a'), { protocol: 'http', auth: '', host: '{{host}}', port: '{{port}}', path: '/a', query: '', hash: '' });
  assert.equal(splitUrl('').host, '');
});

test('joinUrl puts it back together unchanged', () => {
  for (const url of [
    'https://user:pw@api.example.com:8443/v1/items?x=1&y=2#top',
    '{{baseUrl}}/users?id={{id}}',
    'localhost:3000',
    'http://example.com',
    'http://example.com/?a',
    '/relative/path?x=1'
  ]) {
    assert.equal(joinUrl(splitUrl(url)), url);
  }
});
