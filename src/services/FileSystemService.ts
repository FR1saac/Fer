import * as path from 'path';
import * as fs from 'fs/promises';
import {
  COLLECTION_VARIABLES_FILE,
  ENVIRONMENT_ROOT,
  EnvironmentFile,
  FOLDER_SETTINGS_FILE,
  FolderSettings,
  GLOBALS_FILE,
  REQUEST_ROOT,
  RequestFile,
  RequestTreeNode
} from '../types';

const ORDER_FILE = '_order.json';

type PathKind = 'file' | 'folder';
type OrderManifest = Record<string, string[]>;

export interface EnvironmentLoadResult {
  environments: EnvironmentFile[];
  /** Human readable problems, one per environment file that could not be read. */
  errors: string[];
}

/** Moves a file or folder to the OS trash. Falls back to a permanent delete when absent. */
export type TrashFunction = (absolutePath: string) => Promise<void>;

/**
 * All disk access for requests (`.request/`) and environments (`.environments/`).
 *
 * Every path that comes from the webview goes through `resolveRequestPath`,
 * which guarantees it stays inside the `.request` folder.
 */
export class FileSystemService {
  constructor(private readonly workspaceRoot: string, private readonly trash?: TrashFunction) {}

  // ---------------------------------------------------------------- paths --

  /** Normalizes a workspace relative path to forward slashes without a leading slash. */
  public static normalizeRelativePath(relativePath: string): string {
    return String(relativePath ?? '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  }

  /**
   * Validates a `.request/...` relative path and returns its absolute path.
   * Rejects anything that could escape the request folder (`..`, absolute paths).
   */
  public resolveRequestPath(relativePath: string, kind: PathKind = 'file'): string {
    const normalized = FileSystemService.normalizeRelativePath(relativePath);
    const segments = normalized.split('/');
    const insideRoot = segments[0] === REQUEST_ROOT;
    const safeSegments = segments.every(segment => segment !== '' && segment !== '.' && segment !== '..');

    if (!insideRoot || !safeSegments) {
      throw new Error(`Invalid request ${kind} path: ${relativePath}`);
    }
    if (kind === 'file') {
      if (segments.length < 2 || !normalized.toLowerCase().endsWith('.json')) {
        throw new Error(`Invalid request file path: ${relativePath}`);
      }
      if (segments[segments.length - 1].startsWith('_')) {
        throw new Error(`"${segments[segments.length - 1]}" is a reserved file name: request names cannot start with "_".`);
      }
    }
    return path.join(this.workspaceRoot, ...segments);
  }

  public requestFileAbsolutePath(relativePath: string): string {
    return this.resolveRequestPath(relativePath, 'file');
  }

  public environmentAbsolutePath(environmentId: string): string {
    if (!isSafeFileName(environmentId)) {
      throw new Error(`Invalid environment name: ${environmentId}`);
    }
    return path.join(this.workspaceRoot, ENVIRONMENT_ROOT, `${environmentId}.json`);
  }

  private static parentOf(relativePath: string): string {
    const parent = path.posix.dirname(FileSystemService.normalizeRelativePath(relativePath));
    return parent === '.' ? REQUEST_ROOT : parent;
  }

  private static baseOf(relativePath: string): string {
    return path.posix.basename(FileSystemService.normalizeRelativePath(relativePath));
  }

  private static kindOf(relativePath: string): PathKind {
    return relativePath.toLowerCase().endsWith('.json') ? 'file' : 'folder';
  }

  private async existsAbsolute(absolutePath: string): Promise<boolean> {
    try {
      await fs.access(absolutePath);
      return true;
    } catch {
      return false;
    }
  }

  public async requestPathExists(relativePath: string): Promise<boolean> {
    return this.existsAbsolute(this.resolveRequestPath(relativePath, FileSystemService.kindOf(relativePath)));
  }

  /** Returns a request path in `folder` that does not exist yet: name, name-2, name-3, ... */
  public async findAvailableRequestPath(folder: string, baseName: string): Promise<{ relativePath: string; name: string }> {
    for (let attempt = 1; ; attempt++) {
      const name = attempt === 1 ? baseName : `${baseName}-${attempt}`;
      const relativePath = `${folder}/${name}.json`;
      if (!(await this.requestPathExists(relativePath))) {
        return { relativePath, name };
      }
    }
  }

  // ------------------------------------------------------- order manifest --

  private orderManifestPath(): string {
    return path.join(this.workspaceRoot, REQUEST_ROOT, ORDER_FILE);
  }

  private async readOrderManifest(): Promise<OrderManifest> {
    try {
      const raw = await fs.readFile(this.orderManifestPath(), 'utf8');
      const parsed = JSON.parse(stripBom(raw));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const manifest: OrderManifest = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (Array.isArray(value)) {
          manifest[key] = value.filter((entry): entry is string => typeof entry === 'string');
        }
      }
      return manifest;
    } catch {
      return {};
    }
  }

  /** Applies `mutate` to the manifest and writes it back only when it actually changed. */
  private async updateOrderManifest(mutate: (manifest: OrderManifest) => void): Promise<void> {
    const manifest = await this.readOrderManifest();
    const before = JSON.stringify(manifest);
    mutate(manifest);
    if (JSON.stringify(manifest) === before) {
      return;
    }
    const filePath = this.orderManifestPath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }

  /** Keeps custom ordering intact when an item is renamed or moved. */
  private async manifestMoveEntry(oldPath: string, newPath: string): Promise<void> {
    const oldParent = FileSystemService.parentOf(oldPath);
    const newParent = FileSystemService.parentOf(newPath);
    const oldName = FileSystemService.baseOf(oldPath);
    const newName = FileSystemService.baseOf(newPath);

    await this.updateOrderManifest(manifest => {
      if (oldParent === newParent) {
        const list = manifest[oldParent];
        if (list) {
          manifest[oldParent] = list.map(name => (name === oldName ? newName : name));
        }
      } else {
        if (manifest[oldParent]) {
          manifest[oldParent] = manifest[oldParent].filter(name => name !== oldName);
        }
        if (manifest[newParent] && !manifest[newParent].includes(newName)) {
          manifest[newParent].push(newName);
        }
      }

      // A moved/renamed folder keeps the ordering of everything below it.
      for (const key of Object.keys(manifest)) {
        if (key === oldPath || key.startsWith(`${oldPath}/`)) {
          manifest[`${newPath}${key.slice(oldPath.length)}`] = manifest[key];
          delete manifest[key];
        }
      }
    });
  }

  private async manifestRemoveEntry(relativePath: string): Promise<void> {
    const parent = FileSystemService.parentOf(relativePath);
    const name = FileSystemService.baseOf(relativePath);
    await this.updateOrderManifest(manifest => {
      if (manifest[parent]) {
        manifest[parent] = manifest[parent].filter(entry => entry !== name);
      }
      for (const key of Object.keys(manifest)) {
        if (key === relativePath || key.startsWith(`${relativePath}/`)) {
          delete manifest[key];
        }
      }
    });
  }

  public async reorderChildren(parentPath: string, orderedNames: string[]): Promise<void> {
    const folderPath = this.resolveRequestPath(parentPath, 'folder');
    const entries = await fs.readdir(folderPath, { withFileTypes: true });
    const realNames = new Set(
      entries
        .filter(entry => (entry.isDirectory() || isRequestFileName(entry.name)))
        .map(entry => entry.name)
    );

    const cleanedOrder = Array.from(new Set(orderedNames.filter(name => realNames.has(name))));
    for (const name of realNames) {
      if (!cleanedOrder.includes(name)) {
        cleanedOrder.push(name);
      }
    }

    const key = FileSystemService.normalizeRelativePath(parentPath);
    await this.updateOrderManifest(manifest => {
      manifest[key] = cleanedOrder;
    });
  }

  // ------------------------------------------------------------- requests --

  private toDisplayName(fileName: string): string {
    return fileName.replace(/\.json$/i, '');
  }

  private normalizeRequestFile(raw: any, relativePath?: string): RequestFile {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('A request file must contain a JSON object.');
    }

    const legacyTests = typeof raw.scripts?.tests === 'string' ? raw.scripts.tests.trim() : '';
    const currentAfter = typeof raw.scripts?.after === 'string' ? raw.scripts.after : '';
    const after = legacyTests ? [legacyTests, currentAfter.trim()].filter(Boolean).join('\n\n') : currentAfter;

    const rawHeaders = raw.request?.headers;
    const headers = typeof rawHeaders === 'string'
      ? rawHeaders
      : rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)
        ? Object.fromEntries(Object.entries(rawHeaders).map(([key, value]) => [key, String(value)]))
        : {};

    const rawBody = raw.request?.body;
    const body = typeof rawBody === 'string'
      ? rawBody
      : rawBody === undefined || rawBody === null
        ? ''
        : JSON.stringify(rawBody, null, 2);

    return {
      name: typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : (relativePath ? this.toDisplayName(path.posix.basename(relativePath)) : 'request'),
      request: {
        method: typeof raw.request?.method === 'string' && raw.request.method.trim()
          ? raw.request.method.trim().toUpperCase()
          : 'GET',
        url: typeof raw.request?.url === 'string' ? raw.request.url : '',
        headers,
        body
      },
      scripts: {
        pre: typeof raw.scripts?.pre === 'string' ? raw.scripts.pre : '',
        after
      },
      ignoreSsl: raw.ignoreSsl === true,
      relativePath
    };
  }

  public async readRequestTree(): Promise<RequestTreeNode[]> {
    const root = path.join(this.workspaceRoot, REQUEST_ROOT);
    if (!(await this.existsAbsolute(root))) {
      return [];
    }
    const manifest = await this.readOrderManifest();
    return this.scanFolder(root, REQUEST_ROOT, manifest);
  }

  private async scanFolder(folderPath: string, relativeBase: string, manifest: OrderManifest): Promise<RequestTreeNode[]> {
    const entries = await fs.readdir(folderPath, { withFileTypes: true });

    const folderNames = entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
    const fileNames = entries
      .filter(entry => entry.isFile() && isRequestFileName(entry.name))
      .map(entry => entry.name);

    const defaultOrder = [
      ...[...folderNames].sort((left, right) => left.localeCompare(right)),
      ...[...fileNames].sort((left, right) => left.localeCompare(right))
    ];

    const manifestOrder = Array.isArray(manifest[relativeBase]) ? manifest[relativeBase] : [];
    const known = new Set(defaultOrder);
    const orderedNames = Array.from(new Set([
      ...manifestOrder.filter(name => known.has(name)),
      ...defaultOrder
    ]));

    const directoryNames = new Set(folderNames);

    return Promise.all(orderedNames.map(async (name): Promise<RequestTreeNode> => {
      const childRelativePath = path.posix.join(relativeBase, name);
      if (directoryNames.has(name)) {
        const folderNode: RequestTreeNode = {
          name,
          type: 'folder',
          relativePath: childRelativePath,
          children: await this.scanFolder(path.join(folderPath, name), childRelativePath, manifest)
        };
        const scripts = (await this.readFolderSettings(childRelativePath)).scripts;
        if (scripts.pre.trim() || scripts.after.trim()) {
          folderNode.hasScripts = true;
        }
        return folderNode;
      }

      const node: RequestTreeNode = {
        name: this.toDisplayName(name),
        type: 'request',
        relativePath: childRelativePath
      };
      try {
        node.method = (await this.readRequestFile(childRelativePath)).request.method;
      } catch {
        node.invalid = true;
      }
      return node;
    }));
  }

  public async readRequestFile(relativePath: string): Promise<RequestFile> {
    const filePath = this.resolveRequestPath(relativePath, 'file');
    const data = await fs.readFile(filePath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripBom(data));
    } catch (error: any) {
      throw new Error(`"${relativePath}" is not valid JSON: ${error?.message ?? error}`);
    }
    return this.normalizeRequestFile(parsed, FileSystemService.normalizeRelativePath(relativePath));
  }

  public async writeRequestFile(relativePath: string, requestFile: RequestFile): Promise<void> {
    const filePath = this.resolveRequestPath(relativePath, 'file');
    const payload = {
      name: requestFile.name,
      request: {
        method: requestFile.request.method,
        url: requestFile.request.url,
        headers: requestFile.request.headers,
        body: requestFile.request.body
      },
      scripts: {
        pre: requestFile.scripts.pre,
        after: requestFile.scripts.after
      },
      ignoreSsl: requestFile.ignoreSsl === true
    };
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }

  /**
   * Renames a request file and rewrites its content (the request's `name`
   * always mirrors the file name). Works for case-only renames too.
   */
  public async renameRequestFile(oldPath: string, newPath: string, requestFile: RequestFile): Promise<void> {
    const oldAbsolute = this.resolveRequestPath(oldPath, 'file');
    const newAbsolute = this.resolveRequestPath(newPath, 'file');
    await fs.mkdir(path.dirname(newAbsolute), { recursive: true });
    await fs.rename(oldAbsolute, newAbsolute);
    await this.writeRequestFile(newPath, requestFile);
    await this.manifestMoveEntry(
      FileSystemService.normalizeRelativePath(oldPath),
      FileSystemService.normalizeRelativePath(newPath)
    );
  }

  public async createRequestFolder(relativePath: string): Promise<void> {
    const folderPath = this.resolveRequestPath(relativePath, 'folder');
    await fs.mkdir(folderPath, { recursive: true });
  }

  /** Renames or moves a folder. `newPath` is the full destination path. */
  public async renameRequestFolder(oldPath: string, newPath: string): Promise<void> {
    const oldFolder = this.resolveRequestPath(oldPath, 'folder');
    const newFolder = this.resolveRequestPath(newPath, 'folder');
    if (FileSystemService.normalizeRelativePath(oldPath) === REQUEST_ROOT) {
      throw new Error('The request root folder cannot be renamed.');
    }
    await fs.mkdir(path.dirname(newFolder), { recursive: true });
    await fs.rename(oldFolder, newFolder);
    await this.manifestMoveEntry(
      FileSystemService.normalizeRelativePath(oldPath),
      FileSystemService.normalizeRelativePath(newPath)
    );
  }

  /** Moves a request file into another folder, keeping its file name. Returns the new path. */
  public async moveRequestFile(requestPath: string, targetFolderPath: string): Promise<string> {
    const source = this.resolveRequestPath(requestPath, 'file');
    const destinationRelative = path.posix.join(
      FileSystemService.normalizeRelativePath(targetFolderPath),
      FileSystemService.baseOf(requestPath)
    );
    const destination = this.resolveRequestPath(destinationRelative, 'file');

    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rename(source, destination);
    await this.manifestMoveEntry(FileSystemService.normalizeRelativePath(requestPath), destinationRelative);
    return destinationRelative;
  }

  /** Moves a folder into another folder, keeping its name. Returns the new path. */
  public async moveRequestFolder(folderPath: string, targetFolderPath: string): Promise<string> {
    const destinationRelative = path.posix.join(
      FileSystemService.normalizeRelativePath(targetFolderPath),
      FileSystemService.baseOf(folderPath)
    );
    await this.renameRequestFolder(folderPath, destinationRelative);
    return destinationRelative;
  }

  /**
   * Copies a folder with everything in it next to the original, as "name-copy"
   * (or "name-copy-2", ... when that is taken). Returns the new path.
   */
  public async duplicateRequestFolder(folderPath: string): Promise<string> {
    const sourceRelative = FileSystemService.normalizeRelativePath(folderPath);
    if (sourceRelative === REQUEST_ROOT) {
      throw new Error('The request root folder cannot be duplicated.');
    }
    const source = this.resolveRequestPath(sourceRelative, 'folder');
    if (!(await fs.stat(source)).isDirectory()) {
      throw new Error(`"${folderPath}" is not a folder.`);
    }

    const parent = FileSystemService.parentOf(sourceRelative);
    const baseName = `${FileSystemService.baseOf(sourceRelative)}-copy`;
    let targetRelative = `${parent}/${baseName}`;
    for (let attempt = 2; await this.requestPathExists(targetRelative); attempt++) {
      targetRelative = `${parent}/${baseName}-${attempt}`;
    }

    await fs.cp(source, this.resolveRequestPath(targetRelative, 'folder'), { recursive: true, errorOnExist: true, force: false });

    // The copy keeps the custom order of its content and sits right after the original.
    await this.updateOrderManifest(manifest => {
      for (const key of Object.keys(manifest)) {
        if (key === sourceRelative || key.startsWith(`${sourceRelative}/`)) {
          manifest[`${targetRelative}${key.slice(sourceRelative.length)}`] = [...manifest[key]];
        }
      }
    });
    await this.placeAfter(sourceRelative, targetRelative);
    return targetRelative;
  }

  /**
   * Puts `newPath` right after `originalPath` in their folder's custom order.
   * Does nothing when that folder has no custom order (then names sort alphabetically).
   */
  public async placeAfter(originalPath: string, newPath: string): Promise<void> {
    const parent = FileSystemService.parentOf(originalPath);
    const originalName = FileSystemService.baseOf(originalPath);
    const newName = FileSystemService.baseOf(newPath);
    await this.updateOrderManifest(manifest => {
      const list = manifest[parent];
      if (!list || !list.includes(originalName)) {
        return;
      }
      const withoutNew = list.filter(name => name !== newName);
      withoutNew.splice(withoutNew.indexOf(originalName) + 1, 0, newName);
      manifest[parent] = withoutNew;
    });
  }

  public async deleteRequestFile(relativePath: string): Promise<void> {
    await this.remove(this.resolveRequestPath(relativePath, 'file'));
    await this.manifestRemoveEntry(FileSystemService.normalizeRelativePath(relativePath));
  }

  public async deleteRequestFolder(relativePath: string): Promise<void> {
    const normalized = FileSystemService.normalizeRelativePath(relativePath);
    if (normalized === REQUEST_ROOT) {
      throw new Error('The request root folder cannot be deleted.');
    }
    await this.remove(this.resolveRequestPath(relativePath, 'folder'));
    await this.manifestRemoveEntry(normalized);
  }

  private async remove(absolutePath: string): Promise<void> {
    if (!(await this.existsAbsolute(absolutePath))) {
      return;
    }
    if (this.trash) {
      try {
        await this.trash(absolutePath);
        return;
      } catch {
        // No trash available (e.g. some remote file systems): delete permanently.
      }
    }
    await fs.rm(absolutePath, { recursive: true, force: true });
  }

  // --------------------------------------------------------- environments --

  public async readEnvironments(): Promise<EnvironmentLoadResult> {
    const root = path.join(this.workspaceRoot, ENVIRONMENT_ROOT);
    const result: EnvironmentLoadResult = { environments: [], errors: [] };
    if (!(await this.existsAbsolute(root))) {
      return result;
    }

    const entries = await fs.readdir(root, { withFileTypes: true });
    const fileNames = entries
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json') && !entry.name.startsWith('_'))
      .map(entry => entry.name)
      .sort((left, right) => left.localeCompare(right));

    for (const fileName of fileNames) {
      try {
        const contents = await fs.readFile(path.join(root, fileName), 'utf8');
        const parsed = JSON.parse(stripBom(contents));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('expected a JSON object');
        }
        const rawValues = parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values)
          ? parsed.values
          : {};
        result.environments.push({
          ...parsed,
          id: fileName.replace(/\.json$/i, ''),
          values: Object.fromEntries(
            Object.entries(rawValues).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])
          )
        });
      } catch (error: any) {
        result.errors.push(`Environment file "${ENVIRONMENT_ROOT}/${fileName}" was skipped: ${error?.message ?? error}`);
      }
    }
    return result;
  }

  public async writeEnvironmentFile(environment: EnvironmentFile): Promise<void> {
    const filePath = this.environmentAbsolutePath(environment.id);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(environment, null, 2) + '\n', 'utf8');
  }

  // ------------------------------------------------------ folder settings --

  /** Where a folder keeps its own scripts. Works for the root folder too. */
  public folderSettingsAbsolutePath(folderPath: string): string {
    return path.join(this.resolveRequestPath(folderPath, 'folder'), FOLDER_SETTINGS_FILE);
  }

  /** The scripts of a folder. A folder without a settings file has empty scripts. */
  public async readFolderSettings(folderPath: string): Promise<FolderSettings> {
    const empty: FolderSettings = { scripts: { pre: '', after: '' } };
    let contents: string;
    try {
      contents = await fs.readFile(this.folderSettingsAbsolutePath(folderPath), 'utf8');
    } catch {
      return empty;
    }
    try {
      const parsed = JSON.parse(stripBom(contents));
      return {
        scripts: {
          pre: typeof parsed?.scripts?.pre === 'string' ? parsed.scripts.pre : '',
          after: typeof parsed?.scripts?.after === 'string' ? parsed.scripts.after : ''
        }
      };
    } catch {
      // A broken settings file must not stop requests from being sent.
      return empty;
    }
  }

  /** Saves the scripts of a folder. With both scripts empty the settings file is removed. */
  public async writeFolderSettings(folderPath: string, settings: FolderSettings): Promise<void> {
    const filePath = this.folderSettingsAbsolutePath(folderPath);
    const scripts = {
      pre: typeof settings?.scripts?.pre === 'string' ? settings.scripts.pre : '',
      after: typeof settings?.scripts?.after === 'string' ? settings.scripts.after : ''
    };
    if (!scripts.pre.trim() && !scripts.after.trim()) {
      await fs.rm(filePath, { force: true });
      return;
    }
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ scripts }, null, 2) + '\n', 'utf8');
  }

  /**
   * The folders a request sits in, from the root down to its own folder,
   * e.g. ".request", ".request/auth", ".request/auth/admin".
   */
  public static ancestorFolders(requestPath: string): string[] {
    const segments = FileSystemService.normalizeRelativePath(requestPath).split('/').slice(0, -1);
    return segments.map((_segment, index) => segments.slice(0, index + 1).join('/'));
  }

  // ------------------------------------------- globals & collection variables --

  /** Where the variables of a shared scope are stored. */
  public sharedVariablesAbsolutePath(scope: 'globals' | 'collection'): string {
    return scope === 'globals'
      ? path.join(this.workspaceRoot, ENVIRONMENT_ROOT, GLOBALS_FILE)
      : path.join(this.workspaceRoot, REQUEST_ROOT, COLLECTION_VARIABLES_FILE);
  }

  /** Reads `{ "values": { ... } }`. A missing file means no variables. */
  public async readSharedVariables(scope: 'globals' | 'collection'): Promise<{ values: Record<string, string>; error?: string }> {
    const filePath = this.sharedVariablesAbsolutePath(scope);
    let contents: string;
    try {
      contents = await fs.readFile(filePath, 'utf8');
    } catch {
      return { values: {} };
    }
    try {
      const parsed = JSON.parse(stripBom(contents));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('expected a JSON object');
      }
      const rawValues = parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values) ? parsed.values : {};
      return {
        values: Object.fromEntries(Object.entries(rawValues).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))
      };
    } catch (error: any) {
      const label = `${path.basename(path.dirname(filePath))}/${path.basename(filePath)}`;
      return { values: {}, error: `Variables file "${label}" was skipped: ${error?.message ?? error}` };
    }
  }

  public async writeSharedVariables(scope: 'globals' | 'collection', values: Record<string, string>): Promise<void> {
    const filePath = this.sharedVariablesAbsolutePath(scope);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ values }, null, 2) + '\n', 'utf8');
  }
}

/** True for names that are safe as a single file/folder name on every OS. */
export function isSafeFileName(name: string): boolean {
  return /^[\p{L}\p{N}._-]+$/u.test(name) && !/^\.+$/.test(name);
}

/**
 * Turns free text into a safe file/folder name: anything that is not a letter,
 * a digit, ".", "_" or "-" becomes "-". Returns '' when nothing usable is left.
 */
export function sanitizeFileName(name: string): string {
  // A leading "_" is reserved for Fer's own files (_order.json, _globals.json, ...).
  const sanitized = String(name ?? '').trim().replace(/[^\p{L}\p{N}._-]/gu, '-').replace(/^_+/, '');
  return /^[.-]*$/.test(sanitized) ? '' : sanitized;
}

/** Request files are .json files; names starting with "_" are Fer's own files (_order.json, _variables.json). */
function isRequestFileName(fileName: string): boolean {
  return fileName.toLowerCase().endsWith('.json') && !fileName.startsWith('_');
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
