import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioDiskCache } from '@main/proxy/audio-cache';
import { AudioProxyServer } from '@main/proxy/audio-proxy';

describe('main-process stress & fault resilience', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
    vi.useRealTimers();
  });

  it('AudioProxyServer enforces 16MB total local cover LRU byte cap under stress', async () => {
    const proxy = new AudioProxyServer();
    const port = await proxy.start();
    try {
      const urls: string[] = [];
      // Register 100 unique covers × 256 KB = 25.6 MB (> 16 MB cap)
      for (let i = 0; i < 100; i++) {
        const buf = Buffer.alloc(256 * 1024, 0);
        buf.writeUInt32LE(i, 0);
        urls.push(proxy.registerLocalCover(buf, 'image/png'));
      }
      // Oldest covers should have been evicted (404), newest retained (200)
      const oldestRes = await fetch(urls[0]);
      const newestRes = await fetch(urls[99]);
      expect(oldestRes.status).toBe(404);
      expect(newestRes.status).toBe(200);
      expect((await newestRes.arrayBuffer()).byteLength).toBe(256 * 1024);

      // Verify retained count <= 64 (16MB / 256KB)
      let alive = 0;
      for (const u of urls) {
        const res = await fetch(u, { method: 'HEAD' });
        if (res.status === 200) alive++;
      }
      expect(alive).toBeLessThanOrEqual(64);
      expect(port).toBeGreaterThan(0);
    } finally {
      await proxy.stop();
    }
  });

  it('AudioDiskCache lazyIndex skips sync scan and async warmup cleans corrupt/orphan/tmp entries', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-stress-cache-'));
    tempDirs.push(dir);

    for (let i = 0; i < 100; i++) {
      const key = `netease:track:${i}:lossless`;
      const hash = crypto.createHash('sha256').update(key).digest('hex');
      fs.writeFileSync(path.join(dir, `${hash}.bin`), Buffer.alloc(512, i % 255));
      fs.writeFileSync(
        path.join(dir, `${hash}.meta.json`),
        JSON.stringify({ key, contentType: 'audio/flac', size: 512, lastAccessedAt: Date.now() - i * 100 })
      );
    }
    // 10 corrupt meta files + 5 orphan bins + 5 stale .tmp files
    for (let i = 0; i < 10; i++) {
      const hash = crypto.createHash('sha256').update(`corrupt:${i}`).digest('hex');
      fs.writeFileSync(path.join(dir, `${hash}.meta.json`), '{broken json');
      fs.writeFileSync(path.join(dir, `${hash}.bin`), Buffer.alloc(128, 1));
    }
    for (let i = 0; i < 5; i++) {
      const hash = crypto.createHash('sha256').update(`orphan:${i}`).digest('hex');
      fs.writeFileSync(path.join(dir, `${hash}.bin`), Buffer.alloc(128, 2));
      fs.writeFileSync(path.join(dir, `stale-${i}.tmp`), Buffer.alloc(64, 3));
    }

    const lazyCache = new AudioDiskCache(dir, 50 * 1024 * 1024, { lazyIndex: true });
    await lazyCache.warmupIndex();
    const stats = await lazyCache.getStats();
    expect(stats.files).toBe(100);
    expect(stats.bytes).toBe(100 * 512);
    expect(lazyCache.has('netease:track:0:lossless')).toBe(true);
    expect(lazyCache.has('netease:track:99:lossless')).toBe(true);

    // Remaining files should be only 100 .bin + 100 .meta.json
    const remaining = fs.readdirSync(dir);
    expect(remaining.length).toBe(200);
    expect(remaining.some((n) => n.endsWith('.tmp'))).toBe(false);
  });

  it('AudioProxyServer prunes expired blockedUntil entries cleanly', async () => {
    const proxy = new AudioProxyServer({ allowLoopbackUpstream: false });
    await proxy.start();
    try {
      const map = (proxy as unknown as { blockedUntil: Map<string, number> }).blockedUntil;
      map.set('guest:https://expired.example', Date.now() - 5000);
      map.set('guest:https://active.example', Date.now() + 60_000);
      proxy.registerStream('https://cdn.music.163.com/song.mp3');
      expect(map.has('guest:https://expired.example')).toBe(false);
      expect(map.has('guest:https://active.example')).toBe(true);
    } finally {
      await proxy.stop();
    }
  });
});
