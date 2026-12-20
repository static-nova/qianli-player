import { contextBridge, ipcRenderer } from 'electron';
import { isWindowMaterial } from '@shared/types';
import {
  IPC_CHANNELS,
  type MediaAction,
  type QianliAPI,
  type TrayMenuCommand,
  type TrayMenuState,
  type TrayPlaybackState
} from '@shared/ipc-channels';
import type {
  AudioQuality,
  AuthStatus,
  DesktopLyricsCommand,
  DesktopLyricsPayload,
  DesktopLyricsResizeEdge,
  DesktopLyricsSettingsPatch,
  InitialWindowAppearance,
  OnlineProviderId,
  PersistedPlayerState,
  ProviderId,
  SearchType,
  SystemSettingsPayload,
  ThemeMode,
  UpdateDownloadProgress,
  WindowMaterial,
  WindowStateSnapshot
} from '@shared/types';

function readInitialAppearance(): InitialWindowAppearance {
  const argv = Array.isArray(process.argv) ? process.argv : [];
  let theme: ThemeMode = 'dark';
  let windowMaterial: WindowMaterial = 'acrylic';
  for (const arg of argv) {
    if (arg === '--qianli-theme=light') theme = 'light';
    else if (arg === '--qianli-theme=dark') theme = 'dark';
    else if (arg.startsWith('--qianli-material=')) {
      const material = arg.slice('--qianli-material='.length);
      if (isWindowMaterial(material)) windowMaterial = material;
    }
  }
  return { theme, windowMaterial };
}

const initialAppearance = readInitialAppearance();
const coverPort = Number(process.argv.find(arg => arg.startsWith('--qianli-cover-port='))?.split('=')[1]);

// 预加载阶段常驻缓冲最新桌面歌词状态，避免 did-finish-load 早于动态 import() 与 React 订阅导致首帧丢失
let latestDesktopLyricsState: DesktopLyricsPayload | null = null;
const desktopLyricsStateListeners = new Set<(payload: DesktopLyricsPayload) => void>();

ipcRenderer.on(
  IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE,
  (_e: Electron.IpcRendererEvent, payload: DesktopLyricsPayload) => {
    latestDesktopLyricsState = payload;
    for (const listener of desktopLyricsStateListeners) {
      listener(payload);
    }
  }
);

// 预加载阶段缓冲最新托盘弹窗状态，避免 did-finish-load 早于 React 挂载导致首帧空白
let latestTrayMenuState: TrayMenuState | null = null;
const trayMenuStateListeners = new Set<(state: TrayMenuState) => void>();

ipcRenderer.on(
  IPC_CHANNELS.EVENT_TRAY_MENU_STATE,
  (_e: Electron.IpcRendererEvent, state: TrayMenuState) => {
    latestTrayMenuState = state;
    for (const listener of trayMenuStateListeners) {
      listener(state);
    }
  }
);

const api: QianliAPI = {
  localCoverPort: Number.isInteger(coverPort) && coverPort > 0 && coverPort <= 65535 ? coverPort : undefined,
  initialAppearance,
  minimizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
  toggleMaximizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
  quitAfterSleep: () => ipcRenderer.invoke(IPC_CHANNELS.SLEEP_QUIT),
  closeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),
  getWindowState: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_GET_STATE),
  setTheme: (theme: ThemeMode) => ipcRenderer.invoke(IPC_CHANNELS.THEME_SET, theme),
  applySystemSettings: (payload: SystemSettingsPayload) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_APPLY_SYSTEM, payload),

  getAllAuthStatus: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_GET_ALL),
  startNeteaseQrLogin: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_START),
  pollNeteaseQrLogin: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, key),
  setManualCookie: (provider: OnlineProviderId, cookie: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_SET_COOKIE, provider, cookie),
  logout: (provider: OnlineProviderId) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT, provider),

  getPlaylists: (provider: OnlineProviderId) => ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, provider),
  getPlaylistTracks: (provider: OnlineProviderId, playlistId: string, limit?: number, offset?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS, provider, playlistId, limit, offset),
  getLikedTrackIds: (provider: OnlineProviderId) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_LIKED_IDS, provider),
  toggleLikeTrack: (provider: OnlineProviderId, trackId: string, liked: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_TOGGLE_LIKE, provider, trackId, liked),
  addTrackToPlaylist: (provider: OnlineProviderId, playlistId: string, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_ADD_TO_PLAYLIST, provider, playlistId, trackId),
  createPlaylist: (name: string, privacy = false) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_CREATE_PLAYLIST, name, privacy),
  renamePlaylist: (playlistId: string, name: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_RENAME_PLAYLIST, playlistId, name),
  deletePlaylist: (playlistId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_DELETE_PLAYLIST, playlistId),
  removeTrackFromPlaylist: (playlistId: string, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_REMOVE_FROM_PLAYLIST, playlistId, trackId),
  toggleSubscribePlaylist: (playlistId: string, subscribe: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_SUBSCRIBE_PLAYLIST, playlistId, subscribe),
  getHomeDiscover: () => ipcRenderer.invoke(IPC_CHANNELS.DISCOVER_GET_HOME),
  searchTracks: (keyword: string, provider: OnlineProviderId | 'all', limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_TRACKS, keyword, provider, limit),
  searchComposite: (keyword: string, type: SearchType, limit?: number, offset?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_COMPOSITE, keyword, type, limit, offset),
  getSearchSuggestions: (keyword: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_SUGGEST, keyword),
  getHotSearches: () => ipcRenderer.invoke(IPC_CHANNELS.SEARCH_HOT),
  resolveShareUrl: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.SHARE_RESOLVE, url),

  getArtistDetail: (artistId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.ARTIST_GET_DETAIL, artistId),
  getAlbumDetail: (albumId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.ALBUM_GET_DETAIL, albumId),
  getToplists: () => ipcRenderer.invoke(IPC_CHANNELS.DISCOVER_GET_TOPLISTS),
  getPersonalFm: () => ipcRenderer.invoke(IPC_CHANNELS.FM_GET_NEXT),
  trashPersonalFm: (trackId: string) => ipcRenderer.invoke(IPC_CHANNELS.FM_TRASH, trackId),
  getUserCloud: (limit?: number, offset?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.CLOUD_GET_TRACKS, limit, offset),
  getRecentPlayed: (limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECENT_GET_SONGS, limit),
  scrobbleTrack: (trackId: string, sourceId: string, timeSec: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_SCROBBLE, trackId, sourceId, timeSec),

  getTrackStream: (provider: ProviderId, trackId: string, quality?: AudioQuality) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_STREAM, provider, trackId, quality),
  getTrackLyrics: (provider: ProviderId, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_LYRICS, provider, trackId),

  loadState: () => ipcRenderer.invoke(IPC_CHANNELS.STATE_LOAD),
  saveState: (state: PersistedPlayerState) => ipcRenderer.invoke(IPC_CHANNELS.STATE_SAVE, state),
  saveStateSync: (state: PersistedPlayerState) => {
    return ipcRenderer.sendSync(IPC_CHANNELS.STATE_SAVE_SYNC, state);
  },
  updateTrayPlaybackState: (payload: TrayPlaybackState) => {
    ipcRenderer.send(IPC_CHANNELS.TRAY_UPDATE_STATE, payload);
  },
  onTrayMenuState: (cb: (state: TrayMenuState) => void) => {
    trayMenuStateListeners.add(cb);
    if (latestTrayMenuState !== null) {
      cb(latestTrayMenuState);
    }
    return () => {
      trayMenuStateListeners.delete(cb);
    };
  },
  sendTrayMenuCommand: (cmd: TrayMenuCommand) => {
    ipcRenderer.send(IPC_CHANNELS.TRAY_MENU_COMMAND, cmd);
  },

  onMediaAction: (cb: (action: MediaAction) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, action: MediaAction) => cb(action);
    ipcRenderer.on(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
  },
  onMediaSeek: (cb: (timeMs: number) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, timeMs: number) => cb(timeMs);
    ipcRenderer.on(IPC_CHANNELS.EVENT_MEDIA_SEEK, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_MEDIA_SEEK, listener);
  },
  onAuthUpdated: (cb: (status: AuthStatus) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, status: AuthStatus) => cb(status);
    ipcRenderer.on(IPC_CHANNELS.EVENT_AUTH_UPDATED, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_AUTH_UPDATED, listener);
  },
  onSystemThemeUpdated: (cb: (theme: ThemeMode) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, theme: ThemeMode) => cb(theme);
    ipcRenderer.on(IPC_CHANNELS.EVENT_SYSTEM_THEME_UPDATED, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_SYSTEM_THEME_UPDATED, listener);
  },
  onNavigate: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, direction: 'back' | 'forward') => cb(direction);
    ipcRenderer.on(IPC_CHANNELS.EVENT_NAVIGATE, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_NAVIGATE, listener);
  },
  onWindowStateChanged: (cb: (state: WindowStateSnapshot) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: WindowStateSnapshot) => cb(state);
    ipcRenderer.on(IPC_CHANNELS.EVENT_WINDOW_STATE, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_WINDOW_STATE, listener);
  },

  setDesktopLyricsOpen: (open: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.DESKTOP_LYRICS_SET_OPEN, open),
  setDesktopLyricsLocked: (locked: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.DESKTOP_LYRICS_SET_LOCKED, locked),
  pushDesktopLyricsState: (payload: DesktopLyricsPayload) => {
    ipcRenderer.send(IPC_CHANNELS.DESKTOP_LYRICS_PUSH_STATE, payload);
  },
  onDesktopLyricsState: (cb: (payload: DesktopLyricsPayload) => void) => {
    desktopLyricsStateListeners.add(cb);
    if (latestDesktopLyricsState !== null) {
      cb(latestDesktopLyricsState);
    }
    return () => {
      desktopLyricsStateListeners.delete(cb);
    };
  },
  sendDesktopLyricsCommand: (cmd: DesktopLyricsCommand) => {
    ipcRenderer.send(IPC_CHANNELS.DESKTOP_LYRICS_COMMAND, cmd);
  },
  moveDesktopLyricsBy: (dx: number, dy: number) => {
    ipcRenderer.send(IPC_CHANNELS.DESKTOP_LYRICS_MOVE_BY, dx, dy);
  },
  resizeDesktopLyricsBy: (edge: DesktopLyricsResizeEdge, dx: number, dy: number) => {
    ipcRenderer.send(IPC_CHANNELS.DESKTOP_LYRICS_RESIZE_BY, edge, dx, dy);
  },
  resetDesktopLyricsBounds: () => ipcRenderer.invoke(IPC_CHANNELS.DESKTOP_LYRICS_RESET_BOUNDS),
  onDesktopLyricsSettingsChanged: (cb: (patch: DesktopLyricsSettingsPatch) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, patch: DesktopLyricsSettingsPatch) => cb(patch);
    ipcRenderer.on(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_SETTINGS, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_SETTINGS, listener);
  },

  getCacheStats: () => ipcRenderer.invoke(IPC_CHANNELS.CACHE_GET_STATS),
  clearAudioCache: () => ipcRenderer.invoke(IPC_CHANNELS.CACHE_CLEAR),
  setAudioCacheMaxMb: (maxMb: number) => ipcRenderer.invoke(IPC_CHANNELS.CACHE_SET_MAX_MB, maxMb),

  pickLocalMusicFolder: () => ipcRenderer.invoke(IPC_CHANNELS.LOCAL_PICK_FOLDER),
  getLocalLibrary: () => ipcRenderer.invoke(IPC_CHANNELS.LOCAL_GET_LIBRARY),
  rescanLocalLibrary: () => ipcRenderer.invoke(IPC_CHANNELS.LOCAL_RESCAN),
  removeLocalFolder: (folderPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.LOCAL_REMOVE_FOLDER, folderPath),

  getDiagnosticsInfo: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_GET_DIAGNOSTICS),
  openLogsFolder: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_OPEN_LOGS_FOLDER),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_CHECK_UPDATES),
  downloadAndInstallUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_INSTALL_UPDATE),
  onUpdateProgress: (cb: (progress: UpdateDownloadProgress) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, progress: UpdateDownloadProgress) => cb(progress);
    ipcRenderer.on(IPC_CHANNELS.EVENT_UPDATE_PROGRESS, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_UPDATE_PROGRESS, listener);
  }
};

contextBridge.exposeInMainWorld('qianliAPI', api);
