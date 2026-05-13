const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { HttpRequest } = require('../models/HttpRequest');

class RequestStorage {
    static getRequestsDir() {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            throw new Error('No workspace folder found');
        }
        return path.join(workspaceFolder.uri.fsPath, '.requests');
    }

    static loadRequests() {
        return new Promise((resolve) => {
            try {
                const dir = this.getRequestsDir();
                if (!fs.existsSync(dir)) {
                    resolve([]);
                    return;
                }

                const requests = [];
                const folders = {};

                const walkDir = (currentDir, currentPath = '') => {
                    const items = fs.readdirSync(currentDir);

                    for (const item of items) {
                        const itemPath = path.join(currentDir, item);
                        const relativePath = path.join(currentPath, item);
                        const stat = fs.statSync(itemPath);

                        if (stat.isDirectory()) {
                            folders[relativePath] = [];
                            walkDir(itemPath, relativePath);
                        } else if (item.endsWith('.json') && item !== 'requests.json') {
                            try {
                                const data = fs.readFileSync(itemPath, 'utf8');
                                const req = JSON.parse(data);
                                const folderPath = currentPath.replace(/\\/g, '/');
                                const request = new HttpRequest(
                                    req.id || item.replace('.json', ''),
                                    req.label || item.replace('.json', ''),
                                    req.method,
                                    req.url,
                                    req.headers || {},
                                    req.body || ''
                                );
                                request.folder = folderPath;
                                request.fileName = item;

                                if (folderPath) {
                                    if (!folders[folderPath]) {
                                        folders[folderPath] = [];
                                    }
                                    folders[folderPath].push(request);
                                } else {
                                    requests.push(request);
                                }
                            } catch (err) {
                                // Skip malformed files
                            }
                        }
                    }
                };

                walkDir(dir);

                // Flatten folder structure into requests array
                const allRequests = [...requests];
                for (const folderRequests of Object.values(folders)) {
                    allRequests.push(...folderRequests);
                }

                resolve(allRequests);
            } catch (error) {
                resolve([]);
            }
        });
    }
}

module.exports = {
    RequestStorage
};