const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

class EnvironmentStorage {
  static getWorkspaceDir() {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      throw new Error('No workspace folder found');
    }
    return workspaceFolder.uri.fsPath;
  }

  static getEnvironmentsDir() {
    return path.join(this.getWorkspaceDir(), '.environments');
  }

  static loadEnvironments() {
    return new Promise((resolve) => {
      try {
        const envDir = this.getEnvironmentsDir();
        if (!fs.existsSync(envDir)) {
          resolve([]);
          return;
        }

        const files = fs.readdirSync(envDir);
        const environments = files
          .filter((file) => file.endsWith('.json'))
          .map((file) => {
            try {
              const raw = fs.readFileSync(path.join(envDir, file), 'utf8');
              const parsed = JSON.parse(raw);
              return {
                id: parsed.id || file.replace('.json', ''),
                name: parsed.name || file.replace('.json', ''),
                values: parsed.values || {}
              };
            } catch (error) {
              return null;
            }
          })
          .filter(Boolean);

        resolve(environments);
      } catch (error) {
        resolve([]);
      }
    });
  }
}

module.exports = {
  EnvironmentStorage
};
