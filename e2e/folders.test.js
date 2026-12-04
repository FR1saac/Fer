// Tests for duplicating folders (and requests) from the tree's right-click menu.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, writeJson } = require('./harness');

const request = (name, overrides = {}) => ({
  name,
  request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '', ...overrides },
  scripts: { pre: '', after: '' },
  ignoreSsl: false
});

describe('duplicating folders', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        writeJson(root, '.request/auth/login.json', request('login', { method: 'POST', url: '{{baseUrl}}/login' }));
        writeJson(root, '.request/auth/logout.json', request('logout', { method: 'DELETE' }));
        writeJson(root, '.request/auth/admin/list-users.json', request('list-users'));
        writeJson(root, '.request/other.json', request('other'));
        writeJson(root, '.request/_order.json', { '.request': ['other.json', 'auth'], '.request/auth': ['logout.json', 'login.json', 'admin'] });
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const folder = name => `.tree-item.folder:has(.tree-label:text-is("${name}"))`;
  const labels = () => page.$$eval('.tree-item', items => items.map(item => `${item.classList.contains('folder') ? '[' + item.querySelector('.tree-label').textContent + ']' : item.querySelector('.tree-label').textContent}`));
  const menuItems = async selector => {
    await page.click(selector, { button: 'right' });
    return page.$$eval('.tree-context-item', items => items.map(item => item.textContent));
  };
  const choose = async entry => {
    await page.click(`.tree-context-item:has-text("${entry}")`);
    await h.settle(600);
  };

  it('the folder menu offers Duplicate Folder; requests and the empty area do not', async () => {
    assert.deepEqual(await menuItems(folder('auth')), ['New Request', 'New Folder', 'Folder Page', 'Run Folder', 'Duplicate Folder', 'Rename Folder', 'Delete Folder']);
    await page.keyboard.press('Escape');
    assert.ok(!(await menuItems('.tree-item.request:has(.tree-label:text-is("other"))')).includes('Duplicate Folder'));
    await page.keyboard.press('Escape');
    await page.click('#requestTree', { button: 'right', position: { x: 120, y: 700 } });
    assert.deepEqual(await page.$$eval('.tree-context-item', items => items.map(item => item.textContent)), ['New Request', 'New Folder', 'Page of All Requests', 'Run All Requests']);
    await page.keyboard.press('Escape');
  });

  it('duplicates a folder with its requests, sub-folders and order, right after the original', async () => {
    assert.deepEqual(await labels(), ['other', '[auth]', 'logout', 'login', '[admin]', 'list-users']);
    await page.click(folder('auth'), { button: 'right' });
    await choose('Duplicate Folder');

    assert.deepEqual(await labels(), [
      'other',
      '[auth]', 'logout', 'login', '[admin]', 'list-users',
      '[auth-copy]', 'logout', 'login', '[admin]', 'list-users'
    ]);
    assert.equal(await page.textContent('#notificationPanel'), 'Folder duplicated as "auth-copy".');
    await page.click('#notificationPanel');

    assert.deepEqual(h.readJson('.request/auth-copy/login.json'), h.readJson('.request/auth/login.json'));
    assert.deepEqual(h.readJson('.request/auth-copy/admin/list-users.json'), h.readJson('.request/auth/admin/list-users.json'));
    assert.equal(h.exists('.request/auth/login.json'), true, 'the original is still there');

    // method badges show for the copied requests too
    const badges = await page.$$eval('.tree-item.request', items => items.map(item => `${item.querySelector('.tree-method').textContent} ${item.dataset.nodePath}`));
    assert.ok(badges.includes('POST .request/auth-copy/login.json') && badges.includes('DEL .request/auth-copy/logout.json'));
  });

  it('the copy is independent: editing a request in it does not change the original', async () => {
    await page.click('.tree-item.request[data-node-path=".request/auth-copy/login.json"]');
    await h.settle(400);
    assert.equal(await page.inputValue('#requestName'), 'login');
    await h.editor('requestUrl').set('{{baseUrl}}/login?copy=1');
    await h.save();
    assert.equal(h.readJson('.request/auth-copy/login.json').request.url, '{{baseUrl}}/login?copy=1');
    assert.equal(h.readJson('.request/auth/login.json').request.url, '{{baseUrl}}/login');

    await h.send();
    assert.equal(h.api.requests[h.api.requests.length - 1].url, '/login?copy=1');
  });

  it('duplicating again gives auth-copy-2, and a copy can itself be duplicated', async () => {
    await page.click(folder('auth'), { button: 'right' });
    await choose('Duplicate Folder');
    assert.equal(h.exists('.request/auth-copy-2/admin/list-users.json'), true);

    await page.click(folder('auth-copy'), { button: 'right' });
    await choose('Duplicate Folder');
    assert.equal(h.readJson('.request/auth-copy-copy/login.json').request.url, '{{baseUrl}}/login?copy=1');
    assert.deepEqual(h.readJson('.request/_order.json')['.request'], ['other.json', 'auth', 'auth-copy-2', 'auth-copy', 'auth-copy-copy']);
  });

  it('a sub-folder can be duplicated inside its parent', async () => {
    await page.click('.tree-item.folder[data-node-path=".request/auth/admin"]', { button: 'right' });
    await choose('Duplicate Folder');
    assert.equal(h.exists('.request/auth/admin-copy/list-users.json'), true);
    assert.deepEqual(h.readJson('.request/_order.json')['.request/auth'], ['logout.json', 'login.json', 'admin', 'admin-copy']);
  });

  it('unsaved typing in a request inside the folder is saved first, so the copy has it', async () => {
    await page.click('.tree-item.request[data-node-path=".request/auth/logout.json"]');
    await h.settle(400);
    await h.editor('requestBody').focus();
    await page.keyboard.type('typed just now');
    await page.click('.tree-item.folder[data-node-path=".request/auth"]', { button: 'right' });
    await choose('Duplicate Folder');
    assert.equal(h.readJson('.request/auth/logout.json').request.body, 'typed just now');
    assert.equal(h.readJson('.request/auth-copy-3/logout.json').request.body, 'typed just now');
    assert.equal(await page.inputValue('#requestName'), 'logout', 'the request that was open stays open');
    assert.equal(await h.editor('requestBody').value(), 'typed just now');
  });

  it('"+ Request" after duplicating creates the request inside the new copy', async () => {
    h.env.inputAnswers.push('made-in-copy');
    await page.click('#newRequestButton');
    await h.settle(600);
    assert.equal(h.exists('.request/auth-copy-3/made-in-copy.json'), true);
  });

  it('duplicating a request puts the copy right after the original', async () => {
    await page.click('.tree-item.request[data-node-path=".request/auth/logout.json"]', { button: 'right' });
    await choose('Duplicate Request');
    assert.equal(h.exists('.request/auth/logout-copy.json'), true);
    assert.deepEqual(h.readJson('.request/_order.json')['.request/auth'], ['logout.json', 'logout-copy.json', 'login.json', 'admin', 'admin-copy']);
  });

  it('a folder made by hand outside Fer can be duplicated too, even when empty', async () => {
    const fs = require('fs');
    const path = require('path');
    fs.mkdirSync(path.join(h.workspace, '.request', 'empty-one'));
    h.fireWatchers();
    await h.settle(500);
    await page.click(folder('empty-one'), { button: 'right' });
    await choose('Duplicate Folder');
    assert.equal(h.exists('.request/empty-one-copy'), true);
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
