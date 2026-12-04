export const REQUEST_ROOT = '.request';
export const ENVIRONMENT_ROOT = '.environments';
/** Variables shared by every environment (fer.globals). */
export const GLOBALS_FILE = '_globals.json';
/** Variables shared by every request (fer.collectionVariables). */
export const COLLECTION_VARIABLES_FILE = '_variables.json';

export const REQUEST_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

export interface RequestPayload {
  method: string;
  url: string;
  /**
   * Normally an object. It is kept as raw text when the user saved headers that
   * are not valid JSON yet, so a half-typed draft is never thrown away.
   */
  headers: Record<string, string> | string;
  body: string;
}

export interface RequestScripts {
  pre: string;
  after: string;
}

export interface RequestFile {
  name: string;
  request: RequestPayload;
  scripts: RequestScripts;
  ignoreSsl: boolean;
  relativePath?: string;
}

export interface EnvironmentFile {
  /** Always the file name without ".json". */
  id: string;
  name?: string;
  values: Record<string, string>;
}

export type RequestStatus = 'success' | 'warning' | 'error';

export interface RequestTreeNode {
  name: string;
  type: 'folder' | 'request';
  relativePath: string;
  /** HTTP method of a request node, when its file could be read. */
  method?: string;
  /** True when the request file exists but is not valid JSON. */
  invalid?: boolean;
  status?: RequestStatus;
  children?: RequestTreeNode[];
}

export interface VariableInfo {
  name: string;
  value: string;
  source: 'Environment' | 'Runtime' | 'Collection' | 'Globals';
}

export interface TestResult {
  name: string;
  passed: boolean;
  skipped?: boolean;
  error?: string;
}

/** What the webview receives after a send attempt. */
export interface ResponsePayload {
  requestPath?: string;
  status: number;
  statusText: string;
  timeMs: number;
  size: number;
  headers: Record<string, string>;
  body: string;
  /** Set when no HTTP response was received (validation, script or network error). */
  failed?: boolean;
  scriptOutput: { logs: string[] };
  /** Results of fer.test(...) from the pre and after scripts, in the order they ran. */
  tests: TestResult[];
}
