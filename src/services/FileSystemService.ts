import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { RequestTreeNode, RequestFile, EnvironmentFile } from '../types';

export class FileSystemService {
  constructor(private workspaceRoot: vscode.Uri) {}

  private assertRequestPath(relativePath: string, kind: 'file' | 'folder' = 'file') {
    const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const validPrefix = normalized === '.request' || normalized.startsWith('.request/');
    const validFile = kind === 'folder' || normalized.toLowerCase().endsWith('.json');
    if (!validPrefix || !validFile) {
      throw new Error(`Invalid request ${kind} path: ${relativePath}`);
    }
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
    return this.scanFolder(root.fsPath, '.request');
  }

  private async scanFolder(folderPath: string, relativeBase: string): Promise<RequestTreeNode[]> {
    const entries = await fs.readdir(folderPath, { withFileTypes: true });
    const result: RequestTreeNode[] = [];

    const folders = entries.filter(entry => entry.isDirectory()).sort((left, right) => left.name.localeCompare(right.name));
    const files = entries.filter(entry => entry.isFile()).sort((left, right) => left.name.localeCompare(right.name));

    for (const folder of folders) {
      const childFolderPath = path.join(folderPath, folder.name);
      result.push({
        name: folder.name,
        type: 'folder',
        relativePath: path.posix.join(relativeBase, folder.name),
        children: await this.scanFolder(childFolderPath, path.posix.join(relativeBase, folder.name))
      });
    }

    for (const file of files) {
      if (file.name.toLowerCase().endsWith('.json')) {
        const filePath = path.join(folderPath, file.name);
        const contents = await fs.readFile(filePath, 'utf8');
        const parsed = this.normalizeRequestFile(JSON.parse(contents), path.posix.join(relativeBase, file.name));
        result.push({
          name: this.toDisplayName(file.name),
          type: 'request',
          relativePath: path.posix.join(relativeBase, file.name)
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
