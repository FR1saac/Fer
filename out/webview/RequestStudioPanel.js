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
exports.RequestStudioPanel = void 0;
const vscode = __importStar(require("vscode"));
const path = __importStar(require("path"));
class RequestStudioPanel {
    static createOrShow(extensionUri, context) {
        const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;
        if (RequestStudioPanel.currentPanel) {
            RequestStudioPanel.currentPanel.panel.reveal(column);
            return;
        }
        const panel = vscode.window.createWebviewPanel('requestStudio', 'Fer', column || vscode.ViewColumn.One, {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.file(path.join(extensionUri.fsPath, 'media'))]
        });
        RequestStudioPanel.currentPanel = new RequestStudioPanel(panel, extensionUri, context);
    }
    constructor(panel, extensionUri, context) {
        this.disposables = [];
        this.panel = panel;
        this.extensionUri = extensionUri;
        this.panel.webview.html = this.getHtmlForWebview(this.panel.webview);
        this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
        this.panel.webview.onDidReceiveMessage(message => {
            switch (message.command) {
                case 'alert':
                    vscode.window.showErrorMessage(message.text);
                    break;
            }
        }, null, this.disposables);
    }
    dispose() {
        RequestStudioPanel.currentPanel = undefined;
        this.panel.dispose();
        while (this.disposables.length) {
            const disposable = this.disposables.pop();
            if (disposable) {
                disposable.dispose();
            }
        }
    }
    getHtmlForWebview(webview) {
        const asWebviewUri = webview.asWebviewUri;
        const styleUri = asWebviewUri
            ? asWebviewUri.call(webview, vscode.Uri.file(path.join(this.extensionUri.fsPath, 'media', 'styles.css')))
            : vscode.Uri.file(path.join(this.extensionUri.fsPath, 'media', 'styles.css'));
        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Fer</title>
  <link href="${styleUri}" rel="stylesheet" />
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-item">Environment ▼</div>
    <button class="toolbar-item">Send</button>
    <label class="toolbar-item"><input type="checkbox" /> Ignore SSL</label>
  </div>
  <div class="layout">
    <div class="sidebar">Request tree</div>
    <div class="main">
      <div class="tabs">Request | Pre Script | Tests | After Script</div>
      <div class="editor">Request editor</div>
    </div>
    <div class="response">Response panel</div>
  </div>
</body>
</html>`;
    }
}
exports.RequestStudioPanel = RequestStudioPanel;
//# sourceMappingURL=RequestStudioPanel.js.map