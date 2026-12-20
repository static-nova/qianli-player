import { sanitizePlaybackRate } from '@shared/audio-eq';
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
  PersistedPlayerState,
  ProviderId,
  SearchType,
  SystemSettingsPayload,
  ThemeMode,
  ThemePreference
} from '@shared/types';
import type { LocalLibrary } from '@main/local/local-library';
import { ProviderError } from '@main/providers/provider.interface';
import type { ProviderRegistry } from '@main/providers/registry';
import type { AudioDiskCache } from '@main/proxy/audio-cache';
import type { AudioProxyServer } from '@main/proxy/audio-proxy';
import { sanitizePersistedState, type StateStore } from '@main/storage/state-store';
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
const NUMERIC_ID_RE = /^\d{1,24}$/;
const LOCAL_TRACK_ID_RE = /^[a-f0-9]{16,64}$/;

export interface IpcSenderEventLike {
  sender: unknown;
  senderFrame?: { url?: string } | null;
}

/** 校验 IPC 请求必须来自允许的窗口列表之一且来源帧属于本应用受信任源。 */
export function assertAuthorizedWindowSender(
  event: IpcSenderEventLike,
  getAllowedWindows: Array<() => BrowserWindow | null>,
  allowedUrlCheck: (url: string) => boolean = isAllowedAppNavigation
): void {
  const matched = getAllowedWindows.some((getWin) => {
    const win = getWin();
    return Boolean(win && !win.isDestroyed() && event.sender === win.webContents);
  });
  if (!matched) {
    throw new ProviderError('UNKNOWN_ERROR', '未授权的 IPC 调用来源');
  }
  const frameUrl = event.senderFrame?.url ?? '';
  if (!frameUrl || !allowedUrlCheck(frameUrl)) {
    throw new ProviderError('UNKNOWN_ERROR', '非法的 IPC 来源帧');
  }
}

/** 校验 IPC 请求必须来自当前主窗口且来源帧属于本应用受信任源。 */
export function assertAuthorizedSender(
  event: IpcSenderEventLike,
  getWindow: () => BrowserWindow | null,
  allowedUrlCheck: (url: string) => boolean = isAllowedAppNavigation
): void {
  assertAuthorizedWindowSender(event, [getWindow], allowedUrlCheck);
}

export function assertOnlineProviderId(value: unknown): OnlineProviderId {
  if (value === 'netease') return value;
  throw new ProviderError('UNKNOWN_ERROR', '不支持的在线音乐平台');
}

export function assertProviderId(value: unknown): ProviderId {
  if (value === 'netease' || value === 'local') return value;
  throw new ProviderError('UNKNOWN_ERROR', '不支持的音乐平台');
}

export function assertLocalTrackId(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 参数格式非法`);
  }
  const trimmed = value.trim();
  if (!LOCAL_TRACK_ID_RE.test(trimmed)) {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 必须为有效的本地曲目 ID`);
  }
  return trimmed;
}

export function assertSearchScope(value: unknown): OnlineProviderId | 'all' {
  if (value === 'netease' || value === 'all') return value;
  throw new ProviderError('UNKNOWN_ERROR', '不支持的搜索范围');
}

export function assertSearchType(value: unknown): SearchType {
  if (value === 'song' || value === 'playlist' || value === 'album' || value === 'artist') {
    return value;
  }
  throw new ProviderError('UNKNOWN_ERROR', '不支持的搜索分类');
}

export function assertNumericId(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 参数格式非法`);
  }
  const trimmed = value.trim();
  if (!NUMERIC_ID_RE.test(trimmed)) {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 必须为有效数字 ID`);
  }
  return trimmed;
}

export function assertNonEmptyString(value: unknown, fieldName: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 参数必须为字符串`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 不能为空`);
  }
  if (trimmed.length > maxLength) {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 长度超出限制`);
  }
  return trimmed;
}

export function assertOptionalString(value: unknown, fieldName: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 参数必须为字符串`);
  }
  if (value.length > maxLength) {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 长度超出限制`);
  }
  return value;
}

export function assertBoolean(value: unknown, fieldName: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 参数必须为布尔值`);
  }
  return value;
}

export function assertBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  fieldName: string
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 必须为 ${min}~${max} 之间的整数`);
  }
  return value;
}

export function assertThemeMode(value: unknown): ThemeMode {
  if (value === 'dark' || value === 'light') return value;
  throw new ProviderError('UNKNOWN_ERROR', '不支持的主题模式');
}

export function assertSystemSettingsPayload(value: unknown): SystemSettingsPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProviderError('UNKNOWN_ERROR', '系统设置参数格式非法');
  }
  const obj = value as Record<string, unknown>;
  const themePreference = obj.themePreference;
  if (themePreference !== 'dark' && themePreference !== 'light' && themePreference !== 'system') {
    throw new ProviderError('UNKNOWN_ERROR', '不支持的主题偏好');
  }
  const windowMaterial = obj.windowMaterial;
  if (!isWindowMaterial(windowMaterial)) {
    throw new ProviderError('UNKNOWN_ERROR', '不支持的窗口材质');
  }
  const closeAction = obj.closeAction;
  if (closeAction !== 'tray' && closeAction !== 'quit') {
    throw new ProviderError('UNKNOWN_ERROR', '不支持的关闭窗口行为');
  }
  const launchAtLogin = assertBoolean(obj.launchAtLogin, 'launchAtLogin');
  const startMinimizedToTray = assertBoolean(obj.startMinimizedToTray, 'startMinimizedToTray');
  const globalMediaShortcuts = assertBoolean(obj.globalMediaShortcuts, 'globalMediaShortcuts');

  return {
    themePreference: themePreference as ThemePreference,
    windowMaterial,
    closeAction: closeAction as CloseAction,
    launchAtLogin,
    startMinimizedToTray,
    globalMediaShortcuts
  };
}

function applyLoginItemSettings(launchAtLogin: boolean, startMinimizedToTray: boolean): void {
  if (typeof app.setLoginItemSettings !== 'function') return;
  const hiddenArgs = startMinimizedToTray ? ['--hidden'] : [];
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({
        openAtLogin: launchAtLogin,
        args: hiddenArgs
      });
    } else {
      app.setLoginItemSettings({
        openAtLogin: launchAtLogin,
        path: process.execPath,
        args: [path.resolve(app.getAppPath()), ...hiddenArgs]
      });
    }
  } catch (err) {
    console.warn('[qianli] Failed to update login item settings:', err);
  }
}

export function assertOptionalAudioQuality(value: unknown): AudioQuality | undefined {
  if (value === undefined) return undefined;
  const parsed = parseAudioQuality(value);
  if (!parsed) {
    throw new ProviderError('UNKNOWN_ERROR', '不支持的音质参数');
  }
  return parsed;
}

export function assertAudioCacheMaxMb(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 4096) {
    throw new ProviderError('UNKNOWN_ERROR', '缓存上限必须为 0~4096 之间的整数（MB）');
  }
  return value;
}

export function assertPersistedState(value: unknown): PersistedPlayerState {
  const sanitized = sanitizePersistedState(value);
  if (!sanitized) {
    throw new ProviderError('UNKNOWN_ERROR', '播放器状态格式非法');
  }
  const bytes = Buffer.byteLength(JSON.stringify(sanitized), 'utf-8');
  if (bytes > MAX_STATE_BYTES) {
    throw new ProviderError('UNKNOWN_ERROR', '播放器状态体积超出限制');
  }
  return sanitized;
}

const SAFE_TRAY_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;
const MAX_TRAY_TIME_MS = 24 * 60 * 60 * 1000;

function sanitizeTrayCoverUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://127.0.0.1:') ||
    trimmed.startsWith('data:image/')
  ) {
    return trimmed;
  }
  return undefined;
}

function sanitizeTrayAmbientColors(value: unknown): [string, string] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const c0 = typeof value[0] === 'string' ? value[0].trim() : '';
  const c1 = typeof value[1] === 'string' ? value[1].trim() : '';
  if (
    c0.length > 40 ||
    c1.length > 40 ||
    !SAFE_TRAY_COLOR_RE.test(c0) ||
    !SAFE_TRAY_COLOR_RE.test(c1)
  ) {
    return undefined;
  }
  return [c0, c1];
}

export function assertTrayPlaybackState(value: unknown): TrayPlaybackState {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ProviderError('UNKNOWN_ERROR', '托盘播放状态参数格式非法');
  }
  const obj = value as Record<string, unknown>;
  const rawTitle = assertNonEmptyString(obj.title, 'title', 200);
  const title = rawTitle.replace(/[\r\n\t]+/g, ' ').trim();
  if (!title) {
    throw new ProviderError('UNKNOWN_ERROR', 'title 不能为空');
  }
  const artist = assertOptionalString(obj.artist, 'artist', 200)
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  const isPlaying = assertBoolean(obj.isPlaying, 'isPlaying');
  const isLiked = assertBoolean(obj.isLiked, 'isLiked');

  const result: NonNullable<TrayPlaybackState> = { title, artist, isPlaying, isLiked };

  if (obj.canLike !== undefined) {
    result.canLike = assertBoolean(obj.canLike, 'canLike');
  }
  if (obj.coverUrl !== undefined) {
    const safeCover = sanitizeTrayCoverUrl(obj.coverUrl);
    if (safeCover) {
      result.coverUrl = safeCover;
    }
  }
  if (obj.ambientColors !== undefined) {
    const safeColors = sanitizeTrayAmbientColors(obj.ambientColors);
    if (safeColors) {
      result.ambientColors = safeColors;
    }
  }
  if (obj.playbackRate !== undefined) result.playbackRate = sanitizePlaybackRate(obj.playbackRate);
  if (obj.currentTimeMs !== undefined) {
    if (typeof obj.currentTimeMs !== 'number' || !Number.isFinite(obj.currentTimeMs)) {
      throw new ProviderError('UNKNOWN_ERROR', 'currentTimeMs 参数非法');
    }
    result.currentTimeMs = Math.max(0, Math.min(MAX_TRAY_TIME_MS, Math.round(obj.currentTimeMs)));
  }
  if (obj.durationMs !== undefined) {
    if (typeof obj.durationMs !== 'number' || !Number.isFinite(obj.durationMs)) {
      throw new ProviderError('UNKNOWN_ERROR', 'durationMs 参数非法');
    }
    result.durationMs = Math.max(0, Math.min(MAX_TRAY_TIME_MS, Math.round(obj.durationMs)));
  }
  if (obj.canSeek !== undefined) {
    result.canSeek = assertBoolean(obj.canSeek, 'canSeek');
  }
  if (obj.updatedAt !== undefined) {
    if (typeof obj.updatedAt !== 'number' || !Number.isFinite(obj.updatedAt) || obj.updatedAt < 0) {
      throw new ProviderError('UNKNOWN_ERROR', 'updatedAt 参数非法');
    }
    result.updatedAt = Math.round(obj.updatedAt);
  }

  return result;
}

export function assertTrayMenuCommand(value: unknown): TrayMenuCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProviderError('UNKNOWN_ERROR', '托盘弹窗控制指令格式非法');
  }
  const obj = value as Record<string, unknown>;
  const type = obj.type;
  if (
    type === 'ready' ||
    type === 'load-failed' ||
    type === 'play-pause' ||
    type === 'prev' ||
    type === 'next' ||
    type === 'toggle-like' ||
    type === 'toggle-desktop-lyrics' ||
    type === 'toggle-desktop-lyrics-lock' ||
    type === 'show-main-window' ||
    type === 'quit-app' ||
    type === 'close-menu'
  ) {
    return { type };
  }
  if (type === 'seek') {
    if (typeof obj.timeMs !== 'number' || !Number.isFinite(obj.timeMs)) {
      throw new ProviderError('UNKNOWN_ERROR', '托盘进度跳转时间非法');
    }
    return {
      type: 'seek',
      timeMs: Math.max(0, Math.min(MAX_TRAY_TIME_MS, Math.round(obj.timeMs)))
    };
  }
  throw new ProviderError('UNKNOWN_ERROR', '不支持的托盘弹窗控制指令');
}

export function assertDesktopLyricsCommand(value: unknown): DesktopLyricsCommand {
  if (
    value === 'drag-start' ||
    value === 'play-pause' ||
    value === 'prev' ||
    value === 'next' ||
    value === 'close' ||
    value === 'toggle-lock' ||
    value === 'font-up' ||
    value === 'font-down'
  ) {
    return value;
  }
  throw new ProviderError('UNKNOWN_ERROR', '不支持的桌面歌词控制指令');
}

const VALID_DESKTOP_LYRICS_RESIZE_EDGES = new Set<DesktopLyricsResizeEdge>([
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw'
]);

const MAX_DESKTOP_LYRICS_MOVE_DELTA = 2000;

export function assertDesktopLyricsMoveDelta(
  dx: unknown,
  dy: unknown
): { dx: number; dy: number } {
  if (
    typeof dx !== 'number' ||
    typeof dy !== 'number' ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy)
  ) {
    throw new ProviderError('UNKNOWN_ERROR', '桌面歌词位移参数必须为有限数值');
  }
  return {
    dx: Math.max(-MAX_DESKTOP_LYRICS_MOVE_DELTA, Math.min(MAX_DESKTOP_LYRICS_MOVE_DELTA, Math.round(dx))),
    dy: Math.max(-MAX_DESKTOP_LYRICS_MOVE_DELTA, Math.min(MAX_DESKTOP_LYRICS_MOVE_DELTA, Math.round(dy)))
  };
}

export function assertDesktopLyricsResizeArgs(
  edge: unknown,
  dx: unknown,
  dy: unknown
): { edge: DesktopLyricsResizeEdge; dx: number; dy: number } {
  if (
    typeof edge !== 'string' ||
    !VALID_DESKTOP_LYRICS_RESIZE_EDGES.has(edge as DesktopLyricsResizeEdge)
  ) {
    throw new ProviderError('UNKNOWN_ERROR', '不支持的桌面歌词缩放方向');
  }
  const delta = assertDesktopLyricsMoveDelta(dx, dy);
  return {
    edge: edge as DesktopLyricsResizeEdge,
    ...delta
  };
}

export function assertDesktopLyricsPayload(value: unknown): DesktopLyricsPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProviderError('UNKNOWN_ERROR', '桌面歌词同步数据格式非法');
  }
  const obj = value as Record<string, unknown>;
  const trackTitle = assertOptionalString(obj.trackTitle, 'trackTitle', 300);
  const artist = assertOptionalString(obj.artist, 'artist', 300);
  const isPlaying = assertBoolean(obj.isPlaying, 'isPlaying');
  const currentLine = assertOptionalString(obj.currentLine, 'currentLine', 500);
  const nextLine = assertOptionalString(obj.nextLine, 'nextLine', 500);
  const translation =
    obj.translation === undefined
      ? undefined
      : assertOptionalString(obj.translation, 'translation', 500);

  let words: LyricWord[] | undefined;
  if (obj.words !== undefined) {
    if (!Array.isArray(obj.words)) {
      throw new ProviderError('UNKNOWN_ERROR', 'words 必须为数组');
    }
    words = [];
    for (const item of obj.words.slice(0, 200)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const w = item as Record<string, unknown>;
      if (
        typeof w.startMs === 'number' &&
        Number.isFinite(w.startMs) &&
        typeof w.durationMs === 'number' &&
        Number.isFinite(w.durationMs) &&
        typeof w.text === 'string' &&
        w.text.length <= 64
      ) {
        words.push({
          startMs: Math.max(0, w.startMs),
          durationMs: Math.max(0, w.durationMs),
          text: w.text
        });
      }
    }
  }

  const lineStartMs =
    typeof obj.lineStartMs === 'number' && Number.isFinite(obj.lineStartMs)
      ? Math.max(0, obj.lineStartMs)
      : undefined;
  const lineEndMs =
    typeof obj.lineEndMs === 'number' && Number.isFinite(obj.lineEndMs)
      ? Math.max(0, obj.lineEndMs)
      : undefined;
  const currentTimeMs =
    typeof obj.currentTimeMs === 'number' && Number.isFinite(obj.currentTimeMs)
      ? Math.max(0, obj.currentTimeMs)
      : 0;
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now();
  const locked = assertBoolean(obj.locked, 'locked');
  const fontSize = sanitizeDesktopLyricsFontSize(obj.fontSize);
  const opacity = sanitizeDesktopLyricsOpacity(obj.opacity);
  const theme = assertThemeMode(obj.theme);

  return {
    trackTitle,
    artist,
    isPlaying,
    currentLine,
    nextLine,
    ...(translation !== undefined ? { translation } : {}),
    ...(words && words.length > 0 ? { words } : {}),
    ...(lineStartMs !== undefined ? { lineStartMs } : {}),
    ...(lineEndMs !== undefined ? { lineEndMs } : {}),
    currentTimeMs,
    ...(obj.playbackRate !== undefined ? { playbackRate: sanitizePlaybackRate(obj.playbackRate) } : {}),
    updatedAt,
    locked,
    fontSize,
    opacity,
    theme
  };
}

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

  async function wrapResult<T>(fn: () => Promise<T>): Promise<AppResult<T>> {
    try {
      return { ok: true, data: await fn() };
    } catch (err) {
      if (err instanceof ProviderError) {
        if (err.code === 'AUTH_EXPIRED') {
          sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, {
            provider: err.provider ?? 'netease',
            loggedIn: false,
            expired: true
          });
        }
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
    assertAuthorizedSender(e, getWindow, allowedUrlCheck);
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
      applyLoginItemSettings(valid.launchAtLogin, valid.startMinimizedToTray);
      onThemeUpdated?.(effectiveTheme);
      onSystemSettingsChanged?.(valid);
      return {
        effectiveTheme,
        launchAtLogin: valid.launchAtLogin
      };
    })
  );

  ipcMain.handle(IPC_CHANNELS.AUTH_GET_ALL, (e) =>
    wrapResult(async () => {
      checkSender(e);
      return registry.getAllAuthStatus();
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_START, (e) =>
    wrapResult(async () => {
      checkSender(e);
      return registry.netease.startQrLogin();
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, (e, key: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validKey = assertNonEmptyString(key, 'key', 256);
      const res = await registry.netease.pollQrLogin(validKey);
      if (res.status === 'confirmed' && res.authStatus?.loggedIn) {
        sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, res.authStatus);
      }
      return res;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_SET_COOKIE, (e, provider: unknown, cookie: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertOnlineProviderId(provider);
      const validCookie = assertNonEmptyString(cookie, 'cookie', 16_384);
      const status = await registry.get(validProvider).setManualCookie(validCookie);
      if (status.loggedIn) {
        sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      }
      return status;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_LOGOUT, (e, provider: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertOnlineProviderId(provider);
      const status = await registry.get(validProvider).logout();
      sendToWindow(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      return status;
    })
  );

  ipcMain.handle(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, (e, provider: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validProvider = assertOnlineProviderId(provider);
      return registry.getUserPlaylists(validProvider);
    })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS,
    (e, provider: unknown, playlistId: unknown, limit?: unknown, offset?: unknown) => {
      let total: number | undefined;
      return wrapResult(async () => {
        checkSender(e);
        const validProvider = assertOnlineProviderId(provider);
        const validPlaylistId = assertNumericId(playlistId, 'playlistId');
        const validLimit = assertBoundedInt(limit, 100, 1, 1000, 'limit');
        const validOffset = assertBoundedInt(offset, 0, 0, 100_000, 'offset');
        return registry.getPlaylistTracks(validProvider, validPlaylistId, validLimit, validOffset, count => { total = count; });
      }).then(result => ({ ...result, total }));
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
        const validTrackId = assertNumericId(trackId, 'trackId');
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
        const validPlaylistId = assertNumericId(playlistId, 'playlistId');
        const validTrackId = assertNumericId(trackId, 'trackId');
        return registry.addTrackToPlaylist(validProvider, validPlaylistId, validTrackId);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_CREATE_PLAYLIST,
    (e, name: unknown, privacy?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validName = assertNonEmptyString(name, 'name', 80);
        const validPrivacy = privacy === undefined ? false : assertBoolean(privacy, 'privacy');
        return registry.createPlaylist(validName, validPrivacy);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_RENAME_PLAYLIST,
    (e, playlistId: unknown, name: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validPlaylistId = assertNumericId(playlistId, 'playlistId');
        const validName = assertNonEmptyString(name, 'name', 80);
        return registry.renamePlaylist(validPlaylistId, validName);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_DELETE_PLAYLIST,
    (e, playlistId: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validPlaylistId = assertNumericId(playlistId, 'playlistId');
        return registry.deletePlaylist(validPlaylistId);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_REMOVE_FROM_PLAYLIST,
    (e, playlistId: unknown, trackId: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validPlaylistId = assertNumericId(playlistId, 'playlistId');
        const validTrackId = assertNumericId(trackId, 'trackId');
        return registry.removeTrackFromPlaylist(validPlaylistId, validTrackId);
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_SUBSCRIBE_PLAYLIST,
    (e, playlistId: unknown, subscribe: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validPlaylistId = assertNumericId(playlistId, 'playlistId');
        const validSubscribe = assertBoolean(subscribe, 'subscribe');
        return registry.toggleSubscribePlaylist(validPlaylistId, validSubscribe);
      })
  );
  ipcMain.handle(IPC_CHANNELS.DISCOVER_GET_HOME, (e) =>
    wrapResult(async () => {
      checkSender(e);
      return registry.getHomeDiscover();
    })
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_TRACKS, (e, keyword: unknown, provider: unknown, limit?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validKeyword = assertOptionalString(keyword, 'keyword', 500);
      const validScope = assertSearchScope(provider);
      const validLimit = assertBoundedInt(limit, 25, 1, 100, 'limit');
      return registry.search(validKeyword, validScope, validLimit);
    })
  );
  ipcMain.handle(
    IPC_CHANNELS.SEARCH_COMPOSITE,
    (e, keyword: unknown, type: unknown, limit?: unknown, offset?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validKeyword = assertOptionalString(keyword, 'keyword', 500);
        const validType = assertSearchType(type);
        const validLimit = assertBoundedInt(limit, 30, 1, 100, 'limit');
        const validOffset = assertBoundedInt(offset, 0, 0, 100_000, 'offset');
        return registry.searchComposite(validKeyword, validType, validLimit, validOffset);
      })
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_SUGGEST, (e, keyword: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validKeyword = assertOptionalString(keyword, 'keyword', 200);
      return registry.getSearchSuggestions(validKeyword);
    })
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_HOT, (e) =>
    wrapResult(async () => {
      checkSender(e);
      return registry.getHotSearches();
    })
  );
  ipcMain.handle(IPC_CHANNELS.SHARE_RESOLVE, (e, url: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validUrl = assertNonEmptyString(url, 'url', 2048);
      return registry.resolveShareUrl(validUrl);
    })
  );

  ipcMain.handle(IPC_CHANNELS.ARTIST_GET_DETAIL, (e, artistId: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validArtistId = assertNumericId(artistId, 'artistId');
      return registry.getArtistDetail(validArtistId);
    })
  );
  ipcMain.handle(IPC_CHANNELS.ALBUM_GET_DETAIL, (e, albumId: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validAlbumId = assertNumericId(albumId, 'albumId');
      return registry.getAlbumDetail(validAlbumId);
    })
  );
  ipcMain.handle(IPC_CHANNELS.DISCOVER_GET_TOPLISTS, (e) =>
    wrapResult(async () => {
      checkSender(e);
      return registry.getToplists();
    })
  );
  ipcMain.handle(IPC_CHANNELS.FM_GET_NEXT, (e) =>
    wrapResult(async () => {
      checkSender(e);
      return registry.getPersonalFm();
    })
  );
  ipcMain.handle(IPC_CHANNELS.FM_TRASH, (e, trackId: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validTrackId = assertNumericId(trackId, 'trackId');
      return registry.trashPersonalFm(validTrackId);
    })
  );
  ipcMain.handle(IPC_CHANNELS.CLOUD_GET_TRACKS, (e, limit?: unknown, offset?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validLimit = assertBoundedInt(limit, 50, 1, 200, 'limit');
      const validOffset = assertBoundedInt(offset, 0, 0, 100_000, 'offset');
      return registry.getUserCloud(validLimit, validOffset);
    })
  );
  ipcMain.handle(IPC_CHANNELS.RECENT_GET_SONGS, (e, limit?: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const validLimit = assertBoundedInt(limit, 100, 1, 300, 'limit');
      return registry.getRecentPlayed(validLimit);
    })
  );
  ipcMain.handle(
    IPC_CHANNELS.TRACK_SCROBBLE,
    (e, trackId: unknown, sourceId?: unknown, timeSec?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validTrackId = assertNumericId(trackId, 'trackId');
        const validSourceId =
          sourceId === undefined || sourceId === '' ? '0' : assertNumericId(sourceId, 'sourceId');
        const validTimeSec = assertBoundedInt(timeSec, 30, 1, 86_400, 'timeSec');
        return registry.scrobbleTrack(validTrackId, validSourceId, validTimeSec);
      })
  );

  ipcMain.handle(
    IPC_CHANNELS.TRACK_GET_STREAM,
    (e, provider: unknown, trackId: unknown, quality?: unknown) =>
      wrapResult(async () => {
        checkSender(e);
        const validProvider = assertProviderId(provider);
        if (validProvider === 'local') {
          const validTrackId = assertLocalTrackId(trackId, 'trackId');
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

        const validTrackId = assertNumericId(trackId, 'trackId');
        const validQuality = assertOptionalAudioQuality(quality);
        const raw = await registry.resolveRawStream(validProvider, validTrackId, validQuality);
        // 30 秒 VIP 试听流绝不写入正式曲目缓存键，避免开通 VIP 后命中旧试听片段
        const cacheKey = !raw.isPreviewOnly && raw.quality
          ? `v2:${validProvider}:${validTrackId}:${raw.quality}`
          : undefined;
        const { streamUrl, expiresAt } = audioProxy.registerStream(
          raw.url,
          raw.headers,
          undefined,
          cacheKey ? { cacheKey } : undefined
        );
        return {
          streamUrl,
          isPreviewOnly: raw.isPreviewOnly,
          previewStartMs: raw.previewStartMs,
          previewEndMs: raw.previewEndMs,
          bitrate: raw.bitrate,
          quality: raw.quality,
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
      const validTrackId = assertNumericId(trackId, 'trackId');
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
      return localLibrary.removeFolder(validPath);
    })
  );

  ipcMain.handle(IPC_CHANNELS.SYSTEM_GET_DIAGNOSTICS, (e) =>
    wrapResult(async () => {
      checkSender(e);
      const version = typeof app.getVersion === 'function' ? app.getVersion() : '0.1.0';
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
          currentVersion: typeof app.getVersion === 'function' ? app.getVersion() : '0.1.0',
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
  ipcMain.handle(IPC_CHANNELS.STATE_SAVE, (e, state: unknown) =>
    wrapResult(async () => {
      checkSender(e);
      const safeState = assertPersistedState(state);
      if (!stateStore.save(safeState)) {
        throw new ProviderError('UNKNOWN_ERROR', '保存播放器状态失败');
      }
    })
  );
  ipcMain.on(IPC_CHANNELS.STATE_SAVE_SYNC, (e, state: unknown) => {
    try {
      checkSender(e);
      const safeState = assertPersistedState(state);
      e.returnValue = stateStore.save(safeState);
    } catch {
      e.returnValue = false;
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
      assertAuthorizedWindowSender(e, [getDesktopLyricsWindow], allowedUrlCheck);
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
      assertAuthorizedWindowSender(e, [getDesktopLyricsWindow], allowedUrlCheck);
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
        assertAuthorizedWindowSender(e, [getDesktopLyricsWindow], allowedUrlCheck);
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
      assertAuthorizedWindowSender(e, [getTrayMenuWindow], allowedUrlCheck);
      const validCmd = assertTrayMenuCommand(cmd);
      onTrayMenuCommand?.(validCmd);
    } catch {
      // 非法来源或非法指令静默丢弃
    }
  });
}
