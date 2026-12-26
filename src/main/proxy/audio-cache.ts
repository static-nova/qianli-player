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
  write(chunk: Buffer): boolean;
  commit(expectedSize?: number | null): Promise<boolean>;
  abort(): Promise<void>;
  waitForDrain?(timeoutMs?: number): Promise<boolean>;
  isAborted?(): boolean;
  getPendingBytes?(): number;
}

export interface AudioDiskCacheOptions {
  maxPendingBytesPerSession?: number;
  maxTotalPendingBytes?: number;
  drainTimeoutMs?: number;
  /** 延迟到首帧后异步构建磁盘缓存索引，避免阻塞主进程启动。默认 false 保持构造即用。 */
  lazyIndex?: boolean;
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
const DEFAULT_MAX_PENDING_BYTES_PER_SESSION = 512 * 1024;
const DEFAULT_MAX_TOTAL_PENDING_BYTES = 2 * 1024 * 1024;
const DEFAULT_DRAIN_TIMEOUT_MS = 1500;
const HASH_RE = /^[0-9a-f]{64}$/;
const MANAGED_BIN_RE = /^([0-9a-f]{64})\.bin$/;
const MANAGED_META_RE = /^([0-9a-f]{64})\.meta\.json$/;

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
  private readonly maxPendingBytesPerSession: number;
  private readonly maxTotalPendingBytes: number;
  private readonly drainTimeoutMs: number;
  private readonly entries = new Map<string, CacheIndexEntry>();
  private readonly inFlightWrites = new Set<string>();
  private readonly inFlightTmpPaths = new Set<string>();
  private readonly pendingUnlinks = new Set<string>();
  private totalPendingBytes = 0;
  private accessClock = Date.now();
  private tmpSeq = 0;
  private indexed = false;
  private warmupPromise: Promise<void> | null = null;

  constructor(cacheDir: string, maxBytes?: number, options: AudioDiskCacheOptions = {}) {
    this.cacheDir = path.resolve(cacheDir);
    this.maxBytes = normalizeMaxBytes(maxBytes);
    this.maxPendingBytesPerSession = Math.max(
      1,
      Math.floor(options.maxPendingBytesPerSession ?? DEFAULT_MAX_PENDING_BYTES_PER_SESSION)
    );
    this.maxTotalPendingBytes = Math.max(
      this.maxPendingBytesPerSession,
      Math.floor(options.maxTotalPendingBytes ?? DEFAULT_MAX_TOTAL_PENDING_BYTES)
    );
    this.drainTimeoutMs = Math.max(50, Math.floor(options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS));
    if (!options.lazyIndex) {
      this.loadIndexFromDisk();
      this.indexed = true;
    }
  }

  private ensureIndexedSync(): void {
    if (this.indexed) return;
    this.loadIndexFromDisk();
    this.indexed = true;
  }

  /** 异步预热缓存目录索引（供主进程首帧渲染完成后调用，零主线程同步磁盘 I/O 阻塞）。 */
  async warmupIndex(): Promise<void> {
    if (this.indexed) return;
    if (this.warmupPromise) return this.warmupPromise;
    this.warmupPromise = (async () => {
      let names: string[];
      try {
        names = await fs.promises.readdir(this.cacheDir);
      } catch {
        this.indexed = true;
        return;
      }

      const validHashes = new Set<string>();
      const managedBins: Array<{ hash: string; filePath: string }> = [];
      for (const name of names) {
        if (name.endsWith('.tmp')) {
          const full = path.join(this.cacheDir, name);
          if (!this.inFlightTmpPaths.has(full)) await this.unlinkTracked(full);
          continue;
        }
        const binMatch = MANAGED_BIN_RE.exec(name);
        if (binMatch) {
          managedBins.push({ hash: binMatch[1], filePath: path.join(this.cacheDir, name) });
          continue;
        }
        const metaMatch = MANAGED_META_RE.exec(name);
        if (!metaMatch) continue;
        const hash = metaMatch[1];
        if (this.entries.has(hash) || this.inFlightWrites.has(hash)) {
          validHashes.add(hash);
          continue;
        }
        const metaPath = path.join(this.cacheDir, name);
        const filePath = path.join(this.cacheDir, `${hash}.bin`);
        try {
          const raw = await fs.promises.readFile(metaPath, 'utf-8');
          const parsed = JSON.parse(raw) as Partial<PersistedMetaFile>;
          if (
            typeof parsed.key !== 'string' ||
            typeof parsed.contentType !== 'string' ||
            typeof parsed.size !== 'number' ||
            !Number.isInteger(parsed.size) ||
            parsed.size <= 0
          ) {
            await this.unlinkTracked(metaPath);
            await this.unlinkTracked(filePath);
            continue;
          }
          const [stat, metaStat] = await Promise.all([
            fs.promises.stat(filePath),
            fs.promises.stat(metaPath)
          ]);
          if (!stat.isFile() || stat.size !== parsed.size) {
            await this.unlinkTracked(metaPath);
            await this.unlinkTracked(filePath);
            continue;
          }
          const parsedTime =
            typeof parsed.lastAccessedAt === 'number' && Number.isFinite(parsed.lastAccessedAt)
              ? parsed.lastAccessedAt
              : 0;
          const lastAccessedAt = Math.max(parsedTime, metaStat.mtimeMs, stat.mtimeMs);
          if (lastAccessedAt > this.accessClock) {
            this.accessClock = Math.floor(lastAccessedAt);
          }
          validHashes.add(hash);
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
          await this.unlinkTracked(metaPath);
          await this.unlinkTracked(filePath);
        }
      }
      for (const bin of managedBins) {
        if (!validHashes.has(bin.hash) && !this.inFlightWrites.has(bin.hash)) {
          await this.unlinkTracked(bin.filePath);
        }
      }
      this.indexed = true;
      await this.evictIfNeeded();
    })().finally(() => {
      this.warmupPromise = null;
    });
    return this.warmupPromise;
  }

  has(key: string): boolean {
    if (this.maxBytes <= 0 || !key) return false;
    this.ensureIndexedSync();
    return this.entries.has(hashCacheKey(key));
  }

  async delete(key: string): Promise<boolean> {
    if (!key) return false;
    if (!this.indexed) await this.warmupIndex();
    const hash = hashCacheKey(key);
    const entry = this.entries.get(hash);
    this.entries.delete(hash);
    const binPath = path.join(this.cacheDir, `${hash}.bin`);
    const metaPath = path.join(this.cacheDir, `${hash}.meta.json`);
    await this.unlinkTracked(binPath);
    await this.unlinkTracked(metaPath);
    return Boolean(entry);
  }

  private unlinkSyncTracked(filePath: string): boolean {
    try {
      fs.unlinkSync(filePath);
      this.pendingUnlinks.delete(filePath);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        this.pendingUnlinks.delete(filePath);
        return true;
      }
      this.pendingUnlinks.add(filePath);
      return false;
    }
  }

  private async unlinkTracked(filePath: string): Promise<boolean> {
    try {
      await fs.promises.unlink(filePath);
      this.pendingUnlinks.delete(filePath);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        this.pendingUnlinks.delete(filePath);
        return true;
      }
      this.pendingUnlinks.add(filePath);
      return false;
    }
  }

  private retryPendingUnlinksSync(): void {
    for (const filePath of [...this.pendingUnlinks]) {
      this.unlinkSyncTracked(filePath);
    }
  }

  private async scanAndMeasureOrphanBins(): Promise<number> {
    for (const filePath of [...this.pendingUnlinks]) {
      await this.unlinkTracked(filePath);
    }
    if (!fs.existsSync(this.cacheDir)) return 0;
    let names: string[];
    try {
      names = await fs.promises.readdir(this.cacheDir);
    } catch {
      return 0;
    }
    let orphanBytes = 0;
    for (const name of names) {
      const binMatch = MANAGED_BIN_RE.exec(name);
      if (binMatch) {
        const hash = binMatch[1];
        if (this.entries.has(hash) || this.inFlightWrites.has(hash)) continue;
        const fullPath = path.join(this.cacheDir, name);
        const removed = await this.unlinkTracked(fullPath);
        if (!removed) {
          try {
            const stat = await fs.promises.stat(fullPath);
            if (stat.isFile() && stat.size > 0) orphanBytes += stat.size;
          } catch {
            // 忽略并发消失的文件
          }
        }
        continue;
      }
      const metaMatch = MANAGED_META_RE.exec(name);
      if (metaMatch) {
        const hash = metaMatch[1];
        if (this.entries.has(hash) || this.inFlightWrites.has(hash)) continue;
        await this.unlinkTracked(path.join(this.cacheDir, name));
      }
    }
    return orphanBytes;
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

    const validHashes = new Set<string>();
    const managedBins: Array<{ hash: string; filePath: string }> = [];

    for (const name of names) {
      // 启动阶段尚无在途写入，安全清理上次异常退出遗留的 .tmp 临时文件
      if (name.endsWith('.tmp')) {
        this.unlinkSyncTracked(path.join(this.cacheDir, name));
        continue;
      }
      const binMatch = MANAGED_BIN_RE.exec(name);
      if (binMatch) {
        managedBins.push({ hash: binMatch[1], filePath: path.join(this.cacheDir, name) });
        continue;
      }
      const metaMatch = MANAGED_META_RE.exec(name);
      if (!metaMatch) continue;
      const hash = metaMatch[1];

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
          this.unlinkSyncTracked(metaPath);
          this.unlinkSyncTracked(filePath);
          continue;
        }
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size !== parsed.size) {
          this.unlinkSyncTracked(metaPath);
          this.unlinkSyncTracked(filePath);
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
        validHashes.add(hash);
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
        this.unlinkSyncTracked(metaPath);
        this.unlinkSyncTracked(filePath);
      }
    }

    // 清理无匹配元数据的孤立 .bin 文件（不依赖 statSync，兼容无 stat mock 的受限环境）
    for (const bin of managedBins) {
      if (!validHashes.has(bin.hash)) {
        this.unlinkSyncTracked(bin.filePath);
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

  private async persistMetaAtomic(entry: CacheIndexEntry): Promise<boolean> {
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
      return true;
    } catch {
      await unlinkSafe(tmpMeta);
      return false;
    } finally {
      this.inFlightTmpPaths.delete(tmpMeta);
    }
  }

  get(key: string): CacheRecord | null {
    if (this.maxBytes <= 0 || !key) return null;
    this.ensureIndexedSync();
    const hash = hashCacheKey(key);
    const entry = this.entries.get(hash);
    if (!entry) return null;

    try {
      const stat = fs.statSync(entry.filePath);
      if (!stat.isFile() || stat.size <= 0 || stat.size !== entry.size) {
        this.entries.delete(hash);
        this.unlinkSyncTracked(entry.filePath);
        this.unlinkSyncTracked(entry.metaPath);
        return null;
      }
    } catch {
      this.entries.delete(hash);
      this.unlinkSyncTracked(entry.filePath);
      this.unlinkSyncTracked(entry.metaPath);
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
    this.ensureIndexedSync();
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
    let sessionPendingBytes = 0;
    let exceededMax = false;
    let aborted = false;
    let streamError: Error | null = null;
    let settled = false;
    let abortPromise: Promise<void> | null = null;
    let renamedBin = false;

    const releasePending = (delta: number) => {
      const actual = Math.min(sessionPendingBytes, Math.max(0, delta));
      if (actual === 0) return;
      sessionPendingBytes -= actual;
      this.totalPendingBytes = Math.max(0, this.totalPendingBytes - actual);
    };

    const clearSessionPending = () => {
      if (sessionPendingBytes > 0) {
        this.totalPendingBytes = Math.max(0, this.totalPendingBytes - sessionPendingBytes);
        sessionPendingBytes = 0;
      }
    };

    const closedPromise = new Promise<void>((resolve) => {
      if ((writeStream as { closed?: boolean }).closed) {
        resolve();
        return;
      }
      writeStream.once('close', () => resolve());
    });
    writeStream.on('error', (err) => {
      streamError = err;
      clearSessionPending();
    });
    writeStream.once('close', () => {
      clearSessionPending();
    });

    // 放弃尚未提交的临时文件时立即允许同键重试，旧会话清理不能解除新会话的锁。
    let ownsKey = true;
    const releaseKey = () => {
      if (!ownsKey) return;
      ownsKey = false;
      this.inFlightWrites.delete(hash);
    };
    const releaseTracking = () => {
      clearSessionPending();
      releaseKey();
      this.inFlightTmpPaths.delete(tmpPath);
    };

    const abort = (): Promise<void> => {
      if (abortPromise) return abortPromise;
      if (!settled) releaseKey();
      aborted = true;
      settled = true;
      clearSessionPending();
      abortPromise = (async () => {
        try {
          if (!writeStream.destroyed) {
            writeStream.destroy();
          }
          await closedPromise;
        } catch {
          // 忽略关闭异常
        }
        await unlinkSafe(tmpPath);
        if (renamedBin) {
          this.entries.delete(hash);
          await this.unlinkTracked(binPath);
          await this.unlinkTracked(metaPath);
        }
        releaseTracking();
      })();
      return abortPromise;
    };

    const waitForDrain = (timeoutMs: number = this.drainTimeoutMs): Promise<boolean> => {
      if (aborted || settled || streamError) return Promise.resolve(false);
      if (!writeStream.writableNeedDrain) return Promise.resolve(true);
      const boundedMs = Math.max(10, timeoutMs);
      return new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          writeStream.removeListener('drain', onDrain);
          writeStream.removeListener('error', onFail);
          writeStream.removeListener('close', onFail);
          resolve(ok && !aborted && !streamError);
        };
        const onDrain = () => finish(true);
        const onFail = () => finish(false);
        const timer = setTimeout(() => finish(false), boundedMs);
        timer.unref?.();
        writeStream.once('drain', onDrain);
        writeStream.once('error', onFail);
        writeStream.once('close', onFail);
      });
    };

    const commit = async (expectedSize?: number | null): Promise<boolean> => {
      if (aborted && abortPromise) {
        await abortPromise;
        return false;
      }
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
          aborted ||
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
        renamedBin = true;
        const entry: CacheIndexEntry = {
          hash,
          key,
          filePath: binPath,
          metaPath,
          contentType: cleanContentType,
          size: writtenBytes,
          lastAccessedAt: this.nextAccessTick()
        };
        const metaOk = await this.persistMetaAtomic(entry);
        if (!metaOk) {
          this.entries.delete(hash);
          await this.unlinkTracked(binPath);
          await this.unlinkTracked(metaPath);
          releaseTracking();
          return false;
        }
        this.entries.set(hash, entry);
        releaseTracking();

        await this.evictIfNeeded(hash);
        return true;
      } catch {
        await unlinkSafe(tmpPath);
        if (renamedBin) {
          this.entries.delete(hash);
          await this.unlinkTracked(binPath);
          await this.unlinkTracked(metaPath);
        }
        releaseTracking();
        return false;
      }
    };

    return {
      write: (chunk: Buffer): boolean => {
        if (aborted || settled || streamError || exceededMax) return false;
        if (!chunk || chunk.length === 0) return true;
        if (writtenBytes + chunk.length > this.maxBytes) {
          exceededMax = true;
          void abort();
          return false;
        }
        const effectivePending = Math.max(sessionPendingBytes, writeStream.writableLength || 0);
        if (
          effectivePending + chunk.length > this.maxPendingBytesPerSession ||
          this.totalPendingBytes + chunk.length > this.maxTotalPendingBytes
        ) {
          void abort();
          return false;
        }
        writtenBytes += chunk.length;
        sessionPendingBytes += chunk.length;
        this.totalPendingBytes += chunk.length;
        try {
          const canContinue = writeStream.write(chunk, () => {
            releasePending(chunk.length);
          });
          return Boolean(canContinue) && !aborted && !streamError;
        } catch (err) {
          streamError = err instanceof Error ? err : new Error(String(err));
          void abort();
          return false;
        }
      },
      commit,
      abort,
      waitForDrain,
      isAborted: () => aborted,
      getPendingBytes: () => Math.max(sessionPendingBytes, writeStream.writableLength || 0)
    };
  }

  private async evictIfNeeded(protectedHash?: string): Promise<void> {
    const orphanBytes = await this.scanAndMeasureOrphanBins();
    let totalBytes = orphanBytes;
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
      await this.unlinkTracked(entry.filePath);
      await this.unlinkTracked(entry.metaPath);
    }

    // 极端兜底：若仅剩受保护条目仍超限（例如写入中途 maxBytes 被调小）
    if (totalBytes > this.maxBytes && protectedHash) {
      const target = this.entries.get(protectedHash);
      if (target) {
        this.entries.delete(protectedHash);
        await this.unlinkTracked(target.filePath);
        await this.unlinkTracked(target.metaPath);
      }
    }
  }

  async getStats(): Promise<AudioCacheStats> {
    if (!this.indexed) await this.warmupIndex();
    this.retryPendingUnlinksSync();
    let bytes = await this.scanAndMeasureOrphanBins();
    let files = 0;
    for (const [hash, entry] of [...this.entries.entries()]) {
      try {
        const stat = await fs.promises.stat(entry.filePath);
        if (stat.isFile() && stat.size > 0) {
          bytes += stat.size;
          files += 1;
        } else {
          this.entries.delete(hash);
          await this.unlinkTracked(entry.filePath);
          await this.unlinkTracked(entry.metaPath);
        }
      } catch {
        this.entries.delete(hash);
        await this.unlinkTracked(entry.filePath);
        await this.unlinkTracked(entry.metaPath);
      }
    }
    return {
      bytes,
      files,
      maxBytes: this.maxBytes
    };
  }

  async clear(): Promise<void> {
    this.indexed = true;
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
    if (!this.indexed) await this.warmupIndex();
    this.maxBytes = normalizeMaxBytes(maxBytes);
    await this.evictIfNeeded();
  }
}
