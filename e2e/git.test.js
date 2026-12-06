// Tests for the branch list in the top bar: switching branches, pull and push.
//
// The workspace is a real git repository whose "remote" is a bare repository in a
// temp folder, so nothing here talks to a server.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHarness, writeJson } = require('./harness');

const request = (name, url) => ({
  name,
  request: { method: 'GET', url: `{{baseUrl}}${url}`, headers: {}, body: '' },
  scripts: { pre: '', after: '' },
  ignoreSsl: false
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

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

describe('git: the branch list', () => {
  let h;
  let page;
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-e2e-git-'));
  const remote = path.join(outside, 'remote.git');
  const teammate = path.join(outside, 'teammate');
  const otherRepo = path.join(outside, 'other-project');

  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        git(outside, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
        git(root, 'init', '-q', '-b', 'main');
        identify(root);
        git(root, 'remote', 'add', 'origin', remote);

        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        writeJson(root, '.request/users.json', request('users', '/users'));
        commitAll(root, 'first requests');
        git(root, 'push', '-q', '-u', 'origin', 'main');

        git(root, 'checkout', '-q', '-b', 'feature');
        writeJson(root, '.request/only-on-feature.json', request('only-on-feature', '/echo/feature'));
        commitAll(root, 'a request for the feature');
        git(root, 'push', '-q', '-u', 'origin', 'feature');

        git(root, 'checkout', '-q', 'main');
        git(root, 'branch', 'local-only');

        git(outside, 'clone', '-q', '-c', 'core.autocrlf=false', remote, 'teammate');
        identify(teammate);

        fs.mkdirSync(otherRepo);
        git(otherRepo, 'init', '-q', '-b', 'trunk');
        identify(otherRepo);
        fs.writeFileSync(path.join(otherRepo, 'readme.txt'), 'another project');
        commitAll(otherRepo, 'start');
      }
    });
    page = h.page;
  });
  after(async () => {
    await h.close();
    fs.rmSync(outside, { recursive: true, force: true });
  });

  const branchButton = () => page.textContent('#gitBranchButton');
  const waitForBranch = name => page.waitForFunction(expected => document.getElementById('gitBranchButton')?.textContent === expected, name, { timeout: 8000 });
  const row = name => `#gitMenu .git-row[data-branch="${name}"]`;
  const treeNames = () => page.$$eval('.tree-item.request .tree-label', nodes => nodes.map(node => node.textContent));
  const notification = () => page.textContent('#notificationPanel');
  const waitForNotification = pattern => page.waitForFunction(source => new RegExp(source).test(document.getElementById('notificationPanel')?.textContent || ''), pattern.source, { timeout: 15000 });
  const menuOpen = () => page.evaluate(() => !document.getElementById('gitMenu').classList.contains('hidden'));
  const openMenu = async () => {
    if (!(await menuOpen())) {
      await page.click('#gitBranchButton');
    }
    await page.waitForSelector('#gitMenu .git-row', { timeout: 5000 });
    await h.settle(250);
  };
  // What a row shows: [is current, pull count, push count, pull disabled, push disabled]
  const rowFacts = name => page.$eval(row(name), node => [
    node.classList.contains('git-row-current'),
    node.querySelector('.git-pull .git-action-count')?.textContent || '',
    node.querySelector('.git-push .git-action-count')?.textContent || '',
    node.querySelector('.git-pull')?.disabled,
    node.querySelector('.git-push')?.disabled
  ]);

  it('the top bar shows the current branch, next to the environment', async () => {
    await waitForBranch('main');
    assert.match(await page.getAttribute('#gitBranchButton', 'title'), /Branch of the repository/);
    const [branch, environment] = await Promise.all([page.locator('#gitBranchButton').boundingBox(), page.locator('#environmentSelector').boundingBox()]);
    assert.ok(Math.abs(branch.y - environment.y) <= 2 && branch.x < environment.x, 'the branch sits left of the environment, on the same line');
    assert.ok(environment.x - (branch.x + branch.width) < 160);
  });

  it('the list has every branch, each with a pull and a push button', async () => {
    await openMenu();
    assert.deepEqual(await page.$$eval('#gitMenu .git-row', rows => rows.map(node => node.dataset.branch)), ['feature', 'local-only', 'main']);
    assert.equal(await page.textContent('#gitMenu .git-repository'), path.basename(h.workspace));
    assert.deepEqual(await rowFacts('main'), [true, '', '', false, false]);
    assert.deepEqual(await rowFacts('feature'), [false, '', '', false, false]);
    assert.deepEqual(await rowFacts('local-only'), [false, '', '', true, false], 'a branch that is not on the remote cannot be pulled, but it can be pushed');
    assert.equal(await page.locator('#gitMenu .git-pull').count(), 3);
    assert.equal(await page.locator('#gitMenu .git-push').count(), 3);
    assert.match(await page.getAttribute(`${row('feature')} .git-pull`, 'title'), /^Pull feature/);
    assert.match(await page.getAttribute(`${row('feature')} .git-push`, 'title'), /^Push feature/);

    await page.keyboard.press('Escape');
    assert.equal(await menuOpen(), false, 'Escape closes the list');
    await openMenu();
    await page.click('#requestTree');
    assert.equal(await menuOpen(), false, 'so does a click somewhere else');
  });

  it('clicking a branch switches to it and shows its requests', async () => {
    assert.deepEqual(await treeNames(), ['users']);
    await openMenu();
    await page.click(`${row('feature')} .git-branch`);
    await waitForBranch('feature');
    await h.settle(400);

    assert.equal(await menuOpen(), false);
    assert.equal(git(h.workspace, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature');
    assert.deepEqual(await treeNames(), ['only-on-feature', 'users']);
    assert.match(await notification(), /Switched to feature\./);

    await openMenu();
    assert.equal((await rowFacts('feature'))[0], true);
    assert.equal((await rowFacts('main'))[0], false);
    await page.click(`${row('main')} .git-branch`);
    await waitForBranch('main');
    await h.settle(400);
    assert.deepEqual(await treeNames(), ['users'], 'the request of the other branch is gone again');
  });

  it('unsaved edits are saved before the branch is switched', async () => {
    await h.openRequest('users');
    await h.editor('requestUrl').set('{{baseUrl}}/users?edited=1');
    assert.equal(await h.isDirty(), true);

    await openMenu();
    await page.click(`${row('feature')} .git-branch`);
    await waitForBranch('feature');
    await h.settle(400);
    // The edit was saved and committed on the branch it was made on.
    assert.match(await notification(), /Committed 1 changed file on main, then switched to feature\./);
    assert.match(git(h.workspace, 'show', 'main:.request/users.json'), /users\?edited=1/);
    assert.equal(git(h.workspace, 'status', '--porcelain'), '');
    assert.equal(h.readJson('.request/users.json').request.url, '{{baseUrl}}/users', 'this branch has its own version');
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/users');
    assert.equal(await h.isDirty(), false);

    await openMenu();
    await page.click(`${row('main')} .git-branch`);
    await waitForBranch('main');
    await h.settle(400);
    assert.equal(await h.editor('requestUrl').value(), '{{baseUrl}}/users?edited=1', 'the edit is back with its branch');
  });

  it('changes that are not committed never stop a switch: they are committed first', async () => {
    // The same file is changed on "feature" and, not committed, here. Git alone would refuse.
    git(h.workspace, 'checkout', '-q', 'feature');
    writeJson(h.workspace, '.request/users.json', request('users', '/users?from=feature'));
    commitAll(h.workspace, 'change users on feature');
    git(h.workspace, 'checkout', '-q', 'main');
    writeJson(h.workspace, '.request/users.json', request('users', '/users?not=committed'));
    writeJson(h.workspace, '.request/brand-new.json', request('brand-new', '/echo/new'));
    h.fireWatchers();
    await h.settle(500);

    await openMenu();
    await page.click(`${row('feature')} .git-branch`);
    await waitForBranch('feature');
    await h.settle(400);
    assert.match(await notification(), /Committed 2 changed files on main, then switched to feature\./);
    assert.equal(await page.$eval('#notificationPanel', node => node.classList.contains('notification-error')), false);
    assert.equal(git(h.workspace, 'log', '-1', '--format=%s', 'main'), 'Fer: changes on main before switching to feature');
    assert.equal(h.readJson('.request/users.json').request.url, '{{baseUrl}}/users?from=feature');
    assert.ok(!(await treeNames()).includes('brand-new'), 'the new request stayed on main');

    await openMenu();
    await page.click(`${row('main')} .git-branch`);
    await waitForBranch('main');
    await h.settle(400);
    assert.match(await notification(), /^Switched to main\.$/, 'nothing to commit this time');
    assert.equal(h.readJson('.request/users.json').request.url, '{{baseUrl}}/users?not=committed');
    assert.ok((await treeNames()).includes('brand-new'));
  });

  it('push sends the commits of a branch; the count next to it says how many', async () => {
    writeJson(h.workspace, '.request/new-here.json', request('new-here', '/echo/new'));
    commitAll(h.workspace, 'a new request');
    await openMenu();
    assert.deepEqual(await rowFacts('main'), [true, '', '3', false, false], 'this commit and the two Fer made when switching');
    assert.deepEqual(await rowFacts('feature'), [false, '', '1', false, false], 'the commit made on feature in the test before');

    await page.click(`${row('main')} .git-push`);
    await waitForNotification(/Pushed main\./);
    await h.settle(300);
    assert.equal(git(remote, 'rev-parse', 'main'), git(h.workspace, 'rev-parse', 'main'));
    assert.equal(await menuOpen(), true, 'the list stays open');
    assert.deepEqual(await rowFacts('main'), [true, '', '', false, false]);

    // A branch that is not checked out, and one that is not on the remote yet.
    await page.click(`${row('feature')} .git-push`);
    await waitForNotification(/Pushed feature\./);
    assert.equal(git(remote, 'rev-parse', 'feature'), git(h.workspace, 'rev-parse', 'feature'));
    await page.click(`${row('local-only')} .git-push`);
    await waitForNotification(/Pushed local-only\./);
    await h.settle(300);
    assert.equal(git(remote, 'rev-parse', 'local-only'), git(h.workspace, 'rev-parse', 'local-only'));
    assert.deepEqual(await rowFacts('local-only'), [false, '', '', false, false], 'it can be pulled from now on');
    assert.equal(await branchButton(), 'main');
    await page.keyboard.press('Escape');
  });

  it('fetch shows what is new on the remote, and pull brings it in', async () => {
    git(teammate, 'pull', '-q');
    writeJson(teammate, '.request/from-teammate.json', request('from-teammate', '/echo/teammate'));
    commitAll(teammate, 'a request from a teammate');
    git(teammate, 'push', '-q');
    git(teammate, 'checkout', '-q', '-b', 'teammate-branch');
    writeJson(teammate, '.request/wip.json', request('wip', '/echo/wip'));
    commitAll(teammate, 'work in progress');
    git(teammate, 'push', '-q', '-u', 'origin', 'teammate-branch');

    await openMenu();
    assert.equal((await rowFacts('main'))[1], '', 'not known yet');
    await page.click('#gitMenu .git-fetch');
    await waitForNotification(/Fetched/);
    await h.settle(300);
    assert.deepEqual(await rowFacts('main'), [true, '1', '', false, false]);
    assert.equal(await page.textContent(`${row('teammate-branch')} .git-branch-tag`), 'remote');
    assert.equal(await page.locator(`${row('teammate-branch')} .git-action`).count(), 0, 'a branch that is not here yet has nothing to pull or push');

    assert.ok(!(await treeNames()).includes('from-teammate'));
    await page.click(`${row('main')} .git-pull`);
    await waitForNotification(/Pulled main\./);
    await h.settle(500);
    assert.ok((await treeNames()).includes('from-teammate'), 'the pulled request shows up in the list');
    assert.deepEqual(await rowFacts('main'), [true, '', '', false, false]);

    // Switching to the teammate's branch creates it here.
    await page.click(`${row('teammate-branch')} .git-branch`);
    await waitForBranch('teammate-branch');
    await h.settle(400);
    assert.ok((await treeNames()).includes('wip'));
    await openMenu();
    assert.equal(await page.locator(`${row('teammate-branch')} .git-branch-tag`).count(), 0);
    assert.equal(await page.locator(`${row('teammate-branch')} .git-action`).count(), 2);
    await page.click(`${row('main')} .git-branch`);
    await waitForBranch('main');
    await h.settle(300);
  });

  it('a branch switched outside of Fer shows up', async () => {
    git(h.workspace, 'checkout', '-q', 'feature');
    h.fireWatchers();
    await waitForBranch('feature');
    git(h.workspace, 'checkout', '-q', 'main');
    h.fireWatchers();
    await waitForBranch('main');
  });

  it('Fer can be assigned to another repository, and back', async () => {
    await openMenu();
    assert.equal(await page.locator('#gitMenu .tree-context-item:has-text("Use This Workspace")').count(), 0);

    // Not a repository: refused.
    const plain = fs.mkdtempSync(path.join(outside, 'plain-'));
    h.env.openDialogAnswers.push(plain);
    await page.click('#gitMenu .tree-context-item:has-text("Choose Repository")');
    await waitForNotification(/is not in a git repository/);
    assert.equal(await branchButton(), 'main');

    h.env.openDialogAnswers.push(otherRepo);
    await openMenu();
    await page.click('#gitMenu .tree-context-item:has-text("Choose Repository")');
    await waitForBranch('trunk');
    assert.match(await notification(), /now uses the repository "other-project"/);
    await openMenu();
    assert.equal(await page.textContent('#gitMenu .git-repository'), 'other-project');
    assert.deepEqual(await rowFacts('trunk'), [true, '', '', true, true], 'no remote: nothing to pull from or push to');
    assert.equal(await page.locator('#gitMenu .git-fetch').count(), 0);

    await page.click('#gitMenu .tree-context-item:has-text("Use This Workspace")');
    await waitForBranch('main');
    await openMenu();
    assert.equal(await page.textContent('#gitMenu .git-repository'), path.basename(h.workspace));
    await page.keyboard.press('Escape');
  });

  it('a narrow panel keeps the branch and the environment in the bar', async () => {
    await page.setViewportSize({ width: 700, height: 700 });
    await h.settle(300);
    const overflow = await page.evaluate(() => {
      const toolbar = document.querySelector('.toolbar');
      const last = document.getElementById('clearCookiesButton').getBoundingClientRect();
      return { scrolls: toolbar.scrollWidth > toolbar.clientWidth + 1, lastRight: last.right, width: window.innerWidth };
    });
    assert.equal(overflow.scrolls, false);
    assert.ok(overflow.lastRight <= overflow.width, 'the last button is still on screen');
    await openMenu();
    const menu = await page.locator('#gitMenu').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= 700);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1500, height: 950 });
    await h.settle(300);
  });

  it('no errors in the page', () => {
    assert.deepEqual(h.pageErrors(), []);
  });
});

describe('git: a folder that is not a repository', () => {
  let h;
  before(async () => {
    h = await createHarness({
      workspaceSetup: (root, port) => {
        writeJson(root, '.environments/dev.json', { values: { baseUrl: `http://127.0.0.1:${port}` } });
        writeJson(root, '.request/users.json', request('users', '/users'));
      }
    });
  });
  after(async () => {
    await h.close();
  });

  it('says so, and offers to choose a repository', async () => {
    const page = h.page;
    await page.waitForFunction(() => document.getElementById('gitBranchButton')?.textContent === 'No repository', null, { timeout: 8000 });
    await page.click('#gitBranchButton');
    await h.settle(250);
    assert.match(await page.textContent('#gitMenu .git-repository'), /not in a git repository/);
    assert.equal(await page.locator('#gitMenu .git-row').count(), 0);
    assert.equal(await page.locator('#gitMenu .tree-context-item:has-text("Choose Repository")').count(), 1);
    assert.deepEqual(h.pageErrors(), []);
  });
});
