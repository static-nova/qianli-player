import type { ProviderCapabilities } from '@shared/providers';
import type {
  AlbumDetailData,
  ArtistDetailData,
  AudioQuality,
  AuthStatus,
  CloudTracksPage,
  HomeDiscoverData,
  HotSearchItem,
  LyricLine,
  OnlineProviderId,
  ProviderErrorCode,
  ProviderId,
  QrLoginPollResult,
  QrLoginSession,
  RecentTrackEntry,
  SearchPageResult,
  SearchSuggestResult,
  SearchType,
  ShareResolveResult,
  ToplistItem,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';

export interface RawStreamResult {
  url: string;
  fallbackUrls?: string[];
  ttlMs?: number;
  format?: string;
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
  readonly capabilities: ProviderCapabilities;
  getSessionRevision?(): number;
  getAuthStatus(): Promise<AuthStatus>;
  logout(): Promise<AuthStatus>;
  setManualCookie(cookie: string): Promise<AuthStatus>;
  searchTracks(keyword: string, limit?: number, offset?: number): Promise<UnifiedTrack[]>;
  resolveRawStream(trackId: string, quality?: AudioQuality, signal?: AbortSignal): Promise<RawStreamResult>;
  getLyrics(trackId: string): Promise<LyricLine[]>;

  startQrLogin?(variant?: string): Promise<QrLoginSession>;
  pollQrLogin?(key: string): Promise<QrLoginPollResult>;
  cancelPendingLogin?(key?: string): boolean;
  getUserPlaylists?(): Promise<UnifiedPlaylist[]>;
  getPlaylistTracks?(playlistId: string, limit?: number, offset?: number, reportTotal?: (total: number, nextOffset?: number) => void): Promise<UnifiedTrack[]>;
  getLikedTrackIds?(): Promise<string[]>;
  toggleLikeTrack?(trackId: string, liked: boolean): Promise<boolean>;
  addTrackToPlaylist?(playlistId: string, trackId: string): Promise<boolean>;
  createPlaylist?(name: string, privacy?: boolean): Promise<UnifiedPlaylist>;
  renamePlaylist?(playlistId: string, name: string): Promise<boolean>;
  deletePlaylist?(playlistId: string): Promise<boolean>;
  removeTrackFromPlaylist?(playlistId: string, trackId: string): Promise<boolean>;
  toggleSubscribePlaylist?(playlistId: string, subscribe: boolean): Promise<boolean>;

  searchComposite?(keyword: string, type: SearchType, limit?: number, offset?: number): Promise<SearchPageResult>;
  getSearchSuggestions?(keyword: string): Promise<SearchSuggestResult>;
  getHotSearches?(): Promise<HotSearchItem[]>;
  resolveShare?(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult>;
  getHomeDiscover?(): Promise<HomeDiscoverData>;
  getArtistDetail?(artistId: string): Promise<ArtistDetailData>;
  getAlbumDetail?(albumId: string): Promise<AlbumDetailData>;
  getToplists?(): Promise<ToplistItem[]>;
  getPersonalFm?(): Promise<UnifiedTrack[]>;
  trashPersonalFm?(trackId: string): Promise<boolean>;
  getUserCloud?(limit?: number, offset?: number): Promise<CloudTracksPage>;
  getRecentPlayed?(limit?: number): Promise<RecentTrackEntry[]>;
  scrobbleTrack?(trackId: string, sourceId: string, timeSec: number): Promise<boolean>;
}
