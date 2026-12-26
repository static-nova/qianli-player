import { isOnlineProviderId, isProviderId, PROVIDER_DESCRIPTORS, type ProviderDescriptor } from '@shared/providers';
import { sanitizePlaybackRate } from '@shared/audio-eq';
import { DISPLAY_TEXT_LIMITS, truncateDisplayText } from '@shared/display-text';
import { restoredLocalCoverUrl } from '@shared/local-cover';
import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import { parseAudioQuality } from '@shared/audio-quality';
import {
  IPC_CHANNELS,
  type TrayMenuCommand,
  type TrayPlaybackState
} from '@shared/ipc-channels';
import {
  sanitizeDesktopLyricsFontSize,
  sanitizeDesktopLyricsOpacity
} from '@shared/settings';
import type {
  AppResult,
  AudioQuality,
  CloseAction,
  DesktopLyricsBounds,
  DesktopLyricsCommand,
  DesktopLyricsPayload,
  DesktopLyricsResizeEdge,
  LyricWord,
  OnlineProviderId,
  PersistedPlayerMetaState,
  PersistedPlayerState,
  ProviderId,
  SearchType,
  SystemSettingsPayload,
  ThemeMode,
  ThemePreference
} from '@shared/types';
import type { LocalLibrary } from '@main/local/local-library';
import { ProviderError, type RawStreamResult } from '@main/providers/provider.interface';
import { DEFAULT_PROVIDER, type ProviderRegistry } from '@main/providers/registry';
import type { AudioDiskCache } from '@main/proxy/audio-cache';
import type { AudioProxyServer } from '@main/proxy/audio-proxy';
import {
  sanitizePersistedMetaState,
  sanitizePersistedState,
  sanitizePersistedStateDetailed,
  type StateStore
} from '@main/storage/state-store';
import type { AppLogger } from '@main/system/logger';
import type { AppUpdater } from '@main/system/updater';
import {
  applyWindowAppearance,
  applyWindowTheme,
  getWindowStateSnapshot,
  isAllowedAppNavigation,
  minimizeWindowAnimated
} from '@main/window/main-window';

import { isWindowMaterial, MAX_PLAYER_STATE_BYTES as MAX_STATE_BYTES } from '@shared/types';
import {
  applyLoginItemSettings,
  assertAudioCacheMaxMb,
  assertAuthorizedSender,
  assertAuthorizedWindowSender,
  assertBoolean,
  assertBoundedInt,
  assertDesktopLyricsCommand,
  assertDesktopLyricsMoveDelta,
  assertDesktopLyricsPayload,
  assertDesktopLyricsResizeArgs,
  assertLocalTrackId,
  assertNonEmptyString,
  assertNumericId,
  assertOnlineProviderId,
  assertOptionalAudioQuality,
  assertOptionalString,
  assertPersistedMetaState,
  assertPersistedState,
  assertProviderEntityId,
  assertProviderId,
  assertSearchScope,
  assertSearchType,
  assertSystemSettingsPayload,
  assertThemeMode,
  assertTrayMenuCommand,
  assertTrayPlaybackState,
  parseOptionalQueueVersion,
  providerArgs,
  resolveLoginItemTarget,
  streamCacheQuality,
  type IpcSenderEventLike
} from './validators';
export * from './validators';

export function registerIpcHandlers(deps: {
  getWindow: () => BrowserWindow | null;
  getDesktopLyricsWindow?: () => BrowserWindow | null;
  getTrayMenuWindow?: () => BrowserWindow | null;
  registry: ProviderRegistry;
  audioProxy: AudioProxyServer;
  audioCache?: AudioDiskCache;
  localLibrary?: LocalLibrary;
  stateStore: StateStore;
  logger?: AppLogger;
  appUpdater?: AppUpdater;
  allowedUrlCheck?: (url: string) => boolean;
  onThemeUpdated?: (theme: ThemeMode) => void;
  onSystemSettingsChanged?: (payload: SystemSettingsPayload) => void;
  onTrayStateUpdated?: (payload: TrayPlaybackState) => void;
  onTrayMenuCommand?: (cmd: TrayMenuCommand) => void;
  onDesktopLyricsSetOpen?: (open: boolean) => boolean;
  onDesktopLyricsSetLocked?: (locked: boolean) => boolean;
  onDesktopLyricsPushState?: (payload: DesktopLyricsPayload) => void;
  onDesktopLyricsCommand?: (cmd: DesktopLyricsCommand) => void;
  onDesktopLyricsMoveBy?: (dx: number, dy: number) => void;
  onDesktopLyricsResizeBy?: (edge: DesktopLyricsResizeEdge, dx: number, dy: number) => void;
  onDesktopLyricsResetBounds?: () => DesktopLyricsBounds;
}): void {
  const {
    getWindow,
    getDesktopLyricsWindow,
    getTrayMenuWindow,
    registry,
    audioProxy,
    audioCache,
    localLibrary,
    stateStore,
    logger,
    appUpdater,
    allowedUrlCheck,
    onThemeUpdated,
    onSystemSettingsChanged,
    onTrayStateUpdated,
    onTrayMenuCommand,
    onDesktopLyricsSetOpen,
    onDesktopLyricsSetLocked,
    onDesktopLyricsPushState,
    onDesktopLyricsCommand,
    onDesktopLyricsMoveBy,
    onDesktopLyricsResizeBy,
    onDesktopLyricsResetBounds
  } = deps;

  const sendToWindow = (channel: string, payload: unknown): void => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  function notifyAuthExpired(error: ProviderError): void {
    if (error.code === 'AUTH_EXPIRED' && isOnlineProviderId(error.provider)) {
      sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, {
        provider: error.provider, loggedIn: false, expired: true
      });
    }
  }

  async function wrapResult<T>(fn: () => Promise<T>): Promise<AppResult<T>> {
    try {
      return { ok: true, data: await fn() };
    } catch (err) {
      if (err instanceof ProviderError) {
        notifyAuthExpired(err);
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

  const checkSender = (e: IpcSenderEventLike): void => {
    assertAuthorizedSender(
      e,
      getWindow,
      allowedUrlCheck ?? ((url: string) => isAllowedAppNavigation(url, { windowRole: 'main' }))
    );
  };
  const checkDesktopLyricsUrl =
    allowedUrlCheck ?? ((url: string) => isAllowedAppNavigation(url, { windowRole: 'desktop-lyrics' }));
  const checkTrayMenuUrl =
    allowedUrlCheck ?? ((url: string) => isAllowedAppNavigation(url, { windowRole: 'tray-menu' }));
  const shouldBroadcastAuthStatus = (
    provider: { getSessionRevision?: () => number },
    status: { superseded?: boolean; sessionRevision?: number }
  ): boolean => {
    if (status.superseded) return false;
    if (typeof status.sessionRevision === 'number' && typeof provider.getSessionRevision === 'function') {
      return status.sessionRevision === provider.getSessionRevision();
    }
    return true;
  };

  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, (e) => {
    checkSender(e);
    const win = getWindow();
    if (win && !win.isDestroyed()) minimizeWindowAnimated(win);
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE, (e) => {
    checkSender(e);
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle(IPC_CHANNELS.SLEEP_QUIT, (e) => {
    checkSender(e);
    app.quit();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, (e) => {
    checkSender(e);
    const win = getWindow();
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_GET_STATE, (e) => {
    checkSender(e);
    return getWindowStateSnapshot(getWindow());
  });
  ipcMain.handle(IPC_CHANNELS.THEME_SET, (e, theme: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validTheme = assertThemeMode(theme);
      applyWindowTheme(getWindow(), validTheme);
      onThemeUpdated?.(validTheme);
    })
  );
  ipcMain.handle(IPC_CHANNELS.SETTINGS_APPLY_SYSTEM, (e, payload: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const valid = assertSystemSettingsPayload(payload);
      const effectiveTheme = applyWindowAppearance(
        getWindow(),
        valid.themePreference,
        valid.windowMaterial
      );
      const loginResult = applyLoginItemSettings(valid.launchAtLogin, valid.startMinimizedToTray);
      onThemeUpdated?.(effectiveTheme);
      onSystemSettingsChanged?.({ ...valid, launchAtLogin: loginResult.launchAtLogin });
      return {
        effectiveTheme,
        launchAtLogin: loginResult.launchAtLogin,
        ...(loginResult.launchAtLoginError ? { launchAtLoginError: loginResult.launchAtLoginError } : {})
      };
    })
  );

  ipcMain.handle(IPC_CHANNELS.AUTH_GET_ALL, (e) =>
    wrapResult(async () => {
      checkSender(e);
      return registry.getAllAuthStatus();
    })
  );
  const qrProvider = (e: IpcSenderEventLike, rawProvider: unknown) => {
    checkSender(e);
    const id = assertOnlineProviderId(rawProvider);
    const provider = registry.get(id);
    if (!provider.capabilities.auth.qr) {
      throw new ProviderError('UNSUPPORTED_CAPABILITY', '不支持扫码登录', id);
    }
    return provider;
  };
  const startQrLogin = (e: IpcSenderEventLike, id: unknown, variant?: unknown) =>
    wrapResult(async () => {
      const provider = qrProvider(e, id);
      if (!provider.startQrLogin) {
        throw new ProviderError('UNSUPPORTED_CAPABILITY', '不支持扫码登录', provider.id);
      }
      if (variant === undefined) return provider.startQrLogin();
      const validVariant = assertNonEmptyString(variant, 'variant', 32);
      if (!provider.capabilities.auth.qrVariants?.some(v => v.id === validVariant)) {
        throw new ProviderError('UNSUPPORTED_CAPABILITY', '不支持该扫码渠道', provider.id);
      }
      return provider.startQrLogin(validVariant);
    });
  const pollQrLogin = (e: IpcSenderEventLike, id: unknown, key: unknown) =>
    wrapResult(async () => {
      const provider = qrProvider(e, id);
      if (!provider.pollQrLogin) {
        throw new ProviderError('UNSUPPORTED_CAPABILITY', '不支持扫码登录', provider.id);
      }
      const res = await provider.pollQrLogin(assertNonEmptyString(key, 'key', 256)).catch(err => {
        // 只记录预定义阶段，不写入二维码、第三方响应或任何账号字段。
        if (provider.id === 'qq') {
          const stage = err instanceof ProviderError && /^手机已确认，(扫码确认|QQ 授权|授权响应|回跳校验|状态校验|授权码|音乐登录|账号校验)失败/.exec(err.message);
          logger?.log('warn', 'QQ QR failed ' + (stage ? stage[1] : 'poll'));
        }
        throw err;
      });
      if (provider.id === 'qq' && res.status !== 'waiting' && res.status !== 'scanned') {
        logger?.log('info', 'QQ QR result ' + res.status);
      }
      if (
        res.status === 'confirmed' &&
        res.authStatus?.loggedIn &&
        res.authStatus.provider === provider.id &&
        shouldBroadcastAuthStatus(provider, res.authStatus)
      ) {
        sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, res.authStatus);
      }
      return res;
    });
  const cancelQrLogin = (e: IpcSenderEventLike, id: unknown, key?: unknown) =>
    wrapResult(async () => {
      const provider = qrProvider(e, id);
      const validKey = key === undefined ? undefined : assertNonEmptyString(key, 'key', 256);
      return provider.cancelPendingLogin?.(validKey) ?? false;
    });
  ipcMain.handle(IPC_CHANNELS.AUTH_QR_START, startQrLogin);
  ipcMain.handle(IPC_CHANNELS.AUTH_QR_POLL, pollQrLogin);
  ipcMain.handle(IPC_CHANNELS.AUTH_QR_CANCEL, cancelQrLogin);
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_START, e => startQrLogin(e, 'netease'));
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, (e, key: unknown) => pollQrLogin(e, 'netease', key));
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_CANCEL, (e, key?: unknown) => cancelQrLogin(e, 'netease', key ?? undefined));
  ipcMain.handle(IPC_CHANNELS.AUTH_SET_COOKIE, (e, provider: unknown, cookie: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertOnlineProviderId(provider);
      const validCookie = assertNonEmptyString(cookie, 'cookie', 16_384);
      const targetProvider = registry.get(validProvider);
      if (!PROVIDER_DESCRIPTORS[validProvider].capabilities.auth.manualCookie) {
        throw new ProviderError('UNSUPPORTED_CAPABILITY', '不支持手动登录', validProvider);
      }
      const status = await targetProvider.setManualCookie(validCookie);
      if (
        status.loggedIn &&
        shouldBroadcastAuthStatus(targetProvider, status)
      ) {
        sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      }
      return status;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_LOGOUT, (e, provider: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertOnlineProviderId(provider);
      const targetProvider = registry.get(validProvider);
      const status = await targetProvider.logout();
      if (shouldBroadcastAuthStatus(targetProvider, status)) {
        sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      }
      return status;
    })
  );

  ipcMain.handle(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, (e, provider: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertOnlineProviderId(provider);
      try {
        const lists = await registry.getUserPlaylists(validProvider);
        if (validProvider === 'qq') logger?.log('info', 'QQ playlists ' + lists.length + ' created ' + lists.filter(p => p.isMine).length);
        return lists;
      } catch (err) {
        if (validProvider === 'qq') logger?.log('warn', 'QQ playlists failed ' + (err instanceof ProviderError ? err.code : 'unknown'));
        throw err;
      }
    })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS,
    (e, provider: unknown, playlistId: unknown, limit?: unknown, offset?: unknown) => {
      let total: number | undefined;
      let nextOffset: number | undefined;
      return wrapResult(async () => {
        checkSender(e);
        const validProvider = assertOnlineProviderId(provider);
        const validPlaylistId = assertProviderEntityId(validProvider, 'playlist', playlistId, 'playlistId');
        const validLimit = assertBoundedInt(limit, 100, 1, 1000, 'limit');
        const validOffset = assertBoundedInt(offset, 0, 0, 100_000, 'offset');
        return registry.getPlaylistTracks(validProvider, validPlaylistId, validLimit, validOffset, (count, next) => {
          total = count;
          if (typeof next === 'number') nextOffset = next;
        });
      }).then(result => ({ ...result, total, ...(nextOffset !== undefined ? { nextOffset } : {}) }));
    }
  );
  ipcMain.handle(IPC_CHANNELS.LIBRARY_GET_LIKED_IDS, (e, provider: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertOnlineProviderId(provider);
      return registry.getLikedTrackIds(validProvider);
    })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_TOGGLE_LIKE,
    (e, provider: unknown, trackId: unknown, liked: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validProvider = assertOnlineProviderId(provider);
        const validTrackId = assertProviderEntityId(validProvider, 'track', trackId, 'trackId');
        const validLiked = assertBoolean(liked, 'liked');
        return registry.toggleLikeTrack(validProvider, validTrackId, validLiked);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_ADD_TO_PLAYLIST,
    (e, provider: unknown, playlistId: unknown, trackId: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validProvider = assertOnlineProviderId(provider);
        const validPlaylistId = assertProviderEntityId(validProvider, 'playlist', playlistId, 'playlistId');
        const validTrackId = assertProviderEntityId(validProvider, 'track', trackId, 'trackId');
        return registry.addTrackToPlaylist(validProvider, validPlaylistId, validTrackId);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_CREATE_PLAYLIST,
    (e, name: unknown, privacy?: unknown, provider?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const tail = providerArgs(provider);
        const validName = assertNonEmptyString(name, 'name', 80);
        const validPrivacy = privacy === undefined ? false : assertBoolean(privacy, 'privacy');
        return registry.createPlaylist(validName, validPrivacy, ...tail);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_RENAME_PLAYLIST,
    (e, playlistId: unknown, name: unknown, provider?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const tail = providerArgs(provider);
        const validProvider = tail[0] ?? DEFAULT_PROVIDER;
        const validPlaylistId = assertProviderEntityId(validProvider, 'playlist', playlistId, 'playlistId');
        const validName = assertNonEmptyString(name, 'name', 80);
        return registry.renamePlaylist(validPlaylistId, validName, ...tail);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_DELETE_PLAYLIST,
    (e, playlistId: unknown, provider?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const tail = providerArgs(provider);
        const validProvider = tail[0] ?? DEFAULT_PROVIDER;
        const validPlaylistId = assertProviderEntityId(validProvider, 'playlist', playlistId, 'playlistId');
        return registry.deletePlaylist(validPlaylistId, ...tail);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_REMOVE_FROM_PLAYLIST,
    (e, playlistId: unknown, trackId: unknown, provider?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const tail = providerArgs(provider);
        const validProvider = tail[0] ?? DEFAULT_PROVIDER;
        const validPlaylistId = assertProviderEntityId(validProvider, 'playlist', playlistId, 'playlistId');
        const validTrackId = assertProviderEntityId(validProvider, 'track', trackId, 'trackId');
        return registry.removeTrackFromPlaylist(validPlaylistId, validTrackId, ...tail);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_SUBSCRIBE_PLAYLIST,
    (e, playlistId: unknown, subscribe: unknown, provider?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const tail = providerArgs(provider);
        const validProvider = tail[0] ?? DEFAULT_PROVIDER;
        const validPlaylistId = assertProviderEntityId(validProvider, 'playlist', playlistId, 'playlistId');
        const validSubscribe = assertBoolean(subscribe, 'subscribe');
        return registry.toggleSubscribePlaylist(validPlaylistId, validSubscribe, ...tail);
      })
  );
  ipcMain.handle(IPC_CHANNELS.DISCOVER_GET_HOME, (e, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      return registry.getHomeDiscover(...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_TRACKS, (e, keyword: unknown, provider: unknown, limit?: unknown) => {
    const failedProviders: OnlineProviderId[] = [];
    return wrapResult(async () => {
      checkSender(e);
      const validKeyword = assertOptionalString(keyword, 'keyword', 500);
      const validScope = assertSearchScope(provider);
      const validLimit = assertBoundedInt(limit, 25, 1, 100, 'limit');
      return registry.search(validKeyword, validScope, validLimit, (id, error) => {
        failedProviders.push(id);
        if (error instanceof ProviderError && error.provider === id) notifyAuthExpired(error);
      });
    }).then(result => failedProviders.length ? { ...result, failedProviders } : result);
  });
  ipcMain.handle(
    IPC_CHANNELS.SEARCH_COMPOSITE,
    (e, keyword: unknown, type: unknown, limit?: unknown, offset?: unknown, provider?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const tail = providerArgs(provider);
        const validKeyword = assertOptionalString(keyword, 'keyword', 500);
        const validType = assertSearchType(type);
        const validLimit = assertBoundedInt(limit, 30, 1, 100, 'limit');
        const validOffset = assertBoundedInt(offset, 0, 0, 100_000, 'offset');
        return registry.searchComposite(validKeyword, validType, validLimit, validOffset, ...tail);
      })
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_SUGGEST, (e, keyword: unknown, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      const validKeyword = assertOptionalString(keyword, 'keyword', 200);
      return registry.getSearchSuggestions(validKeyword, ...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_HOT, (e, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      return registry.getHotSearches(...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.SHARE_RESOLVE, (e, url: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validUrl = assertNonEmptyString(url, 'url', 2048);
      return registry.resolveShareUrl(validUrl);
    })
  );

  ipcMain.handle(IPC_CHANNELS.ARTIST_GET_DETAIL, (e, artistId: unknown, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      const validProvider = tail[0] ?? DEFAULT_PROVIDER;
      const validArtistId = assertProviderEntityId(validProvider, 'artist', artistId, 'artistId');
      return registry.getArtistDetail(validArtistId, ...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.ALBUM_GET_DETAIL, (e, albumId: unknown, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      const validProvider = tail[0] ?? DEFAULT_PROVIDER;
      const validAlbumId = assertProviderEntityId(validProvider, 'album', albumId, 'albumId');
      return registry.getAlbumDetail(validAlbumId, ...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.DISCOVER_GET_TOPLISTS, (e, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      return registry.getToplists(...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.FM_GET_NEXT, (e, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      return registry.getPersonalFm(...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.FM_TRASH, (e, trackId: unknown, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      const validProvider = tail[0] ?? DEFAULT_PROVIDER;
      const validTrackId = assertProviderEntityId(validProvider, 'track', trackId, 'trackId');
      return registry.trashPersonalFm(validTrackId, ...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.CLOUD_GET_TRACKS, (e, limit?: unknown, offset?: unknown, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      const validLimit = assertBoundedInt(limit, 50, 1, 200, 'limit');
      const validOffset = assertBoundedInt(offset, 0, 0, 100_000, 'offset');
      return registry.getUserCloud(validLimit, validOffset, ...tail);
    })
  );
  ipcMain.handle(IPC_CHANNELS.RECENT_GET_SONGS, (e, limit?: unknown, provider?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const tail = providerArgs(provider);
      const validLimit = assertBoundedInt(limit, 100, 1, 300, 'limit');
      return registry.getRecentPlayed(validLimit, ...tail);
    })
  );
  ipcMain.handle(
    IPC_CHANNELS.TRACK_SCROBBLE,
    (e, trackId: unknown, sourceId?: unknown, timeSec?: unknown, provider?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const tail = providerArgs(provider);
        const validProvider = tail[0] ?? DEFAULT_PROVIDER;
        const validTrackId = assertProviderEntityId(validProvider, 'track', trackId, 'trackId');
        const validSourceId =
          sourceId === undefined || sourceId === '' ? '0' : assertProviderEntityId(validProvider, 'playlist', sourceId, 'sourceId');
        const validTimeSec = assertBoundedInt(timeSec, 30, 1, 86_400, 'timeSec');
        return registry.scrobbleTrack(validTrackId, validSourceId, validTimeSec, ...tail);
      })
  );

  let activeStream: AbortController | undefined;
  let preloadStream: AbortController | undefined;
  ipcMain.handle(
    IPC_CHANNELS.TRACK_GET_STREAM,
    (e, provider: unknown, trackId: unknown, quality?: unknown, options?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validProvider = assertProviderId(provider);
        let bypassCache = false;
        let preload = false;
        if (options !== undefined && options !== null) {
          if (typeof options !== 'object' || Array.isArray(options)) {
            throw new ProviderError('UNKNOWN_ERROR', 'options 参数格式非法');
          }
          const optObj = options as { bypassCache?: unknown; preload?: unknown };
          if (optObj.preload !== undefined && typeof optObj.preload !== 'boolean') {
            throw new ProviderError('UNKNOWN_ERROR', 'preload 参数必须为布尔值');
          }
          preload = optObj.preload === true;
          if (optObj.bypassCache !== undefined && typeof optObj.bypassCache !== 'boolean') {
            throw new ProviderError('UNKNOWN_ERROR', 'bypassCache 参数必须为布尔值');
          }
          bypassCache = Boolean(optObj.bypassCache);
        }
        if (validProvider === 'local') {
          const validTrackId = assertLocalTrackId(trackId, 'trackId');
          if (!preload) activeStream?.abort();
          preloadStream?.abort();
          if (!localLibrary) {
            throw new ProviderError('UNAVAILABLE_TRACK', '本地曲库服务不可用', 'local');
          }
          await localLibrary.ensureScanned?.();
          const resolved = localLibrary.resolveAuthorizedTrackFile(validTrackId);
          if (!resolved) {
            throw new ProviderError(
              'UNAVAILABLE_TRACK',
              '本地音频文件不存在或不在已授权目录中',
              'local'
            );
          }
          const { streamUrl, expiresAt } = audioProxy.registerLocalFile(
            resolved.filePath,
            resolved.contentType
          );
          return {
            streamUrl,
            isPreviewOnly: false,
            expiresAt
          };
        }

        const validTrackId = assertProviderEntityId(validProvider, 'track', trackId, 'trackId');
        const validQuality = assertOptionalAudioQuality(quality);
        const request = new AbortController();
        preloadStream?.abort();
        if (preload) preloadStream = request;
        else {
          activeStream?.abort();
          activeStream = request;
        }
        const raw = await registry.resolveRawStream(validProvider, validTrackId, validQuality, request.signal);
        request.signal.throwIfAborted();
        // 30 秒 VIP 试听流绝不写入正式曲目缓存键，避免开通 VIP 后命中旧试听片段
        const cacheQuality = streamCacheQuality(raw);
        const cacheKey = cacheQuality
          ? `v2:${validProvider}:${validTrackId}:${cacheQuality}`
          : undefined;
        if (bypassCache) {
          const cacheWithDelete = audioCache as { delete?: (k: string) => Promise<boolean> } | undefined;
          if (cacheKey) {
            await cacheWithDelete?.delete?.(cacheKey);
          }
          if (validQuality && validQuality !== cacheQuality) {
            await cacheWithDelete?.delete?.(`v2:${validProvider}:${validTrackId}:${validQuality}`);
          }
        }
        const cacheWithHas = audioCache as { has?: (k: string) => boolean } | undefined;
        const fromCache = Boolean(cacheKey && !bypassCache && cacheWithHas?.has?.(cacheKey));
        const proxyOpts = cacheKey
          ? bypassCache
            ? { cacheKey, bypassCache: true }
            : { cacheKey }
          : undefined;
        request.signal.throwIfAborted();
        const revision = registry.get?.(validProvider)?.getSessionRevision?.();
        const streamOptions = revision === undefined ? proxyOpts : { ...proxyOpts, scope: `${validProvider}:${revision}` };
        const { streamUrl, expiresAt } = audioProxy.registerStream(
          raw.url,
          raw.headers,
          raw.ttlMs,
          raw.fallbackUrls?.length ? { ...streamOptions, fallbackUrls: raw.fallbackUrls } : streamOptions
        );
        return {
          streamUrl,
          isPreviewOnly: raw.isPreviewOnly,
          previewStartMs: raw.previewStartMs,
          previewEndMs: raw.previewEndMs,
          bitrate: raw.bitrate,
          quality: raw.quality,
          ...(fromCache ? { fromCache: true } : {}),
          expiresAt
        };
      })
  );

  ipcMain.handle(IPC_CHANNELS.CACHE_GET_STATS, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (!audioCache) {
        return { bytes: 0, files: 0, maxBytes: 0 };
      }
      return audioCache.getStats();
    })
  );

  ipcMain.handle(IPC_CHANNELS.CACHE_CLEAR, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (audioCache) {
        await audioCache.clear();
      }
      return true;
    })
  );

  ipcMain.handle(IPC_CHANNELS.CACHE_SET_MAX_MB, (e, maxMb: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validMaxMb = assertAudioCacheMaxMb(maxMb);
      const maxBytes = validMaxMb * 1024 * 1024;
      if (!audioCache) {
        return { bytes: 0, files: 0, maxBytes };
      }
      await audioCache.setMaxBytes(maxBytes);
      return audioCache.getStats();
    })
  );

  ipcMain.handle(IPC_CHANNELS.TRACK_GET_LYRICS, (e, provider: unknown, trackId: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertProviderId(provider);
      if (validProvider === 'local') {
        const validTrackId = assertLocalTrackId(trackId, 'trackId');
        if (!localLibrary) return [];
        await localLibrary.ensureScanned?.();
        return localLibrary.getTrackLyrics(validTrackId);
      }
      const validTrackId = assertProviderEntityId(validProvider, 'track', trackId, 'trackId');
      return registry.getLyrics(validProvider, validTrackId);
    })
  );

  ipcMain.handle(IPC_CHANNELS.LOCAL_PICK_FOLDER, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (!localLibrary) {
        throw new ProviderError('UNKNOWN_ERROR', '本地曲库服务不可用', 'local');
      }
      const win = getWindow();
      const dialogOptions: Electron.OpenDialogOptions = {
        title: '选择本地音乐文件夹',
        properties: ['openDirectory']
      };
      const picked =
        win && !win.isDestroyed()
          ? await dialog.showOpenDialog(win, dialogOptions)
          : await dialog.showOpenDialog(dialogOptions);
      if (picked.canceled || !picked.filePaths?.[0]) {
        return null;
      }
      return localLibrary.addFolder(picked.filePaths[0]);
    })
  );

  ipcMain.handle(IPC_CHANNELS.LOCAL_GET_LIBRARY, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (!localLibrary) return { folders: [], tracks: [] };
      return localLibrary.getOrScanSnapshot();
    })
  );

  ipcMain.handle(IPC_CHANNELS.LOCAL_REVEAL, (e, id: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const trackId = assertLocalTrackId(id, 'trackId');
      await localLibrary?.ensureScanned();
      const file = localLibrary?.resolveAuthorizedTrackFile(trackId);
      if (!file) throw new ProviderError('UNAVAILABLE_TRACK', '文件不可用，请重新扫描', 'local');
      shell.showItemInFolder(file.filePath);
      return true;
    })
  );

  ipcMain.handle(IPC_CHANNELS.LOCAL_RESCAN, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (!localLibrary) return { folders: [], tracks: [] };
      return localLibrary.rescan();
    })
  );

  ipcMain.handle(IPC_CHANNELS.LOCAL_REMOVE_FOLDER, (e, folderPath: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validPath = assertNonEmptyString(folderPath, 'folderPath', 4096);
      if (!localLibrary) return { folders: [], tracks: [] };
      const snap = await localLibrary.removeFolder(validPath);
      (audioProxy as { revokeUnauthorizedLocalFiles?: () => number }).revokeUnauthorizedLocalFiles?.();
      return snap;
    })
  );

  ipcMain.handle(IPC_CHANNELS.SYSTEM_GET_DIAGNOSTICS, (e) =>
    wrapResult(async () => {
      checkSender(e);
      const version = app.getVersion();
      const electronVersion = process.versions.electron || 'unknown';
      const platform = `${process.platform} (${process.arch})`;
      const logDir = logger ? logger.getLogDir() : path.join(app.getPath('userData'), 'logs');
      return {
        version,
        electronVersion,
        platform,
        logDir,
        isPackaged: Boolean(app.isPackaged)
      };
    })
  );

  ipcMain.handle(IPC_CHANNELS.SYSTEM_OPEN_LOGS_FOLDER, (e) =>
    wrapResult(async () => {
      checkSender(e);
      const logDir = logger ? logger.getLogDir() : path.join(app.getPath('userData'), 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const errMsg = await shell.openPath(logDir);
      if (errMsg) {
        logger?.log('warn', 'openLogsFolder failed', errMsg);
        throw new ProviderError('UNKNOWN_ERROR', `无法打开日志目录：${errMsg}`);
      }
      return true;
    })
  );

  ipcMain.handle(IPC_CHANNELS.SYSTEM_CHECK_UPDATES, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (!appUpdater) {
        return {
          status: 'unsupported' as const,
          currentVersion: app.getVersion(),
          message: '当前为开发模式或未配置在线更新源'
        };
      }
      return appUpdater.checkForUpdates();
    })
  );

  ipcMain.handle(IPC_CHANNELS.SYSTEM_INSTALL_UPDATE, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (!appUpdater) return false;
      return appUpdater.downloadAndInstall();
    })
  );

  ipcMain.handle(IPC_CHANNELS.STATE_LOAD, (e) =>
    wrapResult(async () => {
      checkSender(e);
      const saved = stateStore.load();
      // 本地代理每次启动都会分配新端口。按曲目 ID 重建地址，兼容旧版封面哈希。
      for (const track of saved?.queue ?? []) {
        if (track.provider === 'local' && track.coverUrl) {
          track.coverUrl = restoredLocalCoverUrl(track.id, audioProxy.getPort());
        }
      }
      return saved;
    })
  );
  ipcMain.handle(IPC_CHANNELS.STATE_SAVE, (e, state: unknown, rawQueueVersion?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const detailed = sanitizePersistedStateDetailed(state);
      if (!detailed) {
        throw new ProviderError('UNKNOWN_ERROR', '播放器状态格式非法');
      }
      const queueVersion = parseOptionalQueueVersion(rawQueueVersion);
      const saved =
        typeof stateStore.saveSanitizedAsync === 'function'
          ? await stateStore.saveSanitizedAsync(detailed.state, queueVersion)
          : typeof stateStore.saveSanitized === 'function'
            ? stateStore.saveSanitized(detailed.state, queueVersion)
            : stateStore.save(detailed.state, queueVersion);
      if (!saved) {
        throw new ProviderError('UNKNOWN_ERROR', '保存播放器状态失败');
      }
    })
  );
  ipcMain.on(IPC_CHANNELS.STATE_SAVE_SYNC, (e, state: unknown, rawQueueVersion?: unknown) => {
    try {
      checkSender(e);
      const detailed = sanitizePersistedStateDetailed(state);
      if (!detailed) {
        e.returnValue = false;
        return;
      }
      const queueVersion = parseOptionalQueueVersion(rawQueueVersion);
      e.returnValue =
        typeof stateStore.saveSanitized === 'function'
          ? stateStore.saveSanitized(detailed.state, queueVersion)
          : stateStore.save(detailed.state, queueVersion);
    } catch {
      e.returnValue = false;
    }
  });
  ipcMain.handle(IPC_CHANNELS.STATE_SAVE_META, (e, meta: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const safeMeta = assertPersistedMetaState(meta);
      return typeof stateStore.saveMetaAsync === 'function'
        ? stateStore.saveMetaAsync(safeMeta)
        : stateStore.saveMeta(safeMeta);
    })
  );
  ipcMain.on(IPC_CHANNELS.STATE_SAVE_META_SYNC, (e, meta: unknown) => {
    try {
      checkSender(e);
      const safeMeta = assertPersistedMetaState(meta);
      e.returnValue = stateStore.saveMeta(safeMeta);
    } catch {
      e.returnValue = { saved: false };
    }
  });
  ipcMain.on(IPC_CHANNELS.TRAY_UPDATE_STATE, (e, payload: unknown) => {
    try {
      checkSender(e);
      const safePayload = assertTrayPlaybackState(payload);
      onTrayStateUpdated?.(safePayload);
    } catch {
      // 单向托盘同步在鉴权或参数校验失败时静默忽略
    }
  });

  // 桌面歌词主控通道：仅允许主窗口开关、锁定与推流同步
  ipcMain.handle(IPC_CHANNELS.DESKTOP_LYRICS_SET_OPEN, (e, open: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validOpen = assertBoolean(open, 'open');
      return onDesktopLyricsSetOpen ? onDesktopLyricsSetOpen(validOpen) : false;
    })
  );
  ipcMain.handle(IPC_CHANNELS.DESKTOP_LYRICS_SET_LOCKED, (e, locked: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validLocked = assertBoolean(locked, 'locked');
      return onDesktopLyricsSetLocked ? onDesktopLyricsSetLocked(validLocked) : false;
    })
  );
  ipcMain.handle(IPC_CHANNELS.DESKTOP_LYRICS_RESET_BOUNDS, (e) =>
    wrapResult(async () => {
      checkSender(e);
      if (!onDesktopLyricsResetBounds) {
        throw new ProviderError('UNKNOWN_ERROR', '桌面歌词服务不可用');
      }
      return onDesktopLyricsResetBounds();
    })
  );
  ipcMain.on(IPC_CHANNELS.DESKTOP_LYRICS_PUSH_STATE, (e, payload: unknown) => {
    try {
      checkSender(e);
      const safePayload = assertDesktopLyricsPayload(payload);
      onDesktopLyricsPushState?.(safePayload);
    } catch {
      // 单向歌词推送在鉴权或参数校验失败时静默忽略
    }
  });

  // 桌面歌词受限控制通道：仅放行桌面歌词窗自身 webContents（最小权限隔离）
  ipcMain.on(IPC_CHANNELS.DESKTOP_LYRICS_COMMAND, (e, cmd: unknown) => {
    try {
      if (!getDesktopLyricsWindow) return;
      assertAuthorizedWindowSender(e, [getDesktopLyricsWindow], checkDesktopLyricsUrl);
      const validCmd = assertDesktopLyricsCommand(cmd);
      if (validCmd === 'play-pause' || validCmd === 'prev' || validCmd === 'next') {
        sendToWindow(IPC_CHANNELS.EVENT_MEDIA_ACTION, validCmd);
      }
      onDesktopLyricsCommand?.(validCmd);
    } catch {
      // 非法来源或非法指令静默丢弃
    }
  });

  // 桌面歌词指针拖拽位移通道：仅放行桌面歌词窗自身，严格校验有限数值并做范围钳制
  ipcMain.on(IPC_CHANNELS.DESKTOP_LYRICS_MOVE_BY, (e, dx: unknown, dy: unknown) => {
    try {
      if (!getDesktopLyricsWindow) return;
      assertAuthorizedWindowSender(e, [getDesktopLyricsWindow], checkDesktopLyricsUrl);
      const delta = assertDesktopLyricsMoveDelta(dx, dy);
      onDesktopLyricsMoveBy?.(delta.dx, delta.dy);
    } catch {
      // 非法来源或非有限数值静默丢弃
    }
  });

  // 桌面歌词边缘/角点缩放通道：仅放行桌面歌词窗自身，严格校验缩放方向与有限数值
  ipcMain.on(
    IPC_CHANNELS.DESKTOP_LYRICS_RESIZE_BY,
    (e, edge: unknown, dx: unknown, dy: unknown) => {
      try {
        if (!getDesktopLyricsWindow) return;
        assertAuthorizedWindowSender(e, [getDesktopLyricsWindow], checkDesktopLyricsUrl);
        const args = assertDesktopLyricsResizeArgs(edge, dx, dy);
        onDesktopLyricsResizeBy?.(args.edge, args.dx, args.dy);
      } catch {
        // 非法来源、非法方向或非有限数值静默丢弃
      }
    }
  );

  // 托盘弹窗受限控制通道：仅放行托盘弹窗自身 webContents，严格校验控制指令与 seek 数值
  ipcMain.on(IPC_CHANNELS.TRAY_MENU_COMMAND, (e, cmd: unknown) => {
    try {
      if (!getTrayMenuWindow) return;
      assertAuthorizedWindowSender(e, [getTrayMenuWindow], checkTrayMenuUrl);
      const validCmd = assertTrayMenuCommand(cmd);
      onTrayMenuCommand?.(validCmd);
    } catch {
      // 非法来源或非法指令静默丢弃
    }
  });
}
