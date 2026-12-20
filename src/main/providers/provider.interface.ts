import type {
  AudioQuality,
  AuthStatus,
  LyricLine,
  OnlineProviderId,
  ProviderErrorCode,
  ProviderId,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';

export interface RawStreamResult {
  url: string;
  headers?: Record<string, string>;
  isPreviewOnly: boolean;
  previewStartMs?: number;
  previewEndMs?: number;
  bitrate?: number;
  quality?: AudioQuality;
}

export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly provider?: ProviderId
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface MusicProvider {
  readonly id: OnlineProviderId;
  getAuthStatus(): Promise<AuthStatus>;
  logout(): Promise<AuthStatus>;
  setManualCookie(cookie: string): Promise<AuthStatus>;
  getUserPlaylists(): Promise<UnifiedPlaylist[]>;
  getPlaylistTracks(playlistId: string, limit?: number, offset?: number, reportTotal?: (total: number) => void): Promise<UnifiedTrack[]>;
  getLikedTrackIds(): Promise<string[]>;
  toggleLikeTrack(trackId: string, liked: boolean): Promise<boolean>;
  addTrackToPlaylist(playlistId: string, trackId: string): Promise<boolean>;
  searchTracks(keyword: string, limit?: number, offset?: number): Promise<UnifiedTrack[]>;
  resolveShare(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult>;
  resolveRawStream(trackId: string, quality?: AudioQuality): Promise<RawStreamResult>;
  getLyrics(trackId: string): Promise<LyricLine[]>;
}
