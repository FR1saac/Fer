import { REQUEST_METHODS, RequestFile, RequestStatus, ResponsePayload, TestResult } from '../types';
import { CookieJar } from './CookieJar';
import { EnvironmentService, PersistentScope } from './EnvironmentService';
import { RequestCancelledError, RequestService } from './RequestService';
import {
  ScriptCancelledError,
  ScriptEngine,
  ScriptExecutionError,
  ScriptNetworkSettings,
  ScriptPhase,
  ScriptRequest,
  ScriptResponse,
  ScriptRunResult
} from './ScriptEngine';

export interface RunResult {
  payload: Omit<ResponsePayload, 'requestPath'>;
  /** Tree badge for the request. Undefined when nothing was sent. */
  status?: RequestStatus;
  cancelled?: boolean;
  /** A pre script called fer.execution.skipRequest(). */
  skipped?: boolean;
  /** The fer.variables.set(...) values after the scripts ran (carried along a folder run). */
  locals: Record<string, unknown>;
  /**
   * What fer.execution.setNextRequest() was last called with: a request name,
   * null to stop the run, or undefined when it was not called.
   */
  nextRequest?: string | null;
}

/** The scripts of a folder the request sits in. */
export interface FolderScripts {
  /** Shown in error messages, e.g. the folder name. */
  name: string;
  pre: string;
  after: string;
}

export interface RunOptions {
  signal?: AbortSignal;
  /**
   * Called when a script changed variables that are stored in files
   * (environment, globals, collection), so they can be written to disk.
   * Errors are reported in the script output.
   */
  persistVariables?: (scopes: PersistentScope[]) => Promise<void>;
  /** Cookies remembered between requests. Scripts can read and change them. */
  cookieJar?: CookieJar;
  /** Proxy, timeout and user agent for requests that scripts send themselves. */
  network?: ScriptNetworkSettings;
  /**
   * Scripts of the folders around the request, outermost first. Like in Postman
   * they run for every request inside: folder pre scripts before the request's
   * own pre script, folder after scripts before the request's own after script.
   */
  folderScripts?: FolderScripts[];
  /** Starting fer.variables values (a folder run passes them from request to request). */
  locals?: Record<string, unknown>;
  /** Set while a folder is being run. */
  folderRun?: { iteration: number; iterationCount: number };
}

const PLACEHOLDER_PREFIX = '__FER_PLACEHOLDER__';
const PERSISTENT_SCOPES: PersistentScope[] = ['environment', 'globals', 'collection'];

/**
 * Runs one request end to end:
 * validate -> pre scripts -> resolve {{variables}} -> send -> after scripts.
 *
 * The request file passed in is never modified, so whatever a pre script does
 * to the request only affects this one send and is never written back to disk.
 */
export class RequestRunner {
  constructor(
    private readonly environmentService: EnvironmentService,
    private readonly scriptEngine: ScriptEngine,
    private readonly requestService: RequestService
  ) {}

  public async run(requestFile: RequestFile, options: RunOptions = {}): Promise<RunResult> {
    const logs: string[] = [];
    const tests: TestResult[] = [];
    const jar = options.cookieJar;
    const folderScripts = options.folderScripts ?? [];
    /** fer.variables.set(...) values: they live from the pre script to the after script. */
    let locals: Record<string, unknown> = { ...(options.locals ?? {}) };
    let nextRequest: string | null | undefined;

    const fail = (body: string, extra: Partial<RunResult> = {}): RunResult => ({
      payload: {
        status: 0,
        statusText: '',
        timeMs: 0,
        size: 0,
        headers: {},
        body,
        failed: true,
        scriptOutput: { logs },
        tests
      },
      locals,
      nextRequest,
      ...extra
    });

    const validationErrors = validateRequestForSend(requestFile);
    let headers: Record<string, string> = {};
    try {
      headers = toHeaderObject(requestFile.request.headers);
    } catch (error: any) {
      validationErrors.push(error?.message ?? String(error));
    }
    if (validationErrors.length) {
      logs.push('Fix the request before sending.');
      return fail(`Cannot send request:\n${validationErrors.join('\n')}`);
    }

    /**
     * Runs a script and applies what it did: variables, cookies, logs, tests.
     * Returns the script's result, plus the error when the script failed.
     */
    const runScript = async (phase: ScriptPhase, script: string, request: ScriptRequest, response?: ScriptResponse) => {
      let result: ScriptRunResult;
      let failure: ScriptExecutionError | undefined;
      try {
        result = await this.scriptEngine.run({
          script,
          phase,
          variables: {
            environmentName: this.environmentService.getActiveEnvironmentId(),
            environment: this.environmentService.getScopeValues('environment'),
            globals: this.environmentService.getScopeValues('globals'),
            collection: this.environmentService.getScopeValues('collection'),
            local: locals
          },
          request,
          response,
          info: {
            requestName: requestFile.name,
            requestId: requestFile.relativePath ?? requestFile.name,
            iteration: options.folderRun?.iteration ?? 0,
            iterationCount: options.folderRun?.iterationCount ?? 1,
            inFolderRun: !!options.folderRun
          },
          network: { ...options.network, ignoreSsl: requestFile.ignoreSsl === true },
          cookies: jar?.all() ?? []
        }, options.signal);
      } catch (error) {
        if (error instanceof ScriptExecutionError && error.partial) {
          result = error.partial;
          failure = error;
        } else {
          throw error;
        }
      }

      logs.push(...result.logs);
      tests.push(...result.tests);
      locals = result.variables.local;
      if (result.nextRequest !== undefined) {
        nextRequest = result.nextRequest;
      }

      const changedScopes = PERSISTENT_SCOPES.filter(scope =>
        this.environmentService.replaceScopeValues(scope, result.variables[scope]));
      if (jar) {
        jar.clear();
        result.cookies.forEach(cookie => jar.set(cookie));
      }
      if (changedScopes.length) {
        // Save now: files may be reloaded from disk while the request is in flight.
        try {
          await options.persistVariables?.(changedScopes);
        } catch (error: any) {
          logs.push(`Variables save error: ${error?.message ?? String(error)}`);
        }
      }

      return { result, failure };
    };

    // Folder scripts first (outermost folder first), then the request's own script.
    const scriptChain = (kind: 'pre' | 'after') => [
      ...folderScripts.map(folder => ({ script: folder[kind], where: ` in folder "${folder.name}"` })),
      { script: requestFile.scripts[kind], where: '' }
    ].filter(item => typeof item.script === 'string' && item.script.trim());

    let requestContext: ScriptRequest = {
      method: requestFile.request.method,
      url: requestFile.request.url,
      headers,
      body: requestFile.request.body || ''
    };

    try {
      // ---- pre scripts ----
      for (const item of scriptChain('pre')) {
        const pre = await runScript('prerequest', item.script, requestContext);
        if (pre.failure) {
          const message = `Pre script error${item.where}${pre.failure.where}: ${pre.failure.message}`;
          logs.push(message);
          return fail(message, { status: 'error' });
        }
        if (pre.result.skipRequest) {
          logs.push(`The request was skipped by the pre script${item.where}.`);
          return fail('The request was not sent: the pre script called fer.execution.skipRequest().', { skipped: true });
        }
        requestContext = pre.result.request;
      }

      // ---- resolve variables ----
      const missing = new Set<string>();
      const resolve = (text: unknown): string => {
        const resolved = this.environmentService.resolve(text === undefined || text === null ? '' : String(text), locals);
        resolved.missing.forEach(name => missing.add(name));
        return resolved.text;
      };

      const method = String(requestContext.method || 'GET').trim().toUpperCase();
      const url = resolve(requestContext.url).trim();
      const resolvedHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(requestContext.headers ?? {})) {
        const headerName = resolve(key).trim();
        if (headerName) {
          resolvedHeaders[headerName] = resolve(value);
        }
      }
      const resolvedBody = resolve(requestContext.body);

      if (missing.size) {
        logs.push(`WARN: Undefined variable(s) were replaced with an empty value: ${Array.from(missing).join(', ')}`);
      }

      const outgoing = normalizeGraphqlRequest(resolvedBody, resolvedHeaders);

      // ---- send ----
      let result;
      try {
        result = await this.requestService.send(
          { method, url, headers: outgoing.headers, body: outgoing.body || undefined },
          { ignoreSsl: requestFile.ignoreSsl === true, signal: options.signal, cookieJar: jar }
        );
      } catch (error: any) {
        if (error instanceof RequestCancelledError) {
          logs.push('Request cancelled.');
          return fail('Request cancelled.', { cancelled: true });
        }
        const hint = missing.size ? `\n\nUndefined variable(s): ${Array.from(missing).join(', ')}` : '';
        return fail(`Request failed: ${error?.message ?? String(error)}${hint}`, { status: 'error' });
      }

      let status: RequestStatus = result.status >= 500
        ? 'error'
        : result.status >= 400
          ? 'warning'
          : 'success';

      // ---- after scripts ----
      const response: ScriptResponse = {
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
        body: result.body,
        timeMs: result.timeMs,
        size: result.size
      };
      for (const item of scriptChain('after')) {
        const after = await runScript('test', item.script, requestContext, response);
        if (after.failure) {
          // One failing script does not stop the others from running.
          logs.push(`After script error${item.where}${after.failure.where}: ${after.failure.message}`);
          status = 'error';
        }
      }
      if (tests.some(test => !test.passed && !test.skipped)) {
        status = 'error';
      }

      return {
        payload: {
          status: result.status,
          statusText: result.statusText,
          timeMs: result.timeMs,
          size: result.size,
          headers: result.headers,
          body: result.body,
          scriptOutput: { logs },
          tests
        },
        status,
        locals,
        nextRequest
      };
    } catch (error) {
      if (error instanceof ScriptCancelledError) {
        logs.push('Request cancelled.');
        return fail('Request cancelled.', { cancelled: true });
      }
      throw error;
    }
  }
}

export function validateRequestForSend(requestFile: RequestFile): string[] {
  const errors: string[] = [];
  const method = requestFile.request.method?.trim().toUpperCase();
  const url = requestFile.request.url?.trim();

  if (!method) {
    errors.push('Request method is required.');
  } else if (!(REQUEST_METHODS as readonly string[]).includes(method)) {
    errors.push(`Request method must be one of: ${REQUEST_METHODS.join(', ')}.`);
  }

  if (!url) {
    errors.push('Request URL is required.');
  }

  if (typeof requestFile.scripts?.pre !== 'string' || typeof requestFile.scripts?.after !== 'string') {
    errors.push('Scripts must be text values.');
  }

  return errors;
}

/** Converts stored headers (object, or raw text from a draft) into a string map. Throws when invalid. */
export function toHeaderObject(headers: Record<string, string> | string | undefined | null): Record<string, string> {
  if (headers === undefined || headers === null) {
    return {};
  }
  if (typeof headers === 'string') {
    return headers.trim() ? parseHeadersText(headers) : {};
  }
  if (typeof headers !== 'object' || Array.isArray(headers)) {
    throw new Error('Headers must be a JSON object like { "Content-Type": "application/json" }.');
  }
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, String(value)]));
}

/**
 * Parses headers typed as JSON. Unquoted placeholders are accepted as values,
 * e.g. `{ "x-api-key": {{apiKey}} }`.
 */
export function parseHeadersText(text: string): Record<string, string> {
  const toObject = (source: string) => {
    const parsed = JSON.parse(source);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  };

  let parsed: Record<string, unknown>;
  try {
    parsed = toObject(text);
  } catch {
    const normalized = text.replace(/:\s*\{\{([^{}]+)\}\}/g, (_match, key) => `: "${PLACEHOLDER_PREFIX}${key}__"`);
    try {
      parsed = toObject(normalized);
    } catch {
      throw new Error('Headers must be a valid JSON object, e.g. { "Content-Type": "application/json" }.');
    }
  }

  return Object.fromEntries(Object.entries(parsed).map(([key, value]) => {
    const textValue = typeof value === 'string' ? value : JSON.stringify(value);
    if (textValue.startsWith(PLACEHOLDER_PREFIX) && textValue.endsWith('__')) {
      return [key, `{{${textValue.slice(PLACEHOLDER_PREFIX.length, -2)}}}`];
    }
    return [key, textValue];
  }));
}

/**
 * A body that is a bare GraphQL document (not JSON) is wrapped into the
 * `{ "query": ... }` envelope GraphQL servers expect.
 */
export function normalizeGraphqlRequest(body: string, headers: Record<string, string>): { body: string; headers: Record<string, string> } {
  const trimmedBody = body.trim();
  const findHeader = (name: string) => Object.keys(headers).find(key => key.toLowerCase() === name);

  const contentTypeKey = findHeader('content-type');
  const contentType = contentTypeKey ? headers[contentTypeKey].toLowerCase() : '';
  const contentTypeAllowsGraphql = !contentType || contentType.includes('json') || contentType.includes('graphql');

  if (!trimmedBody || !contentTypeAllowsGraphql || !looksLikeGraphqlQuery(trimmedBody)) {
    return { body, headers };
  }

  const normalizedHeaders = { ...headers };
  if (contentTypeKey) {
    delete normalizedHeaders[contentTypeKey];
  }
  normalizedHeaders['Content-Type'] = 'application/json';
  if (!findHeader('accept')) {
    normalizedHeaders.Accept = 'application/json';
  }

  return {
    body: JSON.stringify({ query: trimmedBody }),
    headers: normalizedHeaders
  };
}

export function looksLikeGraphqlQuery(body: string): boolean {
  const compact = (body.charCodeAt(0) === 0xfeff ? body.slice(1) : body).trimStart();
  if (compact.startsWith('{')) {
    // "{ users { id } }" is GraphQL shorthand; valid JSON is just a JSON body.
    try {
      JSON.parse(compact);
      return false;
    } catch {
      // "{name: 1}" is JSON with a forgotten quote, not a GraphQL selection.
      const jsonWithUnquotedKey = /^\{\s*[A-Za-z_]\w*\s*:\s*(["'\d[{-]|true\b|false\b|null\b)/.test(compact);
      return /^\{\s*[A-Za-z_]/.test(compact) && !jsonWithUnquotedKey;
    }
  }
  return /^(mutation|query|subscription|fragment)\b/i.test(compact);
}
