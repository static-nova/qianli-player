import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AudioCacheStats } from '@shared/types';

export interface CacheRecord {
  key: string;
  filePath: string;
  contentType: string;
  size: number;
}

export interface CacheWriteSession {
  write(chunk: Buffer): void;
  commit(expectedSize?: number | null): Promise<boolean>;
  abort(): Promise<void>;
}

interface CacheIndexEntry {
  hash: string;
  key: string;
  filePath: string;
  metaPath: string;
  contentType: string;
  size: number;
  lastAccessedAt: number;
}

interface PersistedMetaFile {
  key: string;
  contentType: string;
  size: number;
  lastAccessedAt: number;
}

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
const HASH_RE = /^[0-9a-f]{64}$/;

function normalizeMaxBytes(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return raw === 0 ? 0 : raw === undefined ? DEFAULT_MAX_BYTES : 0;
  }
  return Math.floor(raw);
}

function hashCacheKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

async function unlinkSafe(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch {
    // 忽略不存在或被系统短暂占用的文件
  }
}

/** 本地音频 LRU 磁盘缓存：SHA-256 防路径穿越、.tmp 原子落盘、严格校验字节长度并按 LRU 控容。 */
export class AudioDiskCache {
  private readonly cacheDir: string;
  private maxBytes: number;
  private readonly entries = new Map<string, CacheIndexEntry>();
  private readonly inFlightWrites = new Set<string>();
  private readonly inFlightTmpPaths = new Set<string>();
  private accessClock = Date.now();
  private tmpSeq = 0;

  constructor(cacheDir: string, maxBytes?: number) {
    this.cacheDir = path.resolve(cacheDir);
    this.maxBytes = normalizeMaxBytes(maxBytes);
    this.loadIndexFromDisk();
  }

  private nextAccessTick(): number {
    const now = Date.now();
    this.accessClock = now > this.accessClock ? now : this.accessClock + 1;
    return this.accessClock;
  }

  private loadIndexFromDisk(): void {
    if (!fs.existsSync(this.cacheDir)) return;
    let names: string[];
    try {
      names = fs.readdirSync(this.cacheDir);
    } catch {
      return;
    }

    for (const name of names) {
      // 启动阶段尚无在途写入，安全清理上次异常退出遗留的 .tmp 临时文件
      if (name.endsWith('.tmp')) {
        try {
          fs.unlinkSync(path.join(this.cacheDir, name));
        } catch {
          // 忽略无法删除的残留临时文件
        }
        continue;
      }
      if (!name.endsWith('.meta.json')) continue;
      const hash = name.slice(0, -'.meta.json'.length);
      if (!HASH_RE.test(hash)) continue;

      const metaPath = path.join(this.cacheDir, name);
      const filePath = path.join(this.cacheDir, `${hash}.bin`);
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<PersistedMetaFile>;
        if (
          typeof parsed.key !== 'string' ||
          typeof parsed.contentType !== 'string' ||
          typeof parsed.size !== 'number' ||
          !Number.isInteger(parsed.size) ||
          parsed.size <= 0
        ) {
          continue;
        }
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size !== parsed.size) {
          continue;
        }
        const metaStat = fs.statSync(metaPath);
        const parsedTime =
          typeof parsed.lastAccessedAt === 'number' && Number.isFinite(parsed.lastAccessedAt)
            ? parsed.lastAccessedAt
            : 0;
        const lastAccessedAt = Math.max(parsedTime, metaStat.mtimeMs, stat.mtimeMs);
        if (lastAccessedAt > this.accessClock) {
          this.accessClock = Math.floor(lastAccessedAt);
        }
        this.entries.set(hash, {
          hash,
          key: parsed.key,
          filePath,
          metaPath,
          contentType: parsed.contentType || 'application/octet-stream',
          size: parsed.size,
          lastAccessedAt
        });
      } catch {
        // 忽略损坏元信息或缺失数据文件
      }
    }

    this.evictIfNeededSync();
  }

  private evictIfNeededSync(): void {
    let totalBytes = 0;
    for (const entry of this.entries.values()) {
      totalBytes += entry.size;
    }
    if (totalBytes <= this.maxBytes) return;

    const sorted = [...this.entries.values()].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    for (const entry of sorted) {
      if (totalBytes <= this.maxBytes) break;
      this.entries.delete(entry.hash);
      totalBytes -= entry.size;
      try {
        fs.unlinkSync(entry.filePath);
      } catch {
        // 忽略已缺失文件
      }
      try {
        fs.unlinkSync(entry.metaPath);
      } catch {
        // 忽略已缺失元文件
      }
    }
  }

  private async persistMetaAtomic(entry: CacheIndexEntry): Promise<void> {
    const payload: PersistedMetaFile = {
      key: entry.key,
      contentType: entry.contentType,
      size: entry.size,
      lastAccessedAt: entry.lastAccessedAt
    };
    const tmpMeta = path.join(
      this.cacheDir,
      `${entry.hash}.meta.${process.pid}.${Date.now()}.${++this.tmpSeq}.tmp`
    );
    this.inFlightTmpPaths.add(tmpMeta);
    try {
      await fs.promises.writeFile(tmpMeta, JSON.stringify(payload), 'utf-8');
      await fs.promises.rename(tmpMeta, entry.metaPath);
    } catch {
      await unlinkSafe(tmpMeta);
    } finally {
      this.inFlightTmpPaths.delete(tmpMeta);
    }
  }

  get(key: string): CacheRecord | null {
    if (this.maxBytes <= 0 || !key) return null;
    const hash = hashCacheKey(key);
    const entry = this.entries.get(hash);
    if (!entry) return null;

    try {
      const stat = fs.statSync(entry.filePath);
      if (!stat.isFile() || stat.size <= 0 || stat.size !== entry.size) {
        this.entries.delete(hash);
        return null;
      }
    } catch {
      this.entries.delete(hash);
      return null;
    }

    entry.lastAccessedAt = this.nextAccessTick();
    try {
      const nowDate = new Date(entry.lastAccessedAt);
      fs.utimesSync(entry.metaPath, nowDate, nowDate);
    } catch {
      // 忽略元文件时间戳更新异常（内存 LRU 时钟已更新）
    }
    return {
      key: entry.key,
      filePath: entry.filePath,
      contentType: entry.contentType,
      size: entry.size
    };
  }

  createWriteSession(key: string, contentType: string): CacheWriteSession | null {
    if (this.maxBytes <= 0 || !key) return null;
    const hash = hashCacheKey(key);
    if (this.inFlightWrites.has(hash)) return null;

    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
    } catch {
      return null;
    }

    const tmpPath = path.join(
      this.cacheDir,
      `${hash}.${process.pid}.${Date.now()}.${++this.tmpSeq}.tmp`
    );
    const binPath = path.join(this.cacheDir, `${hash}.bin`);
    const metaPath = path.join(this.cacheDir, `${hash}.meta.json`);
    const cleanContentType = (contentType || 'application/octet-stream').trim() || 'application/octet-stream';

    let writeStream: fs.WriteStream;
    try {
      writeStream = fs.createWriteStream(tmpPath);
    } catch {
      return null;
    }

    this.inFlightWrites.add(hash);
    this.inFlightTmpPaths.add(tmpPath);

    let writtenBytes = 0;
    let exceededMax = false;
    let streamError: Error | null = null;
    let settled = false;

    const closedPromise = new Promise<void>((resolve) => {
      writeStream.once('close', () => resolve());
    });
    writeStream.on('error', (err) => {
      streamError = err;
    });

    const releaseTracking = () => {
      this.inFlightWrites.delete(hash);
      this.inFlightTmpPaths.delete(tmpPath);
    };

    const abort = async (): Promise<void> => {
      if (settled) return;
      settled = true;
      try {
        if (!writeStream.destroyed) {
          writeStream.destroy();
        }
        await closedPromise;
      } catch {
        // 忽略关闭异常
      }
      await unlinkSafe(tmpPath);
      releaseTracking();
    };

    const commit = async (expectedSize?: number | null): Promise<boolean> => {
      if (settled) return false;
      settled = true;

      try {
        if (!writeStream.destroyed && !writeStream.writableEnded) {
          await new Promise<void>((resolve) => {
            const onDone = () => resolve();
            writeStream.once('finish', onDone);
            writeStream.once('error', onDone);
            writeStream.once('close', onDone);
            writeStream.end();
          });
        }
        await closedPromise;

        const hasValidExpected =
          expectedSize === undefined ||
          expectedSize === null ||
          (Number.isSafeInteger(expectedSize) && expectedSize > 0 && writtenBytes === expectedSize);

        if (
          streamError ||
          exceededMax ||
          this.maxBytes <= 0 ||
          writtenBytes <= 0 ||
          writtenBytes > this.maxBytes ||
          !hasValidExpected
        ) {
          await unlinkSafe(tmpPath);
          releaseTracking();
          return false;
        }

        const stat = await fs.promises.stat(tmpPath);
        if (!stat.isFile() || stat.size !== writtenBytes) {
          await unlinkSafe(tmpPath);
          releaseTracking();
          return false;
        }

        await fs.promises.rename(tmpPath, binPath);
        const entry: CacheIndexEntry = {
          hash,
          key,
          filePath: binPath,
          metaPath,
          contentType: cleanContentType,
          size: writtenBytes,
          lastAccessedAt: this.nextAccessTick()
        };
        await this.persistMetaAtomic(entry);
        this.entries.set(hash, entry);
        releaseTracking();

        await this.evictIfNeeded(hash);
        return true;
      } catch {
        await unlinkSafe(tmpPath);
        releaseTracking();
        return false;
      }
    };

    return {
      write: (chunk: Buffer): void => {
        if (settled || streamError || exceededMax || !chunk || chunk.length === 0) return;
        writtenBytes += chunk.length;
        if (writtenBytes > this.maxBytes) {
          exceededMax = true;
          return;
        }
        try {
          writeStream.write(chunk);
        } catch (err) {
          streamError = err instanceof Error ? err : new Error(String(err));
        }
      },
      commit,
      abort
    };
  }

  private async evictIfNeeded(protectedHash?: string): Promise<void> {
    let totalBytes = 0;
    for (const entry of this.entries.values()) {
      totalBytes += entry.size;
    }
    if (totalBytes <= this.maxBytes) return;

    const sorted = [...this.entries.values()].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    for (const entry of sorted) {
      if (totalBytes <= this.maxBytes) break;
      if (this.maxBytes > 0 && protectedHash && entry.hash === protectedHash) continue;
      this.entries.delete(entry.hash);
      totalBytes -= entry.size;
      await unlinkSafe(entry.filePath);
      await unlinkSafe(entry.metaPath);
    }

    // 极端兜底：若仅剩受保护条目仍超限（例如写入中途 maxBytes 被调小）
    if (totalBytes > this.maxBytes && protectedHash) {
      const target = this.entries.get(protectedHash);
      if (target) {
        this.entries.delete(protectedHash);
        await unlinkSafe(target.filePath);
        await unlinkSafe(target.metaPath);
      }
    }
  }

  async getStats(): Promise<AudioCacheStats> {
    let bytes = 0;
    let files = 0;
    for (const [hash, entry] of [...this.entries.entries()]) {
      try {
        const stat = await fs.promises.stat(entry.filePath);
        if (stat.isFile() && stat.size > 0) {
          bytes += stat.size;
          files += 1;
        } else {
          this.entries.delete(hash);
        }
      } catch {
        this.entries.delete(hash);
      }
    }
    return {
      bytes,
      files,
      maxBytes: this.maxBytes
    };
  }

  async clear(): Promise<void> {
    const snapshot = [...this.entries.values()];
    this.entries.clear();
    for (const entry of snapshot) {
      await unlinkSafe(entry.filePath);
      await unlinkSafe(entry.metaPath);
    }

    if (!fs.existsSync(this.cacheDir)) return;
    let names: string[];
    try {
      names = await fs.promises.readdir(this.cacheDir);
    } catch {
      return;
    }

    for (const name of names) {
      const fullPath = path.join(this.cacheDir, name);
      if (this.inFlightTmpPaths.has(fullPath)) continue;
      if (name.endsWith('.bin') || name.endsWith('.meta.json') || name.endsWith('.tmp')) {
        await unlinkSafe(fullPath);
      }
    }
  }

  async setMaxBytes(maxBytes: number): Promise<void> {
    this.maxBytes = normalizeMaxBytes(maxBytes);
    await this.evictIfNeeded();
  }
}
