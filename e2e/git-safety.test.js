// Safety scenarios for the panel: sending requests must not change files, and the git
// buttons must put every change on the branch it was made on, and nowhere else.
//
// After each action the test compares every file of the workspace, every branch of the
// repository and every branch of the "remote" (a bare repository in a temp folder) with
// how they were before.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHarness, writeJson } = require('./harness');

const request = (name, url, extra = {}) => ({
  name,
  request: { method: 'GET', url: `{{baseUrl}}${url}`, headers: {}, body: '', ...(extra.request || {}) },
  scripts: { pre: '', after: '', ...(extra.scripts || {}) },
  ignoreSsl: false
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\r?\n$/, '');

function identify(repo) {
  git(repo, 'config', 'user.name', 'Fer Test');
  git(repo, 'config', 'user.email', 'fer@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.autocrlf', 'false');
}

function commitAll(repo, message) {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

/** Every branch (and remote-tracking branch) with the commit it points at. */
function refs(repo) {
  const result = {};
  for (const line of git(repo, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter(Boolean)) {
    const [name, hash] = line.split(' ');
    if (!name.endsWith('/HEAD')) result[name] = hash;
  }
  return result;
}

const changedRefs = (before, afterwards) => Array.from(new Set([...Object.keys(before), ...Object.keys(afterwards)]))
  .filter(name => before[name] !== afterwards[name])
  .sort();

/** Every file of the workspace (not .git) with a hash of its bytes. */
function files(repo) {
  const result = {};
  const walk = folder => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else result[path.relative(repo, full).replace(/\\/g, '/')] = createHash('sha1').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(repo);
  return result;
}

/** Names of the files that differ between two snapshots. */
const changedFiles = (before, afterwards) => Array.from(new Set([...Object.keys(before), ...Object.keys(afterwards)]))
  .filter(name => before[name] !== afterwards[name])
  .sort();

// A request file as somebody might write it by hand: tabs, Windows line endings, keys in
// another order, a field Fer does not know, numbers as header values, no scripts.
const HAND_WRITTEN = [
  '{',
  '\t"description": "written by hand; Fer does not know this field",',
  '\t"ignoreSsl": false,',
  '\t"request": {',
  '\t\t"body": "",',
  '\t\t"headers": { "X-Number": 5, "X-Flag": true },',
  '\t\t"url": "{{baseUrl}}/echo/hand-written",',
  '\t\t"method": "get"',
  '\t},',
  '\t"name": "hand-written"',
  '}'
].join('\r\n');

describe('safety: sending requests and using git from the panel', () => {
  let h;
  let page;
  let root;
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-e2e-safety-'));
  const remote = path.join(outside, 'remote.git');
  const teammate = path.join(outside, 'teammate');

  before(async () => {
    h = await createHarness({
      workspaceSetup: (workspace, port) => {
        root = workspace;
        git(outside, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
        git(root, 'init', '-q', '-b', 'main');
        identify(root);
        git(root, 'remote', 'add', 'origin', remote);

        fs.writeFileSync(path.join(root, 'README.md'), '# project\n');
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src', 'app.js'), 'console.log(1);\n');
        // Values that are not text, and a field Fer does not use: both must survive.
        fs.mkdirSync(path.join(root, '.environments'));
        fs.writeFileSync(path.join(root, '.environments', 'dev.json'), `{\n    "values": { "baseUrl": "http://127.0.0.1:${port}", "retries": 3 },\n    "note": "kept"\n}\n`);
        writeJson(root, '.environments/prod.json', { values: { baseUrl: `http://127.0.0.1:${port}`, only: 'prod' } });
        writeJson(root, '.request/users/list.json', request('list', '/users'));
        writeJson(root, '.request/users/get.json', request('get', '/echo/users/1'));
        writeJson(root, '.request/users/_folder.json', { scripts: { pre: "fer.request.headers.upsert({ key: 'X-Folder', value: 'users' });", after: '' } });
        fs.writeFileSync(path.join(root, '.request', 'hand-written.json'), HAND_WRITTEN);
        writeJson(root, '.request/scripted.json', request('scripted', '/echo/scripted', {
          request: { method: 'POST', body: '{ "a": 1 }', headers: { 'Content-Type': 'application/json' } },
          scripts: {
            pre: [
              "fer.request.headers.upsert({ key: 'X-From-Script', value: 'yes' });",
              "fer.request.url.addQueryParams({ added: 'by-script' });",
              "fer.request.body.update({ replaced: true });",
              "fer.variables.set('onlyNow', 'x');",
              "fer.request.method = 'PUT';"
            ].join('\n'),
            after: "fer.test('answered', () => { fer.response.to.have.status(200); });\nconsole.log('after ran', fer.variables.get('onlyNow'));"
          }
        }));
        writeJson(root, '.request/env-writer.json', request('env-writer', '/login', { scripts: { after: "fer.environment.set('token', 'tok-fixed');" } }));
        // The order file names a request that only exists on another branch, and one that is gone.
        writeJson(root, '.request/_order.json', { '.request': ['users', 'scripted.json', 'only-on-feature.json', 'deleted-long-ago.json', 'hand-written.json'] });
        commitAll(root, 'main: requests');
        git(root, 'push', '-q', '-u', 'origin', 'main');

        git(root, 'checkout', '-q', '-b', 'feature');
        writeJson(root, '.request/users/list.json', request('list', '/users?on=feature'));
        writeJson(root, '.request/only-on-feature.json', request('only-on-feature', '/echo/feature'));
        fs.rmSync(path.join(root, '.request', 'scripted.json'));
        fs.rmSync(path.join(root, '.environments', 'prod.json'));
        writeJson(root, '.request/_order.json', { '.request': ['only-on-feature.json', 'users'] });
        commitAll(root, 'feature: its own requests');
        git(root, 'push', '-q', '-u', 'origin', 'feature');
        git(root, 'checkout', '-q', 'main');

        git(outside, 'clone', '-q', '-c', 'core.autocrlf=false', remote, 'teammate');
        identify(teammate);
      }
    });
    page = h.page;
    await page.waitForFunction(() => document.getElementById('gitBranchButton')?.textContent === 'main', null, { timeout: 8000 });
  });
  after(async () => {
    await h.close();
    fs.rmSync(outside, { recursive: true, force: true });
  });

  const status = () => git(root, '-c', 'core.quotepath=false', 'status', '--porcelain', '--untracked-files=all');
  const currentBranch = () => git(root, 'symbolic-ref', '-q', 'HEAD').replace(/^refs\/heads\//, '');
  const branchButton = () => page.textContent('#gitBranchButton');
  const waitForBranch = name => page.waitForFunction(expected => document.getElementById('gitBranchButton')?.textContent === expected, name, { timeout: 8000 });
  const row = name => `#gitMenu .git-row[data-branch="${name}"]`;
  const treeNames = () => page.$$eval('.tree-item.request .tree-label', nodes => nodes.map(node => node.textContent));
  const notification = () => page.textContent('#notificationPanel');
  const waitForNotification = pattern => page.waitForFunction(source => new RegExp(source).test(document.getElementById('notificationPanel')?.textContent || ''), pattern.source, { timeout: 15000 });
  const menuOpen = () => page.evaluate(() => !document.getElementById('gitMenu').classList.contains('hidden'));
  const openMenu = async () => {
    if (!(await menuOpen())) await page.click('#gitBranchButton');
    await page.waitForSelector('#gitMenu .git-row', { timeout: 5000 });
    await h.settle(250);
  };
  const switchTo = async name => {
    await openMenu();
    await page.click(`${row(name)} .git-branch`);
    await waitForBranch(name);
    await h.settle(450);
  };
  // Opens a request by the name in the list (which is the file name).
  const open = async label => {
    await page.click(`.tree-item.request:has(.tree-label:text-is("${label}"))`);
    await h.settle(350);
  };
  const lastApi = prefix => [...h.api.requests].reverse().find(entry => entry.url.startsWith(prefix));
  const errorsShown = () => page.$eval('#editorErrorPanel', node => node.textContent);

  // ------------------------------------------------- nothing writes files --

  it('opening things writes no file: requests, the folder page, another environment, search, folding', async () => {
    const before = files(root);
    assert.equal(status(), '');

    for (const label of ['list', 'get', 'hand-written', 'scripted', 'env-writer', 'list']) {
      await open(label);
      assert.equal(await h.isDirty(), false, `${label} is not marked as changed just by opening it`);
    }
    await page.selectOption('#environmentSelector', 'prod');
    await h.settle(250);
    await page.selectOption('#environmentSelector', 'dev');
    await h.settle(250);
    await page.fill('#requestSearch', 'list');
    await h.settle(200);
    await page.fill('#requestSearch', '');
    const users = '.tree-item.folder:has(.tree-label:text-is("users"))';
    await page.click(`.tree-row:has(> ${users}) > .tree-toggle`);
    await h.settle(150);
    await page.click(`.tree-row:has(> ${users}) > .tree-toggle`);
    await h.settle(150);
    await page.click(users, { button: 'right' });
    await page.click('.tree-context-item:text-is("Folder Page")');
    await h.settle(400);
    await page.click('#folderTabs .tab[data-tab="after"]');
    await open('list');
    await page.click('#gitBranchButton');
    await h.settle(300);
    await page.keyboard.press('Escape');
    h.fireWatchers();
    await h.settle(500);

    assert.deepEqual(changedFiles(before, files(root)), []);
    assert.equal(status(), '');
  });

  it('sending writes no file: plain requests, a hand-written file, scripts that change the request, a folder run', async () => {
    const before = files(root);
    const localBefore = refs(root);

    await open('list');
    await h.send();
    assert.match(await page.textContent('#responseMeta'), /200/);

    await open('hand-written');
    assert.equal(await page.inputValue('#requestName'), 'hand-written');
    await h.send();
    assert.equal(lastApi('/echo/hand-written').headers['x-number'], '5', 'the request really went out');

    await open('scripted');
    await h.send();
    const sent = lastApi('/echo/scripted');
    assert.equal(sent.method, 'PUT');
    assert.equal(sent.url, '/echo/scripted?added=by-script');
    assert.equal(sent.headers['x-from-script'], 'yes');
    assert.equal(sent.body, '{"replaced":true}');
    assert.match(await page.textContent('#scriptOutputPanel'), /after ran x/);
    // The editor still shows what is in the file, not what the script sent.
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/echo/scripted');
    assert.equal(await h.editor('requestBody').value(), '{ "a": 1 }');
    assert.equal(await page.inputValue('#requestMethod'), 'POST');
    assert.equal(await h.isDirty(), false);
    await h.send();
    await h.send();

    // A folder run (with the folder script) and a run of everything.
    const users = '.tree-item.folder:has(.tree-label:text-is("users"))';
    await page.click(users, { button: 'right' });
    await page.click('.tree-context-item:text-is("Run Folder")');
    await page.waitForFunction(() => /Finished|request/i.test(document.getElementById('responsePanel')?.textContent || '') && document.querySelector('#runFolderPrimary')?.textContent.includes('Run Folder'), null, { timeout: 15000 });
    await h.settle(600);
    assert.equal(lastApi('/echo/users/1').headers['x-folder'], 'users', 'the folder script ran');

    await open('list');
    h.fireWatchers();
    await h.settle(500);

    assert.deepEqual(changedFiles(before, files(root)), [], 'not one byte of any file changed');
    assert.equal(fs.readFileSync(path.join(root, '.request', 'hand-written.json'), 'utf8'), HAND_WRITTEN);
    assert.equal(status(), '');
    assert.deepEqual(changedRefs(localBefore, refs(root)), [], 'and sending never commits');
  });

  it('a script that sets an environment variable writes that one environment file, and only when the value changes', async () => {
    const before = files(root);
    await open('env-writer');
    await h.send();
    await h.settle(300);

    assert.deepEqual(changedFiles(before, files(root)), ['.environments/dev.json'], 'only the active environment file');
    const saved = h.readJson('.environments/dev.json');
    assert.equal(saved.values.token, 'tok-fixed');
    assert.equal(saved.note, 'kept', 'a field Fer does not use is kept');
    assert.equal(String(saved.values.retries), '3');
    assert.equal(saved.values.baseUrl, `http://127.0.0.1:${h.api.port}`);

    // The same value again: the file is not written a second time.
    const stamp = fs.statSync(path.join(root, '.environments', 'dev.json')).mtimeMs;
    const afterFirst = files(root);
    await h.sleep(50);
    await h.send();
    await h.send();
    await h.settle(300);
    assert.equal(fs.statSync(path.join(root, '.environments', 'dev.json')).mtimeMs, stamp);
    assert.deepEqual(changedFiles(afterFirst, files(root)), []);

    git(root, 'checkout', '-q', '--', '.environments/dev.json');
    h.fireWatchers();
    await h.settle(500);
    assert.equal(status(), '');
  });

  it('sending with an edit that is not saved saves exactly that edit to that request', async () => {
    const before = files(root);
    await open('get');
    await h.editor('requestUrl').set('{{baseUrl}}/echo/users/2');
    await h.send();
    assert.deepEqual(changedFiles(before, files(root)), ['.request/users/get.json']);
    assert.deepEqual(h.readJson('.request/users/get.json'), request('get', '/echo/users/2'));
    assert.equal(lastApi('/echo/users/2').method, 'GET');

    git(root, 'checkout', '-q', '--', '.request/users/get.json');
    h.fireWatchers();
    await h.settle(500);
    assert.equal(status(), '');
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/echo/users/1');
  });

  // ------------------------------------------------------------ switching --

  it('switching with nothing changed moves no branch, and the other branch starts clean and stays clean while it is used', async () => {
    const before = files(root);
    const localBefore = refs(root);
    const remoteBefore = refs(remote);
    // A request that does not exist on feature is open while switching.
    await open('scripted');

    await switchTo('feature');
    assert.match(await notification(), /^Switched to feature\.$/);
    assert.equal(status(), '', 'right after the switch');
    assert.deepEqual(await treeNames(), ['only-on-feature', 'get', 'list', 'env-writer', 'hand-written'], 'the list is the one of feature, in its order');
    assert.equal(h.exists('.request/scripted.json'), false, 'the request of main was not written into feature');

    // Use the branch: open, send, look at the folder page, change environment.
    await open('only-on-feature');
    await h.send();
    await open('list');
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/users?on=feature');
    await h.send();
    const users = '.tree-item.folder:has(.tree-label:text-is("users"))';
    await page.click(users, { button: 'right' });
    await page.click('.tree-context-item:text-is("Folder Page")');
    await h.settle(400);
    await open('get');
    h.fireWatchers();
    await h.settle(500);
    assert.equal(status(), '', 'after using it');
    assert.deepEqual(await page.$$eval('#environmentSelector option', options => options.map(option => option.value)), ['dev'], 'feature has one environment');
    assert.equal(h.exists('.environments/prod.json'), false);

    await switchTo('main');
    assert.equal(status(), '');
    assert.deepEqual(changedFiles(before, files(root)), [], 'main is back exactly as it was');
    assert.deepEqual(changedRefs(localBefore, refs(root)), [], 'no commit anywhere');
    assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
    assert.deepEqual(await treeNames(), ['get', 'list', 'scripted', 'hand-written', 'env-writer']);
  });

  it('an edit that is not saved is committed on the branch it was made on; the other branch keeps its own file', async () => {
    const localBefore = refs(root);
    const remoteBefore = refs(remote);
    const featureBlob = git(root, 'rev-parse', 'feature:.request/users/list.json');
    await open('list');
    await h.editor('requestUrl').set('{{baseUrl}}/users?edited=on-main');
    await h.editor('requestBody').set('made on main');
    assert.equal(await h.isDirty(), true);

    await switchTo('feature');
    assert.match(await notification(), /Committed 1 changed file on main, then switched to feature\./);
    assert.deepEqual(changedRefs(localBefore, refs(root)), ['refs/heads/main'], 'only main got a commit');
    assert.deepEqual(changedRefs(remoteBefore, refs(remote)), [], 'nothing was pushed');
    assert.equal(git(root, 'show', '--name-status', '--format=', 'main'), 'M\t.request/users/list.json');
    assert.equal(JSON.parse(git(root, 'show', 'main:.request/users/list.json')).request.body, 'made on main');
    // feature: the file on disk is feature's own, byte for byte, and the editor shows it.
    assert.equal(git(root, 'hash-object', '.request/users/list.json'), featureBlob);
    assert.equal(status(), '');
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/users?on=feature');
    assert.equal(await h.editor('requestBody').value(), '');
    assert.equal(await h.isDirty(), false);

    // Saving and sending here writes nothing of main into feature.
    await h.save();
    await h.send();
    assert.equal(lastApi('/users?on=feature').method, 'GET');
    assert.equal(git(root, 'hash-object', '.request/users/list.json'), featureBlob);
    assert.equal(status(), '');

    await switchTo('main');
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/users?edited=on-main', 'the edit is back with its branch');
    assert.equal(await h.editor('requestBody').value(), 'made on main');
    assert.equal(status(), '');
  });

  it('an edit that cannot be saved stops the switch: nothing is committed and the edit stays in the editor', async () => {
    const localBefore = refs(root);
    const before = files(root);
    await open('get');
    await h.editor('requestUrl').set('{{baseUrl}}/echo/unsaveable');
    await page.fill('#requestName', '');
    await h.settle(150);

    await openMenu();
    await page.click(`${row('feature')} .git-branch`);
    await h.settle(900);
    assert.equal(await branchButton(), 'main');
    assert.equal(currentBranch(), 'main');
    assert.match(await errorsShown(), /Request name is required/);
    assert.deepEqual(changedRefs(localBefore, refs(root)), []);
    assert.deepEqual(changedFiles(before, files(root)), []);
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/echo/unsaveable', 'the edit is still there');

    // A name that is already taken cannot be saved either.
    await page.fill('#requestName', 'list');
    await h.settle(150);
    await openMenu();
    await page.click(`${row('feature')} .git-branch`);
    await h.settle(900);
    assert.equal(currentBranch(), 'main');
    assert.match(await errorsShown(), /already exists/);
    assert.deepEqual(changedRefs(localBefore, refs(root)), []);
    assert.deepEqual(changedFiles(before, files(root)), []);

    // Pulling is stopped in the same way.
    await openMenu();
    await page.click(`${row('main')} .git-pull`);
    await h.settle(900);
    assert.deepEqual(changedRefs(localBefore, refs(root)), []);
    assert.deepEqual(changedFiles(before, files(root)), []);
    await page.keyboard.press('Escape');

    // Give it its name back; the edit can go.
    await page.fill('#requestName', 'get');
    await h.editor('requestUrl').set('{{baseUrl}}/echo/users/1');
    await h.settle(200);
    assert.equal(await h.isDirty(), false);
  });

  it('folder scripts that are not saved are committed with their branch too', async () => {
    const mainBefore = git(root, 'rev-parse', 'main');
    const users = '.tree-item.folder:has(.tree-label:text-is("users"))';
    await page.click(users, { button: 'right' });
    await page.click('.tree-context-item:text-is("Folder Page")');
    await page.waitForFunction(() => document.getElementById('folderName')?.textContent === 'users', null, { timeout: 5000 });
    await h.editor('folderAfter').set("print('folder script written on main');");
    await h.settle(150);

    await switchTo('feature');
    assert.equal(git(root, 'rev-list', '--count', `${mainBefore}..main`), '1');
    assert.equal(git(root, 'show', '--name-status', '--format=', 'main'), 'M\t.request/users/_folder.json');
    assert.match(git(root, 'show', 'main:.request/users/_folder.json'), /folder script written on main/);
    // feature has its own folder scripts (without the new one): the page shows those, and nothing is waiting to be saved.
    const featureBlob = git(root, 'rev-parse', 'feature:.request/users/_folder.json');
    assert.equal(git(root, 'hash-object', '.request/users/_folder.json'), featureBlob);
    assert.equal(await h.editor('folderAfter').value(), '');
    assert.equal(await h.editor('folderPre').value(), "fer.request.headers.upsert({ key: 'X-Folder', value: 'users' });");
    assert.equal(await page.$eval('#saveFolderPrimary', node => node.classList.contains('save-button-dirty')), false);
    await h.save();
    await h.settle(300);
    assert.equal(git(root, 'hash-object', '.request/users/_folder.json'), featureBlob, 'saving the page as it is writes nothing');
    assert.equal(status(), '');

    await switchTo('main');
    assert.equal(await h.editor('folderAfter').value(), "print('folder script written on main');");
    assert.equal(status(), '');
    await open('list');
  });

  it('new requests, renames and deletions made in Fer are committed where they were made', async () => {
    const mainBefore = git(root, 'rev-parse', 'main');
    const featureBefore = git(root, 'rev-parse', 'feature');
    // A new request (through Fer), a renamed one, and a deleted one.
    h.env.inputAnswers.push('brand-new');
    await page.click('#newRequestButton');
    await page.waitForSelector('.tree-item.request:has(.tree-label:text-is("brand-new"))', { timeout: 5000 });
    await open('env-writer');
    await page.fill('#requestName', 'env-writer-renamed');
    await h.save();
    await page.waitForSelector('.tree-item.request:has(.tree-label:text-is("env-writer-renamed"))', { timeout: 5000 });
    await page.click('.tree-item.request:has(.tree-label:text-is("hand-written"))', { button: 'right' });
    await page.click('.tree-context-item:text-is("Delete Request")');
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('.tree-item.request .tree-label')).some(node => node.textContent === 'hand-written'), null, { timeout: 5000 });
    // And files that are not Fer's: they must never be committed by it.
    fs.writeFileSync(path.join(root, 'notes.txt'), 'my notes');
    fs.mkdirSync(path.join(root, 'build'), { recursive: true });
    fs.writeFileSync(path.join(root, 'build', 'out.js'), 'compiled');

    await switchTo('feature');
    assert.equal(git(root, 'rev-list', '--count', `${mainBefore}..main`), '1');
    const committed = git(root, 'show', '--name-status', '--format=', '--no-renames', 'main').split('\n').sort();
    // The new request went into the folder that was selected ("users").
    const expected = ['A\t.request/env-writer-renamed.json', 'A\t.request/users/brand-new.json', 'D\t.request/env-writer.json', 'D\t.request/hand-written.json'];
    assert.deepEqual(committed.filter(line => !line.endsWith('_order.json')), expected);
    assert.equal(git(root, 'rev-parse', 'feature'), featureBefore, 'feature did not move');
    assert.deepEqual(await treeNames(), ['only-on-feature', 'get', 'list', 'env-writer', 'hand-written'], 'feature still has the requests that were renamed and deleted on main, and not the new one');
    assert.equal(status(), '?? build/out.js\n?? notes.txt', 'files that are not Fer\'s travel along, never committed');

    await switchTo('main');
    assert.ok((await treeNames()).includes('brand-new') && (await treeNames()).includes('env-writer-renamed') && !(await treeNames()).includes('hand-written'));
    assert.equal(status(), '?? build/out.js\n?? notes.txt');
    fs.rmSync(path.join(root, 'notes.txt'));
    fs.rmSync(path.join(root, 'build'), { recursive: true });
  });

  it('clicking two branches at once, or the same one twice, ends on one branch without mixing anything', async () => {
    const localBefore = refs(root);
    await openMenu();
    await page.evaluate(() => {
      const rows = document.querySelectorAll('#gitMenu .git-row .git-branch');
      const byName = name => Array.from(rows).find(node => node.closest('.git-row').dataset.branch === name);
      // Bypass the closing of the menu: fire both requests in the same instant.
      const post = window.__ferHostPost;
      post({ command: 'gitCheckout', payload: { branch: 'feature', save: null } });
      post({ command: 'gitCheckout', payload: { branch: 'main', save: null } });
      post({ command: 'gitCheckout', payload: { branch: 'feature', save: null } });
      return !!byName('feature');
    });
    await h.settle(2500);
    const branch = currentBranch();
    assert.ok(['main', 'feature'].includes(branch));
    assert.equal(await branchButton(), branch, 'the button shows where the repository really is');
    assert.equal(status(), '');
    assert.deepEqual(changedRefs(localBefore, refs(root)), []);
    assert.equal(await page.$eval('#notificationPanel', node => node.classList.contains('notification-error')), false);
    if (branch !== 'main') await switchTo('main');
    await page.keyboard.press('Escape');
  });

  it('while a request is on its way the branch cannot be switched or pulled', async () => {
    const localBefore = refs(root);
    writeJson(root, '.request/slow.json', request('slow', '/slow'));
    commitAll(root, 'a slow request');
    h.fireWatchers();
    await page.waitForSelector('.tree-item.request:has(.tree-label:text-is("slow"))', { timeout: 5000 });
    await open('slow');
    await page.click('#sendRequestPrimary');
    await h.settle(400);

    await openMenu();
    await page.click(`${row('feature')} .git-branch`);
    await waitForNotification(/Wait until the request has finished before switching/);
    assert.equal(currentBranch(), 'main');
    await openMenu();
    await page.click(`${row('main')} .git-pull`);
    await waitForNotification(/Wait until the request has finished before pulling/);
    await page.keyboard.press('Escape');

    await page.waitForFunction(() => document.querySelector('#sendRequestPrimary')?.textContent === 'Send', null, { timeout: 10000 });
    assert.deepEqual(changedRefs(localBefore, refs(root)), ['refs/heads/main'], 'only the commit this test made itself');
    await switchTo('feature');
    await switchTo('main');
    assert.equal(status(), '');
  });

  it('the chosen environment does not exist on the other branch: nothing is created for it', async () => {
    await page.selectOption('#environmentSelector', 'prod');
    await h.settle(250);
    await switchTo('feature');
    assert.equal(await page.inputValue('#environmentSelector'), 'dev');
    assert.equal(h.exists('.environments/prod.json'), false);
    assert.equal(status(), '');
    await open('only-on-feature');
    await h.send();
    assert.equal(status(), '');
    await switchTo('main');
    assert.equal(h.exists('.environments/prod.json'), true);
    assert.equal(status(), '');
    await page.selectOption('#environmentSelector', 'dev');
    await h.settle(250);
  });

  // ---------------------------------------------------------- pull & push --

  it('push sends commits only: an edit that is not saved stays unsaved, on this computer', async () => {
    const before = files(root);
    await open('list');
    await h.editor('requestBody').set('typed but not saved');
    assert.equal(await h.isDirty(), true);
    const localBefore = refs(root);
    const remoteBefore = refs(remote);

    await openMenu();
    await page.click(`${row('main')} .git-push`);
    await waitForNotification(/Pushed main\./);
    await h.settle(300);
    assert.deepEqual(changedRefs(remoteBefore, refs(remote)), ['refs/heads/main']);
    assert.equal(git(remote, 'rev-parse', 'main'), localBefore['refs/heads/main']);
    assert.deepEqual(changedRefs(localBefore, refs(root)), ['refs/remotes/origin/main'], 'pushing made no commit');
    assert.deepEqual(changedFiles(before, files(root)), [], 'and wrote no file');
    assert.equal(await h.isDirty(), true);
    assert.equal(await h.editor('requestBody').value(), 'typed but not saved');
    assert.equal(git(remote, 'log', '--all', '-S', 'typed but not saved', '--format=%H'), '');

    // feature was never touched by any of this.
    assert.equal(git(remote, 'rev-parse', 'feature'), remoteBefore['refs/heads/feature']);
    await page.keyboard.press('Escape');
  });

  it('pull keeps an edit that is not saved (it is committed here), puts it after the commits of the remote, and merges nothing', async () => {
    // A teammate changes other requests on main.
    git(teammate, 'pull', '-q');
    writeJson(teammate, '.request/users/get.json', request('get', '/echo/users/from-teammate'));
    writeJson(teammate, '.request/from-teammate.json', request('from-teammate', '/echo/teammate'));
    commitAll(teammate, 'teammate: change get, add a request');
    git(teammate, 'push', '-q');
    const remoteBefore = refs(remote);
    assert.equal(await h.editor('requestBody').value(), 'typed but not saved');

    await openMenu();
    await page.click('#gitMenu .git-fetch');
    await waitForNotification(/Fetched/);
    await h.settle(300);
    await page.click(`${row('main')} .git-pull`);
    await waitForNotification(/Committed 1 changed file, then pulled main\./);
    await h.settle(600);
    await page.keyboard.press('Escape');

    assert.deepEqual(changedRefs(remoteBefore, refs(remote)), [], 'pulling sends nothing');
    assert.equal(git(root, 'rev-list', '--merges', '--count', '--all'), '0');
    assert.deepEqual(git(root, 'log', '--format=%s', '-2', 'main').split('\n'), ['Fer: changes on main before pulling', 'teammate: change get, add a request']);
    assert.equal(git(root, 'show', '--name-status', '--format=', 'main'), 'M\t.request/users/list.json');
    assert.equal(h.readJson('.request/users/list.json').request.body, 'typed but not saved');
    assert.equal(h.readJson('.request/users/get.json').request.url, '{{baseUrl}}/echo/users/from-teammate');
    assert.ok((await treeNames()).includes('from-teammate'));
    assert.equal(await h.editor('requestBody').value(), 'typed but not saved', 'the editor shows the same as the file');
    assert.equal(await h.isDirty(), false);
    assert.equal(status(), '');
  });

  it('a pull that clashes changes nothing: the files, the editor and the remote stay as they were', async () => {
    // The teammate and this computer change the same line of the same request.
    git(teammate, 'pull', '-q', '--rebase');
    writeJson(teammate, '.request/users/get.json', request('get', '/echo/users/teammate-again'));
    commitAll(teammate, 'teammate: change get again');
    git(teammate, 'push', '-q');
    await open('get');
    await h.editor('requestUrl').set('{{baseUrl}}/echo/users/mine');
    await h.save();
    commitAll(root, 'mine: change get');
    const mainBefore = git(root, 'rev-parse', 'main');
    const remoteBefore = refs(remote);
    const before = files(root);

    await openMenu();
    await page.click(`${row('main')} .git-pull`);
    await waitForNotification(/was not pulled: .*change the same lines in \.request\/users\/get\.json/);
    assert.equal(await page.$eval('#notificationPanel', node => node.classList.contains('notification-error')), true);
    await h.settle(500);
    await page.keyboard.press('Escape');

    assert.equal(git(root, 'rev-parse', 'main'), mainBefore);
    assert.equal(currentBranch(), 'main');
    assert.deepEqual(changedRefs(remoteBefore, refs(remote)), []);
    assert.deepEqual(changedFiles(before, files(root)), []);
    assert.equal(status(), '');
    assert.equal(fs.existsSync(path.join(root, '.git', 'rebase-merge')), false);
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/echo/users/mine');
    assert.equal(await branchButton(), 'main');
    // Everything still works afterwards.
    await switchTo('feature');
    await switchTo('main');
    assert.equal(status(), '');
  });

  it('after all of this the repository is sound and nothing of one branch is in another', async () => {
    assert.equal(git(root, 'fsck', '--no-dangling', '--no-progress'), '');
    assert.equal(git(root, 'rev-list', '--merges', '--count', '--all'), '0');
    const names = branch => git(root, 'ls-tree', '-r', '--name-only', branch).split('\n');
    assert.ok(!names('feature').some(file => /scripted|brand-new|env-writer-renamed|from-teammate|slow|prod\.json/.test(file)), 'feature has nothing of main');
    assert.ok(!names('main').includes('.request/only-on-feature.json'), 'main has nothing of feature');
    assert.equal(git(root, 'rev-parse', 'feature'), git(remote, 'rev-parse', 'feature'), 'feature was only visited, never changed');
    assert.equal(git(root, 'stash', 'list'), '');
    assert.equal(fs.existsSync(path.join(root, '.git', 'info', 'exclude')) ? /Added by Fer/.test(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8')) : false, false, 'no file needed protecting here');
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});
