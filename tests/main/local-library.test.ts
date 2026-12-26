import { EventEmitter } from 'node:events';
import type { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseAudioTagsFromBuffer,
  parseFilenameFallback,
  readCompanionLrc
} from '@main/local/audio-tags';
import {
  isPathInsideAuthorizedFolders,
  LocalLibrary
} from '@main/local/local-library';

function encodeSynchsafe(value: number): Buffer {
  return Buffer.from([
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f
  ]);
}

function makeId3v23Frame(id: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(10);
  header.write(id, 0, 4, 'latin1');
  header.writeUInt32BE(payload.length, 4);
  header.writeUInt16BE(0, 8);
  return Buffer.concat([header, payload]);
}

function makeId3v23TextFrame(id: string, text: string, encoding: 0 | 1 | 3 = 3): Buffer {
  if (encoding === 1) {
    // UTF-16 LE with BOM
    const bom = Buffer.from([0xff, 0xfe]);
    const body = Buffer.from(text, 'utf16le');
    return makeId3v23Frame(id, Buffer.concat([Buffer.from([1]), bom, body]));
  }
  const body = Buffer.from(text, encoding === 0 ? 'latin1' : 'utf8');
  return makeId3v23Frame(id, Buffer.concat([Buffer.from([encoding]), body]));
}

function makeId3v23ApicFrame(mimeType: string, imgData: Buffer, description = 'cover'): Buffer {
  const payload = Buffer.concat([
    Buffer.from([3]), // UTF-8
    Buffer.from(mimeType, 'latin1'),
    Buffer.from([0]),
    Buffer.from([3]), // front cover
    Buffer.from(description, 'utf8'),
    Buffer.from([0]),
    imgData
  ]);
  return makeId3v23Frame('APIC', payload);
}

function buildMinimalId3v23Mp3(frames: Buffer[], trailingAudio: Buffer = Buffer.alloc(0)): Buffer {
  const framesBuf = Buffer.concat(frames);
  const header = Buffer.concat([
    Buffer.from('ID3', 'latin1'),
    Buffer.from([3, 0, 0]), // v2.3.0, flags = 0
    encodeSynchsafe(framesBuf.length)
  ]);
  return Buffer.concat([header, framesBuf, trailingAudio]);
}

function makeFlacMetadataBlock(type: number, payload: Buffer, isLast: boolean): Buffer {
  const header = Buffer.alloc(4);
  header[0] = (isLast ? 0x80 : 0x00) | (type & 0x7f);
  header[1] = (payload.length >> 16) & 0xff;
  header[2] = (payload.length >> 8) & 0xff;
  header[3] = payload.length & 0xff;
  return Buffer.concat([header, payload]);
}

function buildMinimalFlac(options: {
  sampleRate: number;
  totalSamples: number;
  comments: string[];
  picture?: { mimeType: string; data: Buffer };
}): Buffer {
  // STREAMINFO (34 bytes)
  const streamInfo = Buffer.alloc(34);
  const sr = options.sampleRate;
  const channelsMinus1 = 1; // stereo
  const bpsMinus1 = 15; // 16-bit
  const totalSamplesBig = BigInt(options.totalSamples);
  streamInfo[10] = (sr >> 12) & 0xff;
  streamInfo[11] = (sr >> 4) & 0xff;
  streamInfo[12] = ((sr & 0x0f) << 4) | ((channelsMinus1 & 0x07) << 1) | ((bpsMinus1 >> 4) & 0x01);
  streamInfo[13] = ((bpsMinus1 & 0x0f) << 4) | Number((totalSamplesBig >> 32n) & 0x0fn);
  streamInfo.writeUInt32BE(Number(totalSamplesBig & 0xffffffffn), 14);

  // VORBIS_COMMENT
  const vendor = Buffer.from('qianli-test', 'utf8');
  const vendorLen = Buffer.alloc(4);
  vendorLen.writeUInt32LE(vendor.length, 0);
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32LE(options.comments.length, 0);
  const commentParts: Buffer[] = [vendorLen, vendor, countBuf];
  for (const c of options.comments) {
    const raw = Buffer.from(c, 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(raw.length, 0);
    commentParts.push(lenBuf, raw);
  }
  const vorbisPayload = Buffer.concat(commentParts);

  const blocks: Buffer[] = [
    makeFlacMetadataBlock(0, streamInfo, false),
    makeFlacMetadataBlock(4, vorbisPayload, !options.picture)
  ];

  if (options.picture) {
    const mimeBuf = Buffer.from(options.picture.mimeType, 'latin1');
    const picBuf = Buffer.alloc(32 + mimeBuf.length + options.picture.data.length);
    let pos = 0;
    picBuf.writeUInt32BE(3, pos); pos += 4; // front cover
    picBuf.writeUInt32BE(mimeBuf.length, pos); pos += 4;
    mimeBuf.copy(picBuf, pos); pos += mimeBuf.length;
    picBuf.writeUInt32BE(0, pos); pos += 4; // description len
    picBuf.writeUInt32BE(1, pos); pos += 4; // width
    picBuf.writeUInt32BE(1, pos); pos += 4; // height
    picBuf.writeUInt32BE(24, pos); pos += 4; // color depth
    picBuf.writeUInt32BE(0, pos); pos += 4; // indexed colors
    picBuf.writeUInt32BE(options.picture.data.length, pos); pos += 4;
    options.picture.data.copy(picBuf, pos);
    blocks.push(makeFlacMetadataBlock(6, picBuf, true));
  }

  return Buffer.concat([Buffer.from('fLaC', 'latin1'), ...blocks]);
}

describe('audio-tags pure TS parser', () => {
  it('parses ID3v2.3 TIT2/TPE1/TALB/TLEN/APIC including UTF-16 BOM and UTF-8', () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const mp3Buf = buildMinimalId3v23Mp3([
      makeId3v23TextFrame('TIT2', '晴天', 1),
      makeId3v23TextFrame('TPE1', '周杰伦 / 梁心颐', 3),
      makeId3v23TextFrame('TALB', '叶惠美', 1),
      makeId3v23TextFrame('TLEN', '269000', 0),
      makeId3v23ApicFrame('image/png', fakePng)
    ]);

    const tags = parseAudioTagsFromBuffer(mp3Buf, '.mp3');
    expect(tags.title).toBe('晴天');
    expect(tags.artists).toEqual(['周杰伦', '梁心颐']);
    expect(tags.album).toBe('叶惠美');
    expect(tags.durationMs).toBe(269000);
    expect(tags.cover?.mimeType).toBe('image/png');
    expect(tags.cover?.data.equals(fakePng)).toBe(true);
  });

  it('parses ID3v2.4 synchsafe frames and estimates CBR MP3 duration when TLEN is absent', () => {
    const titlePayload = Buffer.concat([Buffer.from([3]), Buffer.from('稻香', 'utf8')]);
    const frameHeader = Buffer.concat([
      Buffer.from('TIT2', 'latin1'),
      encodeSynchsafe(titlePayload.length),
      Buffer.from([0, 0])
    ]);
    const framesBuf = Buffer.concat([frameHeader, titlePayload]);
    const id3v24Header = Buffer.concat([
      Buffer.from('ID3', 'latin1'),
      Buffer.from([4, 0, 0]),
      encodeSynchsafe(framesBuf.length)
    ]);
    // MPEG1 Layer III, 128 kbps (idx 9 = 0b1001), 44100 Hz (idx 0 = 0b00)
    // Header bytes: FF FB 90 00; 128 kbps => 16000 bytes/sec => 160000 bytes = 10000 ms
    const mp3Frame = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const combined = Buffer.concat([id3v24Header, framesBuf, mp3Frame]);
    const fakeTotalSize = id3v24Header.length + framesBuf.length + 160_000;

    const tags = parseAudioTagsFromBuffer(combined, '.mp3', fakeTotalSize);
    expect(tags.title).toBe('稻香');
    expect(tags.durationMs).toBe(10_000);
  });

  it('parses FLAC STREAMINFO exact duration, case-insensitive VORBIS_COMMENT, and PICTURE', () => {
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    // 44100 Hz * 185.5s = 8,180,550 samples -> 185500 ms
    const flacBuf = buildMinimalFlac({
      sampleRate: 44100,
      totalSamples: 8_180_550,
      comments: ['title=夜曲', 'Artist=周杰伦', 'ALBUM=十一月的萧邦'],
      picture: { mimeType: 'image/jpeg', data: fakeJpg }
    });

    const tags = parseAudioTagsFromBuffer(flacBuf, '.flac');
    expect(tags.title).toBe('夜曲');
    expect(tags.artists).toEqual(['周杰伦']);
    expect(tags.album).toBe('十一月的萧邦');
    expect(tags.durationMs).toBe(185500);
    expect(tags.cover?.mimeType).toBe('image/jpeg');
    expect(tags.cover?.data.equals(fakeJpg)).toBe(true);
  });

  it('parses filename fallback and reads companion .lrc safely', () => {
    expect(parseFilenameFallback('C:\\Music\\周杰伦 - 晴天.flac')).toEqual({
      title: '晴天',
      artists: ['周杰伦']
    });
    expect(parseFilenameFallback('/home/user/七里香.mp3')).toEqual({
      title: '七里香',
      artists: []
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-lrc-'));
    try {
      const audioPath = path.join(tmpDir, '周杰伦 - 晴天.flac');
      const lrcPath = path.join(tmpDir, '周杰伦 - 晴天.lrc');
      fs.writeFileSync(audioPath, Buffer.from('fLaC'));
      expect(readCompanionLrc(audioPath)).toBeNull();

      fs.writeFileSync(lrcPath, '[00:01.00]故事的小黄花\n[00:05.50]从出生那年就飘着', 'utf-8');
      const lrc = readCompanionLrc(audioPath);
      expect(lrc).toContain('故事的小黄花');

      // 超过 512KB 上限拒绝读取
      fs.writeFileSync(lrcPath, Buffer.alloc(513 * 1024, 0x61));
      expect(readCompanionLrc(audioPath)).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('LocalLibrary scanning & path traversal / symlink escape protection', () => {
  let rootDir: string;
  let dataDir: string;
  let authorizedDir: string;
  let outsideDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-local-lib-'));
    dataDir = path.join(rootDir, 'userdata');
    authorizedDir = path.join(rootDir, 'music');
    outsideDir = path.join(rootDir, 'outside');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(authorizedDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('扫描无标签 WAV 时识别时长和父目录', async () => {
    const wav = Buffer.alloc(8044);
    wav.write('RIFF'); wav.writeUInt32LE(8036, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40);
    fs.writeFileSync(path.join(authorizedDir, '片段.wav'), wav);
    const result = await new LocalLibrary(dataDir).addFolder(authorizedDir);
    expect(result.tracks[0]).toMatchObject({durationMs: 1000, localFolderName: 'music'});
  });

  it('离线目录在重新连接后仍可扫描', async () => {
    const folder = path.join(rootDir, 'usb');
    fs.writeFileSync(path.join(dataDir, 'local-library.json'), JSON.stringify({ folders: [folder] }));
    const lib = new LocalLibrary(dataDir);
    expect((await lib.addFolder(authorizedDir)).offlineFolders).toContain(folder);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'demo.mp3'), 'demo');
    expect((await lib.rescan()).tracks).toHaveLength(1);
    expect(new LocalLibrary(dataDir).getSnapshot().folders).toContain(folder);
  });

  it('扫描期间取消目录时，所有等待读取的调用均收到最新快照', async () => {
    const worker = new EventEmitter();
    const lib = new LocalLibrary(dataDir, undefined, () => worker as Worker);
    const initial = lib.addFolder(authorizedDir);
    worker.emit('message', { tracks: [{ id: 'previous' }], files: new Map() });
    await initial;
    const first = lib.rescan();
    const read = lib.getOrScanSnapshot();
    const removed = lib.removeFolder(authorizedDir);
    worker.emit('message', { tracks: [{ id: 'obsolete' }], files: new Map() });
    await Promise.all([first, read, removed]);
    expect(await read).toEqual({ folders: [], tracks: [] });
    expect(await first).toEqual({ folders: [], tracks: [] });
  });

  it('扫描仅保存封面索引，按需读取并在目录移除后失效', async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const file = path.join(authorizedDir, 'lazy.mp3');
    fs.writeFileSync(file, buildMinimalId3v23Mp3([makeId3v23ApicFrame('image/png', png)]));
    const lib = new LocalLibrary(dataDir);
    const { tracks } = await lib.addFolder(authorizedDir);
    expect(await lib.readCover(tracks[0].id)).toEqual({ data: png, mimeType: 'image/png' });
    await lib.removeFolder(authorizedDir);
    expect(await lib.readCover(tracks[0].id)).toBeNull();
  });

  it('scans authorized folder, registers embedded cover, loads companion lyrics, and revokes on removeFolder', async () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const mp3Path = path.join(authorizedDir, '周杰伦 - 晴天.mp3');
    const lrcPath = path.join(authorizedDir, '周杰伦 - 晴天.lrc');
    const flacSubDir = path.join(authorizedDir, 'albums');
    fs.mkdirSync(flacSubDir, { recursive: true });
    const flacPath = path.join(flacSubDir, '夜曲.flac');
    const txtPath = path.join(authorizedDir, 'readme.txt');

    fs.writeFileSync(
      mp3Path,
      buildMinimalId3v23Mp3([
        makeId3v23TextFrame('TIT2', '晴天', 3),
        makeId3v23TextFrame('TPE1', '周杰伦', 3),
        makeId3v23TextFrame('TALB', '叶惠美', 3),
        makeId3v23TextFrame('TLEN', '269000', 0),
        makeId3v23ApicFrame('image/png', fakePng)
      ])
    );
    fs.writeFileSync(lrcPath, '[00:02.00]故事的小黄花\n[00:06.00]从出生那年就飘着', 'utf-8');
    fs.writeFileSync(
      flacPath,
      buildMinimalFlac({
        sampleRate: 48000,
        totalSamples: 48000 * 210,
        comments: ['TITLE=夜曲', 'ARTIST=周杰伦']
      })
    );
    fs.writeFileSync(txtPath, 'not audio', 'utf-8');

    const registerLocalCover = vi.fn(() => 'http://127.0.0.1:45678/cover/abc123');
    const lib = new LocalLibrary(dataDir, { registerLocalCover });

    const snap = await lib.addFolder(authorizedDir);
    expect(snap.folders).toHaveLength(1);
    expect(snap.tracks).toHaveLength(2);
    expect(registerLocalCover).toHaveBeenCalledTimes(1);

    const qingtian = snap.tracks.find((t) => t.title === '晴天');
    expect(qingtian).toBeDefined();
    expect(qingtian!.provider).toBe('local');
    expect(qingtian!.uid).toBe(`local:${qingtian!.id}`);
    expect(qingtian!.id).toMatch(/^[a-f0-9]{16,64}$/);
    expect(qingtian!.id).not.toContain('晴天');
    expect(qingtian!.coverUrl).toBe('http://127.0.0.1:45678/cover/abc123');
    expect(qingtian!.durationMs).toBe(269000);

    const resolved = lib.resolveAuthorizedTrackFile(qingtian!.id);
    expect(resolved).not.toBeNull();
    expect(resolved!.contentType).toBe('audio/mpeg');
    expect(fs.realpathSync(resolved!.filePath)).toBe(fs.realpathSync(mp3Path));

    const lyrics = lib.getTrackLyrics(qingtian!.id);
    expect(lyrics).toHaveLength(2);
    expect(lyrics[0].text).toBe('故事的小黄花');

    // 移除目录后曲目清空且旧 trackId 被拒绝
    const afterRemove = await lib.removeFolder(authorizedDir);
    expect(afterRemove.folders).toHaveLength(0);
    expect(afterRemove.tracks).toHaveLength(0);
    expect(lib.resolveAuthorizedTrackFile(qingtian!.id)).toBeNull();
    expect(lib.getTrackLyrics(qingtian!.id)).toEqual([]);
  });

  it('rejects ../ path traversal, outside files, and symlink/junction escapes outside authorized folders', async () => {
    const insideFile = path.join(authorizedDir, 'safe.mp3');
    const outsideFile = path.join(outsideDir, 'secret.mp3');
    fs.writeFileSync(insideFile, buildMinimalId3v23Mp3([makeId3v23TextFrame('TIT2', 'Safe', 3)]));
    fs.writeFileSync(outsideFile, buildMinimalId3v23Mp3([makeId3v23TextFrame('TIT2', 'Secret', 3)]));

    const realAuth = fs.realpathSync(authorizedDir);
    expect(isPathInsideAuthorizedFolders(insideFile, [realAuth])).toBe(true);
    expect(isPathInsideAuthorizedFolders(outsideFile, [realAuth])).toBe(false);
    expect(
      isPathInsideAuthorizedFolders(path.join(authorizedDir, '..', 'outside', 'secret.mp3'), [realAuth])
    ).toBe(false);

    // 在授权目录内创建指向外部目录的符号链接 / junction（Windows 免提权支持 junction）
    const escapeLinkDir = path.join(authorizedDir, 'escape-link');
    fs.symlinkSync(outsideDir, escapeLinkDir, process.platform === 'win32' ? 'junction' : 'dir');
    const escapedTargetViaLink = path.join(escapeLinkDir, 'secret.mp3');
    expect(isPathInsideAuthorizedFolders(escapedTargetViaLink, [realAuth])).toBe(false);

    const lib = new LocalLibrary(dataDir);
    const snap = await lib.addFolder(authorizedDir);

    // 扫描必须跳过指向授权目录外部的符号链接目录中的 secret.mp3
    expect(snap.tracks).toHaveLength(1);
    expect(snap.tracks[0].title).toBe('Safe');

    // 拒绝任何包含 ../ 或非哈希格式的 trackId
    expect(lib.resolveAuthorizedTrackFile('../outside/secret.mp3')).toBeNull();
    expect(lib.resolveAuthorizedTrackFile(outsideFile)).toBeNull();
    expect(lib.resolveAuthorizedTrackFile('')).toBeNull();
  });

  it('Item 06: revokes old local proxy URLs on removeFolder across HEAD/GET/Range, overlapping dirs, and re-add', async () => {
    const { AudioProxyServer } = await import('@main/proxy/audio-proxy');
    const subDir = path.join(authorizedDir, 'sub');
    fs.mkdirSync(subDir, { recursive: true });
    const rootMp3 = path.join(authorizedDir, 'root.mp3');
    const subMp3 = path.join(subDir, 'sub.mp3');
    const mp3Bytes = buildMinimalId3v23Mp3([makeId3v23TextFrame('TIT2', 'Root', 3)]);
    fs.writeFileSync(rootMp3, mp3Bytes);
    fs.writeFileSync(subMp3, mp3Bytes);

    const lib = new LocalLibrary(dataDir);
    await lib.addFolder(authorizedDir);
    await lib.addFolder(subDir);

    const proxy = new AudioProxyServer();
    proxy.setLocalFileAuthorizer(({ filePath, trackId }) =>
      trackId ? lib.resolveAuthorizedTrackFile(trackId) : lib.isFilePathAuthorized(filePath)
    );
    await proxy.start();
    try {
      const rootUrl = proxy.registerLocalFile(rootMp3, 'audio/mpeg').streamUrl;
      const subUrl = proxy.registerLocalFile(subMp3, 'audio/mpeg').streamUrl;
      expect((await fetch(rootUrl, { method: 'HEAD' })).status).toBe(200);
      expect((await fetch(subUrl, { method: 'HEAD' })).status).toBe(200);

      // 移除父目录后：父目录旧链接 HEAD/GET/Range 全部失效，仍在子目录授权内的曲目继续可播
      await lib.removeFolder(authorizedDir);
      proxy.revokeUnauthorizedLocalFiles();
      expect((await fetch(rootUrl, { method: 'HEAD' })).status).toBe(404);
      expect((await fetch(rootUrl)).status).toBe(404);
      expect((await fetch(rootUrl, { headers: { Range: 'bytes=0-3' } })).status).toBe(404);
      expect((await fetch(subUrl, { method: 'HEAD' })).status).toBe(200);

      // 重新添加父目录后：被吊销的旧令牌仍不可复活，新签发令牌正常播放
      await lib.addFolder(authorizedDir);
      expect((await fetch(rootUrl, { method: 'HEAD' })).status).toBe(404);
      const freshRootUrl = proxy.registerLocalFile(rootMp3, 'audio/mpeg').streamUrl;
      expect((await fetch(freshRootUrl, { method: 'HEAD' })).status).toBe(200);
    } finally {
      await proxy.stop();
    }
  });
});
