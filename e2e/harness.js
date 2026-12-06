// End-to-end harness for the Fer panel.
//
// Runs the real extension host code (out/) against a fake `vscode` module and
// serves the real webview (media/) to a real browser through Playwright, with
// messages bridged both ways. Nothing here needs VS Code to be running.
//
// Requires Microsoft Edge or Google Chrome to be installed (no browser download).
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const zlib = require('zlib');
const Module = require('module');
const { chromium } = require('playwright-core');

const REPO = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, '.shots');

// ---------------------------------------------------------------- fake vscode
class FakeUri {
  constructor(fsPath, url) { this.fsPath = fsPath; this.scheme = 'file'; this.url = url; }
  static file(fsPath) { return new FakeUri(fsPath); }
  static joinPath(base, ...segments) { return new FakeUri(path.join(base.fsPath, ...segments)); }
  toString() { return this.url || 'file:///' + this.fsPath.replace(/\\/g, '/'); }
}

function createFakeVscode(env) {
  const disposable = () => ({ dispose() {} });
  return {
    Uri: FakeUri,
    ViewColumn: { One: 1, Beside: -2 },
    InputBoxValidationSeverity: { Info: 1, Warning: 2, Error: 3 },
    RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
    workspace: {
      workspaceFolders: [env.folder],
      getConfiguration: section => ({ get: (key, fallback) => (env.config[`${section}.${key}`] ?? fallback) }),
      onDidChangeConfiguration: disposable,
      createFileSystemWatcher: () => {
        const watcher = {
          handlers: [],
          onDidChange(handler) { watcher.handlers.push(handler); return disposable(); },
          onDidCreate(handler) { watcher.handlers.push(handler); return disposable(); },
          onDidDelete(handler) { watcher.handlers.push(handler); return disposable(); },
          dispose() {}
        };
        env.watchers.push(watcher);
        return watcher;
      },
      fs: {
        delete: async uri => {
          env.trashed.push(uri.fsPath);
          await fs.promises.rm(uri.fsPath, { recursive: true, force: true });
        }
      },
      openTextDocument: async uri => { env.openedDocuments.push(uri.fsPath); return { uri }; }
    },
    window: {
      // Answers come from env.inputAnswers; validateInput is honoured like the real input box.
      showInputBox: async options => {
        const answer = env.inputAnswers.shift();
        const entry = { prompt: options.prompt, value: options.value, answer };
        env.inputLog.push(entry);
        if (answer === undefined) return undefined;
        if (options.validateInput) {
          entry.validation = await options.validateInput(answer);
          if (typeof entry.validation === 'string' || (entry.validation && entry.validation.severity === 3)) return undefined;
        }
        return answer;
      },
      showWarningMessage: async message => {
        env.warnings.push(message);
        return env.confirmAnswers.length ? env.confirmAnswers.shift() : 'Delete';
      },
      showTextDocument: async () => undefined,
      // The folder picker answers with the next path of env.openDialogAnswers (or is cancelled).
      showOpenDialog: async () => {
        const answer = env.openDialogAnswers.shift();
        return answer ? [FakeUri.file(answer)] : undefined;
      },
      showWorkspaceFolderPick: async () => env.folder
    },
    commands: { registerCommand: disposable, executeCommand: async () => undefined }
  };
}

// ---------------------------------------------------------------- API server
function startApiServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'http://x');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (status, value, headers = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify(value));
      };
      // /echo and anything below it (e.g. /echo/users/7) answers with what was received.
      if (url.pathname === '/echo' || url.pathname.startsWith('/echo/')) {
        return json(200, { method: req.method, url: req.url, headers: req.headers, body });
      }
      switch (url.pathname) {
        case '/users': return json(200, { users: [{ id: 1, name: 'Ada', tags: ['admin', 'dev'] }, { id: 2, name: 'Linus', tags: [] }], total: 2 }, { 'X-Request-Id': 'abc-123', 'Set-Cookie': ['a=1; Path=/', 'b=2; Path=/'] });
        case '/login': return json(200, { token: 'tok_' + Math.random().toString(36).slice(2, 10) }, { 'Set-Cookie': 'session=abc; Path=/' });
        case '/me': return json(String(req.headers.cookie || '').includes('session=abc') ? 200 : 401, { cookie: req.headers.cookie || null, authorization: req.headers.authorization || null });
        case '/missing': return json(404, { error: 'not found' });
        case '/boom': return json(500, { error: 'kaboom' });
        case '/empty': res.writeHead(204); return res.end();
        case '/slow': setTimeout(() => json(200, { slow: true }), 4000); return undefined;
        case '/redirect': res.writeHead(302, { Location: '/echo?redirected=1' }); return res.end();
        case '/gzip': res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }); return res.end(zlib.gzipSync(JSON.stringify({ compressed: true })));
        case '/html': res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<h1>Hello {{name}}</h1><script>alert(1)</script>');
        case '/big': return json(200, { items: Array.from({ length: 30000 }, (_, i) => ({ id: i, text: 'row ' + i })) });
        default: return json(404, { error: 'unknown path' });
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port })));
}

// ------------------------------------------------------------- static server
function startStaticServer(getHtml) {
  const types = { '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(getHtml());
    }
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    const filePath = path.join(REPO, decodeURIComponent(url.pathname));
    if (!filePath.startsWith(REPO) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(filePath)] || 'application/octet-stream' });
    return fs.createReadStream(filePath).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

async function launchBrowser() {
  const errors = [];
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (error) {
      errors.push(`${channel}: ${String(error.message).split('\n')[0]}`);
    }
  }
  throw new Error(`The e2e tests need Microsoft Edge or Google Chrome.\n${errors.join('\n')}`);
}

// VS Code does not let a webview handle undo/redo/copy/cut/paste keys itself:
// it cancels the key press and runs the matching command in the frame a moment
// later. This reproduces that, so the editors are tested the way they really run.
function emulateVsCodeKeyHandling() {
  // VS Code listens on the window (not in the capture phase) and forwards every
  // key press it sees to its own keybindings - Ctrl + would zoom the whole
  // window, for example. Record what would be forwarded, so tests can check
  // which keys the panel keeps for itself.
  window.__forwardedKeys = [];
  window.addEventListener('keydown', event => {
    window.__forwardedKeys.push(`${event.ctrlKey || event.metaKey ? 'Ctrl+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.key}`);
  });
  window.__forwardedWheels = 0;
  window.addEventListener('wheel', () => {
    window.__forwardedWheels++;
  });

  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    let command = null;
    if (key === 'z') command = event.shiftKey ? 'redo' : 'undo';
    else if (key === 'y') command = 'redo';
    else if (key === 'c') command = 'copy';
    else if (key === 'x') command = 'cut';
    else if (key === 'v') command = 'paste';
    if (!command) return;

    event.preventDefault();
    setTimeout(async () => {
      if (command !== 'paste') {
        document.execCommand(command);
        return;
      }
      // Pages may not run execCommand('paste'); deliver the paste event instead.
      const text = await navigator.clipboard.readText();
      const data = new DataTransfer();
      data.setData('text/plain', text);
      const target = document.activeElement || document.body;
      const handled = !target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      if (!handled) {
        document.execCommand('insertText', false, text);
      }
    }, 0);
  });
}

// ------------------------------------------------------------------- harness
/**
 * options:
 *   workspaceSetup(root, apiPort)  create files before the panel starts
 *   config                         settings, e.g. { 'fer.requestTimeoutMs': 500 }
 *   viewport                       { width, height }
 *   vscodeKeys                     true to emulate VS Code's handling of undo/copy/paste keys
 */
async function createHarness(options = {}) {
  const viewport = options.viewport || { width: 1500, height: 950 };
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'fer-e2e-'));
  const api = await startApiServer();
  if (options.workspaceSetup) options.workspaceSetup(workspace, api.port);

  const env = {
    folder: { uri: FakeUri.file(workspace), name: 'workspace', index: 0 },
    config: options.config || {},
    watchers: [], trashed: [], openedDocuments: [], inputAnswers: [], inputLog: [], warnings: [], confirmAnswers: [], openDialogAnswers: []
  };
  const fakeVscode = createFakeVscode(env);
  const originalLoad = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'vscode' ? fakeVscode : originalLoad.call(this, request, ...rest);
  };

  let html = '';
  const staticServer = await startStaticServer(() => html);
  const origin = `http://127.0.0.1:${staticServer.port}`;

  const hostToWebview = [];
  const webviewToHost = [];
  let messageHandler = null;
  let disposeHandler = null;
  let page = null;

  const panel = {
    webview: {
      cspSource: origin,
      asWebviewUri: uri => new FakeUri(uri.fsPath, origin + '/' + path.relative(REPO, uri.fsPath).replace(/\\/g, '/')),
      onDidReceiveMessage: handler => { messageHandler = handler; return { dispose() {} }; },
      postMessage: async message => {
        hostToWebview.push(message);
        if (page) await page.evaluate(m => window.postMessage(m, '*'), message).catch(() => {});
        return true;
      },
      set html(value) { html = value; },
      get html() { return html; }
    },
    onDidDispose: handler => { disposeHandler = handler; return { dispose() {} }; },
    reveal() {},
    dispose() { if (disposeHandler) disposeHandler(); }
  };

  const workspaceState = new Map();
  const context = {
    extensionUri: FakeUri.file(REPO),
    extensionPath: REPO,
    subscriptions: [],
    extension: { packageJSON: JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')) },
    workspaceState: { get: key => workspaceState.get(key), update: async (key, value) => { workspaceState.set(key, value); } }
  };

  // Load a fresh copy of the extension for every harness, so each one is bound
  // to its own fake `vscode` module.
  const outFolder = path.join(REPO, 'out') + path.sep;
  Object.keys(require.cache).filter(file => file.startsWith(outFolder)).forEach(file => delete require.cache[file]);
  const { RequestStudioController } = require(path.join(REPO, 'out', 'RequestStudioController.js'));
  const controller = new RequestStudioController(context, panel, env.folder);

  const browser = await launchBrowser();
  const browserContext = await browser.newContext({ viewport, deviceScaleFactor: options.deviceScaleFactor || 1 });
  await browserContext.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  page = await browserContext.newPage();

  const consoleMessages = [];
  page.on('console', message => consoleMessages.push(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', error => consoleMessages.push(`[pageerror] ${error.message}`));
  await page.exposeFunction('__ferHostPost', message => {
    webviewToHost.push(message);
    if (messageHandler) messageHandler(message);
  });
  await page.addInitScript(() => {
    let state;
    window.acquireVsCodeApi = () => ({
      postMessage: message => window.__ferHostPost(message),
      getState: () => state,
      setState: value => { state = value; window.__ferState = value; }
    });
    // VS Code's default webview body style.
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = 'body{padding:0 20px;font-size:13px}';
      document.head.prepend(style);
    });
  });
  if (options.vscodeKeys) {
    await page.addInitScript(emulateVsCodeKeyHandling);
  }
  await page.goto(origin + '/');
  await page.waitForFunction(() => document.getElementById('editorPanel')?.textContent !== 'Loading...', null, { timeout: 10000 });

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Waits, and then until the page has drawn two more frames. Things that update on the
  // next frame (the suggestion list, the marks on the tabs) are then really on screen,
  // also when the browser is slow to produce a frame.
  const settle = async (ms = 300) => {
    await sleep(ms);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))).catch(() => {});
  };
  const fireWatchers = () => env.watchers.forEach(watcher => watcher.handlers.forEach(handler => handler()));

  // ---- helpers for the code editors (CodeMirror instances sit right after their <textarea>) ----
  const editor = id => ({
    value: () => page.evaluate(fieldId => document.getElementById(fieldId).nextElementSibling.CodeMirror.getValue(), id),
    set: text => page.evaluate(([fieldId, value]) => document.getElementById(fieldId).nextElementSibling.CodeMirror.setValue(value), [id, text]),
    cursor: () => page.evaluate(fieldId => { const c = document.getElementById(fieldId).nextElementSibling.CodeMirror.getCursor(); return { line: c.line, ch: c.ch }; }, id),
    hasFocus: () => page.evaluate(fieldId => document.getElementById(fieldId).nextElementSibling.CodeMirror.hasFocus(), id),
    /** Focuses the editor and puts the cursor at the end (or at line/ch). */
    focus: async (line, ch) => {
      await page.evaluate(([fieldId, l, c]) => {
        // The editor may be on a tab that is not open.
        window.FerPanel?.revealField(fieldId);
        const cm = document.getElementById(fieldId).nextElementSibling.CodeMirror;
        cm.getWrapperElement().scrollIntoView({ block: 'center' });
        cm.focus();
        if (l === undefined) cm.execCommand('goDocEnd'); else cm.setCursor({ line: l, ch: c ?? 0 });
      }, [id, line, ch]);
    },
    select: (fromLine, fromCh, toLine, toCh) => page.evaluate(([fieldId, a, b, c, d]) => {
      window.FerPanel?.revealField(fieldId);
      const cm = document.getElementById(fieldId).nextElementSibling.CodeMirror;
      cm.focus();
      cm.setSelection({ line: a, ch: b }, { line: c, ch: d });
    }, [id, fromLine, fromCh, toLine, toCh]),
    /** CSS classes of the tokens on a line, e.g. ['cm-property', 'cm-string']. */
    tokenClasses: () => page.evaluate(fieldId => {
      const wrapper = document.getElementById(fieldId).nextElementSibling;
      return Array.from(new Set(Array.from(wrapper.querySelectorAll('.CodeMirror-line span[class]')).flatMap(span => Array.from(span.classList))));
    }, id),
    historySize: () => page.evaluate(fieldId => document.getElementById(fieldId).nextElementSibling.CodeMirror.historySize(), id)
  });

  const hints = () => page.$$eval('.CodeMirror-hints .fer-hint-label', nodes => nodes.map(node => node.textContent)).catch(() => []);
  const hintsOpen = () => page.evaluate(() => !!document.querySelector('.CodeMirror-hints'));
  const isDirty = () => page.evaluate(() => document.getElementById('saveRequestPrimary')?.classList.contains('save-button-dirty') === true);
  const openRequest = async name => {
    await page.click(`.tree-item.request:has(.tree-label:text-is("${name}"))`);
    await page.waitForFunction(expected => document.getElementById('requestName')?.value === expected, name, { timeout: 5000 });
    await settle(150);
  };
  const send = async () => {
    await page.click('#sendRequestPrimary');
    await page.waitForFunction(() => document.querySelector('#sendRequestPrimary')?.textContent === 'Send', null, { timeout: 10000 });
    await settle(200);
  };
  const save = async () => {
    await page.keyboard.press('Control+s');
    await settle(350);
  };
  /** Opens a tab: tab('requestTabs', 'body'), tab('responseTabs', 'tests')... */
  const tab = (tabsId, name) => page.evaluate(([id, tabName]) => window.FerPanel.showTab(id, tabName), [tabsId, name]);
  /** Shows the tab that holds an element, e.g. reveal('beautifyBody'). */
  const reveal = id => page.evaluate(elementId => window.FerPanel.revealField(elementId), id);
  /** What the panel saved with vscode.setState (open tabs, pane sizes...). */
  const webviewState = () => page.evaluate(() => window.__ferState || {});
  const pageErrors = () => consoleMessages.filter(message => message.startsWith('[pageerror]') || message.startsWith('[error]'));

  return {
    page, env, api, workspace, controller, consoleMessages, hostToWebview, webviewToHost, origin,
    sleep, settle, fireWatchers, editor, hints, hintsOpen, isDirty, openRequest, send, save, pageErrors, tab, reveal, webviewState,
    shot: async name => {
      fs.mkdirSync(SHOTS, { recursive: true });
      const file = path.join(SHOTS, `${name}.png`);
      await page.screenshot({ path: file });
      return file;
    },
    writeJson: (relativePath, value) => writeJson(workspace, relativePath, value),
    readJson: relativePath => JSON.parse(fs.readFileSync(path.join(workspace, relativePath), 'utf8')),
    readText: relativePath => fs.readFileSync(path.join(workspace, relativePath), 'utf8'),
    exists: relativePath => fs.existsSync(path.join(workspace, relativePath)),
    /** Creates a request file and opens it, giving every test its own clean editor. */
    freshRequest: async (name, request = {}, scripts = {}) => {
      writeJson(workspace, `.request/${name}.json`, {
        name,
        request: { method: 'GET', url: '{{baseUrl}}/users', headers: {}, body: '', ...request },
        scripts: { pre: '', after: '', ...scripts },
        ignoreSsl: false
      });
      fireWatchers();
      await page.waitForSelector(`.tree-item.request:has(.tree-label:text-is("${name}"))`, { timeout: 5000 });
      await openRequest(name);
    },
    close: async () => {
      controller.dispose();
      await browser.close();
      api.server.close();
      staticServer.server.close();
      Module._load = originalLoad;
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  };
}

function writeJson(root, relativePath, value) {
  const file = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

module.exports = { createHarness, writeJson };
