import { URL } from 'url';

export interface StoredCookie {
  name: string;
  value: string;
  /** Lower-case host the cookie belongs to. */
  domain: string;
  /** True when the cookie is only valid for exactly `domain` (no Domain attribute was sent). */
  hostOnly: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** Expiry as epoch milliseconds; undefined for a session cookie. */
  expires?: number;
}

/**
 * A small in-memory cookie jar: remembers the cookies servers set and gives
 * them back for later requests, the way a browser (and Postman) does.
 */
export class CookieJar {
  private cookies: StoredCookie[] = [];

  constructor(initial: StoredCookie[] = []) {
    this.cookies = initial.map(cookie => ({ ...cookie }));
  }

  /** All cookies that have not expired. */
  public all(): StoredCookie[] {
    this.removeExpired();
    return this.cookies.map(cookie => ({ ...cookie }));
  }

  public clear() {
    this.cookies = [];
  }

  /** Stores the cookies from the Set-Cookie headers of a response to `url`. */
  public storeFromResponse(url: string | URL, setCookieHeaders: string[] | string | undefined) {
    const headers = Array.isArray(setCookieHeaders) ? setCookieHeaders : setCookieHeaders ? [setCookieHeaders] : [];
    for (const header of headers) {
      const cookie = parseSetCookie(header, toUrl(url));
      if (cookie) {
        this.set(cookie);
      }
    }
  }

  public set(cookie: StoredCookie) {
    this.cookies = this.cookies.filter(existing =>
      !(existing.name === cookie.name && existing.domain === cookie.domain && existing.path === cookie.path));
    if (cookie.expires === undefined || cookie.expires > Date.now()) {
      this.cookies.push({ ...cookie });
    }
  }

  /** Removes a cookie by name for the host of `url`. */
  public remove(url: string | URL, name: string) {
    const host = toUrl(url).hostname.toLowerCase();
    this.cookies = this.cookies.filter(cookie => !(cookie.name === name && domainMatches(host, cookie)));
  }

  /** Removes every cookie that would be sent to `url`. */
  public removeAll(url: string | URL) {
    const host = toUrl(url).hostname.toLowerCase();
    this.cookies = this.cookies.filter(cookie => !domainMatches(host, cookie));
  }

  /** The cookies that apply to a request to `url`. */
  public cookiesFor(url: string | URL): StoredCookie[] {
    this.removeExpired();
    const target = toUrl(url);
    const host = target.hostname.toLowerCase();
    const isSecure = target.protocol === 'https:';
    return this.cookies
      .filter(cookie => domainMatches(host, cookie) && pathMatches(target.pathname || '/', cookie.path) && (!cookie.secure || isSecure))
      // Longer paths first, as browsers do.
      .sort((left, right) => right.path.length - left.path.length)
      .map(cookie => ({ ...cookie }));
  }

  /** The value for a `Cookie` request header, or undefined when no cookie applies. */
  public cookieHeaderFor(url: string | URL): string | undefined {
    const cookies = this.cookiesFor(url);
    return cookies.length ? cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ') : undefined;
  }

  private removeExpired() {
    const now = Date.now();
    this.cookies = this.cookies.filter(cookie => cookie.expires === undefined || cookie.expires > now);
  }
}

function toUrl(url: string | URL): URL {
  return typeof url === 'string' ? new URL(url) : url;
}

function domainMatches(host: string, cookie: StoredCookie): boolean {
  if (host === cookie.domain) {
    return true;
  }
  return !cookie.hostOnly && host.endsWith(`.${cookie.domain}`);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath || cookiePath === '/') {
    return true;
  }
  if (!requestPath.startsWith(cookiePath)) {
    return false;
  }
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

function defaultPath(requestPath: string): string {
  if (!requestPath.startsWith('/')) {
    return '/';
  }
  const lastSlash = requestPath.lastIndexOf('/');
  return lastSlash <= 0 ? '/' : requestPath.slice(0, lastSlash);
}

/** Parses one Set-Cookie header. Returns undefined when it is malformed or not allowed for this host. */
export function parseSetCookie(header: string, requestUrl: URL): StoredCookie | undefined {
  const parts = String(header ?? '').split(';');
  const pair = parts.shift() ?? '';
  const equals = pair.indexOf('=');
  if (equals <= 0) {
    return undefined;
  }

  const host = requestUrl.hostname.toLowerCase();
  const cookie: StoredCookie = {
    name: pair.slice(0, equals).trim(),
    value: pair.slice(equals + 1).trim(),
    domain: host,
    hostOnly: true,
    path: defaultPath(requestUrl.pathname),
    secure: false,
    httpOnly: false
  };
  if (!cookie.name) {
    return undefined;
  }

  let maxAge: number | undefined;
  for (const part of parts) {
    const separator = part.indexOf('=');
    const key = (separator === -1 ? part : part.slice(0, separator)).trim().toLowerCase();
    const value = separator === -1 ? '' : part.slice(separator + 1).trim();

    if (key === 'domain' && value) {
      const domain = value.replace(/^\./, '').toLowerCase();
      // A server may only set cookies for its own host or a parent domain of it.
      if (host !== domain && !host.endsWith(`.${domain}`)) {
        return undefined;
      }
      cookie.domain = domain;
      cookie.hostOnly = false;
    } else if (key === 'path' && value.startsWith('/')) {
      cookie.path = value;
    } else if (key === 'secure') {
      cookie.secure = true;
    } else if (key === 'httponly') {
      cookie.httpOnly = true;
    } else if (key === 'max-age' && /^-?\d+$/.test(value)) {
      maxAge = Number(value);
    } else if (key === 'expires') {
      const time = Date.parse(value);
      if (!Number.isNaN(time)) {
        cookie.expires = time;
      }
    }
  }

  if (maxAge !== undefined) {
    cookie.expires = maxAge <= 0 ? 0 : Date.now() + maxAge * 1000;
  }
  return cookie;
}
