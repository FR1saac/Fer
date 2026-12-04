import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { RequestStudioController } from './RequestStudioController';
import { REQUEST_ROOT } from './types';

const OPEN_COMMAND = 'fer.requestStudio.open';

/** There is at most one Fer panel; opening it again just brings it to the front. */
let currentPanel: vscode.WebviewPanel | undefined;

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand(OPEN_COMMAND, () => openPanel(context)),
    { dispose: () => currentPanel?.dispose() }
  );

  const openOnStartup = vscode.workspace.getConfiguration('fer').get<boolean>('openOnStartup', true);
  if (openOnStartup) {
    const folder = (vscode.workspace.workspaceFolders ?? []).find(hasRequestFolder);
    if (folder) {
      createPanel(context, folder);
    }
  }
}

export function deactivate() {
  currentPanel?.dispose();
}

async function openPanel(context: vscode.ExtensionContext) {
  if (currentPanel) {
    currentPanel.reveal();
    return;
  }

  const folder = await pickWorkspaceFolder();
  if (folder && !currentPanel) {
    createPanel(context, folder);
  }
}

function createPanel(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder) {
  const panel = vscode.window.createWebviewPanel(
    'requestStudio',
    'Fer',
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      // Ctrl+F searches inside the panel.
      enableFindWidget: true,
      // Keep unsaved edits and responses alive while the tab is in the background.
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
    }
  );
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'icon.png');

  const controller = new RequestStudioController(context, panel, folder);
  currentPanel = panel;
  panel.onDidDispose(() => {
    controller.dispose();
    if (currentPanel === panel) {
      currentPanel = undefined;
    }
  });
}

function hasRequestFolder(folder: vscode.WorkspaceFolder): boolean {
  return folder.uri.scheme === 'file' && fs.existsSync(path.join(folder.uri.fsPath, REQUEST_ROOT));
}

async function pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');

  if (!folders.length) {
    const selection = await vscode.window.showWarningMessage(
      'Fer requires an opened folder or workspace. Open a folder and try again.',
      'Open Folder'
    );
    if (selection === 'Open Folder') {
      await vscode.commands.executeCommand('vscode.openFolder');
    }
    return undefined;
  }

  if (folders.length === 1) {
    return folders[0];
  }

  // Multi-root workspace: prefer the only folder that already has requests, otherwise ask.
  const withRequests = folders.filter(hasRequestFolder);
  if (withRequests.length === 1) {
    return withRequests[0];
  }
  return vscode.window.showWorkspaceFolderPick({ placeHolder: 'Which folder should Fer use?' });
}
