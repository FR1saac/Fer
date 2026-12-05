// Tests for the panel as a whole: the request tree, sending, responses,
// environments and file handling. The text fields have their own file.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createHarness, writeJson } = require('./harness');

const request = (name, overrides = {}, scripts = {}) => ({
  name,
  request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '', ...overrides },
  scripts: { pre: '', after: '', ...scripts },
  ignoreSsl: false
});

describe('requests, sending and the tree', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { id: 'dev', name: 'Development', values: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'secret-key' } });
        writeJson(root, '.environments/prod.json', { id: 'prod', name: 'Production', values: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'prod-key' } });
        writeJson(root, '.request/users/list-users.json', request('list-users', { headers: { 'x-api-key': '{{apiKey}}' } }));
        writeJson(root, '.request/users/create-user.json', request('create-user',
          { method: 'POST', url: '{{baseUrl}}/echo', headers: { 'Content-Type': 'application/json' }, body: '{\n  "name": "Ada"\n}' },
          { pre: "request.body = JSON.stringify({ injected: true });\nrequest.headers['x-pre'] = 'yes';" }));
        writeJson(root, '.request/slow.json', request('slow', { url: '{{baseUrl}}/slow' }));
        writeJson(root, '.request/broken.json', '{ not json');
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  // What the response pane says: the status at the top and the body below it.
  const responseText = async () => `${await page.textContent('#responseMeta')} ${await page.textContent('#responsePanel')}`;
  const lastApiRequest = url => h.api.requests.filter(r => r.url === url).pop();
  const contextMenu = async (selector, item) => {
    await page.click(selector, { button: 'right' });
    await page.click(`.tree-context-item:has-text("${item}")`);
    await h.settle(500);
  };
  const treeItem = (name, type = 'request') => `.tree-item.${type}:has(.tree-label:text-is("${name}"))`;

  it('shows methods in the tree and flags a file that is not valid JSON', async () => {
    const badges = await page.$$eval('.tree-item.request', nodes => nodes.map(node => `${node.querySelector('.tree-method').textContent} ${node.querySelector('.tree-label').textContent}`));
    assert.deepEqual(badges, ['POST create-user', 'GET list-users', '! broken', 'GET slow']);
  });

  it('sends a request: variables, default headers, response, headers list, status dot', async () => {
    await h.openRequest('list-users');
    await h.send();
    assert.match(await responseText(), /200 OK/);
    const seen = lastApiRequest('/users');
    assert.equal(seen.headers['x-api-key'], 'secret-key');
    assert.match(seen.headers['user-agent'], /^Fer\//);
    await h.tab('responseTabs', 'headers');
    assert.equal(await page.textContent('#responseHeadersCount'), '6');
    assert.match(await page.textContent('.response-headers-table'), /x-request-id/);
    assert.match(await page.getAttribute(`${treeItem('list-users')} .tree-status-dot`, 'class'), /tree-status-success/);
  });

  it('pre-script changes are sent but never written back to the request', async () => {
    await h.openRequest('create-user');
    const before = h.readText('.request/users/create-user.json');
    await h.send();
    const seen = lastApiRequest('/echo');
    assert.equal(seen.body, '{"injected":true}');
    assert.equal(seen.headers['x-pre'], 'yes');
    assert.equal(seen.headers['content-length'], String(Buffer.byteLength('{"injected":true}')));
    assert.match(await h.editor('requestBody').value(), /"name": "Ada"/);
    await h.save();
    assert.equal(h.readText('.request/users/create-user.json').trim(), before.trim());
  });

  it('a request in flight can be cancelled', async () => {
    await h.openRequest('slow');
    await page.click('#sendRequestPrimary');
    await h.settle(400);
    assert.equal(await page.textContent('#sendRequestPrimary'), 'Cancel');
    assert.match(await responseText(), /Sending request/);
    await page.click('#sendRequestPrimary');
    await h.settle(400);
    assert.equal(await page.textContent('#sendRequestPrimary'), 'Send');
    assert.match(await responseText(), /Request cancelled/);
  });

  it('a response that arrives after navigating away lands on its own request', async () => {
    await h.openRequest('slow');
    await page.click('#sendRequestPrimary');
    await h.settle(300);
    await h.openRequest('create-user');
    assert.doesNotMatch(await responseText(), /Sending request/);
    await page.waitForFunction(() => document.querySelector('#sendRequestPrimary')?.textContent === 'Send', null, { timeout: 10000 });
    await h.settle(200);
    assert.doesNotMatch(await responseText(), /"slow": true/, 'the slow response leaked onto another request');
    await h.openRequest('slow');
    assert.match(await responseText(), /"slow": true/);
  });

  it('untouched requests are not rewritten when switching', async () => {
    const before = h.readText('.request/slow.json');
    await h.openRequest('list-users');
    await h.openRequest('slow');
    await h.openRequest('list-users');
    assert.equal(h.readText('.request/slow.json'), before);
  });

  it('status and error handling: 404, 500, redirect, gzip, empty, network errors', async () => {
    await h.freshRequest('probe');
    const sendTo = async url => {
      await h.editor('requestUrl').set(url);
      await h.send();
      return responseText();
    };
    assert.match(await sendTo('{{baseUrl}}/missing'), /404/);
    assert.match(await page.getAttribute(`${treeItem('probe')} .tree-status-dot`, 'class'), /tree-status-warning/);
    assert.match(await sendTo('{{baseUrl}}/boom'), /500/);
    assert.match(await page.getAttribute(`${treeItem('probe')} .tree-status-dot`, 'class'), /tree-status-error/);
    assert.match(await sendTo('{{baseUrl}}/redirect'), /redirected=1/);
    assert.match(await sendTo('{{baseUrl}}/gzip'), /"compressed": true/);
    assert.match(await sendTo('{{baseUrl}}/empty'), /no body/);
    assert.match(await sendTo('http://127.0.0.1:1/x'), /Connection refused/);
    assert.match(await sendTo('ftp://example.com/x'), /Unsupported protocol/);
    assert.match(await sendTo('{{baseUrl}}/users'), /200 OK/);
  });

  it('a failing assertion is shown in red and marks the request', async () => {
    await h.freshRequest('asserting', {}, { after: "assert.equal(response.status, 201, 'want 201');" });
    await h.send();
    assert.match(await page.textContent('#scriptOutputPanel'), /want 201 - FAIL/);
    assert.ok(await page.evaluate(() => document.querySelectorAll('#scriptOutputPanel .script-line-error').length) >= 1);
    assert.match(await page.getAttribute(`${treeItem('asserting')} .tree-status-dot`, 'class'), /tree-status-error/);
  });

  it('create, rename, duplicate and delete requests', async () => {
    await h.openRequest('list-users');
    h.env.inputAnswers.push('My New Request!');
    await page.click('#newRequestButton');
    await h.settle(500);
    assert.equal(h.exists('.request/users/My-New-Request-.json'), true);
    assert.equal(await page.inputValue('#requestName'), 'My-New-Request-');

    await page.fill('#requestName', 'renamed');
    await h.save();
    assert.equal(h.exists('.request/users/renamed.json'), true);
    assert.equal(h.exists('.request/users/My-New-Request-.json'), false);

    await contextMenu(treeItem('renamed'), 'Duplicate Request');
    await contextMenu(treeItem('renamed-copy'), 'Duplicate Request');
    assert.equal(h.exists('.request/users/renamed-copy.json'), true);
    assert.equal(h.exists('.request/users/renamed-copy-copy.json'), true);

    h.env.inputAnswers.push('renamed');
    await contextMenu(treeItem('renamed-copy-copy'), 'Rename Request');
    assert.equal(h.exists('.request/users/renamed-copy-copy.json'), true, 'a rename onto an existing name is refused');
    assert.match(String(h.env.inputLog[h.env.inputLog.length - 1].validation), /already exists/);

    await contextMenu(treeItem('renamed-copy-copy'), 'Delete Request');
    assert.equal(h.exists('.request/users/renamed-copy-copy.json'), false);
    assert.ok(h.env.trashed.some(file => file.endsWith('renamed-copy-copy.json')), 'deleted through the trash');
    assert.ok(await page.inputValue('#requestName'), 'another request is opened');
  });

  it('a custom order survives renames; folders keep the order of their content', async () => {
    await page.evaluate(() => window.__ferHostPost({ command: 'reorderItem', payload: { itemPath: '.request/users/renamed.json', itemType: 'request', targetParentPath: '.request/users', orderedNames: ['renamed.json', 'renamed-copy.json', 'list-users.json', 'create-user.json'] } }));
    await h.settle(500);
    h.env.inputAnswers.push('first');
    await contextMenu(treeItem('renamed'), 'Rename Request');
    assert.deepEqual(h.readJson('.request/_order.json')['.request/users'], ['first.json', 'renamed-copy.json', 'list-users.json', 'create-user.json']);

    h.env.inputAnswers.push('people');
    await contextMenu(treeItem('users', 'folder'), 'Rename Folder');
    assert.equal(h.exists('.request/people/first.json'), true);
    assert.deepEqual(h.readJson('.request/_order.json')['.request/people'], ['first.json', 'renamed-copy.json', 'list-users.json', 'create-user.json']);
  });

  it('folders: create, move, refuse moving into itself, delete', async () => {
    h.env.inputAnswers.push('admin');
    await page.click('#newFolderButton');
    await h.settle(500);
    const created = h.exists('.request/admin') ? '.request/admin' : '.request/people/admin';
    assert.equal(h.exists(created), true);

    h.env.inputAnswers.push('archive');
    await page.click('#requestTree', { button: 'right', position: { x: 100, y: 600 } });
    await page.click('.tree-context-item:has-text("New Folder")');
    await h.settle(500);
    assert.equal(h.exists('.request/archive'), true);

    await page.evaluate(() => window.__ferHostPost({ command: 'moveFolderToFolder', payload: { folderPath: '.request/people', targetFolderPath: '.request/archive' } }));
    await h.settle(500);
    assert.equal(h.exists('.request/archive/people/first.json'), true);
    await page.evaluate(() => window.__ferHostPost({ command: 'moveFolderToFolder', payload: { folderPath: '.request/archive', targetFolderPath: '.request/archive/people' } }));
    await h.settle(400);
    assert.equal(h.exists('.request/archive/people'), true, 'moving a folder into itself is refused');
  });

  it('paths that try to leave .request are rejected', async () => {
    const marker = path.join(h.workspace, 'keep.txt');
    fs.writeFileSync(marker, 'x');
    for (const message of [
      { command: 'deleteFolder', payload: '.request/..' },
      { command: 'deleteFolder', payload: '.request/../' },
      { command: 'deleteRequestAtPath', payload: '.request/../keep.json' },
      { command: 'saveRequest', payload: { relativePath: '../evil.json', requestFile: request('evil') } }
    ]) {
      await page.evaluate(m => window.__ferHostPost(m), message);
    }
    await h.settle(500);
    assert.equal(fs.existsSync(marker), true);
    assert.equal(h.exists('.environments'), true);
    assert.equal(fs.existsSync(path.join(h.workspace, '..', 'evil.json')), false);
    await page.click('#notificationPanel').catch(() => {});
  });

  it('opening a broken file explains the problem instead of hanging', async () => {
    await page.click(treeItem('broken'));
    await h.settle(400);
    assert.match(await page.textContent('#notificationPanel'), /not valid JSON/);
    await page.click('#notificationPanel');
  });

  it('environments: switch, create, and "Edit" opens the file', async () => {
    await page.selectOption('#environmentSelector', 'prod');
    await h.settle(300);
    assert.equal(h.hostToWebview.filter(m => m.command === 'state').pop().payload.variableLookup.apiKey, 'prod-key');

    h.env.inputAnswers.push('staging');
    await page.click('#newEnvironmentButton');
    await h.settle(500);
    assert.deepEqual(h.readJson('.environments/staging.json'), { id: 'staging', name: 'staging', values: {} });
    assert.equal(await page.inputValue('#environmentSelector'), 'staging');
    await page.click('#editEnvironmentButton');
    await h.settle(300);
    assert.ok(h.env.openedDocuments.filter(file => file.endsWith('staging.json')).length >= 2);
    await page.selectOption('#environmentSelector', 'dev');
    await h.settle(300);
  });

  it('search filters the tree', async () => {
    await page.fill('#requestSearch', 'slow');
    await h.settle(200);
    assert.deepEqual(await page.$$eval('.tree-item.request .tree-label', nodes => nodes.map(node => node.textContent)), ['slow']);
    await page.fill('#requestSearch', 'zzz');
    await h.settle(200);
    assert.match(await page.textContent('#requestTree'), /No results/);
    await page.fill('#requestSearch', '');
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});

describe('an empty workspace', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({});
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  it('explains how to start and offers to create the first request', async () => {
    assert.match(await page.textContent('#requestTree'), /No requests yet/);
    assert.match(await page.textContent('#environmentSelector'), /No environment/);
    h.env.inputAnswers.push('ping');
    await page.click('.tree-empty .button');
    await h.settle(600);
    assert.equal(h.exists('.request/ping.json'), true);
    assert.equal(await page.inputValue('#requestName'), 'ping');
  });

  it('sends without any environment; variables set by scripts live for the session', async () => {
    await h.editor('requestUrl').set(`127.0.0.1:${h.api.port}/users`);
    await h.editor('requestPre').set("env.set('runtimeOnly', 'abc');");
    await h.editor('requestAfter').set("print('runtime value:', env.get('runtimeOnly'));");
    await h.send();
    assert.match(await page.textContent('#responseMeta'), /200 OK/);
    assert.match(await page.textContent('#scriptOutputPanel'), /runtime value: abc/);
    assert.equal(h.exists('.environments'), false, 'no environment file is invented');
  });

  it('a GraphQL body is wrapped; a JSON body with a mistake is sent as it is', async () => {
    await page.selectOption('#requestMethod', 'POST');
    await h.editor('requestUrl').set(`http://127.0.0.1:${h.api.port}/echo`);
    await h.editor('requestBody').set('query { users { id name } }');
    await h.send();
    assert.deepEqual(JSON.parse(h.api.requests[h.api.requests.length - 1].body), { query: 'query { users { id name } }' });
    await h.editor('requestBody').set('{name: "Ada"}');
    await h.send();
    assert.equal(h.api.requests[h.api.requests.length - 1].body, '{name: "Ada"}');
  });

  it('a large response can be copied in full', async () => {
    await page.selectOption('#requestMethod', 'GET');
    await h.editor('requestBody').set('');
    await h.editor('requestUrl').set(`http://127.0.0.1:${h.api.port}/big`);
    await h.send();
    await page.click('#copyResponseButton');
    await h.settle(300);
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.length > 500000 && copied.startsWith('{"items"'), `clipboard length ${copied.length}`);
    await page.click('#notificationPanel').catch(() => {});
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});

describe('a narrow panel, old file shapes and drag and drop', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      viewport: { width: 860, height: 900 },
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}`, count: 5 } });
        writeJson(root, '.environments/bad.json', '{ oops');
        writeJson(root, '.request/folder/inner.json', request('inner'));
        writeJson(root, '.request/alpha.json', { name: 'alpha', request: { method: 'get', url: '{{ baseUrl }}/users', headers: {}, body: { inline: 'object' } }, scripts: { pre: '', tests: "print('legacy tests ran');" } });
        writeJson(root, '.request/beta.json', request('beta'));
        writeJson(root, '.request/gamma.json', request('gamma'));
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const labels = () => page.$$eval('.tree-item .tree-label', nodes => nodes.map(node => node.textContent));

  it('reports a broken environment file and still loads the good one', async () => {
    assert.match(await page.textContent('#notificationPanel'), /bad\.json/);
    assert.equal(await page.inputValue('#environmentSelector'), 'dev');
    await page.click('#notificationPanel');
  });

  it('loads old file shapes: lower-case method, scripts.tests, object body, spaced variables', async () => {
    await h.openRequest('alpha');
    assert.equal(await page.inputValue('#requestMethod'), 'GET');
    assert.match(await h.editor('requestAfter').value(), /legacy tests ran/);
    assert.equal(await h.editor('requestBody').value(), '{\n  "inline": "object"\n}');
    await h.send();
    assert.match(await page.textContent('#responseMeta'), /200 OK/);
    assert.match(await page.textContent('#scriptOutputPanel'), /legacy tests ran/);
  });

  it('in a narrow panel the response sits below the editor and nothing overflows', async () => {
    const editorBox = await page.locator('.main').boundingBox();
    const responseBox = await page.locator('.response').boundingBox();
    assert.ok(responseBox.y >= editorBox.y + editorBox.height - 2, 'response is below the editor');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal overflow');
    const buttonBox = await page.locator('#newRequestButton').boundingBox();
    assert.ok(buttonBox.height < 40, 'sidebar buttons stay on one line');
  });

  it('dragging a request above another reorders it; onto a folder moves it', async () => {
    assert.deepEqual(await labels(), ['folder', 'inner', 'alpha', 'beta', 'gamma']);
    const row = name => page.locator(`.tree-row:has(.tree-label:text-is("${name}"))`);
    let box = await row('alpha').boundingBox();
    await row('gamma').locator('.tree-item').dragTo(row('alpha'), { targetPosition: { x: box.width / 2, y: 3 } });
    await h.settle(600);
    assert.deepEqual(await labels(), ['folder', 'inner', 'gamma', 'alpha', 'beta']);
    assert.deepEqual(h.readJson('.request/_order.json')['.request'], ['folder', 'gamma.json', 'alpha.json', 'beta.json']);

    box = await row('folder').boundingBox();
    await row('beta').locator('.tree-item').dragTo(row('folder'), { targetPosition: { x: box.width / 2, y: box.height / 2 } });
    await h.settle(600);
    assert.equal(h.exists('.request/folder/beta.json'), true);
    assert.equal(h.exists('.request/beta.json'), false);
  });

  it('creating a folder does not discard unsaved typing', async () => {
    await h.openRequest('alpha');
    await h.editor('requestPre').focus();
    await page.keyboard.type('// unsaved');
    h.env.inputAnswers.push('new-folder');
    await page.click('#newFolderButton');
    await h.settle(500);
    assert.equal(await page.textContent('#notificationPanel'), 'Folder created.');
    assert.equal(await h.editor('requestPre').value(), '// unsaved');
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
