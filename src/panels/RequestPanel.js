const vscode = require('vscode');
const { getNonce } = require('../utils/getNonce');
const { RequestStorage } = require('../services/RequestStorage');
const { EnvironmentStorage } = require('../services/EnvironmentStorage');

class RequestPanel {
    static currentPanel = undefined;
    static viewType = 'weppsHttpPanel';

    constructor(panel, extensionUri, request) {
        this._panel = panel;
        this._extensionUri = extensionUri;
        this._request = request;
        this._disposables = [];

        this._update();

        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        this._panel.webview.onDidReceiveMessage(
            async (message) => {
                switch (message.type) {
                    case 'sendRequest':
                        await this._handleSendRequest(message.request);
                        break;
                    case 'loadSavedRequests':
                        await this._postSavedRequests();
                        break;
                }
            },
            null,
            this._disposables
        );
    }

    static createOrShow(extensionUri, request) {
        const column = vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : undefined;

        if (RequestPanel.currentPanel) {
            RequestPanel.currentPanel._panel.reveal(column);
            if (request) {
                RequestPanel.currentPanel._request = request;
                RequestPanel.currentPanel._update();
            }
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            RequestPanel.viewType,
            'fer',
            column || vscode.ViewColumn.One,
            {
                enableScripts: true,
                localResourceRoots: [extensionUri]
            }
        );

        RequestPanel.currentPanel = new RequestPanel(panel, extensionUri, request);
    }

    async _handleSendRequest(requestData) {
        try {
            const { HttpClient } = require('../services/HttpClient');
            const response = await HttpClient.sendRequest(
                requestData.method,
                requestData.url,
                requestData.headers,
                requestData.body
            );
            this._panel.webview.postMessage({
                type: 'response',
                response
            });
        } catch (error) {
            this._panel.webview.postMessage({
                type: 'error',
                error: error.message || String(error)
            });
        }
    }

    dispose() {
        RequestPanel.currentPanel = undefined;
        this._panel.dispose();
        while (this._disposables.length) {
            const x = this._disposables.pop();
            if (x) {
                x.dispose();
            }
        }
    }

    _update() {
        const webview = this._panel.webview;
        this._panel.title = this._request ? `${this._request.method} ${this._request.url}` : 'fer';
        this._panel.webview.html = this._getHtmlForWebview(webview);
        this._postSavedRequests();

        if (this._request) {
            setTimeout(() => {
                webview.postMessage({
                    type: 'loadRequest',
                    request: this._request
                });
            }, 500);
        }
    }

    async _postSavedRequests() {
        try {
            const requests = await RequestStorage.loadRequests();
            const environments = await EnvironmentStorage.loadEnvironments();
            this._panel.webview.postMessage({
                type: 'savedRequests',
                requests
            });
            this._panel.webview.postMessage({
                type: 'savedEnvironments',
                environments
            });
        } catch (error) {
            // ignore post failure
        }
    }

    _getHtmlForWebview(webview) {
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'dist', 'assets', 'index.js'));
        const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'dist', 'assets', 'index.css'));
        const nonce = getNonce();

        return `<!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <link href="${styleUri}" rel="stylesheet">
                <title>fer</title>
            </head>
            <body>
                <div id="root"></div>
                <script nonce="${nonce}">
                    window.addEventListener('error', (event) => {
                        console.error('Webview error: ' + (event.message || 'Unknown error'));
                    });
                    window.addEventListener('unhandledrejection', (event) => {
                        console.error('Unhandled rejection: ' + (event.reason?.toString() || 'Unknown reason'));
                    });
                </script>
                <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
            </body>
            </html>`;
    }
}

module.exports = {
    RequestPanel
};