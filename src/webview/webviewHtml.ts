import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';

/** Builds the HTML document for the Fer panel. All behaviour lives in media/main.js. */
export function createWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const mediaUri = (...segments: string[]) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', ...segments));

  const nonce = randomBytes(16).toString('base64');

  // The pictures of media/memes (a small surprise behind the logo).
  let memes: string[] = [];
  try {
    memes = fs.readdirSync(path.join(extensionUri.fsPath, 'media', 'memes'))
      .filter(name => /.(jpe?g|png)$/i.test(name))
      .sort()
      .map(name => mediaUri('memes', name).toString());
  } catch {
    // No such folder: the logo simply does nothing.
  }
  const codeMirror = (file: string) => mediaUri('vendor', 'codemirror', file);

  const styles = [
    codeMirror('codemirror.css'),
    codeMirror('foldgutter.css'),
    codeMirror('show-hint.css'),
    mediaUri('styles.css')
  ];
  const scripts = [
    codeMirror('codemirror.js'),
    codeMirror('javascript.js'),
    codeMirror('foldcode.js'),
    codeMirror('foldgutter.js'),
    codeMirror('brace-fold.js'),
    codeMirror('matchbrackets.js'),
    codeMirror('closebrackets.js'),
    codeMirror('comment.js'),
    codeMirror('searchcursor.js'),
    codeMirror('sublime.js'),
    codeMirror('show-hint.js'),
    codeMirror('placeholder.js'),
    codeMirror('active-line.js'),
    mediaUri('editors.js'),
    mediaUri('main.js')
  ];

  // Scripts only run when they carry this page's nonce. Inline styles are
  // allowed because CodeMirror positions its elements with style attributes.
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource}`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Fer</title>
  ${styles.map(uri => `<link href="${uri}" rel="stylesheet" />`).join('\n  ')}
</head>
<body>
  <header class="toolbar">
    <div class="toolbar-brand" title="Fer">
      <svg class="brand-mark" id="brandMark" data-memes="${memes.join('|').replace(/"/g, '&quot;')}" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="1" y="1" width="22" height="22" rx="6.5" fill="#3f5f7f" />
        <path d="M8.25 17.25V7.25h7.5M8.25 12h5.5" fill="none" stroke="#f6f1e3" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span class="brand-name">FER</span>
    </div>
    <div class="toolbar-spacer"></div>
    <div class="toolbar-group toolbar-group-right">
      <span class="toolbar-caption">Branch</span>
      <span class="select-shell toolbar-select-shell" data-icon="branch">
        <button id="gitBranchButton" class="toolbar-select git-branch-button" type="button" aria-haspopup="menu" aria-expanded="false" disabled></button>
      </span>
      <span class="toolbar-divider" aria-hidden="true"></span>
      <span class="toolbar-caption">Environment</span>
      <span class="select-shell toolbar-select-shell" data-icon="globe">
        <select id="environmentSelector" class="toolbar-select" aria-label="Active environment"></select>
      </span>
      <button id="editEnvironmentButton" class="toolbar-button" type="button" data-icon="edit" title="Open the active environment's JSON file to edit its variables"><span>Edit</span></button>
      <button id="newEnvironmentButton" class="toolbar-button" type="button" data-icon="plus" title="Create a new environment"><span>New</span></button>
      <button id="clearCookiesButton" class="toolbar-button" type="button" data-icon="cookie" title="Forget the cookies servers have set"><span>Clear cookies</span></button>
    </div>
  </header>
  <div id="gitMenu" class="git-menu hidden" role="menu" aria-label="Branches"></div>
  <div class="layout" id="layout">
    <aside class="sidebar" id="sidebar">
      <div class="sidebar-header">
        <div class="sidebar-title">Requests</div>
        <div class="sidebar-actions">
          <button id="newRequestButton" class="icon-button" type="button" data-icon="newRequest" title="New request in the selected folder" aria-label="New request"></button>
          <button id="newFolderButton" class="icon-button" type="button" data-icon="newFolder" title="New folder in the selected folder" aria-label="New folder"></button>
        </div>
      </div>
      <label class="search-box" data-icon="search">
        <input id="requestSearch" class="sidebar-search" type="text" spellcheck="false" autocomplete="off" placeholder="Search requests" aria-label="Search requests" />
      </label>
      <div id="requestTree" class="tree" data-no-results-image="${mediaUri('no-results.jpg')}"></div>
      <div id="treeContextMenu" class="tree-context-menu hidden" role="menu"></div>
      <div class="sidebar-credit">Created by Shalev Isaac</div>
    </aside>
    <div class="splitter splitter-sidebar" id="sidebarSplitter" role="separator" aria-orientation="vertical" title="Drag to resize. Double-click to reset."></div>
    <div class="workarea" id="workarea" data-dock="right">
      <section class="main">
        <div class="editor-errors" id="editorErrorPanel" role="alert"></div>
        <div class="editor" id="editorPanel">Loading...</div>
      </section>
      <div class="splitter splitter-response" id="responseSplitter" role="separator" title="Drag to resize. Double-click to reset."></div>
      <section class="response" id="responseColumn" data-mode="request">
        <div class="send-progress" aria-hidden="true"></div>
        <div class="response-head">
          <span class="pane-title" id="responseTitle">Response</span>
          <span class="response-meta" id="responseMeta"></span>
          <span class="response-head-actions">
            <button id="copyResponseButton" class="icon-button hidden" type="button" data-icon="copy" title="Copy the response body" aria-label="Copy the response body"></button>
            <button id="openResponseFullscreen" class="icon-button hidden" type="button" data-icon="expand" title="Open the response in a larger viewer" aria-label="Open the response in a larger viewer"></button>
            <button id="clearResponseButton" class="icon-button" type="button" data-icon="clear" title="Clear" aria-label="Clear"></button>
            <button id="responseDockButton" class="icon-button" type="button" title="Move the response below the request" aria-label="Move the response"></button>
          </span>
        </div>
        <div class="tabs response-tabs" id="responseTabs" data-panels="responsePanels">
          <button type="button" class="tab" data-tab="body">Body</button>
          <button type="button" class="tab" data-tab="headers">Headers<span class="tab-count hidden" id="responseHeadersCount"></span></button>
          <button type="button" class="tab" data-tab="tests">Tests<span class="tab-count hidden" id="responseTestsCount"></span></button>
          <button type="button" class="tab" data-tab="output">Script Output<span class="tab-count hidden" id="responseOutputCount"></span></button>
        </div>
        <div class="response-panels" id="responsePanels">
          <div class="tab-panel response-body-panel" data-panel="body">
            <div id="responsePanel"></div>
          </div>
          <div class="tab-panel hidden" data-panel="headers">
            <div id="responseHeadersPanel"></div>
          </div>
          <div class="tab-panel hidden" data-panel="tests">
            <div id="testsEmpty" class="pane-empty"></div>
            <div id="testResults" class="test-results hidden">
              <div id="testSummary" class="test-summary"></div>
              <div id="testResultsList" class="test-list"></div>
            </div>
          </div>
          <div class="tab-panel hidden script-output" data-panel="output">
            <div class="response-text-box">
              <div id="scriptOutputPanel"></div>
              <button id="openScriptOutputFullscreen" class="inline-expand-button hidden" type="button" data-icon="expand" title="Open the script output in a larger viewer" aria-label="Open the script output in a larger viewer"></button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
  <div class="notification-panel" id="notificationPanel" role="status"></div>
  <div id="textWorkbench" class="text-workbench hidden" aria-hidden="true">
    <div class="text-workbench-tab">
      <div class="text-workbench-header">
        <div id="textWorkbenchTitle" class="text-workbench-title">Editor</div>
        <div class="text-workbench-actions">
          <span class="text-size-control" role="group" aria-label="Text size">
            <button id="textWorkbenchSmaller" class="sidebar-button text-size-button" type="button" title="Smaller text (Ctrl -)" aria-label="Smaller text">-</button>
            <button id="textWorkbenchZoom" class="sidebar-button text-workbench-zoom" type="button" title="Text size. Click to go back to 100% (Ctrl 0)">100%</button>
            <button id="textWorkbenchBigger" class="sidebar-button text-size-button" type="button" title="Bigger text (Ctrl +)" aria-label="Bigger text">+</button>
          </span>
          <button id="textWorkbenchBeautify" class="sidebar-button hidden" type="button" title="Format the JSON (Shift+Alt+F)">Beautify</button>
          <button id="textWorkbenchClose" class="sidebar-button" type="button" title="Close (Esc)">Close</button>
        </div>
      </div>
      <div id="textWorkbenchStatus" class="field-status hidden" role="status"></div>
      <textarea id="textWorkbenchEditor" class="code-editor text-workbench-editor" spellcheck="false"></textarea>
    </div>
  </div>
  <div id="memeOverlay" class="meme-overlay hidden" aria-hidden="true"><img id="memePicture" alt="" /></div>
  <div id="envVarTooltip" class="env-var-tooltip hidden" aria-hidden="true"></div>
  <div id="treeLabelTooltip" class="tree-label-tooltip hidden" aria-hidden="true"></div>
  ${scripts.map(uri => `<script nonce="${nonce}" src="${uri}"></script>`).join('\n  ')}
</body>
</html>`;
}
