import type { LyricLine, SmartTransitionDuration } from '@shared/types';

export const SMART_PRELOAD_LEAD_MS = 14_000;
export const MANUAL_TRANSITION_MS = 1_050;
export const DEFAULT_AUTO_TRANSITION_MS = 5_200;
export const MIN_AUTO_TRANSITION_MS = 2_000;
export const MAX_AUTO_TRANSITION_MS = 8_500;
export const PREVIEW_AUTO_TRANSITION_MS = 1_600;
export const MIN_TRACK_DURATION_FOR_AUTO_MS = 20_000;
export const TRANSITION_TRIGGER_LOOKAHEAD_MS = 220;

export const PRE_DUCK_TARGET_GAIN = 0.54;
export const PRE_DUCK_DURATION_MS = 260;
export const PRE_DUCK_HIGH_SHELF_DB = -3.0;
export const TRANSITION_CURVE_POINTS = 129;

export const TAIL_QUIET_RMS_DB = -36;
export const TAIL_SILENCE_RMS_DB = -50;
export const TAIL_QUIET_STREAK_MS = 520;
export const TAIL_SILENCE_STREAK_MS = 280;

export type TransitionMode = 'auto' | 'tail-fade' | 'manual' | 'equal-power';

export interface CrossfadeGains {
  outGain: number;
  inGain: number;
}

export interface TransitionFrame extends CrossfadeGains {
  outLowShelfDb: number;
  outHighShelfDb: number;
  inLowShelfDb: number;
}

export interface TransitionCurves {
  outGain: Float32Array;
  inGain: Float32Array;
  outLowShelfDb: Float32Array;
  outHighShelfDb: Float32Array;
  inLowShelfDb: Float32Array;
}

export interface AutoTransitionInput {
  currentDurationMs: number;
  nextDurationMs: number;
  currentLyrics?: LyricLine[];
  nextLyrics?: LyricLine[];
  currentIsPreview?: boolean;
  nextIsPreview?: boolean;
  isSameTrack?: boolean;
  preferredDurationSec?: SmartTransitionDuration;
}

export interface AutoTransitionPlan {
  enabled: boolean;
  crossfadeMs: number;
  triggerRemainingMs: number;
}

export interface TailQuietCheckInput {
  remainingMs: number;
  currentTimeMs: number;
  durationMs: number;
  smoothedRmsDb: number;
  quietStreakMs: number;
  silenceStreakMs: number;
  currentLyrics?: LyricLine[];
  preferredDurationSec?: SmartTransitionDuration;
  planCrossfadeMs: number;
}

export interface TailQuietDecision {
  shouldTriggerEarly: boolean;
  crossfadeMs: number;
  mode: TransitionMode;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** C2 平滑过渡插值函数（起止一阶/二阶导数均为 0，消除淡入淡出边缘突兀感）。 */
function velvetEase(t: number): number {
  const c = clamp01(t);
  const cosine = 0.5 - 0.5 * Math.cos(c * Math.PI);
  const quintic = c * c * c * (c * (c * 6 - 15) + 10);
  return 0.5 * cosine + 0.5 * quintic;
}

/** 根据用户设定的过渡时长计算自然连播预载提前量，确保长过渡（如 12s）同样提前就绪。 */
export function getPreloadLeadMs(preferredDurationSec: SmartTransitionDuration = 0): number {
  if (preferredDurationSec > 0) {
    return Math.max(SMART_PRELOAD_LEAD_MS, preferredDurationSec * 1_000 + 6_000);
  }
  return SMART_PRELOAD_LEAD_MS;
}

/** 根据过渡时长偏好计算手动切歌的平滑混音窗口（保持切歌响应轻快不拖沓）。 */
export function getManualTransitionMs(preferredDurationSec: SmartTransitionDuration = 0): number {
  if (preferredDurationSec <= 0) return MANUAL_TRANSITION_MS;
  return Math.min(1_900, Math.max(760, Math.round(480 + preferredDurationSec * 115)));
}

const METADATA_LYRIC_RE =
  /^(?:作词|作曲|编曲|词|曲|制作人?|监制|混音|母带|录音|配唱|和声|吉他|贝斯|鼓|弦乐|键盘|钢琴|出品|发行|策划|统筹|版权|演唱|歌手|原唱|翻唱|OP|SP|Lyrics?\s*by|Composed\s*by|Arranged\s*by|Produced\s*by|Mixed\s*by|Mastered\s*by|Vocal)\s*[:：\-]/i;

const PURE_MUSIC_LINE_RE = /^(?:纯音乐[，,]?\s*请欣赏|instrumental|music)$/i;

/** 判断单行歌词是否为制作信息或纯音乐提示，避免误判人声起止时间。 */
export function isMetadataLyricLine(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (METADATA_LYRIC_RE.test(trimmed)) return true;
  if (PURE_MUSIC_LINE_RE.test(trimmed)) return true;
  return false;
}

/** 提取曲目的首句与末句有效人声时间戳，用于估算前奏与尾奏长度。 */
export function extractVocalBounds(
  lyrics: LyricLine[] | undefined,
  durationMs: number
): { firstVocalMs: number | null; lastVocalMs: number | null } {
  if (!Array.isArray(lyrics) || lyrics.length === 0) {
    return { firstVocalMs: null, lastVocalMs: null };
  }

  let firstVocalMs: number | null = null;
  let lastVocalMs: number | null = null;

  for (const line of lyrics) {
    if (!Number.isFinite(line.timeMs) || line.timeMs < 0) continue;
    if (durationMs > 0 && line.timeMs >= durationMs) continue;
    if (isMetadataLyricLine(line.text)) continue;

    if (firstVocalMs === null) {
      firstVocalMs = line.timeMs;
    }
    lastVocalMs = line.timeMs;
  }

  return { firstVocalMs, lastVocalMs };
}

/**
 * 计算 C2 丝滑等响度 S 曲线交叉淡入淡出增益（满足 outGain^2 + inGain^2 = 1）。
 * 起止端一阶/二阶导数均为 0，进出如丝绒般顺滑无边缘突兀感，中段避免 -3dB 凹陷。
 */
export function computeCrossfadeGains(progress: number): CrossfadeGains {
  if (!Number.isFinite(progress) || progress <= 0) {
    return { outGain: 1, inGain: 0 };
  }
  if (progress >= 1) {
    return { outGain: 0, inGain: 1 };
  }
  const shaped = velvetEase(progress);
  const angle = shaped * (Math.PI / 2);
  return {
    outGain: Math.cos(angle),
    inGain: Math.sin(angle)
  };
}

/**
 * 计算按场景调校的音乐化过渡帧（增益 + 低频避让 + 柔和退场高频）：
 * - auto: Apple Music 风格非对称重叠，新曲早绽放避免中段空洞，旧曲温暖柔和收尾并让出低频。
 * - tail-fade: 检测到尾奏已自然渐弱/静音时启用，保留自然残响并迅速无缝托起新曲。
 * - manual: 手动切歌干脆丝滑，旧曲果断让位不浑浊，新曲平稳切入。
 * - equal-power: 经典严格等响度模式（无 EQ 染色）。
 */
export function computeTransitionFrame(
  progress: number,
  mode: TransitionMode = 'equal-power'
): TransitionFrame {
  if (!Number.isFinite(progress) || progress <= 0) {
    return {
      outGain: 1,
      inGain: 0,
      outLowShelfDb: 0,
      outHighShelfDb: 0,
      inLowShelfDb: mode === 'equal-power' ? 0 : mode === 'tail-fade' ? -2.5 : mode === 'manual' ? -4.5 : -5.5
    };
  }
  if (progress >= 1) {
    return {
      outGain: 0,
      inGain: 1,
      outLowShelfDb: mode === 'equal-power' ? 0 : mode === 'tail-fade' ? -4.5 : mode === 'manual' ? -8.0 : -7.5,
      outHighShelfDb: mode === 'equal-power' ? 0 : mode === 'tail-fade' ? -2.0 : mode === 'manual' ? -4.0 : -3.5,
      inLowShelfDb: 0
    };
  }

  const p = clamp01(progress);

  if (mode === 'equal-power') {
    const { outGain, inGain } = computeCrossfadeGains(p);
    return { outGain, inGain, outLowShelfDb: 0, outHighShelfDb: 0, inLowShelfDb: 0 };
  }

  if (mode === 'tail-fade') {
    const inGain = Math.sin(velvetEase(Math.pow(p, 0.76)) * (Math.PI / 2));
    const outGain = Math.pow(Math.cos(velvetEase(Math.pow(p, 1.18)) * (Math.PI / 2)), 1.05);
    return {
      outGain,
      inGain,
      outLowShelfDb: -4.5 * velvetEase(p),
      outHighShelfDb: -2.0 * velvetEase(p),
      inLowShelfDb: -2.5 * (1 - velvetEase(Math.min(1, p / 0.55)))
    };
  }

  if (mode === 'manual') {
    const inGain = Math.sin(velvetEase(Math.pow(p, 0.86)) * (Math.PI / 2));
    const outGain = Math.pow(Math.cos(velvetEase(Math.pow(p, 0.92)) * (Math.PI / 2)), 1.25);
    return {
      outGain,
      inGain,
      outLowShelfDb: -8.0 * velvetEase(Math.min(1, p / 0.75)),
      outHighShelfDb: -4.0 * velvetEase(p),
      inLowShelfDb: -4.5 * (1 - velvetEase(Math.min(1, p / 0.6)))
    };
  }

  // 'auto'：Apple Music 风格非对称丝滑交叉过渡 + 低频避让
  const inGain = Math.sin(velvetEase(Math.pow(p, 0.84)) * (Math.PI / 2));
  const outGain = Math.pow(Math.cos(velvetEase(Math.pow(p, 1.08)) * (Math.PI / 2)), 1.12);
  return {
    outGain,
    inGain,
    outLowShelfDb: -7.5 * velvetEase(Math.min(1, p / 0.85)),
    outHighShelfDb: -3.5 * velvetEase(p),
    inLowShelfDb: -5.5 * (1 - velvetEase(Math.min(1, p / 0.68)))
  };
}

/** 预采样高分辨率 Float32Array 曲线供 Web Audio `setValueCurveAtTime` 在音频线程无抖动执行。 */
export function buildTransitionCurves(
  mode: TransitionMode,
  sampleCount: number = TRANSITION_CURVE_POINTS,
  outgoingStartGain = 1,
  outgoingStartHighShelfDb = 0
): TransitionCurves {
  const count = Math.max(3, Math.floor(sampleCount));
  const startGain = clamp01(outgoingStartGain);
  const startHighShelf = Number.isFinite(outgoingStartHighShelfDb) ? outgoingStartHighShelfDb : 0;

  const outGain = new Float32Array(count);
  const inGain = new Float32Array(count);
  const outLowShelfDb = new Float32Array(count);
  const outHighShelfDb = new Float32Array(count);
  const inLowShelfDb = new Float32Array(count);

  const last = count - 1;
  for (let i = 0; i < count; i++) {
    const p = i / last;
    const frame = computeTransitionFrame(p, mode);
    outGain[i] = startGain * frame.outGain;
    inGain[i] = frame.inGain;
    outLowShelfDb[i] = frame.outLowShelfDb;
    // 若旧曲已处于预压低柔和状态，平滑衔接至目标高频衰减而非跳回 0 dB
    outHighShelfDb[i] = startHighShelf + (frame.outHighShelfDb - startHighShelf) * velvetEase(p);
    inLowShelfDb[i] = frame.inLowShelfDb;
  }

  outGain[0] = startGain;
  outGain[last] = 0;
  inGain[0] = 0;
  inGain[last] = 1;
  inLowShelfDb[last] = 0;

  return { outGain, inGain, outLowShelfDb, outHighShelfDb, inLowShelfDb };
}

/** 构建单声道平滑起停渐变曲线（用于播放/暂停淡入淡出及预压低）。 */
export function buildRampCurve(from: number, to: number, sampleCount = 65): Float32Array {
  const count = Math.max(3, Math.floor(sampleCount));
  const curve = new Float32Array(count);
  const last = count - 1;
  for (let i = 0; i < count; i++) {
    const p = velvetEase(i / last);
    curve[i] = from + (to - from) * p;
  }
  curve[0] = from;
  curve[last] = to;
  return curve;
}

/** 计算 PCM 时域采样的瞬时 RMS 响度（dBFS，纯静音返回 -100）。 */
export function computeRmsDb(samples: ArrayLike<number>): number {
  const len = samples.length;
  if (len === 0) return -100;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / len);
  if (!Number.isFinite(rms) || rms <= 1e-5) return -100;
  return Math.max(-100, 20 * Math.log10(rms));
}

/**
 * 结合实时尾奏响度检测判断是否提前切入过渡：
 * 遇到自带长渐弱尾奏或数秒空白静音的曲目时提前拉起下一首，消除冷场与音量断层。
 */
export function evaluateTailQuietTrigger(input: TailQuietCheckInput): TailQuietDecision {
  const {
    remainingMs,
    currentTimeMs,
    durationMs,
    smoothedRmsDb,
    quietStreakMs,
    silenceStreakMs,
    currentLyrics,
    preferredDurationSec = 0,
    planCrossfadeMs
  } = input;

  if (!Number.isFinite(remainingMs) || remainingMs <= 300 || remainingMs > 14_000) {
    return { shouldTriggerEarly: false, crossfadeMs: planCrossfadeMs, mode: 'auto' };
  }

  // 用户手动锁定固定过渡秒数时，仅在尾段出现明显数字静音空拍时提前衔接，尊重设定时长
  if (preferredDurationSec > 0) {
    if (
      smoothedRmsDb <= TAIL_SILENCE_RMS_DB &&
      silenceStreakMs >= 380 &&
      remainingMs <= Math.max(12_000, planCrossfadeMs + 4_000)
    ) {
      return {
        shouldTriggerEarly: true,
        crossfadeMs: Math.min(planCrossfadeMs, Math.max(1_800, Math.round(remainingMs))),
        mode: 'tail-fade'
      };
    }
    return { shouldTriggerEarly: false, crossfadeMs: planCrossfadeMs, mode: 'auto' };
  }

  // 情况 1：尾部已进入近数字静音（<= -50 dBFS 持续 >= 280ms），立即无缝托起新曲
  if (smoothedRmsDb <= TAIL_SILENCE_RMS_DB && silenceStreakMs >= TAIL_SILENCE_STREAK_MS && remainingMs <= 13_500) {
    return {
      shouldTriggerEarly: true,
      crossfadeMs: Math.min(3_400, Math.max(1_800, Math.round(remainingMs))),
      mode: 'tail-fade'
    };
  }

  // 情况 2：人声已唱完（或无歌词进入最后 9.5 秒）且器乐尾奏已自然渐弱（<= -36 dBFS 持续 >= 520ms）
  const bounds = extractVocalBounds(currentLyrics, durationMs);
  const vocalsDone =
    bounds.lastVocalMs !== null
      ? currentTimeMs >= bounds.lastVocalMs + 1_200
      : remainingMs <= 9_500;

  if (
    vocalsDone &&
    smoothedRmsDb <= TAIL_QUIET_RMS_DB &&
    quietStreakMs >= TAIL_QUIET_STREAK_MS &&
    remainingMs <= 11_000
  ) {
    return {
      shouldTriggerEarly: true,
      crossfadeMs: Math.min(4_400, Math.max(2_200, Math.round(remainingMs * 0.85))),
      mode: 'tail-fade'
    };
  }

  return { shouldTriggerEarly: false, crossfadeMs: planCrossfadeMs, mode: 'auto' };
}

/**
 * 类似 Apple Music 智能过渡的自适应切歌规划：
 * 结合当前曲目尾奏长度与下一首前奏长度动态调整交叉混音窗口，保护人声不互相盖唱。
 */
export function planAutoTransition(input: AutoTransitionInput): AutoTransitionPlan {
  const {
    currentDurationMs,
    nextDurationMs,
    currentLyrics,
    nextLyrics,
    currentIsPreview = false,
    nextIsPreview = false,
    isSameTrack = false,
    preferredDurationSec = 0
  } = input;

  if (isSameTrack) {
    return { enabled: false, crossfadeMs: 0, triggerRemainingMs: 0 };
  }
  if (!Number.isFinite(currentDurationMs) || currentDurationMs < MIN_TRACK_DURATION_FOR_AUTO_MS) {
    return { enabled: false, crossfadeMs: 0, triggerRemainingMs: 0 };
  }
  if (Number.isFinite(nextDurationMs) && nextDurationMs > 0 && nextDurationMs < MIN_TRACK_DURATION_FOR_AUTO_MS) {
    return { enabled: false, crossfadeMs: 0, triggerRemainingMs: 0 };
  }

  if (currentIsPreview || nextIsPreview) {
    if (currentDurationMs < 25_000) {
      return { enabled: false, crossfadeMs: 0, triggerRemainingMs: 0 };
    }
    return {
      enabled: true,
      crossfadeMs: PREVIEW_AUTO_TRANSITION_MS,
      triggerRemainingMs: PREVIEW_AUTO_TRANSITION_MS + TRANSITION_TRIGGER_LOOKAHEAD_MS
    };
  }

  const shorterMs =
    Number.isFinite(nextDurationMs) && nextDurationMs > 0
      ? Math.min(currentDurationMs, nextDurationMs)
      : currentDurationMs;

  // 用户手动指定固定过渡秒数时，按指定时长交叉混音并按曲目较短时长做安全钳制
  if (preferredDurationSec > 0) {
    const desiredMs = preferredDurationSec * 1_000;
    const maxSafeMs = Math.floor(shorterMs * 0.28);
    const crossfadeMs = Math.min(desiredMs, maxSafeMs);
    if (crossfadeMs < 1_000) {
      return { enabled: false, crossfadeMs: 0, triggerRemainingMs: 0 };
    }
    return {
      enabled: true,
      crossfadeMs,
      triggerRemainingMs: crossfadeMs + TRANSITION_TRIGGER_LOOKAHEAD_MS
    };
  }

  let crossfadeMs = DEFAULT_AUTO_TRANSITION_MS;

  const currentBounds = extractVocalBounds(currentLyrics, currentDurationMs);
  if (currentBounds.lastVocalMs !== null) {
    const outroMs = currentDurationMs - currentBounds.lastVocalMs;
    if (outroMs >= 10_000) {
      crossfadeMs = Math.min(7_400, Math.max(DEFAULT_AUTO_TRANSITION_MS, Math.round(outroMs * 0.54)));
    } else if (outroMs < 4_500) {
      crossfadeMs = Math.max(2_200, Math.min(3_400, Math.round(outroMs + 600)));
    }
  }

  const nextBounds = extractVocalBounds(nextLyrics, nextDurationMs);
  if (nextBounds.firstVocalMs !== null) {
    if (nextBounds.firstVocalMs >= 8_000) {
      crossfadeMs = Math.min(MAX_AUTO_TRANSITION_MS, crossfadeMs + 1_100);
    } else if (nextBounds.firstVocalMs < 2_500) {
      crossfadeMs = Math.min(crossfadeMs, 3_200);
    }
  }

  const maxByDuration = Math.floor(shorterMs * 0.18);
  crossfadeMs = Math.min(MAX_AUTO_TRANSITION_MS, Math.min(maxByDuration, Math.max(MIN_AUTO_TRANSITION_MS, crossfadeMs)));

  if (crossfadeMs < MIN_AUTO_TRANSITION_MS) {
    return { enabled: false, crossfadeMs: 0, triggerRemainingMs: 0 };
  }

  return {
    enabled: true,
    crossfadeMs,
    triggerRemainingMs: crossfadeMs + TRANSITION_TRIGGER_LOOKAHEAD_MS
  };
}
