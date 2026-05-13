const vscode = require('vscode');
const { RequestsTreeProvider } = require('./providers/RequestsTreeProvider');
const { openRequestPanel } = require('./commands/openRequestPanel');

function activate(context) {
    const requestsTreeProvider = new RequestsTreeProvider();
    vscode.window.registerTreeDataProvider('wepps-http-view', requestsTreeProvider);

    const openPanelCommand = vscode.commands.registerCommand('wepps-http.openRequestPanel', () => {
        openRequestPanel(context);
    });

    vscode.commands.registerCommand('wepps-http.openRequest', (request) => {
        openRequestPanel(context, request);
    });

    context.subscriptions.push(openPanelCommand);
}

function deactivate() {}

module.exports = {
    activate,
    deactivate
};