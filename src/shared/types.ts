export type ProviderId = 'netease' | 'qishui';
export type PlayMode = 'list' | 'shuffle' | 'repeat-one';
export type ThemeMode = 'dark' | 'light';

export interface UnifiedTrack {
  uid: string;
  id: string;
  provider: ProviderId;
  title: string;
  artists: string[];
  album: string;
  coverUrl: string;
  durationMs: number;
  isPreviewOnly?: boolean;
  playable: boolean;
}

export interface UnifiedPlaylist {
  uid: string;
  id: string;
  provider: ProviderId;
  name: string;
  description: string;
  coverUrl: string;
  trackCount: number;
  isLiked?: boolean;
}

export interface LyricLine {
  timeMs: number;
  text: string;
  translation?: string;
}

export interface StreamResolution {
  streamUrl: string;
  isPreviewOnly: boolean;
  previewStartMs?: number;
  previewEndMs?: number;
  bitrate?: number;
  expiresAt: number;
}

export interface AuthStatus {
  provider: ProviderId;
  loggedIn: boolean;
  expired?: boolean;
  nickname?: string;
  avatarUrl?: string;
  vipLabel?: string;
}

export type ProviderErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_EXPIRED'
  | 'VIP_PREVIEW_ONLY'
  | 'UNAVAILABLE_TRACK'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'INVALID_SHARE_URL'
  | 'UNKNOWN_ERROR';

export interface AppError {
  code: ProviderErrorCode;
  message: string;
  provider?: ProviderId;
}

export interface AppResult<T> {
  ok: boolean;
  data?: T;
  error?: AppError;
}

export interface QrLoginSession {
  key: string;
  qrImageDataUrl: string;
}

export interface QrLoginPollResult {
  status: 'expired' | 'waiting' | 'scanned' | 'confirmed';
  authStatus?: AuthStatus;
}

export interface ShareResolveResult {
  provider: ProviderId;
  track?: UnifiedTrack;
  playlist?: UnifiedPlaylist;
}

export interface PersistedPlayerState {
  queue: UnifiedTrack[];
  currentIndex: number;
  playMode: PlayMode;
  volume: number;
  theme: ThemeMode;
}
