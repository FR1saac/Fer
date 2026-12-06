import * as vscode from 'vscode';
import * as path from 'path';
import { CookieJar } from './services/CookieJar';
import { EnvironmentService } from './services/EnvironmentService';
import { FileSystemService, sanitizeFileName } from './services/FileSystemService';
import { FolderRunner } from './services/FolderRunner';
import { GitService } from './services/GitService';
import { FolderScripts, RequestRunner, RunOptions, RunResult } from './services/RequestRunner';
import { RequestService } from './services/RequestService';
import { ScriptEngine, ScriptNetworkSettings } from './services/ScriptEngine';
import { StateManager } from './services/StateManager';
import { listDynamicVariableNames } from './services/variables';
import { createWebviewHtml } from './webview/webviewHtml';
import { ENVIRONMENT_ROOT, FolderPage, FolderRunSummary, GitState, REQUEST_ROOT, RequestFile, RequestStatus, RequestTreeNode, ResponsePayload } from './types';

const STORAGE_KEY_ENV = 'fer.requestStudio.activeEnvironmentId';
const STORAGE_KEY_REQUEST = 'fer.requestStudio.activeRequestPath';
/** The repository the user assigned to Fer, when it is not the one of the workspace folder. */
const STORAGE_KEY_GIT = 'fer.requestStudio.gitRepository';
const DYNAMIC_VARIABLE_NAMES = listDynamicVariableNames();
const RELOAD_DEBOUNCE_MS = 150;

interface WebviewMessage {
  command: string;
  payload?: any;
}

/**
 * Owns one Fer panel: it answers the webview's messages, keeps the panel in
 * sync with the files on disk and runs requests.
 */
export class RequestStudioController implements vscode.Disposable {
  private readonly fileSystemService: FileSystemService;
  private readonly environmentService = new EnvironmentService();
  private readonly requestService = new RequestService();
  private readonly scriptEngine = new ScriptEngine();
  private readonly requestRunner: RequestRunner;
  private readonly folderRunner: FolderRunner;
  private readonly stateManager = new StateManager();
  private readonly gitService: GitService;
  /** The git action that is running (only one runs at a time). */
  private gitBusy: { action: string; branch?: string } | undefined;
  private gitRefreshes = 0;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly requestStatuses = new Map<string, RequestStatus>();
  /** Cookies servers set during this session; sent back like a browser would. */
  private readonly cookieJar = new CookieJar();
  private rememberCookies = true;
  /** Proxy, timeout and user agent, also used by requests that scripts send. */
  private scriptNetwork: ScriptNetworkSettings = {};

  private disposed = false;
  /** File operations run one at a time so they can never interleave. */
  private queue: Promise<unknown> = Promise.resolve();
  private reloadTimer: NodeJS.Timeout | undefined;
  private activeSend: AbortController | undefined;
  private lastEnvironmentErrors = '';
  private initialRequestRestored = false;
  private rememberedRequestPath: string | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly workspaceFolder: vscode.WorkspaceFolder
  ) {
    const workspaceRoot = workspaceFolder.uri.fsPath;
    this.fileSystemService = new FileSystemService(workspaceRoot, async absolutePath => {
      await vscode.workspace.fs.delete(vscode.Uri.file(absolutePath), { recursive: true, useTrash: true });
    });
    this.requestRunner = new RequestRunner(this.environmentService, this.scriptEngine, this.requestService);
    this.folderRunner = new FolderRunner(this.requestRunner);
    this.gitService = new GitService(this.context.workspaceState.get<string | undefined>(STORAGE_KEY_GIT) || workspaceRoot);
    // New files are only committed by Fer when they are its own: requests and environments.
    this.gitService.setOwnFolders([path.join(workspaceRoot, REQUEST_ROOT), path.join(workspaceRoot, ENVIRONMENT_ROOT)]);
    this.requestService.setUserAgent(`Fer/${context.extension.packageJSON.version ?? '0.0.0'}`);
    this.applySettings();

    const storedEnvironment = this.context.workspaceState.get<string | undefined>(STORAGE_KEY_ENV);
    if (storedEnvironment) {
      this.stateManager.setActiveEnvironment(storedEnvironment);
    }

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('http') || event.affectsConfiguration('fer')) {
          this.applySettings();
        }
      }),
      this.panel.webview.onDidReceiveMessage((message: WebviewMessage) => {
        void this.handleMessage(message);
      })
    );
    this.setupFileWatchers();

    this.panel.webview.html = createWebviewHtml(this.panel.webview, context.extensionUri);
  }

  public dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.activeSend?.abort();
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
    }
    this.disposables.forEach(disposable => disposable.dispose());
    this.disposables.length = 0;
  }

  // ------------------------------------------------------------ plumbing --

  private applySettings() {
    const proxy = vscode.workspace.getConfiguration('http').get<string>('proxy');
    this.requestService.setProxyOverride(proxy);

    const ferConfig = vscode.workspace.getConfiguration('fer');
    const requestTimeoutMs = ferConfig.get<number>('requestTimeoutMs');
    this.requestService.setTimeoutMs(requestTimeoutMs);
    this.scriptEngine.setTimeoutMs(ferConfig.get<number>('scriptTimeoutMs'));
    this.gitService.setExecutable(ferConfig.get<string>('gitPath'));
    this.rememberCookies = ferConfig.get<boolean>('rememberCookies', true);
    if (!this.rememberCookies) {
      this.cookieJar.clear();
    }
    this.scriptNetwork = {
      proxy: proxy && proxy.trim() ? proxy.trim() : undefined,
      timeoutMs: requestTimeoutMs,
      userAgent: `Fer/${this.context.extension.packageJSON.version ?? '0.0.0'}`
    };
  }

  private setupFileWatchers() {
    for (const folder of [REQUEST_ROOT, ENVIRONMENT_ROOT]) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(this.workspaceFolder, `${folder}/**`)
      );
      watcher.onDidChange(() => this.scheduleReload(), null, this.disposables);
      watcher.onDidCreate(() => this.scheduleReload(), null, this.disposables);
      watcher.onDidDelete(() => this.scheduleReload(), null, this.disposables);
      this.disposables.push(watcher);
    }
  }

  /** Coalesces bursts of file system events into a single reload. */
  private scheduleReload() {
    if (this.disposed) {
      return;
    }
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
    }
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined;
      this.enqueue(() => this.reload()).catch(error => this.notifyError(error));
    }, RELOAD_DEBOUNCE_MS);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private post(message: WebviewMessage) {
    if (!this.disposed) {
      void this.panel.webview.postMessage(message);
    }
  }

  private notify(message: string) {
    this.post({ command: 'notification', payload: { message, kind: 'info' } });
  }

  private notifyError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    this.post({ command: 'notification', payload: { message, kind: 'error' } });
  }

  private showValidationErrors(errors: string[]) {
    this.post({ command: 'validationErrors', payload: errors });
  }

  private async handleMessage(message: WebviewMessage) {
    if (!message || typeof message.command !== 'string') {
      return;
    }

    try {
      // Cancelling must not wait behind the request that is still in flight,
      // and a send must not block the queue while it waits for the network.
      if (message.command === 'cancelRequest') {
        this.activeSend?.abort();
        return;
      }
      if (message.command === 'sendRequestWithAutosave') {
        await this.sendActiveRequest(message.payload);
        return;
      }
      if (message.command === 'runFolder') {
        await this.runFolder(message.payload);
        return;
      }
      // Talking to a git server can take a while; saving must not wait for it.
      if (message.command === 'gitPull' || message.command === 'gitPush' || message.command === 'gitFetch') {
        await this.runGitNetworkAction(message.command, message.payload);
        return;
      }

      await this.enqueue(() => this.dispatch(message));
    } catch (error) {
      if (message.command === 'sendRequestWithAutosave' || message.command === 'runFolder') {
        // Never leave the panel stuck on "Sending...".
        this.post({ command: 'sendAborted' });
      }
      this.notifyError(error);
    }
  }

  private async dispatch(message: WebviewMessage): Promise<void> {
    const payload = message.payload;
    switch (message.command) {
      case 'ready':
      case 'refreshRequests':
        await this.reload();
        break;
      case 'openRequest':
        await this.openRequest(String(payload ?? ''));
        break;
      case 'openRequestWithAutosave':
        await this.openRequestWithAutosave(payload);
        break;
      case 'saveRequest':
        await this.saveRequest(payload?.relativePath, payload?.requestFile);
        break;
      case 'createRequest':
      case 'createRequestInFolder':
        await this.createRequest(payload);
        break;
      case 'createFolder':
      case 'createFolderInFolder':
        await this.createFolder(payload);
        break;
      case 'duplicateRequestAtPath':
        await this.duplicateRequest(String(payload ?? ''));
        break;
      case 'duplicateFolderAtPath':
        await this.duplicateFolder(String(payload ?? ''));
        break;
      case 'renameRequestAtPath':
        await this.renameRequest(String(payload ?? ''));
        break;
      case 'deleteRequestAtPath':
        await this.deleteRequest(String(payload ?? ''));
        break;
      case 'renameFolderAtPath':
        await this.renameFolder(String(payload ?? ''));
        break;
      case 'deleteFolder':
        await this.deleteFolder(String(payload ?? ''));
        break;
      case 'moveRequestToFolder':
        await this.moveItem(payload?.requestPath, 'request', payload?.targetFolderPath);
        break;
      case 'moveFolderToFolder':
        await this.moveItem(payload?.folderPath, 'folder', payload?.targetFolderPath);
        break;
      case 'reorderItem':
        await this.reorderItem(payload);
        break;
      case 'setEnvironment':
        this.setEnvironment(typeof payload === 'string' ? payload : undefined);
        break;
      case 'createEnvironment':
        await this.createEnvironment();
        break;
      case 'openEnvironmentFile':
        await this.openEnvironmentFile();
        break;
      case 'clearCookies':
        this.cookieJar.clear();
        this.notify('Cookies cleared.');
        break;
      case 'gitRefresh':
        await this.postGitState();
        break;
      case 'gitCheckout':
        await this.checkoutBranch(payload);
        break;
      case 'gitChooseRepository':
        await this.chooseGitRepository();
        break;
      case 'gitUseWorkspaceRepository':
        await this.assignGitRepository(undefined);
        break;
      case 'openFolderPage':
        await this.openFolderPage(payload);
        break;
      case 'saveFolder':
        await this.saveFolder(payload?.folderPath, payload?.scripts);
        break;
      case 'openRequestFile':
        await this.openRequestFile(typeof payload === 'string' ? payload : undefined);
        break;
      case 'selectFolder':
        this.stateManager.setTargetFolderPath(this.normalizeRequestFolder(payload));
        this.refreshState();
        break;
    }
  }

  // --------------------------------------------------------------- state --

  /** Re-reads everything from disk and pushes the result to the webview. */
  private async reload() {
    const [requestTree, environmentResult] = await Promise.all([
      this.fileSystemService.readRequestTree(),
      this.fileSystemService.readEnvironments()
    ]);
    const environments = environmentResult.environments;

    this.stateManager.setRequestTree(requestTree);
    this.stateManager.setEnvironments(environments);
    this.environmentService.setEnvironments(environments);

    // Report broken environment files once, not on every reload.
    const environmentErrors = environmentResult.errors.join('\n');
    if (environmentErrors && environmentErrors !== this.lastEnvironmentErrors) {
      this.notifyError(environmentErrors);
    }
    this.lastEnvironmentErrors = environmentErrors;

    let activeEnvironmentId = this.stateManager.getState().activeEnvironmentId;
    if (!activeEnvironmentId || !environments.some(env => env.id === activeEnvironmentId)) {
      activeEnvironmentId = environments[0]?.id;
      this.stateManager.setActiveEnvironment(activeEnvironmentId);
      void this.context.workspaceState.update(STORAGE_KEY_ENV, activeEnvironmentId);
    }
    this.environmentService.setActiveEnvironment(activeEnvironmentId);

    for (const knownPath of Array.from(this.requestStatuses.keys())) {
      if (!findNode(requestTree, knownPath)) {
        this.requestStatuses.delete(knownPath);
      }
    }

    const targetFolder = this.stateManager.getState().targetFolderPath;
    if (targetFolder !== REQUEST_ROOT && !findNode(requestTree, targetFolder)) {
      this.stateManager.setTargetFolderPath(REQUEST_ROOT);
    }

    // When the panel opens, go back to the request that was open last time
    // (or the first one), so the panel never starts empty.
    if (!this.initialRequestRestored) {
      this.initialRequestRestored = true;
      if (!this.stateManager.getState().activeRequestPath) {
        const remembered = this.context.workspaceState.get<string | undefined>(STORAGE_KEY_REQUEST);
        const rememberedNode = remembered ? findNode(requestTree, remembered) : undefined;
        const initialPath = rememberedNode && rememberedNode.type === 'request' && !rememberedNode.invalid
          ? rememberedNode.relativePath
          : findFirstRequestPath(requestTree);
        if (initialPath) {
          this.stateManager.setActiveRequestPath(initialPath);
          this.stateManager.setTargetFolderPath(parentFolder(initialPath));
        }
      }
    }

    const activeRequestPath = this.stateManager.getState().activeRequestPath;
    if (activeRequestPath) {
      if (!findNode(requestTree, activeRequestPath)) {
        // The file is gone (deleted or renamed outside of Fer).
        this.stateManager.clearActiveRequest();
      } else {
        try {
          const requestFile = await this.fileSystemService.readRequestFile(activeRequestPath);
          this.stateManager.setActiveRequest(activeRequestPath, requestFile);
        } catch {
          // Temporarily unreadable (e.g. half-saved JSON): keep showing the last good copy.
        }
      }
    }

    // An open folder page follows the folder: refresh it, or close it when the folder is gone.
    const activeFolder = this.stateManager.getState().activeFolder;
    if (activeFolder) {
      this.stateManager.setActiveFolder(await this.loadFolderPage(activeFolder.relativePath));
    }

    this.refreshState();
    // Files change when a branch is switched outside of Fer: keep the branch name current.
    void this.postGitState();
  }

  /** Builds what the folder page shows. Returns undefined when the folder does not exist (any more). */
  private async loadFolderPage(folderPath: string): Promise<FolderPage | undefined> {
    const tree = this.stateManager.getState().requestTree;
    const isRoot = folderPath === REQUEST_ROOT;
    const node = isRoot ? undefined : findNode(tree, folderPath);
    if (!isRoot && (!node || node.type !== 'folder')) {
      return undefined;
    }
    const settings = await this.fileSystemService.readFolderSettings(folderPath);
    return {
      name: isRoot ? 'All requests' : path.posix.basename(folderPath),
      relativePath: folderPath,
      scripts: settings.scripts,
      requestCount: listRequestPaths(isRoot ? tree : node?.children ?? []).length
    };
  }

  private refreshState() {
    const state = this.stateManager.getState();
    // While a folder page is open the last request stays the remembered one.
    if (this.initialRequestRestored && !state.activeFolder && state.activeRequestPath !== this.rememberedRequestPath) {
      this.rememberedRequestPath = state.activeRequestPath;
      void this.context.workspaceState.update(STORAGE_KEY_REQUEST, state.activeRequestPath);
    }
    const visibleVariables = this.environmentService.listVariables();
    const variableLookup = Object.fromEntries(visibleVariables.map(variable => [variable.name, variable.value]));
    const variableSources = Object.fromEntries(visibleVariables.map(variable => [variable.name, variable.source]));

    this.post({
      command: 'state',
      payload: {
        requestTree: this.attachRequestStatuses(state.requestTree),
        // Only what the selector needs; variable values travel in variableLookup.
        environments: state.environments.map(env => ({ id: env.id, name: env.name })),
        activeEnvironmentId: state.activeEnvironmentId,
        activeRequestPath: state.activeRequestPath,
        activeRequest: state.activeRequest,
        activeFolder: state.activeFolder,
        targetFolderPath: state.targetFolderPath,
        variableLookup,
        variableSources,
        dynamicVariables: DYNAMIC_VARIABLE_NAMES
      }
    });
  }

  private attachRequestStatuses(tree: RequestTreeNode[]): RequestTreeNode[] {
    return tree.map(node => {
      if (node.type === 'request') {
        return { ...node, status: this.requestStatuses.get(node.relativePath) };
      }
      return { ...node, children: node.children ? this.attachRequestStatuses(node.children) : undefined };
    });
  }

  /** Keeps in-memory references valid after a file or folder moved from oldPath to newPath. */
  private applyPathChange(oldPath: string, newPath: string) {
    const remap = (candidate: string | undefined): string | undefined => {
      if (!candidate) {
        return undefined;
      }
      if (candidate === oldPath) {
        return newPath;
      }
      return candidate.startsWith(`${oldPath}/`) ? `${newPath}${candidate.slice(oldPath.length)}` : undefined;
    };

    const state = this.stateManager.getState();
    const movedActivePath = remap(state.activeRequestPath);
    if (movedActivePath) {
      this.stateManager.setActiveRequestPath(movedActivePath);
    }
    const movedTarget = remap(state.targetFolderPath);
    if (movedTarget) {
      this.stateManager.setTargetFolderPath(movedTarget);
    }
    const movedFolderPage = remap(state.activeFolder?.relativePath);
    if (movedFolderPage && state.activeFolder) {
      // reload() fills in the rest; the path is what identifies the page.
      this.stateManager.setActiveFolder({ ...state.activeFolder, relativePath: movedFolderPage, name: path.posix.basename(movedFolderPage) });
    }

    for (const [knownPath, status] of Array.from(this.requestStatuses.entries())) {
      const moved = remap(knownPath);
      if (moved) {
        this.requestStatuses.delete(knownPath);
        this.requestStatuses.set(moved, status);
      }
    }
  }

  private forgetPath(removedPath: string) {
    const isInside = (candidate: string | undefined) =>
      !!candidate && (candidate === removedPath || candidate.startsWith(`${removedPath}/`));

    const state = this.stateManager.getState();
    if (isInside(state.activeRequestPath)) {
      this.stateManager.clearActiveRequest();
    }
    if (isInside(state.targetFolderPath)) {
      this.stateManager.setTargetFolderPath(REQUEST_ROOT);
    }
    if (isInside(state.activeFolder?.relativePath)) {
      this.stateManager.setActiveFolder(undefined);
    }
    for (const knownPath of Array.from(this.requestStatuses.keys())) {
      if (isInside(knownPath)) {
        this.requestStatuses.delete(knownPath);
      }
    }
  }

  // ------------------------------------------------------------ requests --

  private async openRequest(relativePath: string): Promise<boolean> {
    if (!relativePath) {
      return false;
    }
    let requestFile: RequestFile;
    try {
      requestFile = await this.fileSystemService.readRequestFile(relativePath);
    } catch (error) {
      this.notifyError(error);
      this.refreshState();
      return false;
    }

    this.stateManager.setActiveRequest(relativePath, requestFile);
    this.stateManager.setTargetFolderPath(parentFolder(relativePath));
    this.refreshState();
    return true;
  }

  private async openRequestWithAutosave(payload: { nextRequestPath?: string; currentRequestPath?: string; currentRequestFile?: unknown }) {
    if (payload?.currentRequestPath && payload.currentRequestFile) {
      const saved = await this.saveRequest(payload.currentRequestPath, payload.currentRequestFile);
      if (!saved) {
        // Stay on the current request so the problem can be fixed instead of losing the edits.
        return;
      }
    }
    if (payload?.nextRequestPath) {
      await this.openRequest(payload.nextRequestPath);
    }
  }

  private async openFirstAvailableRequest() {
    const nextPath = findFirstRequestPath(this.stateManager.getState().requestTree);
    if (nextPath && await this.openRequest(nextPath)) {
      return;
    }
    this.stateManager.clearActiveRequest();
    this.refreshState();
  }

  /** Saves the editor content. Returns false (after telling the webview why) when it could not be saved. */
  private async saveRequest(relativePath: unknown, rawRequestFile: unknown): Promise<boolean> {
    if (typeof relativePath !== 'string' || !relativePath || !rawRequestFile || typeof rawRequestFile !== 'object') {
      this.showValidationErrors(['Nothing to save: no request is open.']);
      return false;
    }

    const currentPath = FileSystemService.normalizeRelativePath(relativePath);
    const requestFile = coerceRequestFile(rawRequestFile);

    const sanitizedName = sanitizeFileName(requestFile.name);
    if (!sanitizedName) {
      this.showValidationErrors(['Request name is required (letters, digits, ".", "_" or "-").']);
      return false;
    }

    const nextPath = `${parentFolder(currentPath)}/${sanitizedName}.json`;
    requestFile.name = sanitizedName;
    requestFile.relativePath = nextPath;

    try {
      if (nextPath !== currentPath) {
        // A case-only rename ("users" -> "Users") hits the same file on Windows/macOS.
        const caseOnlyRename = nextPath.toLowerCase() === currentPath.toLowerCase();
        if (!caseOnlyRename && await this.fileSystemService.requestPathExists(nextPath)) {
          this.showValidationErrors([`A request named "${sanitizedName}" already exists in this folder.`]);
          return false;
        }
        await this.fileSystemService.renameRequestFile(currentPath, nextPath, requestFile);
        this.applyPathChange(currentPath, nextPath);
      } else if (!sameRequestContent(await this.fileSystemService.readRequestFile(nextPath).catch(() => undefined), requestFile)) {
        // A save that changes nothing leaves the file alone, with its own layout.
        await this.fileSystemService.writeRequestFile(nextPath, requestFile);
      }
    } catch (error: any) {
      this.showValidationErrors([`Could not save the request: ${error?.message ?? error}`]);
      return false;
    }

    if (this.stateManager.getState().activeRequestPath === nextPath) {
      this.stateManager.setActiveRequest(nextPath, requestFile);
    }
    this.stateManager.setRequestTree(await this.fileSystemService.readRequestTree());
    this.refreshState();
    return true;
  }

  private async createRequest(folderOverride?: unknown) {
    const folder = this.normalizeRequestFolder(folderOverride || this.stateManager.getState().targetFolderPath);
    const name = await this.promptForName({
      prompt: `New request in ${folder}`,
      placeHolder: 'get-users',
      exists: candidate => this.fileSystemService.requestPathExists(`${folder}/${candidate}.json`),
      existsMessage: candidate => `A request named "${candidate}" already exists in this folder.`
    });
    if (!name) {
      return;
    }

    const relativePath = `${folder}/${name}.json`;
    await this.fileSystemService.writeRequestFile(relativePath, {
      name,
      request: {
        method: 'GET',
        url: '',
        headers: { 'Content-Type': 'application/json' },
        body: ''
      },
      scripts: { pre: '', after: '' },
      ignoreSsl: false
    });

    this.stateManager.setActiveRequestPath(relativePath);
    await this.reload();
    this.notify('New request created.');
  }

  private async duplicateRequest(relativePath: string) {
    if (!relativePath) {
      return;
    }

    const source = await this.fileSystemService.readRequestFile(relativePath);
    const sourceName = path.posix.basename(relativePath).replace(/\.json$/i, '');
    const target = await this.fileSystemService.findAvailableRequestPath(parentFolder(relativePath), `${sourceName}-copy`);

    await this.fileSystemService.writeRequestFile(target.relativePath, { ...source, name: target.name });
    await this.fileSystemService.placeAfter(relativePath, target.relativePath);
    this.stateManager.setActiveRequestPath(target.relativePath);
    await this.reload();
    this.notify('Request duplicated.');
  }

  /** Copies a folder with all its requests and sub-folders, next to the original. */
  private async duplicateFolder(relativePath: string) {
    if (!relativePath || relativePath === REQUEST_ROOT) {
      return;
    }

    const copyPath = await this.fileSystemService.duplicateRequestFolder(relativePath);
    this.stateManager.setTargetFolderPath(copyPath);
    await this.reload();
    this.notify(`Folder duplicated as "${path.posix.basename(copyPath)}".`);
  }

  private async renameRequest(relativePath: string) {
    if (!relativePath) {
      return;
    }

    const folder = parentFolder(relativePath);
    const currentName = path.posix.basename(relativePath).replace(/\.json$/i, '');
    const newName = await this.promptForName({
      prompt: 'New request name',
      value: currentName,
      exists: async candidate => candidate.toLowerCase() !== currentName.toLowerCase()
        && this.fileSystemService.requestPathExists(`${folder}/${candidate}.json`),
      existsMessage: candidate => `A request named "${candidate}" already exists in this folder.`
    });
    if (!newName || newName === currentName) {
      return;
    }

    const newPath = `${folder}/${newName}.json`;
    const request = await this.fileSystemService.readRequestFile(relativePath);
    await this.fileSystemService.renameRequestFile(relativePath, newPath, { ...request, name: newName });
    this.applyPathChange(relativePath, newPath);
    await this.reload();
    this.notify('Request renamed.');
  }

  private async deleteRequest(relativePath: string) {
    if (!relativePath) {
      return;
    }

    const requestName = path.posix.basename(relativePath).replace(/\.json$/i, '');
    const confirmation = await vscode.window.showWarningMessage(
      `Delete request "${requestName}"?`,
      { modal: true, detail: 'It will be moved to the trash.' },
      'Delete'
    );
    if (confirmation !== 'Delete') {
      return;
    }

    const wasActive = this.stateManager.getState().activeRequestPath === relativePath;
    await this.fileSystemService.deleteRequestFile(relativePath);
    this.forgetPath(relativePath);
    await this.reload();
    if (wasActive) {
      await this.openFirstAvailableRequest();
    }
    this.notify('Request deleted.');
  }

  // ------------------------------------------------------------- folders --

  private async createFolder(parentOverride?: unknown) {
    const parent = this.normalizeRequestFolder(parentOverride || this.stateManager.getState().targetFolderPath);
    const name = await this.promptForName({
      prompt: `New folder in ${parent}`,
      placeHolder: 'auth',
      exists: candidate => this.fileSystemService.requestPathExists(`${parent}/${candidate}`),
      existsMessage: candidate => `A folder named "${candidate}" already exists here.`
    });
    if (!name) {
      return;
    }

    const relativePath = `${parent}/${name}`;
    await this.fileSystemService.createRequestFolder(relativePath);
    this.stateManager.setTargetFolderPath(relativePath);
    await this.reload();
    this.notify('Folder created.');
  }

  private async renameFolder(relativePath: string) {
    if (!relativePath || relativePath === REQUEST_ROOT) {
      return;
    }

    const parent = parentFolder(relativePath);
    const currentName = path.posix.basename(relativePath);
    const newName = await this.promptForName({
      prompt: 'New folder name',
      value: currentName,
      exists: async candidate => candidate.toLowerCase() !== currentName.toLowerCase()
        && this.fileSystemService.requestPathExists(`${parent}/${candidate}`),
      existsMessage: candidate => `A folder named "${candidate}" already exists here.`
    });
    if (!newName || newName === currentName) {
      return;
    }

    const newPath = `${parent}/${newName}`;
    await this.fileSystemService.renameRequestFolder(relativePath, newPath);
    this.applyPathChange(relativePath, newPath);
    await this.reload();
    this.notify('Folder renamed.');
  }

  private async deleteFolder(relativePath: string) {
    if (!relativePath || relativePath === REQUEST_ROOT) {
      return;
    }

    const folderName = path.posix.basename(relativePath);
    const confirmation = await vscode.window.showWarningMessage(
      `Delete folder "${folderName}" and all its contents?`,
      { modal: true, detail: 'It will be moved to the trash.' },
      'Delete'
    );
    if (confirmation !== 'Delete') {
      return;
    }

    const activePath = this.stateManager.getState().activeRequestPath;
    const containedActive = !!activePath && activePath.startsWith(`${relativePath}/`);
    await this.fileSystemService.deleteRequestFolder(relativePath);
    this.forgetPath(relativePath);
    await this.reload();
    if (containedActive) {
      await this.openFirstAvailableRequest();
    }
    this.notify('Folder deleted.');
  }

  // ------------------------------------------------------ move & reorder --

  /** Moves a request or folder into `targetFolder`. Returns the new path, or undefined when nothing moved. */
  private async moveIntoFolder(itemPath: string, itemType: 'request' | 'folder', targetFolder: string): Promise<string | undefined> {
    if (itemType === 'folder' && (targetFolder === itemPath || targetFolder.startsWith(`${itemPath}/`))) {
      this.notifyError('Cannot move a folder into itself.');
      return undefined;
    }

    const destination = `${targetFolder}/${path.posix.basename(itemPath)}`;
    if (await this.fileSystemService.requestPathExists(destination)) {
      this.notifyError('An item with the same name already exists in the target folder.');
      return undefined;
    }

    const movedPath = itemType === 'request'
      ? await this.fileSystemService.moveRequestFile(itemPath, targetFolder)
      : await this.fileSystemService.moveRequestFolder(itemPath, targetFolder);
    this.applyPathChange(itemPath, movedPath);
    return movedPath;
  }

  private async moveItem(itemPath: unknown, itemType: 'request' | 'folder', targetFolderPath: unknown) {
    if (typeof itemPath !== 'string' || !itemPath || itemPath === REQUEST_ROOT) {
      return;
    }
    const targetFolder = this.normalizeRequestFolder(targetFolderPath);
    if (parentFolder(itemPath) === targetFolder) {
      return;
    }

    const movedPath = await this.moveIntoFolder(itemPath, itemType, targetFolder);
    if (!movedPath) {
      return;
    }
    await this.reload();
    this.notify(itemType === 'request' ? 'Request moved.' : 'Folder moved.');
  }

  private async reorderItem(payload: { itemPath?: string; itemType?: 'request' | 'folder'; targetParentPath?: string; orderedNames?: string[] }) {
    const itemPath = payload?.itemPath;
    const itemType = payload?.itemType;
    const orderedNames = payload?.orderedNames;
    if (!itemPath || (itemType !== 'request' && itemType !== 'folder') || !Array.isArray(orderedNames)) {
      return;
    }

    const targetParent = this.normalizeRequestFolder(payload?.targetParentPath);
    if (parentFolder(itemPath) !== targetParent) {
      const movedPath = await this.moveIntoFolder(itemPath, itemType, targetParent);
      if (!movedPath) {
        return;
      }
    }

    await this.fileSystemService.reorderChildren(targetParent, orderedNames.map(String));
    await this.reload();
  }

  // -------------------------------------------------------- environments --

  private setEnvironment(environmentId: string | undefined) {
    if (!environmentId || !this.environmentService.getEnvironment(environmentId)) {
      this.refreshState();
      return;
    }
    this.stateManager.setActiveEnvironment(environmentId);
    this.environmentService.setActiveEnvironment(environmentId);
    void this.context.workspaceState.update(STORAGE_KEY_ENV, environmentId);
    this.refreshState();
  }

  private async createEnvironment() {
    const name = await this.promptForName({
      prompt: 'New environment name',
      placeHolder: 'local',
      exists: async candidate => this.stateManager.getState().environments.some(env => env.id.toLowerCase() === candidate.toLowerCase()),
      existsMessage: candidate => `An environment named "${candidate}" already exists.`
    });
    if (!name) {
      return;
    }

    await this.fileSystemService.writeEnvironmentFile({ id: name, name, values: {} });
    this.stateManager.setActiveEnvironment(name);
    void this.context.workspaceState.update(STORAGE_KEY_ENV, name);
    await this.reload();
    this.notify('Environment created. Add your variables under "values".');
    await this.showFileBeside(this.fileSystemService.environmentAbsolutePath(name));
  }

  private async openEnvironmentFile() {
    const environmentId = this.stateManager.getState().activeEnvironmentId;
    if (!environmentId) {
      await this.createEnvironment();
      return;
    }
    await this.showFileBeside(this.fileSystemService.environmentAbsolutePath(environmentId));
  }

  private async openRequestFile(relativePath?: string) {
    const target = relativePath || this.stateManager.getState().activeRequestPath;
    if (!target) {
      this.notifyError('No request selected.');
      return;
    }
    await this.showFileBeside(this.fileSystemService.requestFileAbsolutePath(target));
  }

  private async showFileBeside(absolutePath: string) {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(absolutePath));
    await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside });
  }

  // ---------------------------------------------------------------- send --

  private async sendActiveRequest(payload?: { currentRequestPath?: string; currentRequestFile?: unknown }) {
    if (this.activeSend) {
      return;
    }

    // Save (when the editor had changes) and snapshot the request while holding
    // the queue; the network call itself must not block other panel actions.
    const snapshot = await this.enqueue(async (): Promise<RequestFile | undefined> => {
      if (payload?.currentRequestPath && payload.currentRequestFile) {
        const saved = await this.saveRequest(payload.currentRequestPath, payload.currentRequestFile);
        if (!saved) {
          return undefined;
        }
      }
      const activeRequest = this.stateManager.getState().activeRequest;
      return activeRequest ? structuredClone(activeRequest) : undefined;
    }).catch(error => {
      this.notifyError(error);
      return undefined;
    });

    if (!snapshot || this.activeSend) {
      this.post({ command: 'sendAborted' });
      return;
    }

    const requestPath = snapshot.relativePath;
    const abortController = new AbortController();
    this.activeSend = abortController;
    this.post({ command: 'sendStarted', payload: { requestPath } });

    let result: RunResult;
    try {
      result = await this.requestRunner.run(snapshot, {
        ...(await this.requestRunOptions(requestPath)),
        signal: abortController.signal
      });
    } catch (error: any) {
      result = {
        payload: {
          status: 0,
          statusText: '',
          timeMs: 0,
          size: 0,
          headers: {},
          body: `Request failed: ${error?.message ?? String(error)}`,
          failed: true,
          scriptOutput: { logs: [] },
          tests: []
        },
        status: 'error',
        locals: {}
      };
    } finally {
      this.activeSend = undefined;
    }

    if (result.status && requestPath) {
      this.requestStatuses.set(requestPath, result.status);
    }

    const response: ResponsePayload = { ...result.payload, requestPath };
    this.post({ command: 'response', payload: response });
    this.refreshState();
  }

  /** What every send needs: the scripts of the folders around the request, cookies, saving variables. */
  private async requestRunOptions(requestPath: string | undefined): Promise<RunOptions> {
    return {
      persistVariables: () => this.persistVariables(),
      cookieJar: this.rememberCookies ? this.cookieJar : undefined,
      network: this.scriptNetwork,
      folderScripts: requestPath ? await this.folderScriptsFor(requestPath) : []
    };
  }

  /** The scripts of the folders a request sits in, outermost first. Folders without scripts are left out. */
  private async folderScriptsFor(requestPath: string): Promise<FolderScripts[]> {
    const result: FolderScripts[] = [];
    for (const folderPath of FileSystemService.ancestorFolders(requestPath)) {
      const scripts = (await this.fileSystemService.readFolderSettings(folderPath)).scripts;
      if (scripts.pre.trim() || scripts.after.trim()) {
        result.push({
          name: folderPath === REQUEST_ROOT ? 'All requests' : path.posix.basename(folderPath),
          pre: scripts.pre,
          after: scripts.after
        });
      }
    }
    return result;
  }

  // -------------------------------------------------------------- folders --

  private async openFolderPage(folderPath: unknown) {
    const normalized = this.normalizeRequestFolder(folderPath);
    const page = await this.loadFolderPage(normalized);
    if (!page) {
      this.notifyError('That folder does not exist any more.');
      return;
    }
    this.stateManager.setActiveFolder(page);
    this.stateManager.setTargetFolderPath(normalized);
    this.refreshState();
  }

  /** Saves the scripts of a folder. Returns false when they could not be saved. */
  private async saveFolder(folderPath: unknown, scripts: unknown): Promise<boolean> {
    const normalized = this.normalizeRequestFolder(folderPath);
    const raw = (scripts ?? {}) as { pre?: unknown; after?: unknown };
    const next = {
      pre: typeof raw.pre === 'string' ? raw.pre : '',
      after: typeof raw.after === 'string' ? raw.after : ''
    };
    try {
      const current = (await this.fileSystemService.readFolderSettings(normalized)).scripts;
      // A save that changes nothing leaves the file alone.
      if (current.pre !== next.pre || current.after !== next.after) {
        await this.fileSystemService.writeFolderSettings(normalized, { scripts: next });
      }
    } catch (error: any) {
      this.showValidationErrors([`Could not save the folder: ${error?.message ?? error}`]);
      return false;
    }

    this.stateManager.setRequestTree(await this.fileSystemService.readRequestTree());
    if (this.stateManager.getState().activeFolder?.relativePath === normalized) {
      this.stateManager.setActiveFolder(await this.loadFolderPage(normalized));
    }
    this.refreshState();
    return true;
  }

  /** Runs every request of a folder, one after another, reporting each result as it comes in. */
  private async runFolder(payload?: { folderPath?: unknown; scripts?: unknown; iterations?: unknown; stopOnFailure?: unknown }) {
    if (this.activeSend) {
      return;
    }

    const folderPath = this.normalizeRequestFolder(payload?.folderPath);
    // Save unsaved scripts first and read the list of requests while holding the queue.
    const requestPaths = await this.enqueue(async (): Promise<string[] | undefined> => {
      if (payload?.scripts && !(await this.saveFolder(folderPath, payload.scripts))) {
        return undefined;
      }
      const tree = await this.fileSystemService.readRequestTree();
      this.stateManager.setRequestTree(tree);
      const node = folderPath === REQUEST_ROOT ? undefined : findNode(tree, folderPath);
      if (folderPath !== REQUEST_ROOT && !node) {
        this.notifyError('That folder does not exist any more.');
        return undefined;
      }
      return listRequestPaths(folderPath === REQUEST_ROOT ? tree : node?.children ?? []);
    }).catch(error => {
      this.notifyError(error);
      return undefined;
    });

    if (!requestPaths || this.activeSend) {
      this.post({ command: 'sendAborted' });
      return;
    }

    const abortController = new AbortController();
    this.activeSend = abortController;
    const iterations = Math.max(1, Math.min(100, Math.floor(Number(payload?.iterations) || 1)));
    this.post({ command: 'runStarted', payload: { folderPath, total: requestPaths.length * iterations, iterations } });

    let summary: FolderRunSummary;
    try {
      summary = await this.folderRunner.run({
        folderPath,
        requestPaths,
        iterations,
        stopOnFailure: payload?.stopOnFailure === true,
        signal: abortController.signal,
        readRequest: requestPath => this.fileSystemService.readRequestFile(requestPath),
        requestOptions: requestPath => this.requestRunOptions(requestPath),
        onRequestStart: info => this.post({ command: 'runRequestStarted', payload: { folderPath, ...info } }),
        onEntry: (entry, result) => {
          if (entry.outcome === 'success' || entry.outcome === 'warning' || entry.outcome === 'error') {
            this.requestStatuses.set(entry.requestPath, entry.outcome);
          }
          // The response travels along, so opening the request afterwards shows what it answered.
          const response: ResponsePayload | undefined = result ? { ...result.payload, requestPath: entry.requestPath } : undefined;
          this.post({ command: 'runProgress', payload: { folderPath, entry, response } });
        }
      });
    } catch (error: any) {
      summary = {
        folderPath,
        requests: 0,
        failedRequests: 0,
        passedTests: 0,
        failedTests: 0,
        skippedTests: 0,
        durationMs: 0,
        cancelled: false,
        stoppedBecause: `The run failed: ${error?.message ?? String(error)}`
      };
    } finally {
      this.activeSend = undefined;
    }

    this.post({ command: 'runFinished', payload: { folderPath, summary } });
    this.refreshState();
  }

  /** Writes the variables a script changed back to the environment file. */
  private async persistVariables() {
    const environment = this.environmentService.getActiveEnvironment();
    if (environment) {
      await this.fileSystemService.writeEnvironmentFile(environment);
    }
  }

  // ----------------------------------------------------------------- git --

  /** Sends the repository, its branches and the running action to the panel. */
  private async postGitState() {
    const refresh = ++this.gitRefreshes;
    let state: GitState;
    try {
      state = await this.gitService.readState();
    } catch (error: any) {
      state = { available: false, reason: error?.message ?? String(error), branches: [], hasRemote: false };
    }
    if (refresh !== this.gitRefreshes) {
      // A newer refresh is on its way; it has the last word.
      return;
    }
    this.post({
      command: 'gitState',
      payload: {
        ...state,
        busy: this.gitBusy ?? null,
        // True when the user picked a repository other than the one of the workspace folder.
        assigned: !!this.context.workspaceState.get<string | undefined>(STORAGE_KEY_GIT)
      }
    });
  }

  private setGitBusy(busy: { action: string; branch?: string } | undefined) {
    this.gitBusy = busy;
    this.post({ command: 'gitBusy', payload: busy ?? null });
  }

  /**
   * Saves what the panel was editing before git replaces the files. Returns false when it
   * could not be saved (the panel shows why): the git action must not go ahead then, or the
   * edits would be lost, or end up in the files of another branch.
   */
  private async saveBeforeGit(save: any): Promise<boolean> {
    if (!save || typeof save !== 'object') {
      return true;
    }
    if (save.kind === 'request') {
      return this.saveRequest(save.relativePath, save.requestFile);
    }
    if (save.kind === 'folder') {
      return this.saveFolder(save.folderPath, save.scripts);
    }
    return true;
  }

  /** Switches the repository to another branch and shows the requests of that branch. */
  private async checkoutBranch(payload: any) {
    const branch = typeof payload?.branch === 'string' ? payload.branch : '';
    if (!branch || this.gitBusy) {
      return;
    }
    if (this.activeSend) {
      this.notifyError('Wait until the request has finished before switching the branch.');
      return;
    }
    if (!(await this.saveBeforeGit(payload.save))) {
      return;
    }
    this.setGitBusy({ action: 'checkout', branch });
    try {
      const { committed, from } = await this.gitService.checkout(branch);
      this.notify(committed
        ? `Committed ${committed} changed file${committed === 1 ? '' : 's'} on ${from}, then switched to ${branch}.`
        : `Switched to ${branch}.`);
      // Whatever the editor still holds belongs to the branch that was left.
      this.post({ command: 'discardEdits' });
    } catch (error) {
      this.notifyError(error);
    } finally {
      this.gitBusy = undefined;
    }
    // The request files are the ones of the new branch now (this also sends the git state).
    await this.reload();
  }

  private async runGitNetworkAction(command: string, payload: any) {
    if (this.gitBusy) {
      return;
    }
    const branch = typeof payload?.branch === 'string' ? payload.branch : '';
    if (command !== 'gitFetch' && !branch) {
      return;
    }
    if (command === 'gitPull') {
      if (this.activeSend) {
        this.notifyError('Wait until the request has finished before pulling.');
        return;
      }
      // Saved while holding the queue, so a save that is on its way finishes first.
      if (!(await this.enqueue(() => this.saveBeforeGit(payload.save)))) {
        return;
      }
    }

    const action = command === 'gitPull' ? 'pull' : command === 'gitPush' ? 'push' : 'fetch';
    this.setGitBusy({ action, branch: branch || undefined });
    try {
      if (action === 'pull') {
        const { committed, current } = await this.gitService.pull(branch);
        if (current) {
          // Whatever the editor still holds belongs to the files as they were.
          this.post({ command: 'discardEdits' });
        }
        this.notify(committed
          ? `Committed ${committed} changed file${committed === 1 ? '' : 's'}, then pulled ${branch}.`
          : `Pulled ${branch}.`);
      } else if (action === 'push') {
        await this.gitService.push(branch);
        this.notify(`Pushed ${branch}.`);
      } else {
        await this.gitService.fetch();
        this.notify('Fetched the latest from the remote.');
      }
    } catch (error) {
      this.notifyError(error);
    } finally {
      this.gitBusy = undefined;
    }

    if (action === 'pull') {
      // A pull may have changed request files (this also sends the git state).
      await this.enqueue(() => this.reload());
    } else {
      await this.postGitState();
    }
  }

  /** Lets the user pick the repository Fer works with. */
  private async chooseGitRepository() {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      defaultUri: vscode.Uri.file(this.gitService.getFolder()),
      title: 'Which git repository should Fer use?',
      openLabel: 'Use This Repository'
    });
    const folder = picked?.[0]?.fsPath;
    if (!folder) {
      return;
    }
    const state = await this.gitService.forFolder(folder).readState();
    if (!state.available || !state.repositoryPath) {
      this.notifyError(`"${path.basename(folder)}" is not in a git repository.`);
      return;
    }
    await this.assignGitRepository(state.repositoryPath);
  }

  /** Assigns a repository to Fer; undefined goes back to the repository of the workspace folder. */
  private async assignGitRepository(repositoryPath: string | undefined) {
    const workspaceRoot = this.workspaceFolder.uri.fsPath;
    const workspaceRepository = (await this.gitService.forFolder(workspaceRoot).readState()).repositoryPath;
    const isOwn = !repositoryPath || (!!workspaceRepository && samePath(repositoryPath, workspaceRepository));

    this.gitService.setFolder(isOwn ? workspaceRoot : String(repositoryPath));
    await this.context.workspaceState.update(STORAGE_KEY_GIT, isOwn ? undefined : repositoryPath);
    await this.postGitState();
    if (repositoryPath) {
      this.notify(`Fer now uses the repository "${path.basename(repositoryPath)}".`);
    }
  }

  // ------------------------------------------------------------- helpers --

  private normalizeRequestFolder(folderPath: unknown): string {
    const normalized = FileSystemService.normalizeRelativePath(typeof folderPath === 'string' ? folderPath : '');
    if (normalized !== REQUEST_ROOT && !normalized.startsWith(`${REQUEST_ROOT}/`)) {
      return REQUEST_ROOT;
    }
    try {
      this.fileSystemService.resolveRequestPath(normalized, 'folder');
      return normalized;
    } catch {
      return REQUEST_ROOT;
    }
  }

  /**
   * Asks for a file/folder/environment name. The typed text is sanitized into a
   * safe file name; the input box explains what it will become and blocks
   * names that are already taken. Returns undefined when cancelled.
   */
  private async promptForName(options: {
    prompt: string;
    placeHolder?: string;
    value?: string;
    exists: (candidate: string) => Promise<boolean>;
    existsMessage: (candidate: string) => string;
  }): Promise<string | undefined> {
    const entered = await vscode.window.showInputBox({
      prompt: options.prompt,
      placeHolder: options.placeHolder,
      value: options.value,
      ignoreFocusOut: true,
      validateInput: async text => {
        if (!text.trim()) {
          return undefined;
        }
        const candidate = sanitizeFileName(text);
        if (!candidate) {
          return 'Use letters, digits, ".", "_" or "-".';
        }
        if (candidate !== options.value && await options.exists(candidate)) {
          return options.existsMessage(candidate);
        }
        if (candidate !== text.trim()) {
          return { message: `Will be saved as "${candidate}".`, severity: vscode.InputBoxValidationSeverity.Info };
        }
        return undefined;
      }
    });

    const name = sanitizeFileName(entered ?? '');
    return name || undefined;
  }
}

function parentFolder(relativePath: string): string {
  const parent = path.posix.dirname(FileSystemService.normalizeRelativePath(relativePath));
  return parent === '.' || !parent ? REQUEST_ROOT : parent;
}

function findNode(nodes: RequestTreeNode[], relativePath: string): RequestTreeNode | undefined {
  for (const node of nodes) {
    if (node.relativePath === relativePath) {
      return node;
    }
    const match = node.children ? findNode(node.children, relativePath) : undefined;
    if (match) {
      return match;
    }
  }
  return undefined;
}

/** Every request below these nodes, in the order the tree shows them. Broken files are left out. */
function listRequestPaths(nodes: RequestTreeNode[]): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    if (node.type === 'request') {
      if (!node.invalid) {
        result.push(node.relativePath);
      }
    } else if (node.children) {
      result.push(...listRequestPaths(node.children));
    }
  }
  return result;
}

function findFirstRequestPath(nodes: RequestTreeNode[]): string | undefined {
  for (const node of nodes) {
    if (node.type === 'request' && !node.invalid) {
      return node.relativePath;
    }
    const fromChild = node.children ? findFirstRequestPath(node.children) : undefined;
    if (fromChild) {
      return fromChild;
    }
  }
  return undefined;
}

/** Turns whatever the webview sent into a well-formed request file. */
function coerceRequestFile(raw: any): RequestFile {
  const rawHeaders = raw?.request?.headers;
  const headers = typeof rawHeaders === 'string'
    ? rawHeaders
    : rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)
      ? Object.fromEntries(Object.entries(rawHeaders).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))
      : rawHeaders === undefined || rawHeaders === null
        ? {}
        : JSON.stringify(rawHeaders);

  return {
    name: typeof raw?.name === 'string' ? raw.name : '',
    request: {
      method: typeof raw?.request?.method === 'string' && raw.request.method.trim()
        ? raw.request.method.trim().toUpperCase()
        : 'GET',
      url: typeof raw?.request?.url === 'string' ? raw.request.url : '',
      headers,
      body: typeof raw?.request?.body === 'string' ? raw.request.body : ''
    },
    scripts: {
      pre: typeof raw?.scripts?.pre === 'string' ? raw.scripts.pre : '',
      after: typeof raw?.scripts?.after === 'string' ? raw.scripts.after : ''
    },
    ignoreSsl: raw?.ignoreSsl === true
  };
}

/** True when a request file already holds exactly this request. */
function sameRequestContent(onDisk: RequestFile | undefined, next: RequestFile): boolean {
  if (!onDisk) {
    return false;
  }
  const essence = (request: RequestFile) => JSON.stringify([
    request.name,
    request.request.method,
    request.request.url,
    request.request.headers,
    request.request.body,
    request.scripts.pre,
    request.scripts.after,
    request.ignoreSsl === true
  ]);
  return essence(onDisk) === essence(next);
}

/** True when two paths name the same folder (Windows paths ignore upper and lower case). */
function samePath(left: string, right: string): boolean {
  const normalize = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
}
