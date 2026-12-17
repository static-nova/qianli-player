import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC_CHANNELS,
  type MediaAction,
  type QianliAPI,
  type TrayPlaybackState
} from '@shared/ipc-channels';
import type {
  AudioQuality,
  AuthStatus,
  InitialWindowAppearance,
  PersistedPlayerState,
  ProviderId,
  SearchType,
  SystemSettingsPayload,
  ThemeMode,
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
    else if (arg === '--qianli-material=acrylic') windowMaterial = 'acrylic';
    else if (arg === '--qianli-material=mica') windowMaterial = 'mica';
    else if (arg === '--qianli-material=tabbed') windowMaterial = 'tabbed';
    else if (arg === '--qianli-material=solid') windowMaterial = 'solid';
  }
  return { theme, windowMaterial };
}

const initialAppearance = readInitialAppearance();

const api: QianliAPI = {
  initialAppearance,
  minimizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
  toggleMaximizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
  closeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),
  getWindowState: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_GET_STATE),
  setTheme: (theme: ThemeMode) => ipcRenderer.invoke(IPC_CHANNELS.THEME_SET, theme),
  applySystemSettings: (payload: SystemSettingsPayload) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_APPLY_SYSTEM, payload),

  getAllAuthStatus: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_GET_ALL),
  startNeteaseQrLogin: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_START),
  pollNeteaseQrLogin: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, key),
  setManualCookie: (provider: ProviderId, cookie: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_SET_COOKIE, provider, cookie),
  logout: (provider: ProviderId) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT, provider),

  getPlaylists: (provider: ProviderId) => ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, provider),
  getPlaylistTracks: (provider: ProviderId, playlistId: string, limit?: number, offset?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS, provider, playlistId, limit, offset),
  getLikedTrackIds: (provider: ProviderId) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_LIKED_IDS, provider),
  toggleLikeTrack: (provider: ProviderId, trackId: string, liked: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_TOGGLE_LIKE, provider, trackId, liked),
  addTrackToPlaylist: (provider: ProviderId, playlistId: string, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_ADD_TO_PLAYLIST, provider, playlistId, trackId),
  getHomeDiscover: () => ipcRenderer.invoke(IPC_CHANNELS.DISCOVER_GET_HOME),
  searchTracks: (keyword: string, provider: ProviderId | 'all', limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_TRACKS, keyword, provider, limit),
  searchComposite: (keyword: string, type: SearchType, limit?: number, offset?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_COMPOSITE, keyword, type, limit, offset),
  getSearchSuggestions: (keyword: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_SUGGEST, keyword),
  getHotSearches: () => ipcRenderer.invoke(IPC_CHANNELS.SEARCH_HOT),
  resolveShareUrl: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.SHARE_RESOLVE, url),

  getTrackStream: (provider: ProviderId, trackId: string, quality?: AudioQuality) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_STREAM, provider, trackId, quality),
  getTrackLyrics: (provider: ProviderId, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_LYRICS, provider, trackId),

  loadState: () => ipcRenderer.invoke(IPC_CHANNELS.STATE_LOAD),
  saveState: (state: PersistedPlayerState) => ipcRenderer.invoke(IPC_CHANNELS.STATE_SAVE, state),
  saveStateSync: (state: PersistedPlayerState) => {
    ipcRenderer.sendSync(IPC_CHANNELS.STATE_SAVE_SYNC, state);
  },
  updateTrayPlaybackState: (payload: TrayPlaybackState) => {
    ipcRenderer.send(IPC_CHANNELS.TRAY_UPDATE_STATE, payload);
  },

  onMediaAction: (cb: (action: MediaAction) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, action: MediaAction) => cb(action);
    ipcRenderer.on(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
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
  onWindowStateChanged: (cb: (state: WindowStateSnapshot) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: WindowStateSnapshot) => cb(state);
    ipcRenderer.on(IPC_CHANNELS.EVENT_WINDOW_STATE, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_WINDOW_STATE, listener);
  }
};

contextBridge.exposeInMainWorld('qianliAPI', api);
