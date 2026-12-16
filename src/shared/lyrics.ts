import type { LyricLine } from './types';

const TIME_TAG_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

function parseRawLines(raw: string): Array<{ timeMs: number; text: string }> {
  const result: Array<{ timeMs: number; text: string }> = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    TIME_TAG_RE.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = TIME_TAG_RE.exec(rawLine)) !== null) {
      const min = Number(match[1]);
      const sec = Number(match[2]);
      const fracRaw = match[3] ?? '0';
      const ms =
        fracRaw.length === 1
          ? Number(fracRaw) * 100
          : fracRaw.length === 2
            ? Number(fracRaw) * 10
            : Number(fracRaw.slice(0, 3));
      times.push(min * 60_000 + sec * 1_000 + ms);
    }
    if (times.length === 0) continue;
    const text = rawLine.replace(TIME_TAG_RE, '').trim();
    if (!text) continue;
    for (const timeMs of times) {
      result.push({ timeMs, text });
    }
  }
  result.sort((a, b) => a.timeMs - b.timeMs);
  return result;
}

/**
 * 解析 LRC 原文与可选翻译歌词，按时间戳对齐合并。
 */
export function parseLrc(lrc: string, translationLrc?: string): LyricLine[] {
  if (!lrc?.trim()) return [];
  const mainLines = parseRawLines(lrc);
  const transLines = translationLrc?.trim() ? parseRawLines(translationLrc) : [];
  if (transLines.length === 0) return mainLines;

  return mainLines.map((line) => {
    const matched = transLines.find((t) => Math.abs(t.timeMs - line.timeMs) <= 250);
    return matched ? { ...line, translation: matched.text } : line;
  });
}

/**
 * 二分查找当前播放时间（毫秒）对应的激活歌词行索引；未到首句或空歌词返回 -1。
 */
export function findActiveLyricIndex(lines: LyricLine[], currentTimeMs: number): number {
  if (lines.length === 0 || currentTimeMs < lines[0].timeMs) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= currentTimeMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi;
}
