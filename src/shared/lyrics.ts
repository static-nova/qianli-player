import type { LyricLine, LyricWord } from './types';

const TIME_TAG_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d+))?\]/g;
const OFFSET_TAG_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const META_TAG_RE = /^\[[a-zA-Z]+:.*\]$/;
const KRC_LINE_RE = /^\[(\d+),\s*(\d+)\](.*)$/;
const YRC_WORD_TAG_RE = /\((\d+),\s*(\d+),\s*-?\d+\)/g;
const MAX_TRANS_DELTA_MS = 250;

function parseRawLines(
  raw: string,
  allowPlainFallback = false,
  skipPlaceholderSlash = false
): Array<{ timeMs: number; text: string }> {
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
      const text = decodeEntities(rawLine.replace(TIME_TAG_RE, '').trim());
      if (!text || (skipPlaceholderSlash && text === '//')) continue;
      for (const timeMs of times) {
        result.push({ timeMs, text });
      }
      continue;
    }

    // 兼容逐字歌词格式：[起始毫秒,时长]<偏移,时长,0>词
    const krcMatch = KRC_LINE_RE.exec(rawLine.trim());
    if (krcMatch) {
      const startMs = Number(krcMatch[1]);
      const cleanText = decodeEntities(krcMatch[3].replace(/<[^>]*>/g, '').trim());
      if (Number.isFinite(startMs) && cleanText && !(skipPlaceholderSlash && cleanText === '//')) {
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
      const text = decodeEntities(trimmed);
      if (!text || (skipPlaceholderSlash && text === '//')) continue;
      result.push({ timeMs: 0, text });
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
  const transLines = translationLrc?.trim() ? parseRawLines(translationLrc, false, true) : [];
  const romaLines = romanizationLrc?.trim() ? parseRawLines(romanizationLrc, false, true) : [];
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
 * 解析网易云 YRC 逐字歌词格式：
 * `[lineStartMs,lineDurationMs](wordStartMs,wordDurationMs,0)字...`
 * 忽略 JSON 元数据行与空行，兼容绝对与相对词时间戳，按 timeMs 排序。
 */
export function parseYrc(raw: string): LyricLine[] {
  if (!raw?.trim()) return [];
  const rawLines = raw.split(/\r?\n/);
  const result: LyricLine[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) continue;
    if (META_TAG_RE.test(trimmed)) continue;

    const lineMatch = KRC_LINE_RE.exec(trimmed);
    if (!lineMatch) continue;

    const lineStartMs = Number(lineMatch[1]);
    const lineDurationMs = Number(lineMatch[2]);
    if (!Number.isFinite(lineStartMs) || !Number.isFinite(lineDurationMs)) continue;

    const body = lineMatch[3];
    YRC_WORD_TAG_RE.lastIndex = 0;
    const tagMatches: Array<{ startMs: number; durationMs: number; matchStart: number; matchEnd: number }> = [];
    let match: RegExpExecArray | null;
    while ((match = YRC_WORD_TAG_RE.exec(body)) !== null) {
      const startMs = Number(match[1]);
      const durationMs = Number(match[2]);
      if (!Number.isFinite(startMs) || !Number.isFinite(durationMs)) continue;
      tagMatches.push({
        startMs,
        durationMs: Math.max(0, durationMs),
        matchStart: match.index,
        matchEnd: match.index + match[0].length
      });
    }
    if (tagMatches.length === 0) continue;

    const rawWords: Array<{ rawStartMs: number; durationMs: number; text: string }> = [];
    for (let i = 0; i < tagMatches.length; i++) {
      const cur = tagMatches[i];
      const nextStart = i + 1 < tagMatches.length ? tagMatches[i + 1].matchStart : body.length;
      const wordText = body.slice(cur.matchEnd, nextStart);
      if (wordText.length === 0) continue;
      rawWords.push({
        rawStartMs: cur.startMs,
        durationMs: cur.durationMs,
        text: wordText
      });
    }
    if (rawWords.length === 0) continue;

    const fullText = rawWords
      .map((w) => w.text)
      .join('')
      .trim();
    if (!fullText) continue;

    // 当行起始 > 0 且整行所有词首参均 < lineStartMs 时视为相对偏移，否则视为绝对毫秒
    const isRelative = lineStartMs > 0 && rawWords.every((w) => w.rawStartMs < lineStartMs);
    const words: LyricWord[] = rawWords.map((w) => ({
      startMs: isRelative ? lineStartMs + w.rawStartMs : w.rawStartMs,
      durationMs: w.durationMs,
      text: w.text
    }));

    result.push({
      timeMs: lineStartMs,
      endMs: lineStartMs + Math.max(0, lineDurationMs),
      text: fullText,
      words
    });
  }

  result.sort((a, b) => a.timeMs - b.timeMs);
  return result;
}

const XML_ENTITIES: Record<string, string> = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};

function decodeEntities(text: string) {
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (entity, key: string) => {
    if (!key.startsWith('#')) return XML_ENTITIES[key];
    const point = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : entity;
  });
}

function unwrapQrcXml(raw: string): { content: string; decoded: boolean } {
  const match = /<[^>]*\bLyricContent=(["'])([\s\S]*?)\1/i.exec(raw);
  if (!match) return { content: raw, decoded: false };
  return { content: decodeEntities(match[2]), decoded: true };
}

/** QRC 的时间标记跟在词后。整行采用同一个基准，避免较长的相对时间越过行起点后倒退。 */
export function parseQrc(raw: string): LyricLine[] {
  const result: LyricLine[] = [];
  const { content, decoded } = unwrapQrcXml(raw);
  for (const line of content.split(/\r?\n/)) {
    const match = KRC_LINE_RE.exec(line.trim());
    if (!match) continue;
    const timeMs = Number(match[1]);
    const endMs = timeMs + Number(match[2]);
    if (!Number.isSafeInteger(endMs)) continue;
    const words: LyricWord[] = [];
    let from = 0;
    let offset = 0;
    for (const tag of match[3].matchAll(/\((\d{1,10}),\s*(\d{1,10})\)/g)) {
      const rawWord = match[3].slice(from, tag.index);
      const text = decoded ? rawWord : decodeEntities(rawWord);
      from = tag.index + tag[0].length;
      if (!text) continue;
      const start = Number(tag[1]);
      if (!words.length && start < timeMs) offset = timeMs;
      words.push({ text, startMs: start + offset, durationMs: Number(tag[2]) });
    }
    const text = words.map(w => w.text).join('').trim();
    if (text) result.push({ timeMs, endMs, text, words });
  }
  return result.sort((a, b) => a.timeMs - b.timeMs);
}

function parseAuxLines(raw?: string): Array<{ timeMs: number; text: string }> {
  if (!raw?.trim()) return [];
  const yrcLines = parseYrc(raw).filter((line) => line.text.trim() !== '//');
  if (yrcLines.length > 0) return yrcLines;
  return parseRawLines(raw, false, true);
}

export interface LyricsBundlePayload {
  qrc?: string;
  yrc?: string;
  lrc?: string;
  tlyric?: string;
  romalrc?: string;
  ytlrc?: string;
  yromalrc?: string;
}

/**
 * 综合解析歌词包：优先解析 QRC / YRC 逐字歌词并对齐译文/罗马音（ytlrc/yromalrc 优先，缺失回退 tlyric/romalrc），
 * 若无有效 YRC 则无缝回退至标准 LRC。
 */
export function parseLyricsBundle(payload: LyricsBundlePayload): LyricLine[] {
  const qrc = payload.qrc ? parseQrc(payload.qrc) : [];
  const yrcLines = qrc.length ? qrc : payload.yrc ? parseYrc(payload.yrc) : [];
  if (yrcLines.length === 0) {
    return parseLrc(
      payload.lrc ?? '',
      payload.tlyric?.trim() ? payload.tlyric : payload.ytlrc,
      payload.romalrc?.trim() ? payload.romalrc : payload.yromalrc
    );
  }

  const ytlrcLines = parseAuxLines(payload.ytlrc);
  const transLines = ytlrcLines.length > 0 ? ytlrcLines : parseAuxLines(payload.tlyric);
  const yromalrcLines = parseAuxLines(payload.yromalrc);
  const romaLines = yromalrcLines.length > 0 ? yromalrcLines : parseAuxLines(payload.romalrc);

  if (transLines.length === 0 && romaLines.length === 0) return yrcLines;

  const transMap = alignAuxLines(yrcLines, transLines);
  const romaMap = alignAuxLines(yrcLines, romaLines);

  return yrcLines.map((line, mainIdx) => {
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

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const COMPLEX_TEXT_RE = /[^\u0000-\u02ff\u2000-\u200b\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
const preparedLyricsCache = new WeakMap<LyricLine[], Map<number, LyricLine[]>>();

/** 仅用于播放展示。保留原生逐字时间，普通歌词按可见字素分配句内进度。 */
export function preparePlaybackLyrics(lines: LyricLine[], durationMs: number): LyricLine[] {
  if (!lines.length) return lines;
  const cachedByDur = preparedLyricsCache.get(lines);
  const cached = cachedByDur?.get(durationMs);
  if (cached) return cached;

  const plain = lines.every(line => line.timeMs === 0 && !line.words?.length && !line.endMs);
  const step = durationMs > 0 ? durationMs / lines.length : GAP_LEAD_IN_MS;
  const timed = plain
    ? lines.map((line, i) => ({ ...line, timeMs: Math.round(i * step) }))
    : lines;

  let next = 0;
  const result = timed.map((line, i) => {
    if (line.words?.some(word => word.durationMs > 0) || !line.text.trim()) return line;
    const { timeMs, text } = line;
    next = Math.max(next, i + 1);
    while (next < timed.length && timed[next].timeMs === timeMs) next++;
    const limit = timed[next]?.timeMs ?? (durationMs > timeMs ? durationMs : timeMs + GAP_LEAD_IN_MS);
    // 长间奏和尾奏不应把最后几个字拖到音乐结束。
    const endMs = line.endMs && line.endMs > timeMs
      ? Math.min(line.endMs, limit)
      : limit - timeMs >= GAP_MIN_DURATION_MS ? timeMs + GAP_LEAD_IN_MS : limit;
    // 拉丁字母按词扫色，避免分割连字。空格跟随前一个词，不单独占用时间。
    const parts: { text: string; weight: number }[] = [];
    let total = 0;
    if (!COMPLEX_TEXT_RE.test(text)) {
      // 快路径：纯 ASCII/CJK/韩文跳过 Intl.Segmenter，避免高频逐字构造迭代器
      for (let idx = 0; idx < text.length; idx++) {
        const ch = text[idx];
        const prev = parts.length > 0 ? parts[parts.length - 1] : undefined;
        if (prev && (ch === ' ' || ch === '\t' || ch === '\u3000')) {
          prev.text += ch;
          continue;
        }
        const isLatin = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === "'" || ch === '’';
        if (prev && isLatin) {
          const last = prev.text[prev.text.length - 1];
          const prevLatin = (last >= 'a' && last <= 'z') || (last >= 'A' && last <= 'Z') || last === "'" || last === '’';
          if (prevLatin) {
            prev.text += ch;
            prev.weight++;
            total++;
            continue;
          }
        }
        parts.push({ text: ch, weight: 1 });
        total++;
      }
    } else {
      for (const { segment } of graphemes.segment(text)) {
        const prev = parts.at(-1);
        if (prev && /^\s+$/.test(segment)) {
          prev.text += segment;
          continue;
        }
        if (prev && /[a-zA-Z'’]$/.test(prev.text) && /^[a-zA-Z'’]$/.test(segment)) {
          prev.text += segment;
          prev.weight++;
        } else {
          parts.push({ text: segment, weight: 1 });
        }
        total++;
      }
    }
    let consumed = 0;
    let cursor = timeMs;
    const words = parts.map(({ text, weight }) => {
      const startMs = cursor;
      consumed += weight;
      cursor = timeMs + Math.round((endMs - timeMs) * consumed / total);
      return { text, startMs, durationMs: cursor - startMs };
    });
    return { ...line, endMs, words };
  });

  if (cachedByDur) {
    if (cachedByDur.size > 4) cachedByDur.delete(cachedByDur.keys().next().value!);
    cachedByDur.set(durationMs, result);
  } else {
    preparedLyricsCache.set(lines, new Map([[durationMs, result]]));
  }
  return result;
}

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
