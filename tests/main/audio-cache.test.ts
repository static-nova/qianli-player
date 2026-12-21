import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Writable } from 'node:stream';
import { AudioDiskCache } from '@main/proxy/audio-cache';

describe('AudioDiskCache', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-audio-cache-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('放弃错误响应后可立即重新写入同一音源，旧清理不覆盖新会话', async () => {
    const cache = new AudioDiskCache(tmpDir, 1024 * 1024);
    const key = 'qq:test:standard';
    const cleanup = cache.createWriteSession(key, 'audio/mpeg')!.abort();
    const next = cache.createWriteSession(key, 'audio/mpeg');
    await cleanup;
    expect(next).not.toBeNull();
    expect(cache.createWriteSession(key, 'audio/mpeg')).toBeNull();
    next!.write(Buffer.from('song'));
    expect(await next!.commit(4)).toBe(true);
  });

  it('原子写入提交成功后可命中读取，且不残留 .tmp 文件，并对路径穿越键安全哈希', async () => {
    const cache = new AudioDiskCache(tmpDir, 1024 * 1024);
    const key = '../../etc/passwd:lossless';
    const payload = Buffer.from('FAKE_MP3_AUDIO_PAYLOAD_1234567890');

    const session = cache.createWriteSession(key, 'audio/mpeg');
    expect(session).not.toBeNull();
    session!.write(payload.subarray(0, 10));
    session!.write(payload.subarray(10));

    const committed = await session!.commit(payload.length);
    expect(committed).toBe(true);

    const record = cache.get(key);
    expect(record).not.toBeNull();
    expect(record!.key).toBe(key);
    expect(record!.contentType).toBe('audio/mpeg');
    expect(record!.size).toBe(payload.length);
    expect(path.dirname(record!.filePath)).toBe(path.resolve(tmpDir));
    expect(fs.readFileSync(record!.filePath)).toEqual(payload);

    const files = fs.readdirSync(tmpDir);
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);

    const stats = await cache.getStats();
    expect(stats).toEqual({
      bytes: payload.length,
      files: 1,
      maxBytes: 1024 * 1024
    });
  });

  it('abort() 清理临时文件且绝不污染正式缓存键；同键并发写入被拒绝', async () => {
    const cache = new AudioDiskCache(tmpDir, 1024 * 1024);
    const session1 = cache.createWriteSession('netease:100:exhigh', 'audio/mpeg');
    expect(session1).not.toBeNull();

    // 同键进行中的写入期间拒绝重复开启写会话
    const duplicate = cache.createWriteSession('netease:100:exhigh', 'audio/mpeg');
    expect(duplicate).toBeNull();

    session1!.write(Buffer.from('PARTIAL_DATA'));
    await session1!.abort();

    expect(cache.get('netease:100:exhigh')).toBeNull();
    expect(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp'))).toBe(false);
    expect((await cache.getStats()).files).toBe(0);
  });

  it('expectedSize 与实际写入字节不匹配或空写入时拒绝提交并清理 .tmp', async () => {
    const cache = new AudioDiskCache(tmpDir, 1024 * 1024);

    const s1 = cache.createWriteSession('netease:200:lossless', 'audio/flac');
    s1!.write(Buffer.from('SHORT'));
    expect(await s1!.commit(100)).toBe(false);
    expect(cache.get('netease:200:lossless')).toBeNull();

    const s2 = cache.createWriteSession('netease:201:lossless', 'audio/flac');
    expect(await s2!.commit(null)).toBe(false);
    expect(cache.get('netease:201:lossless')).toBeNull();

    expect(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp'))).toBe(false);
  });

  it('超过 maxBytes 时按 LRU 顺序淘汰最久未访问条目', async () => {
    // 最多容纳 100 字节
    const cache = new AudioDiskCache(tmpDir, 100);
    const buf40 = Buffer.alloc(40, 0x41);

    const writeKey = async (k: string, data: Buffer) => {
      const s = cache.createWriteSession(k, 'audio/mpeg');
      expect(s).not.toBeNull();
      s!.write(data);
      expect(await s!.commit(data.length)).toBe(true);
    };

    await writeKey('track:A', buf40);
    await writeKey('track:B', buf40);
    // 访问 A 刷新其最近使用时间，此时 B 成为最久未访问
    expect(cache.get('track:A')).not.toBeNull();

    // 写入 C（40B）后总量 120B > 100B，应优先淘汰 B 而保留 A 与 C
    await writeKey('track:C', buf40);

    expect(cache.get('track:B')).toBeNull();
    expect(cache.get('track:A')).not.toBeNull();
    expect(cache.get('track:C')).not.toBeNull();

    const stats = await cache.getStats();
    expect(stats.bytes).toBe(80);
    expect(stats.files).toBe(2);
  });

  it('clear() 清空已完成缓存与陈旧 .tmp，但不破坏正在进行的写入会话', async () => {
    const cache = new AudioDiskCache(tmpDir, 1024);
    const s1 = cache.createWriteSession('track:done', 'audio/mpeg');
    s1!.write(Buffer.from('DONE_TRACK'));
    expect(await s1!.commit(10)).toBe(true);

    // 放置一个陈旧遗留 .tmp
    const staleTmp = path.join(tmpDir, 'stale.99999.1.tmp');
    fs.writeFileSync(staleTmp, 'stale');

    // 开启一个正在进行的写入会话
    const active = cache.createWriteSession('track:inflight', 'audio/mpeg');
    expect(active).not.toBeNull();
    active!.write(Buffer.from('INFLIGHT_1'));

    await cache.clear();
    expect(cache.get('track:done')).toBeNull();
    expect(fs.existsSync(staleTmp)).toBe(false);

    // clear 后正在进行的写入仍可继续写入并正常提交
    active!.write(Buffer.from('_2'));
    expect(await active!.commit(12)).toBe(true);
    const rec = cache.get('track:inflight');
    expect(rec).not.toBeNull();
    expect(fs.readFileSync(rec!.filePath, 'utf-8')).toBe('INFLIGHT_1_2');
  });

  it('setMaxBytes(0) 禁用缓存并清空已有条目；调小上限时立即触发 LRU 淘汰', async () => {
    const cache = new AudioDiskCache(tmpDir, 200);
    for (const key of ['k1', 'k2', 'k3']) {
      const s = cache.createWriteSession(key, 'audio/mpeg');
      s!.write(Buffer.alloc(50, 0x61));
      await s!.commit(50);
    }
    expect((await cache.getStats()).files).toBe(3);

    // 刷新 k1 使其比 k2 更新
    expect(cache.get('k1')).not.toBeNull();

    // 缩容至 100B：淘汰最老的 k2，保留 k3 与 k1
    await cache.setMaxBytes(100);
    expect(cache.get('k2')).toBeNull();
    expect(cache.get('k1')).not.toBeNull();
    expect(cache.get('k3')).not.toBeNull();
    expect((await cache.getStats()).bytes).toBe(100);

    // 设为 0：彻底禁用缓存并清理
    await cache.setMaxBytes(0);
    expect(cache.get('k1')).toBeNull();
    expect(cache.createWriteSession('k4', 'audio/mpeg')).toBeNull();
    expect(await cache.getStats()).toEqual({ bytes: 0, files: 0, maxBytes: 0 });
  });

  it('启动加载时清理残留 .tmp 并立即按初始 maxBytes（含 0 上限）执行 LRU 淘汰', async () => {
    const initial = new AudioDiskCache(tmpDir, 300);
    for (const key of ['boot:k1', 'boot:k2', 'boot:k3']) {
      const s = initial.createWriteSession(key, 'audio/mpeg');
      s!.write(Buffer.alloc(50, 0x62));
      expect(await s!.commit(50)).toBe(true);
    }

    // 刷新 boot:k1 的访问时间，使 boot:k2 成为磁盘上最久未访问条目
    expect(initial.get('boot:k1')).not.toBeNull();

    // 模拟上次异常崩溃遗留的 .tmp 临时文件
    const leftoverTmp = path.join(tmpDir, 'orphan.99999.1.tmp');
    fs.writeFileSync(leftoverTmp, 'orphan-bytes');

    // 以更小的初始上限 100B 重启加载：应立即清理 .tmp 并按 LRU 淘汰 boot:k2
    const trimmed = new AudioDiskCache(tmpDir, 100);
    expect(fs.existsSync(leftoverTmp)).toBe(false);
    expect(trimmed.get('boot:k2')).toBeNull();
    expect(trimmed.get('boot:k1')).not.toBeNull();
    expect(trimmed.get('boot:k3')).not.toBeNull();
    expect(await trimmed.getStats()).toEqual({ bytes: 100, files: 2, maxBytes: 100 });

    // 以 0 上限重启加载：应立即清理剩余缓存文件
    const disabled = new AudioDiskCache(tmpDir, 0);
    expect(disabled.get('boot:k1')).toBeNull();
    expect(disabled.get('boot:k3')).toBeNull();
    expect(await disabled.getStats()).toEqual({ bytes: 0, files: 0, maxBytes: 0 });
    expect(fs.readdirSync(tmpDir)).toEqual([]);
  });

  it('Item 21: cleans orphaned .bin/.meta pairs on boot and rolls back .bin when metadata persist fails', async () => {
    const orphanHash = 'a'.repeat(64);
    const orphanBin = path.join(tmpDir, `${orphanHash}.bin`);
    const orphanMeta = path.join(tmpDir, `${'b'.repeat(64)}.meta.json`);
    const userNote = path.join(tmpDir, 'keep-me.txt');
    fs.writeFileSync(orphanBin, Buffer.alloc(128, 0x33));
    fs.writeFileSync(orphanMeta, '{corrupt');
    fs.writeFileSync(userNote, 'user-file');

    const cacheZero = new AudioDiskCache(tmpDir, 0);
    expect(fs.existsSync(orphanBin)).toBe(false);
    expect(fs.existsSync(orphanMeta)).toBe(false);
    expect(fs.existsSync(userNote)).toBe(true);
    expect(await cacheZero.getStats()).toEqual({ bytes: 0, files: 0, maxBytes: 0 });

    // 元数据 rename 失败时 commit 返回 false 并回滚 .bin，不遗留未登记占用
    const cache = new AudioDiskCache(tmpDir, 1024 * 1024);
    const origRename = fs.promises.rename;
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.meta.json')) {
        throw new Error('meta write failed');
      }
      return origRename(from, to);
    });
    try {
      const s = cache.createWriteSession('meta-fail-key', 'audio/mpeg');
      s!.write(Buffer.alloc(64, 0x44));
      expect(await s!.commit(64)).toBe(false);
      expect(cache.get('meta-fail-key')).toBeNull();
      expect(fs.readdirSync(tmpDir).filter((n) => n.endsWith('.bin') || n.endsWith('.meta.json'))).toEqual([]);
      expect(await cache.getStats()).toEqual({ bytes: 0, files: 0, maxBytes: 1024 * 1024 });
    } finally {
      renameSpy.mockRestore();
    }

    // 孤立 .bin 无法删除时，getStats().bytes 必须如实计入其字节数（即使 files === 0）
    const stuckBin = path.join(tmpDir, `${'c'.repeat(64)}.bin`);
    fs.writeFileSync(stuckBin, Buffer.alloc(200, 0x55));
    const unlinkSyncSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation((p) => {
      if (String(p) === stuckBin) throw new Error('EPERM locked');
    });
    const unlinkAsyncSpy = vi.spyOn(fs.promises, 'unlink').mockImplementation(async (p) => {
      if (String(p) === stuckBin) throw new Error('EPERM locked');
    });
    try {
      const lockedCache = new AudioDiskCache(tmpDir, 0);
      const stats = await lockedCache.getStats();
      expect(stats.files).toBe(0);
      expect(stats.bytes).toBe(200);
    } finally {
      unlinkSyncSpy.mockRestore();
      unlinkAsyncSpy.mockRestore();
    }
  });

  it('Item 22: bounds in-memory pending bytes under stalled disk, supports concurrent abort(), and respects global cap', async () => {
    const stalledStreams: Writable[] = [];
    const origCreateWriteStream = fs.createWriteStream;
    const createSpy = vi.spyOn(fs, 'createWriteStream').mockImplementation((() => {
      const ws = new Writable({
        highWaterMark: 16 * 1024,
        write(_buf, _enc, _cb) {
          // 故意不回调，模拟磁盘停滞
        }
      });
      stalledStreams.push(ws);
      return ws;
    }) as unknown as typeof fs.createWriteStream);
    try {
      const cache = new AudioDiskCache(tmpDir, 32 * 1024 * 1024, {
        maxPendingBytesPerSession: 256 * 1024,
        maxTotalPendingBytes: 384 * 1024
      });
      const s1 = cache.createWriteSession('stall:1', 'audio/mpeg')!;
      const chunk = Buffer.alloc(64 * 1024, 0x41);
      for (let i = 0; i < 128; i++) {
        s1.write(chunk);
      }
      expect(stalledStreams[0].writableLength).toBeLessThanOrEqual(256 * 1024);
      // 并发重复 abort 安全可等待
      await Promise.all([s1.abort(), s1.abort()]);
      expect(cache.get('stall:1')).toBeNull();
      expect(fs.readdirSync(tmpDir).some((n) => n.endsWith('.tmp'))).toBe(false);

      // 多路总预算上限
      const sa = cache.createWriteSession('stall:a', 'audio/mpeg')!;
      const sb = cache.createWriteSession('stall:b', 'audio/mpeg')!;
      for (let i = 0; i < 3; i++) sa.write(chunk); // 192 KiB
      for (let i = 0; i < 4; i++) sb.write(chunk); // 256 KiB would push total to 448 KiB > 384 KiB
      const totalBuffered = stalledStreams[1].writableLength + stalledStreams[2].writableLength;
      expect(totalBuffered).toBeLessThanOrEqual(384 * 1024);
      await Promise.all([sa.abort(), sb.abort()]);
    } finally {
      createSpy.mockRestore();
      void origCreateWriteStream;
    }
  });
});
