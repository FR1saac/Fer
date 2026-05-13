const vscode = require('vscode');
const { RequestPanel } = require('../panels/RequestPanel');

function openRequestPanel(context, request) {
    const extensionUri = vscode.Uri.joinPath(context.extensionUri, 'webview');
    RequestPanel.createOrShow(extensionUri, request);
}

module.exports = {
    openRequestPanel
};