"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestService = void 0;
const http_1 = require("http");
const https_1 = require("https");
const url_1 = require("url");
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_REDIRECTS = 5;
function optionalRequire(moduleName) {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require(moduleName);
    }
    catch {
        return undefined;
    }
}
class RequestService {
    constructor(environmentService) {
        this.environmentService = environmentService;
        this.timeoutMs = DEFAULT_TIMEOUT_MS;
    }
    /** Explicit proxy URL (e.g. VS Code's `http.proxy` setting). Empty clears it. */
    setProxyOverride(proxyUrl) {
        this.proxyOverride = proxyUrl && proxyUrl.trim() ? proxyUrl.trim() : undefined;
    }
    setTimeoutMs(timeoutMs) {
        if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
            this.timeoutMs = timeoutMs;
        }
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
        const compact = body.replace(/^﻿/, '').trimStart();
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
    resolveProxyForUrl(url) {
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
    matchesNoProxy(hostname, noProxy) {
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
    createAgent(url, proxyUrl, rejectUnauthorized) {
        const isHttps = url.protocol === 'https:';
        if (proxyUrl) {
            const mod = isHttps ? optionalRequire('https-proxy-agent') : optionalRequire('http-proxy-agent');
            const AgentCtor = mod && (mod.HttpsProxyAgent || mod.HttpProxyAgent || mod.default || mod);
            if (typeof AgentCtor === 'function') {
                try {
                    const parsed = new url_1.URL(proxyUrl);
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
                }
                catch {
                    // Fall through to a direct agent if the proxy agent cannot be constructed.
                }
            }
        }
        return isHttps ? new https_1.Agent({ rejectUnauthorized }) : new http_1.Agent();
    }
    async requestWithRedirect(url, options, ignoreSsl, redirectCount) {
        if (redirectCount > MAX_REDIRECTS) {
            throw new Error('Too many redirects');
        }
        const isHttps = url.protocol === 'https:';
        const requestFn = isHttps ? https_1.request : http_1.request;
        const rejectUnauthorized = !ignoreSsl;
        const proxyUrl = this.resolveProxyForUrl(url);
        const agent = this.createAgent(url, proxyUrl, rejectUnauthorized);
        const timeoutMs = this.timeoutMs;
        const start = Date.now();
        const outcome = await new Promise((resolve, reject) => {
            let settled = false;
            const requestOptions = {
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
                }
                catch {
                    // ignore agent teardown errors
                }
            };
            const settle = (action) => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                action();
            };
            const onTimeout = () => {
                const seconds = Math.round(timeoutMs / 1000);
                req.destroy(new Error(`Request timed out after ${seconds}s waiting for ${url.host}. ` +
                    `On a restricted or corporate network this usually means a proxy is required ` +
                    `(set VS Code's "http.proxy" or the HTTPS_PROXY environment variable), or the host is unreachable.`));
            };
            const req = requestFn(requestOptions, response => {
                const chunks = [];
                response.on('data', chunk => chunks.push(Buffer.from(chunk)));
                response.on('error', error => settle(() => reject(error)));
                response.on('end', () => {
                    const body = Buffer.concat(chunks).toString('utf8');
                    const statusCode = response.statusCode ?? 0;
                    if ([301, 302, 303, 307, 308].includes(statusCode) && response.headers.location) {
                        try {
                            const redirectTo = new url_1.URL(response.headers.location, url);
                            settle(() => resolve({ redirectTo }));
                        }
                        catch (error) {
                            settle(() => reject(error));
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
        return outcome.result;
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