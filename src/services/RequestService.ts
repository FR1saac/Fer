import { request as httpRequest } from 'http';
import { request as httpsRequest, Agent } from 'https';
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

export class RequestService {
  constructor(private environmentService: EnvironmentService) {}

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
    const compact = body.replace(/^\uFEFF/, '').trimStart();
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

  private async requestWithRedirect(url: URL, options: { method: string; headers: Record<string, string>; body?: string }, ignoreSsl: boolean, redirectCount: number): Promise<RequestResult> {
    if (redirectCount > 5) {
      throw new Error('Too many redirects');
    }

    const isHttps = url.protocol === 'https:';
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const agentOptions = isHttps ? { rejectUnauthorized: !ignoreSsl } : undefined;
    const agent = isHttps ? new Agent(agentOptions) : undefined;

    const requestOptions: any = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method: options.method,
      headers: options.headers,
      agent
    };

    const start = Date.now();
    const result = await new Promise<RequestResult>((resolve, reject) => {
      const req = requestFn(requestOptions, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        response.on('end', async () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
            const nextUrl = new URL(response.headers.location, url);
            resolve(this.requestWithRedirect(nextUrl, options, ignoreSsl, redirectCount + 1));
            return;
          }
          resolve({
            status: response.statusCode ?? 0,
            timeMs: Date.now() - start,
            size: Buffer.byteLength(body, 'utf8'),
            headers: this.normalizeHeaders(response.headers),
            body
          });
        });
      });

      req.on('error', reject);
      if (options.body) {
        req.write(options.body);
      }
      req.end();
    });

    return result;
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
