import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';

interface StreamEntry {
  targetUrl: string;
  headers: Record<string, string>;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;

/** 本地 HTTP Range 音频流代理，仅绑定 127.0.0.1 并强制校验一次性令牌。 */
export class AudioProxyServer {
  private server: http.Server | null = null;
  private port = 0;
  private readonly tokens = new Map<string, StreamEntry>();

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

  registerStream(
    targetUrl: string,
    headers: Record<string, string> = {},
    ttlMs: number = DEFAULT_TTL_MS
  ): { streamUrl: string; expiresAt: number } {
    if (!this.port) throw new Error('AudioProxyServer is not started');
    if (!Number.isFinite(ttlMs)) {
      throw new Error('Invalid stream TTL');
    }

    // 仅允许 http/https 上游目标，防止 file:// 等协议走私
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      throw new Error('Invalid stream targetUrl');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`Unsupported stream targetUrl protocol: ${parsedUrl.protocol}`);
    }

    this.pruneExpired();
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    this.tokens.set(token, { targetUrl, headers, expiresAt });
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

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const urlPath = req.url ?? '';
    const match = /^\/stream\/([A-Za-z0-9_-]+)$/.exec(urlPath);
    if (!match) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const token = match[1];
    const entry = this.tokens.get(token);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.tokens.delete(token);
      res.writeHead(404);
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
    // 使用 res.close 且判断 !res.writableEnded，避免 GET 请求读取完毕时误中止上游流
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    try {
      const upstream = await fetch(entry.targetUrl, {
        headers: forwardHeaders,
        redirect: 'follow',
        signal: controller.signal
      });

      const responseHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes'
      };
      for (const h of ['content-type', 'content-length', 'content-range']) {
        const val = upstream.headers.get(h);
        if (val) responseHeaders[h] = val;
      }

      res.writeHead(upstream.status, responseHeaders);
      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(502);
        res.end('Upstream audio error');
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  }
}
