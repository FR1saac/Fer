import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { RequestTreeNode, RequestFile, EnvironmentFile } from '../types';

const ORDER_FILE = '_order.json';

export class FileSystemService {
  constructor(private workspaceRoot: vscode.Uri) {}

  private assertRequestPath(relativePath: string, kind: 'file' | 'folder' = 'file') {
    const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const validPrefix = normalized === '.request' || normalized.startsWith('.request/');
    const validFile = kind === 'folder' || normalized.toLowerCase().endsWith('.json');
    if (!validPrefix || !validFile) {
      throw new Error(`Invalid request ${kind} path: ${relativePath}`);
    }
    if (kind === 'file' && path.posix.basename(normalized) === ORDER_FILE) {
      throw new Error(`"${ORDER_FILE}" is a reserved file name.`);
    }
  }

  private orderManifestPath(): string {
    return path.join(this.workspaceRoot.fsPath, '.request', ORDER_FILE);
  }

  private async readOrderManifest(): Promise<Record<string, string[]>> {
    try {
      const raw = await fs.readFile(this.orderManifestPath(), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const manifest: Record<string, string[]> = {};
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

  private async writeOrderManifest(manifest: Record<string, string[]>): Promise<void> {
    const filePath = this.orderManifestPath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(manifest, null, 2), 'utf8');
  }

  public async reorderChildren(parentPath: string, orderedNames: string[]): Promise<void> {
    this.assertRequestPath(parentPath, 'folder');
    const folderPath = path.join(this.workspaceRoot.fsPath, parentPath);
    const entries = await fs.readdir(folderPath, { withFileTypes: true });
    const realNames = new Set(
      entries
        .filter(entry => (entry.isDirectory() || entry.name.toLowerCase().endsWith('.json')) && entry.name !== ORDER_FILE)
        .map(entry => entry.name)
    );

    const cleanedOrder = orderedNames.filter(name => realNames.has(name));
    for (const name of realNames) {
      if (!cleanedOrder.includes(name)) {
        cleanedOrder.push(name);
      }
    }

    const manifest = await this.readOrderManifest();
    manifest[parentPath] = cleanedOrder;
    await this.writeOrderManifest(manifest);
  }

  private toDisplayName(fileName: string): string {
    return fileName.replace(/\.json$/i, '');
  }

  private normalizeRequestFile(raw: any, relativePath?: string): RequestFile {
    const legacyTests = typeof raw?.scripts?.tests === 'string' ? raw.scripts.tests.trim() : '';
    const currentAfter = typeof raw?.scripts?.after === 'string' ? raw.scripts.after.trim() : '';

    return {
      name: typeof raw?.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : (relativePath ? this.toDisplayName(path.posix.basename(relativePath)) : 'request'),
      request: {
        method: raw?.request?.method ?? 'GET',
        url: raw?.request?.url ?? '',
        headers: raw?.request?.headers ?? {},
        body: raw?.request?.body ?? ''
      },
      scripts: {
        pre: raw?.scripts?.pre ?? '',
        after: [legacyTests, currentAfter].filter(Boolean).join('\n\n')
      },
      ignoreSsl: raw?.ignoreSsl === true,
      relativePath
    };
  }

  private async exists(uri: vscode.Uri): Promise<boolean> {
    try {
      await fs.access(uri.fsPath);
      return true;
    } catch {
      return false;
    }
  }

  public async readRequestTree(): Promise<RequestTreeNode[]> {
    const root = vscode.Uri.file(path.join(this.workspaceRoot.fsPath, '.request'));
    if (!(await this.exists(root))) {
      return [];
    }
    const manifest = await this.readOrderManifest();
    return this.scanFolder(root.fsPath, '.request', manifest);
  }

  private async scanFolder(folderPath: string, relativeBase: string, manifest: Record<string, string[]>): Promise<RequestTreeNode[]> {
    const entries = await fs.readdir(folderPath, { withFileTypes: true });

    const folderNames = entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
    const fileNames = entries
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json') && entry.name !== ORDER_FILE)
      .map(entry => entry.name);

    const defaultOrder = [
      ...[...folderNames].sort((left, right) => left.localeCompare(right)),
      ...[...fileNames].sort((left, right) => left.localeCompare(right))
    ];

    const manifestOrder = Array.isArray(manifest[relativeBase]) ? manifest[relativeBase] : [];
    const known = new Set(defaultOrder);
    const orderedNames = [
      ...manifestOrder.filter(name => known.has(name)),
      ...defaultOrder.filter(name => !manifestOrder.includes(name))
    ];

    const directoryNames = new Set(folderNames);
    const result: RequestTreeNode[] = [];

    for (const name of orderedNames) {
      const childRelativePath = path.posix.join(relativeBase, name);
      if (directoryNames.has(name)) {
        result.push({
          name,
          type: 'folder',
          relativePath: childRelativePath,
          children: await this.scanFolder(path.join(folderPath, name), childRelativePath, manifest)
        });
      } else {
        result.push({
          name: this.toDisplayName(name),
          type: 'request',
          relativePath: childRelativePath
        });
      }
    }

    return result;
  }

  public async readRequestFile(relativePath: string): Promise<RequestFile> {
    const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
    const data = await fs.readFile(filePath, 'utf8');
    return this.normalizeRequestFile(JSON.parse(data), relativePath);
  }

  public async readEnvironments(): Promise<EnvironmentFile[]> {
    const root = vscode.Uri.file(path.join(this.workspaceRoot.fsPath, '.environments'));
    if (!(await this.exists(root))) {
      return [];
    }
    const entries = await fs.readdir(root.fsPath, { withFileTypes: true });
    const result: EnvironmentFile[] = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
        const filePath = path.join(root.fsPath, entry.name);
        const contents = await fs.readFile(filePath, 'utf8');
        const parsed = JSON.parse(contents) as Partial<EnvironmentFile>;
        const fileNameId = entry.name.replace(/\.json$/i, '');
        result.push({
          ...parsed,
          id: fileNameId,
          values: parsed?.values && typeof parsed.values === 'object' ? parsed.values : {}
        });
      }
    }
    return result;
  }

  public async writeRequestFile(relativePath: string, requestFile: RequestFile): Promise<void> {
    this.assertRequestPath(relativePath, 'file');
    const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
    const payload = {
      name: requestFile.name,
      request: requestFile.request,
      scripts: requestFile.scripts,
      ignoreSsl: requestFile.ignoreSsl === true
    };
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
  }

  public async createRequestFile(relativePath: string, requestFile: RequestFile): Promise<void> {
    this.assertRequestPath(relativePath, 'file');
    await this.writeRequestFile(relativePath, requestFile);
  }

  public async createRequestFolder(relativePath: string): Promise<void> {
    this.assertRequestPath(relativePath, 'folder');
    const folderPath = path.join(this.workspaceRoot.fsPath, relativePath);
    await fs.mkdir(folderPath, { recursive: true });
  }

  public async deleteRequestFolder(relativePath: string): Promise<void> {
    this.assertRequestPath(relativePath, 'folder');
    const folderPath = path.join(this.workspaceRoot.fsPath, relativePath);
    await fs.rm(folderPath, { recursive: true, force: true });
  }

  public async requestPathExists(relativePath: string): Promise<boolean> {
    this.assertRequestPath(relativePath, relativePath.toLowerCase().endsWith('.json') ? 'file' : 'folder');
    const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
    return this.exists(vscode.Uri.file(filePath));
  }

  public async renameRequestFile(oldPath: string, newPath: string): Promise<void> {
    this.assertRequestPath(oldPath, 'file');
    this.assertRequestPath(newPath, 'file');
    const requestFile = await this.readRequestFile(oldPath);
    await this.createRequestFile(newPath, requestFile);
    await this.deleteRequestFile(oldPath);
  }

  public async renameRequestFolder(oldPath: string, newPath: string): Promise<void> {
    this.assertRequestPath(oldPath, 'folder');
    this.assertRequestPath(newPath, 'folder');
    const oldFolder = path.join(this.workspaceRoot.fsPath, oldPath);
    const newFolder = path.join(this.workspaceRoot.fsPath, newPath);
    await fs.mkdir(path.dirname(newFolder), { recursive: true });
    await fs.rename(oldFolder, newFolder);
  }

  public async moveRequestFile(requestPath: string, targetFolderPath: string): Promise<string> {
    this.assertRequestPath(requestPath, 'file');
    this.assertRequestPath(targetFolderPath, 'folder');

    const fileName = path.posix.basename(requestPath);
    const destination = path.posix.join(targetFolderPath, fileName);
    this.assertRequestPath(destination, 'file');

    const request = await this.readRequestFile(requestPath);
    await this.createRequestFile(destination, {
      ...request,
      relativePath: destination
    });
    await this.deleteRequestFile(requestPath);
    return destination;
  }

  public async moveRequestFolder(folderPath: string, targetFolderPath: string): Promise<string> {
    this.assertRequestPath(folderPath, 'folder');
    this.assertRequestPath(targetFolderPath, 'folder');

    const folderName = path.posix.basename(folderPath);
    const destination = path.posix.join(targetFolderPath, folderName);
    this.assertRequestPath(destination, 'folder');

    const oldFolder = path.join(this.workspaceRoot.fsPath, folderPath);
    const newFolder = path.join(this.workspaceRoot.fsPath, destination);
    await fs.mkdir(path.dirname(newFolder), { recursive: true });
    await fs.rename(oldFolder, newFolder);
    return destination;
  }

  public async createEnvironmentFile(relativePath: string, environment: EnvironmentFile): Promise<void> {
    const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(environment, null, 2), 'utf8');
  }

  public async writeEnvironmentFileById(environmentId: string, environment: EnvironmentFile): Promise<void> {
    const filePath = path.join(this.workspaceRoot.fsPath, '.environments', `${environmentId}.json`);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(environment, null, 2), 'utf8');
  }

  public async deleteRequestFile(relativePath: string): Promise<void> {
    this.assertRequestPath(relativePath, 'file');
    const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
    await fs.rm(filePath, { force: true });
  }
}
