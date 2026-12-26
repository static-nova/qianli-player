import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AudioDiskCache } from '@main/proxy/audio-cache';
import { AudioProxyServer } from '@main/proxy/audio-proxy';

describe('AudioProxyServer', () => {
  const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  let upstreamServer: http.Server;
  let upstreamPort: number;
  let upstreamUrl: string;
  let lastReferer: string | undefined;
  let lastRequest: http.IncomingHttpHeaders;
  let midErrorDestroy: (() => void) | null = null;
  let slowStreamClosedPromise: Promise<void> | null = null;
  let slowStreamHits = 0;
  let midErrorHits = 0;
  let proxy: AudioProxyServer;

  beforeAll(async () => {
    upstreamServer = http.createServer((req, res) => {
      lastReferer = req.headers.referer;
      lastRequest = req.headers;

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
        midErrorHits += 1;
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Transfer-Encoding': 'chunked'
        });
        res.write(Buffer.from('PARTIAL_AUDIO_CHUNK'));
        midErrorDestroy = () => {
          res.socket?.destroy();
        };
        return;
      }

      if (req.url === '/slow-stream') {
        slowStreamHits += 1;
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Transfer-Encoding': 'chunked'
        });
        res.write(Buffer.from('CHUNK_0'));
        slowStreamClosedPromise = new Promise<void>((resolve) => {
          req.once('close', () => resolve());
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

  it('短期链接到期后返回 404，不影响同一音频的正常令牌', async () => {
    const regular = proxy.registerStream(upstreamUrl);
    const short = proxy.registerStream(upstreamUrl, undefined, 20);
    await new Promise(resolve => setTimeout(resolve, 35));
    expect((await fetch(short.streamUrl)).status).toBe(404);
    expect(await (await fetch(regular.streamUrl)).text()).toBe(payload.toString());
  });

  it('仅跨源重定向剥离凭据，并保留 Range、Referer 和 User-Agent', async () => {
    const headers = {
      CoOkIe: 'session=test', AUTHORIZATION: 'Bearer test',
      Referer: 'https://y.qq.com/', 'User-Agent': 'Glaze'
    };
    const redirect = http.createServer((_req, res) => {
      res.writeHead(302, { Location: upstreamUrl.replace('song.mp3', 'redirect-ok') });
      res.end();
    });
    await new Promise<void>(resolve => redirect.listen(0, '127.0.0.1', resolve));
    try {
      const addr = redirect.address();
      if (!addr || typeof addr === 'string') throw new Error('no addr');
      const cross = proxy.registerStream(`http://127.0.0.1:${addr.port}/start`, headers);
      const res = await fetch(cross.streamUrl, { headers: { Range: 'bytes=2-5' } });
      expect(await res.text()).toBe('2345');
      expect(lastRequest).toMatchObject({ range: 'bytes=2-5', referer: 'https://y.qq.com/', 'user-agent': 'Glaze' });
      expect(lastRequest.cookie).toBeUndefined();
      expect(lastRequest.authorization).toBeUndefined();
      const same = proxy.registerStream(upstreamUrl.replace('song.mp3', 'redirect-ok'), headers);
      await (await fetch(same.streamUrl)).arrayBuffer();
      expect(lastRequest).toMatchObject({ cookie: 'session=test', authorization: 'Bearer test' });
    } finally {
      await new Promise<void>(resolve => redirect.close(() => resolve()));
    }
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

  it('Item 23: 上游流中途出错时销毁客户端连接（不伪造正常 EOF，且未建连必失败）', async () => {
    const beforeHits = midErrorHits;
    midErrorDestroy = null;
    const { streamUrl } = proxy.registerStream(`http://127.0.0.1:${upstreamPort}/mid-error`);
    const result = await new Promise<{ status: number; firstChunk: string; aborted: boolean; endedCleanly: boolean }>(
      (resolve, reject) => {
        let responded = false;
        const timer = setTimeout(() => reject(new Error('mid-error test timed out')), 3000);
        const req = http.get(streamUrl, (res) => {
          responded = true;
          let endedCleanly = false;
          let aborted = false;
          let firstChunk = '';
          res.on('data', (chunk: Buffer) => {
            if (!firstChunk) {
              firstChunk = chunk.toString();
              // 客户端确认收到首块后，再确定性销毁上游 socket
              midErrorDestroy?.();
            }
          });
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
            clearTimeout(timer);
            resolve({
              status: res.statusCode ?? 0,
              firstChunk,
              aborted: aborted || !res.complete,
              endedCleanly
            });
          });
        });
        req.on('error', (err) => {
          if (!responded) {
            clearTimeout(timer);
            reject(err);
          }
        });
      }
    );
    expect(midErrorHits).toBe(beforeHits + 1);
    expect(result.status).toBe(200);
    expect(result.firstChunk).toBe('PARTIAL_AUDIO_CHUNK');
    expect(result.aborted).toBe(true);
    expect(result.endedCleanly).toBe(false);
  });

  it('Item 23: 客户端主动断开连接时中止上游请求（等待确定关闭事件）', async () => {
    const beforeHits = slowStreamHits;
    slowStreamClosedPromise = null;
    const { streamUrl } = proxy.registerStream(`http://127.0.0.1:${upstreamPort}/slow-stream`);
    const clientInfo = await new Promise<{ status: number; firstChunk: string }>((resolve, reject) => {
      let responded = false;
      const timer = setTimeout(() => reject(new Error('slow-stream test timed out')), 3000);
      const req = http.get(streamUrl, (res) => {
        responded = true;
        res.once('data', (chunk: Buffer) => {
          clearTimeout(timer);
          const info = { status: res.statusCode ?? 0, firstChunk: chunk.toString() };
          req.destroy();
          resolve(info);
        });
      });
      req.on('error', (err) => {
        if (!responded) {
          clearTimeout(timer);
          reject(err);
        }
      });
    });
    expect(slowStreamHits).toBe(beforeHits + 1);
    expect(clientInfo).toEqual({ status: 200, firstChunk: 'CHUNK_0' });
    expect(slowStreamClosedPromise).not.toBeNull();
    await Promise.race([
      slowStreamClosedPromise!,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('upstream did not close after client disconnect')), 3000)
      )
    ]);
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
    let cachedMidErrorDestroy: (() => void) | null = null;
    const hitServer = http.createServer((req, res) => {
      upstreamHits += 1;

      if (req.url === '/mid-error') {
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': '100'
        });
        res.socket?.setNoDelay(true);
        res.flushHeaders();
        // 缓存分支会暂存尾块：拆成两包发送，确保首块抵达客户端后再确定性中断上游
        res.write(Buffer.from('HALF_DATA_1'));
        const sendSecond = setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.write(Buffer.from('_HOLD_2'));
          }
        }, 25);
        cachedMidErrorDestroy = () => {
          clearTimeout(sendSecond);
          res.socket?.destroy();
        };
        res.once('close', () => clearTimeout(sendSecond));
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
      cachedMidErrorDestroy = null;
      const origCreateSession = diskCache.createWriteSession.bind(diskCache);
      let cacheAbortedPromise: Promise<void> | null = null;
      diskCache.createWriteSession = (key, contentType) => {
        const session = origCreateSession(key, contentType);
        if (!session) return null;
        const origAbort = session.abort.bind(session);
        cacheAbortedPromise = new Promise<void>((resolve) => {
          session.abort = async () => {
            try {
              await origAbort();
            } finally {
              resolve();
            }
          };
        });
        return session;
      };
      const sErr = cachedProxy.registerStream(`${hitBase}/mid-error`, {}, 60_000, {
        cacheKey: 'netease:1004:exhigh'
      });
      const cachedErrRes = await new Promise<{ status: number; firstChunk: string; aborted: boolean; endedCleanly: boolean }>(
        (resolve, reject) => {
          let responded = false;
          const timer = setTimeout(() => reject(new Error('cached mid-error timed out')), 3000);
          const req = http.get(sErr.streamUrl, (res) => {
            responded = true;
            let firstChunk = '';
            let aborted = false;
            let endedCleanly = false;
            res.on('data', (chunk: Buffer) => {
              if (!firstChunk) {
                firstChunk = chunk.toString();
                cachedMidErrorDestroy?.();
              }
            });
            res.on('aborted', () => { aborted = true; });
            res.on('error', () => { aborted = true; });
            res.on('end', () => { endedCleanly = true; });
            res.on('close', () => {
              clearTimeout(timer);
              resolve({ status: res.statusCode ?? 0, firstChunk, aborted: aborted || !res.complete, endedCleanly });
            });
          });
          req.on('error', (err) => {
            if (!responded) {
              clearTimeout(timer);
              reject(err);
            }
          });
        }
      );
      diskCache.createWriteSession = origCreateSession;
      expect(cachedErrRes.status).toBe(200);
      expect(cachedErrRes.firstChunk).toBe('HALF_DATA_1');
      expect(cachedErrRes.aborted).toBe(true);
      expect(cachedErrRes.endedCleanly).toBe(false);
      expect(cacheAbortedPromise).not.toBeNull();
      await Promise.race([
        cacheAbortedPromise!,
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error('cache abort did not finish')), 3000)
        )
      ]);
      expect(diskCache.get('netease:1004:exhigh')).toBeNull();
      expect(fs.readdirSync(cacheDir).some((n) => n.endsWith('.tmp'))).toBe(false);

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
      expect(coverRes.headers.get('access-control-allow-origin')).toBe('*');
      expect(Buffer.from(await coverRes.arrayBuffer()).equals(imgBytes)).toBe(true);

      const coverCorsRes = await fetch(`${coverUrl1}?cors=1`);
      expect(coverCorsRes.status).toBe(200);
      expect(coverCorsRes.headers.get('access-control-allow-origin')).toBe('*');
      expect(Buffer.from(await coverCorsRes.arrayBuffer()).equals(imgBytes)).toBe(true);

      expect(() => localProxy.registerLocalCover(imgBytes, 'text/html')).toThrow();
      expect(() => localProxy.registerLocalCover(Buffer.alloc(4 * 1024 * 1024 + 1), 'image/jpeg')).toThrow();
    } finally {
      await localProxy.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('按平台隔离同 ID 缓存并识别 octet-stream 的 M4A 和 FLAC', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-proxy-formats-'));
    const m4a = Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypM4A '), Buffer.alloc(100)]);
    const flac = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(100)]);
    let hits = 0;
    const server = http.createServer((req, res) => {
      hits++;
      const body = req.url === '/qq' ? m4a : flac;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
      res.end(body);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const diskCache = new AudioDiskCache(dir, 1024 * 1024);
    const p = new AudioProxyServer({ allowLoopbackUpstream: true, diskCache });
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('no addr');
      await p.start();
      for (const [provider, expected] of [['qq', m4a], ['netease', flac]] as const) {
        const cacheKey = `v2:${provider}:123:standard`;
        const { streamUrl } = p.registerStream(`http://127.0.0.1:${addr.port}/${provider}`, {}, 60_000, { cacheKey });
        expect(Buffer.from(await (await fetch(streamUrl)).arrayBuffer())).toEqual(expected);
        expect(diskCache.get(cacheKey)).not.toBeNull();
        expect(Buffer.from(await (await fetch(streamUrl)).arrayBuffer())).toEqual(expected);
      }
      expect(hits).toBe(2);
    } finally {
      await p.stop();
      await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Item 12: refuses caching HTTP 200 HTML/JSON/text error responses and supports bypassCache', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-proxy-errcache-'));
    let stage: 'html' | 'json' | 'disguised-audio' | 'octet-text' | 'octet-mp3' | 'audio' = 'html';
    let hits = 0;
    const errServer = http.createServer((_req, res) => {
      hits += 1;
      if (stage === 'html') {
        const body = Buffer.from('temporary error');
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
      if (stage === 'json') {
        const body = Buffer.from('{"code":403,"msg":"denied"}');
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
      if (stage === 'disguised-audio') {
        const body = Buffer.from('<!doctype html><html><body>err</body></html>');
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
      if (stage === 'octet-text') {
        const body = Buffer.from('not an audio binary stream at all');
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
      if (stage === 'octet-mp3') {
        const body = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), Buffer.alloc(32, 0x11)]);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(payload.length) });
      res.end(payload);
    });
    await new Promise<void>((resolve) => errServer.listen(0, '127.0.0.1', resolve));
    const addr = errServer.address();
    if (!addr || typeof addr === 'string') throw new Error('no addr');
    const base = `http://127.0.0.1:${addr.port}`;
    const cache = new AudioDiskCache(cacheDir, 1024 * 1024);
    const p = new AudioProxyServer({ allowLoopbackUpstream: true, diskCache: cache });
    await p.start();
    try {
      const sameKey = 'netease:errkey:exhigh';
      const url1 = p.registerStream(`${base}/x`, {}, 60_000, { cacheKey: sameKey }).streamUrl;

      stage = 'html';
      expect(await (await fetch(url1)).text()).toBe('temporary error');
      expect(cache.get(sameKey)).toBeNull();

      stage = 'json';
      await (await fetch(url1)).text();
      expect(cache.get(sameKey)).toBeNull();

      stage = 'disguised-audio';
      await (await fetch(url1)).text();
      expect(cache.get(sameKey)).toBeNull();

      stage = 'octet-text';
      await (await fetch(url1)).text();
      expect(cache.get(sameKey)).toBeNull();

      stage = 'audio';
      expect(await (await fetch(url1)).text()).toBe(payload.toString());
      expect(hits).toBe(5);
      expect(cache.get(sameKey)).not.toBeNull();

      stage = 'octet-mp3';
      const urlOctet = p.registerStream(`${base}/mp3`, {}, 60_000, { cacheKey: 'netease:id3:exhigh' }).streamUrl;
      await (await fetch(urlOctet)).arrayBuffer();
      expect(cache.get('netease:id3:exhigh')).not.toBeNull();

      const bypassUrl = p.registerStream(`${base}/x`, {}, 60_000, { cacheKey: sameKey, bypassCache: true }).streamUrl;
      await (await fetch(bypassUrl)).text();
      expect(hits).toBe(7);
    } finally {
      await p.stop();
      await new Promise<void>((resolve) => errServer.close(() => resolve()));
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('Item 23: interrupt helper fails on unreachable proxy instead of false-passing', async () => {
    const fetchMidError = async (url: string) =>
      new Promise<void>((resolve, reject) => {
        let responded = false;
        const req = http.get(url, (res) => {
          responded = true;
          res.resume();
          res.on('close', () => resolve());
        });
        req.on('error', (err) => {
          if (!responded) reject(err);
        });
      });
    const deadServer = http.createServer();
    await new Promise<void>((resolve) => deadServer.listen(0, '127.0.0.1', resolve));
    const deadPort = (deadServer.address() as { port: number }).port;
    await new Promise<void>((resolve) => deadServer.close(() => resolve()));
    await expect(fetchMidError(`http://127.0.0.1:${deadPort}/mid-error`)).rejects.toThrow();
  });

  it('Item 22: proxy continues streaming full audio when cache write stalls and aborts cleanly', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-proxy-stall-'));
    const diskCache = new AudioDiskCache(cacheDir, 1024 * 1024);
    const origCreate = diskCache.createWriteSession.bind(diskCache);
    let abortedCount = 0;
    let abortDone: Promise<void> | null = null;
    diskCache.createWriteSession = (key, contentType) => {
      const real = origCreate(key, contentType);
      if (!real) return null;
      let aborted = false;
      const origAbort = real.abort.bind(real);
      return {
        ...real,
        write: () => false,
        waitForDrain: async () => false,
        isAborted: () => aborted,
        abort: () => {
          aborted = true;
          abortedCount += 1;
          abortDone ??= origAbort();
          return abortDone;
        }
      };
    };
    const stallProxy = new AudioProxyServer({ allowLoopbackUpstream: true, diskCache, idleTimeoutMs: 200 });
    await stallProxy.start();
    try {
      const { streamUrl } = stallProxy.registerStream(upstreamUrl, {}, 60_000, {
        cacheKey: 'netease:stalled:exhigh'
      });
      const res = await fetch(streamUrl);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(payload.toString());
      expect(abortedCount).toBeGreaterThanOrEqual(1);
      expect(abortDone).not.toBeNull();
      await abortDone;
      expect(diskCache.get('netease:stalled:exhigh')).toBeNull();
      expect(fs.readdirSync(cacheDir).some((n) => n.endsWith('.tmp'))).toBe(false);
    } finally {
      await stallProxy.stop();
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('caches application/mp4 M4A streams while still rejecting HTML disguised as application/mp4', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-proxy-mp4-'));
    const diskCache = new AudioDiskCache(cacheDir, 1024 * 1024);
    const m4a = Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypM4A '), Buffer.alloc(64)]);
    const html = Buffer.from('<!doctype html><html>error</html>');
    const server = http.createServer((req, res) => {
      const body = req.url === '/bad' ? html : m4a;
      res.writeHead(200, { 'Content-Type': 'application/mp4', 'Content-Length': String(body.length) });
      res.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const mp4Proxy = new AudioProxyServer({ allowLoopbackUpstream: true, diskCache });
    await mp4Proxy.start();
    try {
      const ok = mp4Proxy.registerStream(`http://127.0.0.1:${port}/ok`, {}, 60_000, { cacheKey: 'qq:m4a:standard' });
      expect(await (await fetch(ok.streamUrl)).arrayBuffer()).toEqual(m4a.buffer.slice(m4a.byteOffset, m4a.byteOffset + m4a.byteLength));
      expect(diskCache.has('qq:m4a:standard')).toBe(true);

      const bad = mp4Proxy.registerStream(`http://127.0.0.1:${port}/bad`, {}, 60_000, { cacheKey: 'qq:m4a:html' });
      expect(await (await fetch(bad.streamUrl)).text()).toBe(html.toString());
      expect(diskCache.has('qq:m4a:html')).toBe(false);
    } finally {
      await mp4Proxy.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

it('同一会话的 Range 请求遵守 429 冷却，其他会话可继续', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 429, headers: { 'Retry-After': '2' } }));
  const server = new AudioProxyServer({ fetchImpl });
  await server.start();
  try {
    for (const scope of ['qq:1', 'qq:1', 'qq:2']) {
      const { streamUrl } = server.registerStream('https://main.example/a', {}, 60000, { scope });
      expect((await fetch(streamUrl, { headers: { Range: 'bytes=1-' } })).status).toBe(429);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  } finally { await server.stop(); }
});

it('耗尽连接总时限后不再访问备用地址', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    clock.mockReturnValue(now + 15001);
    return new Response(null, { status: 503 });
  });
  const server = new AudioProxyServer({ fetchImpl });
  await server.start();
  try {
    const { streamUrl } = server.registerStream('https://main.example/a', {}, 60000, { fallbackUrls: ['https://backup.example/a'] });
    expect((await fetch(streamUrl)).ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledOnce();
  } finally { clock.mockRestore(); await server.stop(); }
});

it.each([403, 404, 503, 0])('switches upstream after %i and caches only successful audio', async status => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-mirror-'));
  const diskCache = new AudioDiskCache(dir, 1024 * 1024);
  const fetchImpl = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
    if (!status) throw new TypeError('disconnected');
    return new Response('denied', { status });
  }).mockResolvedValueOnce(new Response('music', { headers: { 'content-type': 'audio/mpeg', 'content-length': '5' } }));
  const server = new AudioProxyServer({ diskCache, fetchImpl });
  await server.start();
  try {
    const main = 'https://main.example/song';
    const backup = 'https://backup.example/song';
    const cacheKey = 'qq:1:exhigh';
    const { streamUrl } = server.registerStream(main, { Cookie: 'private', Authorization: 'private' },
      60000, { cacheKey, fallbackUrls: [main, backup, backup] });
    expect(await (await fetch(streamUrl)).text()).toBe('music');
    await vi.waitFor(() => expect(diskCache.get(cacheKey)).not.toBeNull());
    expect(await (await fetch(streamUrl)).text()).toBe('music');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [url, init] = fetchImpl.mock.calls[1];
    expect(String(url)).toBe(backup);
    expect(new Headers(init?.headers).has('cookie')).toBe(false);
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
  } finally {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['http://127.0.0.1', 'http://10.0.0.1', 'http://[::1]', 'file:///test'])('rejects unsafe mirror %s', async url => {
  const server = new AudioProxyServer();
  await server.start();
  try {
    expect(() => server.registerStream('https://example.com/song', {}, 1000, { fallbackUrls: [url] }))
      .toThrow(/Blocked upstream|Unsupported stream/);
  } finally { await server.stop(); }
});

it('上游失败返回 502 时上报 onUpstreamError，客户端主动中止时不误报', async () => {
  const onUpstreamError = vi.fn();
  let upstreamStarted: (() => void) | null = null;
  let mode: 'fail' | 'hang' = 'fail';
  const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
    if (mode === 'fail') {
      throw new Error('net::ERR_BLOCKED_BY_CLIENT');
    }
    upstreamStarted?.();
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      }, { once: true });
    });
  });

  const server = new AudioProxyServer({ fetchImpl, onUpstreamError });
  await server.start();
  try {
    const failed = server.registerStream('https://cdn.example/fail.mp3');
    expect((await fetch(failed.streamUrl)).status).toBe(502);
    expect(onUpstreamError).toHaveBeenCalledOnce();
    expect(onUpstreamError.mock.calls[0][0]).toBeInstanceOf(Error);
    expect((onUpstreamError.mock.calls[0][0] as Error).message).toBe('net::ERR_BLOCKED_BY_CLIENT');
    expect(onUpstreamError.mock.calls[0][1]).toEqual({ url: 'https://cdn.example/fail.mp3', method: 'GET' });

    onUpstreamError.mockClear();
    mode = 'hang';
    const started = new Promise<void>((resolve) => {
      upstreamStarted = resolve;
    });
    const hanging = server.registerStream('https://cdn.example/hang.mp3');
    const req = http.get(hanging.streamUrl);
    req.on('error', () => {});
    await started;
    req.destroy();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(onUpstreamError).not.toHaveBeenCalled();
  } finally {
    await server.stop();
  }
});
