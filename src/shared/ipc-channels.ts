import type {
  AlbumDetailData,
  AppDiagnosticsInfo,
  AppResult,
  ArtistDetailData,
  AudioCacheStats,
  AudioQuality,
  AuthStatus,
  CloudTracksPage,
  DesktopLyricsBounds,
  DesktopLyricsCommand,
  DesktopLyricsPayload,
  DesktopLyricsResizeEdge,
  DesktopLyricsSettingsPatch,
  HomeDiscoverData,
  HotSearchItem,
  InitialWindowAppearance,
  LocalLibrarySnapshot,
  LyricLine,
  OnlineProviderId,
  PersistedPlayerMetaState,
  PersistedPlayerState,
  ProviderId,
  QrLoginPollResult,
  QrLoginSession,
  RecentTrackEntry,
  SearchPageResult,
  SearchSuggestResult,
  SearchType,
  ShareResolveResult,
  StateSaveMetaResult,
  StreamResolution,
  SystemSettingsPayload,
  SystemSettingsResult,
  ThemeMode,
  ToplistItem,
  UnifiedPlaylist,
  UnifiedTrack,
  UpdateCheckResult,
  UpdateDownloadProgress,
  WindowStateSnapshot
} from './types';

export const IPC_CHANNELS = {
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  SLEEP_QUIT: 'sleep:quit',
  WINDOW_CLOSE: 'window:close',
  WINDOW_GET_STATE: 'window:get-state',
  THEME_SET: 'theme:set',
  SETTINGS_APPLY_SYSTEM: 'settings:apply-system',

  AUTH_GET_ALL: 'auth:get-all',
  AUTH_QR_START: 'auth:qr-start',
  AUTH_QR_POLL: 'auth:qr-poll',
  AUTH_QR_CANCEL: 'auth:qr-cancel',
  AUTH_NETEASE_QR_START: 'auth:netease-qr-start',
  AUTH_NETEASE_QR_POLL: 'auth:netease-qr-poll',
  AUTH_NETEASE_QR_CANCEL: 'auth:netease-qr-cancel',
  AUTH_SET_COOKIE: 'auth:set-cookie',
  AUTH_LOGOUT: 'auth:logout',

  LIBRARY_GET_PLAYLISTS: 'library:get-playlists',
  LIBRARY_GET_PLAYLIST_TRACKS: 'library:get-playlist-tracks',
  LIBRARY_GET_LIKED_IDS: 'library:get-liked-ids',
  LIBRARY_TOGGLE_LIKE: 'library:toggle-like',
  LIBRARY_ADD_TO_PLAYLIST: 'library:add-to-playlist',
  LIBRARY_CREATE_PLAYLIST: 'library:create-playlist',
  LIBRARY_RENAME_PLAYLIST: 'library:rename-playlist',
  LIBRARY_DELETE_PLAYLIST: 'library:delete-playlist',
  LIBRARY_REMOVE_FROM_PLAYLIST: 'library:remove-from-playlist',
  LIBRARY_SUBSCRIBE_PLAYLIST: 'library:subscribe-playlist',
  DISCOVER_GET_HOME: 'discover:get-home',
  SEARCH_TRACKS: 'search:tracks',
  SEARCH_COMPOSITE: 'search:composite',
  SEARCH_SUGGEST: 'search:suggest',
  SEARCH_HOT: 'search:hot',
  SHARE_RESOLVE: 'share:resolve',

  ARTIST_GET_DETAIL: 'artist:get-detail',
  ALBUM_GET_DETAIL: 'album:get-detail',
  DISCOVER_GET_TOPLISTS: 'discover:get-toplists',
  FM_GET_NEXT: 'fm:get-next',
  FM_TRASH: 'fm:trash',
  CLOUD_GET_TRACKS: 'cloud:get-tracks',
  RECENT_GET_SONGS: 'recent:get-songs',
  TRACK_SCROBBLE: 'track:scrobble',

  TRACK_GET_STREAM: 'track:get-stream',
  TRACK_GET_LYRICS: 'track:get-lyrics',

  LOCAL_PICK_FOLDER: 'local:pick-folder',
  LOCAL_GET_LIBRARY: 'local:get-library',
  LOCAL_REVEAL: 'local:reveal',
  LOCAL_RESCAN: 'local:rescan',
  LOCAL_REMOVE_FOLDER: 'local:remove-folder',

  SYSTEM_GET_DIAGNOSTICS: 'system:get-diagnostics',
  SYSTEM_OPEN_LOGS_FOLDER: 'system:open-logs-folder',
  SYSTEM_CHECK_UPDATES: 'system:check-updates',
  SYSTEM_INSTALL_UPDATE: 'system:install-update',

  STATE_LOAD: 'state:load',
  STATE_SAVE: 'state:save',
  STATE_SAVE_SYNC: 'state:save-sync',
  STATE_SAVE_META: 'state:save-meta',
  STATE_SAVE_META_SYNC: 'state:save-meta-sync',
  TRAY_UPDATE_STATE: 'tray:update-state',
  TRAY_MENU_COMMAND: 'tray-menu:command',

  CACHE_GET_STATS: 'cache:get-stats',
  CACHE_CLEAR: 'cache:clear',
  CACHE_SET_MAX_MB: 'cache:set-max-mb',

  DESKTOP_LYRICS_SET_OPEN: 'desktop-lyrics:set-open',
  DESKTOP_LYRICS_SET_LOCKED: 'desktop-lyrics:set-locked',
  DESKTOP_LYRICS_PUSH_STATE: 'desktop-lyrics:push-state',
  DESKTOP_LYRICS_COMMAND: 'desktop-lyrics:command',
  DESKTOP_LYRICS_MOVE_BY: 'desktop-lyrics:move-by',
  DESKTOP_LYRICS_RESIZE_BY: 'desktop-lyrics:resize-by',
  DESKTOP_LYRICS_RESET_BOUNDS: 'desktop-lyrics:reset-bounds',

  EVENT_MEDIA_ACTION: 'event:media-action',
  EVENT_MEDIA_SEEK: 'event:media-seek',
  EVENT_AUTH_UPDATED: 'event:auth-updated',
  EVENT_SYSTEM_THEME_UPDATED: 'event:system-theme-updated',
  EVENT_NAVIGATE: 'event:navigate',
  EVENT_WINDOW_STATE: 'event:window-state',
  EVENT_DESKTOP_LYRICS_STATE: 'event:desktop-lyrics-state',
  EVENT_DESKTOP_LYRICS_SETTINGS: 'event:desktop-lyrics-settings',
  EVENT_TRAY_MENU_STATE: 'event:tray-menu-state',
  EVENT_UPDATE_PROGRESS: 'event:update-progress'
} as const;

export type MediaAction = 'play-pause' | 'next' | 'prev' | 'toggle-like';

export type TrayPlaybackState = {
  title: string;
  artist: string;
  isPlaying: boolean;
  isLiked: boolean;
  canLike?: boolean;
  coverUrl?: string;
  ambientColors?: [string, string];
  playbackRate?: number;
  currentTimeMs?: number;
  durationMs?: number;
  canSeek?: boolean;
  updatedAt?: number;
} | null;

export interface TrayMenuState extends InitialWindowAppearance {
  visible?: boolean;
  openSeq?: number;
}

export type TrayMenuCommand =
  | { type: 'ready' }
  | { type: 'load-failed' }
  | { type: 'play-pause' }
  | { type: 'prev' }
  | { type: 'next' }
  | { type: 'toggle-like' }
  | { type: 'seek'; timeMs: number }
  | { type: 'toggle-desktop-lyrics' }
  | { type: 'toggle-desktop-lyrics-lock' }
  | { type: 'show-main-window' }
  | { type: 'quit-app' }
  | { type: 'close-menu' };

export interface QianliAPI {
  readonly localCoverPort?: number;
  initialAppearance?: InitialWindowAppearance;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  quitAfterSleep?(): Promise<void>;
  closeWindow(): Promise<void>;
  getWindowState?(): Promise<WindowStateSnapshot>;
  setTheme(theme: ThemeMode): Promise<void>;
  applySystemSettings(payload: SystemSettingsPayload): Promise<AppResult<SystemSettingsResult>>;

  getAllAuthStatus(): Promise<AppResult<Record<OnlineProviderId, AuthStatus>>>;
  startQrLogin(provider: OnlineProviderId, variant?: string): Promise<AppResult<QrLoginSession>>;
  pollQrLogin(provider: OnlineProviderId, key: string): Promise<AppResult<QrLoginPollResult>>;
  cancelQrLogin(provider: OnlineProviderId, key?: string): Promise<AppResult<boolean>>;
  startNeteaseQrLogin(): Promise<AppResult<QrLoginSession>>;
  pollNeteaseQrLogin(key: string): Promise<AppResult<QrLoginPollResult>>;
  cancelNeteaseQrLogin?(key?: string): Promise<AppResult<boolean>>;
  setManualCookie(provider: OnlineProviderId, cookie: string): Promise<AppResult<AuthStatus>>;
  logout(provider: OnlineProviderId): Promise<AppResult<AuthStatus>>;

  getPlaylists(provider: OnlineProviderId): Promise<AppResult<UnifiedPlaylist[]>>;
  getPlaylistTracks(provider: OnlineProviderId, playlistId: string, limit?: number, offset?: number): Promise<AppResult<UnifiedTrack[]> & { total?: number; nextOffset?: number }>;
  getLikedTrackIds(provider: OnlineProviderId): Promise<AppResult<string[]>>;
  toggleLikeTrack(provider: OnlineProviderId, trackId: string, liked: boolean): Promise<AppResult<boolean>>;
  addTrackToPlaylist(provider: OnlineProviderId, playlistId: string, trackId: string): Promise<AppResult<boolean>>;
  createPlaylist?(name: string, privacy?: boolean, provider?: OnlineProviderId): Promise<AppResult<UnifiedPlaylist>>;
  renamePlaylist?(playlistId: string, name: string, provider?: OnlineProviderId): Promise<AppResult<boolean>>;
  deletePlaylist?(playlistId: string, provider?: OnlineProviderId): Promise<AppResult<boolean>>;
  removeTrackFromPlaylist?(playlistId: string, trackId: string, provider?: OnlineProviderId): Promise<AppResult<boolean>>;
  toggleSubscribePlaylist?(playlistId: string, subscribe: boolean, provider?: OnlineProviderId): Promise<AppResult<boolean>>;
  getHomeDiscover(provider?: OnlineProviderId): Promise<AppResult<HomeDiscoverData>>;
  searchTracks(keyword: string, provider: OnlineProviderId | 'all', limit?: number): Promise<AppResult<UnifiedTrack[]> & { failedProviders?: OnlineProviderId[] }>;
  searchComposite(
    keyword: string,
    type: SearchType,
    limit?: number,
    offset?: number,
    provider?: OnlineProviderId
  ): Promise<AppResult<SearchPageResult>>;
  getSearchSuggestions(keyword: string, provider?: OnlineProviderId): Promise<AppResult<SearchSuggestResult>>;
  getHotSearches(provider?: OnlineProviderId): Promise<AppResult<HotSearchItem[]>>;
  resolveShareUrl(url: string): Promise<AppResult<ShareResolveResult>>;

  getArtistDetail(artistId: string, provider?: OnlineProviderId): Promise<AppResult<ArtistDetailData>>;
  getAlbumDetail(albumId: string, provider?: OnlineProviderId): Promise<AppResult<AlbumDetailData>>;
  getToplists(provider?: OnlineProviderId): Promise<AppResult<ToplistItem[]>>;
  getPersonalFm(provider?: OnlineProviderId): Promise<AppResult<UnifiedTrack[]>>;
  trashPersonalFm(trackId: string, provider?: OnlineProviderId): Promise<AppResult<boolean>>;
  getUserCloud(limit?: number, offset?: number, provider?: OnlineProviderId): Promise<AppResult<CloudTracksPage>>;
  getRecentPlayed(limit?: number, provider?: OnlineProviderId): Promise<AppResult<RecentTrackEntry[]>>;
  scrobbleTrack(trackId: string, sourceId: string, timeSec: number, provider?: OnlineProviderId): Promise<AppResult<boolean>>;

  getTrackStream(
    provider: ProviderId,
    trackId: string,
    quality?: AudioQuality,
    options?: { bypassCache?: boolean; preload?: boolean }
  ): Promise<AppResult<StreamResolution>>;
  getTrackLyrics(provider: ProviderId, trackId: string): Promise<AppResult<LyricLine[]>>;

  loadState(): Promise<AppResult<PersistedPlayerState | null>>;
  saveState(state: PersistedPlayerState, queueVersion?: number): Promise<AppResult<void>>;
  saveStateSync?(state: PersistedPlayerState, queueVersion?: number): boolean;
  saveStateMeta?(meta: PersistedPlayerMetaState): Promise<AppResult<StateSaveMetaResult>>;
  saveStateMetaSync?(meta: PersistedPlayerMetaState): StateSaveMetaResult;
  updateTrayPlaybackState?(payload: TrayPlaybackState): void;
  onTrayMenuState?(cb: (state: TrayMenuState) => void): () => void;
  sendTrayMenuCommand?(cmd: TrayMenuCommand): void;

  onMediaAction(cb: (action: MediaAction) => void): () => void;
  onMediaSeek?(cb: (timeMs: number) => void): () => void;
  onAuthUpdated(cb: (status: AuthStatus) => void): () => void;
  onSystemThemeUpdated: (cb: (theme: ThemeMode) => void) => () => void;
  onNavigate?: (cb: (direction: 'back' | 'forward') => void) => () => void;
  onWindowStateChanged?: (cb: (state: WindowStateSnapshot) => void) => () => void;

  setDesktopLyricsOpen?(open: boolean): Promise<AppResult<boolean>>;
  setDesktopLyricsLocked?(locked: boolean): Promise<AppResult<boolean>>;
  pushDesktopLyricsState?(payload: DesktopLyricsPayload): void;
  onDesktopLyricsState?(cb: (payload: DesktopLyricsPayload) => void): () => void;
  sendDesktopLyricsCommand?(cmd: DesktopLyricsCommand): void;
  moveDesktopLyricsBy?(dx: number, dy: number): void;
  resizeDesktopLyricsBy?(edge: DesktopLyricsResizeEdge, dx: number, dy: number): void;
  resetDesktopLyricsBounds?(): Promise<AppResult<DesktopLyricsBounds>>;
  onDesktopLyricsSettingsChanged?(cb: (patch: DesktopLyricsSettingsPatch) => void): () => void;

  getCacheStats?(): Promise<AppResult<AudioCacheStats>>;
  clearAudioCache?(): Promise<AppResult<boolean>>;
  setAudioCacheMaxMb?(maxMb: number): Promise<AppResult<AudioCacheStats>>;

  pickLocalMusicFolder?(): Promise<AppResult<LocalLibrarySnapshot | null>>;
  getLocalLibrary?(): Promise<AppResult<LocalLibrarySnapshot>>;
  revealLocalTrack?(id: string): Promise<AppResult<boolean>>;
  rescanLocalLibrary?(): Promise<AppResult<LocalLibrarySnapshot>>;
  removeLocalFolder?(folderPath: string): Promise<AppResult<LocalLibrarySnapshot>>;

  getDiagnosticsInfo?(): Promise<AppResult<AppDiagnosticsInfo>>;
  openLogsFolder?(): Promise<AppResult<boolean>>;
  checkForUpdates?(): Promise<AppResult<UpdateCheckResult>>;
  downloadAndInstallUpdate?(): Promise<AppResult<boolean>>;
  onUpdateProgress?(cb: (progress: UpdateDownloadProgress) => void): () => void;
}
