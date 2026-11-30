import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ServerConfigState, StorageDirectoryStat } from '../src/types/legal';

export const CHAMBER_SUBDIRECTORIES = [
  'Database',
  'Existing Documents',
  'New Drafts',
  'User Documents',
  'Templates',
  'Uploaded Files',
  'Generated Documents',
  'Backups',
  'Audit Logs',
] as const;

export type ChamberSubdirectory = (typeof CHAMBER_SUBDIRECTORIES)[number];

export interface ChamberStoragePaths {
  rootDir: string;
  configDir: string;
  configFile: string;
  databaseFile: string;
  subdirectories: Record<ChamberSubdirectory, string>;
}

export function getDefaultServerConfig(defaultPort = 3000): ServerConfigState {
  return {
    networkHostingEnabled: false,
    port: defaultPort,
    bindAddress: '127.0.0.1',
    remoteAccessEnabled: false,
    tailscaleHttpsUrl: '',
    sessionTtlMinutes: 480,
    maxFailedLoginAttempts: 5,
    lockoutMinutes: 15,
    requireTwoFactorForRemote: false,
    requireAuthOnLocalhost: false,
    autoStartOnBoot: false,
    keepRunningInBackground: true,
    firewallConfigured: false,
  };
}

export function resolveInsideDirectory(baseDir: string, ...segments: string[]): string {
  const normalizedBase = path.resolve(baseDir);
  const cleanedSegments = segments.map((seg) =>
    String(seg || '')
      .replace(/\0/g, '')
      .replace(/^[/\\]+/, '')
  );
  const candidate = path.resolve(normalizedBase, ...cleanedSegments);
  if (candidate !== normalizedBase && !candidate.startsWith(normalizedBase + path.sep)) {
    throw new Error('Blocked unsafe file path outside Chamber Draft storage root.');
  }
  return candidate;
}

export function sanitizeFileSegment(input: string, fallback = 'item'): string {
  const cleaned = String(input || '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 72);
  return cleaned || fallback;
}

export function ensureUniqueFilePath(targetDir: string, preferredFileName: string): string {
  const safeName = sanitizeFileSegment(preferredFileName, 'document.bin');
  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  let candidate = resolveInsideDirectory(targetDir, safeName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = resolveInsideDirectory(targetDir, `${stem}_${counter}${ext}`);
    counter += 1;
  }
  return candidate;
}

export function writeFileAtomic(targetFile: string, content: string | Uint8Array): void {
  const dir = path.dirname(targetFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = path.join(
    dir,
    `.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
  );
  fs.writeFileSync(tmpFile, content);
  fs.renameSync(tmpFile, targetFile);
}

export class ChamberStorageManager {
  readonly paths: ChamberStoragePaths;

  constructor(customRootDir?: string) {
    const resolvedRoot = path.resolve(
      customRootDir ||
        process.env.CHAMBER_DATA_DIR ||
        path.join(process.cwd(), 'Chamber Draft')
    );

    const subdirectories = {} as Record<ChamberSubdirectory, string>;
    for (const sub of CHAMBER_SUBDIRECTORIES) {
      subdirectories[sub] = resolveInsideDirectory(resolvedRoot, sub);
    }

    const configDir = resolveInsideDirectory(resolvedRoot, '.chamber-config');
    this.paths = {
      rootDir: resolvedRoot,
      configDir,
      configFile: resolveInsideDirectory(configDir, 'server-config.json'),
      databaseFile: resolveInsideDirectory(subdirectories['Database'], 'chamber_draft.sqlite'),
      subdirectories,
    };

    this.ensureDirectories();
  }

  ensureDirectories(): void {
    fs.mkdirSync(this.paths.rootDir, { recursive: true });
    fs.mkdirSync(this.paths.configDir, { recursive: true });
    for (const dir of Object.values(this.paths.subdirectories)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  loadServerConfig(defaultPort = 3000): ServerConfigState {
    const defaults = getDefaultServerConfig(defaultPort);
    try {
      if (!fs.existsSync(this.paths.configFile)) {
        writeFileAtomic(this.paths.configFile, JSON.stringify(defaults, null, 2));
        return defaults;
      }
      const raw = fs.readFileSync(this.paths.configFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ServerConfigState>;
      const merged: ServerConfigState = {
        ...defaults,
        ...parsed,
        port:
          typeof parsed.port === 'number' && parsed.port >= 1024 && parsed.port <= 65535
            ? parsed.port
            : defaults.port,
        bindAddress: parsed.networkHostingEnabled ? '0.0.0.0' : '127.0.0.1',
      };
      return merged;
    } catch {
      return defaults;
    }
  }

  saveServerConfig(next: ServerConfigState): ServerConfigState {
    const normalized: ServerConfigState = {
      ...next,
      bindAddress: next.networkHostingEnabled ? '0.0.0.0' : '127.0.0.1',
    };
    writeFileAtomic(this.paths.configFile, JSON.stringify(normalized, null, 2));
    return normalized;
  }

  saveDocumentBinary(
    folder: ChamberSubdirectory,
    subFolders: string[],
    preferredFileName: string,
    bytes: Uint8Array,
    allowOverwrite = false
  ): string {
    const baseSub = this.paths.subdirectories[folder];
    const cleanSubs = subFolders.map((s) => sanitizeFileSegment(s, 'folder'));
    const targetDir = cleanSubs.length > 0 ? resolveInsideDirectory(baseSub, ...cleanSubs) : baseSub;
    fs.mkdirSync(targetDir, { recursive: true });

    const safeFileName = sanitizeFileSegment(preferredFileName, 'document.bin');
    const finalPath = allowOverwrite
      ? resolveInsideDirectory(targetDir, safeFileName)
      : ensureUniqueFilePath(targetDir, safeFileName);
    writeFileAtomic(finalPath, bytes);
    return path.relative(this.paths.rootDir, finalPath);
  }

  saveJsonSnapshot(
    folder: ChamberSubdirectory,
    subFolders: string[],
    preferredFileName: string,
    payload: unknown,
    allowOverwrite = false
  ): string {
    const encoded = new TextEncoder().encode(JSON.stringify(payload, null, 2));
    return this.saveDocumentBinary(folder, subFolders, preferredFileName, encoded, allowOverwrite);
  }

  readRelativeBytes(relativePath: string): Uint8Array | null {
    if (!relativePath) return null;
    try {
      const target = resolveInsideDirectory(this.paths.rootDir, relativePath);
      if (!fs.existsSync(target)) return null;
      return fs.readFileSync(target);
    } catch {
      return null;
    }
  }

  appendAuditLine(entry: unknown): void {
    try {
      const monthKey = new Date().toISOString().slice(0, 7);
      const logFile = resolveInsideDirectory(
        this.paths.subdirectories['Audit Logs'],
        `audit-${monthKey}.jsonl`
      );
      fs.appendFileSync(logFile, JSON.stringify(entry) + '\n', 'utf8');
    } catch {
      // Do not fail request if mirror log write encounters transient lock
    }
  }

  createDatabaseBackupSnapshot(sqliteSourcePath: string, label = 'manual'): {
    fileName: string;
    relativePath: string;
    sizeBytes: number;
  } {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `chamber_backup_${sanitizeFileSegment(label, 'auto')}_${stamp}.sqlite`;
    const targetPath = resolveInsideDirectory(this.paths.subdirectories['Backups'], fileName);
    fs.copyFileSync(sqliteSourcePath, targetPath);
    const stat = fs.statSync(targetPath);
    return {
      fileName,
      relativePath: path.relative(this.paths.rootDir, targetPath),
      sizeBytes: stat.size,
    };
  }

  getDirectoryStats(): StorageDirectoryStat[] {
    const walk = (dir: string): { fileCount: number; totalBytes: number } => {
      let fileCount = 0;
      let totalBytes = 0;
      if (!fs.existsSync(dir)) return { fileCount, totalBytes };
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const sub = walk(full);
          fileCount += sub.fileCount;
          totalBytes += sub.totalBytes;
        } else if (entry.isFile()) {
          fileCount += 1;
          try {
            totalBytes += fs.statSync(full).size;
          } catch {
            // ignore vanished tmp file
          }
        }
      }
      return { fileCount, totalBytes };
    };

    return CHAMBER_SUBDIRECTORIES.map((folder) => {
      const folderPath = this.paths.subdirectories[folder];
      const { fileCount, totalBytes } = walk(folderPath);
      return {
        folder,
        path: folderPath,
        fileCount,
        totalBytes,
      };
    });
  }
}
