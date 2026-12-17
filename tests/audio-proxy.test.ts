import http from 'node:http';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AudioProxyServer } from '@main/proxy/audio-proxy';

describe('AudioProxyServer', () => {
  const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  let upstreamServer: http.Server;
  let upstreamPort: number;
  let upstreamUrl: string;
  let lastReferer: string | undefined;
  let lastUpstreamAborted = false;
  let proxy: AudioProxyServer;

  beforeAll(async () => {
    upstreamServer = http.createServer((req, res) => {
      lastReferer = req.headers.referer;

      if (req.url === '/redirect-ok') {
        res.writeHead(302, { Location: `http://127.0.0.1:${upstreamPort}/song.mp3` });
        res.end();
        return;
      }

      if (req.url === '/redirect-blocked') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }

      if (req.url === '/mid-error') {
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Transfer-Encoding': 'chunked'
        });
        res.write(Buffer.from('PARTIAL_AUDIO_CHUNK'));
        setTimeout(() => {
          // 强制 TCP 断开以模拟上游流中途崩溃
          res.socket?.destroy();
        }, 20);
        return;
      }

      if (req.url === '/slow-stream') {
        lastUpstreamAborted = false;
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Transfer-Encoding': 'chunked'
        });
        res.write(Buffer.from('CHUNK_0'));
        req.on('close', () => {
          lastUpstreamAborted = true;
        });
        return;
      }

      if (req.url === '/gzip-error') {
        const compressed = zlib.gzipSync(Buffer.from('Hello '.repeat(50)));
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Content-Encoding': 'gzip',
          'Content-Length': String(compressed.length)
        });
        res.end(compressed);
        return;
      }

      const range = req.headers.range;
      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range);
        const start = match ? Number(match[1]) : 0;
        const end = match && match[2] ? Number(match[2]) : payload.length - 1;
        const chunk = payload.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Type': 'audio/mpeg',
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
          'Content-Length': String(chunk.length),
          'Accept-Ranges': 'bytes'
        });
        res.end(chunk);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(payload.length),
        'Accept-Ranges': 'bytes'
      });
      res.end(payload);
    });
    await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
    const addr = upstreamServer.address();
    if (!addr || typeof addr === 'string') throw new Error('no upstream addr');
    upstreamPort = addr.port;
    upstreamUrl = `http://127.0.0.1:${upstreamPort}/song.mp3`;

    proxy = new AudioProxyServer({ allowLoopbackUpstream: true, idleTimeoutMs: 120 });
    await proxy.start();
  });

  afterAll(async () => {
    await proxy.stop();
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  });

  it('透传 Range 请求并返回 206、自定义 Referer、Cache-Control: no-store 且无通配 CORS', async () => {
    const { streamUrl } = proxy.registerStream(upstreamUrl, { Referer: 'https://music.163.com/' });
    const res = await fetch(streamUrl, { headers: { Range: 'bytes=4-11' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 4-11/${payload.length}`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(await res.text()).toBe('456789AB');
    expect(lastReferer).toBe('https://music.163.com/');
  });

  it('正确响应 HEAD 探针请求而不发送响应体', async () => {
    const { streamUrl } = proxy.registerStream(upstreamUrl, { Referer: 'https://music.163.com/' });
    const res = await fetch(streamUrl, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(await res.text()).toBe('');
  });

  it('拒绝非 GET/HEAD 方法并返回 405', async () => {
    const { streamUrl } = proxy.registerStream(upstreamUrl);
    const postRes = await fetch(streamUrl, { method: 'POST' });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');

    const optRes = await fetch(streamUrl, { method: 'OPTIONS' });
    expect(optRes.status).toBe(405);
  });

  it('拒绝未知或过期 token 并返回 404', async () => {
    const res = await fetch(`http://127.0.0.1:${proxy.getPort()}/stream/nonexistent-token`);
    expect(res.status).toBe(404);

    const { streamUrl } = proxy.registerStream(upstreamUrl, undefined, -1);
    const expiredRes = await fetch(streamUrl);
    expect(expiredRes.status).toBe(404);
  });

  it('拒绝非 http/https 协议、私网/链路本地/默认回环上游，并拦截指向被禁地址的重定向', async () => {
    expect(() => proxy.registerStream('file:///etc/passwd')).toThrow();
    expect(() => proxy.registerStream('javascript:alert(1)')).toThrow();
    expect(() => proxy.registerStream('http://10.0.0.1/secret.mp3')).toThrow();
    expect(() => proxy.registerStream('http://169.254.169.254/latest/meta-data/')).toThrow();
    expect(() => proxy.registerStream('http://192.168.1.1/a.mp3')).toThrow();

    // 默认配置（生产模式）拒绝回环上游
    const strictProxy = new AudioProxyServer();
    await strictProxy.start();
    try {
      expect(() => strictProxy.registerStream(upstreamUrl)).toThrow();
      expect(() => strictProxy.registerStream('http://localhost:8080/a.mp3')).toThrow();
      expect(() => strictProxy.registerStream('http://[::1]:8080/a.mp3')).toThrow();
      expect(() => strictProxy.registerStream('http://[::ffff:127.0.0.1]:8080/a.mp3')).toThrow();
    } finally {
      await strictProxy.stop();
    }

    // 合法重定向正常跟随
    const { streamUrl: okRedirect } = proxy.registerStream(`http://127.0.0.1:${upstreamPort}/redirect-ok`);
    const okRes = await fetch(okRedirect);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe(payload.toString());

    // 指向 169.254.169.254 的重定向被拦截并返回 502
    const { streamUrl: badRedirect } = proxy.registerStream(`http://127.0.0.1:${upstreamPort}/redirect-blocked`);
    const badRes = await fetch(badRedirect);
    expect(badRes.status).toBe(502);
  });

  it('令牌表达到上限 200 时淘汰最旧条目', async () => {
    const cappedProxy = new AudioProxyServer({ allowLoopbackUpstream: true, maxTokens: 3 });
    await cappedProxy.start();
    try {
      const s1 = cappedProxy.registerStream(upstreamUrl);
      const s2 = cappedProxy.registerStream(upstreamUrl);
      const s3 = cappedProxy.registerStream(upstreamUrl);
      const s4 = cappedProxy.registerStream(upstreamUrl);

      expect((await fetch(s1.streamUrl)).status).toBe(404);
      expect((await fetch(s2.streamUrl)).status).toBe(200);
      expect((await fetch(s3.streamUrl)).status).toBe(200);
      expect((await fetch(s4.streamUrl)).status).toBe(200);
    } finally {
      await cappedProxy.stop();
    }
  });

  it('上游流中途出错时销毁客户端连接（不伪造正常 EOF）', async () => {
    const { streamUrl } = proxy.registerStream(`http://127.0.0.1:${upstreamPort}/mid-error`);
    const result = await new Promise<{ aborted: boolean; endedCleanly: boolean }>((resolve) => {
      const req = http.get(streamUrl, (res) => {
        let endedCleanly = false;
        let aborted = false;
        res.on('data', () => {});
        res.on('aborted', () => {
          aborted = true;
        });
        res.on('error', () => {
          aborted = true;
        });
        res.on('end', () => {
          endedCleanly = true;
        });
        res.on('close', () => {
          resolve({ aborted: aborted || !res.complete, endedCleanly });
        });
      });
      req.on('error', () => resolve({ aborted: true, endedCleanly: false }));
    });
    expect(result.aborted).toBe(true);
    expect(result.endedCleanly).toBe(false);
  });

  it('客户端主动断开连接时中止上游请求', async () => {
    const { streamUrl } = proxy.registerStream(`http://127.0.0.1:${upstreamPort}/slow-stream`);
    await new Promise<void>((resolve) => {
      const req = http.get(streamUrl, (res) => {
        res.once('data', () => {
          req.destroy();
          setTimeout(resolve, 60);
        });
      });
      req.on('error', () => {});
    });
    expect(lastUpstreamAborted).toBe(true);
  });

  it('上游带 content-encoding 时不透传失配的 content-length', async () => {
    const { streamUrl } = proxy.registerStream(`http://127.0.0.1:${upstreamPort}/gzip-error`);
    const res = await fetch(streamUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBeNull();
    expect(await res.text()).toBe('Hello '.repeat(50));
  });

  it('拒绝非有限数值的 ttlMs（NaN / Infinity）', () => {
    expect(() => proxy.registerStream(upstreamUrl, undefined, Number.NaN)).toThrow('Invalid stream TTL');
    expect(() => proxy.registerStream(upstreamUrl, undefined, Number.POSITIVE_INFINITY)).toThrow('Invalid stream TTL');
    expect(() => proxy.registerStream(upstreamUrl, undefined, Number.NEGATIVE_INFINITY)).toThrow('Invalid stream TTL');
  });
});
