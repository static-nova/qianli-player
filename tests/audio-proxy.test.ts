import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AudioProxyServer } from '@main/proxy/audio-proxy';

describe('AudioProxyServer', () => {
  const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  let upstreamServer: http.Server;
  let upstreamUrl: string;
  let lastReferer: string | undefined;
  let proxy: AudioProxyServer;

  beforeAll(async () => {
    upstreamServer = http.createServer((req, res) => {
      lastReferer = req.headers.referer;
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
    upstreamUrl = `http://127.0.0.1:${addr.port}/song.mp3`;

    proxy = new AudioProxyServer();
    await proxy.start();
  });

  afterAll(async () => {
    await proxy.stop();
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  });

  it('透传 Range 请求并返回 206 与自定义 Referer', async () => {
    const { streamUrl } = proxy.registerStream(upstreamUrl, { Referer: 'https://music.163.com/' });
    const res = await fetch(streamUrl, { headers: { Range: 'bytes=4-11' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 4-11/${payload.length}`);
    expect(await res.text()).toBe('456789AB');
    expect(lastReferer).toBe('https://music.163.com/');
  });

  it('拒绝未知或过期 token 并返回 404', async () => {
    const res = await fetch(`http://127.0.0.1:${proxy.getPort()}/stream/nonexistent-token`);
    expect(res.status).toBe(404);

    const { streamUrl } = proxy.registerStream(upstreamUrl, undefined, -1);
    const expiredRes = await fetch(streamUrl);
    expect(expiredRes.status).toBe(404);
  });

  it('拒绝非 http/https 协议的 targetUrl 以防止协议走私', () => {
    expect(() => proxy.registerStream('file:///etc/passwd')).toThrow();
    expect(() => proxy.registerStream('javascript:alert(1)')).toThrow();
  });

  it('拒绝非有限数值的 ttlMs（NaN / Infinity）', () => {
    expect(() => proxy.registerStream(upstreamUrl, undefined, Number.NaN)).toThrow('Invalid stream TTL');
    expect(() => proxy.registerStream(upstreamUrl, undefined, Number.POSITIVE_INFINITY)).toThrow('Invalid stream TTL');
    expect(() => proxy.registerStream(upstreamUrl, undefined, Number.NEGATIVE_INFINITY)).toThrow('Invalid stream TTL');
  });
});
