// Tests for the layout of the panel: the request bar, the tabs of a request and
// of a response, the resizable panes, and the menus of the list.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, writeJson } = require('./harness');

const request = (name, url, extra = {}, method = 'GET') => ({
  name,
  request: { method, url: `{{baseUrl}}${url}`, headers: extra.headers || {}, body: extra.body || '' },
  scripts: { pre: extra.pre || '', after: extra.after || '' },
  ignoreSsl: false
});

describe('layout', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        writeJson(root, '.request/auth/login.json', request('login', '/login', {
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: '{ "user": "demo" }',
          after: "fer.test('ok', () => { fer.response.to.be.ok; });\nfer.test('wrong', () => { fer.expect(1).to.equal(2); });\nconsole.log('one');\nconsole.log('two');"
        }, 'POST'));
        writeJson(root, '.request/auth/admin/me.json', request('me', '/me'));
        writeJson(root, '.request/plain.json', request('plain', '/users'));
        writeJson(root, '.request/missing.json', request('missing', '/missing', {}, 'DELETE'));
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const treeItem = (name, type = 'request') => `.tree-item.${type}:has(.tree-label:text-is("${name}"))`;
  const treeRow = (name, type = 'request') => `.tree-row:has(> ${treeItem(name, type)})`;
  const activeTab = id => page.getAttribute(`#${id}`, 'data-active');
  const box = selector => page.locator(selector).boundingBox();
  const state = () => h.webviewState();

  it('the panel uses the whole width of the tab', async () => {
    const toolbar = await box('.toolbar');
    assert.equal(toolbar.x, 0);
    assert.equal(toolbar.width, 1500);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight), true, 'nothing overflows the panel');
  });

  it('a request has its name as a title and method, URL, Send and Save in one bar', async () => {
    await h.openRequest('login');
    assert.equal(await page.textContent('.crumbs'), 'auth /');
    const [method, url, send, save] = await Promise.all(['#requestMethod', '.url-field', '#sendRequestPrimary', '#saveRequestPrimary'].map(box));
    assert.ok(method.x < url.x && url.x < send.x && send.x < save.x, 'left to right: method, URL, Send, Save');
    for (const part of [url, send, save]) {
      assert.ok(Math.abs(part.y - method.y) <= 2 && Math.abs(part.height - method.height) <= 2, 'all on one line and equally tall');
    }
    assert.equal(await page.textContent('#sendRequestPrimary'), 'Send');
    assert.match(await page.getAttribute('#requestMethod', 'class'), /method-post/);

    await h.openRequest('me');
    assert.equal(await page.textContent('.crumbs'), 'auth / admin /');
    assert.match(await page.getAttribute('#requestMethod', 'class'), /method-get/);
    await page.selectOption('#requestMethod', 'DELETE');
    assert.match(await page.getAttribute('#requestMethod', 'class'), /method-delete/);
    await page.selectOption('#requestMethod', 'GET');

    await h.openRequest('plain');
    assert.equal(await page.$('.crumbs'), null, 'a request at the top level has no folder in front of its name');
  });

  it('a request opens on the tab that suits it, and the tabs show what is filled in', async () => {
    await h.openRequest('login');
    assert.equal(await activeTab('requestTabs'), 'body', 'a POST with a body starts on Body');
    assert.equal(await page.isVisible('#requestBody + .CodeMirror'), true);
    assert.equal(await page.isVisible('#requestHeaders + .CodeMirror'), false);
    assert.equal(await page.textContent('#tabCountHeaders'), '2');
    // the marks follow the text one frame later
    const dots = async () => {
      await h.settle(80);
      return page.$$eval('#requestTabs .tab-dot', nodes => nodes.map(node => !node.classList.contains('hidden')));
    };
    assert.deepEqual(await dots(), [true, false, true], 'body and after script have text, the pre script does not');

    await h.editor('requestPre').set("print('x');");
    assert.deepEqual(await dots(), [true, true, true]);
    await h.editor('requestPre').set('');
    await h.editor('requestHeaders').set('{ "A": "1", "B": "2", "C": "3" }');
    await h.settle(80);
    assert.equal(await page.textContent('#tabCountHeaders'), '3');
    await h.editor('requestHeaders').set('{ "Content-Type": "application/json", "Accept": "application/json" }');

    await h.openRequest('plain');
    assert.equal(await activeTab('requestTabs'), 'headers', 'a GET without a body starts on Headers');
    assert.equal(await page.isVisible('#tabCountHeaders'), false);
  });

  it('clicking a tab shows its editor, and the choice is kept for the next request', async () => {
    await h.openRequest('login');
    await page.click('#requestTabs .tab[data-tab="after"]');
    assert.equal(await activeTab('requestTabs'), 'after');
    assert.equal(await page.isVisible('#requestAfter + .CodeMirror'), true);
    assert.equal(await page.isVisible('#requestBody + .CodeMirror'), false);
    assert.match(await page.textContent('#requestAfter + .CodeMirror .CodeMirror-code'), /fer\.test\('ok'/, 'the editor is drawn once its tab is open');
    assert.equal((await state()).requestTab, 'after');

    await h.openRequest('plain');
    assert.equal(await activeTab('requestTabs'), 'after', 'the next request opens on the same tab');

    await page.focus('#requestTabs .tab[data-tab="after"]');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await activeTab('requestTabs'), 'pre', 'arrow keys move between tabs');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    assert.equal(await activeTab('requestTabs'), 'settings');
  });

  it('the editor of a tab fills the tab and scrolls inside itself', async () => {
    await h.openRequest('login');
    await h.tab('requestTabs', 'body');
    const pane = await box('#requestPanels');
    const editor = await box('#requestBody + .CodeMirror');
    assert.ok(editor.height > pane.height - 90 && editor.height <= pane.height, `editor ${editor.height} in a tab of ${pane.height}`);

    await h.editor('requestBody').set(Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'));
    const grown = await box('#requestBody + .CodeMirror');
    assert.equal(Math.round(grown.height), Math.round(editor.height), 'more text does not make the editor taller');
    assert.equal(await page.evaluate(() => {
      const scroller = document.querySelector('#requestBody + .CodeMirror .CodeMirror-scroll');
      return scroller.scrollHeight > scroller.clientHeight;
    }), true, 'it scrolls inside itself');
    assert.equal(await page.evaluate(() => document.getElementById('requestPanels').scrollHeight <= document.getElementById('requestPanels').clientHeight + 1), true, 'the tab itself does not scroll');
    await h.editor('requestBody').set('{ "user": "demo" }');
  });

  it('a message about broken JSON lies over the bottom of the editor, in view', async () => {
    await h.editor('requestBody').set('{ "user": }');
    await page.waitForSelector('#requestBodyStatus:not(.hidden)', { timeout: 3000 });
    const status = await box('#requestBodyStatus');
    const editor = await box('#requestBody + .CodeMirror');
    assert.ok(status.y >= editor.y && status.y + status.height <= editor.y + editor.height, 'the message is inside the editor box');
    assert.ok(status.y + status.height <= 950, 'and on screen');
    await h.editor('requestBody').set('{ "user": "demo" }');
  });

  it('Settings holds Ignore SSL as a switch and opens the JSON file of the request', async () => {
    await page.click('#requestTabs .tab[data-tab="settings"]');
    assert.equal(await page.isVisible('#requestIgnoreSsl'), true);
    assert.equal(await h.isDirty(), false);
    await page.check('#requestIgnoreSsl');
    assert.equal(await h.isDirty(), true);
    await page.uncheck('#requestIgnoreSsl');
    assert.equal(await h.isDirty(), false);
    assert.equal(await page.textContent('.setting-path'), '.request/auth/login.json');

    const opened = h.env.openedDocuments.length;
    await page.click('#openRequestJson');
    await h.settle(300);
    assert.equal(h.env.openedDocuments.length, opened + 1);
    await h.tab('requestTabs', 'body');
  });

  it('the response shows status, time and size at the top, and its parts as tabs with counts', async () => {
    assert.equal(await page.textContent('#responseMeta'), '');
    assert.match(await page.textContent('#responsePanel'), /No response yet/);
    assert.deepEqual(await page.$$eval('#responseTabs .tab-count', nodes => nodes.map(node => node.classList.contains('hidden'))), [true, true, true]);

    await h.send();
    assert.match(await page.textContent('#responseMeta .status-pill'), /^200 OK$/);
    assert.match(await page.getAttribute('#responseMeta .status-pill', 'class'), /status-success/);
    assert.equal(await page.locator('#responseMeta .meta-chip').count(), 2, 'time and size');
    assert.equal(await page.textContent('#responseHeadersCount'), '5');
    assert.equal(await page.textContent('#responseTestsCount'), '1/2');
    assert.match(await page.getAttribute('#responseTestsCount', 'class'), /tab-count-bad/, 'a failed test turns the count red');
    assert.equal(await page.textContent('#responseOutputCount'), '2');

    assert.equal(await activeTab('responseTabs'), 'body');
    assert.equal(await page.isVisible('.response-body-viewer .CodeMirror'), true);
    assert.equal(await page.isVisible('#testResultsList'), false);

    await page.click('#responseTabs .tab[data-tab="tests"]');
    assert.equal(await page.isVisible('#testResultsList'), true);
    assert.deepEqual(await page.$$eval('#testResultsList .test-mark', nodes => nodes.map(node => node.textContent)), ['PASS', 'FAIL']);
    assert.equal(await page.textContent('#testSummary'), '1 passed, 1 failed');

    await page.click('#responseTabs .tab[data-tab="headers"]');
    assert.match(await page.textContent('.response-headers-table'), /content-type\s*application\/json/);

    await page.click('#responseTabs .tab[data-tab="output"]');
    assert.equal(await page.textContent('#scriptOutputPanel'), 'one\ntwo');
    assert.equal((await state()).responseTab, 'output');
  });

  it('the response tab stays where it was for the next response; a request without an answer goes back to Body', async () => {
    await h.openRequest('missing');
    assert.equal(await activeTab('responseTabs'), 'output');
    assert.match(await page.textContent('#scriptOutputPanel'), /No script output yet/);
    await h.send();
    assert.equal(await activeTab('responseTabs'), 'output');
    assert.match(await page.getAttribute('#responseMeta .status-pill', 'class'), /status-warning/, 'a 4xx answer is amber');
    assert.match(await page.textContent('#responseMeta .status-pill'), /^404 Not Found$/);

    await page.click('#responseTabs .tab[data-tab="tests"]');
    assert.match(await page.textContent('#testsEmpty'), /No tests yet/);

    await h.editor('requestUrl').set('http://127.0.0.1:1/nothing');
    await h.send();
    assert.equal(await activeTab('responseTabs'), 'body');
    assert.match(await page.textContent('#responseMeta .status-pill'), /^Not sent$/);
    assert.match(await page.getAttribute('#responseMeta .status-pill', 'class'), /status-error/);
    assert.match(await page.textContent('#responsePanel .response-error'), /There is no response.*Connection refused/s);
    assert.equal(await page.isVisible('#copyResponseButton'), false);
    await h.editor('requestUrl').set('{{baseUrl}}/missing');
    await h.save();
  });

  it('the body viewer uses the room the response has', async () => {
    await h.openRequest('plain');
    await h.send();
    await h.tab('responseTabs', 'body');
    const panels = await box('#responsePanels');
    const viewer = await box('.response-body-viewer');
    assert.ok(viewer.height > panels.height - 60, `viewer ${viewer.height} of ${panels.height}`);
    assert.ok(viewer.width > panels.width - 60);
    assert.match(await page.textContent('.response-body-viewer .CodeMirror-code'), /"name": "Ada"/);
  });

  it('the response can sit below the request or next to it, and the choice is kept', async () => {
    const side = async () => {
      const [main, response] = await Promise.all([box('.main'), box('.response')]);
      return response.x >= main.x + main.width - 1 ? 'right' : response.y >= main.y + main.height - 1 ? 'bottom' : 'overlapping';
    };
    assert.equal(await side(), 'right', 'a wide panel starts with the response at the side');
    await page.click('#responseDockButton');
    assert.equal(await side(), 'bottom');
    assert.equal((await state()).responseDock, 'bottom');
    assert.match(await page.getAttribute('#responseDockButton', 'title'), /next to the request/);
    assert.equal(await page.isVisible('.response-body-viewer .CodeMirror'), true);
    const viewer = await box('.response-body-viewer');
    assert.ok(viewer.width > 900, 'the viewer follows the new shape');

    await page.click('#responseDockButton');
    assert.equal(await side(), 'right');
    assert.equal((await state()).responseDock, 'right');
  });

  it('dragging the lines between the panes resizes them; a double-click resets', async () => {
    const drag = async (selector, dx, dy) => {
      const handle = await box(selector);
      const x = handle.x + handle.width / 2;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 });
      await page.mouse.move(x + dx, y + dy, { steps: 3 });
      await page.mouse.up();
      await h.settle(100);
    };

    const responseDefault = (await box('.response')).width;
    const sidebarBefore = (await box('.sidebar')).width;
    await drag('#sidebarSplitter', 90, 0);
    const sidebarAfter = (await box('.sidebar')).width;
    assert.ok(Math.abs(sidebarAfter - (sidebarBefore + 90)) <= 3, `sidebar ${sidebarBefore} -> ${sidebarAfter}`);
    assert.equal(Math.round((await state()).sidebarWidth), Math.round(sidebarAfter));
    await drag('#sidebarSplitter', -2000, 0);
    assert.equal((await box('.sidebar')).width, 180, 'it does not get narrower than the list needs');

    const responseBefore = (await box('.response')).width;
    await drag('#responseSplitter', -120, 0);
    const responseAfter = (await box('.response')).width;
    assert.ok(Math.abs(responseAfter - (responseBefore + 120)) <= 3, `response ${responseBefore} -> ${responseAfter}`);
    await drag('#responseSplitter', 3000, 0);
    assert.equal((await box('.response')).width, 280);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

    await page.dblclick('#sidebarSplitter');
    await page.dblclick('#responseSplitter');
    assert.equal((await box('.sidebar')).width, 280);
    assert.ok(Math.abs((await box('.response')).width - responseDefault) <= 2, 'the response is back at its own width');
    const saved = await state();
    assert.equal(saved.sidebarWidth, null);
    assert.equal(saved.responseWidth, null);

    // below the request, the same line changes the height
    await page.click('#responseDockButton');
    const heightBefore = (await box('.response')).height;
    await drag('#responseSplitter', 0, -100);
    assert.ok(Math.abs((await box('.response')).height - (heightBefore + 100)) <= 3);
    await page.dblclick('#responseSplitter');
    await page.click('#responseDockButton');
  });

  it('every row of the list has a "..." button that opens the same menu as a right-click', async () => {
    const menuOf = async (name, type) => {
      await page.hover(treeItem(name, type));
      await page.click(`${treeRow(name, type)} > .tree-more`);
      const items = await page.$$eval('.tree-context-item', nodes => nodes.map(node => node.textContent));
      const groups = await page.locator('.tree-context-separator').count();
      await page.keyboard.press('Escape');
      return { items, groups };
    };
    assert.deepEqual(await menuOf('plain', 'request'), {
      items: ['New Request', 'New Folder', 'Duplicate Request', 'Rename Request', 'Open JSON File', 'Delete Request'],
      groups: 2
    });
    assert.deepEqual(await menuOf('auth', 'folder'), {
      items: ['New Request', 'New Folder', 'Folder Page', 'Run Folder', 'Duplicate Folder', 'Rename Folder', 'Delete Folder'],
      groups: 3
    });
    assert.equal(await page.locator('.tree-context-item .tree-context-icon svg').count(), 0, 'the menu is closed again');

    await page.hover(treeItem('plain'));
    await page.click(`${treeRow('plain')} > .tree-more`);
    assert.equal(await page.locator('.tree-context-item .tree-context-icon svg').count(), 6, 'every entry has an icon');
    await page.click('.tree-context-item:text-is("Duplicate Request")');
    await page.waitForFunction(() => document.getElementById('requestName')?.value === 'plain-copy', null, { timeout: 5000 });
    assert.equal(h.exists('.request/plain-copy.json'), true);
  });

  it('folders open and close with their arrow, and show a folder icon', async () => {
    assert.equal(await page.locator(`${treeItem('auth', 'folder')} .tree-folder-icon svg`).count(), 1);
    assert.equal(await page.isVisible(treeItem('login')), true);
    await page.click(`${treeRow('auth', 'folder')} > .tree-toggle`);
    assert.equal(await page.locator(treeItem('login')).count(), 0);
    assert.match(await page.getAttribute(`${treeRow('auth', 'folder')} > .tree-toggle`, 'class'), /collapsed/);
    await page.click(`${treeRow('auth', 'folder')} > .tree-toggle`);
    assert.equal(await page.isVisible(treeItem('login')), true);
  });

  it('a folder page has the same shape: run options and Run Folder in the bar, the scripts as tabs', async () => {
    await page.click(treeItem('auth', 'folder'), { button: 'right' });
    await page.click('.tree-context-item:text-is("Folder Page")');
    await page.waitForFunction(() => document.getElementById('folderName')?.textContent === 'auth', null, { timeout: 5000 });
    assert.equal(await page.isVisible('#folderLocation'), false, 'a top-level folder does not repeat its name');
    assert.equal(await activeTab('folderTabs'), 'pre');
    const [run, save, options] = await Promise.all([box('#runFolderPrimary'), box('#saveFolderPrimary'), box('#folderIterations')]);
    assert.ok(Math.abs(run.y - save.y) <= 2 && options.x < run.x && run.x < save.x);

    await page.click('#folderTabs .tab[data-tab="after"]');
    assert.equal(await page.isVisible('#folderAfter + .CodeMirror'), true);
    assert.equal(await page.isVisible('#folderPre + .CodeMirror'), false);
    await h.editor('folderAfter').set("print('x');");
    await h.settle(80);
    assert.deepEqual(await page.$$eval('#folderTabs .tab-dot', nodes => nodes.map(node => !node.classList.contains('hidden'))), [false, true]);
    await h.editor('folderAfter').set('');
    await page.click('#folderTabs .tab[data-tab="about"]');
    assert.match(await page.textContent('#folderPanels .about-panel'), /Sends the requests of this folder one after another/);
    await page.click('#folderTabs .tab[data-tab="pre"]');

    await page.click(treeItem('me'), { button: 'right' });
    await page.keyboard.press('Escape');
    await page.click(`${treeRow('admin', 'folder')} > .tree-more`);
    await page.click('.tree-context-item:text-is("Folder Page")');
    await page.waitForFunction(() => document.getElementById('folderName')?.textContent === 'admin', null, { timeout: 5000 });
    assert.equal(await page.textContent('#folderLocation'), 'auth / admin');
    assert.equal(await page.isVisible('#folderLocation'), true);
  });

  it('a narrow panel puts the response below and keeps everything on screen', async () => {
    await h.openRequest('login');
    await page.setViewportSize({ width: 860, height: 700 });
    await h.settle(250);
    const [main, response] = await Promise.all([box('.main'), box('.response')]);
    assert.ok(response.y >= main.y + main.height - 1, 'response below the request');
    assert.equal(await page.isDisabled('#responseDockButton'), true, 'there is no room at the side');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    const send = await box('#sendRequestPrimary');
    assert.ok(send.x + send.width <= 860, 'Send stays in view');
    await page.setViewportSize({ width: 1500, height: 950 });
    await h.settle(250);
    const again = await Promise.all([box('.main'), box('.response')]);
    assert.ok(again[1].x >= again[0].x + again[0].width - 1, 'and goes back to the side when there is room');
  });

  it('nothing went wrong in the page along the way', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
