// Tests for the folder page: the scripts of a folder, and running a folder.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, writeJson } = require('./harness');

const request = (name, url, scripts = {}, method = 'GET') => ({
  name,
  request: { method, url: `{{baseUrl}}${url}`, headers: {}, body: '' },
  scripts: { pre: '', after: '', ...scripts },
  ignoreSsl: false
});

describe('folder page', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        writeJson(root, '.request/flow/1-login.json', request('1-login', '/login', { after: "fer.variables.set('token', fer.response.json().token);" }, 'POST'));
        writeJson(root, '.request/flow/2-me.json', request('2-me', '/me', { pre: "print('token starts with', String(fer.variables.get('token')).slice(0, 4));", after: "fer.test('logged in', () => { fer.response.to.have.status(200); });" }));
        writeJson(root, '.request/flow/deep/3-missing.json', request('3-missing', '/missing'));
        writeJson(root, '.request/flow/4-boom.json', request('4-boom', '/boom'));
        writeJson(root, '.request/slowdir/a-slow.json', request('a-slow', '/slow'));
        writeJson(root, '.request/slowdir/b-after.json', request('b-after', '/echo/after-slow'));
        writeJson(root, '.request/jump/a.json', request('a', '/echo/a', { after: "fer.execution.setNextRequest('c');" }));
        writeJson(root, '.request/jump/b.json', request('b', '/echo/b'));
        writeJson(root, '.request/jump/c.json', request('c', '/echo/c'));
        writeJson(root, '.request/other.json', request('other', '/echo/other'));
        writeJson(root, '.request/_order.json', {
          '.request': ['other.json', 'flow', 'jump', 'slowdir'],
          '.request/flow': ['1-login.json', '2-me.json', 'deep', '4-boom.json']
        });
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const folder = name => `.tree-item.folder:has(.tree-label:text-is("${name}"))`;
  const treeItem = name => `.tree-item.request:has(.tree-label:text-is("${name}"))`;
  const text = selector => page.textContent(selector);
  const menuItems = async (selector, options = {}) => {
    await page.click(selector, { button: 'right', ...options });
    const items = await page.$$eval('.tree-context-item', nodes => nodes.map(node => node.textContent));
    await page.keyboard.press('Escape');
    return items;
  };
  const choose = async (selector, entry) => {
    await page.click(selector, { button: 'right' });
    await page.click(`.tree-context-item:text-is("${entry}")`);
    await h.settle(500);
  };
  const openPage = async name => {
    await choose(folder(name), 'Folder Page');
    await page.waitForFunction(expected => document.getElementById('folderName')?.textContent === expected, name, { timeout: 5000 });
    await h.settle(150);
  };
  const waitForRunEnd = async () => {
    await page.waitForFunction(() => document.getElementById('runFolderPrimary')?.textContent === 'Run Folder' && !document.querySelector('.run-state-running'), null, { timeout: 15000 });
    await h.settle(200);
  };
  const run = async () => {
    await page.click('#runFolderPrimary');
    await waitForRunEnd();
  };
  const rows = () => page.$$eval('.run-entry', nodes => nodes.map(node => [
    node.querySelector('.run-entry-name').textContent,
    node.querySelector('.run-entry-status').textContent,
    Array.from(node.classList).find(name => name.startsWith('run-entry-') && name !== 'run-entry').replace('run-entry-', '')
  ]));
  const metrics = () => page.$$eval('.run-metrics .response-metric-value', nodes => nodes.slice(0, 3).map(node => node.textContent));
  const sentPaths = () => h.api.requests.map(entry => `${entry.method} ${entry.url}`);
  const isFolderDirty = () => page.evaluate(() => document.getElementById('saveFolderPrimary')?.classList.contains('save-button-dirty') === true);

  it('folders (and the empty area) offer the page and the run; requests do not', async () => {
    assert.deepEqual(await menuItems(folder('flow')), ['New Request', 'New Folder', 'Folder Page', 'Run Folder', 'Duplicate Folder', 'Rename Folder', 'Delete Folder']);
    assert.deepEqual(await menuItems('#requestTree', { position: { x: 120, y: 700 } }), ['New Request', 'New Folder', 'Page of All Requests', 'Run All Requests']);
    const requestMenu = await menuItems(treeItem('other'));
    assert.ok(!requestMenu.includes('Folder Page') && !requestMenu.includes('Run Folder'));
  });

  it('opens a page for the folder with two script editors and an empty run result', async () => {
    await h.openRequest('other');
    await openPage('flow');

    assert.equal(await text('#folderLocation'), 'flow');
    assert.equal(await text('#folderCount'), '4 requests');
    assert.equal(await text('#runFolderPrimary'), 'Run Folder');
    assert.equal(await h.editor('folderPre').value(), '');
    assert.equal(await h.editor('folderAfter').value(), '');
    assert.equal(await page.$('#requestName'), null, 'the request editor is gone');

    assert.equal(await text('#responseTitle'), 'Run Result');
    assert.match(await text('#responsePanel'), /was not run yet/);
    assert.equal(await page.isVisible('#responseTabs'), false, 'a run result has no response tabs');
    const isSelected = selector => page.$eval(selector, node => node.classList.contains('selected'));
    assert.equal(await isSelected(folder('flow')), true);
    assert.equal(await isSelected(treeItem('other')), false);
  });

  it('saves the folder scripts in the folder and marks the folder in the list', async () => {
    assert.equal(await page.$(`${folder('flow')} .tree-folder-scripts`), null);
    assert.equal(await isFolderDirty(), false);

    await h.editor('folderPre').focus();
    await page.keyboard.type("fer.request.headers.upsert({ key: 'X-Folder', value: 'flow' });");
    assert.equal(await isFolderDirty(), true);
    await h.editor('folderAfter').set("fer.test('no server error', () => { fer.expect(fer.response.code).to.be.below(500); });");

    await h.save();
    assert.equal(await isFolderDirty(), false);
    assert.deepEqual(h.readJson('.request/flow/_folder.json'), {
      scripts: {
        pre: "fer.request.headers.upsert({ key: 'X-Folder', value: 'flow' });",
        after: "fer.test('no server error', () => { fer.expect(fer.response.code).to.be.below(500); });"
      }
    });
    assert.equal(await text(`${folder('flow')} .tree-folder-scripts`), 'JS');
    assert.equal(await page.$(`${folder('jump')} .tree-folder-scripts`), null);
    // the settings file is not listed as a request
    assert.equal(await page.$(treeItem('_folder')), null);
    // the cursor is still in the editor after the save
    assert.equal(await h.editor('folderPre').value(), "fer.request.headers.upsert({ key: 'X-Folder', value: 'flow' });");
  });

  it('undo, suggestions and the larger editor work in the folder scripts', async () => {
    const pre = h.editor('folderPre');
    // Typing that follows other typing within 0.4 s is one undo step; this is a new step.
    await h.settle(600);
    await pre.focus();
    await page.keyboard.type('\nfer.');
    await page.waitForSelector('.CodeMirror-hints', { timeout: 3000 });
    // The list is first shown for "fer" and then redrawn for what follows the dot.
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.CodeMirror-hints .fer-hint-label')).some(node => node.textContent.startsWith('test')), null, { timeout: 3000 });
    assert.ok((await h.hints()).some(label => label.startsWith('test')), 'fer.* is suggested');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await h.settle(100);
    assert.equal(await pre.value(), "fer.request.headers.upsert({ key: 'X-Folder', value: 'flow' });");
    assert.equal(await isFolderDirty(), false);

    await page.click('#openFolderPreFullscreen');
    assert.equal(await text('#textWorkbenchTitle'), 'Folder Pre Script');
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#textWorkbench'), false);
    assert.equal(await isFolderDirty(), false);
  });

  it('the folder scripts run when a single request of the folder is sent, and not for requests outside', async () => {
    await h.openRequest('1-login');
    assert.equal(await text('#responseTitle'), 'Response');
    assert.equal(await page.isVisible('#responseTabs'), true);
    h.api.requests.length = 0;
    await h.send();
    assert.equal(h.api.requests[0].headers['x-folder'], 'flow');
    assert.deepEqual(await page.$$eval('#testResultsList .test-name', nodes => nodes.map(node => node.textContent)), ['no server error']);

    await h.openRequest('3-missing');
    await h.send();
    assert.equal(h.api.requests[1].headers['x-folder'], 'flow', 'requests in sub-folders are covered too');

    await h.openRequest('other');
    await h.send();
    assert.equal(h.api.requests[2].headers['x-folder'], undefined);
    assert.equal(await page.isVisible('#testResults'), false);
  });

  it('Run Folder sends every request in the order of the list and shows how each went', async () => {
    await openPage('flow');
    h.api.requests.length = 0;
    await run();

    assert.deepEqual(sentPaths(), ['POST /login', 'GET /me', 'GET /missing', 'GET /boom']);
    assert.ok(h.api.requests.every(entry => entry.headers['x-folder'] === 'flow'));
    assert.deepEqual(await rows(), [
      ['1-login', '200', 'success'],
      ['2-me', '200', 'success'],
      ['3-missing', '404', 'warning'],
      ['4-boom', '500', 'error']
    ]);
    // requests 4, failed 1, tests: "no server error" x4 (one fails) + "logged in"
    assert.deepEqual(await metrics(), ['4', '1', '4 / 5']);
    assert.equal(await text('#runState'), 'Finished: 1 request failed.');
    assert.deepEqual(await page.$$eval('.run-entry-tests', nodes => nodes.map(node => node.textContent)), ['1/1', '2/2', '1/1', '0/1']);

    // the list on the left shows the outcome of each request
    assert.match(await page.getAttribute(`${treeItem('2-me')} .tree-status-dot`, 'class'), /tree-status-success/);
    assert.match(await page.getAttribute(`${treeItem('3-missing')} .tree-status-dot`, 'class'), /tree-status-warning/);
    assert.match(await page.getAttribute(`${treeItem('4-boom')} .tree-status-dot`, 'class'), /tree-status-error/);
  });

  it('a row opens to show its tests and script output; variables travelled along the run', async () => {
    await page.click('.run-entry:has(.run-entry-name:text-is("2-me")) summary');
    const row = '.run-entry:has(.run-entry-name:text-is("2-me"))';
    assert.match(await text(`${row} .run-entry-facts`), /Succeeded · 200 OK · \d+ ms/);
    assert.deepEqual(await page.$$eval(`${row} .test-row`, nodes => nodes.map(node => node.textContent)), ['PASSno server error', 'PASSlogged in']);
    assert.equal(await text(`${row} .run-entry-logs`), 'token starts with tok_');

    await page.click('.run-entry:has(.run-entry-name:text-is("4-boom")) summary');
    const failed = '.run-entry:has(.run-entry-name:text-is("4-boom"))';
    assert.match(await text(`${failed} .test-fail`), /FAILno server error.*expected 500 to be below 500/);
  });

  it('"Open request" shows the request with the response it got in the run, and the run result is kept', async () => {
    await page.click('.run-entry:has(.run-entry-name:text-is("4-boom")) .run-entry-open');
    await page.waitForFunction(() => document.getElementById('requestName')?.value === '4-boom', null, { timeout: 5000 });
    await h.settle(200);
    assert.equal(await text('#responseTitle'), 'Response');
    assert.match(await text('#responseMeta'), /500 Internal Server Error/);
    assert.deepEqual(await page.$$eval('#testResultsList .test-mark', nodes => nodes.map(node => node.textContent)), ['FAIL']);

    await openPage('flow');
    assert.equal((await rows()).length, 4);
    assert.equal(await h.editor('folderPre').value(), "fer.request.headers.upsert({ key: 'X-Folder', value: 'flow' });");
  });

  it('Ctrl+Enter runs the folder and saves unsaved scripts first', async () => {
    await h.editor('folderPre').set("fer.request.headers.upsert({ key: 'X-Folder', value: 'second' });");
    assert.equal(await isFolderDirty(), true);
    h.api.requests.length = 0;
    await h.editor('folderPre').focus();
    await page.keyboard.press('Control+Enter');
    await waitForRunEnd();

    assert.equal(h.readJson('.request/flow/_folder.json').scripts.pre, "fer.request.headers.upsert({ key: 'X-Folder', value: 'second' });");
    assert.equal(await isFolderDirty(), false);
    assert.deepEqual(h.api.requests.map(entry => entry.headers['x-folder']), ['second', 'second', 'second', 'second']);
    assert.equal((await rows()).length, 4, 'the new run replaced the old result');
  });

  it('runs the folder several times when asked', async () => {
    await page.fill('#folderIterations', '2');
    h.api.requests.length = 0;
    await run();
    assert.equal(h.api.requests.length, 8);
    assert.equal((await rows()).length, 8);
    assert.deepEqual(await page.$$eval('.run-pass-label', nodes => nodes.map(node => node.textContent)), ['Pass 1 of 2', 'Pass 2 of 2']);
    assert.deepEqual((await metrics()).slice(0, 2), ['8', '2']);
  });

  it('"Stop at the first failure" ends the run there', async () => {
    await page.check('#folderStopOnFailure');
    h.api.requests.length = 0;
    await run();
    assert.equal(h.api.requests.length, 4);
    assert.equal(await text('#runState'), 'Stopped at the first failure: "4-boom".');
    await page.uncheck('#folderStopOnFailure');
    await page.fill('#folderIterations', '1');
  });

  it('Clear empties the run result', async () => {
    await page.click('#clearResponseButton');
    assert.match(await text('#responsePanel'), /was not run yet/);
  });

  it('"Run Folder" in the menu opens the page and starts the run; setNextRequest jumps', async () => {
    h.api.requests.length = 0;
    await choose(folder('jump'), 'Run Folder');
    await page.waitForFunction(() => document.getElementById('folderName')?.textContent === 'jump', null, { timeout: 5000 });
    await waitForRunEnd();
    assert.deepEqual(sentPaths(), ['GET /echo/a', 'GET /echo/c']);
    assert.deepEqual((await rows()).map(row => row[0]), ['a', 'c']);
    assert.equal(await text('#runState'), 'Finished: all 2 requests went through.');
    assert.equal(await text('#folderCount'), '3 requests');
  });

  it('a run can be cancelled with the same button', async () => {
    await openPage('slowdir');
    h.api.requests.length = 0;
    await page.click('#runFolderPrimary');
    await page.waitForFunction(() => document.getElementById('runFolderPrimary')?.textContent === 'Cancel', null, { timeout: 3000 });
    await page.waitForFunction(() => /Running 1 of 2: a-slow/.test(document.getElementById('runState')?.textContent || ''), null, { timeout: 3000 });
    await page.click('#runFolderPrimary');
    await waitForRunEnd();
    assert.equal(await text('#runState'), 'The run was cancelled.');
    assert.deepEqual(await rows(), [['a-slow', 'cancelled', 'cancelled']]);
    assert.deepEqual(sentPaths(), ['GET /slow']);
  });

  it('the page of all requests holds scripts for every request and runs everything', async () => {
    await page.click('#requestTree', { button: 'right', position: { x: 120, y: 700 } });
    await page.click('.tree-context-item:text-is("Page of All Requests")');
    await page.waitForFunction(() => document.getElementById('folderName')?.textContent === 'All requests', null, { timeout: 5000 });
    assert.equal(await text('#folderCount'), '10 requests');

    await h.editor('folderPre').set("fer.request.headers.upsert({ key: 'X-Root', value: 'yes' });");
    await h.save();
    assert.equal(h.readJson('.request/_folder.json').scripts.pre, "fer.request.headers.upsert({ key: 'X-Root', value: 'yes' });");

    await h.openRequest('other');
    h.api.requests.length = 0;
    await h.send();
    assert.equal(h.api.requests[0].headers['x-root'], 'yes');

    // remove it again so the following tests are not affected
    await page.click('#requestTree', { button: 'right', position: { x: 120, y: 700 } });
    await page.click('.tree-context-item:text-is("Page of All Requests")');
    await page.waitForFunction(() => document.getElementById('folderName')?.textContent === 'All requests', null, { timeout: 5000 });
    await h.settle(150);
    await h.editor('folderPre').set('');
    await h.save();
    assert.equal(h.exists('.request/_folder.json'), false, 'empty scripts leave no file behind');
  });

  it('leaving the page with unsaved scripts saves them', async () => {
    await openPage('jump');
    await h.editor('folderAfter').set("print('jump after');");
    await page.click(treeItem('other'));
    await page.waitForFunction(() => document.getElementById('requestName')?.value === 'other', null, { timeout: 5000 });
    await h.settle(300);
    assert.equal(h.readJson('.request/jump/_folder.json').scripts.after, "print('jump after');");
  });

  it('the page follows a renamed folder, keeps its scripts in a copy, and closes when the folder is deleted', async () => {
    await openPage('jump');
    h.env.inputAnswers.push('hops');
    await choose(folder('jump'), 'Rename Folder');
    await page.waitForFunction(() => document.getElementById('folderName')?.textContent === 'hops', null, { timeout: 5000 });
    assert.equal(await h.editor('folderAfter').value(), "print('jump after');");
    assert.equal(h.readJson('.request/hops/_folder.json').scripts.after, "print('jump after');");

    await choose(folder('hops'), 'Duplicate Folder');
    assert.equal(h.readJson('.request/hops-copy/_folder.json').scripts.after, "print('jump after');");

    await openPage('hops-copy');
    await choose(folder('hops-copy'), 'Delete Folder');
    await h.settle(300);
    assert.equal(await page.$('#folderPage'), null);
    assert.equal(await text('#responseTitle'), 'Response');
  });

  it('an empty folder says there is nothing to run', async () => {
    h.env.inputAnswers.push('nothing-here');
    await page.click('#requestTree', { button: 'right', position: { x: 120, y: 700 } });
    await page.click('.tree-context-item:text-is("New Folder")');
    await page.waitForSelector(folder('nothing-here'), { timeout: 5000 });
    await openPage('nothing-here');
    assert.equal(await text('#folderCount'), 'No requests in this folder yet');
    await run();
    assert.equal(await text('#runState'), 'There are no requests in this folder to run.');
  });

  it('nothing went wrong in the page along the way', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
