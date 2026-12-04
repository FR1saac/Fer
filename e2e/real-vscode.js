// Checks Fer inside a REAL VS Code window.
//
// The other e2e tests imitate VS Code; this one starts an actual, separate VS
// Code (own profile, own extensions folder - it does not touch your normal VS
// Code), loads Fer from this folder, and drives the panel through VS Code's
// debugging port. It covers the things only real VS Code can prove: that the
// panel loads under VS Code's security policy, that keys such as Ctrl+Z,
// Ctrl+C/V and Ctrl + behave, that VS Code itself does not zoom, and that a
// folder page opens, saves its scripts and runs its folder.
//
//   npm run test:vscode
//
// Needs VS Code to be installed. Set VSCODE_EXE when it is not in the usual place.
const { spawn } = require('child_process');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');

const REPO = path.join(__dirname, '..');
const PORT = Number(process.env.FER_VSCODE_PORT || 9229);
const SHOTS = path.join(__dirname, '.shots');

function findVsCode() {
  const candidates = [
    process.env.VSCODE_EXE,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
    'C:\\Program Files\\Microsoft VS Code\\Code.exe',
    '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    '/usr/share/code/code',
    '/usr/bin/code'
  ].filter(Boolean);
  const found = candidates.find(candidate => fs.existsSync(candidate));
  if (!found) {
    throw new Error('VS Code was not found. Set VSCODE_EXE to the path of Code.exe.');
  }
  return found;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function connect() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch {
      await sleep(500);
    }
  }
  throw new Error(`Could not connect to VS Code on port ${PORT}.`);
}

/** The frame that holds the Fer panel (it sits inside VS Code's webview frames). */
async function findFerFrame(page) {
  for (let attempt = 0; attempt < 60; attempt++) {
    for (const frame of page.frames()) {
      try {
        if (await frame.evaluate(() => !!document.getElementById('requestTree') && document.getElementById('editorPanel')?.textContent !== 'Loading...')) {
          return frame;
        }
      } catch {
        // frame not ready
      }
    }
    await sleep(500);
  }
  throw new Error('The Fer panel did not appear in VS Code.');
}

const results = [];
async function check(name, action) {
  try {
    await action();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAIL  ${name}\n      ${String(error.message).split('\n').slice(0, 4).join('\n      ')}`);
  }
}

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-vscode-'));
  const workspace = path.join(work, 'workspace');
  fs.cpSync(path.join(REPO, 'sample-workspace'), workspace, { recursive: true });
  // A request that needs no internet.
  fs.writeFileSync(path.join(workspace, '.request', 'local.json'), JSON.stringify({
    name: 'local',
    request: { method: 'POST', url: '{{baseUrl}}/anything', headers: { 'Content-Type': 'application/json' }, body: '{\n  "name": "Ada",\n  "roles": ["admin"]\n}' },
    scripts: { pre: '', after: '' },
    ignoreSsl: false
  }, null, 2));
  // A folder whose requests go to a server on this machine, to run a folder without internet.
  const seen = [];
  const localServer = http.createServer((req, res) => {
    seen.push({ url: req.url, folderHeader: req.headers['x-folder'] });
    res.writeHead(req.url === '/second' ? 404 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ path: req.url }));
  });
  await new Promise(resolve => localServer.listen(0, '127.0.0.1', resolve));
  const localUrl = `http://127.0.0.1:${localServer.address().port}`;
  for (const name of ['first', 'second']) {
    fs.mkdirSync(path.join(workspace, '.request', 'localrun'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.request', 'localrun', `${name}.json`), JSON.stringify({
      name,
      request: { method: 'GET', url: `${localUrl}/${name}`, headers: {}, body: '' },
      scripts: { pre: '', after: '' },
      ignoreSsl: false
    }, null, 2));
  }
  fs.mkdirSync(SHOTS, { recursive: true });

  const code = spawn(findVsCode(), [
    '--user-data-dir', path.join(work, 'profile'),
    '--extensions-dir', path.join(work, 'extensions'),
    `--remote-debugging-port=${PORT}`,
    '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-updates', '--new-window',
    `--extensionDevelopmentPath=${REPO}`,
    workspace
  ], { stdio: 'ignore', detached: false });

  let browser;
  try {
    browser = await connect();
    const page = browser.contexts()[0].pages().find(candidate => candidate.url().includes('workbench')) || browser.contexts()[0].pages()[0];
    const fer = await findFerFrame(page);

    const windowZoom = () => page.evaluate(() => window.devicePixelRatio);
    const editorOf = id => `document.getElementById('${id}').nextElementSibling.CodeMirror`;
    const value = id => fer.evaluate(new Function(`return ${editorOf(id)}.getValue();`));
    const focusEnd = id => fer.evaluate(new Function(`const cm = ${editorOf(id)}; cm.focus(); cm.execCommand('goDocEnd');`));
    const workbenchFont = () => fer.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#textWorkbench .CodeMirror')).fontSize));
    const shot = name => page.screenshot({ path: path.join(SHOTS, `vscode-${name}.png`) });

    await check('the panel loads in real VS Code with the current layout', async () => {
      assert.equal(await fer.locator('#variablesMenuButton').isVisible(), true, 'the "More" button is there');
      assert.ok(await fer.locator('.tree-item.request').count() >= 4);
      await shot('1-panel');
    });

    await check('scrollbars use Fer\'s light colours, not the dark theme\'s black', async () => {
      const color = await fer.evaluate(() => getComputedStyle(document.documentElement).scrollbarColor);
      assert.match(color, /rgb\(194, 186, 166\)/, `scrollbar-color is ${color}`);
    });

    // Every piece of text of an editor must be inside the editor's box, not cut off.
    const textFits = id => fer.evaluate(fieldId => {
      const wrapper = document.getElementById(fieldId).nextElementSibling;
      const box = wrapper.getBoundingClientRect();
      const lines = Array.from(wrapper.querySelectorAll('.CodeMirror-line'));
      const first = lines[0].getBoundingClientRect();
      const last = lines[lines.length - 1].getBoundingClientRect();
      return { height: Math.round(box.height), fits: first.top >= box.top - 0.5 && last.bottom <= box.bottom + 0.5, lines: lines.length };
    }, id);

    await check('the request that opens by itself at start-up is drawn completely (the URL is not cut off)', async () => {
      const url = await textFits('requestUrl');
      assert.ok(url.fits && url.height >= 30 && url.height <= 40, `URL field: ${JSON.stringify(url)}`);
      for (const id of ['requestHeaders', 'requestBody', 'requestPre', 'requestAfter']) {
        const editor = await textFits(id);
        assert.ok(editor.fits, `${id}: ${JSON.stringify(editor)}`);
      }
    });

    await check('a request opens with its code editors', async () => {
      await fer.locator('.tree-item.request:has(.tree-label:text-is("local"))').click();
      await fer.waitForFunction(() => document.getElementById('requestName')?.value === 'local');
      assert.match(await value('requestBody'), /"name": "Ada"/);
      assert.ok(await fer.locator('#requestBody + .CodeMirror .cm-property').count() > 0, 'JSON is coloured');
      const url = await textFits('requestUrl');
      assert.ok(url.fits && url.height >= 30 && url.height <= 40, `URL field: ${JSON.stringify(url)}`);
    });

    await check('editors grow with their text and never cut it off', async () => {
      const tenLines = Array.from({ length: 10 }, (_, i) => `const line${i} = ${i};`).join('\n');
      await fer.evaluate(new Function('text', `${editorOf('requestPre')}.setValue(text);`), tenLines);
      await sleep(300);
      const grown = await textFits('requestPre');
      assert.ok(grown.fits && grown.lines === 10 && grown.height > 230, `ten lines: ${JSON.stringify(grown)}`);
      await fer.evaluate(new Function(`${editorOf('requestPre')}.setValue('');`));
      await sleep(200);
      const empty = await textFits('requestPre');
      assert.ok(empty.height < 200, `empty again: ${JSON.stringify(empty)}`);
    });

    await check('typing, Ctrl+Z and Ctrl+Y work in a field (VS Code handles these keys itself)', async () => {
      const original = await value('requestBody');
      await focusEnd('requestBody');
      await page.keyboard.type(' typed');
      assert.equal(await value('requestBody'), original + ' typed');
      await page.keyboard.press('Control+z');
      await sleep(300);
      assert.equal(await value('requestBody'), original, 'Ctrl+Z took back exactly what was typed');
      await page.keyboard.press('Control+y');
      await sleep(300);
      assert.equal(await value('requestBody'), original + ' typed', 'Ctrl+Y brought it back');
      await page.keyboard.press('Control+z');
      await sleep(300);
      assert.equal(await value('requestBody'), original);
    });

    await check('copy and paste with the keyboard work in a field', async () => {
      await fer.evaluate(new Function(`const cm = ${editorOf('requestPre')}; cm.setValue('copy me'); cm.focus(); cm.execCommand('selectAll');`));
      await page.keyboard.press('Control+c');
      await sleep(300);
      await page.keyboard.press('End');
      await page.keyboard.press('Control+v');
      await sleep(400);
      assert.equal(await value('requestPre'), 'copy mecopy me');
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+x');
      await sleep(300);
      assert.equal(await value('requestPre'), '');
    });

    await check('Tab indents inside a field and does not leave it', async () => {
      await fer.evaluate(new Function(`const cm = ${editorOf('requestPre')}; cm.setValue('x'); cm.focus(); cm.setCursor({ line: 0, ch: 0 });`));
      await page.keyboard.press('Tab');
      assert.equal(await value('requestPre'), '  x');
      await fer.evaluate(new Function(`${editorOf('requestPre')}.setValue('');`));
    });

    await check('Ctrl+S saves the request', async () => {
      await focusEnd('requestBody');
      await page.keyboard.type(' ');
      await page.keyboard.press('Control+s');
      await sleep(800);
      assert.equal(JSON.parse(fs.readFileSync(path.join(workspace, '.request', 'local.json'), 'utf8')).request.body.endsWith('} '), true);
      assert.equal(await fer.evaluate(() => document.getElementById('saveRequestPrimary').classList.contains('save-button-dirty')), false);
    });

    let zoomBefore;
    await check('the enlarged editor shows the - 100% + buttons next to Close', async () => {
      await fer.locator('#openBodyFullscreen').click();
      await fer.locator('#textWorkbench').waitFor({ state: 'visible' });
      await sleep(400);
      for (const id of ['textWorkbenchSmaller', 'textWorkbenchZoom', 'textWorkbenchBigger', 'textWorkbenchClose']) {
        assert.equal(await fer.locator(`#${id}`).isVisible(), true, `${id} is visible`);
      }
      assert.equal(await fer.locator('#textWorkbenchZoom').textContent(), '100%');
      assert.equal(await workbenchFont(), 13);
      zoomBefore = await windowZoom();
      await shot('2-enlarged-editor');
    });

    await check('the + and - buttons change the text size', async () => {
      await fer.locator('#textWorkbenchBigger').click();
      await fer.locator('#textWorkbenchBigger').click();
      assert.equal(await workbenchFont(), 17);
      assert.equal(await fer.locator('#textWorkbenchZoom').textContent(), '131%');
      await shot('3-bigger-text');
      await fer.locator('#textWorkbenchSmaller').click();
      assert.equal(await workbenchFont(), 15);
      await fer.locator('#textWorkbenchZoom').click();
      assert.equal(await workbenchFont(), 13);
    });

    await check('Ctrl + / Ctrl - / Ctrl 0 change the text size and VS Code itself does NOT zoom', async () => {
      await page.keyboard.press('Control+=');
      await sleep(300);
      assert.equal(await workbenchFont(), 15);
      await page.keyboard.press('Control+=');
      await sleep(300);
      assert.equal(await workbenchFont(), 17);
      assert.equal(await windowZoom(), zoomBefore, 'the VS Code window kept its zoom');
      await page.keyboard.press('Control+Minus');
      await sleep(300);
      assert.equal(await workbenchFont(), 15);
      assert.equal(await windowZoom(), zoomBefore);
      await page.keyboard.press('Control+0');
      await sleep(300);
      assert.equal(await workbenchFont(), 13);
      assert.equal(await windowZoom(), zoomBefore);
    });

    await check('Ctrl + mouse wheel changes the text size and VS Code itself does not zoom', async () => {
      const box = await fer.locator('#textWorkbench .CodeMirror').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -100);
      await page.mouse.wheel(0, -100);
      await page.keyboard.up('Control');
      await sleep(300);
      assert.equal(await workbenchFont(), 15);
      assert.equal(await windowZoom(), zoomBefore);
    });

    await check('closing the enlarged editor resets the size', async () => {
      await page.keyboard.press('Escape');
      await sleep(300);
      assert.equal(await fer.locator('#textWorkbench').isVisible(), false);
      await fer.locator('#openBodyFullscreen').click();
      await sleep(400);
      assert.equal(await workbenchFont(), 13);
      assert.equal(await fer.locator('#textWorkbenchZoom').textContent(), '100%');
      await page.keyboard.press('Escape');
      await sleep(300);
    });

    await check('outside the enlarged editor Ctrl + still zooms VS Code as usual (and Ctrl - undoes it)', async () => {
      await focusEnd('requestBody');
      const before = await windowZoom();
      await page.keyboard.press('Control+=');
      await sleep(600);
      const zoomed = await windowZoom();
      await page.keyboard.press('Control+Minus');
      await sleep(600);
      assert.ok(zoomed > before, `VS Code zoomed from ${before} to ${zoomed}`);
      assert.equal(await windowZoom(), before, 'and went back');
    });

    await check('right-clicking a folder offers its page, and the page opens with both script editors drawn completely', async () => {
      await fer.locator('.tree-item.folder:has(.tree-label:text-is("localrun"))').click({ button: 'right' });
      const items = await fer.locator('.tree-context-item').allTextContents();
      assert.ok(items.includes('Folder Page') && items.includes('Run Folder'), `menu: ${items.join(', ')}`);
      await fer.locator('.tree-context-item:text-is("Folder Page")').click();
      await fer.waitForFunction(() => document.getElementById('folderName')?.textContent === 'localrun');
      await sleep(400);
      assert.equal(await fer.locator('#folderCount').textContent(), '2 requests');
      assert.equal(await fer.locator('#responseTitle').textContent(), 'Run Result');
      for (const id of ['folderPre', 'folderAfter']) {
        const editor = await textFits(id);
        assert.ok(editor.fits && editor.height >= 100, `${id}: ${JSON.stringify(editor)}`);
      }
    });

    await check('typing a folder script and Ctrl+S saves it in the folder', async () => {
      await focusEnd('folderPre');
      await page.keyboard.type("fer.request.headers.upsert({ key: 'X-Folder', value: 'real' });");
      await focusEnd('folderAfter');
      await page.keyboard.type("fer.test('answered', () => { fer.expect(fer.response.code).to.be.below(500); });");
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+s');
      await sleep(900);
      const saved = JSON.parse(fs.readFileSync(path.join(workspace, '.request', 'localrun', '_folder.json'), 'utf8'));
      assert.equal(saved.scripts.pre, "fer.request.headers.upsert({ key: 'X-Folder', value: 'real' });");
      assert.match(saved.scripts.after, /^fer\.test\('answered'/);
      assert.equal(await fer.locator('.tree-item.folder:has(.tree-label:text-is("localrun")) .tree-folder-scripts').count(), 1);
    });

    await check('Run Folder sends the requests of the folder and lists how each went', async () => {
      await fer.locator('#runFolderPrimary').click();
      await fer.waitForFunction(() => document.querySelectorAll('.run-entry').length === 2 && !document.querySelector('.run-state-running'), null, { timeout: 20000 });
      await sleep(300);
      assert.deepEqual(seen, [{ url: '/first', folderHeader: 'real' }, { url: '/second', folderHeader: 'real' }]);
      assert.deepEqual(await fer.locator('.run-entry-status').allTextContents(), ['200', '404']);
      assert.deepEqual(await fer.locator('.run-entry-tests').allTextContents(), ['1/1', '1/1']);
      assert.equal(await fer.locator('#runState').textContent(), 'Finished: all 2 requests went through.');
      await fer.locator('.run-entry >> nth=1').locator('summary').click();
      await shot('5-folder-run');
    });

    await check('a request opened from the run shows the response it got', async () => {
      await fer.locator('.run-entry >> nth=1').locator('.run-entry-open').click();
      await fer.waitForFunction(() => document.getElementById('requestName')?.value === 'second');
      await sleep(300);
      assert.equal(await fer.locator('#responseTitle').textContent(), 'Response');
      assert.match(await fer.locator('#responsePanel .response-metric-value >> nth=0').textContent(), /404/);
    });

    await check('no errors were logged by the panel', async () => {
      const errors = await fer.evaluate(() => window.__ferErrors || []);
      assert.deepEqual(errors, []);
    });
  } finally {
    const failed = results.filter(result => !result.ok).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    if (browser) {
      await browser.close().catch(() => {});
    }
    code.kill();
    localServer.close();
    await sleep(1500);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    process.exitCode = failed ? 1 : 0;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
