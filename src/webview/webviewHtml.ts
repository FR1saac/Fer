import * as vscode from 'vscode';
import { randomBytes } from 'crypto';

/** Builds the HTML document for the Fer panel. All behaviour lives in media/main.js. */
export function createWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const mediaUri = (...segments: string[]) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', ...segments));

  const nonce = randomBytes(16).toString('base64');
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
  <div class="toolbar">
    <div class="toolbar-brand">FER</div>
    <div class="toolbar-spacer"></div>
    <div class="toolbar-group toolbar-group-right">
      <span class="toolbar-caption">Environment</span>
      <select id="environmentSelector" class="toolbar-select" aria-label="Active environment"></select>
      <button id="editEnvironmentButton" class="toolbar-button" type="button" title="Open the active environment's JSON file to edit its variables">Edit</button>
      <button id="newEnvironmentButton" class="toolbar-button" type="button" title="Create a new environment">New</button>
      <button id="variablesMenuButton" class="toolbar-button" type="button" title="Collection variables, global variables and cookies">More</button>
    </div>
  </div>
  <div class="layout">
    <div class="sidebar">
      <div class="sidebar-header">
        <div class="sidebar-title">Requests</div>
        <div class="sidebar-actions">
          <button id="newRequestButton" class="sidebar-button" type="button" title="New request in the selected folder">+ Request</button>
          <button id="newFolderButton" class="sidebar-button" type="button" title="New folder in the selected folder">+ Folder</button>
        </div>
      </div>
      <input id="requestSearch" class="sidebar-search" type="text" spellcheck="false" autocomplete="off" placeholder="Search requests" aria-label="Search requests" />
      <div id="requestTree" class="tree" data-no-results-image="${mediaUri('no-results.jpg')}"></div>
      <div id="treeContextMenu" class="tree-context-menu hidden"></div>
      <div class="sidebar-credit">Created by Shalev Isaac</div>
    </div>
    <div class="main">
      <div class="notification-panel" id="notificationPanel" role="status"></div>
      <div class="editor-errors" id="editorErrorPanel" role="alert"></div>
      <div class="editor" id="editorPanel">Loading...</div>
    </div>
    <div class="response" id="responseColumn">
      <div class="response-header response-header-with-action">
        <span id="responseTitle">Response</span>
        <span class="response-header-actions">
          <button id="copyResponseButton" class="sidebar-button hidden" type="button" title="Copy the response body">Copy</button>
          <button id="clearResponseButton" class="sidebar-button" type="button">Clear</button>
        </span>
      </div>
      <div class="response-text-box">
        <div id="responsePanel">No response yet.</div>
        <button id="openResponseFullscreen" class="inline-expand-button hidden" type="button" title="Open response in larger editor">⛶</button>
      </div>
      <div id="testResults" class="test-results hidden">
        <div class="response-header response-header-with-action">
          <span>Tests</span>
          <span id="testSummary" class="test-summary"></span>
        </div>
        <div id="testResultsList" class="test-list"></div>
      </div>
      <div class="script-output">
        <div class="response-header">Script Output</div>
        <div class="response-text-box">
          <div id="scriptOutputPanel">No script output yet.</div>
          <button id="openScriptOutputFullscreen" class="inline-expand-button hidden" type="button" title="Open script output in larger editor">⛶</button>
        </div>
      </div>
    </div>
  </div>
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
  <div id="envVarTooltip" class="env-var-tooltip hidden" aria-hidden="true"></div>
  <div id="treeLabelTooltip" class="tree-label-tooltip hidden" aria-hidden="true"></div>
  ${scripts.map(uri => `<script nonce="${nonce}" src="${uri}"></script>`).join('\n  ')}
</body>
</html>`;
}
