export interface RequestPayload {
  method: string;
  url: string;
  headers?: Record<string, string> | string;
  body?: string;
}

export interface RequestScripts {
  pre: string;
  after: string;
}

export interface RequestFile {
  name: string;
  request: RequestPayload;
  scripts: RequestScripts;
  ignoreSsl?: boolean;
  relativePath?: string;
}

export interface EnvironmentFile {
  id?: string;
  values: Record<string, string>;
}

export interface RequestTreeNode {
  name: string;
  type: 'folder' | 'request';
  relativePath: string;
  status?: 'success' | 'warning' | 'error';
  children?: RequestTreeNode[];
}
