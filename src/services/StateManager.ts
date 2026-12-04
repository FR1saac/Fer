import { EnvironmentFile, FolderPage, REQUEST_ROOT, RequestFile, RequestTreeNode } from '../types';

export interface RequestStudioState {
  requestTree: RequestTreeNode[];
  environments: EnvironmentFile[];
  activeEnvironmentId?: string;
  activeRequestPath?: string;
  activeRequest?: RequestFile;
  /** The folder whose page is open. Either a request or a folder page is shown, never both. */
  activeFolder?: FolderPage;
  /** Folder that "New Request" / "New Folder" create into by default. */
  targetFolderPath: string;
}

export class StateManager {
  private state: RequestStudioState = {
    requestTree: [],
    environments: [],
    targetFolderPath: REQUEST_ROOT
  };

  public getState(): Readonly<RequestStudioState> {
    return this.state;
  }

  public setRequestTree(requestTree: RequestTreeNode[]) {
    this.state.requestTree = requestTree;
  }

  public setEnvironments(environments: EnvironmentFile[]) {
    this.state.environments = environments;
  }

  public setActiveEnvironment(id: string | undefined) {
    this.state.activeEnvironmentId = id;
  }

  public setActiveRequest(relativePath: string, request: RequestFile) {
    this.state.activeRequestPath = relativePath;
    this.state.activeRequest = request;
    this.state.activeFolder = undefined;
  }

  public setActiveFolder(folder: FolderPage | undefined) {
    this.state.activeFolder = folder;
    if (folder) {
      this.state.activeRequestPath = undefined;
      this.state.activeRequest = undefined;
    }
  }

  public setActiveRequestPath(relativePath: string) {
    this.state.activeRequestPath = relativePath;
    this.state.activeFolder = undefined;
  }

  public clearActiveRequest() {
    this.state.activeRequestPath = undefined;
    this.state.activeRequest = undefined;
  }

  public setTargetFolderPath(relativePath: string) {
    this.state.targetFolderPath = relativePath || REQUEST_ROOT;
  }
}
