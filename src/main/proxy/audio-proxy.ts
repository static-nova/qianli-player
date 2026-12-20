import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { Readable, Transform } from 'node:stream';
import type { AudioDiskCache, CacheRecord, CacheWriteSession } from './audio-cache';

type StreamEntry =
  | {
      kind: 'remote';
      targetUrl: string;
      headers: Record<string, string>;
      expiresAt: number;
      cacheKey?: string;
    }
  | {
      kind: 'local';
      filePath: string;
      contentType: string;
      expiresAt: number;
    };

interface LocalCoverEntry {
  data: Buffer;
  mimeType: string;
}

const MAX_LOCAL_COVER_BYTES = 4 * 1024 * 1024;
const MAX_LOCAL_COVERS = 500;

export interface AudioProxyOptions {
  /** 仅用于本地单测放行回环上游，生产默认 false。 */
  allowLoopbackUpstream?: boolean;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxTokens?: number;
  diskCache?: AudioDiskCache;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_TOKENS = 200;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_TIMEOUT_MS = 20_000;
const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type ByteRangeParseResult =
  | { kind: 'none' }
  | { kind: 'ok'; start: number; end: number }
  | { kind: 'unsatisfiable' };

function parseSingleByteRange(rangeHeader: string | undefined, totalSize: number): ByteRangeParseResult {
  if (!rangeHeader) return { kind: 'none' };
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return { kind: 'none' };
  }
  const m = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!m) return { kind: 'unsatisfiable' };
  const startStr = m[1];
  const endStr = m[2];
  if (!startStr && !endStr) return { kind: 'unsatisfiable' };
  if (totalSize <= 0) return { kind: 'unsatisfiable' };

  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
    const start = Math.max(0, totalSize - suffix);
    return { kind: 'ok', start, end: totalSize - 1 };
  }

  const start = Number(startStr);
  const end = endStr ? Number(endStr) : totalSize - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { kind: 'unsatisfiable' };
  }
  return { kind: 'ok', start, end: Math.min(end, totalSize - 1) };
}

/** 仅允许带明确 Content-Length 的完整 200 OK 或覆盖完整文件 0-(total-1)/total 的 206（且无 content-encoding）写入磁盘缓存。 */
function resolveCacheableExpectedSize(
  upstream: Response,
  hasContentEncoding: boolean
): number | false {
  if (hasContentEncoding) return false;

  const rawLength = upstream.headers.get('content-length');
  let parsedLength: number | null = null;
  if (rawLength !== null) {
    const trimmed = rawLength.trim();
    if (!/^\d+$/.test(trimmed)) return false;
    const n = Number(trimmed);
    if (!Number.isSafeInteger(n) || n <= 0) return false;
    parsedLength = n;
  }

  if (upstream.status === 200) {
    return parsedLength !== null ? parsedLength : false;
  }

  if (upstream.status === 206) {
    const contentRange = upstream.headers.get('content-range')?.trim() ?? '';
    const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(contentRange);
    if (!m) return false;
    const start = Number(m[1]);
    const end = Number(m[2]);
    const total = Number(m[3]);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      start !== 0 ||
      end !== total - 1
    ) {
      return false;
    }
    if (parsedLength !== null && parsedLength !== total) {
      return false;
    }
    return total;
  }

  return false;
}

function classifyIpv4(octets: [number, number, number, number]): 'loopback' | 'blocked' | 'public' {
  const [a, b] = octets;
  if (a === 127) return 'loopback';
  if (a === 0) return 'blocked';
  if (a === 10) return 'blocked';
  if (a === 100 && b >= 64 && b <= 127) return 'blocked';
  if (a === 169 && b === 254) return 'blocked';
  if (a === 172 && b >= 16 && b <= 31) return 'blocked';
  if (a === 192 && b === 168) return 'blocked';
  if (a >= 224) return 'blocked';
  return 'public';
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function classifyHost(rawHostname: string): 'loopback' | 'blocked' | 'public' {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return 'blocked';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  if (host.endsWith('.local') || host.endsWith('.internal')) return 'blocked';

  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const octets = parseIpv4Octets(host);
    return octets ? classifyIpv4(octets) : 'blocked';
  }
  if (ipVer === 6) {
    if (host === '::1' || host === '0:0:0:0:0:0:0:1') return 'loopback';
    if (host === '::' || host === '0:0:0:0:0:0:0:0') return 'blocked';
    // IPv4 映射地址 ::ffff:a.b.c.d 或 URL 归一化后的 ::ffff:xxxx:xxxx
    const v4Dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host);
    if (v4Dotted) {
      const octets = parseIpv4Octets(v4Dotted[1]);
      return octets ? classifyIpv4(octets) : 'blocked';
    }
    const v4Hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
    if (v4Hex) {
      const hi = parseInt(v4Hex[1], 16);
      const lo = parseInt(v4Hex[2], 16);
      return classifyIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    if (/^fe[89ab][0-9a-f]:/i.test(host)) return 'blocked';
    if (/^f[cd][0-9a-f]{2}:/i.test(host)) return 'blocked';
    if (/^ff/i.test(host)) return 'blocked';
    return 'public';
  }
  return 'public';
}

/** 本地 HTTP Range 音频流代理，仅绑定 127.0.0.1 并强制校验限时令牌与上游安全边界。 */
export class AudioProxyServer {
  private server: http.Server | null = null;
  private port = 0;
  private readonly tokens = new Map<string, StreamEntry>();
  private coverReader?: (id: string, digest: string) => Promise<LocalCoverEntry | null>;

  setCoverReader(reader: (id: string, digest: string) => Promise<LocalCoverEntry | null>): void {
    this.coverReader = reader;
  }

  private readonly covers = new Map<string, LocalCoverEntry>();
  private readonly allowLoopbackUpstream: boolean;
  private readonly connectTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly maxTokens: number;
  private readonly diskCache?: AudioDiskCache;

  constructor(options: AudioProxyOptions = {}) {
    this.allowLoopbackUpstream = Boolean(options.allowLoopbackUpstream);
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxTokens = Math.max(1, options.maxTokens ?? DEFAULT_MAX_TOKENS);
    this.diskCache = options.diskCache;
  }

  async start(): Promise<number> {
    if (this.server) return this.port;
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      server.once('error', onError);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', onError);
        resolve();
      });
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      throw new Error('Failed to bind local AudioProxyServer port');
    }
    this.server = server;
    this.port = addr.port;
    return this.port;
  }

  async stop(): Promise<void> {
    this.tokens.clear();
    this.covers.clear();
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    this.port = 0;
    s.closeAllConnections?.();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  getPort(): number {
    return this.port;
  }

  private assertAllowedUpstreamUrl(rawUrl: string): URL {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error('Invalid stream targetUrl');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`Unsupported stream targetUrl protocol: ${parsedUrl.protocol}`);
    }
    const hostClass = classifyHost(parsedUrl.hostname);
    if (hostClass === 'blocked' || (hostClass === 'loopback' && !this.allowLoopbackUpstream)) {
      throw new Error(`Blocked upstream stream host: ${parsedUrl.hostname}`);
    }
    return parsedUrl;
  }

  registerStream(
    targetUrl: string,
    headers: Record<string, string> = {},
    ttlMs: number = DEFAULT_TTL_MS,
    options?: { cacheKey?: string }
  ): { streamUrl: string; expiresAt: number } {
    if (!this.port) throw new Error('AudioProxyServer is not started');
    if (!Number.isFinite(ttlMs)) {
      throw new Error('Invalid stream TTL');
    }

    const parsedUrl = this.assertAllowedUpstreamUrl(targetUrl);

    this.pruneExpired();
    while (this.tokens.size >= this.maxTokens) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }

    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    const cacheKey = options?.cacheKey?.trim() || undefined;
    this.tokens.set(token, {
      kind: 'remote',
      targetUrl: parsedUrl.toString(),
      headers,
      expiresAt,
      ...(cacheKey ? { cacheKey } : {})
    });
    return {
      streamUrl: `http://127.0.0.1:${this.port}/stream/${token}`,
      expiresAt
    };
  }

  /** 注册本地音频文件限时直出令牌（完全绕过 AudioDiskCache，原生支持 Range/206/416/HEAD）。 */
  registerLocalFile(
    filePath: string,
    contentType: string,
    ttlMs: number = DEFAULT_TTL_MS
  ): { streamUrl: string; expiresAt: number } {
    if (!this.port) throw new Error('AudioProxyServer is not started');
    if (!Number.isFinite(ttlMs)) {
      throw new Error('Invalid stream TTL');
    }
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw new Error('Invalid local audio filePath');
    }

    this.pruneExpired();
    while (this.tokens.size >= this.maxTokens) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }

    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    this.tokens.set(token, {
      kind: 'local',
      filePath,
      contentType: contentType?.trim() || 'application/octet-stream',
      expiresAt
    });
    return {
      streamUrl: `http://127.0.0.1:${this.port}/stream/${token}`,
      expiresAt
    };
  }

  /** 注册本地内嵌封面图片（校验 image/*、单张 <= 4MB、按 SHA-256 去重、上限 500 淘汰最旧项）。 */
  registerLocalCover(data: Buffer, mimeType: string): string {
    if (!this.port) throw new Error('AudioProxyServer is not started');
    if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_LOCAL_COVER_BYTES) {
      throw new Error('Invalid local cover data or size exceeds 4MB');
    }
    const cleanMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
    if (!/^image\/[a-z0-9.+-]+$/i.test(cleanMime) || cleanMime.includes('svg')) {
      throw new Error(`Unsupported local cover mimeType: ${cleanMime}`);
    }

    const id = crypto.createHash('sha256').update(data).digest('hex').slice(0, 32);
    if (this.covers.has(id)) {
      return `http://127.0.0.1:${this.port}/cover/${id}`;
    }

    while (this.covers.size >= MAX_LOCAL_COVERS) {
      const oldest = this.covers.keys().next().value;
      if (oldest === undefined) break;
      this.covers.delete(oldest);
    }

    this.covers.set(id, { data: Buffer.from(data), mimeType: cleanMime });
    return `http://127.0.0.1:${this.port}/cover/${id}`;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.tokens.entries()) {
      if (entry.expiresAt <= now) this.tokens.delete(key);
    }
  }

  private async fetchWithManualRedirects(
    initialUrl: string,
    method: 'GET' | 'HEAD',
    headers: Record<string, string>,
    signal: AbortSignal
  ): Promise<Response> {
    let currentUrl = this.assertAllowedUpstreamUrl(initialUrl).toString();

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const res = await fetch(currentUrl, {
        method,
        headers,
        redirect: 'manual',
        signal
      });

      if (!REDIRECT_STATUSES.has(res.status)) {
        return res;
      }

      const location = res.headers.get('location');
      if (!location) {
        return res;
      }

      await res.body?.cancel().catch(() => {});
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error('Too many upstream redirects');
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new Error('Invalid redirect Location');
      }
      currentUrl = this.assertAllowedUpstreamUrl(nextUrl.toString()).toString();
    }

    throw new Error('Too many upstream redirects');
  }

  private serveDiskFile(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    record: Pick<CacheRecord, 'filePath' | 'size' | 'contentType'>
  ): void {
    const isHead = req.method === 'HEAD';
    const rangeResult = parseSingleByteRange(
      typeof req.headers.range === 'string' ? req.headers.range : undefined,
      record.size
    );

    if (rangeResult.kind === 'unsatisfiable') {
      res.writeHead(416, {
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes */${record.size}`
      });
      res.end();
      return;
    }

    let start = 0;
    let end = Math.max(0, record.size - 1);
    let status = 200;
    const headers: Record<string, string> = {
      'Cache-Control': 'no-store',
      'Accept-Ranges': 'bytes',
      'Content-Type': record.contentType
    };

    if (rangeResult.kind === 'ok') {
      status = 206;
      start = rangeResult.start;
      end = rangeResult.end;
      headers['Content-Range'] = `bytes ${start}-${end}/${record.size}`;
      headers['Content-Length'] = String(end - start + 1);
    } else {
      headers['Content-Length'] = String(record.size);
    }

    res.writeHead(status, headers);
    if (isHead || record.size === 0) {
      res.end();
      return;
    }

    const fileStream = fs.createReadStream(record.filePath, { start, end });
    res.on('close', () => {
      if (!res.writableEnded) {
        fileStream.destroy();
      }
    });
    res.on('error', () => {
      fileStream.destroy();
    });
    fileStream.on('error', () => {
      if (!res.destroyed) {
        res.destroy();
      }
    });
    fileStream.pipe(res);
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, {
        Allow: 'GET, HEAD',
        'Cache-Control': 'no-store'
      });
      res.end('Method Not Allowed');
      return;
    }

    const urlPath = req.url ?? '';

    const coverMatch = /^\/cover\/([a-f0-9]{16,64})$/.exec(urlPath);
    if (coverMatch) {
      const id = coverMatch[1];
      const cover = (id.length === 24 || id.length === 56) && this.coverReader
        ? await this.coverReader(id.slice(0, 24), id.slice(24)).catch(() => null)
        : this.covers.get(id);
      if (!cover) {
        res.writeHead(404, { 'Cache-Control': 'no-store' });
        res.end('Cover not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': cover.mimeType,
        'Content-Length': String(cover.data.length),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(cover.data);
      }
      return;
    }

    const match = /^\/stream\/([A-Za-z0-9_-]+)$/.exec(urlPath);
    if (!match) {
      res.writeHead(404, { 'Cache-Control': 'no-store' });
      res.end('Not Found');
      return;
    }

    const token = match[1];
    const entry = this.tokens.get(token);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.tokens.delete(token);
      res.writeHead(404, { 'Cache-Control': 'no-store' });
      res.end('Stream expired');
      return;
    }

    // 本地音频文件：完全绕过 AudioDiskCache，直接切片流式响应
    if (entry.kind === 'local') {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(entry.filePath);
        if (!stat.isFile()) {
          res.writeHead(404, { 'Cache-Control': 'no-store' });
          res.end('Local file unavailable');
          return;
        }
      } catch {
        res.writeHead(404, { 'Cache-Control': 'no-store' });
        res.end('Local file not found');
        return;
      }
      this.serveDiskFile(req, res, {
        filePath: entry.filePath,
        size: stat.size,
        contentType: entry.contentType
      });
      return;
    }

    // 磁盘缓存命中：直接本地文件切片响应，零上游请求
    if (this.diskCache && entry.cacheKey) {
      const cached = this.diskCache.get(entry.cacheKey);
      if (cached) {
        this.serveDiskFile(req, res, cached);
        return;
      }
    }

    const forwardHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ...entry.headers
    };
    if (typeof req.headers.range === 'string') {
      forwardHeaders.Range = req.headers.range;
    }

    const controller = new AbortController();
    let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      controller.abort();
    }, this.connectTimeoutMs);
    connectTimer.unref?.();

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let nodeStream: Readable | null = null;
    let cacheTee: Transform | null = null;
    let writeSession: CacheWriteSession | null = null;
    let streamEndedCleanly = false;
    let abortedOrErrored = false;

    const abortCacheSession = () => {
      if (!writeSession) return;
      const session = writeSession;
      writeSession = null;
      void session.abort();
    };

    const clearTimers = () => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    // 使用 res.close 且判断 !res.writableEnded && !streamEndedCleanly，避免读取完毕或提交落盘阶段误中止
    res.on('close', () => {
      clearTimers();
      if (!res.writableEnded && !streamEndedCleanly) {
        abortedOrErrored = true;
        abortCacheSession();
        controller.abort();
        cacheTee?.destroy();
        nodeStream?.destroy();
      }
    });
    res.on('error', () => {
      clearTimers();
      abortedOrErrored = true;
      abortCacheSession();
      controller.abort();
      cacheTee?.destroy();
      nodeStream?.destroy();
    });

    const isHead = req.method === 'HEAD';

    try {
      const upstream = await this.fetchWithManualRedirects(
        entry.targetUrl,
        isHead ? 'HEAD' : 'GET',
        forwardHeaders,
        controller.signal
      );

      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }

      if (res.destroyed || controller.signal.aborted) {
        await upstream.body?.cancel().catch(() => {});
        return;
      }

      const responseHeaders: Record<string, string> = {
        'Cache-Control': 'no-store',
        'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes'
      };
      const hasContentEncoding = upstream.headers.has('content-encoding');
      for (const h of ['content-type', 'content-length', 'content-range']) {
        if (h === 'content-length' && hasContentEncoding) continue;
        const val = upstream.headers.get(h);
        if (val) responseHeaders[h] = val;
      }

      res.writeHead(upstream.status, responseHeaders);
      if (isHead || !upstream.body) {
        await upstream.body?.cancel().catch(() => {});
        res.end();
        return;
      }

      const expectedCacheSize =
        this.diskCache && entry.cacheKey
          ? resolveCacheableExpectedSize(upstream, hasContentEncoding)
          : false;
      if (expectedCacheSize !== false && this.diskCache && entry.cacheKey) {
        writeSession = this.diskCache.createWriteSession(
          entry.cacheKey,
          upstream.headers.get('content-type') || 'application/octet-stream'
        );
      }

      const stream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream = stream;

      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          abortedOrErrored = true;
          abortCacheSession();
          controller.abort();
          stream.destroy(new Error('Upstream audio stream stalled'));
        }, this.idleTimeoutMs);
        idleTimer.unref?.();
      };

      resetIdleTimer();
      stream.on('data', () => {
        resetIdleTimer();
      });
      stream.on('close', clearTimers);
      stream.on('error', () => {
        abortedOrErrored = true;
        clearTimers();
        abortCacheSession();
        cacheTee?.destroy();
        // 已发送响应头后的流中断必须销毁连接，防止 res.end() 伪造正常 EOF 误触发 <audio> ended
        if (!res.destroyed) {
          res.destroy();
        }
      });

      if (writeSession) {
        // 尾块落盘屏障：仅暂存最后一片直至 commit 原子 rename 完成再推送收尾，
        // 既保持流式首帧零阻塞，又保证客户端收到最后一字节时磁盘缓存已 100% 可命中
        let pendingChunk: Buffer | null = null;
        const tee = new Transform({
          transform(chunk, _encoding, callback) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (buf.length === 0) {
              callback();
              return;
            }
            if (writeSession && !abortedOrErrored) {
              writeSession.write(buf);
            }
            if (pendingChunk) {
              this.push(pendingChunk);
            }
            pendingChunk = buf;
            callback();
          },
          flush(callback) {
            clearTimers();
            streamEndedCleanly = true;
            const session = writeSession;
            writeSession = null;
            const finish = () => {
              if (pendingChunk && !res.destroyed) {
                this.push(pendingChunk);
              }
              pendingChunk = null;
              callback();
            };
            if (!abortedOrErrored && session) {
              void session
                .commit(expectedCacheSize === false ? null : expectedCacheSize)
                .catch(() => {})
                .finally(finish);
            } else {
              finish();
            }
          }
        });
        tee.on('error', () => {
          abortedOrErrored = true;
          clearTimers();
          abortCacheSession();
          if (!res.destroyed) {
            res.destroy();
          }
        });
        cacheTee = tee;
        stream.pipe(tee).pipe(res);
      } else {
        stream.on('end', clearTimers);
        stream.pipe(res);
      }
    } catch {
      abortedOrErrored = true;
      clearTimers();
      abortCacheSession();
      if (!res.headersSent) {
        res.writeHead(502, { 'Cache-Control': 'no-store' });
        res.end('Upstream audio error');
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  }
}
