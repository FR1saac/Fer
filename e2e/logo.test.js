// Tests for the surprise behind the logo: a click on the F shows a picture.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createHarness, writeJson } = require('./harness');

describe('the logo', () => {
  let h;
  let page;
  const pictures = fs.readdirSync(path.join(__dirname, '..', 'media', 'memes')).filter(name => /\.(jpe?g|png)$/i.test(name));

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        writeJson(root, '.request/users.json', { name: 'users', request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '' }, scripts: { pre: '', after: '' }, ignoreSsl: false });
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const overlayOpen = () => page.evaluate(() => !document.getElementById('memeOverlay').classList.contains('hidden'));
  const shown = () => page.evaluate(() => decodeURIComponent(document.getElementById('memePicture').src.split('/').pop()));

  it('does not look like something to click', async () => {
    assert.ok(pictures.length >= 2, 'there are pictures to show');
    const look = await page.$eval('#brandMark', mark => ({
      cursor: getComputedStyle(mark).cursor,
      title: mark.getAttribute('title'),
      role: mark.getAttribute('role'),
      tabIndex: mark.getAttribute('tabindex')
    }));
    assert.deepEqual(look, { cursor: 'auto', title: null, role: null, tabIndex: null });
    assert.equal(await overlayOpen(), false);

    // Hovering changes nothing either.
    const before = await page.locator('.toolbar-brand').screenshot();
    await page.hover('#brandMark');
    await h.settle(200);
    const during = await page.locator('.toolbar-brand').screenshot();
    assert.ok(before.equals(during), 'the logo looks the same while the mouse is over it');
  });

  it('a click on the F shows one of the pictures, loaded and inside the panel', async () => {
    await page.click('#brandMark');
    await page.waitForFunction(() => {
      const picture = document.getElementById('memePicture');
      return picture.complete && picture.naturalWidth > 0;
    }, null, { timeout: 5000 });
    assert.equal(await overlayOpen(), true);
    assert.ok(pictures.includes(await shown()), `${await shown()} is one of the pictures`);

    const [box, view] = await Promise.all([page.locator('#memePicture').boundingBox(), page.viewportSize()]);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, 'the whole picture is on screen');
  });

  it('a click anywhere or Escape closes it, and the panel works as before', async () => {
    await page.click('#memeOverlay');
    assert.equal(await overlayOpen(), false);

    await page.click('#brandMark');
    assert.equal(await overlayOpen(), true);
    await page.keyboard.press('Escape');
    assert.equal(await overlayOpen(), false);

    await h.openRequest('users');
    await h.send();
    assert.match(await page.textContent('#responseMeta'), /200/);
  });

  it('never shows the same picture twice in a row, and every picture gets its turn', async () => {
    const seen = new Set();
    let previous = null;
    for (let round = 0; round < 80; round++) {
      await page.click('#brandMark');
      const current = await shown();
      assert.notEqual(current, previous);
      seen.add(current);
      previous = current;
      await page.click('#memeOverlay');
    }
    assert.equal(seen.size, pictures.length, 'all of them were shown');
  });

  it('clicking the name next to the logo does nothing', async () => {
    await page.click('.brand-name');
    assert.equal(await overlayOpen(), false);
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
