import { ipcMain, type BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { AppResult, PersistedPlayerState, ProviderId, ThemeMode } from '@shared/types';
import { ProviderError } from '@main/providers/provider.interface';
import type { ProviderRegistry } from '@main/providers/registry';
import type { AudioProxyServer } from '@main/proxy/audio-proxy';
import type { StateStore } from '@main/storage/state-store';
import { applyWindowTheme } from '@main/window/main-window';

async function wrapResult<T>(fn: () => Promise<T>): Promise<AppResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof ProviderError) {
      return {
        ok: false,
        error: { code: err.code, message: err.message, provider: err.provider }
      };
    }
    return {
      ok: false,
      error: { code: 'UNKNOWN_ERROR', message: (err as Error)?.message ?? '未知错误' }
    };
  }
}

export function registerIpcHandlers(deps: {
  getWindow: () => BrowserWindow | null;
  registry: ProviderRegistry;
  audioProxy: AudioProxyServer;
  stateStore: StateStore;
}): void {
  const { getWindow, registry, audioProxy, stateStore } = deps;

  const sendToWindow = (channel: string, payload: unknown): void => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.minimize();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE, () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.hide();
  });
  ipcMain.handle(IPC_CHANNELS.THEME_SET, (_e, theme: ThemeMode) => {
    applyWindowTheme(getWindow(), theme);
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_GET_ALL, () => wrapResult(() => registry.getAllAuthStatus()));
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_START, () => wrapResult(() => registry.netease.startQrLogin()));
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, (_e, key: string) =>
    wrapResult(async () => {
      const res = await registry.netease.pollQrLogin(key);
      if (res.status === 'confirmed' && res.authStatus) {
        sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, res.authStatus);
      }
      return res;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_QISHUI_OPEN_LOGIN, () =>
    wrapResult(async () => {
      const status = await registry.qishui.openOfficialLogin(getWindow());
      sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      return status;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_SET_COOKIE, (_e, provider: ProviderId, cookie: string) =>
    wrapResult(async () => {
      const status = await registry.get(provider).setManualCookie(cookie);
      sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      return status;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_LOGOUT, (_e, provider: ProviderId) =>
    wrapResult(async () => {
      const status = await registry.get(provider).logout();
      sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      return status;
    })
  );

  ipcMain.handle(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, (_e, provider: ProviderId) =>
    wrapResult(() => registry.getUserPlaylists(provider))
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS,
    (_e, provider: ProviderId, playlistId: string, limit?: number, offset?: number) =>
      wrapResult(() => registry.getPlaylistTracks(provider, playlistId, limit, offset))
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_TRACKS, (_e, keyword: string, provider: ProviderId | 'all', limit?: number) =>
    wrapResult(() => registry.search(keyword, provider, limit))
  );
  ipcMain.handle(IPC_CHANNELS.SHARE_RESOLVE, (_e, url: string) =>
    wrapResult(() => registry.resolveShareUrl(url))
  );

  ipcMain.handle(IPC_CHANNELS.TRACK_GET_STREAM, (_e, provider: ProviderId, trackId: string) =>
    wrapResult(async () => {
      const raw = await registry.resolveRawStream(provider, trackId);
      const { streamUrl, expiresAt } = audioProxy.registerStream(raw.url, raw.headers);
      return {
        streamUrl,
        isPreviewOnly: raw.isPreviewOnly,
        previewStartMs: raw.previewStartMs,
        previewEndMs: raw.previewEndMs,
        bitrate: raw.bitrate,
        expiresAt
      };
    })
  );

  ipcMain.handle(IPC_CHANNELS.TRACK_GET_LYRICS, (_e, provider: ProviderId, trackId: string) =>
    wrapResult(() => registry.getLyrics(provider, trackId))
  );

  ipcMain.handle(IPC_CHANNELS.STATE_LOAD, () => wrapResult(async () => stateStore.load()));
  ipcMain.handle(IPC_CHANNELS.STATE_SAVE, (_e, state: PersistedPlayerState) => {
    stateStore.save(state);
  });
}
