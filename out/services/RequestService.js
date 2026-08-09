"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestService = void 0;
const http_1 = require("http");
const https_1 = require("https");
const url_1 = require("url");
class RequestService {
    constructor(environmentService) {
        this.environmentService = environmentService;
    }
    async send(requestFile, environmentId, ignoreSsl = false) {
        const runtimeVars = this.environmentService.getAllRuntimeValues();
        const urlString = this.environmentService.resolveVariables(requestFile.request.url, runtimeVars);
        const headers = this.resolveHeaders(requestFile.request.headers || {}, runtimeVars);
        const body = this.environmentService.resolveVariables(requestFile.request.body || '', runtimeVars);
        const { body: normalizedBody, headers: normalizedHeaders } = this.normalizeGraphqlRequest(body, headers);
        const url = new url_1.URL(urlString);
        return this.requestWithRedirect(url, {
            method: requestFile.request.method.toUpperCase(),
            headers: normalizedHeaders,
            body: normalizedBody || undefined
        }, ignoreSsl, 0);
    }
    normalizeGraphqlRequest(body, headers) {
        const trimmedBody = body.trim();
        if (!trimmedBody || !this.looksLikeGraphqlQuery(trimmedBody)) {
            return { body, headers };
        }
        const normalizedHeaders = { ...headers };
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
    looksLikeGraphqlQuery(body) {
        const compact = body.replace(/^\uFEFF/, '').trimStart();
        if (/^\{/.test(compact) || /^\[/.test(compact)) {
            try {
                JSON.parse(compact);
                return false;
            }
            catch {
                return true;
            }
        }
        return /^(mutation|query|subscription|fragment)\b/i.test(compact);
    }
    resolveHeaders(headers, runtime) {
        const parsedHeaders = typeof headers === 'string' ? this.parseHeadersText(headers) : headers;
        const result = {};
        for (const [key, value] of Object.entries(parsedHeaders || {})) {
            result[key] = this.environmentService.resolveVariables(String(value), runtime);
        }
        return result;
    }
    parseHeadersText(text) {
        const parseJson = (value) => JSON.parse(value);
        try {
            const parsed = parseJson(text);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('Headers JSON must be an object.');
            }
            return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]));
        }
        catch {
            const placeholderPrefix = '__FER_PLACEHOLDER__';
            const normalized = text.replace(/:\s*\{\{([^}]+)\}\}/g, (_match, key) => `: "${placeholderPrefix}${key}__"`);
            try {
                const parsed = parseJson(normalized);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error('Headers JSON must be an object.');
                }
                const restored = Object.fromEntries(Object.entries(parsed).map(([key, value]) => {
                    const textValue = String(value);
                    if (textValue.startsWith(placeholderPrefix) && textValue.endsWith('__')) {
                        return [key, `{{${textValue.slice(placeholderPrefix.length, -2)}}}`];
                    }
                    return [key, textValue];
                }));
                return restored;
            }
            catch {
                throw new Error('Headers must be valid JSON or JSON with placeholder values like {{apiKey}}.');
            }
        }
    }
    async requestWithRedirect(url, options, ignoreSsl, redirectCount) {
        if (redirectCount > 5) {
            throw new Error('Too many redirects');
        }
        const isHttps = url.protocol === 'https:';
        const requestFn = isHttps ? https_1.request : http_1.request;
        const agentOptions = isHttps ? { rejectUnauthorized: !ignoreSsl } : undefined;
        const agent = isHttps ? new https_1.Agent(agentOptions) : undefined;
        const requestOptions = {
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port || (isHttps ? 443 : 80),
            path: url.pathname + url.search,
            method: options.method,
            headers: options.headers,
            agent
        };
        const start = Date.now();
        const result = await new Promise((resolve, reject) => {
            const req = requestFn(requestOptions, response => {
                const chunks = [];
                response.on('data', chunk => chunks.push(Buffer.from(chunk)));
                response.on('end', async () => {
                    const body = Buffer.concat(chunks).toString('utf8');
                    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
                        const nextUrl = new url_1.URL(response.headers.location, url);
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
    normalizeHeaders(rawHeaders) {
        const headers = {};
        for (const key of Object.keys(rawHeaders)) {
            const value = rawHeaders[key];
            headers[key.toLowerCase()] = Array.isArray(value) ? value.join('; ') : String(value);
        }
        return headers;
    }
}
exports.RequestService = RequestService;
//# sourceMappingURL=RequestService.js.map