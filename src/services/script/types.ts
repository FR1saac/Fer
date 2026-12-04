import { StoredCookie } from '../CookieJar';

/** Data exchanged between the extension host and the script worker. */

export type ScriptPhase = 'prerequest' | 'test';

export interface ScriptVariables {
  /** Name of the active environment, when there is one. */
  environmentName?: string;
  environment: Record<string, unknown>;
  globals: Record<string, unknown>;
  collection: Record<string, unknown>;
  /** Variables that only live for the current send (fer.variables.set). */
  local: Record<string, unknown>;
}

export interface ScriptRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface ScriptResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  /** Milliseconds the request took. */
  timeMs: number;
  /** Size of the body in bytes. */
  size: number;
}

export interface ScriptNetworkSettings {
  proxy?: string;
  timeoutMs?: number;
  userAgent?: string;
  ignoreSsl?: boolean;
}

export interface ScriptRunInput {
  script: string;
  phase: ScriptPhase;
  variables: ScriptVariables;
  request: ScriptRequest;
  response?: ScriptResponse;
  info: {
    requestName: string;
    requestId: string;
    /** Which pass of a folder run this is (0 for the first, and for a single send). */
    iteration?: number;
    /** How many passes the folder run makes (1 for a single send). */
    iterationCount?: number;
    /** True while a folder is being run, where fer.execution.setNextRequest() has an effect. */
    inFolderRun?: boolean;
  };
  network: ScriptNetworkSettings;
  cookies: StoredCookie[];
}

export interface ScriptTestResult {
  name: string;
  passed: boolean;
  skipped?: boolean;
  /** Why the test failed. */
  error?: string;
}

export interface ScriptRunOutput {
  variables: ScriptVariables;
  request: ScriptRequest;
  cookies: StoredCookie[];
  /** fer.execution.skipRequest() was called in a pre script. */
  skipRequest: boolean;
  /** Value passed to fer.execution.setNextRequest(), when it was called. */
  nextRequest?: string | null;
  error?: { message: string; line?: number };
}

/** Messages the worker posts while and after it runs a script. */
export type WorkerMessage =
  | { type: 'log'; line: string }
  | { type: 'test'; index: number; result: ScriptTestResult }
  | { type: 'done'; output: ScriptRunOutput };

export const SCRIPT_FILE_NAME = 'fer-script.js';
