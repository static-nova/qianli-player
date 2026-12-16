import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type MediaAction, type QianliAPI } from '@shared/ipc-channels';
import type { AuthStatus, PersistedPlayerState, ProviderId, ThemeMode } from '@shared/types';

const api: QianliAPI = {
  minimizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
  toggleMaximizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
  closeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),
  setTheme: (theme: ThemeMode) => ipcRenderer.invoke(IPC_CHANNELS.THEME_SET, theme),

  getAllAuthStatus: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_GET_ALL),
  startNeteaseQrLogin: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_START),
  pollNeteaseQrLogin: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, key),
  openQishuiLoginWindow: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_QISHUI_OPEN_LOGIN),
  setManualCookie: (provider: ProviderId, cookie: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_SET_COOKIE, provider, cookie),
  logout: (provider: ProviderId) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT, provider),

  getPlaylists: (provider: ProviderId) => ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, provider),
  getPlaylistTracks: (provider: ProviderId, playlistId: string, limit?: number, offset?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS, provider, playlistId, limit, offset),
  searchTracks: (keyword: string, provider: ProviderId | 'all', limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_TRACKS, keyword, provider, limit),
  resolveShareUrl: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.SHARE_RESOLVE, url),

  getTrackStream: (provider: ProviderId, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_STREAM, provider, trackId),
  getTrackLyrics: (provider: ProviderId, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_LYRICS, provider, trackId),

  loadState: () => ipcRenderer.invoke(IPC_CHANNELS.STATE_LOAD),
  saveState: (state: PersistedPlayerState) => ipcRenderer.invoke(IPC_CHANNELS.STATE_SAVE, state),

  onMediaAction: (cb: (action: MediaAction) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, action: MediaAction) => cb(action);
    ipcRenderer.on(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
  },
  onAuthUpdated: (cb: (status: AuthStatus) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, status: AuthStatus) => cb(status);
    ipcRenderer.on(IPC_CHANNELS.EVENT_AUTH_UPDATED, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_AUTH_UPDATED, listener);
  }
};

contextBridge.exposeInMainWorld('qianliAPI', api);
