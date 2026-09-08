import { request as httpRequest, Agent as HttpAgent } from 'http';
import { request as httpsRequest, Agent as HttpsAgent } from 'https';
import { URL } from 'url';
import { RequestFile } from '../types';
import { EnvironmentService } from './EnvironmentService';

export interface RequestResult {
  status: number;
  timeMs: number;
  size: number;
  headers: Record<string, string>;
  body: string;
}

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_REDIRECTS = 5;

function optionalRequire(moduleName: string): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(moduleName);
  } catch {
    return undefined;
  }
}

export class RequestService {
  private proxyOverride: string | undefined;
  private timeoutMs = DEFAULT_TIMEOUT_MS;

  constructor(private environmentService: EnvironmentService) {}

  /** Explicit proxy URL (e.g. VS Code's `http.proxy` setting). Empty clears it. */
  public setProxyOverride(proxyUrl: string | undefined) {
    this.proxyOverride = proxyUrl && proxyUrl.trim() ? proxyUrl.trim() : undefined;
  }

  public setTimeoutMs(timeoutMs: number | undefined) {
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      this.timeoutMs = timeoutMs;
    }
  }

  public async send(requestFile: RequestFile, environmentId: string, ignoreSsl = false): Promise<RequestResult> {
    const runtimeVars = this.environmentService.getAllRuntimeValues();
    const urlString = this.environmentService.resolveVariables(requestFile.request.url, runtimeVars);
    const headers = this.resolveHeaders(requestFile.request.headers || {}, runtimeVars);
    const body = this.environmentService.resolveVariables(requestFile.request.body || '', runtimeVars);
    const { body: normalizedBody, headers: normalizedHeaders } = this.normalizeGraphqlRequest(body, headers);

    const url = new URL(urlString);
    return this.requestWithRedirect(url, {
      method: requestFile.request.method.toUpperCase(),
      headers: normalizedHeaders,
      body: normalizedBody || undefined
    }, ignoreSsl, 0);
  }

  private normalizeGraphqlRequest(body: string, headers: Record<string, string>) {
    const trimmedBody = body.trim();
    if (!trimmedBody || !this.looksLikeGraphqlQuery(trimmedBody)) {
      return { body, headers };
    }

    const normalizedHeaders: Record<string, string> = { ...headers };
    const hasContentType = Object.keys(normalizedHeaders).some(key => key.toLowerCase() === 'content-type');
    if (!hasContentType) {
      normalizedHeaders['Content-Type'] = 'application/json';
    }

    const hasAccept = Object.keys(normalizedHeaders).some(key => key.toLowerCase() === 'accept');
    if (!hasAccept) {
      normalizedHeaders.Accept = 'application/json';
    }

    return {
      body: JSON.stringify({ query: trimmedBody }),
      headers: normalizedHeaders
    };
  }

  private looksLikeGraphqlQuery(body: string): boolean {
    const compact = body.replace(/^﻿/, '').trimStart();
    if (/^\{/.test(compact) || /^\[/.test(compact)) {
      try {
        JSON.parse(compact);
        return false;
      } catch {
        return true;
      }
    }

    return /^(mutation|query|subscription|fragment)\b/i.test(compact);
  }

  private resolveHeaders(headers: Record<string, string> | string, runtime: Record<string, string>) {
    const parsedHeaders = typeof headers === 'string' ? this.parseHeadersText(headers) : headers;
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsedHeaders || {})) {
      result[key] = this.environmentService.resolveVariables(String(value), runtime);
    }
    return result;
  }

  private parseHeadersText(text: string): Record<string, string> {
    const parseJson = (value: string) => JSON.parse(value);
    try {
      const parsed = parseJson(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Headers JSON must be an object.');
      }
      return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]));
    } catch {
      const placeholderPrefix = '__FER_PLACEHOLDER__';
      const normalized = text.replace(/:\s*\{\{([^}]+)\}\}/g, (_match, key) => `: "${placeholderPrefix}${key}__"`);
      try {
        const parsed = parseJson(normalized);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Headers JSON must be an object.');
        }
        const restored = Object.fromEntries(
          Object.entries(parsed).map(([key, value]) => {
            const textValue = String(value);
            if (textValue.startsWith(placeholderPrefix) && textValue.endsWith('__')) {
              return [key, `{{${textValue.slice(placeholderPrefix.length, -2)}}}`];
            }
            return [key, textValue];
          })
        );
        return restored;
      } catch {
        throw new Error('Headers must be valid JSON or JSON with placeholder values like {{apiKey}}.');
      }
    }
  }

  private resolveProxyForUrl(url: URL): string | undefined {
    const env = process.env;
    const noProxy = env.NO_PROXY || env.no_proxy;
    if (noProxy && this.matchesNoProxy(url.hostname, noProxy)) {
      return undefined;
    }

    if (this.proxyOverride) {
      return this.proxyOverride;
    }

    const isHttps = url.protocol === 'https:';
    const candidates = isHttps
      ? [env.HTTPS_PROXY, env.https_proxy, env.ALL_PROXY, env.all_proxy]
      : [env.HTTP_PROXY, env.http_proxy, env.ALL_PROXY, env.all_proxy];

    const found = candidates.find(value => !!value && value.trim());
    return found ? found.trim() : undefined;
  }

  private matchesNoProxy(hostname: string, noProxy: string): boolean {
    const entries = noProxy.split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);
    if (entries.includes('*')) {
      return true;
    }
    const host = hostname.toLowerCase();
    return entries.some(entry => {
      const bare = entry.replace(/^\./, '').replace(/:\d+$/, '');
      return host === bare || host.endsWith(`.${bare}`);
    });
  }

  private createAgent(url: URL, proxyUrl: string | undefined, rejectUnauthorized: boolean): any {
    const isHttps = url.protocol === 'https:';

    if (proxyUrl) {
      const mod = isHttps ? optionalRequire('https-proxy-agent') : optionalRequire('http-proxy-agent');
      const AgentCtor = mod && (mod.HttpsProxyAgent || mod.HttpProxyAgent || mod.default || mod);
      if (typeof AgentCtor === 'function') {
        try {
          const parsed = new URL(proxyUrl);
          return new AgentCtor({
            protocol: parsed.protocol,
            host: parsed.hostname,
            hostname: parsed.hostname,
            port: parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80),
            auth: parsed.username
              ? `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`
              : undefined,
            rejectUnauthorized
          });
        } catch {
          // Fall through to a direct agent if the proxy agent cannot be constructed.
        }
      }
    }

    return isHttps ? new HttpsAgent({ rejectUnauthorized }) : new HttpAgent();
  }

  private async requestWithRedirect(
    url: URL,
    options: { method: string; headers: Record<string, string>; body?: string },
    ignoreSsl: boolean,
    redirectCount: number
  ): Promise<RequestResult> {
    if (redirectCount > MAX_REDIRECTS) {
      throw new Error('Too many redirects');
    }

    const isHttps = url.protocol === 'https:';
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const rejectUnauthorized = !ignoreSsl;
    const proxyUrl = this.resolveProxyForUrl(url);
    const agent = this.createAgent(url, proxyUrl, rejectUnauthorized);
    const timeoutMs = this.timeoutMs;
    const start = Date.now();

    const outcome = await new Promise<{ result?: RequestResult; redirectTo?: URL }>((resolve, reject) => {
      let settled = false;

      const requestOptions: any = {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: options.method,
        headers: options.headers,
        agent,
        timeout: timeoutMs,
        rejectUnauthorized
      };

      const cleanup = () => {
        req.removeListener('timeout', onTimeout);
        try {
          agent?.destroy?.();
        } catch {
          // ignore agent teardown errors
        }
      };

      const settle = (action: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        action();
      };

      const onTimeout = () => {
        const seconds = Math.round(timeoutMs / 1000);
        req.destroy(new Error(
          `Request timed out after ${seconds}s waiting for ${url.host}. ` +
          `On a restricted or corporate network this usually means a proxy is required ` +
          `(set VS Code's "http.proxy" or the HTTPS_PROXY environment variable), or the host is unreachable.`
        ));
      };

      const req = requestFn(requestOptions, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        response.on('error', error => settle(() => reject(error)));
        response.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const statusCode = response.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(statusCode) && response.headers.location) {
            try {
              const redirectTo = new URL(response.headers.location as string, url);
              settle(() => resolve({ redirectTo }));
            } catch (error) {
              settle(() => reject(error as Error));
            }
            return;
          }
          settle(() => resolve({
            result: {
              status: statusCode,
              timeMs: Date.now() - start,
              size: Buffer.byteLength(body, 'utf8'),
              headers: this.normalizeHeaders(response.headers),
              body
            }
          }));
        });
      });

      req.on('timeout', onTimeout);
      req.on('error', error => settle(() => reject(error)));

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    });

    if (outcome.redirectTo) {
      return this.requestWithRedirect(outcome.redirectTo, options, ignoreSsl, redirectCount + 1);
    }

    return outcome.result as RequestResult;
  }

  private normalizeHeaders(rawHeaders: any): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const key of Object.keys(rawHeaders)) {
      const value = rawHeaders[key];
      headers[key.toLowerCase()] = Array.isArray(value) ? value.join('; ') : String(value);
    }
    return headers;
  }
}
