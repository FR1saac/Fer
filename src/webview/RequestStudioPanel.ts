import * as vscode from 'vscode';
import * as path from 'path';

export class RequestStudioPanel {
  public static currentPanel: RequestStudioPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private disposables: vscode.Disposable[] = [];

  public static createOrShow(extensionUri: vscode.Uri, context: vscode.ExtensionContext) {
    const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;

    if (RequestStudioPanel.currentPanel) {
      RequestStudioPanel.currentPanel.panel.reveal(column);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'requestStudio',
      'Fer',
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.file(path.join(extensionUri.fsPath, 'media'))]
      }
    );

    RequestStudioPanel.currentPanel = new RequestStudioPanel(panel, extensionUri, context);
  }

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, context: vscode.ExtensionContext) {
    this.panel = panel;
    this.extensionUri = extensionUri;

    this.panel.webview.html = this.getHtmlForWebview(this.panel.webview);

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      message => {
        switch (message.command) {
          case 'alert':
            vscode.window.showErrorMessage(message.text);
            break;
        }
      },
      null,
      this.disposables
    );
  }

  public dispose() {
    RequestStudioPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    const asWebviewUri = (webview as any).asWebviewUri;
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
