import fs from 'node:fs';
import path from 'node:path';

export interface ParsedAudioTags {
  title?: string;
  artists: string[];
  album?: string;
  durationMs: number;
  cover?: { data: Buffer; mimeType: string };
}

const MAX_LRC_BYTES = 512 * 1024;
const MAX_COVER_BYTES = 4 * 1024 * 1024;

// MPEG1 Layer III 比特率表（kbps）
const MPEG1_L3_BITRATES = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0
];
// MPEG2 / MPEG2.5 Layer III 比特率表（kbps）
const MPEG2_L3_BITRATES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0
];
const MPEG_SAMPLE_RATES: Record<number, readonly number[]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12000, 8000] // MPEG 2.5
};

function decodeSynchsafe(buf: Buffer, offset: number): number {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  );
}

function removeUnsync(buf: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < buf.length; i++) {
    out.push(buf[i]);
    if (buf[i] === 0xff && i + 1 < buf.length && buf[i + 1] === 0x00) {
      i++;
    }
  }
  return Buffer.from(out);
}

function decodeUtf16Be(buf: Buffer): string {
  const evenLen = buf.length - (buf.length % 2);
  if (evenLen <= 0) return '';
  const swapped = Buffer.allocUnsafe(evenLen);
  for (let i = 0; i < evenLen; i += 2) {
    swapped[i] = buf[i + 1];
    swapped[i + 1] = buf[i];
  }
  return swapped.toString('utf16le');
}

function decodeId3TextRaw(encoding: number, buf: Buffer): string {
  if (buf.length === 0) return '';
  if (encoding === 0) {
    return buf.toString('latin1');
  }
  if (encoding === 1) {
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      return buf.subarray(2).toString('utf16le');
    }
    if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      return decodeUtf16Be(buf.subarray(2));
    }
    return buf.toString('utf16le');
  }
  if (encoding === 2) {
    return decodeUtf16Be(buf);
  }
  return buf.toString('utf8');
}

function decodeId3Text(encoding: number, buf: Buffer): string {
  // 去掉尾部 NUL 填充并保留首个非空段
  const decoded = decodeId3TextRaw(encoding, buf);
  const cleaned = decoded.replace(/\0+$/g, '').trim();
  return cleaned;
}

function splitArtists(raw: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/\0+|\s*[/;；、]\s*/)) {
    const clean = part.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

function normalizeImageMime(raw: string): string | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) return 'image/jpeg';
  if (clean === 'jpg' || clean === 'jpeg' || clean === 'image/jpg') return 'image/jpeg';
  if (clean === 'png') return 'image/png';
  if (clean.includes('svg')) return null;
  if (/^image\/[a-z0-9.+-]+$/i.test(clean)) return clean;
  return null;
}

function estimateMp3DurationMs(buf: Buffer, audioStart: number, totalFileSize: number): number {
  const scanLimit = Math.min(buf.length - 4, audioStart + 65_536);
  for (let i = Math.max(0, audioStart); i <= scanLimit; i++) {
    if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;

    const version = (buf[i + 1] >> 3) & 0x03;
    const layer = (buf[i + 1] >> 1) & 0x03;
    const bitrateIdx = (buf[i + 2] >> 4) & 0x0f;
    const sampleRateIdx = (buf[i + 2] >> 2) & 0x03;

    if (version === 1 || layer !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) {
      continue;
    }

    const sampleRates = MPEG_SAMPLE_RATES[version];
    const sampleRate = sampleRates?.[sampleRateIdx] ?? 0;
    const bitrateKbps = version === 3 ? MPEG1_L3_BITRATES[bitrateIdx] : MPEG2_L3_BITRATES[bitrateIdx];
    if (!sampleRate || !bitrateKbps) continue;

    // 优先尝试解析 Xing / Info VBR 帧数头
    const channelMode = (buf[i + 3] >> 6) & 0x03;
    const sideInfoLen = version === 3 ? (channelMode === 3 ? 17 : 32) : channelMode === 3 ? 9 : 17;
    const xingOffset = i + 4 + sideInfoLen;
    if (xingOffset + 12 <= buf.length) {
      const tag = buf.toString('latin1', xingOffset, xingOffset + 4);
      if (tag === 'Xing' || tag === 'Info') {
        const flags = buf.readUInt32BE(xingOffset + 4);
        if ((flags & 0x01) !== 0) {
          const totalFrames = buf.readUInt32BE(xingOffset + 8);
          const samplesPerFrame = version === 3 ? 1152 : 576;
          if (totalFrames > 0) {
            return Math.round(((totalFrames * samplesPerFrame) / sampleRate) * 1000);
          }
        }
      }
    }

    const audioBytes = Math.max(0, totalFileSize - i);
    if (audioBytes <= 0) return 0;
    // CBR 粗估：audioBytes * 8 / (bitrateKbps * 1000) * 1000
    return Math.round((audioBytes * 8) / bitrateKbps);
  }
  return 0;
}

function parseId3v2(buf: Buffer, totalFileSize: number): ParsedAudioTags {
  const result: ParsedAudioTags = { artists: [], durationMs: 0 };
  let audioStart = 0;

  if (buf.length >= 10 && buf.toString('latin1', 0, 3) === 'ID3') {
    const major = buf[3];
    const flags = buf[5];
    const tagSize = decodeSynchsafe(buf, 6);
    const tagEnd = Math.min(buf.length, 10 + tagSize);
    audioStart = 10 + tagSize;

    const tagUnsync = (flags & 0x80) !== 0;
    const hasExtHeader = (flags & 0x40) !== 0;

    const tagData = tagUnsync ? removeUnsync(buf.subarray(10, tagEnd)) : buf.subarray(10, tagEnd);
    let offset = 0;

    if (hasExtHeader && tagData.length >= 4) {
      if (major === 4) {
        const extSize = decodeSynchsafe(tagData, 0);
        offset += Math.max(4, extSize);
      } else {
        const extSize = tagData.readUInt32BE(0);
        offset += 4 + extSize;
      }
    }

    let bestCoverPriority = -1;

    while (offset + 10 <= tagData.length) {
      const frameId = tagData.toString('latin1', offset, offset + 4);
      if (frameId[0] === '\0' || !/^[A-Z0-9]{4}$/.test(frameId)) break;

      const frameSize =
        major === 4 ? decodeSynchsafe(tagData, offset + 4) : tagData.readUInt32BE(offset + 4);
      const frameFlags = tagData.readUInt16BE(offset + 8);
      offset += 10;

      if (frameSize <= 0 || offset + frameSize > tagData.length) break;

      let payload = tagData.subarray(offset, offset + frameSize);
      offset += frameSize;

      if (major === 4) {
        if ((frameFlags & 0x0002) !== 0 && !tagUnsync) {
          payload = removeUnsync(payload);
        }
        if ((frameFlags & 0x0001) !== 0 && payload.length >= 4) {
          payload = payload.subarray(4);
        }
      }

      if (payload.length === 0) continue;

      if (frameId === 'TIT2') {
        const val = decodeId3Text(payload[0], payload.subarray(1));
        if (val) result.title = val;
      } else if (frameId === 'TPE1') {
        const val = decodeId3TextRaw(payload[0], payload.subarray(1));
        const parsed = splitArtists(val);
        if (parsed.length > 0) {
          result.artists = parsed;
        }
      } else if (frameId === 'TALB') {
        const val = decodeId3Text(payload[0], payload.subarray(1));
        if (val) result.album = val;
      } else if (frameId === 'TLEN') {
        const val = decodeId3Text(payload[0], payload.subarray(1));
        const ms = Number(val);
        if (Number.isFinite(ms) && ms > 0) {
          result.durationMs = Math.round(ms);
        }
      } else if (frameId === 'APIC' && payload.length > 4) {
        const encoding = payload[0];
        const mimeEnd = payload.indexOf(0x00, 1);
        if (mimeEnd < 0 || mimeEnd + 2 >= payload.length) continue;
        const rawMime = payload.toString('latin1', 1, mimeEnd);
        if (rawMime === '-->') continue;
        const mimeType = normalizeImageMime(rawMime);
        if (!mimeType) continue;

        const pictureType = payload[mimeEnd + 1];
        const descStart = mimeEnd + 2;
        let imgStart = -1;
        if (encoding === 1 || encoding === 2) {
          for (let p = descStart; p + 1 < payload.length; p += 2) {
            if (payload[p] === 0x00 && payload[p + 1] === 0x00) {
              imgStart = p + 2;
              break;
            }
          }
        } else {
          const nulPos = payload.indexOf(0x00, descStart);
          if (nulPos >= 0) imgStart = nulPos + 1;
        }

        if (imgStart > 0 && imgStart < payload.length) {
          const imgSlice = payload.subarray(imgStart);
          if (imgSlice.length > 0 && imgSlice.length <= MAX_COVER_BYTES) {
            const priority = pictureType === 3 ? 2 : 1;
            if (priority > bestCoverPriority) {
              bestCoverPriority = priority;
              result.cover = { data: Buffer.from(imgSlice), mimeType };
            }
          }
        }
      }
    }
  }

  if (result.durationMs <= 0) {
    result.durationMs = estimateMp3DurationMs(buf, audioStart, totalFileSize);
  }

  return result;
}

function parseFlac(buf: Buffer): ParsedAudioTags {
  const result: ParsedAudioTags = { artists: [], durationMs: 0 };
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'fLaC') {
    return result;
  }

  let offset = 4;
  let bestCoverPriority = -1;
  const artistSet = new Set<string>();

  while (offset + 4 <= buf.length) {
    const header = buf[offset];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const blockLen = (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3];
    offset += 4;

    if (offset + blockLen > buf.length) break;
    const block = buf.subarray(offset, offset + blockLen);
    offset += blockLen;

    if (blockType === 0 && block.length >= 18) {
      // STREAMINFO
      const sampleRate = (block[10] << 12) | (block[11] << 4) | (block[12] >> 4);
      const totalSamplesHigh = block[13] & 0x0f;
      const totalSamplesLow = block.readUInt32BE(14);
      const totalSamples = totalSamplesHigh * 0x1_0000_0000 + totalSamplesLow;
      if (sampleRate > 0 && totalSamples > 0) {
        result.durationMs = Math.round((totalSamples / sampleRate) * 1000);
      }
    } else if (blockType === 4 && block.length >= 8) {
      // VORBIS_COMMENT
      const vendorLen = block.readUInt32LE(0);
      let pos = 4 + vendorLen;
      if (pos + 4 <= block.length) {
        const count = Math.min(block.readUInt32LE(pos), 2048);
        pos += 4;
        for (let i = 0; i < count; i++) {
          if (pos + 4 > block.length) break;
          const entryLen = block.readUInt32LE(pos);
          pos += 4;
          if (pos + entryLen > block.length) break;
          const entry = block.toString('utf8', pos, pos + entryLen);
          pos += entryLen;
          const eqIdx = entry.indexOf('=');
          if (eqIdx <= 0) continue;
          const key = entry.slice(0, eqIdx).trim().toUpperCase();
          const val = entry.slice(eqIdx + 1).trim();
          if (!val) continue;

          if (key === 'TITLE' && !result.title) {
            result.title = val;
          } else if (key === 'ARTIST') {
            for (const a of splitArtists(val)) {
              if (!artistSet.has(a)) {
                artistSet.add(a);
                result.artists.push(a);
              }
            }
          } else if (key === 'ALBUM' && !result.album) {
            result.album = val;
          }
        }
      }
    } else if (blockType === 6 && block.length >= 32) {
      // PICTURE
      const picType = block.readUInt32BE(0);
      const mimeLen = block.readUInt32BE(4);
      let pos = 8;
      if (pos + mimeLen + 24 > block.length) {
        if (isLast) break;
        continue;
      }
      const rawMime = block.toString('latin1', pos, pos + mimeLen);
      pos += mimeLen;
      const descLen = block.readUInt32BE(pos);
      pos += 4 + descLen;
      if (pos + 20 > block.length) {
        if (isLast) break;
        continue;
      }
      pos += 16; // width, height, color depth, indexed colors
      const dataLen = block.readUInt32BE(pos);
      pos += 4;
      const mimeType = normalizeImageMime(rawMime);
      if (
        mimeType &&
        dataLen > 0 &&
        dataLen <= MAX_COVER_BYTES &&
        pos + dataLen <= block.length
      ) {
        const priority = picType === 3 ? 2 : 1;
        if (priority > bestCoverPriority) {
          bestCoverPriority = priority;
          result.cover = { data: Buffer.from(block.subarray(pos, pos + dataLen)), mimeType };
        }
      }
    }

    if (isLast) break;
  }

  return result;
}

/** 零原生依赖音频标签解析（支持 MP3 ID3v2.3/v2.4 与 FLAC 元数据块）。 */
export function parseAudioTagsFromBuffer(
  buf: Buffer,
  ext: string,
  totalFileSize?: number
): ParsedAudioTags {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { artists: [], durationMs: 0 };
  }
  const normalizedExt = ext.trim().toLowerCase();
  if (normalizedExt === '.mp3') {
    return parseId3v2(buf, totalFileSize ?? buf.length);
  }
  if (normalizedExt === '.flac') {
    return parseFlac(buf);
  }
  return { artists: [], durationMs: 0 };
}

/** 从文件名提取回退歌名与歌手（如 `周杰伦 - 晴天.flac`）。 */
export function parseFilenameFallback(filePath: string): { title: string; artists: string[] } {
  const normalized = filePath.replace(/\\/g, '/');
  const ext = path.posix.extname(normalized);
  const base = path.posix.basename(normalized, ext).trim();
  if (!base) {
    return { title: '未知歌曲', artists: [] };
  }
  const dashMatch = /^(.+?)\s+-\s+(.+)$/.exec(base);
  if (dashMatch) {
    const artists = splitArtists(dashMatch[1]);
    const title = dashMatch[2].trim();
    if (title) {
      return { title, artists };
    }
  }
  return { title: base, artists: [] };
}

/** 读取同目录同名 `.lrc` 歌词文件（上限 512KB，UTF-8 编码）。 */
export function readCompanionLrc(audioFilePath: string): string | null {
  try {
    const dir = path.dirname(audioFilePath);
    const stem = path.basename(audioFilePath, path.extname(audioFilePath));
    const lrcPath = path.join(dir, `${stem}.lrc`);
    const stat = fs.statSync(lrcPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_LRC_BYTES) {
      return null;
    }
    const text = fs.readFileSync(lrcPath, 'utf-8').replace(/^\uFEFF/, '');
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}
