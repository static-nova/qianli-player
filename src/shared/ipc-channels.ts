import type {
  AppResult,
  AuthStatus,
  LyricLine,
  PersistedPlayerState,
  ProviderId,
  QrLoginPollResult,
  QrLoginSession,
  ShareResolveResult,
  StreamResolution,
  ThemeMode,
  UnifiedPlaylist,
  UnifiedTrack
} from './types';

export const IPC_CHANNELS = {
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  WINDOW_CLOSE: 'window:close',
  THEME_SET: 'theme:set',

  AUTH_GET_ALL: 'auth:get-all',
  AUTH_NETEASE_QR_START: 'auth:netease-qr-start',
  AUTH_NETEASE_QR_POLL: 'auth:netease-qr-poll',
  AUTH_QISHUI_OPEN_LOGIN: 'auth:qishui-open-login',
  AUTH_SET_COOKIE: 'auth:set-cookie',
  AUTH_LOGOUT: 'auth:logout',

  LIBRARY_GET_PLAYLISTS: 'library:get-playlists',
  LIBRARY_GET_PLAYLIST_TRACKS: 'library:get-playlist-tracks',
  SEARCH_TRACKS: 'search:tracks',
  SHARE_RESOLVE: 'share:resolve',

  TRACK_GET_STREAM: 'track:get-stream',
  TRACK_GET_LYRICS: 'track:get-lyrics',

  STATE_LOAD: 'state:load',
  STATE_SAVE: 'state:save',

  EVENT_MEDIA_ACTION: 'event:media-action',
  EVENT_AUTH_UPDATED: 'event:auth-updated'
} as const;

export type MediaAction = 'play-pause' | 'next' | 'prev';

export interface QianliAPI {
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  setTheme(theme: ThemeMode): Promise<void>;

  getAllAuthStatus(): Promise<AppResult<Record<ProviderId, AuthStatus>>>;
  startNeteaseQrLogin(): Promise<AppResult<QrLoginSession>>;
  pollNeteaseQrLogin(key: string): Promise<AppResult<QrLoginPollResult>>;
  openQishuiLoginWindow(): Promise<AppResult<AuthStatus>>;
  setManualCookie(provider: ProviderId, cookie: string): Promise<AppResult<AuthStatus>>;
  logout(provider: ProviderId): Promise<AppResult<AuthStatus>>;

  getPlaylists(provider: ProviderId): Promise<AppResult<UnifiedPlaylist[]>>;
  getPlaylistTracks(provider: ProviderId, playlistId: string, limit?: number, offset?: number): Promise<AppResult<UnifiedTrack[]>>;
  searchTracks(keyword: string, provider: ProviderId | 'all', limit?: number): Promise<AppResult<UnifiedTrack[]>>;
  resolveShareUrl(url: string): Promise<AppResult<ShareResolveResult>>;

  getTrackStream(provider: ProviderId, trackId: string): Promise<AppResult<StreamResolution>>;
  getTrackLyrics(provider: ProviderId, trackId: string): Promise<AppResult<LyricLine[]>>;

  loadState(): Promise<AppResult<PersistedPlayerState | null>>;
  saveState(state: PersistedPlayerState): Promise<void>;

  onMediaAction(cb: (action: MediaAction) => void): () => void;
  onAuthUpdated(cb: (status: AuthStatus) => void): () => void;
}
