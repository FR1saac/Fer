import { request as httpRequest, Agent as HttpAgent, IncomingHttpHeaders, STATUS_CODES } from 'http';
import { request as httpsRequest, Agent as HttpsAgent } from 'https';
import { URL } from 'url';
import * as zlib from 'zlib';
import { CookieJar } from './CookieJar';

export interface OutgoingRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface SendOptions {
  ignoreSsl?: boolean;
  signal?: AbortSignal;
  /**
   * When given, cookies the server sets are remembered (also on redirects) and
   * sent back, unless the request already has its own Cookie header.
   */
  cookieJar?: CookieJar;
}

export interface RequestResult {
  status: number;
  statusText: string;
  /** Total time including redirects. */
  timeMs: number;
  /** Size of the (decompressed) response body in bytes. */
  size: number;
  headers: Record<string, string>;
  body: string;
  /** The URL that produced the response, after following redirects. */
  finalUrl: string;
}

export class RequestCancelledError extends Error {
  constructor() {
    super('Request cancelled.');
    this.name = 'RequestCancelledError';
  }
}

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

function optionalRequire(moduleName: string): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(moduleName);
  } catch {
    return undefined;
  }
}

interface HopResult {
  statusCode: number;
  statusMessage: string;
  headers: IncomingHttpHeaders;
  rawBody: Buffer;
}

/** Sends an already prepared HTTP request. Knows nothing about variables or scripts. */
export class RequestService {
  private proxyOverride: string | undefined;
  private timeoutMs = DEFAULT_TIMEOUT_MS;
  private userAgent = 'Fer';

  /** Explicit proxy URL (e.g. VS Code's `http.proxy` setting). Empty clears it. */
  public setProxyOverride(proxyUrl: string | undefined) {
    this.proxyOverride = proxyUrl && proxyUrl.trim() ? proxyUrl.trim() : undefined;
  }

  public setTimeoutMs(timeoutMs: number | undefined) {
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      this.timeoutMs = timeoutMs;
    }
  }

  public setUserAgent(userAgent: string) {
    this.userAgent = userAgent;
  }

  public async send(request: OutgoingRequest, options: SendOptions = {}): Promise<RequestResult> {
    const start = Date.now();
    let url = parseHttpUrl(request.url);
    let method = request.method.toUpperCase();
    let body = request.body ? request.body : undefined;
    let headers = { ...request.headers };

    for (let redirectCount = 0; ; redirectCount++) {
      const hopHeaders = this.withDefaultHeaders(headers, body);
      if (options.cookieJar && !Object.keys(hopHeaders).some(key => key.toLowerCase() === 'cookie')) {
        const cookieHeader = options.cookieJar.cookieHeaderFor(url);
        if (cookieHeader) {
          hopHeaders.Cookie = cookieHeader;
        }
      }

      const hop = await this.requestOnce(url, method, hopHeaders, body, options);
      options.cookieJar?.storeFromResponse(url, hop.headers['set-cookie']);

      const location = hop.headers.location;
      if (REDIRECT_STATUSES.includes(hop.statusCode) && location) {
        if (redirectCount >= MAX_REDIRECTS) {
          throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}).`);
        }

        const nextUrl = new URL(location, url);
        if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
          throw new Error(`Redirect to unsupported protocol "${nextUrl.protocol}".`);
        }

        // Like browsers and curl: 303 always becomes GET, 301/302 turn a POST into
        // a GET, and 307/308 replay the request unchanged.
        const becomesGet = hop.statusCode === 303
          ? method !== 'GET' && method !== 'HEAD'
          : (hop.statusCode === 301 || hop.statusCode === 302) && method === 'POST';
        if (becomesGet) {
          method = 'GET';
          body = undefined;
          headers = withoutHeaders(headers, ['content-type', 'content-length', 'transfer-encoding']);
        }

        // Never leak credentials or a pinned Host header to a different origin.
        headers = withoutHeaders(headers, ['host']);
        if (nextUrl.host !== url.host || nextUrl.protocol !== url.protocol) {
          headers = withoutHeaders(headers, ['authorization', 'cookie', 'proxy-authorization']);
        }

        url = nextUrl;
        continue;
      }

      const decoded = decodeBody(hop.rawBody, hop.headers);
      return {
        status: hop.statusCode,
        statusText: hop.statusMessage || STATUS_CODES[hop.statusCode] || '',
        timeMs: Date.now() - start,
        size: decoded.length,
        headers: normalizeHeaders(hop.headers),
        body: decodeText(decoded, hop.headers['content-type']),
        finalUrl: url.toString()
      };
    }
  }

  private withDefaultHeaders(headers: Record<string, string>, body: string | undefined): Record<string, string> {
    const result = { ...headers };
    const has = (name: string) => Object.keys(result).some(key => key.toLowerCase() === name);

    if (!has('user-agent')) {
      result['User-Agent'] = this.userAgent;
    }
    if (!has('accept')) {
      result.Accept = '*/*';
    }
    if (body !== undefined && !has('content-length') && !has('transfer-encoding')) {
      result['Content-Length'] = String(Buffer.byteLength(body, 'utf8'));
    }
    return result;
  }

  private resolveProxyForUrl(url: URL): string | undefined {
    const env = process.env;
    const noProxy = env.NO_PROXY || env.no_proxy;
    if (noProxy && matchesNoProxy(url.hostname, noProxy)) {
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

  private requestOnce(
    url: URL,
    method: string,
    headers: Record<string, string>,
    body: string | undefined,
    options: SendOptions
  ): Promise<HopResult> {
    const isHttps = url.protocol === 'https:';
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const rejectUnauthorized = !options.ignoreSsl;
    const agent = this.createAgent(url, this.resolveProxyForUrl(url), rejectUnauthorized);
    const timeoutMs = this.timeoutMs;
    const signal = options.signal;

    return new Promise<HopResult>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new RequestCancelledError());
        return;
      }

      let settled = false;

      const onAbort = () => req.destroy(new RequestCancelledError());

      const settle = (action: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        try {
          agent?.destroy?.();
        } catch {
          // ignore agent teardown errors
        }
        action();
      };

      const req = requestFn({
        protocol: url.protocol,
        // WHATWG URLs keep the brackets around IPv6 hosts; Node wants them removed.
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers,
        agent,
        timeout: timeoutMs,
        rejectUnauthorized
      } as any, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        response.on('error', error => settle(() => reject(error)));
        response.on('close', () => {
          if (!response.complete) {
            settle(() => reject(new Error('The server closed the connection before the response was complete.')));
          }
        });
        response.on('end', () => {
          settle(() => resolve({
            statusCode: response.statusCode ?? 0,
            statusMessage: response.statusMessage ?? '',
            headers: response.headers,
            rawBody: Buffer.concat(chunks)
          }));
        });
      });

      req.on('timeout', () => {
        const waited = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs} ms`;
        req.destroy(new Error(
          `Request timed out after ${waited} waiting for ${url.host}. ` +
          `On a restricted or corporate network this usually means a proxy is required ` +
          `(set VS Code's "http.proxy" or the HTTPS_PROXY environment variable), or the host is unreachable.`
        ));
      });
      req.on('error', error => settle(() => reject(describeNetworkError(error, url))));
      signal?.addEventListener('abort', onAbort, { once: true });

      if (body !== undefined) {
        req.write(body);
      }
      req.end();
    });
  }
}

/**
 * Parses a URL for sending. A URL without a scheme ("localhost:3000/users",
 * "example.com/api") is treated as http://, the way browsers and curl do.
 */
export function parseHttpUrl(rawUrl: string): URL {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('Request URL is empty.');
  }

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`"${trimmed}" is not a valid URL.`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${url.protocol}". Only http and https requests can be sent.`);
  }
  return url;
}

export function matchesNoProxy(hostname: string, noProxy: string): boolean {
  const entries = noProxy.split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);
  if (entries.includes('*')) {
    return true;
  }
  const host = hostname.toLowerCase();
  return entries.some(entry => {
    const bare = entry.replace(/^\*?\./, '').replace(/:\d+$/, '');
    return host === bare || host.endsWith(`.${bare}`);
  });
}

function withoutHeaders(headers: Record<string, string>, names: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!names.includes(key.toLowerCase())) {
      result[key] = value;
    }
  }
  return result;
}

function normalizeHeaders(rawHeaders: IncomingHttpHeaders): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) {
      continue;
    }
    // Multiple Set-Cookie headers must not be merged with "," (commas are valid inside cookies).
    headers[key.toLowerCase()] = Array.isArray(value) ? value.join(key.toLowerCase() === 'set-cookie' ? '\n' : ', ') : String(value);
  }
  return headers;
}

function decodeBody(raw: Buffer, headers: IncomingHttpHeaders): Buffer {
  if (!raw.length) {
    return raw;
  }

  const encodings = String(headers['content-encoding'] ?? '')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
    .reverse();

  let current = raw;
  try {
    for (const encoding of encodings) {
      if (encoding === 'gzip' || encoding === 'x-gzip') {
        current = zlib.gunzipSync(current);
      } else if (encoding === 'deflate') {
        try {
          current = zlib.inflateSync(current);
        } catch {
          current = zlib.inflateRawSync(current);
        }
      } else if (encoding === 'br') {
        current = zlib.brotliDecompressSync(current);
      } else if (encoding !== 'identity') {
        return raw;
      }
    }
  } catch {
    // Not actually compressed the way the header claims: show the raw bytes.
    return raw;
  }
  return current;
}

function decodeText(buffer: Buffer, contentType: string | undefined): string {
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType ?? '')?.[1];
  if (charset && !/^utf-?8$/i.test(charset)) {
    try {
      return new TextDecoder(charset).decode(buffer);
    } catch {
      // Unknown charset label: fall back to UTF-8.
    }
  }
  return buffer.toString('utf8');
}

function describeNetworkError(error: any, url: URL): Error {
  if (error instanceof RequestCancelledError) {
    return error;
  }

  const code = error?.code as string | undefined;
  const host = url.host;
  let message: string | undefined;

  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      message = `Could not resolve host "${url.hostname}". Check the URL and your network connection.`;
      break;
    case 'ECONNREFUSED':
      message = `Connection refused by ${host}. Is the server running?`;
      break;
    case 'ECONNRESET':
      message = `The connection to ${host} was reset.`;
      break;
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'CERT_HAS_EXPIRED':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      message = `TLS certificate problem for ${host} (${code}). Enable "Ignore SSL for this request" if you trust this server.`;
      break;
  }

  if (!message) {
    return error instanceof Error ? error : new Error(String(error));
  }
  const described = new Error(message);
  (described as any).code = code;
  return described;
}
