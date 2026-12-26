import crypto from 'node:crypto';
import { retryDeadline } from '../providers/stream-budget';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { Readable, Transform } from 'node:stream';
import type { AudioDiskCache, CacheRecord, CacheWriteSession } from './audio-cache';

type StreamEntry =
  | {
      kind: 'remote';
      scope: string;
      targetUrl: string;
      fallbackUrls: string[];
      headers: Record<string, string>;
      expiresAt: number;
      cacheKey?: string;
      bypassCache?: boolean;
    }
  | {
      kind: 'local';
      filePath: string;
      contentType: string;
      expiresAt: number;
      trackId?: string;
    };

export type LocalFileAuthorizer = (info: {
  filePath: string;
  trackId?: string;
}) => { filePath: string; contentType?: string } | null;

interface LocalCoverEntry {
  data: Buffer;
  mimeType: string;
}

const MAX_LOCAL_COVER_BYTES = 4 * 1024 * 1024;
const MAX_LOCAL_COVERS = 120;
const MAX_LOCAL_COVER_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_BLOCKED_ORIGINS = 256;

export interface AudioProxyOptions {
  fetchImpl?: typeof fetch;
  /** 仅用于本地单测放行回环上游，生产默认 false。 */
  allowLoopbackUpstream?: boolean;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxTokens?: number;
  diskCache?: AudioDiskCache;
  onUpstreamError?: (err: unknown, context: { url: string; method: string }) => void;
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

/** 分类响应 Content-Type：明确拒绝 HTML/JSON/XML/文本等错误页，兼容常见音频与通用二进制流。 */
function classifyCacheableContentType(rawHeader: string | null): 'audio' | 'sniff' | 'reject' {
  const mime = (rawHeader ?? '').split(';')[0].trim().toLowerCase();
  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    return 'sniff';
  }
  if (
    mime.startsWith('text/') ||
    mime.startsWith('image/') ||
    mime.startsWith('multipart/') ||
    mime === 'application/json' ||
    mime.endsWith('+json') ||
    mime === 'application/xml' ||
    mime === 'application/xhtml+xml' ||
    mime.endsWith('+xml') ||
    mime === 'application/javascript' ||
    mime === 'application/ecmascript'
  ) {
    return 'reject';
  }
  if (
    mime.startsWith('audio/') ||
    mime === 'application/ogg' ||
    mime === 'application/mp4' ||
    mime === 'application/flac' ||
    mime === 'application/x-flac' ||
    mime === 'video/mp4' ||
    mime === 'video/webm' ||
    mime === 'video/ogg'
  ) {
    return 'audio';
  }
  return 'reject';
}

function looksLikeTextErrorPayload(buf: Buffer): boolean {
  let offset = 0;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    offset = 3;
  }
  while (offset < buf.length && (buf[offset] === 0x20 || buf[offset] === 0x09 || buf[offset] === 0x0a || buf[offset] === 0x0d)) {
    offset++;
  }
  if (offset >= buf.length) return false;
  const prefix = buf.subarray(offset, offset + 16).toString('utf-8').toLowerCase();
  return (
    prefix.startsWith('<!doctype') ||
    prefix.startsWith('<html') ||
    prefix.startsWith('<head') ||
    prefix.startsWith('<body') ||
    prefix.startsWith('<?xml') ||
    prefix.startsWith('<error') ||
    prefix.startsWith('<title') ||
    prefix.startsWith('{"') ||
    prefix.startsWith('["')
  );
}

function hasKnownAudioSignature(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // ID3v2
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  // MPEG / ADTS frame sync
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x18) !== 0x08 && (buf[1] & 0x06) !== 0x00) {
    return true;
  }
  // fLaC / OggS / MAC  / wvpk
  const head4 = buf.subarray(0, 4).toString('ascii');
  if (head4 === 'fLaC' || head4 === 'OggS' || head4 === 'MAC ' || head4 === 'wvpk') return true;
  // EBML (WebM/MKA)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  // ASF/WMA
  if (buf[0] === 0x30 && buf[1] === 0x26 && buf[2] === 0xb2 && buf[3] === 0x75) return true;
  // RIFF....WAVE / FORM....AIFF/AIFC
  if (buf.length >= 12) {
    const form8 = buf.subarray(8, 12).toString('ascii');
    if (head4 === 'RIFF' && form8 === 'WAVE') return true;
    if (head4 === 'FORM' && (form8 === 'AIFF' || form8 === 'AIFC')) return true;
  }
  // MP4 / M4A ftyp box
  if (buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') return true;
  return false;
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
  private readonly blockedUntil = new Map<string, number>();
  private readonly tokens = new Map<string, StreamEntry>();
  private coverReader?: (id: string, digest: string) => Promise<LocalCoverEntry | null>;

  setCoverReader(reader: (id: string, digest: string) => Promise<LocalCoverEntry | null>): void {
    this.coverReader = reader;
  }

  private localFileAuthorizer: LocalFileAuthorizer | null = null;

  setLocalFileAuthorizer(authorizer: LocalFileAuthorizer | null): void {
    this.localFileAuthorizer = authorizer;
  }

  /** 主动吊销所有已失去目录授权的本地文件令牌（防止目录移除后重加复活旧 URL）。 */
  revokeUnauthorizedLocalFiles(): number {
    if (!this.localFileAuthorizer) return 0;
    let revoked = 0;
    for (const [token, entry] of [...this.tokens.entries()]) {
      if (entry.kind !== 'local') continue;
      if (!this.localFileAuthorizer({ filePath: entry.filePath, trackId: entry.trackId })) {
        this.tokens.delete(token);
        revoked += 1;
      }
    }
    return revoked;
  }

  private readonly covers = new Map<string, LocalCoverEntry>();
  private coverTotalBytes = 0;
  private readonly allowLoopbackUpstream: boolean;
  private readonly connectTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly maxTokens: number;
  private readonly diskCache?: AudioDiskCache;
  private readonly onUpstreamError?: (err: unknown, context: { url: string; method: string }) => void;

  private readonly fetchImpl: typeof fetch;

  constructor(options: AudioProxyOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.allowLoopbackUpstream = Boolean(options.allowLoopbackUpstream);
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxTokens = Math.max(1, options.maxTokens ?? DEFAULT_MAX_TOKENS);
    this.diskCache = options.diskCache;
    this.onUpstreamError = options.onUpstreamError;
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
    this.coverTotalBytes = 0;
    this.blockedUntil.clear();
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
    options?: { cacheKey?: string; bypassCache?: boolean; fallbackUrls?: string[]; scope?: string }
  ): { streamUrl: string; expiresAt: number } {
    if (!this.port) throw new Error('AudioProxyServer is not started');
    if (!Number.isFinite(ttlMs)) {
      throw new Error('Invalid stream TTL');
    }

    const parsedUrl = this.assertAllowedUpstreamUrl(targetUrl);
    const candidates = new Set<string>();
    for (const raw of options?.fallbackUrls ?? []) {
      const url = this.assertAllowedUpstreamUrl(raw);
      if (url.href !== parsedUrl.href && candidates.size < 3) candidates.add(url.href);
    }

    this.pruneExpired();
    while (this.tokens.size >= this.maxTokens) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }

    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    const cacheKey = options?.cacheKey?.trim() || undefined;
    const bypassCache = Boolean(options?.bypassCache);
    this.tokens.set(token, {
      kind: 'remote',
      scope: options?.scope ?? 'guest',
      targetUrl: parsedUrl.toString(),
      fallbackUrls: [...candidates],
      headers,
      expiresAt,
      ...(cacheKey ? { cacheKey } : {}),
      ...(bypassCache ? { bypassCache: true } : {})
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
    ttlMs: number = DEFAULT_TTL_MS,
    options?: { trackId?: string }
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
      expiresAt,
      ...(options?.trackId ? { trackId: options.trackId } : {})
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
    const existing = this.covers.get(id);
    if (existing) {
      // LRU refresh on duplicate registration
      this.covers.delete(id);
      this.covers.set(id, existing);
      return `http://127.0.0.1:${this.port}/cover/${id}`;
    }

    while (
      this.covers.size >= MAX_LOCAL_COVERS ||
      this.coverTotalBytes + data.length > MAX_LOCAL_COVER_TOTAL_BYTES
    ) {
      const oldestKey = this.covers.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.covers.get(oldestKey);
      this.covers.delete(oldestKey);
      if (oldest) this.coverTotalBytes = Math.max(0, this.coverTotalBytes - oldest.data.length);
    }

    const copied = Buffer.from(data);
    this.covers.set(id, { data: copied, mimeType: cleanMime });
    this.coverTotalBytes += copied.length;
    return `http://127.0.0.1:${this.port}/cover/${id}`;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.tokens.entries()) {
      if (entry.expiresAt <= now) this.tokens.delete(key);
    }
    for (const [key, until] of this.blockedUntil.entries()) {
      if (until <= now) this.blockedUntil.delete(key);
    }
  }

  private async fetchWithManualRedirects(
    initialUrl: string,
    method: 'GET' | 'HEAD',
    headers: Headers,
    signal: AbortSignal,
    scope: string
  ): Promise<Response> {
    let currentUrl = this.assertAllowedUpstreamUrl(initialUrl);
    let requestHeaders = new Headers(headers);

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      signal.throwIfAborted();
      const channel = `${scope}:${currentUrl.origin}`;
      if ((this.blockedUntil.get(channel) ?? 0) > Date.now()) return new Response(null, { status: 429 });
      const res = await this.fetchImpl(currentUrl, {
        method,
        headers: requestHeaders,
        redirect: 'manual',
        signal
      });

      if (res.status === 429) {
        const now = Date.now();
        for (const [key, until] of this.blockedUntil) if (until <= now) this.blockedUntil.delete(key);
        while (this.blockedUntil.size >= MAX_BLOCKED_ORIGINS) {
          const oldest = this.blockedUntil.keys().next().value;
          if (oldest === undefined) break;
          this.blockedUntil.delete(oldest);
        }
        this.blockedUntil.set(channel, retryDeadline(res.headers.get('retry-after')));
      }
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
      const validated = this.assertAllowedUpstreamUrl(nextUrl.toString());
      if (validated.origin !== currentUrl.origin) {
        // 跨源后不再恢复原凭据，即使后续跳转回初始域名。
        requestHeaders = new Headers(requestHeaders);
        requestHeaders.delete('cookie');
        requestHeaders.delete('authorization');
      }
      currentUrl = validated;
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

    const coverMatch = /^\/cover\/([a-f0-9]{16,64})(?:\?.*)?$/.exec(urlPath);
    if (coverMatch) {
      const id = coverMatch[1];
      const cover = (id.length === 24 || id.length === 56) && this.coverReader
        ? await this.coverReader(id.slice(0, 24), id.slice(24)).catch(() => null)
        : (() => {
            const hit = this.covers.get(id);
            if (hit) {
              this.covers.delete(id);
              this.covers.set(id, hit);
            }
            return hit;
          })();
      if (!cover) {
        res.writeHead(404, { 'Cache-Control': 'no-store' });
        res.end('Cover not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': cover.mimeType,
        'Content-Length': String(cover.data.length),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*'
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

    // 本地音频文件：每次请求重验目录授权与规范 realpath，完全绕过 AudioDiskCache
    if (entry.kind === 'local') {
      let authorizedPath = entry.filePath;
      let authorizedContentType = entry.contentType;
      if (this.localFileAuthorizer) {
        const auth = this.localFileAuthorizer({ filePath: entry.filePath, trackId: entry.trackId });
        if (!auth) {
          this.tokens.delete(token);
          res.writeHead(404, { 'Cache-Control': 'no-store' });
          res.end('Local file authorization revoked');
          return;
        }
        authorizedPath = auth.filePath;
        if (auth.contentType) authorizedContentType = auth.contentType;
      }
      let stat: fs.Stats;
      let canonicalPath: string;
      try {
        canonicalPath = fs.realpathSync(authorizedPath);
        stat = fs.statSync(canonicalPath);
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
        filePath: canonicalPath,
        size: stat.size,
        contentType: authorizedContentType
      });
      return;
    }

    // 磁盘缓存命中（bypassCache=true 时跳过读取以强制重访上游）
    if (this.diskCache && entry.cacheKey && !entry.bypassCache) {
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
      let upstream: Response | undefined;
      const deadline = Date.now() + this.connectTimeoutMs;
      const urls = [entry.targetUrl, ...entry.fallbackUrls];
      const origin = new URL(entry.targetUrl).origin;
      for (const [index, url] of urls.entries()) {
        const headers = new Headers(forwardHeaders);
        if (new URL(url).origin !== origin) {
          headers.delete('cookie');
          headers.delete('authorization');
        }
        const last = index === urls.length - 1;
        const timeout = new AbortController();
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('Upstream connection timed out');
        controller.signal.throwIfAborted();
        const timer = setTimeout(() => timeout.abort(), remaining);
        timer.unref?.();
        try {
          const response = await this.fetchWithManualRedirects(url, isHead ? 'HEAD' : 'GET',
            headers, AbortSignal.any([controller.signal, timeout.signal]), entry.scope);
          if (!last && (response.status === 403 || response.status === 404 || response.status >= 500)) {
            await response.body?.cancel().catch(() => {});
            continue;
          }
          upstream = response;
          break;
        } catch (err) {
          if (last || controller.signal.aborted) throw err;
        } finally {
          clearTimeout(timer);
        }
      }
      if (!upstream) throw new Error('No upstream response');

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

      const cacheMimeClass =
        this.diskCache && entry.cacheKey
          ? classifyCacheableContentType(upstream.headers.get('content-type'))
          : 'reject';
      const expectedCacheSize =
        this.diskCache && entry.cacheKey && cacheMimeClass !== 'reject'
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
        // 尾块落盘屏障 + 首包内容嗅探 + 背压保护：
        // 若磁盘慢/停滞或首包为 HTML/JSON/非音频内容，立即中止缓存分支并继续向客户端直通播放
        let pendingChunk: Buffer | null = null;
        let sniffBuf: Buffer = Buffer.alloc(0);
        let sniffDecided = false;
        const maxDrainWaitMs = Math.max(50, Math.min(1000, Math.floor(this.idleTimeoutMs / 2)));
        const detachCacheSession = () => {
          const dead = writeSession;
          writeSession = null;
          if (dead) {
            void dead.abort().catch(() => {});
          }
        };
        const tee = new Transform({
          transform(chunk, _encoding, callback) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (buf.length === 0) {
              callback();
              return;
            }
            if (!writeSession || abortedOrErrored) {
              if (pendingChunk) {
                this.push(pendingChunk);
                pendingChunk = null;
              }
              this.push(buf);
              callback();
              return;
            }

            if (!sniffDecided) {
              sniffBuf = sniffBuf.length < 32 ? Buffer.concat([sniffBuf, buf]).subarray(0, 32) : sniffBuf;
              if (looksLikeTextErrorPayload(sniffBuf)) {
                detachCacheSession();
                sniffDecided = true;
                if (pendingChunk) {
                  this.push(pendingChunk);
                  pendingChunk = null;
                }
                this.push(buf);
                callback();
                return;
              }
              if (cacheMimeClass === 'audio' || sniffBuf.length >= 12) {
                sniffDecided = true;
                if (cacheMimeClass === 'sniff' && !hasKnownAudioSignature(sniffBuf)) {
                  detachCacheSession();
                  if (pendingChunk) {
                    this.push(pendingChunk);
                    pendingChunk = null;
                  }
                  this.push(buf);
                  callback();
                  return;
                }
              }
            }

            const writeOk = writeSession.write(buf);
            if (pendingChunk) {
              this.push(pendingChunk);
            }
            pendingChunk = buf;

            if (writeOk === false) {
              if (writeSession.isAborted?.() || !writeSession.waitForDrain) {
                detachCacheSession();
                if (pendingChunk) {
                  this.push(pendingChunk);
                  pendingChunk = null;
                }
                callback();
                return;
              }
              if (idleTimer) clearTimeout(idleTimer);
              void writeSession
                .waitForDrain(maxDrainWaitMs)
                .then((drained) => {
                  if (!drained) {
                    detachCacheSession();
                    if (pendingChunk && !res.destroyed) {
                      this.push(pendingChunk);
                      pendingChunk = null;
                    }
                  }
                  if (!abortedOrErrored && !streamEndedCleanly) {
                    resetIdleTimer();
                  }
                  callback();
                })
                .catch(() => {
                  detachCacheSession();
                  callback();
                });
              return;
            }
            callback();
          },
          flush(callback) {
            clearTimers();
            streamEndedCleanly = true;
            if (!sniffDecided && writeSession) {
              if (
                looksLikeTextErrorPayload(sniffBuf) ||
                (cacheMimeClass === 'sniff' && !hasKnownAudioSignature(sniffBuf))
              ) {
                detachCacheSession();
              }
            }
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
    } catch (err) {
      abortedOrErrored = true;
      clearTimers();
      abortCacheSession();
      if (!controller.signal.aborted) {
        this.onUpstreamError?.(err, { url: entry.targetUrl, method: req.method ?? 'GET' });
      }
      if (!res.headersSent) {
        res.writeHead(502, { 'Cache-Control': 'no-store' });
        res.end('Upstream audio error');
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  }
}
