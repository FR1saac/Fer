"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.FileSystemService = void 0;
const vscode = __importStar(require("vscode"));
const path = __importStar(require("path"));
const fs = __importStar(require("fs/promises"));
class FileSystemService {
    constructor(workspaceRoot) {
        this.workspaceRoot = workspaceRoot;
    }
    assertRequestPath(relativePath, kind = 'file') {
        const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        const validPrefix = normalized === '.request' || normalized.startsWith('.request/');
        const validFile = kind === 'folder' || normalized.toLowerCase().endsWith('.json');
        if (!validPrefix || !validFile) {
            throw new Error(`Invalid request ${kind} path: ${relativePath}`);
        }
    }
    toDisplayName(fileName) {
        return fileName.replace(/\.json$/i, '');
    }
    normalizeRequestFile(raw, relativePath) {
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
    async exists(uri) {
        try {
            await fs.access(uri.fsPath);
            return true;
        }
        catch {
            return false;
        }
    }
    async readRequestTree() {
        const root = vscode.Uri.file(path.join(this.workspaceRoot.fsPath, '.request'));
        if (!(await this.exists(root))) {
            return [];
        }
        return this.scanFolder(root.fsPath, '.request');
    }
    async scanFolder(folderPath, relativeBase) {
        const entries = await fs.readdir(folderPath, { withFileTypes: true });
        const result = [];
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
    async readRequestFile(relativePath) {
        const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
        const data = await fs.readFile(filePath, 'utf8');
        return this.normalizeRequestFile(JSON.parse(data), relativePath);
    }
    async readEnvironments() {
        const root = vscode.Uri.file(path.join(this.workspaceRoot.fsPath, '.environments'));
        if (!(await this.exists(root))) {
            return [];
        }
        const entries = await fs.readdir(root.fsPath, { withFileTypes: true });
        const result = [];
        for (const entry of entries) {
            if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
                const filePath = path.join(root.fsPath, entry.name);
                const contents = await fs.readFile(filePath, 'utf8');
                const parsed = JSON.parse(contents);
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
    async writeRequestFile(relativePath, requestFile) {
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
    async createRequestFile(relativePath, requestFile) {
        this.assertRequestPath(relativePath, 'file');
        await this.writeRequestFile(relativePath, requestFile);
    }
    async createRequestFolder(relativePath) {
        this.assertRequestPath(relativePath, 'folder');
        const folderPath = path.join(this.workspaceRoot.fsPath, relativePath);
        await fs.mkdir(folderPath, { recursive: true });
    }
    async deleteRequestFolder(relativePath) {
        this.assertRequestPath(relativePath, 'folder');
        const folderPath = path.join(this.workspaceRoot.fsPath, relativePath);
        await fs.rm(folderPath, { recursive: true, force: true });
    }
    async requestPathExists(relativePath) {
        this.assertRequestPath(relativePath, relativePath.toLowerCase().endsWith('.json') ? 'file' : 'folder');
        const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
        return this.exists(vscode.Uri.file(filePath));
    }
    async renameRequestFile(oldPath, newPath) {
        this.assertRequestPath(oldPath, 'file');
        this.assertRequestPath(newPath, 'file');
        const requestFile = await this.readRequestFile(oldPath);
        await this.createRequestFile(newPath, requestFile);
        await this.deleteRequestFile(oldPath);
    }
    async renameRequestFolder(oldPath, newPath) {
        this.assertRequestPath(oldPath, 'folder');
        this.assertRequestPath(newPath, 'folder');
        const oldFolder = path.join(this.workspaceRoot.fsPath, oldPath);
        const newFolder = path.join(this.workspaceRoot.fsPath, newPath);
        await fs.mkdir(path.dirname(newFolder), { recursive: true });
        await fs.rename(oldFolder, newFolder);
    }
    async moveRequestFile(requestPath, targetFolderPath) {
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
    async moveRequestFolder(folderPath, targetFolderPath) {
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
    async createEnvironmentFile(relativePath, environment) {
        const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, JSON.stringify(environment, null, 2), 'utf8');
    }
    async writeEnvironmentFileById(environmentId, environment) {
        const filePath = path.join(this.workspaceRoot.fsPath, '.environments', `${environmentId}.json`);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, JSON.stringify(environment, null, 2), 'utf8');
    }
    async deleteRequestFile(relativePath) {
        this.assertRequestPath(relativePath, 'file');
        const filePath = path.join(this.workspaceRoot.fsPath, relativePath);
        await fs.rm(filePath, { force: true });
    }
}
exports.FileSystemService = FileSystemService;
//# sourceMappingURL=FileSystemService.js.map