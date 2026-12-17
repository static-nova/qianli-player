import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseLrc } from '@shared/lyrics';
import type { LocalLibrarySnapshot, LyricLine, UnifiedTrack } from '@shared/types';
import {
  parseAudioTagsFromBuffer,
  parseFilenameFallback,
  readCompanionLrc
} from './audio-tags';

export const SUPPORTED_LOCAL_AUDIO_EXTS = [
  '.mp3',
  '.flac',
  '.wav',
  '.ogg',
  '.m4a',
  '.aac',
  '.opus'
] as const;

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus'
};

const MAX_TRACKS_PER_FOLDER = 10_000;
const MAX_TOTAL_TRACKS = 50_000;
const INITIAL_TAG_READ_BYTES = 512 * 1024;
const MAX_TAG_READ_BYTES = 8 * 1024 * 1024;
const LOCAL_TRACK_ID_RE = /^[a-f0-9]{16,64}$/;

export interface LocalLibraryCoverRegistrar {
  registerLocalCover(data: Buffer, mimeType: string): string;
}

interface StoredLocalLibraryConfig {
  folders: string[];
}

interface TrackFileRecord {
  filePath: string;
  contentType: string;
}

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 严格使用 `fs.realpathSync` 校验候选路径（含符号链接目标）落在已授权扫描目录内，
 * 坚决防御 `../` 路径穿越与指向外部的符号链接 / junction 逃逸。
 */
export function isPathInsideAuthorizedFolders(
  candidatePath: string,
  authorizedRealFolders: readonly string[]
): boolean {
  if (!candidatePath || authorizedRealFolders.length === 0) return false;

  let realCandidate: string;
  try {
    realCandidate = fs.realpathSync(candidatePath);
  } catch {
    return false;
  }

  const normCandidate = normalizePathKey(realCandidate);

  for (const folder of authorizedRealFolders) {
    if (!folder) continue;
    let realFolder: string;
    try {
      realFolder = fs.realpathSync(folder);
    } catch {
      continue;
    }
    const normFolder = normalizePathKey(realFolder);
    const rel = path.relative(normFolder, normCandidate);
    if (
      rel === '' ||
      (!path.isAbsolute(rel) &&
        rel !== '..' &&
        !rel.startsWith(`..${path.sep}`) &&
        !rel.startsWith('../'))
    ) {
      return true;
    }
  }

  return false;
}

function computeStableTrackId(realFilePath: string): string {
  const key = normalizePathKey(realFilePath);
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
}

function readTagPrefix(filePath: string, ext: string, fileSize: number): Buffer {
  if (fileSize <= 0 || (ext !== '.mp3' && ext !== '.flac')) {
    return Buffer.alloc(0);
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const firstLen = Math.min(fileSize, INITIAL_TAG_READ_BYTES);
    const firstBuf = Buffer.allocUnsafe(firstLen);
    const bytesRead = fs.readSync(fd, firstBuf, 0, firstLen, 0);
    const prefix = firstBuf.subarray(0, bytesRead);

    let needed = firstLen;
    if (ext === '.mp3' && prefix.length >= 10 && prefix.toString('latin1', 0, 3) === 'ID3') {
      const tagSize =
        ((prefix[6] & 0x7f) << 21) |
        ((prefix[7] & 0x7f) << 14) |
        ((prefix[8] & 0x7f) << 7) |
        (prefix[9] & 0x7f);
      needed = Math.min(fileSize, Math.min(MAX_TAG_READ_BYTES, 10 + tagSize + 65_536));
    } else if (ext === '.flac' && prefix.length >= 8 && prefix.toString('latin1', 0, 4) === 'fLaC') {
      // 探测是否所有 metadata blocks 都已在首批读取内，否则扩容到上限（用于含大尺寸内嵌封面的 FLAC）
      let pos = 4;
      let complete = false;
      while (pos + 4 <= prefix.length) {
        const isLast = (prefix[pos] & 0x80) !== 0;
        const len = (prefix[pos + 1] << 16) | (prefix[pos + 2] << 8) | prefix[pos + 3];
        pos += 4 + len;
        if (isLast) {
          complete = pos <= prefix.length;
          break;
        }
      }
      if (!complete && fileSize > firstLen) {
        needed = Math.min(fileSize, MAX_TAG_READ_BYTES);
      }
    }

    if (needed <= bytesRead) {
      return prefix;
    }

    const fullBuf = Buffer.allocUnsafe(needed);
    prefix.copy(fullBuf, 0);
    const extraRead = fs.readSync(fd, fullBuf, bytesRead, needed - bytesRead, bytesRead);
    return fullBuf.subarray(0, bytesRead + extraRead);
  } finally {
    fs.closeSync(fd);
  }
}

/** 本地音乐库服务：管理授权扫描目录、零原生依赖标签/封面解析与安全路径隔离。 */
export class LocalLibrary {
  private readonly configPath: string;
  private readonly coverRegistrar?: LocalLibraryCoverRegistrar;
  private folders: string[] = [];
  private tracks: UnifiedTrack[] = [];
  private readonly trackFiles = new Map<string, TrackFileRecord>();
  private hasScanned = false;
  private scanInFlight: Promise<LocalLibrarySnapshot> | null = null;

  constructor(baseDir: string, coverRegistrar?: LocalLibraryCoverRegistrar) {
    this.configPath = path.join(baseDir, 'local-library.json');
    this.coverRegistrar = coverRegistrar;
    this.loadFoldersFromDisk();
  }

  private loadFoldersFromDisk(): void {
    if (!fs.existsSync(this.configPath)) return;
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const cfg = raw as Partial<StoredLocalLibraryConfig>;
      if (!Array.isArray(cfg.folders)) return;

      const seen = new Set<string>();
      const valid: string[] = [];
      for (const item of cfg.folders) {
        if (typeof item !== 'string' || !item.trim()) continue;
        try {
          const real = fs.realpathSync(item.trim());
          if (!fs.statSync(real).isDirectory()) continue;
          const key = normalizePathKey(real);
          if (seen.has(key)) continue;
          seen.add(key);
          valid.push(real);
        } catch {
          // 忽略已删除或不可访问的历史目录
        }
      }
      this.folders = valid;
    } catch {
      this.folders = [];
    }
  }

  private saveFoldersToDisk(): void {
    const dir = path.dirname(this.configPath);
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
    const payload: StoredLocalLibraryConfig = { folders: [...this.folders] };
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.configPath);
    } catch (err) {
      console.error('[qianli] Failed to persist local-library.json:', err);
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // 忽略清理失败
      }
    }
  }

  private getAuthorizedRealFolders(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const folder of this.folders) {
      try {
        const real = fs.realpathSync(folder);
        if (!fs.statSync(real).isDirectory()) continue;
        const key = normalizePathKey(real);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(real);
      } catch {
        // 忽略当前不可访问的目录
      }
    }
    return out;
  }

  getSnapshot(): LocalLibrarySnapshot {
    return {
      folders: [...this.folders],
      tracks: [...this.tracks]
    };
  }

  async ensureScanned(): Promise<void> {
    if (this.hasScanned) return;
    if (this.scanInFlight) {
      await this.scanInFlight;
      return;
    }
    if (this.folders.length > 0) {
      await this.rescan();
    } else {
      this.hasScanned = true;
    }
  }

  async getOrScanSnapshot(): Promise<LocalLibrarySnapshot> {
    await this.ensureScanned();
    return this.getSnapshot();
  }

  async addFolder(folderPath: string): Promise<LocalLibrarySnapshot> {
    if (typeof folderPath !== 'string' || !folderPath.trim()) {
      throw new Error('文件夹路径不能为空');
    }
    const real = fs.realpathSync(folderPath.trim());
    if (!fs.statSync(real).isDirectory()) {
      throw new Error('所选路径不是有效文件夹');
    }

    const key = normalizePathKey(real);
    if (!this.folders.some((f) => normalizePathKey(f) === key)) {
      this.folders = [...this.folders, real];
      this.saveFoldersToDisk();
    }
    return this.rescan();
  }

  async removeFolder(folderPath: string): Promise<LocalLibrarySnapshot> {
    if (typeof folderPath !== 'string' || !folderPath.trim()) {
      return this.getSnapshot();
    }
    const trimmed = folderPath.trim();
    let targetRealKey: string | null = null;
    try {
      targetRealKey = normalizePathKey(fs.realpathSync(trimmed));
    } catch {
      targetRealKey = normalizePathKey(trimmed);
    }
    const rawKey = normalizePathKey(trimmed);

    const nextFolders = this.folders.filter((f) => {
      const fKey = normalizePathKey(f);
      return fKey !== targetRealKey && fKey !== rawKey;
    });
    if (nextFolders.length !== this.folders.length) {
      this.folders = nextFolders;
      this.saveFoldersToDisk();
    }
    return this.rescan();
  }

  async rescan(): Promise<LocalLibrarySnapshot> {
    const task = this.performRescan();
    this.scanInFlight = task;
    try {
      return await task;
    } finally {
      if (this.scanInFlight === task) {
        this.scanInFlight = null;
      }
    }
  }

  private async performRescan(): Promise<LocalLibrarySnapshot> {
    const authorizedRealFolders = this.getAuthorizedRealFolders();
    const nextTracks: UnifiedTrack[] = [];
    const nextTrackFiles = new Map<string, TrackFileRecord>();
    const seenTrackIds = new Set<string>();

    for (const rootFolder of authorizedRealFolders) {
      if (nextTracks.length >= MAX_TOTAL_TRACKS) break;

      const visitedDirs = new Set<string>();
      const queue: string[] = [rootFolder];
      let folderCount = 0;

      while (queue.length > 0 && folderCount < MAX_TRACKS_PER_FOLDER && nextTracks.length < MAX_TOTAL_TRACKS) {
        const currentDir = queue.shift()!;
        let realDir: string;
        try {
          realDir = fs.realpathSync(currentDir);
        } catch {
          continue;
        }
        if (!isPathInsideAuthorizedFolders(realDir, authorizedRealFolders)) {
          continue;
        }
        const dirKey = normalizePathKey(realDir);
        if (visitedDirs.has(dirKey)) continue;
        visitedDirs.add(dirKey);

        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(realDir, { withFileTypes: true });
        } catch {
          continue;
        }

        for (const entry of entries) {
          if (folderCount >= MAX_TRACKS_PER_FOLDER || nextTracks.length >= MAX_TOTAL_TRACKS) {
            break;
          }
          const fullPath = path.join(realDir, entry.name);

          // 解析真实路径并严禁逃逸出授权目录（防御符号链接 / junction 逃逸）
          let realEntry: string;
          let stat: fs.Stats;
          try {
            realEntry = fs.realpathSync(fullPath);
            if (!isPathInsideAuthorizedFolders(realEntry, authorizedRealFolders)) {
              continue;
            }
            stat = fs.statSync(realEntry);
          } catch {
            continue;
          }

          if (stat.isDirectory()) {
            const subKey = normalizePathKey(realEntry);
            if (!visitedDirs.has(subKey)) {
              queue.push(realEntry);
            }
            continue;
          }

          if (!stat.isFile()) continue;

          const ext = path.extname(realEntry).toLowerCase();
          const contentType = EXT_TO_CONTENT_TYPE[ext];
          if (!contentType) continue;

          const trackId = computeStableTrackId(realEntry);
          if (seenTrackIds.has(trackId)) continue;
          seenTrackIds.add(trackId);
          folderCount++;

          const fallback = parseFilenameFallback(realEntry);
          let title = fallback.title;
          let artists = fallback.artists;
          let album = '';
          let durationMs = 0;
          let coverUrl = '';

          try {
            const prefixBuf = readTagPrefix(realEntry, ext, stat.size);
            if (prefixBuf.length > 0) {
              const tags = parseAudioTagsFromBuffer(prefixBuf, ext, stat.size);
              if (tags.title) title = tags.title;
              if (tags.artists.length > 0) artists = tags.artists;
              if (tags.album) album = tags.album;
              if (tags.durationMs > 0) durationMs = tags.durationMs;
              if (tags.cover && this.coverRegistrar) {
                try {
                  coverUrl = this.coverRegistrar.registerLocalCover(
                    tags.cover.data,
                    tags.cover.mimeType
                  );
                } catch {
                  coverUrl = '';
                }
              }
            }
          } catch {
            // 标签解析异常时回退文件名信息，不阻塞整体扫描
          }

          nextTrackFiles.set(trackId, { filePath: realEntry, contentType });
          nextTracks.push({
            uid: `local:${trackId}`,
            id: trackId,
            provider: 'local',
            title,
            artists,
            album,
            coverUrl,
            durationMs,
            playable: true
          });
        }
      }
    }

    this.tracks = nextTracks;
    this.trackFiles.clear();
    for (const [k, v] of nextTrackFiles.entries()) {
      this.trackFiles.set(k, v);
    }
    this.hasScanned = true;

    return this.getSnapshot();
  }

  /** 根据不透明哈希 ID 校验并返回仍位于当前授权目录内的本地音频真实路径。 */
  resolveAuthorizedTrackFile(trackId: string): { filePath: string; contentType: string } | null {
    if (typeof trackId !== 'string' || !LOCAL_TRACK_ID_RE.test(trackId)) {
      return null;
    }
    const record = this.trackFiles.get(trackId);
    if (!record) return null;

    const authorizedRealFolders = this.getAuthorizedRealFolders();
    if (!isPathInsideAuthorizedFolders(record.filePath, authorizedRealFolders)) {
      return null;
    }
    try {
      const realPath = fs.realpathSync(record.filePath);
      if (!fs.statSync(realPath).isFile()) return null;
      return { filePath: realPath, contentType: record.contentType };
    } catch {
      return null;
    }
  }

  /** 读取授权目录内同名 `.lrc` 歌词并解析为标准歌词行（同样强制 realpath 校验）。 */
  getTrackLyrics(trackId: string): LyricLine[] {
    const resolved = this.resolveAuthorizedTrackFile(trackId);
    if (!resolved) return [];

    const dir = path.dirname(resolved.filePath);
    const stem = path.basename(resolved.filePath, path.extname(resolved.filePath));
    const lrcPath = path.join(dir, `${stem}.lrc`);

    const authorizedRealFolders = this.getAuthorizedRealFolders();
    if (!isPathInsideAuthorizedFolders(lrcPath, authorizedRealFolders)) {
      return [];
    }

    const raw = readCompanionLrc(resolved.filePath);
    if (!raw) return [];
    return parseLrc(raw);
  }
}
