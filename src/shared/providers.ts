import type { AudioQuality, OnlineProviderId, ProviderId } from './types';
import { AUDIO_QUALITY_OPTIONS, QQ_QUALITIES } from './audio-quality';

export const ONLINE_PROVIDERS = ['netease', 'qq'] as const;

export interface ProviderCapabilities {
  auth: {
    qr: boolean;
    qrVariants?: readonly { id: string; label: string }[];
    manualCookie: boolean;
  };
  search: {
    track: boolean;
    playlist: boolean;
    album: boolean;
    artist: boolean;
    suggest: boolean;
    hot: boolean;
  };
  playback: {
    stream: boolean;
    qualities: readonly AudioQuality[];
    previewDetection: boolean;
  };
  lyrics: {
    lrc: boolean;
    verbatim: boolean;       // YRC / QRC 逐字
    translation: boolean;
    romanization: boolean;
  };
  library: {
    userPlaylists: boolean;
    likedList: boolean;
    toggleLike: boolean;
    addToPlaylist: boolean;
    removeFromPlaylist: boolean;
    playlistCrud: boolean;   // 新建 / 重命名 / 删除
    subscribePlaylist: boolean;
  };
  discover: {
    home: boolean;
    daily: boolean;
    toplist: boolean;
    personalFm: boolean;
    cloudDisk: boolean;
    recentPlayed: boolean;
    scrobble: boolean;
    artistDetail: boolean;
    albumDetail: boolean;
    shareUrl: boolean;
  };
}

export type CapabilityPath = {
  [K in keyof ProviderCapabilities]: {
    [F in keyof ProviderCapabilities[K]]-?: ProviderCapabilities[K][F] extends boolean
      ? `${K}.${F & string}` : never
  }[keyof ProviderCapabilities[K]]
}[keyof ProviderCapabilities];

export interface ProviderDescriptor {
  name: string;
  shortName: string;
  badgeBg: string;
  badgeText: string;
  cookiePlaceholder: string;
  idPatterns: Record<'track' | 'playlist' | 'artist' | 'album', RegExp>;
  capabilities: ProviderCapabilities;
}

const numeric = /^\d{1,24}$/;
const mid = /^[A-Za-z0-9]{1,64}$/;
export const PROVIDER_DESCRIPTORS: Record<OnlineProviderId, ProviderDescriptor> = {
  qq: {
    name: 'QQ 音乐', shortName: 'QQ',
    badgeBg: 'var(--badge-qq-bg)', badgeText: 'var(--badge-qq-text)',
    cookiePlaceholder: '粘贴包含 uin 和 qm_keyst 或 qqmusic_key 的 QQ 音乐 Cookie',
    idPatterns: { track: mid, playlist: /^(?:top)?\d{1,24}$/, artist: mid, album: mid },
    capabilities: {
      auth: { qr: true, qrVariants: [{ id: 'qq', label: 'QQ' }, { id: 'wx', label: '微信' }], manualCookie: true },
      search: { track: true, playlist: true, album: true, artist: true, suggest: true, hot: true },
      playback: { stream: true, qualities: QQ_QUALITIES, previewDetection: true },
      lyrics: { lrc: true, verbatim: true, translation: true, romanization: false },
      library: { userPlaylists: true, likedList: true, toggleLike: false, addToPlaylist: false,
        removeFromPlaylist: false, playlistCrud: false, subscribePlaylist: false },
      discover: { home: false, daily: false, toplist: true, personalFm: false, cloudDisk: false,
        recentPlayed: false, scrobble: false, artistDetail: true, albumDetail: true, shareUrl: true }
    }
  },
  netease: {
    name: '网易云音乐', shortName: '网易云',
    badgeBg: 'var(--badge-netease-bg)', badgeText: 'var(--badge-netease-text)',
    cookiePlaceholder: '粘贴包含 MUSIC_U=... 的网易云 Cookie 字符串',
    idPatterns: { track: numeric, playlist: numeric, artist: numeric, album: numeric },
    capabilities: {
      auth: { qr: true, manualCookie: true },
      search: { track: true, playlist: true, album: true, artist: true, suggest: true, hot: true },
      playback: { stream: true, qualities: AUDIO_QUALITY_OPTIONS.map(q => q.value), previewDetection: true },
      lyrics: { lrc: true, verbatim: true, translation: true, romanization: true },
      library: { userPlaylists: true, likedList: true, toggleLike: true, addToPlaylist: true,
        removeFromPlaylist: true, playlistCrud: true, subscribePlaylist: true },
      discover: { home: true, daily: true, toplist: true, personalFm: true, cloudDisk: true,
        recentPlayed: true, scrobble: true, artistDetail: true, albumDetail: true, shareUrl: true }
    }
  }
};

export const PROVIDER_META = {
  ...PROVIDER_DESCRIPTORS,
  local: { name: '本地音乐', shortName: '本地', badgeBg: 'var(--badge-local-bg)', badgeText: 'var(--badge-local-text)' }
};

export function isOnlineProviderId(value: unknown): value is OnlineProviderId {
  return ONLINE_PROVIDERS.some(id => id === value);
}

export function isProviderId(value: unknown): value is ProviderId {
  return value === 'local' || isOnlineProviderId(value);
}

export function getProviderDescriptor(id: OnlineProviderId) {
  return PROVIDER_DESCRIPTORS[id];
}

export function hasProviderCapability(id: ProviderId, path: CapabilityPath): boolean {
  if (!isOnlineProviderId(id)) return false;
  const [group, flag] = path.split('.');
  const section = PROVIDER_DESCRIPTORS[id].capabilities[group as keyof ProviderCapabilities];
  return section && Reflect.get(section, flag) === true;
}

export function getProvidersWithCapability(path: CapabilityPath): OnlineProviderId[] {
  return ONLINE_PROVIDERS.filter(id => hasProviderCapability(id, path));
}

export function createProviderRecord<T>(factory: (provider: OnlineProviderId) => T): Record<OnlineProviderId, T> {
  return Object.fromEntries(ONLINE_PROVIDERS.map(id => [id, factory(id)])) as Record<OnlineProviderId, T>;
}
