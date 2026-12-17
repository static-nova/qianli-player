import type { LyricLine } from './types';

const TIME_TAG_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d+))?\]/g;
const OFFSET_TAG_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const META_TAG_RE = /^\[[a-zA-Z]+:.*\]$/;
const KRC_LINE_RE = /^\[(\d+),\s*(\d+)\](.*)$/;
const MAX_TRANS_DELTA_MS = 250;

function parseRawLines(raw: string, allowPlainFallback = false): Array<{ timeMs: number; text: string }> {
  const lines = raw.split(/\r?\n/);
  let offsetMs = 0;

  for (const rawLine of lines) {
    const offsetMatch = OFFSET_TAG_RE.exec(rawLine.trim());
    if (offsetMatch) {
      const parsed = Number(offsetMatch[1]);
      if (Number.isFinite(parsed)) offsetMs = parsed;
    }
  }

  const result: Array<{ timeMs: number; text: string }> = [];
  for (const rawLine of lines) {
    TIME_TAG_RE.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = TIME_TAG_RE.exec(rawLine)) !== null) {
      const min = Number(match[1]);
      const sec = Number(match[2]);
      const fracRaw = match[3] ?? '';
      const ms = fracRaw ? Number(fracRaw.slice(0, 3).padEnd(3, '0')) : 0;
      const rawTimeMs = min * 60_000 + sec * 1_000 + ms;
      times.push(Math.max(0, rawTimeMs - offsetMs));
    }
    if (times.length > 0) {
      const text = rawLine.replace(TIME_TAG_RE, '').trim();
      if (!text) continue;
      for (const timeMs of times) {
        result.push({ timeMs, text });
      }
      continue;
    }

    // 兼容逐字歌词格式：[起始毫秒,时长]<偏移,时长,0>词
    const krcMatch = KRC_LINE_RE.exec(rawLine.trim());
    if (krcMatch) {
      const startMs = Number(krcMatch[1]);
      const cleanText = krcMatch[3].replace(/<[^>]*>/g, '').trim();
      if (Number.isFinite(startMs) && cleanText) {
        result.push({ timeMs: Math.max(0, startMs - offsetMs), text: cleanText });
      }
    }
  }

  if (result.length === 0 && allowPlainFallback) {
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (META_TAG_RE.test(trimmed)) continue;
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) continue;
      result.push({ timeMs: 0, text: trimmed });
    }
    return result;
  }

  result.sort((a, b) => a.timeMs - b.timeMs);
  return result;
}

/** 双指针按时间戳最邻近对齐辅助歌词（译文/罗马音），保证单调无重复匹配。 */
function alignAuxLines(
  mainLines: Array<{ timeMs: number; text: string }>,
  auxLines: Array<{ timeMs: number; text: string }>
): Map<number, string> {
  const matched = new Map<number, string>();
  if (auxLines.length === 0) return matched;

  let auxIdx = 0;
  for (let mainIdx = 0; mainIdx < mainLines.length; mainIdx++) {
    const line = mainLines[mainIdx];
    while (auxIdx < auxLines.length && auxLines[auxIdx].timeMs < line.timeMs - MAX_TRANS_DELTA_MS) {
      auxIdx++;
    }
    let bestIdx = -1;
    let bestDiff = MAX_TRANS_DELTA_MS + 1;
    const nextMain = mainLines[mainIdx + 1];
    for (let j = auxIdx; j < auxLines.length; j++) {
      const diff = auxLines[j].timeMs - line.timeMs;
      if (diff > MAX_TRANS_DELTA_MS) break;
      const absDiff = Math.abs(diff);
      if (absDiff < bestDiff) {
        if (nextMain && Math.abs(auxLines[j].timeMs - nextMain.timeMs) < absDiff) {
          break;
        }
        bestDiff = absDiff;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0) {
      auxIdx = bestIdx + 1;
      matched.set(mainIdx, auxLines[bestIdx].text);
    }
  }
  return matched;
}

/**
 * 解析 LRC 原文与可选翻译、罗马音歌词，按时间戳最邻近双指针对齐合并。
 */
export function parseLrc(lrc: string, translationLrc?: string, romanizationLrc?: string): LyricLine[] {
  if (!lrc?.trim()) return [];
  const mainLines = parseRawLines(lrc, true);
  if (mainLines.length === 0) return [];
  const transLines = translationLrc?.trim() ? parseRawLines(translationLrc, false) : [];
  const romaLines = romanizationLrc?.trim() ? parseRawLines(romanizationLrc, false) : [];
  if (transLines.length === 0 && romaLines.length === 0) return mainLines;

  const transMap = alignAuxLines(mainLines, transLines);
  const romaMap = alignAuxLines(mainLines, romaLines);

  return mainLines.map((line, mainIdx) => {
    const translation = transMap.get(mainIdx);
    const romanization = romaMap.get(mainIdx);
    if (translation === undefined && romanization === undefined) return line;
    return {
      ...line,
      ...(translation !== undefined ? { translation } : {}),
      ...(romanization !== undefined ? { romanization } : {})
    };
  });
}

/**
 * 二分查找当前播放时间（毫秒）对应的激活歌词行索引；未到首句或空歌词返回 -1。
 * 遇到相同时间戳的并列歌词行时，回溯到该时间戳的首行避免跳行。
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
  const activeTime = lines[hi].timeMs;
  while (hi > 0 && lines[hi - 1].timeMs === activeTime) {
    hi--;
  }
  return hi;
}

export interface InterludeState {
  active: boolean;
  position: 'intro' | 'gap' | 'none';
  progress: number;
}

const INTRO_MIN_LEAD_MS = 2500;
const GAP_MIN_DURATION_MS = 10_000;
const GAP_LEAD_IN_MS = 4500;
const GAP_TAIL_OUT_MS = 1200;

/**
 * 判断当前是否处于前奏或长间奏阶段，用于渲染 Apple Music 风格三点呼吸律动。
 */
export function getInterludeState(
  lines: LyricLine[],
  activeIndex: number,
  currentTimeMs: number
): InterludeState {
  if (lines.length === 0) return { active: false, position: 'none', progress: 0 };

  if (activeIndex < 0) {
    const firstTime = lines[0].timeMs;
    if (firstTime >= INTRO_MIN_LEAD_MS && currentTimeMs < firstTime - 600) {
      return {
        active: true,
        position: 'intro',
        progress: Math.min(1, Math.max(0, currentTimeMs / Math.max(1, firstTime)))
      };
    }
    return { active: false, position: 'none', progress: 0 };
  }

  const current = lines[activeIndex];
  const next = lines[activeIndex + 1];
  if (!next) return { active: false, position: 'none', progress: 0 };

  const gap = next.timeMs - current.timeMs;
  if (gap >= GAP_MIN_DURATION_MS) {
    const startAt = current.timeMs + GAP_LEAD_IN_MS;
    const endAt = next.timeMs - GAP_TAIL_OUT_MS;
    if (currentTimeMs >= startAt && currentTimeMs < endAt) {
      return {
        active: true,
        position: 'gap',
        progress: Math.min(1, Math.max(0, (currentTimeMs - startAt) / Math.max(1, endAt - startAt)))
      };
    }
  }

  return { active: false, position: 'none', progress: 0 };
}
