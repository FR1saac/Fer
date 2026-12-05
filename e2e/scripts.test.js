// Tests for scripts as they are used in the panel: the fer.* API, the Tests
// section, sending requests from scripts, variables in every scope, cookies,
// snippets and suggestions.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, writeJson } = require('./harness');

describe('scripts in the panel', () => {
  let h;
  let page;
  let counter = 0;
  const fresh = (request, scripts) => h.freshRequest(`s${++counter}`, request, scripts);
  const currentName = () => `s${counter}`;

  before(async () => {
    h = await createHarness({
      config: { 'fer.scriptTimeoutMs': 1500 },
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'secret-key' } });
        writeJson(root, '.request/start.json', { name: 'start', request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '' }, scripts: { pre: '', after: '' } });
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
  });

  const testRows = () => page.$$eval('#testResultsList .test-row', rows => rows.map(row => `${row.querySelector('.test-mark').textContent} ${row.querySelector('.test-name').textContent}`));
  const output = () => page.textContent('#scriptOutputPanel');
  const lastApi = url => h.api.requests.filter(r => r.url.startsWith(url)).pop();
  const treeDot = () => page.getAttribute(`.tree-item.request:has(.tree-label:text-is("${currentName()}")) .tree-status-dot`, 'class');

  it('fer.test results are listed with pass, fail and skip, and the reason for a failure', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, {
      after: [
        "fer.test('Status code is 200', () => { fer.response.to.have.status(200); });",
        "fer.test('There are two users', () => { fer.expect(fer.response.json().total).to.equal(2); });",
        "fer.test('Wrong on purpose', () => { fer.expect(fer.response.json().users[0].name).to.equal('Bob'); });",
        "fer.test.skip('Not ready', () => {});"
      ].join('\n')
    });
    assert.equal(await page.isVisible('#testResults'), false, 'no Tests section before anything ran');
    await h.send();

    assert.deepEqual(await testRows(), ['PASS Status code is 200', 'PASS There are two users', 'FAIL Wrong on purpose', 'SKIP Not ready']);
    assert.equal(await page.textContent('#testSummary'), '2 passed, 1 failed, 1 skipped');
    assert.match(await page.textContent('#testResultsList .test-fail .test-error'), /expected 'Ada' to equal 'Bob'/);
    assert.match(await treeDot(), /tree-status-error/, 'a failed test marks the request red');
    assert.match(await page.textContent('#responseColumn'), /200 OK/, 'the response is still shown');
  });

  it('all tests passing gives a green summary and a green dot', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, { after: "pm.test('ok', function () { pm.response.to.be.ok; pm.expect(pm.response.json().users).to.have.lengthOf(2); });" });
    await h.send();
    assert.deepEqual(await testRows(), ['PASS ok']);
    assert.equal(await page.textContent('#testSummary'), '1 passed');
    assert.match(await page.getAttribute('#testSummary', 'class'), /test-summary-passed/);
    assert.match(await treeDot(), /tree-status-success/);
  });

  it('the Tests section follows the request that is open', async () => {
    const withTests = currentName();
    await fresh({ url: '{{baseUrl}}/users' });
    assert.equal(await page.isVisible('#testResults'), false);
    await h.openRequest(withTests);
    assert.deepEqual(await testRows(), ['PASS ok']);
  });

  it('a pre script can log in with fer.sendRequest and use the token', async () => {
    await fresh({ url: '{{baseUrl}}/echo', method: 'POST', body: '{"a":1}' }, {
      pre: [
        "const login = await fer.sendRequest({ url: '{{baseUrl}}/login', method: 'POST' });",
        "fer.environment.set('token', login.json().token);",
        "fer.request.headers.upsert({ key: 'Authorization', value: 'Bearer {{token}}' });",
        "fer.request.url.addQueryParams({ stamped: 'yes' });",
        "console.log('logged in', login.code);"
      ].join('\n'),
      after: "fer.test('token was sent', () => { fer.expect(fer.response.json().headers.authorization).to.equal('Bearer ' + fer.environment.get('token')); });"
    });
    await h.send();
    const seen = lastApi('/echo');
    assert.equal(seen.url, '/echo?stamped=yes');
    assert.match(seen.headers.authorization, /^Bearer tok_/);
    assert.match(await output(), /logged in 200/);
    assert.deepEqual(await testRows(), ['PASS token was sent']);
    assert.match(h.readJson('.environments/dev.json').values.token, /^tok_/, 'the token was saved to the environment file');
    assert.equal(h.readJson(`.request/${currentName()}.json`).request.headers.Authorization, undefined, 'the request file was not changed');
  });

  it('loops and several requests in an after script', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, {
      after: [
        'const names = [];',
        'for (const user of fer.response.json().users) {',
        "  const res = await fer.sendRequest('{{baseUrl}}/echo?user=' + user.id);",
        "  names.push(user.name + ':' + res.code);",
        '}',
        "console.log('checked', names.join(', '));",
        "fer.test('every user was checked', () => { fer.expect(names).to.have.lengthOf(2); });"
      ].join('\n')
    });
    await h.send();
    assert.match(await output(), /checked Ada:200, Linus:200/);
    assert.deepEqual(await testRows(), ['PASS every user was checked']);
  });

  it('an endless loop is stopped, explained, and the panel keeps working', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, { pre: "console.log('about to hang');\nwhile (true) {}" });
    const started = Date.now();
    await h.send();
    assert.ok(Date.now() - started < 8000);
    assert.match(await page.textContent('#responseColumn'), /Pre script error: The script was stopped because it ran longer than 1\.5 seconds/);
    assert.match(await output(), /about to hang/);

    await h.editor('requestPre').set('');
    await h.send();
    assert.match(await page.textContent('#responseColumn'), /200 OK/, 'sending works again right away');
  });

  it('a script that is waiting can be cancelled', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, { pre: "await fer.sendRequest('{{baseUrl}}/slow');" });
    await page.click('#sendRequestPrimary');
    await h.settle(400);
    assert.equal(await page.textContent('#sendRequestPrimary'), 'Cancel');
    await page.click('#sendRequestPrimary');
    await h.settle(500);
    assert.equal(await page.textContent('#sendRequestPrimary'), 'Send');
    assert.match(await page.textContent('#responseColumn'), /Request cancelled/);
  });

  it('fer.execution.skipRequest() skips the send', async () => {
    await fresh({ url: '{{baseUrl}}/echo?skipped=1' }, { pre: 'fer.execution.skipRequest();' });
    await h.send();
    assert.equal(lastApi('/echo?skipped=1'), undefined);
    assert.match(await page.textContent('#responseColumn'), /was not sent: the pre script called fer\.execution\.skipRequest/);
  });

  it('global and collection variables are saved to their own files and work everywhere', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, {
      after: "fer.globals.set('fromGlobals', 'G1'); fer.collectionVariables.set('fromCollection', 'C1'); fer.variables.set('onlyNow', 'x');"
    });
    await h.send();
    assert.deepEqual(h.readJson('.environments/_globals.json'), { values: { fromGlobals: 'G1' } });
    assert.deepEqual(h.readJson('.request/_variables.json'), { values: { fromCollection: 'C1' } });
    h.fireWatchers();
    await h.settle(500);

    // The helper files are neither an environment nor a request.
    assert.deepEqual(await page.$$eval('#environmentSelector option', options => options.map(option => option.value)), ['dev']);
    assert.equal(await page.locator('.tree-item.request:has(.tree-label:text-is("_variables"))').count(), 0);

    await fresh({ url: '{{baseUrl}}/echo?g={{fromGlobals}}&c={{fromCollection}}&l={{onlyNow}}' });
    assert.equal(await page.evaluate(() => document.querySelectorAll('#requestUrl + .CodeMirror .cm-fer-var-missing').length), 1, 'only the send-only variable is unknown now');
    const token = page.locator('#requestUrl + .CodeMirror .cm-fer-var').nth(1);
    const box = await token.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await h.settle(150);
    assert.equal(await page.textContent('#envVarTooltip'), 'G1\n(globals variable)');
    await page.mouse.move(5, 5);

    await h.send();
    assert.equal(lastApi('/echo?g=').url, '/echo?g=G1&c=C1&l=');
  });

  it('dynamic variables: suggested after {{$, never marked as missing, filled when sent', async () => {
    await fresh({ url: '{{baseUrl}}/echo?id={{$guid}}&n={{$randomInt}}' });
    assert.equal(await page.evaluate(() => document.querySelectorAll('#requestUrl + .CodeMirror .cm-fer-var-missing').length), 0);
    await h.send();
    assert.match(lastApi('/echo?id=').url, /^\/echo\?id=[0-9a-f-]{36}&n=\d+$/);

    const body = h.editor('requestBody');
    await body.set('');
    await body.focus();
    await page.keyboard.type('{{$randomEm');
    await h.settle(250);
    assert.deepEqual(await h.hints(), ['$randomEmail']);
    await page.keyboard.press('Enter');
    assert.equal(await body.value(), '{{$randomEmail}}');
  });

  it('suggestions for fer: members, nested members and the test snippet', async () => {
    await fresh();
    const afterEditor = h.editor('requestAfter');
    await afterEditor.focus();
    await page.keyboard.type('fer.');
    await h.settle(250);
    const top = await h.hints();
    assert.deepEqual(top.slice(0, 4), ['test(name, () => { ... })', 'expect(value)', 'response', 'request']);
    assert.ok(top.includes('sendRequest(urlOrRequest, callback?)') && top.includes('environment') && top.includes('globals') && top.includes('collectionVariables') && top.includes('variables') && top.includes('cookies'));

    await page.keyboard.type('te');
    await h.settle(150);
    await page.keyboard.press('Enter');
    assert.equal(await afterEditor.value(), "fer.test('', () => {\n  \n});");
    assert.deepEqual(await afterEditor.cursor(), { line: 0, ch: 10 }, 'the cursor waits inside the quotes for the name');
    await page.keyboard.type('Status is 200');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('fer.response.to.have.');
    await h.settle(250);
    assert.deepEqual((await h.hints()).slice(0, 3), ['status(codeOrText)', 'header(name, value?)', 'body(textOrRegex?)']);
    await page.keyboard.press('Enter');
    await page.keyboard.type('200');
    assert.equal(await afterEditor.value(), "fer.test('Status is 200', () => {\n  fer.response.to.have.status(200)\n});");

    await afterEditor.set('');
    await afterEditor.focus();
    await page.keyboard.type('fer.environment.');
    await h.settle(250);
    assert.deepEqual(await h.hints(), ['name', 'get(name)', 'set(name, value)', 'has(name)', 'unset(name)', 'clear()', 'toObject()', 'replaceIn(text)']);
    await page.keyboard.press('Escape');
    await afterEditor.set('');
    await afterEditor.focus();
    await page.keyboard.type('pm.response.');
    await h.settle(250);
    assert.ok((await h.hints()).includes('json()'), 'pm works like fer');
    await page.keyboard.press('Escape');
  });

  it('fer and pm are coloured as part of the script API', async () => {
    await fresh({}, { after: "fer.test('a', () => {});\npm.expect(1).to.equal(1);" });
    const words = await page.$$eval('#requestAfter + .CodeMirror .cm-fer-api', nodes => nodes.map(node => node.textContent));
    assert.deepEqual(words, ['fer', 'pm']);
  });

  it('a snippet can be inserted from the list and runs as it is', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, { after: '' });
    const labels = await page.$$eval('#afterSnippets option', options => options.map(option => option.textContent));
    assert.equal(labels[0], 'Snippets...');
    assert.ok(labels.includes('Status code is 200') && labels.includes('Send another request'));

    await h.editor('requestAfter').focus();
    await h.reveal('afterSnippets'); await page.selectOption('#afterSnippets', { label: 'Status code is 200' });
    assert.equal(await h.editor('requestAfter').value(), "fer.test('Status code is 200', () => {\n  fer.response.to.have.status(200);\n});");
    assert.equal(await page.inputValue('#afterSnippets'), '', 'the list goes back to its title');
    assert.equal(await h.isDirty(), true);

    await h.reveal('afterSnippets'); await page.selectOption('#afterSnippets', { label: 'Response time is below 200 ms' });
    assert.match(await h.editor('requestAfter').value(), /\}\);\nfer\.test\('Response time is below 200 ms'/, 'a second snippet starts on a new line');

    await h.send();
    assert.deepEqual(await testRows(), ['PASS Status code is 200', 'PASS Response time is below 200 ms']);

    await h.editor('requestAfter').focus();
    await page.keyboard.press('Control+z');
    await h.settle(150);
    assert.doesNotMatch(await h.editor('requestAfter').value(), /Response time/, 'inserting a snippet can be undone');
  });

  it('every pre-script and after-script snippet is valid JavaScript', async () => {
    const problems = await page.evaluate(() => {
      const failures = [];
      for (const phase of ['pre', 'after']) {
        for (const snippet of window.FerEditors.snippets[phase]) {
          try {
            new Function(`return (async () => {${snippet.code}\n});`);
          } catch (error) {
            failures.push(`${phase}: ${snippet.label}: ${error.message}`);
          }
        }
      }
      return failures;
    });
    assert.deepEqual(problems, []);
  });

  it('cookies from a response are sent back later, and can be cleared from the More menu', async () => {
    // Earlier tests already collected cookies; start from an empty jar.
    await page.click('#variablesMenuButton');
    await page.click('.tree-context-item:has-text("Clear cookies")');
    await h.settle(300);

    await fresh({ url: '{{baseUrl}}/me' }, { after: "console.log('cookie seen by script:', fer.cookies.get('session'));" });
    await h.send();
    assert.match(await page.textContent('#responseColumn'), /401/);

    await h.editor('requestUrl').set('{{baseUrl}}/login');
    await h.send();
    await h.editor('requestUrl').set('{{baseUrl}}/me');
    await h.send();
    assert.match(await page.textContent('#responseColumn'), /200 OK/);
    assert.equal(lastApi('/me').headers.cookie, 'session=abc');
    assert.match(await output(), /cookie seen by script: abc/);

    await page.click('#variablesMenuButton');
    assert.deepEqual(await page.$$eval('.tree-context-item', items => items.map(item => item.textContent)), [
      'Collection variables (all requests)', 'Global variables (all environments)', 'Clear cookies'
    ]);
    await page.click('.tree-context-item:has-text("Clear cookies")');
    await h.settle(300);
    await h.send();
    assert.match(await page.textContent('#responseColumn'), /401/);
  });

  it('the More menu opens the variable files', async () => {
    await page.click('#variablesMenuButton');
    await page.click('.tree-context-item:has-text("Global variables")');
    await h.settle(300);
    await page.click('#variablesMenuButton');
    await page.click('.tree-context-item:has-text("Collection variables")');
    await h.settle(300);
    assert.ok(h.env.openedDocuments.some(file => file.endsWith('_globals.json')));
    assert.ok(h.env.openedDocuments.some(file => file.endsWith('_variables.json')));
  });

  it('libraries work in the panel: lodash, moment, crypto-js', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, {
      after: [
        "const _ = require('lodash');",
        "const moment = require('moment');",
        "const CryptoJS = require('crypto-js');",
        "console.log(_.map(fer.response.json().users, 'name').join('+'), moment('2024-03-01').format('MMM YYYY'), CryptoJS.MD5('a').toString().length);"
      ].join('\n')
    });
    await h.send();
    assert.match(await output(), /Ada\+Linus Mar 2024 32/);
  });

  it('a script error shows its line and what was logged before it', async () => {
    await fresh({ url: '{{baseUrl}}/users' }, { after: "console.log('first line');\nconst data = fer.response.json();\ndata.missing.deeper;" });
    await h.send();
    const text = await output();
    assert.match(text, /first line/);
    assert.match(text, /After script error \(line 3\): TypeError: Cannot read properties of undefined/);
    assert.match(await treeDot(), /tree-status-error/);
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
