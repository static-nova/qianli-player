import type { EqPresetId } from './types';

export const EQ_BAND_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_BAND_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'] as const;

export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;

export const PLAYBACK_RATE_MIN = 0.5;
export const PLAYBACK_RATE_MAX = 2.0;
export const PLAYBACK_RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export const EQ_PRESETS: ReadonlyArray<{
  id: EqPresetId;
  label: string;
  bands: readonly number[];
}> = [
  { id: 'flat', label: '原声', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'pop', label: '流行', bands: [-1.5, 1.5, 3, 2, 0.5, -0.5, 1.5, 2.5, 2, 1] },
  { id: 'rock', label: '摇滚', bands: [4, 3, 1.5, -1, -2, 0.5, 2.5, 3.5, 4, 3.5] },
  { id: 'vocal', label: '人声', bands: [-2, -1.5, 0, 2, 3.5, 4, 3, 1.5, 0, -1] },
  { id: 'bass', label: '重低音', bands: [6, 5, 3.5, 1.5, 0, 0, 0, 0.5, 1, 1] },
  { id: 'classical', label: '古典', bands: [3.5, 2.5, 1.5, 0, -0.5, -0.5, 1, 2.5, 3.5, 4] }
];

const VALID_EQ_PRESETS = new Set<EqPresetId>([
  'flat',
  'pop',
  'rock',
  'vocal',
  'bass',
  'classical',
  'custom'
]);

/** 清洗 10 段均衡器增益数组：固定长度 10，每项钳制 [-12, 12] 并保留 1 位小数。 */
export function sanitizeEqBands(raw: unknown): number[] {
  const result = new Array<number>(EQ_BAND_FREQUENCIES.length).fill(0);
  if (!Array.isArray(raw)) return result;

  for (let i = 0; i < EQ_BAND_FREQUENCIES.length; i++) {
    const val = raw[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      result[i] = 0;
      continue;
    }
    const clamped = Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, val));
    const rounded = Math.round(clamped * 10) / 10;
    result[i] = rounded === 0 ? 0 : rounded;
  }
  return result;
}

/** 清洗均衡器预设 ID，非法值回退为 flat。 */
export function sanitizeEqPreset(raw: unknown): EqPresetId {
  return typeof raw === 'string' && VALID_EQ_PRESETS.has(raw as EqPresetId)
    ? (raw as EqPresetId)
    : 'flat';
}

/** 清洗播放倍速：钳制在 [0.5, 2.0]，非有限数值回退为 1。 */
export function sanitizePlaybackRate(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 1;
  }
  const clamped = Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, raw));
  return Math.round(clamped * 100) / 100;
}

/** 获取指定预设的 10 段增益拷贝，未知或 custom 时返回全 0。 */
export function getEqPresetBands(preset: EqPresetId): number[] {
  const found = EQ_PRESETS.find((item) => item.id === preset);
  return found ? [...found.bands] : new Array<number>(EQ_BAND_FREQUENCIES.length).fill(0);
}
