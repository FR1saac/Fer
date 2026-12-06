// Tests for the text fields of the request editor: typing comfort, undo/redo,
// clipboard, Tab, colouring, autocomplete, JSON checking, the headers table,
// the enlarged editor and the response viewer.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, writeJson } = require('./harness');

function setupWorkspace(root, port) {
  writeJson(root, '.environments/dev.json', {
    values: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'secret-key', token: 'tok-1', empty: '' }
  });
  writeJson(root, '.environments/other.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
  writeJson(root, '.request/start.json', {
    name: 'start',
    request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '' },
    scripts: { pre: '', after: '' }
  });
}

// --------------------------------------------------------------------------
// Keyboard basics. These run twice: with the browser handling the keys, and
// with VS Code's way of handling undo/redo/copy/cut/paste (see harness.js).
// --------------------------------------------------------------------------
function defineKeyboardTests(label, harnessOptions) {
  describe(`keyboard basics (${label})`, () => {
    let h;
    let page;
    let counter = 0;
    const fresh = (request, scripts) => h.freshRequest(`k${++counter}`, request, scripts);

    before(async () => {
      h = await createHarness({ workspaceSetup: setupWorkspace, ...harnessOptions });
      page = h.page;
    });
    after(async () => {
      await h.close();
    });

    it('undo and redo in the body: Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z', async () => {
      await fresh({ body: 'start' });
      const body = h.editor('requestBody');
      await body.focus();
      await page.keyboard.type(' one');
      await h.sleep(700); // a pause starts a new undo step
      await page.keyboard.type(' two');
      assert.equal(await body.value(), 'start one two');

      await page.keyboard.press('Control+z');
      await h.settle(120);
      assert.equal(await body.value(), 'start one');
      await page.keyboard.press('Control+z');
      await h.settle(120);
      assert.equal(await body.value(), 'start');
      assert.equal(await h.isDirty(), false, 'undoing everything makes the request clean again');

      await page.keyboard.press('Control+y');
      await h.settle(120);
      assert.equal(await body.value(), 'start one');
      await page.keyboard.press('Control+Shift+z');
      await h.settle(120);
      assert.equal(await body.value(), 'start one two');

      // Undo never goes past the content the request was opened with.
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Control+z');
        await h.settle(60);
      }
      assert.equal(await body.value(), 'start');
    });

    it('undo and redo in the URL, headers and scripts', async () => {
      await fresh({ url: 'http://a', headers: { a: '1' } }, { pre: 'let a;', after: 'let b;' });
      for (const [id, original] of [['requestUrl', 'http://a'], ['requestPre', 'let a;'], ['requestAfter', 'let b;']]) {
        const editor = h.editor(id);
        await editor.focus();
        await page.keyboard.type('XYZ');
        assert.equal(await editor.value(), original + 'XYZ', id);
        await page.keyboard.press('Control+z');
        await h.settle(120);
        assert.equal(await editor.value(), original, `${id} after undo`);
        await page.keyboard.press('Control+y');
        await h.settle(120);
        assert.equal(await editor.value(), original + 'XYZ', `${id} after redo`);
      }
    });

    it('undo in one field does not touch the others', async () => {
      await fresh({ url: 'http://a', body: 'body' }, { pre: 'pre' });
      await h.editor('requestBody').focus();
      await page.keyboard.type('1');
      await h.editor('requestPre').focus();
      await page.keyboard.type('2');
      await page.keyboard.press('Control+z');
      await h.settle(120);
      assert.equal(await h.editor('requestPre').value(), 'pre');
      assert.equal(await h.editor('requestBody').value(), 'body1');
    });

    it('Tab indents, Shift+Tab unindents, and both can be undone', async () => {
      await fresh({ body: 'one\ntwo\nthree' });
      const body = h.editor('requestBody');

      await body.focus(0, 0);
      await page.keyboard.press('Tab');
      assert.equal(await body.value(), '  one\ntwo\nthree', 'Tab inserts two spaces');
      assert.equal(await body.hasFocus(), true, 'Tab must not move the focus away');

      await body.focus(1, 1);
      await page.keyboard.press('Tab');
      assert.equal(await body.value(), '  one\nt wo\nthree', 'Tab goes to the next tab stop');
      await page.keyboard.press('Control+z');
      await h.settle(120);
      assert.equal(await body.value(), '  one\ntwo\nthree', 'undo after Tab removes exactly that Tab');

      await body.select(0, 0, 2, 5);
      await page.keyboard.press('Tab');
      assert.equal(await body.value(), '    one\n  two\n  three', 'Tab indents every selected line');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await body.value(), 'one\ntwo\nthree', 'Shift+Tab unindents the selection');

      await body.focus(0, 0);
      await page.keyboard.press('Shift+Tab');
      assert.equal(await body.value(), 'one\ntwo\nthree', 'Shift+Tab with nothing to remove changes nothing');
    });

    it('copy, cut and paste with the keyboard', async () => {
      await fresh({ body: 'hello' });
      const body = h.editor('requestBody');
      await body.focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      await h.settle(150);
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'hello');

      await body.focus();
      await page.keyboard.press('Control+v');
      await h.settle(200);
      assert.equal(await body.value(), 'hellohello');

      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+x');
      await h.settle(200);
      assert.equal(await body.value(), '');
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'hellohello');

      await page.keyboard.press('Control+v');
      await h.settle(200);
      assert.equal(await body.value(), 'hellohello');
      await page.keyboard.press('Control+z');
      await h.settle(150);
      assert.equal(await body.value(), '', 'a paste is undone in one step');
    });

    it('copy from one field and paste into another keeps line breaks', async () => {
      await fresh({ body: '{\n  "a": 1\n}' }, { pre: '' });
      await h.editor('requestBody').focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      await h.settle(150);
      await h.editor('requestPre').focus();
      await page.keyboard.press('Control+v');
      await h.settle(200);
      assert.equal(await h.editor('requestPre').value(), '{\n  "a": 1\n}');
    });

    it('pasting several lines into the URL gives one line', async () => {
      await fresh({ url: '', body: 'http://example.com/a\n  ?b=1\n' });
      await h.editor('requestBody').focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      await h.settle(150);
      await h.editor('requestUrl').focus();
      await page.keyboard.press('Control+v');
      await h.settle(200);
      assert.equal(await h.editor('requestUrl').value(), 'http://example.com/a  ?b=1');
    });

    it('the Name field: typing, undo, copy and paste', async () => {
      await fresh();
      await page.click('#requestName');
      await page.keyboard.press('Control+a');
      await page.keyboard.type('abc');
      assert.equal(await page.inputValue('#requestName'), 'abc');
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      await h.settle(120);
      await page.keyboard.press('End');
      await page.keyboard.press('Control+v');
      await h.settle(200);
      assert.equal(await page.inputValue('#requestName'), 'abcabc');
      await page.keyboard.press('Control+z');
      await h.settle(150);
      assert.equal(await page.inputValue('#requestName'), 'abc');
    });

    it('select all stays inside the focused field', async () => {
      await fresh({ body: 'body text' }, { pre: 'pre text' });
      await h.editor('requestBody').focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Backspace');
      assert.equal(await h.editor('requestBody').value(), '');
      assert.equal(await h.editor('requestPre').value(), 'pre text');
      assert.equal(await page.inputValue('#requestName'), `k${counter}`);
    });

    it('saving keeps the undo history and the cursor', async () => {
      await fresh({ body: 'abc' });
      const body = h.editor('requestBody');
      await body.focus();
      await page.keyboard.type('def');
      await h.save();
      assert.equal(h.readJson(`.request/k${counter}.json`).request.body, 'abcdef');
      assert.equal(await h.isDirty(), false);
      assert.equal(await body.hasFocus(), true);
      assert.deepEqual(await body.cursor(), { line: 0, ch: 6 });

      await page.keyboard.press('Control+z');
      await h.settle(150);
      assert.equal(await body.value(), 'abc', 'undo still works after a save');
      assert.equal(await h.isDirty(), true);
    });

    it('no errors in the page', () => {
      assert.deepEqual(h.pageErrors(), []);
    });
  });
}

defineKeyboardTests('browser key handling', {});
defineKeyboardTests('VS Code key handling', { vscodeKeys: true });

// --------------------------------------------------------------------------
describe('editing comfort', () => {
  let h;
  let page;
  let counter = 0;
  const fresh = (request, scripts) => h.freshRequest(`e${++counter}`, request, scripts);
  const currentFile = () => `.request/e${counter}.json`;

  before(async () => {
    h = await createHarness({ workspaceSetup: setupWorkspace });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  // ------------------------------------------------------------------ URL --
  describe('URL', () => {
    it('Enter sends the request and never adds a line break', async () => {
      await fresh({ url: '' });
      const url = h.editor('requestUrl');
      await url.focus();
      const before = h.api.requests.length;
      await page.keyboard.type(`127.0.0.1:${h.api.port}/users?a=1`);
      await page.keyboard.press('Enter');
      await page.waitForSelector('#responseMeta .status-pill', { timeout: 8000 });
      await h.settle(250);
      assert.equal(await url.value(), `127.0.0.1:${h.api.port}/users?a=1`);
      assert.equal(h.api.requests.length, before + 1);
      assert.equal(h.api.requests[before].url, '/users?a=1');
    });

    it('typing {{ suggests environment variables with their values', async () => {
      await fresh({ url: '' });
      const url = h.editor('requestUrl');
      await url.focus();
      await page.keyboard.type('{{');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['apiKey', 'baseUrl', 'empty', 'token']);
      const details = await page.$$eval('.CodeMirror-hints .fer-hint-detail', nodes => nodes.map(node => node.textContent));
      assert.equal(details[0], 'secret-key');
      assert.equal(details[2], '(empty)');

      await page.keyboard.type('ba');
      await h.settle(150);
      assert.deepEqual(await h.hints(), ['baseUrl']);
      await page.keyboard.press('Enter');
      await h.settle(150);
      assert.equal(await url.value(), '{{baseUrl}}', 'the variable is completed without doubling the braces');
      assert.equal(h.api.requests.filter(r => r.url === '/').length, 0, 'Enter picked the suggestion, it did not send');

      await page.keyboard.press('End');
      await page.keyboard.type('/users?key={{t');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['token']);
      await page.keyboard.press('Tab');
      await h.settle(150);
      assert.equal(await url.value(), '{{baseUrl}}/users?key={{token}}', 'Tab accepts a suggestion too');
    });

    it('Escape closes the suggestions and keeps what was typed', async () => {
      await fresh({ url: '' });
      const url = h.editor('requestUrl');
      await url.focus();
      await page.keyboard.type('{{');
      await h.settle(200);
      assert.equal(await h.hintsOpen(), true);
      await page.keyboard.press('Escape');
      await h.settle(100);
      assert.equal(await h.hintsOpen(), false);
      assert.equal(await url.value(), '{{}}');
      assert.equal(await url.hasFocus(), true);
    });

    it('Tab leaves the URL field instead of typing spaces', async () => {
      await fresh({ url: 'http://x' });
      const url = h.editor('requestUrl');
      await url.focus();
      await page.keyboard.press('Tab');
      await h.settle(100);
      assert.equal(await url.value(), 'http://x');
      assert.equal(await url.hasFocus(), false);
    });

    it('colours the query string and marks undefined variables', async () => {
      await fresh({ url: 'https://example.com/a?page=1&key={{apiKey}}&x={{nope}}' });
      const classes = await h.editor('requestUrl').tokenClasses();
      for (const expected of ['cm-fer-url-scheme', 'cm-fer-url-key', 'cm-fer-url-value', 'cm-fer-var', 'cm-fer-var-missing']) {
        assert.ok(classes.includes(expected), `${expected} missing from ${classes.join(' ')}`);
      }
    });

    it('a long URL stays on one line and can be scrolled', async () => {
      await fresh({ url: 'http://example.com/' + 'segment/'.repeat(60) });
      const box = await page.locator('#requestUrl + .CodeMirror').boundingBox();
      assert.ok(box.height < 50, `URL field height ${box.height}`);
    });

    it('hovering a variable shows its value, or why it has none', async () => {
      await fresh({ url: '{{baseUrl}}/x?k={{nope}}&e={{empty}}' });
      const tokens = page.locator('#requestUrl + .CodeMirror .cm-fer-var');
      const hover = async index => {
        const box = await tokens.nth(index).boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await h.settle(120);
        return page.textContent('#envVarTooltip');
      };
      assert.equal(await hover(0), `http://127.0.0.1:${h.api.port}`);
      assert.match(await hover(1), /"nope" is not defined in the "dev" environment/);
      assert.equal(await hover(2), '(empty value)');
      await page.mouse.move(5, 5);
    });
  });

  // -------------------------------------------------------------- headers --
  describe('headers (JSON)', () => {
    it('building headers by typing: brackets close, Enter indents, names and values are suggested', async () => {
      await fresh();
      const headers = h.editor('requestHeaders');
      await headers.set('');
      await headers.focus();

      await page.keyboard.type('{');
      assert.equal(await headers.value(), '{}', 'the closing brace is added');
      await page.keyboard.press('Enter');
      assert.equal(await headers.value(), '{\n  \n}', 'Enter between braces opens an indented line');

      await page.keyboard.type('"');
      await h.settle(200);
      assert.equal(await headers.value(), '{\n  ""\n}', 'the closing quote is added');
      assert.ok((await h.hints()).includes('Content-Type'), 'header names are suggested');
      await page.keyboard.type('cont');
      await h.settle(150);
      assert.deepEqual(await h.hints(), ['Content-Type', 'Cache-Control'], 'names that start with the text come first');
      await page.keyboard.press('Enter');
      await h.settle(100);
      assert.equal(await headers.value(), '{\n  "Content-Type"\n}');

      await page.keyboard.type('"'); // types over the closing quote
      await page.keyboard.type(': "');
      await h.settle(200);
      assert.ok((await h.hints()).includes('application/json'), 'values for Content-Type are suggested');
      await page.keyboard.type('app');
      await h.settle(150);
      await page.keyboard.press('Enter');
      await h.settle(100);
      assert.equal(await headers.value(), '{\n  "Content-Type": "application/json"\n}');

      await h.save();
      assert.deepEqual(h.readJson(currentFile()).request.headers, { 'Content-Type': 'application/json' });
    });

    it('Authorization suggests a Bearer token built from a variable', async () => {
      await fresh();
      const headers = h.editor('requestHeaders');
      await headers.set('{\n  "Authorization": ""\n}');
      await headers.focus(1, 20);
      await page.keyboard.press('Control+Space');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['Bearer {{token}}', 'Basic ']);
      await page.keyboard.press('Enter');
      assert.equal(await headers.value(), '{\n  "Authorization": "Bearer {{token}}"\n}');
    });

    it('typing over closing characters does not double them', async () => {
      await fresh();
      const headers = h.editor('requestHeaders');
      await headers.set('');
      await headers.focus();
      await page.keyboard.type('{"a": "b", "c": [1, 2]}');
      assert.equal(await headers.value(), '{"a": "b", "c": [1, 2]}');
    });

    it('Backspace removes an empty pair of brackets or quotes together', async () => {
      await fresh();
      const headers = h.editor('requestHeaders');
      await headers.set('');
      await headers.focus();
      await page.keyboard.type('{"');
      assert.equal(await headers.value(), '{""}');
      await page.keyboard.press('Backspace');
      assert.equal(await headers.value(), '{}');
      await page.keyboard.press('Backspace');
      assert.equal(await headers.value(), '');
    });

    it('explains JSON mistakes while typing and clears the message when fixed', async () => {
      await fresh();
      const headers = h.editor('requestHeaders');
      const status = () => page.textContent('#requestHeadersStatus');
      const visible = () => page.isVisible('#requestHeadersStatus');
      const check = async (text, pattern) => {
        await headers.set(text);
        await h.settle(450);
        assert.equal(await visible(), true, `expected a message for ${JSON.stringify(text)}`);
        assert.match(await status(), pattern);
      };

      await check('{\n  "a": "1",\n}', /^Line 2: Remove this comma: a comma is not allowed before }/);
      await check('{\n  a: "1"\n}', /^Line 2: Property names need double quotes: "a"/);
      await check("{\n  'a': '1'\n}", /^Line 2: Property names need double quotes/);
      await check('{\n  "a": "1"\n  "b": "2"\n}', /^Line 3: A comma is missing between these properties/);
      await check('{\n  "a": yes\n}', /^Line 2: Text values need double quotes: "yes"/);
      await check('{\n  "a": "1"', /^Line 1: This \{ is never closed with }/);
      await check('{\n  "a": "unfinished\n}', /^Line 2: The text is missing its closing double quote/);
      await check('["a"]', /Headers must be an object/);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#headersJson .fer-json-error-line').length), 1, 'the line with the problem is marked');

      await headers.set('{\n  "a": "1"\n}');
      await h.settle(450);
      assert.equal(await visible(), false);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#headersJson .fer-json-error-line').length), 0);

      await headers.set('');
      await h.settle(450);
      assert.equal(await visible(), false, 'empty headers are fine');
    });

    it('accepts {{placeholders}} with and without quotes', async () => {
      await fresh();
      const headers = h.editor('requestHeaders');
      await headers.set('{\n  "x-api-key": {{apiKey}},\n  "Authorization": "Bearer {{token}}"\n}');
      await h.settle(450);
      assert.equal(await page.isVisible('#requestHeadersStatus'), false);
      await h.save();
      assert.deepEqual(h.readJson(currentFile()).request.headers, { 'x-api-key': '{{apiKey}}', Authorization: 'Bearer {{token}}' });
    });

    it('Beautify formats, keeps the focus, and one undo brings the old text back', async () => {
      await fresh();
      const headers = h.editor('requestHeaders');
      await headers.set('{"b":"2","a":"1"}');
      await h.reveal('beautifyHeaders'); await page.click('#beautifyHeaders');
      assert.equal(await headers.value(), '{\n  "b": "2",\n  "a": "1"\n}');
      assert.equal(await headers.hasFocus(), true);
      await page.keyboard.press('Control+z');
      await h.settle(120);
      assert.equal(await headers.value(), '{"b":"2","a":"1"}');

      await headers.focus();
      await page.keyboard.press('Shift+Alt+f');
      assert.equal(await headers.value(), '{\n  "b": "2",\n  "a": "1"\n}', 'Shift+Alt+F formats too');
    });

    it('Beautify explains why broken JSON cannot be formatted', async () => {
      await fresh();
      await h.editor('requestHeaders').set('{"a": 1,}');
      await h.reveal('beautifyHeaders'); await page.click('#beautifyHeaders');
      assert.match(await page.textContent('#editorErrorPanel'), /Headers is not valid JSON \(line 1: Remove this comma/);
      assert.equal(await h.editor('requestHeaders').value(), '{"a": 1,}', 'the text is left alone');
    });

    it('invalid headers are kept as a draft and block sending with a clear message', async () => {
      await fresh({ url: '{{baseUrl}}/users' });
      await h.editor('requestHeaders').set('{ "a": ');
      await h.save();
      assert.equal(h.readJson(currentFile()).request.headers, '{ "a": ');
      await h.send();
      assert.match(await page.textContent('#responseColumn'), /Headers must be a valid JSON object/);
      assert.equal(await h.editor('requestHeaders').value(), '{ "a": ');
    });
  });

  describe('headers (table)', () => {
    const rows = () => page.$$eval('#headersTable .header-row', nodes => nodes.map(node => [node.querySelector('.header-name').value, node.querySelector('.header-value').value]));

    it('shows the headers as rows and writes edits back to the JSON', async () => {
      await fresh({ headers: { Accept: 'application/json', 'x-api-key': '{{apiKey}}' } });
      await h.reveal('headersViewTable'); await page.click('#headersViewTable');
      assert.equal(await page.isVisible('#headersTable'), true);
      assert.equal(await page.isVisible('#headersJson'), false);
      assert.deepEqual(await rows(), [['Accept', 'application/json'], ['x-api-key', '{{apiKey}}'], ['', '']]);

      // edit a value
      await page.fill('#headersTable .header-row:nth-child(1) .header-value', 'text/plain');
      assert.equal(await h.isDirty(), true);
      // add a header in the empty last row; a new empty row appears
      await page.fill('#headersTable .header-row:nth-child(3) .header-name', 'X-New');
      await page.fill('#headersTable .header-row:nth-child(3) .header-value', 'yes');
      assert.deepEqual(await rows(), [['Accept', 'text/plain'], ['x-api-key', '{{apiKey}}'], ['X-New', 'yes'], ['', '']]);
      assert.equal(await h.editor('requestHeaders').value(), '{\n  "Accept": "text/plain",\n  "x-api-key": "{{apiKey}}",\n  "X-New": "yes"\n}');

      // remove one
      await page.click('#headersTable .header-row:nth-child(2) .header-remove');
      assert.deepEqual(await rows(), [['Accept', 'text/plain'], ['X-New', 'yes'], ['', '']]);

      await h.save();
      assert.deepEqual(h.readJson(currentFile()).request.headers, { Accept: 'text/plain', 'X-New': 'yes' });
      assert.equal(await h.isDirty(), false);
      assert.equal(await page.isVisible('#headersTable'), true, 'saving keeps the table view');
    });

    it('typing in a row keeps the focus in that row', async () => {
      await fresh({ headers: {} });
      await h.reveal('headersViewTable'); await page.click('#headersViewTable');
      await page.click('#headersTable .header-row:nth-child(1) .header-name');
      await page.keyboard.type('X-Trace');
      await page.keyboard.press('Tab');
      await page.keyboard.type('abc');
      assert.deepEqual(await rows(), [['X-Trace', 'abc'], ['', '']]);
      assert.equal(await h.editor('requestHeaders').value(), '{\n  "X-Trace": "abc"\n}');
    });

    it('the chosen view is remembered for the next request', async () => {
      await fresh({ headers: { A: '1' } });
      assert.equal(await page.isVisible('#headersTable'), true, 'table view was chosen in the previous tests');
      await h.reveal('headersViewJson'); await page.click('#headersViewJson');
      assert.equal(await page.isVisible('#headersJson'), true);
      await fresh({ headers: { B: '2' } });
      assert.equal(await page.isVisible('#headersJson'), true);
      assert.equal(await page.isVisible('#headersTable'), false);
    });

    it('the table is refused while the JSON is broken', async () => {
      await fresh();
      await h.editor('requestHeaders').set('{ "a": ');
      await h.reveal('headersViewTable'); await page.click('#headersViewTable');
      assert.equal(await page.isVisible('#headersJson'), true);
      assert.match(await page.textContent('#notificationPanel'), /not valid JSON yet/);
      await page.click('#notificationPanel');
    });

    it('switching back to JSON shows what the table produced, and sending uses it', async () => {
      await fresh({ url: '{{baseUrl}}/echo', headers: {} });
      await h.reveal('headersViewTable'); await page.click('#headersViewTable');
      await page.fill('#headersTable .header-row:nth-child(1) .header-name', 'X-From-Table');
      await page.fill('#headersTable .header-row:nth-child(1) .header-value', '{{apiKey}}');
      await h.reveal('headersViewJson'); await page.click('#headersViewJson');
      assert.equal(await h.editor('requestHeaders').value(), '{\n  "X-From-Table": "{{apiKey}}"\n}');
      await h.send();
      assert.equal(h.api.requests[h.api.requests.length - 1].headers['x-from-table'], 'secret-key');
    });
  });

  // ----------------------------------------------------------------- body --
  describe('body', () => {
    it('colours JSON: property names, text, numbers, true/false/null and variables', async () => {
      await fresh({ body: '{\n  "name": "Ada",\n  "age": 36,\n  "admin": true,\n  "id": "{{apiKey}}"\n}' });
      const classes = await h.editor('requestBody').tokenClasses();
      for (const expected of ['cm-property', 'cm-string', 'cm-number', 'cm-atom', 'cm-fer-var']) {
        assert.ok(classes.includes(expected), `${expected} missing from ${classes.join(' ')}`);
      }
    });

    it('new lines keep the indentation and closing brackets line up', async () => {
      await fresh({ body: '' });
      const body = h.editor('requestBody');
      await body.focus();
      await page.keyboard.type('{');
      await page.keyboard.press('Enter');
      await page.keyboard.type('"list": [');
      await page.keyboard.press('Enter');
      await page.keyboard.type('1,');
      await page.keyboard.press('Enter');
      await page.keyboard.type('2');
      assert.equal(await body.value(), '{\n  "list": [\n    1,\n    2\n  ]\n}');
      assert.equal(await page.isVisible('#requestBodyStatus'), false);
    });

    it('explains JSON mistakes in the body with the line number', async () => {
      await fresh();
      const body = h.editor('requestBody');
      await body.set('{\n  "a": 1,\n  "b": [1, 2,],\n}');
      await h.settle(450);
      assert.match(await page.textContent('#requestBodyStatus'), /^Line 3: Remove this comma: a comma is not allowed before ]/);
      await body.set('{\n  "id": {{apiKey}},\n  "n": 01\n}');
      await h.settle(450);
      assert.match(await page.textContent('#requestBodyStatus'), /^Line 3: This is not a valid number/);
      await body.set('{\n  "id": {{apiKey}},\n  "text": "{{token}}"\n}');
      await h.settle(450);
      assert.equal(await page.isVisible('#requestBodyStatus'), false, 'unquoted placeholders are allowed');
    });

    it('does not complain about GraphQL, XML or plain text', async () => {
      await fresh();
      const body = h.editor('requestBody');
      for (const text of ['query {\n  users { id }\n}', '{ users { id name } }', '<user><name>Ada</name></user>', 'name=Ada&age=36', 'just text']) {
        await body.set(text);
        await h.settle(450);
        assert.equal(await page.isVisible('#requestBodyStatus'), false, text);
        assert.ok(!(await body.tokenClasses()).includes('cm-error'), `no error colouring for ${text}`);
      }
    });

    it('Beautify formats JSON and GraphQL', async () => {
      await fresh();
      const body = h.editor('requestBody');
      await body.set('{"a":1,"b":{"c":[1,2]}}');
      await h.reveal('beautifyBody'); await page.click('#beautifyBody');
      assert.equal(await body.value(), '{\n  "a": 1,\n  "b": {\n    "c": [\n      1,\n      2\n    ]\n  }\n}');
      await body.set('query { users(limit: 2) { id name } }');
      await h.reveal('beautifyBody'); await page.click('#beautifyBody');
      assert.equal(await body.value(), 'query {\n  users(limit: 2) {\n    id\n    name\n  }\n}');
    });

    it('folding: Ctrl+Q folds a block and the fold survives switching requests', async () => {
      await fresh({ body: '{\n  "a": {\n    "b": 1\n  },\n  "c": 2\n}' });
      const name = `e${counter}`;
      const body = h.editor('requestBody');
      const folded = () => page.evaluate(() => document.querySelectorAll('#requestBody + .CodeMirror .CodeMirror-foldmarker').length);
      await body.focus(1, 3);
      await page.keyboard.press('Control+q');
      assert.equal(await folded(), 1);
      assert.equal(await body.value(), '{\n  "a": {\n    "b": 1\n  },\n  "c": 2\n}', 'folding does not change the text');
      await h.openRequest('start');
      await h.openRequest(name);
      assert.equal(await folded(), 1, 'still folded after coming back');
      await page.click('#requestBody + .CodeMirror .CodeMirror-foldmarker');
      assert.equal(await folded(), 0, 'clicking the marker unfolds');
    });

    it('line shortcuts: move, duplicate, delete, select next occurrence', async () => {
      await fresh({ body: 'one\ntwo\nthree' });
      const body = h.editor('requestBody');
      await body.focus(0, 1);
      await page.keyboard.press('Alt+ArrowDown');
      assert.equal(await body.value(), 'two\none\nthree', 'Alt+Down moves the line down');
      await page.keyboard.press('Alt+ArrowUp');
      assert.equal(await body.value(), 'one\ntwo\nthree', 'Alt+Up moves it back');
      await page.keyboard.press('Shift+Alt+ArrowDown');
      assert.equal(await body.value(), 'one\none\ntwo\nthree', 'Shift+Alt+Down duplicates the line');
      await page.keyboard.press('Control+Shift+k');
      assert.equal(await body.value(), 'one\ntwo\nthree', 'Ctrl+Shift+K deletes the line');

      await body.set('cat dog cat');
      await body.select(0, 0, 0, 3);
      await page.keyboard.press('Control+d');
      await page.keyboard.type('bird');
      assert.equal(await body.value(), 'bird dog bird', 'Ctrl+D adds the next occurrence, typing changes both');
      await page.keyboard.press('Escape');
      await page.keyboard.type('!');
      assert.equal(await body.value(), 'bird dog bird!', 'Escape goes back to one cursor');
    });

    it('stays quick with a large body', async () => {
      await fresh();
      const body = h.editor('requestBody');
      const big = JSON.stringify({ items: Array.from({ length: 3000 }, (_, i) => ({ id: i, name: `item ${i}` })) }, null, 2);
      await body.set(big);
      await body.focus();
      const started = Date.now();
      await page.keyboard.type('abc');
      const elapsed = Date.now() - started;
      assert.equal((await body.value()).length, big.length + 3);
      assert.ok(elapsed < 3000, `typing 3 characters took ${elapsed} ms`);
      const box = await page.locator('#requestBody + .CodeMirror').boundingBox();
      const pane = await page.locator('#requestPanels').boundingBox();
      assert.ok(box.height <= pane.height, `the editor stays inside its tab and scrolls inside itself (height ${box.height}, tab ${pane.height})`);
    });

    it('line breaks and leading blank lines survive save and reopen', async () => {
      await fresh();
      const name = `e${counter}`;
      await h.editor('requestBody').set('\n\n{"x": 1}\n');
      await h.save();
      assert.equal(h.readJson(currentFile()).request.body, '\n\n{"x": 1}\n');
      await h.openRequest('start');
      await h.openRequest(name);
      assert.equal(await h.editor('requestBody').value(), '\n\n{"x": 1}\n');
      assert.equal(await h.isDirty(), false);
    });
  });

  // -------------------------------------------------------------- scripts --
  describe('scripts', () => {
    it('colours keywords, text, numbers, comments and the script API', async () => {
      await fresh({}, { pre: "// comment\nconst id = random.int(1, 9);\nif (id > 3) { env.set('id', String(id)); }\nprint(request.url, response.status);\nassert.true(true);\nconsole.log('{{apiKey}}');" });
      const classes = await h.editor('requestPre').tokenClasses();
      for (const expected of ['cm-comment', 'cm-keyword', 'cm-def', 'cm-number', 'cm-string', 'cm-property', 'cm-fer-api', 'cm-fer-var']) {
        assert.ok(classes.includes(expected), `${expected} missing from ${classes.join(' ')}`);
      }
      const apiWords = await page.$$eval('#requestPre + .CodeMirror .cm-fer-api', nodes => Array.from(new Set(nodes.map(node => node.textContent))).sort());
      assert.deepEqual(apiWords, ['assert', 'console', 'env', 'print', 'random', 'request', 'response']);
    });

    it('a local variable with an API name is not coloured as the API', async () => {
      await fresh({}, { pre: "const env = 1;\nconst text = 'request response';\nfoo.assert = 2;" });
      const apiWords = await page.$$eval('#requestPre + .CodeMirror .cm-fer-api', nodes => nodes.map(node => node.textContent));
      assert.deepEqual(apiWords, []);
    });

    it('suggests the members of env, assert, response... and completes calls', async () => {
      await fresh();
      const pre = h.editor('requestPre');
      await pre.focus();

      await page.keyboard.type('env.');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['get(name)', 'set(name, value)', 'delete(name)']);
      await page.keyboard.type('s');
      await h.settle(120);
      assert.deepEqual(await h.hints(), ['set(name, value)']);
      await page.keyboard.press('Enter');
      assert.equal(await pre.value(), 'env.set()');
      assert.deepEqual(await pre.cursor(), { line: 0, ch: 8 }, 'the cursor waits between the brackets');
      await page.keyboard.type("'id', random.");
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['uuid()', 'int(min, max)', 'string(length = 12)']);
      await page.keyboard.press('Enter');
      assert.equal(await pre.value(), "env.set('id', random.uuid())");
      assert.deepEqual(await pre.cursor(), { line: 0, ch: 27 }, 'uuid() needs no arguments, so the cursor goes after it');
      await page.keyboard.press('End');
      await page.keyboard.type(';');
      await page.keyboard.press('Enter');

      await page.keyboard.type('assert.eq');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['equal(actual, expected, message?)', 'notEqual(actual, expected, message?)']);
      await page.keyboard.press('Tab');
      await page.keyboard.type('response.st');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['status', 'statusText']);
      await page.keyboard.press('Enter');
      await page.keyboard.type(', 200');
      assert.equal(await pre.value(), "env.set('id', random.uuid());\nassert.equal(response.status, 200)");
    });

    it('suggests the top-level names after two letters, and stays quiet otherwise', async () => {
      await fresh();
      const pre = h.editor('requestPre');
      await pre.focus();
      await page.keyboard.type('r');
      await h.settle(150);
      assert.equal(await h.hintsOpen(), false, 'one letter is not enough');
      await page.keyboard.type('e');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ["require('lodash')", 'request', 'response']);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.equal(await pre.value(), 'response');

      await pre.set('');
      await pre.focus();
      await page.keyboard.type('const total = 1;');
      await h.settle(150);
      assert.equal(await h.hintsOpen(), false, 'ordinary code does not leave a suggestion list open');
      await page.keyboard.press('Enter');
      await page.keyboard.type("const text = 'env");
      await h.settle(150);
      assert.equal(await h.hintsOpen(), false, 'no suggestions inside text');
      assert.equal(await pre.value(), "const total = 1;\nconst text = 'env'");
    });

    it('Ctrl+Space lists everything that is available', async () => {
      await fresh();
      await h.editor('requestAfter').focus();
      await page.keyboard.press('Control+Space');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['fer', 'console', 'print(...values)', "require('lodash')", 'env', 'request', 'response', 'assert', 'random']);
      await page.keyboard.press('Escape');
    });

    it('Enter inside a block indents; typing } moves it back', async () => {
      await fresh();
      const pre = h.editor('requestPre');
      await pre.focus();
      await page.keyboard.type('if (true) {');
      await page.keyboard.press('Enter');
      await page.keyboard.type("print('x');");
      assert.equal(await pre.value(), "if (true) {\n  print('x');\n}");
    });

    it('Ctrl+/ comments and uncomments lines', async () => {
      await fresh({}, { pre: 'const a = 1;\nconst b = 2;' });
      const pre = h.editor('requestPre');
      await pre.focus(0, 3);
      await page.keyboard.press('Control+/');
      assert.equal(await pre.value(), '// const a = 1;\nconst b = 2;');
      await pre.select(0, 0, 1, 5);
      await page.keyboard.press('Control+/');
      assert.equal(await pre.value(), '// // const a = 1;\n// const b = 2;');
      await page.keyboard.press('Control+/');
      assert.equal(await pre.value(), '// const a = 1;\nconst b = 2;');
    });

    it('quotes and brackets are paired, and wrap a selection', async () => {
      await fresh();
      const pre = h.editor('requestPre');
      await pre.focus();
      await page.keyboard.type("print('a', [1, {b: 2}]);");
      assert.equal(await pre.value(), "print('a', [1, {b: 2}]);");
      await pre.set('value');
      await pre.select(0, 0, 0, 5);
      await page.keyboard.type('(');
      assert.equal(await pre.value(), '(value)');
    });

    it('a script typed by hand runs: full round trip', async () => {
      await fresh({ url: '{{baseUrl}}/users' });
      await h.editor('requestPre').focus();
      await page.keyboard.type("env.set('typed', 'yes');");
      await h.editor('requestAfter').focus();
      await page.keyboard.type("assert.equal(response.status, 200, 'status ok');");
      await page.keyboard.press('Enter');
      await page.keyboard.type("print('total', response.json().total, env.get('typed'));");
      await page.keyboard.press('Control+Enter');
      await page.waitForSelector('#responseMeta .status-pill', { timeout: 8000 });
      await h.settle(300);
      const output = await page.textContent('#scriptOutputPanel');
      assert.match(output, /status ok - OK/);
      assert.match(output, /total 2 yes/);
      assert.deepEqual(h.readJson(currentFile()).scripts, {
        pre: "env.set('typed', 'yes');",
        after: "assert.equal(response.status, 200, 'status ok');\nprint('total', response.json().total, env.get('typed'));"
      });
    });

    it('script errors say which line failed', async () => {
      await fresh({ url: '{{baseUrl}}/users' }, { after: "const a = 1;\n\nnotDefined.call();" });
      await h.send();
      assert.match(await page.textContent('#scriptOutputPanel'), /After script error \(line 3\): ReferenceError: notDefined is not defined/);
    });
  });

  // ------------------------------------------------------- enlarged editor --
  describe('enlarged editor', () => {
    it('opens with the same text and colours, applies edits on Escape and returns the focus', async () => {
      await fresh({ body: '{\n  "a": 1\n}' });
      await h.reveal('openBodyFullscreen'); await page.click('#openBodyFullscreen');
      await h.settle(250);
      assert.equal(await page.isVisible('#textWorkbench'), true);
      assert.equal(await page.textContent('#textWorkbenchTitle'), 'Request Body');
      const workbench = h.editor('textWorkbenchEditor');
      assert.equal(await workbench.value(), '{\n  "a": 1\n}');
      assert.ok((await workbench.tokenClasses()).includes('cm-property'));
      assert.equal(await workbench.hasFocus(), true);

      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await page.keyboard.type('// extra');
      await page.keyboard.press('Escape');
      await h.settle(150);
      assert.equal(await page.isVisible('#textWorkbench'), false);
      assert.equal(await h.editor('requestBody').value(), '{\n  "a": 1\n}\n// extra');
      assert.equal(await h.isDirty(), true);

      // The edit made in the large editor is one undo step in the field.
      await h.editor('requestBody').focus();
      await page.keyboard.press('Control+z');
      await h.settle(120);
      assert.equal(await h.editor('requestBody').value(), '{\n  "a": 1\n}');
    });

    it('closing without changes does not mark the request as changed', async () => {
      await fresh({ body: '{"a": 1}' }, { pre: 'let x;' });
      for (const button of ['#openBodyFullscreen', '#openHeadersFullscreen', '#openPreFullscreen', '#openAfterFullscreen']) {
        await h.reveal(button.slice(1));
        await page.click(button);
        await h.settle(200);
        await page.keyboard.press('Escape');
        await h.settle(120);
      }
      assert.equal(await h.isDirty(), false);
      assert.equal(await h.editor('requestBody').historySize().then(size => size.undo), 0, 'nothing was added to the undo history');
    });

    it('Escape closes an open suggestion list first, then the editor', async () => {
      await fresh({}, { pre: '' });
      await h.reveal('openPreFullscreen'); await page.click('#openPreFullscreen');
      await h.settle(250);
      await page.keyboard.type('env.');
      await h.settle(200);
      assert.equal(await h.hintsOpen(), true);
      await page.keyboard.press('Escape');
      await h.settle(100);
      assert.equal(await h.hintsOpen(), false);
      assert.equal(await page.isVisible('#textWorkbench'), true, 'the first Escape only closed the list');
      await page.keyboard.press('Escape');
      await h.settle(120);
      assert.equal(await page.isVisible('#textWorkbench'), false);
      assert.equal(await h.editor('requestPre').value(), 'env.');
    });

    it('has Beautify and JSON checking for headers and body, but not for scripts', async () => {
      await fresh({ headers: { b: '2', a: '1' } });
      await h.reveal('openHeadersFullscreen'); await page.click('#openHeadersFullscreen');
      await h.settle(250);
      assert.equal(await page.isVisible('#textWorkbenchBeautify'), true);
      const workbench = h.editor('textWorkbenchEditor');
      await workbench.set('{"x":"1",}');
      await h.settle(450);
      assert.match(await page.textContent('#textWorkbenchStatus'), /^Line 1: Remove this comma/);
      await workbench.set('{"x":"1"}');
      await page.click('#textWorkbenchBeautify');
      assert.equal(await workbench.value(), '{\n  "x": "1"\n}');
      await page.click('#textWorkbenchClose');
      assert.equal(await h.editor('requestHeaders').value(), '{\n  "x": "1"\n}');

      await h.reveal('openPreFullscreen'); await page.click('#openPreFullscreen');
      await h.settle(250);
      assert.equal(await page.isVisible('#textWorkbenchBeautify'), false);
      await page.keyboard.press('Escape');
    });

    it('Ctrl+S in the large editor saves to disk', async () => {
      await fresh({}, { after: '' });
      await h.reveal('openAfterFullscreen'); await page.click('#openAfterFullscreen');
      await h.settle(250);
      await page.keyboard.type('print(1);');
      await h.save();
      assert.equal(h.readJson(currentFile()).scripts.after, 'print(1);');
      assert.equal(await page.isVisible('#textWorkbench'), true, 'saving does not close the editor');
      await page.keyboard.press('Escape');
    });

    it('Tab, undo and suggestions work inside it', async () => {
      await fresh({ body: '' });
      await h.reveal('openBodyFullscreen'); await page.click('#openBodyFullscreen');
      await h.settle(250);
      const workbench = h.editor('textWorkbenchEditor');
      await page.keyboard.press('Tab');
      await page.keyboard.type('{{ba');
      await h.settle(200);
      assert.deepEqual(await h.hints(), ['baseUrl']);
      await page.keyboard.press('Enter');
      assert.equal(await workbench.value(), '  {{baseUrl}}');
      await page.keyboard.press('Control+z');
      await h.settle(100);
      await page.keyboard.press('Control+z');
      await h.settle(100);
      await page.keyboard.press('Control+z');
      await h.settle(100);
      assert.equal(await workbench.value(), '');
      await page.keyboard.press('Escape');
    });
  });

  // ------------------------------------------------------------- response --
  describe('response', () => {
    it('shows JSON coloured, foldable and read-only', async () => {
      await fresh({ url: '{{baseUrl}}/users' });
      await h.send();
      const viewer = h.editor('responseBodyViewer');
      assert.equal(JSON.parse(await viewer.value()).total, 2);
      assert.ok((await viewer.tokenClasses()).includes('cm-property'));
      // The fold arrows are drawn shortly after the text.
      await page.waitForSelector('.response-body-viewer .CodeMirror-foldgutter-open', { timeout: 3000 });

      const before = await viewer.value();
      await viewer.focus();
      await page.keyboard.type('abc');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Control+x');
      assert.equal(await viewer.value(), before, 'the response cannot be edited');
    });

    it('select all + copy in the response copies the formatted body', async () => {
      await fresh({ url: '{{baseUrl}}/gzip' });
      await h.send();
      await h.editor('responseBodyViewer').focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      await h.settle(150);
      // Windows puts CRLF line endings on the clipboard.
      const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
      assert.equal(copied, '{\n  "compressed": true\n}');
    });

    it('a large response renders quickly and only draws what is visible', async () => {
      await fresh({ url: '{{baseUrl}}/big' });
      const started = Date.now();
      await h.send();
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 6000, `showing the response took ${elapsed} ms`);
      const drawnLines = await page.evaluate(() => document.querySelectorAll('.response-body-viewer .CodeMirror-line').length);
      assert.ok(drawnLines > 5 && drawnLines < 400, `drew ${drawnLines} lines`);
      assert.match(await page.textContent('.response-body-note'), /Showing the first/);
    });

    it('HTML and plain text responses are shown as text, never run', async () => {
      await fresh({ url: '{{baseUrl}}/html' });
      await h.send();
      assert.equal(await h.editor('responseBodyViewer').value(), '<h1>Hello {{name}}</h1><script>alert(1)</script>');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#responsePanel h1').length), 0);
    });

    it('the enlarged response is read-only and coloured', async () => {
      await fresh({ url: '{{baseUrl}}/users' });
      await h.send();
      await page.click('#openResponseFullscreen');
      await h.settle(250);
      const workbench = h.editor('textWorkbenchEditor');
      const before = await workbench.value();
      assert.ok((await workbench.tokenClasses()).includes('cm-property'));
      await page.keyboard.type('zzz');
      assert.equal(await workbench.value(), before);
      await page.keyboard.press('Escape');
      await h.settle(100);
      assert.equal(await page.isVisible('#textWorkbench'), false);
    });
  });

  // -------------------------------------------------------------- general --
  describe('general', () => {
    it('Enter in the Name field saves (and renames)', async () => {
      await fresh();
      const oldFile = currentFile();
      await page.click('#requestName');
      await page.keyboard.press('Control+a');
      await page.keyboard.type('renamed by enter');
      await page.keyboard.press('Enter');
      await h.settle(450);
      assert.equal(h.exists(oldFile), false);
      assert.equal(h.exists('.request/renamed-by-enter.json'), true);
      assert.equal(await page.inputValue('#requestName'), 'renamed-by-enter');
    });

    it('every change marks the request as unsaved, and reverting clears the mark', async () => {
      await fresh({ url: 'http://x', headers: { a: '1' }, body: 'b' }, { pre: 'p', after: 'a' });
      for (const id of ['requestUrl', 'requestHeaders', 'requestBody', 'requestPre', 'requestAfter']) {
        const editor = h.editor(id);
        const original = await editor.value();
        await editor.focus();
        await page.keyboard.type('x');
        assert.equal(await h.isDirty(), true, `${id} typed`);
        await page.keyboard.press('Backspace');
        assert.equal(await editor.value(), original);
        assert.equal(await h.isDirty(), false, `${id} reverted`);
      }
      await page.selectOption('#requestMethod', 'PUT');
      assert.equal(await h.isDirty(), true);
      await page.selectOption('#requestMethod', 'GET');
      assert.equal(await h.isDirty(), false);
      await h.reveal('requestIgnoreSsl'); await page.check('#requestIgnoreSsl');
      assert.equal(await h.isDirty(), true);
      await h.reveal('requestIgnoreSsl'); await page.uncheck('#requestIgnoreSsl');
      assert.equal(await h.isDirty(), false);
    });

    it('clearing a field really saves it empty', async () => {
      await fresh({ url: 'http://x', headers: { a: '1' }, body: 'b' }, { pre: 'p', after: 'a' });
      for (const id of ['requestUrl', 'requestHeaders', 'requestBody', 'requestPre', 'requestAfter']) {
        await h.editor(id).focus();
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Delete');
      }
      await h.save();
      const saved = h.readJson(currentFile());
      assert.deepEqual(saved.request, { method: 'GET', url: '', headers: {}, body: '' });
      assert.deepEqual(saved.scripts, { pre: '', after: '' });
      assert.equal(await h.isDirty(), false);
    });

    it('unsaved edits in every field are saved when switching to another request', async () => {
      await fresh();
      const file = currentFile();
      await h.editor('requestUrl').set('http://changed');
      await h.editor('requestBody').set('{"changed": true}');
      await h.editor('requestPre').set('print(1);');
      await h.openRequest('start');
      const saved = h.readJson(file);
      assert.equal(saved.request.url, 'http://changed');
      assert.equal(saved.request.body, '{"changed": true}');
      assert.equal(saved.scripts.pre, 'print(1);');
    });

    it('switching the environment re-colours variables in all fields', async () => {
      await fresh({ url: '{{baseUrl}}/{{apiKey}}', body: '{"k": "{{apiKey}}"}' }, { pre: "print('{{apiKey}}');" });
      // An editor paints when its tab is shown, so every tab with a variable is visited before counting.
      const missing = async () => {
        await h.tab('requestTabs', 'pre');
        await h.tab('requestTabs', 'body');
        return page.evaluate(() => document.querySelectorAll('#editorPanel .cm-fer-var-missing').length);
      };
      assert.equal(await missing(), 0);
      await page.selectOption('#environmentSelector', 'other');
      await h.settle(300);
      assert.equal(await missing(), 3, 'apiKey is not defined in the other environment');
      assert.equal(await h.isDirty(), false);
      await page.selectOption('#environmentSelector', 'dev');
      await h.settle(300);
      assert.equal(await missing(), 0);
    });

    it('a change on disk refreshes clean editors but never overwrites unsaved typing', async () => {
      await fresh({ body: 'original' });
      const file = currentFile();
      const data = h.readJson(file);
      data.request.body = 'changed outside';
      h.writeJson(file, data);
      h.fireWatchers();
      await h.settle(600);
      assert.equal(await h.editor('requestBody').value(), 'changed outside');

      await h.editor('requestBody').focus();
      await page.keyboard.type(' + mine');
      data.request.body = 'changed outside again';
      h.writeJson(file, data);
      h.fireWatchers();
      await h.settle(600);
      assert.equal(await h.editor('requestBody').value(), 'changed outside + mine');
      assert.equal(await h.editor('requestBody').hasFocus(), true);
    });

    it('only the URL and the headers show an example while empty; nothing explains the fields', async () => {
      await fresh({ url: '', headers: '', body: '' });
      const placeholders = await page.$$eval('#editorPanel .CodeMirror-placeholder', nodes => nodes.map(node => node.textContent));
      assert.equal(placeholders.length, 2);
      assert.match(placeholders.join('\n'), /baseUrl/);
      assert.equal(await page.locator('#editorPanel .panel-hint').count(), 0);
    });

    it('no errors in the page', () => {
      assert.deepEqual(h.pageErrors(), []);
    });
  });
});

// --------------------------------------------------------------------------
describe('the JSON checker', () => {
  let h;

  before(async () => {
    h = await createHarness({ workspaceSetup: setupWorkspace });
  });
  after(async () => {
    await h.close();
  });

  it('agrees with JSON.parse on what is valid', async () => {
    // B is a backslash: JSON escapes are spelled out so this file stays easy to read.
    const B = String.fromCharCode(92);
    const samples = [
      '{}', '[]', '""', '0', '-1.5e+10', 'true', 'false', 'null', ' { "a" : [ 1 , 2 , { "b" : null } ] } ',
      `{"a":"${B}n${B}t${B}"${B}${B}${B}/${B}b${B}f${B}r"}`, `{"a":"${B}u00e9"}`, '[1,[2,[3,[4]]]]', '{"a":{"b":{"c":{}}}}', '"a b"', '1E5', '0.5',
      '{', '}', '[', ']', '{"a"}', '{"a":}', '{"a":1,}', '[1,]', '[,1]', '{,}', "{'a':1}", '{a:1}', '{"a":1 "b":2}',
      '{"a":01}', '{"a":1.}', '{"a":.5}', '{"a":+1}', '{"a":0x10}', '{"a":NaN}', '{"a":undefined}', '{"a":True}',
      '{"a":"unterminated}', '{"a":"line\nbreak"}', '{"a":"tab\there"}', `{"a":"bad ${B}x escape"}`, `{"a":"${B}u12"}`, `{"a":"ends with ${B}`,
      '{"a":1}}', '{"a":1} extra', '[1 2]', '"a" "b"', 'nul', '{"a":tru}', '-', '1e', '{"a":1,"a":2}', '\t\n{"a":1}\r\n'
    ];
    const results = await h.page.evaluate(list => list.map(text => {
      let parses = true;
      try { JSON.parse(text); } catch { parses = false; }
      const checked = window.FerEditors.validateJson(text);
      return { text, parses, ok: checked.ok, message: checked.message, line: checked.line };
    }), samples);

    for (const result of results) {
      assert.equal(result.ok, result.parses, `${JSON.stringify(result.text)} -> checker said ${result.ok ? 'valid' : `"${result.message}"`}, JSON.parse says ${result.parses ? 'valid' : 'invalid'}`);
      if (!result.ok) {
        assert.ok(result.message && result.message.length > 5, `a message is given for ${JSON.stringify(result.text)}`);
        assert.ok(Number.isInteger(result.line) && result.line >= 0);
      }
    }
  });

  it('reports the right line and treats {{placeholders}} as values', async () => {
    const check = text => h.page.evaluate(value => window.FerEditors.validateJson(value), text);
    assert.deepEqual(await check('{\n  "a": 1,\n  "b": 2,\n}'), { ok: false, message: 'Remove this comma: a comma is not allowed before }', line: 2, column: 8 });
    assert.equal((await check('{\n\n\n  "a": x\n}')).line, 3);
    assert.equal((await check('{ "id": {{userId}}, "list": [{{a}}, {{ b }}] }')).ok, true);
    assert.equal((await check('{ "id": "{{userId}}" }')).ok, true);
    assert.equal((await check('{ {{key}}: 1 }')).ok, false, 'a placeholder cannot be a property name');
    assert.equal((await check('   ')).ok, true);
    assert.equal((await h.page.evaluate(() => window.FerEditors.validateJson('[1]', { requireObject: true }))).ok, false);
  });

  it('tells GraphQL and JSON apart', async () => {
    const kinds = await h.page.evaluate(() => [
      'query { a }', '  mutation X { a }', '{ users { id } }', '{ me: user { id } }',
      '{"a": 1}', '{a: 1}', '{name: "x"}', '[1]', 'plain', ''
    ].map(text => [window.FerEditors.looksLikeGraphql(text), window.FerEditors.looksLikeJson(text)]));
    assert.deepEqual(kinds, [
      [true, false], [true, false], [true, false], [true, false],
      [false, true], [false, true], [false, true], [false, true], [false, false], [false, false]
    ]);
  });
});
