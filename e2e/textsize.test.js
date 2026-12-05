// Tests for changing the text size in the enlarged editor with Ctrl +, Ctrl -,
// Ctrl 0 and Ctrl + mouse wheel.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, writeJson } = require('./harness');

describe('text size in the enlarged editor', () => {
  let h;
  let page;

  before(async () => {
    h = await createHarness({
      vscodeKeys: true,
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        writeJson(root, '.request/demo.json', {
          name: 'demo',
          request: { method: 'POST', url: '{{baseUrl}}/users', headers: { Accept: 'application/json' }, body: JSON.stringify({ items: Array.from({ length: 80 }, (_, i) => ({ id: i })) }, null, 2) },
          scripts: { pre: "console.log('pre');", after: "console.log('after');" }
        });
      }
    });
    page = h.page;
    await h.openRequest('demo');
  });
  after(async () => {
    await h.close();
  });

  const fontSize = selector => page.evaluate(sel => parseFloat(getComputedStyle(document.querySelector(sel)).fontSize), selector);
  const workbenchFont = () => fontSize('#textWorkbench .CodeMirror');
  const lineHeight = () => page.evaluate(() => document.querySelector('#textWorkbench .CodeMirror-line').getBoundingClientRect().height);
  const zoomLabel = async () => ((await page.isVisible('#textWorkbenchZoom')) ? page.textContent('#textWorkbenchZoom') : null);
  const forwarded = () => page.evaluate(() => window.__forwardedKeys.splice(0));
  const open = async (button = '#openBodyFullscreen') => {
    await h.reveal(button.slice(1));
    await page.click(button);
    await h.settle(250);
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await h.settle(150);
  };
  const ctrlWheel = async deltaY => {
    const box = await page.locator('#textWorkbench .CodeMirror').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, deltaY);
    await page.keyboard.up('Control');
    await h.settle(120);
  };

  it('starts at the normal size, showing 100%', async () => {
    await open();
    assert.equal(await workbenchFont(), 13);
    assert.equal(await zoomLabel(), '100%');
  });

  it('Ctrl + makes the text bigger, Ctrl - smaller, Ctrl 0 normal again', async () => {
    const normalLine = await lineHeight();
    await page.keyboard.press('Control+=');
    assert.equal(await workbenchFont(), 15);
    assert.equal(await zoomLabel(), '115%');
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+Shift+Equal'); // the "+" character
    assert.equal(await workbenchFont(), 19);
    assert.ok(await lineHeight() > normalLine * 1.3, 'the lines really are taller');

    await page.keyboard.press('Control+Minus');
    assert.equal(await workbenchFont(), 17);
    await page.keyboard.press('Control+NumpadAdd');
    assert.equal(await workbenchFont(), 19);
    await page.keyboard.press('Control+NumpadSubtract');
    assert.equal(await workbenchFont(), 17);

    await page.keyboard.press('Control+0');
    assert.equal(await workbenchFont(), 13);
    assert.equal(await zoomLabel(), '100%');
    assert.equal(Math.round(await lineHeight()), Math.round(normalLine));

    await page.keyboard.press('Control+Minus');
    await page.keyboard.press('Control+Minus');
    assert.equal(await workbenchFont(), 9);
    assert.equal(await zoomLabel(), '69%');
    await page.keyboard.press('Control+0');
  });

  it('Ctrl + mouse wheel changes the size; the wheel alone just scrolls', async () => {
    await ctrlWheel(-100);
    assert.equal(await workbenchFont(), 14);
    await ctrlWheel(-100);
    await ctrlWheel(-100);
    assert.equal(await workbenchFont(), 16);
    await ctrlWheel(100);
    assert.equal(await workbenchFont(), 15);

    const scrollBefore = await page.evaluate(() => document.querySelector('#textWorkbench .CodeMirror').CodeMirror.getScrollInfo().top);
    await page.mouse.wheel(0, 300);
    await h.settle(200);
    const scrollAfter = await page.evaluate(() => document.querySelector('#textWorkbench .CodeMirror').CodeMirror.getScrollInfo().top);
    assert.ok(scrollAfter > scrollBefore, 'a plain wheel scrolls the text');
    assert.equal(await workbenchFont(), 15, 'and does not change the size');
    await page.keyboard.press('Control+0');
  });

  it('the size stops at sensible limits', async () => {
    for (let i = 0; i < 30; i++) await page.keyboard.press('Control+=');
    assert.equal(await workbenchFont(), 48);
    for (let i = 0; i < 40; i++) await page.keyboard.press('Control+Minus');
    assert.equal(await workbenchFont(), 8);
    await page.keyboard.press('Control+0');
    assert.equal(await workbenchFont(), 13);
  });

  it('only the text of the large editor changes: no page zoom, the rest of the panel is untouched', async () => {
    const before = await page.evaluate(() => ({
      ratio: window.devicePixelRatio,
      scale: window.visualViewport.scale,
      width: document.documentElement.clientWidth,
      title: parseFloat(getComputedStyle(document.getElementById('textWorkbenchTitle')).fontSize),
      sidebar: parseFloat(getComputedStyle(document.querySelector('.tree-label')).fontSize),
      field: parseFloat(getComputedStyle(document.querySelector('#requestBody + .CodeMirror')).fontSize)
    }));
    for (let i = 0; i < 4; i++) await page.keyboard.press('Control+=');
    await ctrlWheel(-100);
    const during = await page.evaluate(() => ({
      ratio: window.devicePixelRatio,
      scale: window.visualViewport.scale,
      width: document.documentElement.clientWidth,
      title: parseFloat(getComputedStyle(document.getElementById('textWorkbenchTitle')).fontSize),
      sidebar: parseFloat(getComputedStyle(document.querySelector('.tree-label')).fontSize),
      field: parseFloat(getComputedStyle(document.querySelector('#requestBody + .CodeMirror')).fontSize)
    }));
    assert.equal(await workbenchFont(), 22);
    assert.deepEqual(during, before);
    assert.equal(before.field, 13);
  });

  it('the keys and the wheel are not passed on to VS Code while the large editor is open', async () => {
    await forwarded();
    const wheelsBefore = await page.evaluate(() => window.__forwardedWheels);
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+Minus');
    await page.keyboard.press('Control+0');
    await ctrlWheel(-100);
    const keys = (await forwarded()).filter(key => key !== 'Ctrl+Control');
    assert.deepEqual(keys, [], 'VS Code would otherwise zoom its whole window');
    assert.equal(await page.evaluate(() => window.__forwardedWheels), wheelsBefore);

    await page.keyboard.press('Control+0');
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    assert.ok((await forwarded()).includes('x'), 'ordinary keys still reach VS Code as before');
  });

  it('typing still works at another size, and changing the size does not change the text', async () => {
    const workbench = h.editor('textWorkbenchEditor');
    const original = await workbench.value();
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+Minus');
    assert.equal(await workbench.value(), original, 'no stray + or - characters');
    assert.equal(await workbench.hasFocus(), true);

    await page.keyboard.press('Control+End');
    await page.keyboard.type(' // end');
    assert.equal(await workbench.value(), original + ' // end');

    // The cursor is drawn where the text is: clicking a word puts the cursor in it.
    await page.keyboard.press('Control+Home');
    const firstLine = await page.locator('#textWorkbench .CodeMirror-line').first().boundingBox();
    await page.mouse.click(firstLine.x + 4, firstLine.y + firstLine.height / 2);
    assert.equal((await workbench.cursor()).line, 0);
    await page.keyboard.press('Control+z');
    await h.settle(150);
    assert.equal(await workbench.value(), original, 'undo still works');
  });

  it('the percentage can be clicked to go back to 100%', async () => {
    await page.keyboard.press('Control+0');
    await page.keyboard.press('Control+=');
    assert.equal(await zoomLabel(), '115%');
    await page.click('#textWorkbenchZoom');
    assert.equal(await workbenchFont(), 13);
    assert.equal(await zoomLabel(), '100%');
    assert.equal(await h.editor('textWorkbenchEditor').hasFocus(), true, 'the focus goes back to the text');
  });

  it('the - and + buttons next to Close change the size', async () => {
    // they sit in the header, in the order: -  100%  +  ...  Close
    const order = await page.$$eval('#textWorkbench .text-workbench-actions button:not(.hidden)', buttons => buttons.map(button => button.id));
    assert.deepEqual(order.slice(0, 3), ['textWorkbenchSmaller', 'textWorkbenchZoom', 'textWorkbenchBigger']);
    assert.equal(order[order.length - 1], 'textWorkbenchClose');
    assert.equal(await page.textContent('#textWorkbenchSmaller'), '-');
    assert.equal(await page.textContent('#textWorkbenchBigger'), '+');

    await page.click('#textWorkbenchBigger');
    assert.equal(await workbenchFont(), 15);
    assert.equal(await zoomLabel(), '115%');
    await page.click('#textWorkbenchBigger');
    await page.click('#textWorkbenchBigger');
    assert.equal(await workbenchFont(), 19);
    await page.click('#textWorkbenchSmaller');
    assert.equal(await workbenchFont(), 17);
    assert.equal(await zoomLabel(), '131%');

    // the focus is back in the text, so typing continues where it was
    const workbench = h.editor('textWorkbenchEditor');
    assert.equal(await workbench.hasFocus(), true);
    const original = await workbench.value();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('!');
    assert.equal(await workbench.value(), original + '!');
    await page.keyboard.press('Backspace');

    // buttons and keys work together
    await page.keyboard.press('Control+Minus');
    await page.click('#textWorkbenchSmaller');
    assert.equal(await workbenchFont(), 13);
    assert.equal(await zoomLabel(), '100%');
  });

  it('the buttons switch off at the smallest and largest size', async () => {
    assert.equal(await page.isDisabled('#textWorkbenchSmaller'), false);
    assert.equal(await page.isDisabled('#textWorkbenchBigger'), false);
    for (let i = 0; i < 20; i++) {
      if (await page.isDisabled('#textWorkbenchBigger')) break;
      await page.click('#textWorkbenchBigger');
    }
    assert.equal(await workbenchFont(), 48);
    assert.equal(await page.isDisabled('#textWorkbenchBigger'), true);
    assert.equal(await page.isDisabled('#textWorkbenchSmaller'), false);

    await page.keyboard.press('Control+0');
    assert.equal(await page.isDisabled('#textWorkbenchBigger'), false, 'available again after a reset');
    for (let i = 0; i < 20; i++) {
      if (await page.isDisabled('#textWorkbenchSmaller')) break;
      await page.click('#textWorkbenchSmaller');
    }
    assert.equal(await workbenchFont(), 8);
    assert.equal(await page.isDisabled('#textWorkbenchSmaller'), true);
    await page.click('#textWorkbenchZoom');
    assert.equal(await workbenchFont(), 13);
  });

  it('a size set with the buttons is also reset when the large editor closes', async () => {
    await page.click('#textWorkbenchBigger');
    await page.click('#textWorkbenchBigger');
    assert.equal(await workbenchFont(), 17);
    await close();
    assert.equal(await h.isDirty(), false);
    await open();
    assert.equal(await workbenchFont(), 13);
    assert.equal(await zoomLabel(), '100%');
    assert.equal(await page.isDisabled('#textWorkbenchSmaller'), false);
    assert.equal(await page.isDisabled('#textWorkbenchBigger'), false);
  });

  it('closing the large editor resets the size', async () => {
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+=');
    assert.equal(await workbenchFont(), 17);
    await close();
    assert.equal(await page.isVisible('#textWorkbench'), false);
    assert.equal(await h.isDirty(), false, 'changing the size never changes the request');

    await open();
    assert.equal(await workbenchFont(), 13);
    assert.equal(await zoomLabel(), '100%');
    await close();

    // also when it is closed with the button, or for another field
    await open('#openPreFullscreen');
    await ctrlWheel(-100);
    await ctrlWheel(-100);
    assert.equal(await workbenchFont(), 15);
    await page.click('#textWorkbenchClose');
    await h.settle(150);
    await open('#openHeadersFullscreen');
    assert.equal(await workbenchFont(), 13);
    await close();
  });

  it('with the large editor closed, the keys do nothing here and are left to VS Code', async () => {
    await h.editor('requestBody').focus();
    await forwarded();
    const before = await fontSize('#requestBody + .CodeMirror');
    const text = await h.editor('requestBody').value();
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+Minus');
    assert.equal(await fontSize('#requestBody + .CodeMirror'), before);
    assert.equal(await h.editor('requestBody').value(), text);
    const keys = await forwarded();
    assert.ok(keys.includes('Ctrl+=') && keys.includes('Ctrl+-'), `VS Code's own zoom keeps working: ${keys.join(', ')}`);
  });

  it('works for the read-only response and script output too', async () => {
    await h.send();
    await page.click('#openResponseFullscreen');
    await h.settle(250);
    await page.keyboard.press('Control+=');
    assert.equal(await workbenchFont(), 15);
    await ctrlWheel(100);
    assert.equal(await workbenchFont(), 14);
    await close();

    await h.tab('responseTabs', 'output'); await page.click('#openScriptOutputFullscreen');
    await h.settle(250);
    assert.equal(await workbenchFont(), 13);
    await page.keyboard.press('Control+Minus');
    assert.equal(await workbenchFont(), 11);
    await close();
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
