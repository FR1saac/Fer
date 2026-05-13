const vscode = require('vscode');
const { RequestStorage } = require('../services/RequestStorage');

class RequestsTreeProvider {
    constructor() {
        this._onDidChangeTreeData = new vscode.EventEmitter();
        this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    }

    refresh() {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element) {
        const treeItem = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);

        if (element.isPlaceholder) {
            treeItem.tooltip = 'Open the fer panel to create and send requests.';
            treeItem.description = 'Click to open';
            treeItem.command = {
                command: 'wepps-http.openRequestPanel',
                title: 'Open HTTP Panel'
            };
            treeItem.contextValue = 'placeholder';
        } else {
            treeItem.tooltip = `${element.method} ${element.url}`;
            treeItem.description = element.method;
            treeItem.command = {
                command: 'wepps-http.openRequest',
                title: 'Open Request',
                arguments: [element]
            };
        }

        return treeItem;
    }

    async getChildren(element) {
        if (element) {
            return [];
        }

        const requests = await RequestStorage.loadRequests();

        if (requests.length === 0) {
            return [
                {
                    id: 'placeholder',
                    label: 'Create a new request',
                    method: '',
                    url: '',
                    isPlaceholder: true
                }
            ];
        }

        return requests;
    }
}

module.exports = {
    RequestsTreeProvider
};