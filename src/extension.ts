import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { RequestStudioController } from './RequestStudioController';

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand('fer.requestStudio.open', () => {
      if (!vscode.workspace.workspaceFolders?.length) {
        vscode.window.showWarningMessage(
          'Fer requires an opened folder or workspace. Open a folder and try again.',
          'Open Folder'
        ).then(selection => {
          if (selection === 'Open Folder') {
            vscode.commands.executeCommand('vscode.openFolder');
          }
        });
        return;
      }

      const panel = vscode.window.createWebviewPanel(
        'requestStudio',
        'Fer',
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))]
        }
      );
      new RequestStudioController(context, panel);
    })
  );

  if (vscode.workspace.workspaceFolders?.length) {
    const workspaceUri = vscode.workspace.workspaceFolders[0].uri;
    const requestFolder = vscode.Uri.file(path.join(workspaceUri.fsPath, '.request'));
    if (fs.existsSync(requestFolder.fsPath)) {
      const panel = vscode.window.createWebviewPanel(
        'requestStudio',
        'Fer',
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))]
        }
      );
      new RequestStudioController(context, panel);
    }
  }
}

export function deactivate() {}
