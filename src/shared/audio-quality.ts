import type { AudioQuality, OnlineProviderId } from './types';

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

export function getAudioQualityMeta(quality: AudioQuality): AudioQualityOption {
  return AUDIO_QUALITY_OPTIONS.find((q) => q.value === quality) ?? AUDIO_QUALITY_OPTIONS[6];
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

export const QQ_QUALITIES: readonly AudioQuality[] = ['hires', 'lossless', 'exhigh', 'higher', 'standard'];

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
