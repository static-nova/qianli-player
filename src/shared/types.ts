export type OnlineProviderId = (typeof import('./providers').ONLINE_PROVIDERS)[number];
export type ProviderId = OnlineProviderId | 'local';
export type PlayMode = 'list' | 'shuffle' | 'repeat-one';
export type ThemeMode = 'dark' | 'light';
export type ThemePreference = 'dark' | 'light' | 'system';
export const WINDOW_MATERIALS = ['acrylic', 'aurora', 'sunset', 'satin'] as const;
export type WindowMaterial = (typeof WINDOW_MATERIALS)[number];

export function isWindowMaterial(value: unknown): value is WindowMaterial {
  return WINDOW_MATERIALS.some((material) => material === value);
}
export type CloseAction = 'tray' | 'quit';
export type LyricFontSize = 'sm' | 'md' | 'lg';
export type LyricAlign = 'left' | 'center';
export type SmartTransitionDuration = 0 | 3 | 5 | 8 | 12;
export type EqPresetId = 'flat' | 'pop' | 'rock' | 'vocal' | 'bass' | 'classical' | 'custom';

export interface AudioCacheStats {
  bytes: number;
  files: number;
  maxBytes: number;
}

export interface UpdateCheckResult {
  status: 'available' | 'up-to-date' | 'unsupported' | 'error';
  currentVersion: string;
  latestVersion?: string;
  releaseNotes?: string;
  message?: string;
}

export interface UpdateDownloadProgress {
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
}

export interface AppDiagnosticsInfo {
  version: string;
  electronVersion: string;
  platform: string;
  logDir: string;
  isPackaged: boolean;
}

export type WindowTransitionPhase =
  | 'idle'
  | 'enter'
  | 'restore'
  | 'restore-native'
  | 'hide'
  | 'minimize'
  | 'minimized'
  | 'hidden'
  | 'close'
  | 'maximize'
  | 'unmaximize';

export interface WindowStateSnapshot {
  isMaximized: boolean;
  isFocused: boolean;
  isMinimized: boolean;
  isVisible: boolean;
  transition?: WindowTransitionPhase;
}

export interface InitialWindowAppearance {
  theme: ThemeMode;
  windowMaterial: WindowMaterial;
}

export interface AppSettings {
  activeProvider: OnlineProviderId;
  themePreference: ThemePreference;
  windowMaterial: WindowMaterial;
  ambientGlow: boolean;
  closeAction: CloseAction;
  launchAtLogin: boolean;
  startMinimizedToTray: boolean;
  globalMediaShortcuts: boolean;
  audioFade: boolean;
  smartTransition: boolean;
  smartTransitionDuration: SmartTransitionDuration;
  skipPreviewTracks: boolean;
  rememberProgress: boolean;
  autoPlayOnStartup: boolean;
  lyricShowTranslation: boolean;
  lyricShowRomanization: boolean;
  lyricFontSize: LyricFontSize;
  lyricAlign: LyricAlign;
  lyricBlur: boolean;
  desktopLyricsEnabled: boolean;
  desktopLyricsLocked: boolean;
  desktopLyricsFontSize: number;
  desktopLyricsOpacity: number;
  desktopLyricsBounds?: DesktopLyricsBounds;
  audioCacheMaxMb: number;
  eqEnabled: boolean;
  eqPreset: EqPresetId;
  eqBands: number[];
  loudnessNormalization: boolean;
  audioOutputDeviceId: string;
  playbackRate: number;
}

export interface DesktopLyricsBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopLyricsPayload {
  trackTitle: string;
  artist: string;
  isPlaying: boolean;
  currentLine: string;
  nextLine: string;
  translation?: string;
  words?: LyricWord[];
  lineStartMs?: number;
  lineEndMs?: number;
  playbackRate?: number;
  currentTimeMs: number;
  updatedAt: number;
  locked: boolean;
  fontSize: number;
  opacity: number;
  theme: ThemeMode;
}

export type DesktopLyricsCommand =
  | 'drag-start'
  | 'play-pause'
  | 'prev'
  | 'next'
  | 'close'
  | 'toggle-lock'
  | 'font-up'
  | 'font-down';

export type DesktopLyricsResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface DesktopLyricsSettingsPatch {
  enabled?: boolean;
  locked?: boolean;
  fontSize?: number;
  bounds?: DesktopLyricsBounds;
}

export interface SystemSettingsPayload {
  themePreference: ThemePreference;
  windowMaterial: WindowMaterial;
  closeAction: CloseAction;
  launchAtLogin: boolean;
  startMinimizedToTray: boolean;
  globalMediaShortcuts: boolean;
}

export interface SystemSettingsResult {
  effectiveTheme: ThemeMode;
  launchAtLogin: boolean;
  launchAtLoginError?: string;
}
export type AudioQuality =
  | 'standard'
  | 'higher'
  | 'exhigh'
  | 'lossless'
  | 'hires'
  | 'jyeffect'
  | 'sky'
  | 'vivid'
  | 'jymaster';

export interface UnifiedTrack {
  localFolderName?: string;
  uid: string;
  id: string;
  cloudSongId?: string;
  provider: ProviderId;
  title: string;
  artists: string[];
  artistIds?: string[];
  album: string;
  albumId?: string;
  coverUrl: string;
  durationMs: number;
  isPreviewOnly?: boolean;
  playable: boolean;
}

export type SearchType = 'song' | 'playlist' | 'album' | 'artist';

export interface UnifiedArtist {
  uid: string;
  id: string;
  provider: ProviderId;
  name: string;
  avatarUrl: string;
  alias?: string;
  albumCount?: number;
  musicCount?: number;
}

export interface UnifiedAlbum {
  uid: string;
  id: string;
  provider: ProviderId;
  name: string;
  artist: string;
  artistId?: string;
  coverUrl: string;
  publishTime?: number;
  size?: number;
}

export interface SearchPageResult {
  type: SearchType;
  tracks: UnifiedTrack[];
  playlists: UnifiedPlaylist[];
  albums: UnifiedAlbum[];
  artists: UnifiedArtist[];
  total: number;
  hasMore: boolean;
  /** 服务端原始记录的下一页偏移，包含重复项。 */
  nextOffset?: number;
}

export interface SearchSuggestResult {
  keywords: string[];
  songs: Array<{ provider?: OnlineProviderId; id: string; name: string; artist: string }>;
  artists: Array<{ provider?: OnlineProviderId; id: string; name: string }>;
  albums: Array<{ provider?: OnlineProviderId; id: string; name: string; artist: string }>;
  playlists: Array<{ provider?: OnlineProviderId; id: string; name: string }>;
}

export interface HotSearchItem {
  searchWord: string;
  score: number;
  content?: string;
  iconType?: number;
}

export interface UnifiedPlaylist {
  uid: string;
  id: string;
  provider: OnlineProviderId;
  name: string;
  description: string;
  coverUrl: string;
  trackCount: number;
  playCount?: number;
  copywriter?: string;
  isLiked?: boolean;
  isMine?: boolean;
}

export interface LocalLibrarySnapshot {
  offlineFolders?: string[];
  folders: string[];
  tracks: UnifiedTrack[];
}

export interface HomeDiscoverData {
  dailyTracks: UnifiedTrack[];
  dailyIsPersonalized: boolean;
  recommendPlaylists: UnifiedPlaylist[];
  curatedPlaylists: UnifiedPlaylist[];
  updatedAt: number;
}

export interface ArtistDetailData {
  artist: UnifiedArtist;
  briefDesc: string;
  hotTracks: UnifiedTrack[];
  albums: UnifiedAlbum[];
}

export interface AlbumDetailData {
  trackNotice?: string;
  album: UnifiedAlbum;
  description: string;
  tracks: UnifiedTrack[];
}

export interface ToplistItem {
  playlist: UnifiedPlaylist;
  updateFrequency?: string;
  previewTracks: Array<{ first: string; second: string }>;
}

export interface CloudTracksPage {
  tracks: UnifiedTrack[];
  /** 服务端原始记录的下一页偏移，包含未映射或重复的记录。 */
  nextOffset?: number;
  count: number;
  sizeBytes: number;
  maxSizeBytes: number;
  hasMore: boolean;
}

export interface RecentTrackEntry {
  track: UnifiedTrack;
  playedAt: number;
}

export interface LyricWord {
  startMs: number;
  durationMs: number;
  text: string;
}

export interface LyricLine {
  timeMs: number;
  endMs?: number;
  text: string;
  words?: LyricWord[];
  translation?: string;
  romanization?: string;
}

export interface StreamResolution {
  streamUrl: string;
  isPreviewOnly: boolean;
  previewStartMs?: number;
  previewEndMs?: number;
  bitrate?: number;
  quality?: AudioQuality;
  fromCache?: boolean;
  expiresAt: number;
}

export type CredentialPersistenceState = 'persisted' | 'memory-only' | 'failed';
export type CredentialPersistenceReason = 'vault-locked' | 'encryption-unavailable' | 'disk-error';

export interface AuthStatus {
  accountId?: string;
  provider: OnlineProviderId;
  loggedIn: boolean;
  expired?: boolean;
  offline?: boolean;
  nickname?: string;
  avatarUrl?: string;
  vipLabel?: string;
  sessionRevision?: number;
  superseded?: boolean;
  persistence?: CredentialPersistenceState;
  persistenceReason?: CredentialPersistenceReason;
  pendingDiskClear?: boolean;
  logoutMarkerWritten?: boolean;
}

export type ProviderErrorCode =
  | 'UNSUPPORTED_CAPABILITY'
  | 'AUTH_REQUIRED'
  | 'AUTH_EXPIRED'
  | 'VIP_PREVIEW_ONLY'
  | 'UNAVAILABLE_TRACK'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'INVALID_SHARE_URL'
  | 'ALREADY_EXISTS'
  | 'WRITE_UNCONFIRMED'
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
  status: 'expired' | 'waiting' | 'scanned' | 'confirmed' | 'cancelled';
  authStatus?: AuthStatus;
}

export interface ShareResolveResult {
  provider: OnlineProviderId;
  track?: UnifiedTrack;
  playlist?: UnifiedPlaylist;
}

export const MAX_PLAYER_STATE_BYTES = 64 * 1024 * 1024;

export interface PersistedPlayerState {
  shuffleOrder?: number[];
  queue: UnifiedTrack[];
  currentIndex: number;
  playMode: PlayMode;
  volume: number;
  theme: ThemeMode;
  audioQuality?: AudioQuality;
  audioQualityByProvider?: Partial<Record<OnlineProviderId, AudioQuality>>;
  audioQualities?: Partial<Record<OnlineProviderId, AudioQuality>>;
  resumeTimeMs?: number;
  settings?: AppSettings;
}

export interface PersistedPlayerMetaState
  extends Omit<PersistedPlayerState, 'queue' | 'shuffleOrder'> {
  queueVersion: number;
}

export interface StateSaveMetaResult {
  saved: boolean;
  needsFullQueue?: boolean;
  queueVersion?: number;
}
