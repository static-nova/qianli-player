import type { AudioQuality, OnlineProviderId, ProviderId } from './types';

export interface AudioQualityOption {
  value: AudioQuality;
  short: string;
  label: string;
  desc: string;
  premium?: boolean;
}

/** 网易云音乐全部音质档位（由高到低排列，便于浮层优先选择高品音源）。 */
export const AUDIO_QUALITY_OPTIONS: readonly AudioQualityOption[] = [
  { value: 'jymaster', short: '母带', label: '超清母带', desc: '192kHz / 24bit 录音室母带', premium: true },
  { value: 'vivid', short: '全景', label: '臻音全景声', desc: '空间声场（桌面端自动兼容高清臻音/无损）', premium: true },
  { value: 'sky', short: '环绕', label: '沉浸环绕声', desc: '5.1 声道环绕声场', premium: true },
  { value: 'jyeffect', short: '臻音', label: '高清臻音', desc: 'Spatial Audio 空间增强', premium: true },
  { value: 'hires', short: 'Hi-Res', label: 'Hi-Res 高解析', desc: '高解析度无损音频', premium: true },
  { value: 'lossless', short: 'SQ', label: '无损音质', desc: 'FLAC · CD 级无损细节' },
  { value: 'exhigh', short: 'HQ', label: '极高音质', desc: '320 kbps · 均衡清晰' },
  { value: 'higher', short: '较高', label: '较高音质', desc: '192 kbps · 兼顾流量与听感' },
  { value: 'standard', short: '标准', label: '标准音质', desc: '128 kbps · 流畅省流' }
];

const QUALITY_SET = new Set<string>(AUDIO_QUALITY_OPTIONS.map((q) => q.value));

export function parseAudioQuality(raw: unknown): AudioQuality | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  return QUALITY_SET.has(normalized) ? (normalized as AudioQuality) : undefined;
}

export function getAudioQualityMeta(quality: AudioQuality, provider?: ProviderId): AudioQualityOption {
  const base = AUDIO_QUALITY_OPTIONS.find((q) => q.value === quality) ?? AUDIO_QUALITY_OPTIONS[6];
  return provider === 'qq' ? getProviderQualityMeta(provider, quality) : base;
}

export function resolveQualityPreferences(raw: unknown, legacy?: unknown): Record<OnlineProviderId, AudioQuality> {
  const fallback = parseAudioQuality(legacy) ?? 'exhigh';
  const prefs = sanitizeProviderQualities(raw);
  return { netease: prefs.netease ?? fallback, qq: prefs.qq ?? clampQualityForProvider('qq', fallback) };
}

const NETEASE_FALLBACK_ORDER: Record<AudioQuality, readonly AudioQuality[]> = {
  jymaster: ['jymaster', 'hires', 'lossless', 'exhigh', 'standard'],
  // Chromium/Electron 原生 <audio> 不支持 Audio Vivid (av3a) 解码，直接回退至可播高品空间/无损流
  vivid: ['jyeffect', 'lossless', 'exhigh', 'standard'],
  sky: ['sky', 'jyeffect', 'lossless', 'exhigh', 'standard'],
  jyeffect: ['jyeffect', 'lossless', 'exhigh', 'standard'],
  hires: ['hires', 'lossless', 'exhigh', 'standard'],
  lossless: ['lossless', 'exhigh', 'standard'],
  exhigh: ['exhigh', 'standard'],
  higher: ['higher', 'standard'],
  standard: ['standard']
};

const NEXT_COMPATIBLE_FALLBACK: Record<AudioQuality, AudioQuality | null> = {
  jymaster: 'hires',
  vivid: 'lossless',
  sky: 'lossless',
  jyeffect: 'lossless',
  hires: 'lossless',
  lossless: 'exhigh',
  exhigh: 'standard',
  higher: 'standard',
  standard: null
};

export function getNeteaseQualityFallbackOrder(quality: AudioQuality): readonly AudioQuality[] {
  return NETEASE_FALLBACK_ORDER[quality] ?? NETEASE_FALLBACK_ORDER.exhigh;
}

export const QQ_QUALITY_OPTIONS: readonly AudioQualityOption[] = [
  { value: 'hires', short: 'Hi-Res', label: 'Hi-Res 品质', desc: '高解析度无损音频', premium: true },
  { value: 'lossless', short: 'SQ', label: 'SQ 无损', desc: 'FLAC · CD 级无损细节', premium: true },
  { value: 'exhigh', short: 'HQ', label: 'HQ 高品质', desc: '320 kbps · 均衡清晰' },
  { value: 'higher', short: '标准', label: '标准 MP3 (128k)', desc: '128 kbps · MP3' },
  { value: 'standard', short: '流畅', label: '流畅 M4A (96k)', desc: '96 kbps · M4A' }
];

export const QQ_QUALITIES: readonly AudioQuality[] = ['hires', 'lossless', 'exhigh', 'higher', 'standard'];

export function getProviderQualityOptions(provider: OnlineProviderId): readonly AudioQualityOption[] {
  return provider === 'qq' ? QQ_QUALITY_OPTIONS : AUDIO_QUALITY_OPTIONS;
}

export function clampQualityForProvider(provider: OnlineProviderId, quality: AudioQuality): AudioQuality {
  if (provider !== 'qq') return quality;
  return QQ_QUALITIES.includes(quality) ? quality : 'hires';
}

export function getProviderQualityMeta(provider: OnlineProviderId, quality: AudioQuality): AudioQualityOption {
  const options = getProviderQualityOptions(provider);
  const effective = clampQualityForProvider(provider, quality);
  return options.find((q) => q.value === effective) ?? options[0];
}

/** 清洗按平台保存的音质偏好（显式白名单校验，避免与 providers.ts 形成循环依赖）。 */
export function sanitizeProviderQualities(raw: unknown): Partial<Record<OnlineProviderId, AudioQuality>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Partial<Record<OnlineProviderId, AudioQuality>> = {};
  for (const key of ['netease', 'qq'] as const) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const parsed = parseAudioQuality((raw as Record<string, unknown>)[key]);
    if (parsed) {
      result[key] = clampQualityForProvider(key, parsed);
    }
  }
  return result;
}

export function getQualityFallbackOrder(provider: OnlineProviderId, quality: AudioQuality): readonly AudioQuality[] {
  if (provider === 'qq') return QQ_QUALITIES.slice(Math.max(0, QQ_QUALITIES.indexOf(quality)));
  return getNeteaseQualityFallbackOrder(quality);
}

export function getNextCompatibleFallbackQuality(provider: OnlineProviderId, quality: AudioQuality): AudioQuality | null;
export function getNextCompatibleFallbackQuality(quality: AudioQuality): AudioQuality | null;
export function getNextCompatibleFallbackQuality(first: OnlineProviderId | AudioQuality, second?: AudioQuality): AudioQuality | null {
  if (first === 'qq' && second) {
    const order = getQualityFallbackOrder(first, second);
    return order[0] === second ? order[1] ?? null : order[0];
  }
  const quality = second ?? first as AudioQuality;
  return NEXT_COMPATIBLE_FALLBACK[quality] ?? null;
}

export function getNeteaseFallbackBitrates(quality: AudioQuality): readonly number[] {
  if (quality === 'standard') return [128000];
  if (quality === 'higher') return [192000, 128000];
  if (quality === 'exhigh') return [320000, 128000];
  return [999000, 320000, 128000];
}
