export const REQUEST_ROOT = '.request';
export const ENVIRONMENT_ROOT = '.environments';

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
  source: 'Environment' | 'Runtime';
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

// ---------------------------------------------------------------------- git --

export interface GitBranch {
  name: string;
  /** The branch that is checked out. */
  current: boolean;
  /** The remote branch it follows, e.g. "origin/main". */
  upstream?: string;
  /** Commits that can be pushed. */
  ahead: number;
  /** Commits that can be pulled (as of the last fetch). */
  behind: number;
  /** The remote branch it followed was deleted. */
  upstreamGone?: boolean;
  /** Exists on the remote only; switching to it creates the local branch. */
  remoteOnly?: boolean;
}

export interface GitState {
  /** False when the folder is not in a repository, or git is missing (see reason). */
  available: boolean;
  reason?: string;
  repositoryPath?: string;
  repositoryName?: string;
  currentBranch?: string;
  /** A commit is checked out instead of a branch. */
  detached?: boolean;
  /** Name of the branch of a repository that has no commit yet. */
  unbornBranch?: string;
  branches: GitBranch[];
  hasRemote: boolean;
}

// ------------------------------------------------------------------ folders --

/** Settings of a folder (its scripts), stored in the folder itself. */
export const FOLDER_SETTINGS_FILE = '_folder.json';

export interface FolderSettings {
  /** Run for every request in the folder: pre before it is sent, after when it answered. */
  scripts: RequestScripts;
}

/** What the folder page shows. */
export interface FolderPage {
  name: string;
  relativePath: string;
  scripts: RequestScripts;
  /** Requests in the folder, including the ones in its sub-folders. */
  requestCount: number;
}

/** One request of a folder run. */
export interface FolderRunEntry {
  /** Position in the run, starting at 0. */
  index: number;
  /** Which pass over the folder this was, starting at 0. */
  iteration: number;
  requestPath: string;
  name: string;
  method: string;
  status: number;
  statusText: string;
  timeMs: number;
  /** success / warning (4xx) / error, or why nothing was sent. */
  outcome: RequestStatus | 'skipped' | 'cancelled';
  /** Explanation when no response was received. */
  message?: string;
  tests: TestResult[];
  logs: string[];
}

export interface FolderRunSummary {
  folderPath: string;
  /** Requests that were run (a request run in two iterations counts twice). */
  requests: number;
  /** Requests that ended in an error: no response, a script error or a failed test. */
  failedRequests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  durationMs: number;
  cancelled: boolean;
  /** Why the run ended before all requests were sent, when it did. */
  stoppedBecause?: string;
}
