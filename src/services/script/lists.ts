/**
 * The list-like objects scripts work with: fer.request.headers,
 * fer.request.url, fer.request.url.query, fer.response.headers, fer.cookies.
 * They follow the shape of Postman's collection SDK (PropertyList, Url, ...).
 */

export interface KeyValue {
  key: string;
  value: string;
}

/** Accepts { key, value }, "Key: value" or ["Key", "value"]. */
function toKeyValue(item: any, separator: string): KeyValue | undefined {
  if (item === undefined || item === null) {
    return undefined;
  }
  if (typeof item === 'string') {
    const index = item.indexOf(separator);
    return index === -1
      ? { key: item.trim(), value: '' }
      : { key: item.slice(0, index).trim(), value: item.slice(index + separator.length).trim() };
  }
  if (Array.isArray(item)) {
    return item.length ? { key: String(item[0]), value: item[1] === undefined ? '' : String(item[1]) } : undefined;
  }
  if (typeof item === 'object' && (item.key !== undefined || item.name !== undefined)) {
    const value = item.value;
    return { key: String(item.key ?? item.name), value: value === undefined || value === null ? '' : String(value) };
  }
  return undefined;
}

/** Shared behaviour of the key/value lists. Subclasses provide read() and write(). */
abstract class KeyValueList {
  protected abstract read(): KeyValue[];
  protected abstract write(items: KeyValue[]): void;
  protected readonly caseSensitive: boolean = false;
  protected readonly separator: string = ':';
  protected readonly readOnly: boolean = false;

  private same(left: string, right: string): boolean {
    return this.caseSensitive ? left === right : left.toLowerCase() === right.toLowerCase();
  }

  private assertWritable() {
    if (this.readOnly) {
      throw new Error('This list is read-only.');
    }
  }

  /** Every item as { key, value }. */
  public all(): KeyValue[] {
    return this.read().map(item => ({ ...item }));
  }

  public get members(): KeyValue[] {
    return this.all();
  }

  public count(): number {
    return this.read().length;
  }

  /** The item with this name, or undefined. */
  public one(name: string): KeyValue | undefined {
    const found = this.read().find(item => this.same(item.key, String(name)));
    return found ? { ...found } : undefined;
  }

  /** The value for this name, or undefined. */
  public get(name: string): string | undefined {
    return this.one(name)?.value;
  }

  public has(name: string, value?: unknown): boolean {
    const found = this.one(name);
    if (!found) {
      return false;
    }
    return value === undefined ? true : found.value === String(value);
  }

  public indexOf(name: string): number {
    return this.read().findIndex(item => this.same(item.key, String(name)));
  }

  public idx(index: number): KeyValue | undefined {
    const found = this.read()[index];
    return found ? { ...found } : undefined;
  }

  public each(callback: (item: KeyValue, index: number) => void): void {
    this.all().forEach(callback);
  }

  public forEach(callback: (item: KeyValue, index: number) => void): void {
    this.each(callback);
  }

  public map<T>(callback: (item: KeyValue, index: number) => T): T[] {
    return this.all().map(callback);
  }

  public filter(callback: (item: KeyValue, index: number) => boolean): KeyValue[] {
    return this.all().filter(callback);
  }

  public find(callback: (item: KeyValue, index: number) => boolean): KeyValue | undefined {
    return this.all().find(callback);
  }

  public reduce<T>(callback: (accumulator: T, item: KeyValue, index: number) => T, initial: T): T {
    return this.all().reduce(callback, initial);
  }

  public toObject(): Record<string, string> {
    const result: Record<string, string> = {};
    this.read().forEach(item => {
      result[item.key] = item.value;
    });
    return result;
  }

  public toJSON(): KeyValue[] {
    return this.all();
  }

  public [Symbol.iterator](): Iterator<KeyValue> {
    return this.all()[Symbol.iterator]();
  }

  /** Adds an item, keeping existing ones with the same name. */
  public add(item: unknown): void {
    this.assertWritable();
    const entry = toKeyValue(item, this.separator);
    if (entry && entry.key) {
      this.write([...this.read(), entry]);
    }
  }

  public append(item: unknown): void {
    this.add(item);
  }

  public prepend(item: unknown): void {
    this.assertWritable();
    const entry = toKeyValue(item, this.separator);
    if (entry && entry.key) {
      this.write([entry, ...this.read()]);
    }
  }

  /** Adds the item, or replaces the value of the existing item with that name. */
  public upsert(item: unknown): void {
    this.assertWritable();
    const entry = toKeyValue(item, this.separator);
    if (!entry || !entry.key) {
      return;
    }
    const items = this.read();
    const index = items.findIndex(existing => this.same(existing.key, entry.key));
    if (index === -1) {
      items.push(entry);
    } else {
      items[index] = { key: items[index].key, value: entry.value };
    }
    this.write(items);
  }

  /** Removes items by name, or the items a predicate returns true for. */
  public remove(target: string | ((item: KeyValue) => boolean) | KeyValue): void {
    this.assertWritable();
    const predicate = typeof target === 'function'
      ? target
      : (item: KeyValue) => this.same(item.key, String(typeof target === 'string' ? target : target?.key));
    this.write(this.read().filter(item => !predicate(item)));
  }

  public clear(): void {
    this.assertWritable();
    this.write([]);
  }

  /** Replaces the whole list. Accepts an array of items or a plain object. */
  public populate(items: unknown): void {
    this.assertWritable();
    this.write([...this.read(), ...normalizeItems(items, this.separator)]);
  }

  public repopulate(items: unknown): void {
    this.assertWritable();
    this.write(normalizeItems(items, this.separator));
  }
}

function normalizeItems(items: unknown, separator: string): KeyValue[] {
  if (Array.isArray(items)) {
    return items.map(item => toKeyValue(item, separator)).filter((item): item is KeyValue => !!item && !!item.key);
  }
  if (items && typeof items === 'object') {
    return Object.entries(items as Record<string, unknown>).map(([key, value]) => ({ key, value: value === undefined || value === null ? '' : String(value) }));
  }
  return [];
}

/** Headers backed by a plain { name: value } object. */
export class HeaderList extends KeyValueList {
  protected readonly readOnly: boolean;

  constructor(private readonly getStore: () => Record<string, string>, private readonly setStore?: (store: Record<string, string>) => void) {
    super();
    this.readOnly = !setStore;
  }

  protected read(): KeyValue[] {
    return Object.entries(this.getStore() ?? {}).map(([key, value]) => ({ key, value: String(value) }));
  }

  protected write(items: KeyValue[]): void {
    const store: Record<string, string> = {};
    // A plain object holds one value per name: a later item replaces an earlier one.
    for (const item of items) {
      const existing = Object.keys(store).find(key => key.toLowerCase() === item.key.toLowerCase());
      if (existing && existing !== item.key) {
        delete store[existing];
      }
      store[item.key] = item.value;
    }
    this.setStore?.(store);
  }

  public toString(): string {
    return this.read().map(item => `${item.key}: ${item.value}`).join('\n');
  }
}

/** The query string of a URL, edited in place. */
export class QueryList extends KeyValueList {
  protected readonly caseSensitive = true;
  protected readonly separator = '=';

  constructor(private readonly getQuery: () => string, private readonly setQuery: (query: string) => void) {
    super();
  }

  protected read(): KeyValue[] {
    const query = this.getQuery();
    if (!query) {
      return [];
    }
    return query.split('&').filter(part => part !== '').map(part => {
      const index = part.indexOf('=');
      return index === -1 ? { key: part, value: '' } : { key: part.slice(0, index), value: part.slice(index + 1) };
    });
  }

  protected write(items: KeyValue[]): void {
    this.setQuery(items.map(item => (item.value === '' ? item.key : `${item.key}=${item.value}`)).join('&'));
  }

  public toString(): string {
    return this.getQuery();
  }
}

interface UrlParts {
  protocol: string;
  auth: string;
  host: string;
  port: string;
  path: string;
  query: string;
  hash: string;
}

/** Splits a URL without needing it to be valid; it may still contain {{variables}}. */
export function splitUrl(raw: string): UrlParts {
  const text = String(raw ?? '');
  const match = /^(?:([a-zA-Z][a-zA-Z0-9+.-]*):\/\/)?([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/s.exec(text);
  const [, protocol = '', authority = '', path = '', query = '', hash = ''] = match ?? [];

  let auth = '';
  let hostAndPort = authority;
  const at = authority.lastIndexOf('@');
  if (at !== -1) {
    auth = authority.slice(0, at);
    hostAndPort = authority.slice(at + 1);
  }

  let host = hostAndPort;
  let port = '';
  // A port is digits (or a {{variable}}) after the last colon; "[::1]" style hosts keep their colons.
  const portMatch = /^(.*):(\d+|\{\{[^{}]+\}\})$/.exec(hostAndPort);
  if (portMatch && !portMatch[1].endsWith(':')) {
    host = portMatch[1];
    port = portMatch[2];
  }

  return { protocol, auth, host, port, path, query, hash };
}

export function joinUrl(parts: UrlParts): string {
  return (parts.protocol ? `${parts.protocol}://` : '')
    + (parts.auth ? `${parts.auth}@` : '')
    + parts.host
    + (parts.port ? `:${parts.port}` : '')
    + parts.path
    + (parts.query ? `?${parts.query}` : '')
    + (parts.hash ? `#${parts.hash}` : '');
}

/** fer.request.url: reads and edits the URL text of the request. */
export class UrlFacade {
  public readonly query: QueryList;

  constructor(private readonly getRaw: () => string, private readonly setRaw: (raw: string) => void) {
    this.query = new QueryList(
      () => this.parts().query,
      query => this.update({ query })
    );
  }

  private parts(): UrlParts {
    return splitUrl(this.getRaw());
  }

  public get protocol(): string {
    return this.parts().protocol;
  }

  public set protocol(value: string) {
    this.update({ protocol: String(value ?? '').replace(/:\/\/$|:$/, '') });
  }

  /** The host as an array of its dot separated parts, like Postman. */
  public get host(): string[] {
    const host = this.parts().host;
    return host ? host.split('.') : [];
  }

  public set host(value: string[] | string) {
    this.update({ host: Array.isArray(value) ? value.join('.') : String(value ?? '') });
  }

  public get port(): string {
    return this.parts().port;
  }

  public set port(value: string) {
    this.update({ port: value === undefined || value === null ? '' : String(value) });
  }

  /** The path as an array of its segments. */
  public get path(): string[] {
    return this.parts().path.split('/').filter(segment => segment !== '');
  }

  public set path(value: string[] | string) {
    const path = Array.isArray(value) ? value.join('/') : String(value ?? '');
    this.update({ path: path && !path.startsWith('/') ? `/${path}` : path });
  }

  public get hash(): string {
    return this.parts().hash;
  }

  public set hash(value: string) {
    this.update({ hash: String(value ?? '').replace(/^#/, '') });
  }

  public getHost(): string {
    return this.parts().host;
  }

  public getRemote(): string {
    const parts = this.parts();
    return parts.port ? `${parts.host}:${parts.port}` : parts.host;
  }

  public getPath(): string {
    return this.parts().path || '/';
  }

  public getQueryString(): string {
    return this.parts().query;
  }

  public getPathWithQuery(): string {
    const parts = this.parts();
    return (parts.path || '/') + (parts.query ? `?${parts.query}` : '');
  }

  /** Replaces the URL, or some parts of it. */
  public update(next: string | Partial<UrlParts>): void {
    if (typeof next === 'string') {
      this.setRaw(next);
      return;
    }
    this.setRaw(joinUrl({ ...this.parts(), ...next }));
  }

  /** Accepts "a=1&b=2", [{ key, value }], or { a: 1 }. */
  public addQueryParams(params: unknown): void {
    if (typeof params === 'string') {
      params.split('&').filter(Boolean).forEach(part => this.query.add(part));
    } else if (Array.isArray(params)) {
      params.forEach(item => this.query.add(item));
    } else if (params && typeof params === 'object') {
      Object.entries(params as Record<string, unknown>).forEach(([key, value]) => this.query.add({ key, value }));
    }
  }

  public removeQueryParams(names: unknown): void {
    const list = Array.isArray(names) ? names : [names];
    list.forEach(name => this.query.remove(typeof name === 'string' ? name : String((name as any)?.key ?? '')));
  }

  public toString(): string {
    return this.getRaw();
  }

  public toJSON(): string {
    return this.getRaw();
  }
}

/** Cookies as a read-only name/value list (fer.cookies, fer.response.cookies). */
export class CookieList extends KeyValueList {
  protected readonly caseSensitive = true;
  protected readonly separator = '=';
  protected readonly readOnly = true;

  constructor(private readonly items: KeyValue[]) {
    super();
  }

  protected read(): KeyValue[] {
    return this.items;
  }

  protected write(): void {
    // read-only
  }

  public toString(): string {
    return this.items.map(item => `${item.key}=${item.value}`).join('; ');
  }
}
