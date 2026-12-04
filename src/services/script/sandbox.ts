import { randomUUID } from 'crypto';
import { STATUS_CODES } from 'http';
import { CookieJar, StoredCookie } from '../CookieJar';
import { parseHttpUrl, RequestService } from '../RequestService';
import { replaceVariables, stringifyVariable } from '../variables';
import { CookieList, HeaderList, KeyValue, UrlFacade } from './lists';
import { ferChaiPlugin } from './responseAssertions';
import { ScriptRequest, ScriptResponse, ScriptRunInput, ScriptRunOutput, ScriptTestResult } from './types';

export interface SandboxHooks {
  log(line: string): void;
  test(index: number, result: ScriptTestResult): void;
}

/**
 * The platform's own timer functions. Scripts get tracked versions installed
 * as globals (so Fer can wait for them); everything in here uses the originals.
 */
export const real = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  setImmediate: globalThis.setImmediate,
  clearImmediate: globalThis.clearImmediate
};

/** Thrown by fer.execution.skipRequest() to stop the pre script right there. */
export class SkipRequestSignal extends Error {
  constructor() {
    super('The request was skipped by fer.execution.skipRequest().');
    this.name = 'SkipRequestSignal';
  }
}

/** Libraries scripts may load with require(), like in Postman. */
const ALLOWED_MODULES: Record<string, string> = {
  ajv: 'ajv',
  chai: 'chai',
  cheerio: 'cheerio',
  'crypto-js': 'crypto-js',
  'csv-parse/lib/sync': 'csv-parse/sync',
  'csv-parse/sync': 'csv-parse/sync',
  lodash: 'lodash',
  moment: 'moment',
  tv4: 'tv4',
  uuid: 'uuid',
  xml2js: 'xml2js',
  // Node modules Postman also exposes
  assert: 'assert',
  buffer: 'buffer',
  events: 'events',
  path: 'path',
  punycode: 'punycode',
  querystring: 'querystring',
  string_decoder: 'string_decoder',
  'string-decoder': 'string_decoder',
  stream: 'stream',
  timers: 'timers',
  url: 'url',
  util: 'util'
};

/** One of fer.environment / fer.globals / fer.collectionVariables. */
class VariableScope {
  constructor(
    public readonly values: Record<string, unknown>,
    private readonly replace: (text: string) => string,
    public readonly name?: string
  ) {}

  public has(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.values, String(key));
  }

  public get(key: string): unknown {
    return this.has(key) ? this.values[String(key)] : undefined;
  }

  public set(key: string, value: unknown): void {
    this.values[String(key)] = value;
  }

  public unset(key: string): void {
    delete this.values[String(key)];
  }

  public clear(): void {
    Object.keys(this.values).forEach(key => delete this.values[key]);
  }

  public toObject(): Record<string, unknown> {
    return { ...this.values };
  }

  /** Fills the {{variables}} in a text with their current values. */
  public replaceIn(template: unknown): unknown {
    return typeof template === 'string' ? this.replace(template) : template;
  }

  public toJSON(): Record<string, unknown> {
    return this.toObject();
  }
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === undefined) {
    return 'undefined';
  }
  if (typeof value === 'function') {
    return `[Function${value.name ? `: ${value.name}` : ''}]`;
  }
  if (value instanceof Error || Object.prototype.toString.call(value) === '[object Error]') {
    return `${(value as Error).name}: ${(value as Error).message}`;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function describeError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const name = (error as any).name;
    const message = String((error as any).message);
    return name && name !== 'Error' ? `${name}: ${message}` : message;
  }
  return String(error);
}

/** Builds everything a script can see, and collects what the script did. */
export class ScriptSandbox {
  /** Timers, requests and async tests that have not finished yet. */
  public pending = 0;
  /** First error thrown from a callback (timer, sendRequest callback, rejected promise). */
  public asyncError: unknown;

  private readonly request: ScriptRequest;
  private readonly environment: VariableScope;
  private readonly globalScope: VariableScope;
  private readonly collection: VariableScope;
  private readonly local: Record<string, unknown>;
  private readonly jar: CookieJar;
  private readonly tests: ScriptTestResult[] = [];
  private readonly legacyTests: Record<string, unknown> = {};
  private readonly timers = new Set<NodeJS.Timeout | NodeJS.Immediate>();
  private readonly http = new RequestService();
  private skipRequest = false;
  private nextRequest: string | null | undefined;
  private chai: any;

  constructor(private readonly input: ScriptRunInput, private readonly hooks: SandboxHooks) {
    this.request = {
      method: input.request.method,
      url: input.request.url,
      headers: { ...input.request.headers },
      body: input.request.body
    };
    const replace = (text: string) => this.replaceIn(text);
    this.environment = new VariableScope({ ...input.variables.environment }, replace, input.variables.environmentName);
    this.globalScope = new VariableScope({ ...input.variables.globals }, replace);
    this.collection = new VariableScope({ ...input.variables.collection }, replace);
    this.local = { ...input.variables.local };
    this.jar = new CookieJar(input.cookies);

    this.http.setProxyOverride(input.network.proxy);
    this.http.setTimeoutMs(input.network.timeoutMs);
    if (input.network.userAgent) {
      this.http.setUserAgent(input.network.userAgent);
    }
  }

  // ----------------------------------------------------------- variables --

  /** Value of a variable: local, then environment, collection, globals. */
  private lookup(name: string): unknown {
    if (Object.prototype.hasOwnProperty.call(this.local, name)) {
      return this.local[name];
    }
    for (const scope of [this.environment, this.collection, this.globalScope]) {
      if (scope.has(name)) {
        return scope.get(name);
      }
    }
    return undefined;
  }

  private replaceIn(text: string): string {
    return replaceVariables(text, name => this.lookup(name)).text;
  }

  // -------------------------------------------------------------- output --

  private log(...values: unknown[]) {
    this.hooks.log(values.map(formatValue).join(' '));
  }

  public reportAsyncError(error: unknown) {
    if (this.asyncError === undefined && !(error instanceof SkipRequestSignal)) {
      this.asyncError = error ?? new Error('Unknown error');
    }
  }

  private recordTest(result: ScriptTestResult): number {
    const index = this.tests.push(result) - 1;
    return index;
  }

  private publishTest(index: number) {
    this.hooks.test(index, this.tests[index]);
  }

  /** Called when the script has finished, to gather the results. */
  public collectOutput(error?: { message: string; line?: number }): ScriptRunOutput {
    // Legacy style: tests["name"] = true/false
    for (const [name, value] of Object.entries(this.legacyTests)) {
      const index = this.recordTest({ name, passed: !!value, error: value ? undefined : 'expected a truthy value' });
      this.publishTest(index);
    }

    const stringify = (values: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(values).map(([key, value]) => [key, stringifyVariable(value)]));
    const cloneable = (values: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(values).map(([key, value]) => {
        if (value === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof value)) {
          return [key, value];
        }
        try {
          return [key, JSON.parse(JSON.stringify(value))];
        } catch {
          return [key, String(value)];
        }
      }));

    return {
      variables: {
        environmentName: this.input.variables.environmentName,
        environment: stringify(this.environment.values),
        globals: stringify(this.globalScope.values),
        collection: stringify(this.collection.values),
        local: cloneable(this.local)
      },
      request: {
        method: String(this.request.method ?? 'GET'),
        url: String(this.request.url ?? ''),
        headers: Object.fromEntries(Object.entries(this.request.headers ?? {}).map(([key, value]) => [key, String(value)])),
        body: typeof this.request.body === 'string' ? this.request.body : formatValue(this.request.body)
      },
      cookies: this.jar.all(),
      skipRequest: this.skipRequest,
      nextRequest: this.nextRequest,
      error
    };
  }

  public dispose() {
    this.timers.forEach(handle => {
      real.clearTimeout(handle as NodeJS.Timeout);
      real.clearImmediate(handle as NodeJS.Immediate);
    });
    this.timers.clear();
  }

  // ---------------------------------------------------------------- chai --

  private getChai(): any {
    if (!this.chai) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const chai = require('chai');
      if (!chai.__ferPlugin) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        chai.use(ferChaiPlugin(() => { const ajv = require('ajv'); return ajv.default ?? ajv; }));
        chai.__ferPlugin = true;
      }
      this.chai = chai;
    }
    return this.chai;
  }

  // ------------------------------------------------------------ response --

  private createResponse(response: ScriptResponse) {
    const getChai = () => this.getChai();
    const headers = new HeaderList(() => response.headers);
    const reason = response.statusText || STATUS_CODES[response.status] || '';
    const cookies = String(response.headers['set-cookie'] ?? '')
      .split('\n')
      .map(line => line.split(';')[0])
      .filter(pair => pair.includes('='))
      .map((pair): KeyValue => ({ key: pair.slice(0, pair.indexOf('=')).trim(), value: pair.slice(pair.indexOf('=') + 1).trim() }));
    const headerSize = Object.entries(response.headers).reduce((total, [key, value]) => total + key.length + String(value).length + 4, 0);

    const facade: Record<string, unknown> = {
      code: response.status,
      status: reason,
      headers,
      responseTime: response.timeMs,
      responseSize: response.size,
      cookies: new CookieList(cookies),
      text: () => response.body,
      json: (reviver?: (key: string, value: unknown) => unknown) => {
        try {
          return JSON.parse(response.body, reviver as any);
        } catch (error: any) {
          const failure = new Error(`The response body is not valid JSON: ${error?.message ?? error}`);
          failure.name = 'JSONError';
          throw failure;
        }
      },
      reason: () => reason,
      size: () => ({ body: response.size, header: headerSize, total: response.size + headerSize }),
      toJSON: () => ({ code: response.status, status: reason, header: headers.all(), body: response.body, responseTime: response.timeMs, responseSize: response.size })
    };
    Object.defineProperty(facade, 'to', {
      enumerable: false,
      get: () => getChai().expect(facade).to
    });
    return facade;
  }

  // ------------------------------------------------------------- request --

  private createRequest() {
    const request = this.request;
    const headers = new HeaderList(() => request.headers, store => { request.headers = store; });
    const url = new UrlFacade(() => String(request.url ?? ''), raw => { request.url = raw; });
    const body = {
      mode: 'raw',
      get raw() {
        return request.body;
      },
      set raw(value: unknown) {
        request.body = typeof value === 'string' ? value : formatValue(value);
      },
      isEmpty: () => !request.body,
      toString: () => request.body ?? '',
      toJSON: () => ({ mode: 'raw', raw: request.body }),
      /** Accepts text, { mode: 'raw', raw }, or any object (sent as JSON). */
      update: (next: any) => {
        if (typeof next === 'string') {
          request.body = next;
        } else if (next && typeof next === 'object' && 'raw' in next) {
          request.body = typeof next.raw === 'string' ? next.raw : JSON.stringify(next.raw);
        } else {
          request.body = next === undefined || next === null ? '' : JSON.stringify(next);
        }
      }
    };

    const facade = {
      id: this.input.info.requestId,
      name: this.input.info.requestName,
      get method() {
        return request.method;
      },
      set method(value: string) {
        request.method = String(value).toUpperCase();
      },
      get url() {
        return url;
      },
      set url(value: unknown) {
        request.url = String(value);
      },
      headers,
      body,
      auth: undefined,
      addHeader: (header: unknown) => headers.add(header),
      removeHeader: (name: string) => headers.remove(name),
      upsertHeader: (header: unknown) => headers.upsert(header),
      getHeaders: () => headers.toObject(),
      addQueryParams: (params: unknown) => url.addQueryParams(params),
      removeQueryParams: (names: unknown) => url.removeQueryParams(names),
      toJSON: () => ({ method: request.method, url: request.url, header: headers.all(), body: { mode: 'raw', raw: request.body } })
    };
    return facade;
  }

  // --------------------------------------------------------- sendRequest --

  /** Turns the argument of fer.sendRequest into method, URL, headers and body. */
  private normalizeOutgoing(spec: any): { method: string; url: string; headers: Record<string, string>; body?: string } {
    const resolve = (value: unknown) => this.replaceIn(value === undefined || value === null ? '' : String(value));

    if (typeof spec === 'string') {
      return { method: 'GET', url: resolve(spec), headers: {} };
    }
    if (!spec || typeof spec !== 'object') {
      throw new Error('fer.sendRequest needs a URL or a request object like { url, method, header, body }.');
    }

    const rawUrl = typeof spec.url === 'object' && spec.url !== null ? (spec.url.raw ?? String(spec.url)) : spec.url;
    if (!rawUrl) {
      throw new Error('fer.sendRequest: the request has no url.');
    }

    const headers: Record<string, string> = {};
    const headerSource = spec.header ?? spec.headers;
    if (Array.isArray(headerSource)) {
      headerSource.forEach((item: any) => {
        if (item && item.key && item.disabled !== true) {
          headers[resolve(item.key)] = resolve(item.value);
        }
      });
    } else if (typeof headerSource === 'string') {
      headerSource.split(/\r?\n/).forEach(line => {
        const index = line.indexOf(':');
        if (index > 0) {
          headers[resolve(line.slice(0, index).trim())] = resolve(line.slice(index + 1).trim());
        }
      });
    } else if (headerSource && typeof headerSource === 'object') {
      Object.entries(headerSource).forEach(([key, value]) => {
        headers[resolve(key)] = resolve(value);
      });
    }

    const hasHeader = (name: string) => Object.keys(headers).some(key => key.toLowerCase() === name);
    const setDefaultContentType = (value: string) => {
      if (!hasHeader('content-type')) {
        headers['Content-Type'] = value;
      }
    };
    const pairs = (items: any): Array<[string, string]> => {
      if (Array.isArray(items)) {
        return items.filter((item: any) => item && item.key !== undefined && item.disabled !== true).map((item: any) => [resolve(item.key), resolve(item.value)]);
      }
      if (items && typeof items === 'object') {
        return Object.entries(items).map(([key, value]) => [resolve(key), resolve(value)]);
      }
      return [];
    };

    let body: string | undefined;
    const bodySpec = spec.body ?? spec.data;
    if (typeof bodySpec === 'string') {
      body = resolve(bodySpec);
    } else if (bodySpec && typeof bodySpec === 'object') {
      const mode = bodySpec.mode ?? (bodySpec.raw !== undefined ? 'raw' : undefined);
      if (mode === 'raw') {
        if (typeof bodySpec.raw === 'string') {
          body = resolve(bodySpec.raw);
        } else {
          body = resolve(JSON.stringify(bodySpec.raw ?? ''));
          setDefaultContentType('application/json');
        }
      } else if (mode === 'urlencoded') {
        body = pairs(bodySpec.urlencoded).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
        setDefaultContentType('application/x-www-form-urlencoded');
      } else if (mode === 'formdata') {
        const boundary = `----FerFormBoundary${randomUUID().replace(/-/g, '')}`;
        body = pairs(bodySpec.formdata)
          .map(([key, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${key.replace(/"/g, '%22')}"\r\n\r\n${value}\r\n`)
          .join('') + `--${boundary}--\r\n`;
        headers[Object.keys(headers).find(key => key.toLowerCase() === 'content-type') ?? 'Content-Type'] = `multipart/form-data; boundary=${boundary}`;
      } else if (mode === 'graphql') {
        const graphql = bodySpec.graphql ?? {};
        let variables = graphql.variables;
        if (typeof variables === 'string' && variables.trim()) {
          try {
            variables = JSON.parse(resolve(variables));
          } catch {
            // leave as text
          }
        }
        body = JSON.stringify({ query: resolve(graphql.query), variables: variables || undefined, operationName: graphql.operationName });
        setDefaultContentType('application/json');
      } else if (mode === undefined) {
        // A plain object as body: send it as JSON.
        body = resolve(JSON.stringify(bodySpec));
        setDefaultContentType('application/json');
      }
    }

    return { method: String(spec.method ?? 'GET').toUpperCase(), url: resolve(rawUrl), headers, body };
  }

  private sendRequest(spec: unknown, callback?: (error: unknown, response?: unknown) => void): Promise<unknown> {
    this.pending++;
    const run = async () => {
      const outgoing = this.normalizeOutgoing(spec);
      const result = await this.http.send(outgoing, { ignoreSsl: this.input.network.ignoreSsl === true, cookieJar: this.jar });
      return this.createResponse({
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
        body: result.body,
        timeMs: result.timeMs,
        size: result.size
      });
    };

    const outcome = run();
    const finished = outcome.then(
      response => {
        if (typeof callback === 'function') {
          callback(null, response);
        }
        return response;
      },
      error => {
        if (typeof callback === 'function') {
          callback(error);
          return undefined;
        }
        throw error;
      }
    );

    // The script may ignore the returned promise when it uses a callback, so an
    // error thrown inside the callback must still fail the script.
    const tracked = finished.finally(() => {
      this.pending--;
    });
    if (typeof callback === 'function') {
      tracked.catch(error => this.reportAsyncError(error));
      return tracked.catch(() => undefined);
    }
    return tracked;
  }

  // ---------------------------------------------------------------- test --

  private createTestFunction() {
    const run = (name: unknown, body: unknown) => {
      const testName = String(name);
      const index = this.recordTest({ name: testName, passed: true });
      const finish = (error?: unknown) => {
        if (error !== undefined && error !== null && !(error instanceof SkipRequestSignal)) {
          this.tests[index] = { name: testName, passed: false, error: describeError(error) };
        }
        this.publishTest(index);
      };

      if (typeof body !== 'function') {
        finish(new Error('fer.test needs a function as its second argument'));
        return;
      }

      try {
        if (body.length >= 1) {
          // Callback style: fer.test('name', done => { ...; done(); })
          this.pending++;
          let called = false;
          const done = (error?: unknown) => {
            if (called) {
              return;
            }
            called = true;
            this.pending--;
            finish(error);
          };
          try {
            body(done);
          } catch (error) {
            done(error);
          }
          return;
        }

        const result = body();
        if (result && typeof result.then === 'function') {
          this.pending++;
          result.then(() => finish(), (error: unknown) => finish(error ?? new Error('rejected'))).finally(() => {
            this.pending--;
          });
          return;
        }
        finish();
      } catch (error) {
        finish(error);
      }
    };

    const test = (name: unknown, body: unknown) => {
      run(name, body);
    };
    test.skip = (name: unknown) => {
      const index = this.recordTest({ name: String(name), passed: true, skipped: true });
      this.publishTest(index);
    };
    test.index = () => this.tests.length;
    return test;
  }

  // -------------------------------------------------------------- timers --

  private createTimers() {
    const guard = (callback: unknown, args: unknown[]) => {
      try {
        if (typeof callback === 'function') {
          callback(...args);
        }
      } catch (error) {
        this.reportAsyncError(error);
      }
    };

    const release = (handle: any): boolean => {
      if (this.timers.delete(handle)) {
        this.pending--;
        return true;
      }
      return false;
    };

    return {
      setTimeout: (callback: unknown, delay?: number, ...args: unknown[]) => {
        this.pending++;
        const handle = real.setTimeout(() => {
          guard(callback, args);
          release(handle);
        }, Number(delay) || 0);
        this.timers.add(handle);
        return handle;
      },
      clearTimeout: (handle: any) => {
        if (release(handle)) {
          real.clearTimeout(handle);
        }
      },
      setInterval: (callback: unknown, delay?: number, ...args: unknown[]) => {
        this.pending++;
        const handle = real.setInterval(() => guard(callback, args), Math.max(1, Number(delay) || 0));
        this.timers.add(handle);
        return handle;
      },
      clearInterval: (handle: any) => {
        if (release(handle)) {
          real.clearInterval(handle);
        }
      },
      setImmediate: (callback: unknown, ...args: unknown[]) => {
        this.pending++;
        const handle = real.setImmediate(() => {
          guard(callback, args);
          release(handle);
        });
        this.timers.add(handle);
        return handle;
      },
      clearImmediate: (handle: any) => {
        if (release(handle)) {
          real.clearImmediate(handle);
        }
      }
    };
  }

  // ------------------------------------------------------------- cookies --

  private createCookies() {
    const jar = this.jar;
    const toUrl = (url: unknown) => parseHttpUrl(this.replaceIn(String(url ?? '')));
    const settle = <T>(callback: unknown, work: () => T): Promise<T> => {
      try {
        const value = work();
        if (typeof callback === 'function') {
          callback(null, value);
        }
        return Promise.resolve(value);
      } catch (error) {
        if (typeof callback === 'function') {
          callback(error);
          return Promise.resolve(undefined as T);
        }
        return Promise.reject(error);
      }
    };

    let current: KeyValue[] = [];
    try {
      current = jar.cookiesFor(toUrl(this.request.url)).map(cookie => ({ key: cookie.name, value: cookie.value }));
    } catch {
      // The URL is not complete yet; there are no cookies to show.
    }

    const cookies: any = new CookieList(current);
    cookies.jar = () => ({
      /** jar.set(url, name, value, callback?) or jar.set(url, { name, value, ... }, callback?) */
      set: (url: unknown, nameOrCookie: any, valueOrCallback?: unknown, maybeCallback?: unknown) => {
        const callback = typeof valueOrCallback === 'function' ? valueOrCallback : maybeCallback;
        return settle(callback, () => {
          const target = toUrl(url);
          const details = typeof nameOrCookie === 'object' && nameOrCookie !== null
            ? nameOrCookie
            : { name: nameOrCookie, value: valueOrCallback };
          const cookie: StoredCookie = {
            name: String(details.name ?? details.key),
            value: String(details.value ?? ''),
            domain: String(details.domain ?? target.hostname).replace(/^\./, '').toLowerCase(),
            hostOnly: details.domain === undefined,
            path: String(details.path ?? '/'),
            secure: details.secure === true,
            httpOnly: details.httpOnly === true,
            expires: details.expires ? new Date(details.expires).getTime() : undefined
          };
          jar.set(cookie);
          return { name: cookie.name, value: cookie.value };
        });
      },
      get: (url: unknown, name: string, callback?: unknown) =>
        settle(callback, () => jar.cookiesFor(toUrl(url)).find(cookie => cookie.name === name)?.value),
      getAll: (url: unknown, optionsOrCallback?: unknown, maybeCallback?: unknown) =>
        settle(typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback,
          () => jar.cookiesFor(toUrl(url)).map(cookie => ({ name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly }))),
      unset: (url: unknown, name: string, callback?: unknown) => settle(callback, () => jar.remove(toUrl(url), name)),
      clear: (url: unknown, callback?: unknown) => settle(callback, () => jar.removeAll(toUrl(url)))
    });
    return cookies;
  }

  // ------------------------------------------------------------- globals --

  /** Everything that is visible to a script as a global name. */
  public createGlobals(): Record<string, unknown> {
    const input = this.input;
    const response = input.phase === 'test' && input.response ? input.response : undefined;
    const responseFacade = response ? this.createResponse(response) : undefined;
    const requestFacade = this.createRequest();
    const timers = this.createTimers();
    const environment = this.environment;
    const globalScope = this.globalScope;
    const local = this.local;

    const variables = {
      has: (key: string) => this.lookup(String(key)) !== undefined,
      get: (key: string) => this.lookup(String(key)),
      set: (key: string, value: unknown) => {
        local[String(key)] = value;
      },
      unset: (key: string) => {
        delete local[String(key)];
      },
      toObject: () => ({ ...globalScope.values, ...this.collection.values, ...environment.values, ...local }),
      replaceIn: (template: unknown) => (typeof template === 'string' ? this.replaceIn(template) : template)
    };

    const expect: any = (value: unknown, message?: string) => this.getChai().expect(value, message);
    expect.fail = (...args: unknown[]) => this.getChai().expect.fail(...args);

    const notSupported = (feature: string) => () => {
      throw new Error(`${feature} is not available in Fer.`);
    };

    const fer: Record<string, unknown> = {
      info: {
        eventName: input.phase,
        iteration: input.info.iteration ?? 0,
        iterationCount: input.info.iterationCount ?? 1,
        requestName: input.info.requestName,
        requestId: input.info.requestId
      },
      environment,
      globals: globalScope,
      collectionVariables: this.collection,
      variables,
      iterationData: {
        has: () => false,
        get: () => undefined,
        toObject: () => ({}),
        toJSON: () => ({}),
        unset: () => undefined
      },
      request: requestFacade,
      response: responseFacade,
      cookies: this.createCookies(),
      test: this.createTestFunction(),
      expect,
      sendRequest: (spec: unknown, callback?: (error: unknown, response?: unknown) => void) => this.sendRequest(spec, callback),
      execution: {
        location: Object.assign([input.info.requestName], { current: input.info.requestName }),
        /**
         * While a folder is run: continue with the named request instead of the
         * next one in the list, or stop the run with null. A single send has no
         * "next" request, so there it only leaves a note.
         */
        setNextRequest: (name: string | null) => {
          this.nextRequest = name === null || name === undefined ? null : String(name);
          if (!input.info.inFolderRun) {
            this.hooks.log(`WARN: fer.execution.setNextRequest(${JSON.stringify(name)}) only has an effect while a folder is run.`);
          }
        },
        skipRequest: () => {
          if (input.phase !== 'prerequest') {
            throw new Error('fer.execution.skipRequest() can only be used in the pre script.');
          }
          this.skipRequest = true;
          throw new SkipRequestSignal();
        }
      },
      visualizer: {
        set: () => this.hooks.log('WARN: fer.visualizer is not available in Fer.'),
        clear: () => undefined
      },
      vault: { get: notSupported('fer.vault'), set: notSupported('fer.vault'), unset: notSupported('fer.vault') },
      require: notSupported('fer.require (the Postman package library)')
    };

    const print = (...values: unknown[]) => this.log(...values);
    const console = {
      log: print,
      info: print,
      debug: print,
      trace: print,
      warn: (...values: unknown[]) => this.hooks.log(`WARN: ${values.map(formatValue).join(' ')}`),
      error: (...values: unknown[]) => this.hooks.log(`ERROR: ${values.map(formatValue).join(' ')}`),
      table: (value: unknown) => this.log(value)
    };

    // The simple helpers Fer had before fer.* existed. They keep working.
    const check = (label: string, passed: boolean, details: string) => {
      this.hooks.log(`${label} - ${passed ? 'OK' : 'FAIL'} (${details})`);
      if (!passed) {
        throw new Error(label);
      }
    };
    const assert = {
      equal: (actual: unknown, expected: unknown, message?: string) =>
        check(message ?? 'assert.equal', actual === expected, `expected=${formatValue(expected)}, actual=${formatValue(actual)}`),
      notEqual: (actual: unknown, expected: unknown, message?: string) =>
        check(message ?? 'assert.notEqual', actual !== expected, `not expected=${formatValue(expected)}, actual=${formatValue(actual)}`),
      true: (value: unknown, message?: string) => check(message ?? 'assert.true', value === true, `actual=${formatValue(value)}`),
      false: (value: unknown, message?: string) => check(message ?? 'assert.false', value === false, `actual=${formatValue(value)}`),
      exists: (value: unknown, message?: string) => check(message ?? 'assert.exists', value !== undefined && value !== null, `actual=${formatValue(value)}`),
      contains: (haystack: unknown, needle: unknown, message?: string) => {
        const passed = typeof haystack === 'string' ? haystack.includes(String(needle)) : Array.isArray(haystack) && haystack.includes(needle);
        check(message ?? 'assert.contains', passed, `expected to contain=${formatValue(needle)}, actual=${formatValue(haystack)}`);
      }
    };
    const random = {
      uuid: () => randomUUID(),
      int: (min: number, max: number) => {
        const lower = Math.ceil(Math.min(min, max));
        const upper = Math.floor(Math.max(min, max));
        return Math.floor(Math.random() * (upper - lower + 1)) + lower;
      },
      string: (length = 12) => {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        return Array.from({ length: Math.max(0, Math.floor(length)) }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
      }
    };
    const legacyResponse = {
      status: response?.status ?? 0,
      statusText: response?.statusText ?? '',
      headers: response?.headers ?? {},
      body: response?.body ?? '',
      json: () => JSON.parse(response?.body ?? '')
    };

    const requireModule = (name: unknown) => {
      const target = ALLOWED_MODULES[String(name)];
      if (!target) {
        throw new Error(`Cannot find module '${name}'. Available: ${Object.keys(ALLOWED_MODULES).sort().join(', ')}.`);
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require(target);
    };

    // Old Postman style helpers (postman.setEnvironmentVariable, tests[...], responseBody, ...).
    const postman = {
      setEnvironmentVariable: (key: string, value: unknown) => environment.set(key, value),
      getEnvironmentVariable: (key: string) => environment.get(key),
      clearEnvironmentVariable: (key: string) => environment.unset(key),
      clearEnvironmentVariables: () => environment.clear(),
      setGlobalVariable: (key: string, value: unknown) => globalScope.set(key, value),
      getGlobalVariable: (key: string) => globalScope.get(key),
      clearGlobalVariable: (key: string) => globalScope.unset(key),
      clearGlobalVariables: () => globalScope.clear(),
      setNextRequest: (name: string | null) => (fer.execution as any).setNextRequest(name),
      getResponseHeader: (name: string) => (responseFacade?.headers as HeaderList | undefined)?.get(name),
      getResponseCookie: (name: string) => {
        const value = (responseFacade?.cookies as CookieList | undefined)?.get(name);
        return value === undefined ? undefined : { name, value };
      }
    };

    const globals: Record<string, unknown> = {
      fer,
      pm: fer,
      postman,
      console,
      print,
      require: requireModule,
      ...timers,
      // Fer's original helpers
      env: {
        get: (key: string) => environment.get(key),
        set: (key: string, value: unknown) => environment.set(key, value),
        delete: (key: string) => environment.unset(key)
      },
      request: this.request,
      response: legacyResponse,
      assert,
      random,
      // Old Postman globals
      tests: this.legacyTests,
      environment: environment.values,
      globals: globalScope.values,
      data: {},
      iteration: 0,
      responseBody: response?.body,
      responseHeaders: response?.headers,
      responseTime: response?.timeMs,
      responseCode: response ? { code: response.status, name: response.statusText || STATUS_CODES[response.status] || '', detail: '' } : undefined,
      xml2Json: (xml: string) => {
        let parsed: unknown;
        let failure: unknown;
        requireModule('xml2js').parseString(xml, { explicitArray: false, async: false, trim: true, mergeAttrs: false }, (error: unknown, result: unknown) => {
          failure = error;
          parsed = result;
        });
        if (failure) {
          throw failure;
        }
        return parsed;
      },
      // Useful platform pieces
      atob: (text: string) => Buffer.from(String(text), 'base64').toString('binary'),
      btoa: (text: string) => Buffer.from(String(text), 'binary').toString('base64'),
      Buffer,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      AbortController,
      structuredClone,
      queueMicrotask
    };

    // Libraries that used to be globals in Postman; loaded only when a script touches them.
    const lazy = (name: string, load: () => unknown) => {
      let cached: unknown;
      let loaded = false;
      Object.defineProperty(globals, name, {
        enumerable: true,
        configurable: true,
        get: () => {
          if (!loaded) {
            cached = load();
            loaded = true;
          }
          return cached;
        },
        set: value => {
          cached = value;
          loaded = true;
        }
      });
    };
    lazy('_', () => requireModule('lodash'));
    lazy('CryptoJS', () => requireModule('crypto-js'));
    lazy('moment', () => requireModule('moment'));
    lazy('tv4', () => requireModule('tv4'));
    lazy('cheerio', () => requireModule('cheerio'));

    return globals;
  }
}
