// Tests for both meanings of "delete requests": sending HTTP DELETE requests,
// and deleting requests and folders from the tree.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, writeJson } = require('./harness');

const request = (name, overrides = {}, scripts = {}) => ({
  name,
  request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '', ...overrides },
  scripts: { pre: '', after: '', ...scripts },
  ignoreSsl: false
});

describe('sending DELETE requests', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}`, userId: '7', token: 'tok-1' } });
        writeJson(root, '.request/start.json', request('start'));
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const lastApi = () => h.api.requests[h.api.requests.length - 1];

  it('a DELETE built in the panel is sent with its URL, headers and variables', async () => {
    await h.freshRequest('remove-user');
    await page.selectOption('#requestMethod', 'DELETE');
    await h.editor('requestUrl').set('{{baseUrl}}/echo/users/{{userId}}?force=true');
    await h.editor('requestHeaders').set('{\n  "Authorization": "Bearer {{token}}"\n}');
    await h.send();

    const seen = lastApi();
    assert.equal(seen.method, 'DELETE');
    assert.equal(seen.url, '/echo/users/7?force=true');
    assert.equal(seen.headers.authorization, 'Bearer tok-1');
    assert.equal(seen.body, '');
    assert.equal(seen.headers['content-length'], undefined, 'no body, so no length is claimed');
    assert.match(await page.textContent('#responsePanel'), /200 OK/);

    // It was saved as a DELETE and shows as one in the tree.
    assert.equal(h.readJson('.request/remove-user.json').request.method, 'DELETE');
    assert.equal(await page.textContent('.tree-item.request:has(.tree-label:text-is("remove-user")) .tree-method'), 'DEL');
  });

  it('a DELETE with a JSON body delivers the body', async () => {
    await h.freshRequest('remove-many', { method: 'DELETE', url: '{{baseUrl}}/echo/users', headers: { 'Content-Type': 'application/json' }, body: '{\n  "ids": [1, 2, 3],\n  "by": "{{userId}}"\n}' });
    assert.equal(await page.inputValue('#requestMethod'), 'DELETE');
    await h.send();

    const seen = lastApi();
    assert.equal(seen.method, 'DELETE');
    assert.deepEqual(JSON.parse(seen.body), { ids: [1, 2, 3], by: '7' });
    assert.equal(seen.headers['content-length'], String(Buffer.byteLength(seen.body)));
    assert.equal(seen.headers['content-type'], 'application/json');
    assert.match(await page.textContent('#responsePanel'), /200 OK/);
  });

  it('DELETE answers are shown properly: 204 without a body, and 404', async () => {
    await h.freshRequest('remove-empty', { method: 'DELETE', url: '{{baseUrl}}/empty' });
    await h.send();
    assert.match(await page.textContent('#responsePanel'), /204 No Content/);
    assert.match(await page.textContent('#responsePanel'), /The response has no body/);
    assert.match(await page.getAttribute('.tree-item.request:has(.tree-label:text-is("remove-empty")) .tree-status-dot', 'class'), /tree-status-success/);

    await h.editor('requestUrl').set('{{baseUrl}}/missing');
    await h.send();
    assert.match(await page.textContent('#responsePanel'), /404 Not Found/);
    assert.match(await page.getAttribute('.tree-item.request:has(.tree-label:text-is("remove-empty")) .tree-status-dot', 'class'), /tree-status-warning/);
  });

  it('scripts work around a DELETE, and can send DELETE requests themselves', async () => {
    await h.freshRequest('remove-scripted', { method: 'DELETE', url: '{{baseUrl}}/echo/items/1' }, {
      pre: "fer.request.headers.upsert({ key: 'X-Reason', value: 'cleanup' });\nconsole.log('about to', fer.request.method);",
      after: [
        "fer.test('The DELETE was accepted', () => {",
        "  fer.response.to.have.status(200);",
        "  fer.expect(fer.response.json().method).to.equal('DELETE');",
        "});",
        "const second = await fer.sendRequest({ url: '{{baseUrl}}/echo/items/2', method: 'DELETE', header: { 'Content-Type': 'application/json' }, body: { mode: 'raw', raw: JSON.stringify({ hard: true }) } });",
        "fer.test('A DELETE sent from the script arrived with its body', () => {",
        "  fer.expect(second.json().method).to.equal('DELETE');",
        "  fer.expect(second.json().body).to.equal('{\"hard\":true}');",
        "});"
      ].join('\n')
    });
    await h.send();
    assert.deepEqual(
      await page.$$eval('#testResultsList .test-row', rows => rows.map(row => row.textContent.trim().slice(0, 4))),
      ['PASS', 'PASS']
    );
    assert.match(await page.textContent('#scriptOutputPanel'), /about to DELETE/);
    assert.equal(h.api.requests.filter(r => r.url === '/echo/items/1')[0].headers['x-reason'], 'cleanup');
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});

describe('deleting requests and folders from the tree', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        for (const name of ['one', 'two', 'three']) {
          writeJson(root, `.request/${name}.json`, request(name));
        }
        writeJson(root, '.request/group/inner-a.json', request('inner-a'));
        writeJson(root, '.request/group/inner-b.json', request('inner-b'));
        writeJson(root, '.request/group/deep/leaf.json', request('leaf'));
        writeJson(root, '.request/_order.json', { '.request': ['three.json', 'two.json', 'one.json', 'group'], '.request/group': ['inner-b.json', 'inner-a.json', 'deep'] });
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const item = (name, type = 'request') => `.tree-item.${type}:has(.tree-label:text-is("${name}"))`;
  const labels = () => page.$$eval('.tree-item .tree-label', nodes => nodes.map(node => node.textContent));
  const menu = async (selector, entry) => {
    await page.click(selector, { button: 'right' });
    await page.click(`.tree-context-item:has-text("${entry}")`);
    await h.settle(600);
  };

  it('asks before deleting, and "Cancel" keeps the request', async () => {
    assert.deepEqual(await labels(), ['three', 'two', 'one', 'group', 'inner-b', 'inner-a', 'deep', 'leaf']);
    h.env.confirmAnswers.push(undefined); // the user closes the dialog
    await menu(item('two'), 'Delete Request');
    assert.match(h.env.warnings[h.env.warnings.length - 1], /Delete request "two"\?/);
    assert.equal(h.exists('.request/two.json'), true);
    assert.deepEqual(await labels(), ['three', 'two', 'one', 'group', 'inner-b', 'inner-a', 'deep', 'leaf']);
  });

  it('deleting a request that is not open leaves the open one, and its unsaved typing, alone', async () => {
    await h.openRequest('one');
    await h.editor('requestBody').focus();
    await page.keyboard.type('still typing');

    await menu(item('two'), 'Delete Request');
    assert.equal(h.exists('.request/two.json'), false);
    assert.ok(h.env.trashed.some(file => file.endsWith('two.json')), 'it went to the trash');
    assert.deepEqual(await labels(), ['three', 'one', 'group', 'inner-b', 'inner-a', 'deep', 'leaf']);
    assert.equal(await page.inputValue('#requestName'), 'one');
    assert.equal(await h.editor('requestBody').value(), 'still typing');
    assert.equal(await page.textContent('#notificationPanel'), 'Request deleted.');
    assert.deepEqual(h.readJson('.request/_order.json')['.request'], ['three.json', 'one.json', 'group'], 'the saved order forgets the deleted request');
    await page.click('#notificationPanel');
  });

  it('deleting the open request opens another one', async () => {
    await h.save();
    await menu(item('one'), 'Delete Request');
    assert.equal(h.exists('.request/one.json'), false);
    assert.equal(await page.inputValue('#requestName'), 'three', 'the first request in the tree is opened');
    assert.deepEqual(await labels(), ['three', 'group', 'inner-b', 'inner-a', 'deep', 'leaf']);
  });

  it('a deleted request does not come back, and its name can be used again', async () => {
    h.fireWatchers();
    await h.settle(500);
    assert.equal(await page.locator(item('one')).count(), 0);

    h.env.inputAnswers.push('one');
    await page.click('#requestTree', { button: 'right', position: { x: 120, y: 700 } });
    await page.click('.tree-context-item:has-text("New Request")');
    await h.settle(600);
    assert.equal(h.exists('.request/one.json'), true);
    assert.equal(await page.inputValue('#requestName'), 'one');
    assert.deepEqual(h.readJson('.request/one.json').request, { method: 'GET', url: '', headers: { 'Content-Type': 'application/json' }, body: '' }, 'it is a brand new request, not the old one');
  });

  it('deleting a request with a response on screen clears that response', async () => {
    await h.openRequest('three');
    await h.send();
    assert.match(await page.textContent('#responsePanel'), /200 OK/);
    await menu(item('three'), 'Delete Request');
    assert.equal(h.exists('.request/three.json'), false);
    assert.notEqual(await page.inputValue('#requestName'), 'three');
    assert.doesNotMatch(await page.textContent('#responsePanel'), /200 OK/, 'the other request does not show the deleted one\'s response');
  });

  it('deleting a folder removes everything in it, including the open request', async () => {
    await h.openRequest('leaf');
    await menu(item('group', 'folder'), 'Delete Folder');
    assert.match(h.env.warnings[h.env.warnings.length - 1], /Delete folder "group" and all its contents\?/);
    assert.equal(h.exists('.request/group'), false);
    assert.deepEqual(await labels(), ['one']);
    assert.equal(await page.inputValue('#requestName'), 'one', 'the remaining request is opened');
    // "one" was created after the order was saved, so it is not listed; what matters
    // is that the folder and the lists of everything below it are gone.
    assert.deepEqual(h.readJson('.request/_order.json'), { '.request': [] }, 'the saved order forgets the folder and everything below it');
  });

  it('deleting the last request shows the empty state, and a new one can be created', async () => {
    await menu(item('one'), 'Delete Request');
    assert.equal(h.exists('.request/one.json'), false);
    assert.match(await page.textContent('#requestTree'), /No requests yet/);
    assert.match(await page.textContent('#editorPanel'), /Select a request to start editing/);
    assert.equal(await page.isVisible('#testResults'), false);

    h.env.inputAnswers.push('fresh-start');
    await page.click('.tree-empty .sidebar-button');
    await h.settle(600);
    assert.equal(await page.inputValue('#requestName'), 'fresh-start');
  });

  it('a file deleted outside of Fer disappears from the tree and closes if it was open', async () => {
    const fs = require('fs');
    const path = require('path');
    fs.rmSync(path.join(h.workspace, '.request', 'fresh-start.json'));
    h.fireWatchers();
    await h.settle(600);
    assert.match(await page.textContent('#requestTree'), /No requests yet/);
    assert.match(await page.textContent('#editorPanel'), /Select a request to start editing/);
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
