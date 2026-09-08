import * as vscode from 'vscode';
import * as path from 'path';
import { FileSystemService } from './services/FileSystemService';
import { EnvironmentService } from './services/EnvironmentService';
import { RequestService } from './services/RequestService';
import { ScriptEngine, ScriptExecutionError } from './services/ScriptEngine';
import { StateManager } from './services/StateManager';
import { WebviewSerializer } from './services/WebviewSerializer';
import { RequestFile } from './types';

const STORAGE_KEY_ENV = 'fer.requestStudio.activeEnvironmentId';

export class RequestStudioController {
  private fileSystemService: FileSystemService;
  private environmentService: EnvironmentService;
  private requestService: RequestService;
  private scriptEngine = new ScriptEngine();
  private stateManager = new StateManager();
  private requestWatcher: vscode.FileSystemWatcher | undefined;
  private environmentWatcher: vscode.FileSystemWatcher | undefined;
  private requestStatuses: Record<string, 'success' | 'warning' | 'error'> = {};

  constructor(private context: vscode.ExtensionContext, private panel: vscode.WebviewPanel) {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0].uri;
    if (!workspaceRoot) {
      throw new Error('Workspace root not found');
    }

    this.fileSystemService = new FileSystemService(workspaceRoot);
    this.environmentService = new EnvironmentService();
    this.requestService = new RequestService(this.environmentService);
    this.applyNetworkSettings();

    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('http') || event.affectsConfiguration('fer')) {
        this.applyNetworkSettings();
      }
    }, null, this.context.subscriptions);

    const storedEnvironment = this.context.workspaceState.get<string | undefined>(STORAGE_KEY_ENV);
    if (storedEnvironment) {
      this.stateManager.setActiveEnvironment(storedEnvironment);
    }

    this.panel.webview.html = WebviewSerializer.createHtml(this.panel.webview, vscode.Uri.file(context.extensionPath));
    this.panel.onDidDispose(() => this.dispose(), null, this.context.subscriptions);
    this.setupListeners();
    this.loadInitialData();
    this.setupFileWatchers(workspaceRoot);
  }

  private dispose() {
    this.requestWatcher?.dispose();
    this.environmentWatcher?.dispose();
  }

  private applyNetworkSettings() {
    const httpConfig = vscode.workspace.getConfiguration('http');
    const proxy = httpConfig.get<string>('proxy');
    this.requestService.setProxyOverride(proxy && proxy.trim() ? proxy.trim() : undefined);

    const timeoutMs = vscode.workspace.getConfiguration('fer').get<number>('requestTimeoutMs');
    this.requestService.setTimeoutMs(timeoutMs);
  }

  private setupListeners() {
    this.panel.webview.onDidReceiveMessage(async message => {
      switch (message.command) {
        case 'ready':
          this.refreshState();
          break;
        case 'openRequest':
          await this.openRequest(message.payload);
          break;
        case 'openRequestWithAutosave':
          await this.openRequestWithAutosave(message.payload);
          break;
        case 'createRequest':
          await this.createRequest();
          break;
        case 'createRequestInFolder':
          await this.createRequest(message.payload);
          break;
        case 'createFolder':
          await this.createFolder();
          break;
        case 'createFolderInFolder':
          await this.createFolder(message.payload);
          break;
        case 'deleteFolder':
          await this.deleteFolder(message.payload);
          break;
        case 'duplicateRequest':
          await this.duplicateRequest();
          break;
        case 'duplicateRequestAtPath':
          await this.duplicateRequestAtPath(message.payload);
          break;
        case 'renameRequest':
          await this.renameRequest();
          break;
        case 'renameRequestAtPath':
          await this.renameRequestAtPath(message.payload);
          break;
        case 'renameFolderAtPath':
          await this.renameFolderAtPath(message.payload);
          break;
        case 'openRequestFile':
          await this.openRequestFile();
          break;
        case 'createEnvironment':
          await this.createEnvironment();
          break;
        case 'refreshRequests':
          await this.loadInitialData();
          break;
        case 'deleteRequest':
          await this.deleteRequest();
          break;
        case 'deleteRequestAtPath':
          await this.deleteRequestAtPath(message.payload);
          break;
        case 'sendRequest':
          await this.sendActiveRequest();
          break;
        case 'sendRequestWithAutosave':
          await this.sendRequestWithAutosave(message.payload);
          break;
        case 'moveRequestToFolder':
          await this.moveRequestToFolder(message.payload);
          break;
        case 'moveFolderToFolder':
          await this.moveFolderToFolder(message.payload);
          break;
        case 'reorderItem':
          await this.reorderItem(message.payload);
          break;
        case 'setEnvironment':
          this.stateManager.setActiveEnvironment(message.payload);
          this.environmentService.setActiveEnvironment(message.payload);
          this.environmentService.clearRuntimeValues();
          this.context.workspaceState.update(STORAGE_KEY_ENV, message.payload);
          this.refreshState();
          break;
        case 'selectFolder':
          this.stateManager.setTargetFolderPath(message.payload || '.request');
          this.refreshState();
          break;
        case 'saveRequest':
          await this.saveRequest(message.payload.relativePath, message.payload.requestFile);
          break;
      }
    });

    vscode.workspace.onDidSaveTextDocument(document => {
      if (this.isManagedWorkspaceFile(document.uri)) {
        this.loadInitialData();
      }
    }, null, this.context.subscriptions);

    vscode.workspace.onDidChangeTextDocument(event => {
      if (this.isManagedWorkspaceFile(event.document.uri)) {
        this.loadInitialData();
      }
    }, null, this.context.subscriptions);
  }

  private isManagedWorkspaceFile(uri: vscode.Uri): boolean {
    const normalized = uri.fsPath.replace(/\\/g, '/');
    return normalized.includes('/.request/') || normalized.includes('/.environments/');
  }

  private setupFileWatchers(root: vscode.Uri) {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      return;
    }

    const requestPattern = new vscode.RelativePattern(workspaceFolder, '.request/**');
    const environmentPattern = new vscode.RelativePattern(workspaceFolder, '.environments/**');

    this.requestWatcher = vscode.workspace.createFileSystemWatcher(requestPattern);
    this.environmentWatcher = vscode.workspace.createFileSystemWatcher(environmentPattern);

    [this.requestWatcher, this.environmentWatcher].forEach(watcher => {
      watcher.onDidChange(() => this.loadInitialData(), this, this.context.subscriptions);
      watcher.onDidCreate(() => this.loadInitialData(), this, this.context.subscriptions);
      watcher.onDidDelete(() => this.loadInitialData(), this, this.context.subscriptions);
      this.context.subscriptions.push(watcher);
    });
  }

  private async loadInitialData() {
    const [requestTree, environments] = await Promise.all([
      this.fileSystemService.readRequestTree(),
      this.fileSystemService.readEnvironments()
    ]);

    this.stateManager.setRequestTree(requestTree);
    this.stateManager.setEnvironments(environments);
    this.environmentService.setEnvironments(environments);

    let activeEnvironmentId = this.stateManager.getState().activeEnvironmentId;
    const activeExists = !!activeEnvironmentId && environments.some(env => env.id === activeEnvironmentId);
    if (!activeExists) {
      activeEnvironmentId = environments[0]?.id;
      if (activeEnvironmentId) {
        this.stateManager.setActiveEnvironment(activeEnvironmentId);
        this.context.workspaceState.update(STORAGE_KEY_ENV, activeEnvironmentId);
      }
    }

    this.environmentService.setActiveEnvironment(activeEnvironmentId);

    const activeRequestPath = this.stateManager.getState().activeRequestPath;
    if (activeRequestPath) {
      try {
        await this.openRequest(activeRequestPath);
        return;
      } catch {
        // If request no longer exists, continue to refresh state without active request.
      }
    }

    this.refreshState();
  }

  private async openRequest(relativePath: string) {
    const requestFile = await this.fileSystemService.readRequestFile(relativePath);
    requestFile.relativePath = relativePath;
    this.stateManager.setActiveRequestPath(relativePath);
    this.stateManager.setActiveRequest(requestFile);
    this.stateManager.setTargetFolderPath(relativePath.split('/').slice(0, -1).join('/') || '.request');
    this.refreshState();
  }

  private async saveRequest(relativePath: string, requestFile: RequestFile) {
    const name = requestFile.name?.trim();
    if (!name) {
      this.panel.webview.postMessage({ command: 'validationErrors', payload: ['Request name is required.'] });
      return;
    }

    const sanitizedName = this.sanitizeRequestName(requestFile.name);
    const fallbackPath = this.stateManager.getState().activeRequestPath || `.request/${sanitizedName}.json`;
    const nextRelativePath = this.buildRequestPath(relativePath || fallbackPath, sanitizedName);

    if (nextRelativePath !== relativePath && await this.fileSystemService.requestPathExists(nextRelativePath)) {
      this.panel.webview.postMessage({ command: 'validationErrors', payload: [`A request named "${sanitizedName}" already exists in this folder.`] });
      return;
    }

    requestFile.name = sanitizedName;
    requestFile.relativePath = nextRelativePath;
    await this.fileSystemService.writeRequestFile(nextRelativePath, requestFile);
    if (nextRelativePath !== relativePath) {
      await this.fileSystemService.deleteRequestFile(relativePath);
      this.stateManager.setActiveRequestPath(nextRelativePath);
    }
    this.stateManager.setActiveRequest(requestFile);

    if (nextRelativePath !== relativePath) {
      const requestTree = await this.fileSystemService.readRequestTree();
      this.stateManager.setRequestTree(requestTree);
    }

    this.refreshState();
  }

  private async createRequest(requestFolderOverride?: string) {
    const requestFolder = this.normalizeRequestFolder(requestFolderOverride || this.stateManager.getState().targetFolderPath || '.request');
    const enteredName = await vscode.window.showInputBox({ prompt: 'Request file name', placeHolder: 'get-users', ignoreFocusOut: true });
    if (!enteredName || !enteredName.trim()) {
      return;
    }

    const baseName = this.sanitizeRequestName(enteredName);
    const relativePath = `${requestFolder}/${baseName}.json`;
    if (await this.fileSystemService.requestPathExists(relativePath)) {
      this.panel.webview.postMessage({ command: 'validationErrors', payload: [`A request named "${baseName}" already exists in this folder.`] });
      return;
    }

    const newRequest: RequestFile = {
      name: baseName,
      request: {
        method: 'GET',
        url: '',
        headers: {
          'Content-Type': 'application/json'
        },
        body: ''
      },
      scripts: {
        pre: '',
        after: ''
      },
      ignoreSsl: false
    };

    await this.fileSystemService.createRequestFile(relativePath, newRequest);
    this.panel.webview.postMessage({ command: 'notification', payload: 'New request created.' });
    await this.loadInitialData();
    await this.openRequest(relativePath);
  }

  private async duplicateRequest() {
    const activeRequest = this.stateManager.getState().activeRequest;
    const activeRequestPath = this.stateManager.getState().activeRequestPath;
    if (!activeRequest || !activeRequestPath) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'Select a request to duplicate.' });
      return;
    }

    const directory = activeRequestPath.split('/').slice(0, -1).join('/') || '.request';
    const sourceName = activeRequestPath.split('/').pop()?.replace(/\.json$/i, '') || 'request';
    const baseName = `${sourceName}-copy-${Date.now()}`;
    const relativePath = `${directory}/${baseName}.json`;
    const duplicateRequest: RequestFile = {
      ...activeRequest,
      name: baseName,
      request: {
        ...activeRequest.request,
        headers: typeof activeRequest.request.headers === 'object' && activeRequest.request.headers !== null && !Array.isArray(activeRequest.request.headers)
          ? { ...activeRequest.request.headers }
          : (activeRequest.request.headers || '')
      },
      scripts: {
        pre: activeRequest.scripts?.pre ?? '',
        after: activeRequest.scripts?.after ?? ''
      }
    };

    await this.fileSystemService.createRequestFile(relativePath, duplicateRequest);
    this.panel.webview.postMessage({ command: 'notification', payload: 'Request duplicated.' });
    await this.loadInitialData();
    await this.openRequest(relativePath);
  }

  private async createFolder(parentFolderOverride?: string) {
    const selectedParent = this.normalizeRequestFolder(parentFolderOverride || this.stateManager.getState().targetFolderPath || '.request');

    const enteredName = await vscode.window.showInputBox({ prompt: 'Folder name', placeHolder: 'auth', ignoreFocusOut: true });
    if (!enteredName || !enteredName.trim()) {
      return;
    }

    const folderName = enteredName.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    const relativePath = `${selectedParent}/${folderName}`;
    await this.fileSystemService.createRequestFolder(relativePath);
    this.stateManager.setTargetFolderPath(relativePath);
    this.panel.webview.postMessage({ command: 'notification', payload: 'Folder created.' });
    await this.loadInitialData();
  }

  private async deleteFolder(relativePath: string) {
    if (!relativePath || relativePath === '.request') {
      this.panel.webview.postMessage({ command: 'notification', payload: 'Select a folder to delete.' });
      return;
    }

    const folderName = relativePath.split('/').pop() || relativePath;
    const confirmation = await vscode.window.showWarningMessage(
      `Delete folder "${folderName}" and all its contents?`,
      { modal: true },
      'Delete'
    );
    if (confirmation !== 'Delete') {
      return;
    }

    const activeRequestPath = this.stateManager.getState().activeRequestPath;
    await this.fileSystemService.deleteRequestFolder(relativePath);
    if (activeRequestPath?.startsWith(`${relativePath}/`)) {
      this.stateManager.setActiveRequestPath('');
      this.stateManager.setActiveRequest(undefined as any);
    }
    this.stateManager.setTargetFolderPath('.request');
    this.panel.webview.postMessage({ command: 'notification', payload: 'Folder deleted.' });
    await this.loadInitialData();
    await this.openFirstAvailableRequest();
  }

  private async renameRequest() {
    const activeRequestPath = this.stateManager.getState().activeRequestPath;
    const activeRequest = this.stateManager.getState().activeRequest;
    if (!activeRequestPath) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'Select a request to rename.' });
      return;
    }

    const currentName = activeRequestPath.split('/').pop()?.replace(/\.json$/i, '') ?? 'request';
    const newName = await vscode.window.showInputBox({ prompt: 'New request name', value: currentName, ignoreFocusOut: true });
    if (!newName || !newName.trim()) {
      return;
    }

    if (!activeRequest) {
      return;
    }

    const sanitized = this.sanitizeRequestName(newName);
    const newPath = this.buildRequestPath(activeRequestPath, sanitized);

    if (newPath === activeRequestPath) {
      return;
    }

    if (await this.fileSystemService.requestPathExists(newPath)) {
      this.panel.webview.postMessage({ command: 'validationErrors', payload: [`A request named "${sanitized}" already exists in this folder.`] });
      return;
    }

    const updatedRequest: RequestFile = {
      ...activeRequest,
      name: sanitized,
      relativePath: newPath
    };

    await this.fileSystemService.writeRequestFile(newPath, updatedRequest);
    await this.fileSystemService.deleteRequestFile(activeRequestPath);
    this.stateManager.setActiveRequestPath(newPath);
    this.stateManager.setActiveRequest(updatedRequest);
    this.panel.webview.postMessage({ command: 'notification', payload: 'Request renamed.' });
    await this.loadInitialData();
  }

  private async openRequestFile() {
    const activeRequestPath = this.stateManager.getState().activeRequestPath;
    if (!activeRequestPath) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'No active request selected.' });
      return;
    }

    const uri = vscode.Uri.file(vscode.workspace.workspaceFolders?.[0].uri.fsPath + '/' + activeRequestPath);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: false });
  }

  private async createEnvironment() {
    const envName = await vscode.window.showInputBox({ prompt: 'Environment name', placeHolder: 'local', ignoreFocusOut: true });
    if (!envName || !envName.trim()) {
      return;
    }

    const safeName = envName.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    const duplicate = this.stateManager.getState().environments.some(env => env.id === safeName);
    if (duplicate) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'Environment already exists.' });
      return;
    }

    const relativePath = `.environments/${safeName}.json`;
    await this.fileSystemService.createEnvironmentFile(relativePath, { values: {} });
    this.panel.webview.postMessage({ command: 'notification', payload: 'Environment created.' });
    await this.loadInitialData();
  }

  private async deleteRequest() {
    const activeRequestPath = this.stateManager.getState().activeRequestPath;
    if (!activeRequestPath) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'No active request to delete.' });
      return;
    }

    const requestName = activeRequestPath.split('/').pop()?.replace(/\.json$/i, '') || activeRequestPath;
    const confirmation = await vscode.window.showWarningMessage(
      `Delete request "${requestName}"?`,
      { modal: true },
      'Delete'
    );
    if (confirmation !== 'Delete') {
      return;
    }

    await this.fileSystemService.deleteRequestFile(activeRequestPath);
    this.stateManager.setActiveRequestPath('');
    this.stateManager.setActiveRequest(undefined as any);
    this.panel.webview.postMessage({ command: 'notification', payload: 'Request deleted.' });
    await this.loadInitialData();
    await this.openFirstAvailableRequest();
  }

  private async deleteRequestAtPath(relativePath: string) {
    if (!relativePath) {
      return;
    }

    const requestName = relativePath.split('/').pop()?.replace(/\.json$/i, '') || relativePath;
    const confirmation = await vscode.window.showWarningMessage(
      `Delete request "${requestName}"?`,
      { modal: true },
      'Delete'
    );
    if (confirmation !== 'Delete') {
      return;
    }

    await this.fileSystemService.deleteRequestFile(relativePath);
    if (this.stateManager.getState().activeRequestPath === relativePath) {
      this.stateManager.setActiveRequestPath('');
      this.stateManager.setActiveRequest(undefined as any);
    }
    this.panel.webview.postMessage({ command: 'notification', payload: 'Request deleted.' });
    await this.loadInitialData();
    await this.openFirstAvailableRequest();
  }

  private async duplicateRequestAtPath(relativePath: string) {
    if (!relativePath) {
      return;
    }

    const requestFile = await this.fileSystemService.readRequestFile(relativePath);
    const directory = relativePath.split('/').slice(0, -1).join('/') || '.request';
    const sourceName = relativePath.split('/').pop()?.replace(/\.json$/i, '') || 'request';
    const baseName = `${sourceName}-copy-${Date.now()}`;
    const targetPath = `${directory}/${baseName}.json`;

    const duplicate: RequestFile = {
      ...requestFile,
      name: baseName,
      relativePath: targetPath,
      request: {
        ...requestFile.request,
        headers: typeof requestFile.request.headers === 'object' && requestFile.request.headers !== null && !Array.isArray(requestFile.request.headers)
          ? { ...requestFile.request.headers }
          : (requestFile.request.headers || '')
      },
      scripts: {
        pre: requestFile.scripts?.pre ?? '',
        after: requestFile.scripts?.after ?? ''
      }
    };

    await this.fileSystemService.createRequestFile(targetPath, duplicate);
    this.panel.webview.postMessage({ command: 'notification', payload: 'Request duplicated.' });
    await this.loadInitialData();
    await this.openRequest(targetPath);
  }

  private async renameRequestAtPath(relativePath: string) {
    if (!relativePath) {
      return;
    }

    const request = await this.fileSystemService.readRequestFile(relativePath);
    const currentName = relativePath.split('/').pop()?.replace(/\.json$/i, '') ?? 'request';
    const newName = await vscode.window.showInputBox({ prompt: 'New request name', value: currentName, ignoreFocusOut: true });
    if (!newName || !newName.trim()) {
      return;
    }

    const sanitized = this.sanitizeRequestName(newName);
    const newPath = this.buildRequestPath(relativePath, sanitized);
    if (newPath === relativePath) {
      return;
    }

    if (await this.fileSystemService.requestPathExists(newPath)) {
      this.panel.webview.postMessage({ command: 'validationErrors', payload: [`A request named "${sanitized}" already exists in this folder.`] });
      return;
    }

    await this.fileSystemService.writeRequestFile(newPath, {
      ...request,
      name: sanitized,
      relativePath: newPath
    });
    await this.fileSystemService.deleteRequestFile(relativePath);

    if (this.stateManager.getState().activeRequestPath === relativePath) {
      this.stateManager.setActiveRequestPath(newPath);
    }

    this.panel.webview.postMessage({ command: 'notification', payload: 'Request renamed.' });
    await this.loadInitialData();
    if (this.stateManager.getState().activeRequestPath === newPath) {
      await this.openRequest(newPath);
    }
  }

  private async renameFolderAtPath(relativePath: string) {
    if (!relativePath || relativePath === '.request') {
      return;
    }

    const currentName = relativePath.split('/').pop() || 'folder';
    const newName = await vscode.window.showInputBox({ prompt: 'New folder name', value: currentName, ignoreFocusOut: true });
    if (!newName || !newName.trim()) {
      return;
    }

    const sanitized = newName.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    const parent = relativePath.split('/').slice(0, -1).join('/') || '.request';
    const newPath = `${parent}/${sanitized}`;
    if (newPath === relativePath) {
      return;
    }

    if (await this.fileSystemService.requestPathExists(newPath)) {
      this.panel.webview.postMessage({ command: 'notification', payload: `A folder named "${sanitized}" already exists.` });
      return;
    }

    await this.fileSystemService.renameRequestFolder(relativePath, newPath);

    const activePath = this.stateManager.getState().activeRequestPath;
    if (activePath?.startsWith(`${relativePath}/`)) {
      const movedActivePath = `${newPath}${activePath.slice(relativePath.length)}`;
      this.stateManager.setActiveRequestPath(movedActivePath);
    }
    if (this.stateManager.getState().targetFolderPath?.startsWith(relativePath)) {
      this.stateManager.setTargetFolderPath(newPath);
    }

    this.panel.webview.postMessage({ command: 'notification', payload: 'Folder renamed.' });
    await this.loadInitialData();
    const updatedActivePath = this.stateManager.getState().activeRequestPath;
    if (updatedActivePath) {
      await this.openRequest(updatedActivePath);
    }
  }

  private async moveRequestToFolder(payload: { requestPath?: string; targetFolderPath?: string }) {
    const requestPath = payload?.requestPath;
    const targetFolderPath = this.normalizeRequestFolder(payload?.targetFolderPath || '.request');
    if (!requestPath) {
      return;
    }

    const currentFolder = requestPath.split('/').slice(0, -1).join('/') || '.request';
    if (currentFolder === targetFolderPath) {
      return;
    }

    const destination = `${targetFolderPath}/${requestPath.split('/').pop()}`;
    if (await this.fileSystemService.requestPathExists(destination)) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'A request with the same name already exists in target folder.' });
      return;
    }

    const movedPath = await this.fileSystemService.moveRequestFile(requestPath, targetFolderPath);
    if (this.stateManager.getState().activeRequestPath === requestPath) {
      this.stateManager.setActiveRequestPath(movedPath);
    }

    this.panel.webview.postMessage({ command: 'notification', payload: 'Request moved.' });
    await this.loadInitialData();
    if (this.stateManager.getState().activeRequestPath === movedPath) {
      await this.openRequest(movedPath);
    }
  }

  private async moveFolderToFolder(payload: { folderPath?: string; targetFolderPath?: string }) {
    const folderPath = payload?.folderPath;
    const targetFolderPath = this.normalizeRequestFolder(payload?.targetFolderPath || '.request');
    if (!folderPath || folderPath === '.request') {
      return;
    }

    if (targetFolderPath === folderPath || targetFolderPath.startsWith(`${folderPath}/`)) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'Cannot move a folder into itself.' });
      return;
    }

    const destination = `${targetFolderPath}/${folderPath.split('/').pop()}`;
    if (await this.fileSystemService.requestPathExists(destination)) {
      this.panel.webview.postMessage({ command: 'notification', payload: 'A folder with the same name already exists in target folder.' });
      return;
    }

    const movedFolderPath = await this.fileSystemService.moveRequestFolder(folderPath, targetFolderPath);

    const activePath = this.stateManager.getState().activeRequestPath;
    if (activePath?.startsWith(`${folderPath}/`)) {
      const movedActivePath = `${movedFolderPath}${activePath.slice(folderPath.length)}`;
      this.stateManager.setActiveRequestPath(movedActivePath);
    }

    const targetFolder = this.stateManager.getState().targetFolderPath;
    if (targetFolder?.startsWith(folderPath)) {
      this.stateManager.setTargetFolderPath(`${movedFolderPath}${targetFolder.slice(folderPath.length)}`);
    }

    this.panel.webview.postMessage({ command: 'notification', payload: 'Folder moved.' });
    await this.loadInitialData();

    const nextActivePath = this.stateManager.getState().activeRequestPath;
    if (nextActivePath) {
      await this.openRequest(nextActivePath);
    }
  }

  private async reorderItem(payload: { itemPath?: string; itemType?: 'request' | 'folder'; targetParentPath?: string; orderedNames?: string[] }) {
    const itemPath = payload?.itemPath;
    const itemType = payload?.itemType;
    const orderedNames = payload?.orderedNames;
    if (!itemPath || !itemType || !Array.isArray(orderedNames)) {
      return;
    }

    const targetParentPath = this.normalizeRequestFolder(payload?.targetParentPath || '.request');
    const currentParent = itemPath.split('/').slice(0, -1).join('/') || '.request';

    if (currentParent !== targetParentPath) {
      const itemName = itemPath.split('/').pop() || '';
      const destination = `${targetParentPath}/${itemName}`;

      if (itemType === 'folder' && (targetParentPath === itemPath || targetParentPath.startsWith(`${itemPath}/`))) {
        this.panel.webview.postMessage({ command: 'notification', payload: 'Cannot move a folder into itself.' });
        return;
      }

      if (await this.fileSystemService.requestPathExists(destination)) {
        this.panel.webview.postMessage({ command: 'notification', payload: 'An item with the same name already exists in target folder.' });
        return;
      }

      const activeRequestPath = this.stateManager.getState().activeRequestPath;
      if (itemType === 'request') {
        const movedPath = await this.fileSystemService.moveRequestFile(itemPath, targetParentPath);
        if (activeRequestPath === itemPath) {
          this.stateManager.setActiveRequestPath(movedPath);
        }
      } else {
        const movedFolderPath = await this.fileSystemService.moveRequestFolder(itemPath, targetParentPath);
        if (activeRequestPath?.startsWith(`${itemPath}/`)) {
          this.stateManager.setActiveRequestPath(`${movedFolderPath}${activeRequestPath.slice(itemPath.length)}`);
        }
      }
    }

    await this.fileSystemService.reorderChildren(targetParentPath, orderedNames);
    await this.loadInitialData();
  }

  private async openFirstAvailableRequest() {
    const nextPath = this.findFirstRequestPath(this.stateManager.getState().requestTree);
    if (!nextPath) {
      this.stateManager.setActiveRequestPath('');
      this.stateManager.setActiveRequest(undefined as any);
      this.refreshState();
      return;
    }

    await this.openRequest(nextPath);
  }

  private findFirstRequestPath(nodes: import('./types').RequestTreeNode[]): string | undefined {
    for (const node of nodes) {
      if (node.type === 'request') {
        return node.relativePath;
      }
      if (node.children?.length) {
        const fromChild = this.findFirstRequestPath(node.children);
        if (fromChild) {
          return fromChild;
        }
      }
    }
    return undefined;
  }

  private validateRequestFile(requestFile: RequestFile): string[] {
    const errors: string[] = [];
    const name = requestFile.name?.trim();
    const method = requestFile.request.method?.trim().toUpperCase();
    const url = requestFile.request.url?.trim();

    if (!name) {
      errors.push('Request name is required.');
    }

    const allowedMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
    if (!method) {
      errors.push('Request method is required.');
    } else if (!allowedMethods.includes(method)) {
      errors.push(`Request method must be one of: ${allowedMethods.join(', ')}.`);
    }

    if (!url) {
      errors.push('Request URL is required.');
    } else if (!this.isSafeUrl(url)) {
      errors.push('Request URL is not valid. Use a valid URL or a variable placeholder like {{baseUrl}}.');
    }

    if (typeof requestFile.scripts.pre !== 'string' || typeof requestFile.scripts.after !== 'string') {
      errors.push('Scripts must be text values.');
    }

    return errors;
  }

  private isSafeUrl(url: string): boolean {
    if (url.includes('{{') && url.includes('}}')) {
      return true;
    }
    try {
      new URL(url);
      return true;
    } catch {
      return false;
    }
  }

  private async sendActiveRequest() {
    const activeRequest = this.stateManager.getState().activeRequest;
    const activeEnvironmentId = this.stateManager.getState().activeEnvironmentId;

    if (!activeRequest || !activeEnvironmentId) {
      return;
    }

    const sendValidationErrors = this.validateRequestFile(activeRequest);
    if (sendValidationErrors.length) {
      this.panel.webview.postMessage({
        command: 'response',
        payload: {
          status: 0,
          timeMs: 0,
          size: 0,
          headers: {},
          body: `Cannot send request:\n${sendValidationErrors.join('\n')}`,
          scriptOutput: {
            logs: ['Fix request validation errors before sending.']
          }
        }
      });
      return;
    }

    const runtime = this.environmentService.getAllRuntimeValues();
    const env = this.environmentService.getEnvironment(activeEnvironmentId);
    let environmentChanged = false;

    const requestContext = {
      method: activeRequest.request.method,
      url: activeRequest.request.url,
      headers: typeof activeRequest.request.headers === 'object' && activeRequest.request.headers !== null && !Array.isArray(activeRequest.request.headers)
        ? { ...activeRequest.request.headers }
        : {},
      body: activeRequest.request.body || ''
    };

    const responseContext = {
      status: 0,
      headers: {} as Record<string, string>,
      body: '' as any
    };

    const persistEnvironmentChanges = async () => {
      if (!environmentChanged || !env) {
        return;
      }

      await this.fileSystemService.writeEnvironmentFileById(activeEnvironmentId, env);
      environmentChanged = false;
    };

    const sandboxEnv = {
      get: (key: string) => this.environmentService.getRuntimeValue(key) ?? env?.values[key],
      set: (key: string, value: string) => {
        const normalizedValue = String(value);
        this.environmentService.setRuntimeValue(key, normalizedValue);
        if (env) {
          env.values[key] = normalizedValue;
          environmentChanged = true;
        }
      },
      delete: (key: string) => {
        this.environmentService.deleteRuntimeValue(key);
        if (env && Object.prototype.hasOwnProperty.call(env.values, key)) {
          delete env.values[key];
          environmentChanged = true;
        }
      }
    };

    const scriptLogs: string[] = [];

    try {
      const preResult = this.scriptEngine.run(activeRequest.scripts.pre, {
        env: sandboxEnv,
        request: requestContext,
        response: responseContext
      });
      scriptLogs.push(...preResult.logs);
    } catch (error: any) {
      try {
        await persistEnvironmentChanges();
      } catch (persistError: any) {
        scriptLogs.push(`Environment save error: ${persistError?.message ?? String(persistError)}`);
      }

      const knownError = error instanceof ScriptExecutionError ? error : undefined;
      if (knownError?.logs?.length) {
        scriptLogs.push(...knownError.logs);
      }
      scriptLogs.push(`Pre script error: ${error?.message ?? String(error)}`);
      this.panel.webview.postMessage({ command: 'response', payload: {
        status: 0,
        timeMs: 0,
        size: 0,
        headers: {},
        body: `Pre script error: ${error?.message ?? String(error)}`,
        scriptOutput: {
          logs: scriptLogs
        }
      } });
      return;
    }

    activeRequest.request.method = requestContext.method;
    activeRequest.request.url = requestContext.url;
    activeRequest.request.headers = requestContext.headers;
    activeRequest.request.body = requestContext.body;

    let networkResponse;
    try {
      networkResponse = await this.requestService.send(activeRequest, activeEnvironmentId, activeRequest.ignoreSsl === true);
    } catch (error: any) {
      try {
        await persistEnvironmentChanges();
      } catch {
        // Ignore persistence errors on request failure, response already reports network error.
      }
      this.panel.webview.postMessage({ command: 'response', payload: { status: 0, timeMs: 0, size: 0, headers: {}, body: `Request failed: ${error?.message ?? String(error)}` } });
      return;
    }

    responseContext.status = networkResponse.status;
    responseContext.headers = networkResponse.headers;
    responseContext.body = networkResponse.body;

    const status = networkResponse.status >= 200 && networkResponse.status < 300 ? 'success' : networkResponse.status >= 400 && networkResponse.status < 500 ? 'warning' : 'error';
    if (activeRequest.relativePath) {
      this.requestStatuses[activeRequest.relativePath] = status;
    }

    try {
      const afterResult = this.scriptEngine.run(activeRequest.scripts.after, {
        env: sandboxEnv,
        request: requestContext,
        response: responseContext
      });
      scriptLogs.push(...afterResult.logs);
    } catch (error: any) {
      const knownError = error instanceof ScriptExecutionError ? error : undefined;
      if (knownError?.logs?.length) {
        scriptLogs.push(...knownError.logs);
      }
      scriptLogs.push(`After script error: ${error?.message ?? String(error)}`);
    }

    try {
      await persistEnvironmentChanges();
    } catch (persistError: any) {
      scriptLogs.push(`Environment save error: ${persistError?.message ?? String(persistError)}`);
    }

    this.refreshState();
    this.panel.webview.postMessage({ command: 'response', payload: {
      ...networkResponse,
      body: networkResponse.body,
      scriptOutput: {
        logs: scriptLogs
      }
    } });
  }

  private async openRequestWithAutosave(payload: { nextRequestPath: string; currentRequestPath?: string; currentRequestFile?: RequestFile }) {
    if (payload?.currentRequestPath && payload.currentRequestFile) {
      await this.saveRequest(payload.currentRequestPath, payload.currentRequestFile);
    }

    if (payload?.nextRequestPath) {
      await this.openRequest(payload.nextRequestPath);
    }
  }

  private async sendRequestWithAutosave(payload: { currentRequestPath?: string; currentRequestFile?: RequestFile }) {
    if (payload?.currentRequestPath && payload.currentRequestFile) {
      await this.saveRequest(payload.currentRequestPath, payload.currentRequestFile);
    }

    await this.sendActiveRequest();
  }

  private attachRequestStatuses(tree: import('./types').RequestTreeNode[]): import('./types').RequestTreeNode[] {
    return tree.map(node => {
      if (node.type === 'request') {
        return {
          ...node,
          status: node.relativePath && this.requestStatuses[node.relativePath] !== 'success'
            ? this.requestStatuses[node.relativePath]
            : undefined
        };
      }
      return {
        ...node,
        children: node.children ? this.attachRequestStatuses(node.children) : undefined
      };
    });
  }

  private extractVariablesFromRequest(request: RequestFile | undefined) {
    if (!request) {
      return [];
    }

    const text = [request.request.url, JSON.stringify(request.request.headers || {}), request.request.body || ''].join(' ');
    const variableNames = Array.from(new Set(Array.from(text.matchAll(/\{\{([^}]+)\}\}/g), m => m[1])));
    const variables = this.environmentService.listVariables();

    return variableNames.map(name => {
      const variable = variables.find(v => v.name === name);
      return {
        name,
        value: variable?.value ?? 'MISSING',
        source: variable?.source ?? 'Missing'
      };
    });
  }

  private refreshState() {
    const state = this.stateManager.getState();
    const variables = this.extractVariablesFromRequest(state.activeRequest);
    const variableLookup = Object.fromEntries(this.environmentService.listVariables().map(variable => [variable.name, variable.value]));
    this.panel.webview.postMessage({
      command: 'state',
      payload: {
        requestTree: this.attachRequestStatuses(state.requestTree),
        environments: state.environments,
        activeEnvironmentId: state.activeEnvironmentId,
        activeRequestPath: state.activeRequestPath,
        activeRequest: state.activeRequest,
        targetFolderPath: state.targetFolderPath,
        variables,
        variableLookup
      }
    });
  }

  private sanitizeRequestName(name: string): string {
    return name.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  }

  private buildRequestPath(relativePath: string, name: string): string {
    const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const dir = path.posix.dirname(normalized);
    const requestDir = dir === '.' || !dir.startsWith('.request') ? '.request' : dir;
    return `${requestDir}/${name}.json`;
  }

  private normalizeRequestFolder(folderPath: string): string {
    const normalized = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized === '.') {
      return '.request';
    }
    return normalized.startsWith('.request') ? normalized : '.request';
  }
}
