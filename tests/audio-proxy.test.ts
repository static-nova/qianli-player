import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AudioDiskCache } from '@main/proxy/audio-cache';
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

  it('集成 AudioDiskCache：200 OK 与完整 206 落盘后二次任意 Range/HEAD 命中零上游请求，416 边界正确，部分 206/断流/gzip 绝不污染缓存', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-proxy-cache-'));
    let upstreamHits = 0;
    const hitServer = http.createServer((req, res) => {
      upstreamHits += 1;

      if (req.url === '/mid-error') {
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': '100'
        });
        res.write(Buffer.from('HALF_DATA'));
        setTimeout(() => {
          res.socket?.destroy();
        }, 15);
        return;
      }

      if (req.url === '/gzip') {
        const compressed = zlib.gzipSync(payload);
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Encoding': 'gzip',
          'Content-Length': String(compressed.length)
        });
        res.end(compressed);
        return;
      }

      if (req.url === '/no-length') {
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Transfer-Encoding': 'chunked'
        });
        res.end(payload);
        return;
      }

      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d+)-(\d*)/.exec(range);
        const start = m ? Number(m[1]) : 0;
        const end = m && m[2] ? Number(m[2]) : payload.length - 1;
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

    await new Promise<void>((resolve) => hitServer.listen(0, '127.0.0.1', resolve));
    const hitAddr = hitServer.address();
    if (!hitAddr || typeof hitAddr === 'string') throw new Error('no hitServer addr');
    const hitBase = `http://127.0.0.1:${hitAddr.port}`;

    const diskCache = new AudioDiskCache(cacheDir, 1024 * 1024);
    const cachedProxy = new AudioProxyServer({
      allowLoopbackUpstream: true,
      diskCache,
      idleTimeoutMs: 200
    });
    await cachedProxy.start();

    try {
      // 1) 首次 200 OK 写入缓存
      const s200 = cachedProxy.registerStream(`${hitBase}/song.mp3`, {}, 60_000, {
        cacheKey: 'netease:1001:exhigh'
      });
      const r1 = await fetch(s200.streamUrl);
      expect(r1.status).toBe(200);
      expect(await r1.text()).toBe(payload.toString());
      expect(upstreamHits).toBe(1);

      // 2) 二次请求任意 Range、HEAD 与越界 Range 均直接命中磁盘缓存，上游命中次数保持 1（新增 0 次）
      const rRange = await fetch(s200.streamUrl, { headers: { Range: 'bytes=10-29' } });
      expect(rRange.status).toBe(206);
      expect(rRange.headers.get('content-range')).toBe(`bytes 10-29/${payload.length}`);
      expect(rRange.headers.get('content-length')).toBe('20');
      expect(rRange.headers.get('accept-ranges')).toBe('bytes');
      expect(rRange.headers.get('cache-control')).toBe('no-store');
      expect(await rRange.text()).toBe(payload.subarray(10, 30).toString());

      const rHead = await fetch(s200.streamUrl, { method: 'HEAD' });
      expect(rHead.status).toBe(200);
      expect(rHead.headers.get('content-length')).toBe(String(payload.length));
      expect(await rHead.text()).toBe('');

      const r416 = await fetch(s200.streamUrl, { headers: { Range: 'bytes=999-1024' } });
      expect(r416.status).toBe(416);
      expect(r416.headers.get('content-range')).toBe(`bytes */${payload.length}`);
      expect(upstreamHits).toBe(1);

      // 3) Chromium 首包常见 `Range: bytes=0-` 返回完整区间 `206 bytes 0-(N-1)/N` 也可安全落盘
      const sFull206 = cachedProxy.registerStream(`${hitBase}/song2.mp3`, {}, 60_000, {
        cacheKey: 'netease:1002:lossless'
      });
      const rFull206 = await fetch(sFull206.streamUrl, { headers: { Range: 'bytes=0-' } });
      expect(rFull206.status).toBe(206);
      expect(await rFull206.text()).toBe(payload.toString());
      expect(upstreamHits).toBe(2);

      const rFull206Hit = await fetch(sFull206.streamUrl, { headers: { Range: 'bytes=5-9' } });
      expect(rFull206Hit.status).toBe(206);
      expect(await rFull206Hit.text()).toBe('56789');
      expect(upstreamHits).toBe(2);

      // 4) 部分区间 206（如 bytes=4-15）绝不写入正式缓存
      const sPartial = cachedProxy.registerStream(`${hitBase}/song3.mp3`, {}, 60_000, {
        cacheKey: 'netease:1003:exhigh'
      });
      const rPartial = await fetch(sPartial.streamUrl, { headers: { Range: 'bytes=4-15' } });
      expect(rPartial.status).toBe(206);
      expect(await rPartial.text()).toBe(payload.subarray(4, 16).toString());
      expect(diskCache.get('netease:1003:exhigh')).toBeNull();

      // 5) 上游中途断流与带 content-encoding 的响应绝不写入正式缓存
      const sErr = cachedProxy.registerStream(`${hitBase}/mid-error`, {}, 60_000, {
        cacheKey: 'netease:1004:exhigh'
      });
      await new Promise<void>((resolve) => {
        const req = http.get(sErr.streamUrl, (res) => {
          res.on('data', () => {});
          res.on('close', () => resolve());
          res.on('error', () => resolve());
        });
        req.on('error', () => resolve());
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(diskCache.get('netease:1004:exhigh')).toBeNull();

      const sGzip = cachedProxy.registerStream(`${hitBase}/gzip`, {}, 60_000, {
        cacheKey: 'netease:1005:exhigh'
      });
      const rGzip = await fetch(sGzip.streamUrl);
      expect(rGzip.status).toBe(200);
      await rGzip.text();
      expect(diskCache.get('netease:1005:exhigh')).toBeNull();

      // 6) 无 Content-Length 的 200 OK 响应绝不写入正式缓存（避免 close-delimited 半截响应永久污染）
      const sNoLen = cachedProxy.registerStream(`${hitBase}/no-length`, {}, 60_000, {
        cacheKey: 'netease:1006:exhigh'
      });
      const rNoLen = await fetch(sNoLen.streamUrl);
      expect(rNoLen.status).toBe(200);
      expect(await rNoLen.text()).toBe(payload.toString());
      expect(diskCache.get('netease:1006:exhigh')).toBeNull();
    } finally {
      await cachedProxy.stop();
      await new Promise<void>((resolve) => hitServer.close(() => resolve()));
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('registerLocalFile 绕过 AudioDiskCache 原生响应 200/206 Range/416/HEAD，registerLocalCover 支持图片去重与校验', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-proxy-local-'));
    const cacheDir = path.join(tmpDir, 'cache');
    const localAudio = path.join(tmpDir, 'sample.flac');
    fs.writeFileSync(localAudio, payload);

    const diskCache = new AudioDiskCache(cacheDir, 1024 * 1024);
    const localProxy = new AudioProxyServer({ diskCache });
    await localProxy.start();

    try {
      const { streamUrl } = localProxy.registerLocalFile(localAudio, 'audio/flac');

      const r200 = await fetch(streamUrl);
      expect(r200.status).toBe(200);
      expect(r200.headers.get('content-type')).toBe('audio/flac');
      expect(r200.headers.get('content-length')).toBe(String(payload.length));
      expect(r200.headers.get('accept-ranges')).toBe('bytes');
      expect(r200.headers.get('cache-control')).toBe('no-store');
      expect(await r200.text()).toBe(payload.toString());

      const r206 = await fetch(streamUrl, { headers: { Range: 'bytes=6-15' } });
      expect(r206.status).toBe(206);
      expect(r206.headers.get('content-range')).toBe(`bytes 6-15/${payload.length}`);
      expect(r206.headers.get('content-length')).toBe('10');
      expect(await r206.text()).toBe(payload.subarray(6, 16).toString());

      const r416 = await fetch(streamUrl, { headers: { Range: 'bytes=999-1024' } });
      expect(r416.status).toBe(416);
      expect(r416.headers.get('content-range')).toBe(`bytes */${payload.length}`);

      const rHead = await fetch(streamUrl, { method: 'HEAD' });
      expect(rHead.status).toBe(200);
      expect(rHead.headers.get('content-length')).toBe(String(payload.length));
      expect(await rHead.text()).toBe('');

      // 本地文件流绝不写入 AudioDiskCache
      const stats = await diskCache.getStats();
      expect(stats.files).toBe(0);
      expect(stats.bytes).toBe(0);

      // registerLocalCover 校验、去重与响应
      const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb]);
      const coverUrl1 = localProxy.registerLocalCover(imgBytes, 'image/png');
      const coverUrl2 = localProxy.registerLocalCover(Buffer.from(imgBytes), 'image/png');
      expect(coverUrl1).toBe(coverUrl2);
      expect(coverUrl1).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cover\/[a-f0-9]+$/);

      const coverRes = await fetch(coverUrl1);
      expect(coverRes.status).toBe(200);
      expect(coverRes.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await coverRes.arrayBuffer()).equals(imgBytes)).toBe(true);

      expect(() => localProxy.registerLocalCover(imgBytes, 'text/html')).toThrow();
      expect(() => localProxy.registerLocalCover(Buffer.alloc(4 * 1024 * 1024 + 1), 'image/jpeg')).toThrow();
    } finally {
      await localProxy.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
