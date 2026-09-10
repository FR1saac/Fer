"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebviewSerializer = void 0;
const vscode = __importStar(require("vscode"));
const path = __importStar(require("path"));
class WebviewSerializer {
    static createHtml(webview, extensionUri) {
        const asWebviewUri = webview.asWebviewUri;
        const mediaUri = (...segments) => {
            const fileUri = vscode.Uri.file(path.join(extensionUri.fsPath, 'media', ...segments));
            return asWebviewUri ? asWebviewUri.call(webview, fileUri) : fileUri;
        };
        const styleUri = mediaUri('styles.css');
        const scriptUri = mediaUri('main.js');
        const noResultsImageUri = mediaUri('no-results.jpg');
        const cmDir = 'vendor/codemirror';
        const cmCssUri = mediaUri(cmDir, 'codemirror.css');
        const cmFoldCssUri = mediaUri(cmDir, 'foldgutter.css');
        const cmCoreUri = mediaUri(cmDir, 'codemirror.js');
        const cmJsonModeUri = mediaUri(cmDir, 'javascript.js');
        const cmFoldCodeUri = mediaUri(cmDir, 'foldcode.js');
        const cmFoldGutterUri = mediaUri(cmDir, 'foldgutter.js');
        const cmBraceFoldUri = mediaUri(cmDir, 'brace-fold.js');
        const cmMatchBracketsUri = mediaUri(cmDir, 'matchbrackets.js');
        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Fer</title>
  <link href="${cmCssUri}" rel="stylesheet" />
  <link href="${cmFoldCssUri}" rel="stylesheet" />
  <link href="${styleUri}" rel="stylesheet" />
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-brand">FER</div>
    <div class="toolbar-spacer"></div>
    <div class="toolbar-group toolbar-group-right">
      <span class="toolbar-caption">Environment</span>
      <select id="environmentSelector" class="toolbar-select"></select>
    </div>
  </div>
  <div class="layout">
    <div class="sidebar">
      <div class="sidebar-header">
        <div class="sidebar-title">Requests</div>
      </div>
      <input id="requestSearch" class="sidebar-search" type="text" spellcheck="false" autocomplete="off" aria-label="Search requests" />
      <div id="requestTree" class="tree" data-no-results-image="${noResultsImageUri}"></div>
      <div id="treeContextMenu" class="tree-context-menu hidden"></div>
      <div class="sidebar-credit">Created by Shalev Isaac</div>
    </div>
    <div class="main">
      <div class="notification-panel" id="notificationPanel"></div>
      <div class="editor-errors" id="editorErrorPanel"></div>
      <div class="editor" id="editorPanel">Loading...</div>
    </div>
    <div class="response">
      <div class="response-header response-header-with-action">
        <span>Response</span>
        <button id="clearResponseButton" class="sidebar-button">Clear</button>
      </div>
      <div class="response-text-box">
        <div id="responsePanel">No response yet.</div>
        <button id="openResponseFullscreen" class="inline-expand-button hidden" title="Open response in larger editor">⛶</button>
      </div>
      <div class="script-output">
        <div class="response-header">Script Output</div>
        <div class="response-text-box">
          <div id="scriptOutputPanel">No script output yet.</div>
          <button id="openScriptOutputFullscreen" class="inline-expand-button hidden" title="Open script output in larger editor">⛶</button>
        </div>
      </div>
    </div>
  </div>
  <div id="textWorkbench" class="text-workbench hidden" aria-hidden="true">
    <div class="text-workbench-tab">
      <div class="text-workbench-header">
        <div id="textWorkbenchTitle" class="text-workbench-title">Editor</div>
        <div class="text-workbench-actions">
          <button id="textWorkbenchClose" class="sidebar-button">Close</button>
        </div>
      </div>
      <textarea id="textWorkbenchEditor" class="code-editor text-workbench-editor" spellcheck="false"></textarea>
    </div>
  </div>
  <div id="envVarTooltip" class="env-var-tooltip hidden" aria-hidden="true"></div>
  <div id="treeLabelTooltip" class="tree-label-tooltip hidden" aria-hidden="true"></div>
  <script src="${cmCoreUri}"></script>
  <script src="${cmJsonModeUri}"></script>
  <script src="${cmFoldCodeUri}"></script>
  <script src="${cmFoldGutterUri}"></script>
  <script src="${cmBraceFoldUri}"></script>
  <script src="${cmMatchBracketsUri}"></script>
  <script src="${scriptUri}"></script>
</body>
</html>`;
    }
}
exports.WebviewSerializer = WebviewSerializer;
//# sourceMappingURL=WebviewSerializer.js.map