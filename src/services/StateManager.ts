import { EnvironmentFile, RequestFile, RequestTreeNode } from '../types';

export interface RequestStudioState {
  requestTree: RequestTreeNode[];
  environments: EnvironmentFile[];
  activeEnvironmentId?: string;
  activeRequestPath?: string;
  activeRequest?: RequestFile;
  targetFolderPath: string;
}

export class StateManager {
  private state: RequestStudioState = {
    requestTree: [],
    environments: [],
    targetFolderPath: '.request'
  };

  public getState(): RequestStudioState {
    return this.state;
  }

  public setRequestTree(requestTree: RequestTreeNode[]) {
    this.state.requestTree = requestTree;
  }

  public setEnvironments(environments: EnvironmentFile[]) {
    this.state.environments = environments;
    if (!this.state.activeEnvironmentId && environments.length) {
      this.state.activeEnvironmentId = environments[0].id;
    }
  }

  public setActiveEnvironment(id: string) {
    this.state.activeEnvironmentId = id;
  }

  public setActiveRequestPath(path: string) {
    this.state.activeRequestPath = path;
  }

  public setActiveRequest(request: RequestFile) {
    this.state.activeRequest = request;
  }

  public setTargetFolderPath(path: string) {
    this.state.targetFolderPath = path;
  }
}
