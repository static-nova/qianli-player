import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';

interface StreamEntry {
  targetUrl: string;
  headers: Record<string, string>;
  expiresAt: number;
}

export interface AudioProxyOptions {
  /** 仅用于本地单测放行回环上游，生产默认 false。 */
  allowLoopbackUpstream?: boolean;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxTokens?: number;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_TOKENS = 200;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_TIMEOUT_MS = 20_000;
const MAX_REDIRECT_HOPS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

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
  private readonly allowLoopbackUpstream: boolean;
  private readonly connectTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly maxTokens: number;

  constructor(options: AudioProxyOptions = {}) {
    this.allowLoopbackUpstream = Boolean(options.allowLoopbackUpstream);
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxTokens = Math.max(1, options.maxTokens ?? DEFAULT_MAX_TOKENS);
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
    ttlMs: number = DEFAULT_TTL_MS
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
    this.tokens.set(token, { targetUrl: parsedUrl.toString(), headers, expiresAt });
    return {
      streamUrl: `http://127.0.0.1:${this.port}/stream/${token}`,
      expiresAt
    };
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

    // 使用 res.close 且判断 !res.writableEnded，避免 GET 请求读取完毕时误中止上游流
    res.on('close', () => {
      clearTimers();
      if (!res.writableEnded) {
        controller.abort();
        nodeStream?.destroy();
      }
    });
    res.on('error', () => {
      clearTimers();
      controller.abort();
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

      const stream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream = stream;

      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          controller.abort();
          stream.destroy(new Error('Upstream audio stream stalled'));
        }, this.idleTimeoutMs);
        idleTimer.unref?.();
      };

      resetIdleTimer();
      stream.on('data', resetIdleTimer);
      stream.on('end', clearTimers);
      stream.on('close', clearTimers);
      stream.on('error', () => {
        clearTimers();
        // 已发送响应头后的流中断必须销毁连接，防止 res.end() 伪造正常 EOF 误触发 <audio> ended
        if (!res.destroyed) {
          res.destroy();
        }
      });

      stream.pipe(res);
    } catch {
      clearTimers();
      if (!res.headersSent) {
        res.writeHead(502, { 'Cache-Control': 'no-store' });
        res.end('Upstream audio error');
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  }
}
