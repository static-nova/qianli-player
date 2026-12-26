import { isOnlineProviderId, isProviderId, PROVIDER_DESCRIPTORS, type ProviderDescriptor } from '@shared/providers';
import { sanitizePlaybackRate } from '@shared/audio-eq';
import { DISPLAY_TEXT_LIMITS, truncateDisplayText } from '@shared/display-text';
import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import { parseAudioQuality } from '@shared/audio-quality';
import type { TrayMenuCommand, TrayPlaybackState } from '@shared/ipc-channels';
import { sanitizeDesktopLyricsFontSize, sanitizeDesktopLyricsOpacity } from '@shared/settings';
import {
  isWindowMaterial,
  MAX_PLAYER_STATE_BYTES as MAX_STATE_BYTES,
  type AudioQuality,
  type CloseAction,
  type DesktopLyricsCommand,
  type DesktopLyricsPayload,
  type DesktopLyricsResizeEdge,
  type LyricWord,
  type OnlineProviderId,
  type PersistedPlayerMetaState,
  type PersistedPlayerState,
  type ProviderId,
  type SearchType,
  type SystemSettingsPayload,
  type ThemeMode,
  type ThemePreference
} from '@shared/types';
import { ProviderError, type RawStreamResult } from '@main/providers/provider.interface';
import {
  sanitizePersistedMetaState,
  sanitizePersistedState,
  sanitizePersistedStateDetailed
} from '@main/storage/state-store';
import { isAllowedAppNavigation } from '@main/window/main-window';

const NUMERIC_ID_RE = PROVIDER_DESCRIPTORS.netease.idPatterns.track;
const LOCAL_TRACK_ID_RE = /^[a-f0-9]{16,64}$/;

export interface IpcSenderFrameLike {
  url?: string;
  parent?: unknown;
  top?: unknown;
  isMainFrame?: boolean;
}

export interface IpcSenderEventLike {
  sender: unknown;
  senderFrame?: IpcSenderFrameLike | null;
}

/** 校验 IPC 请求必须来自允许的窗口列表之一、为主帧且来源帧属于本应用受信任源。 */
export function assertAuthorizedWindowSender(
  event: IpcSenderEventLike,
  getAllowedWindows: Array<() => BrowserWindow | null>,
  allowedUrlCheck: (url: string) => boolean = isAllowedAppNavigation
): void {
  const matchedWin = getAllowedWindows
    .map((getWin) => getWin())
    .find((win) => Boolean(win && !win.isDestroyed() && event.sender === win.webContents));
  if (!matchedWin) {
    throw new ProviderError('UNKNOWN_ERROR', '未授权的 IPC 调用来源');
  }
  const frame = event.senderFrame;
  if (!frame) {
    throw new ProviderError('UNKNOWN_ERROR', '非法的 IPC 来源帧');
  }
  const wcWithMainFrame = matchedWin.webContents as unknown as { mainFrame?: unknown };
  if (wcWithMainFrame && 'mainFrame' in wcWithMainFrame && wcWithMainFrame.mainFrame != null) {
    if (frame !== wcWithMainFrame.mainFrame) {
      throw new ProviderError('UNKNOWN_ERROR', '非法的 IPC 来源帧');
    }
  }
  if (
    frame.isMainFrame === false ||
    (frame.parent !== undefined && frame.parent !== null) ||
    (frame.top !== undefined && frame.top !== frame)
  ) {
    throw new ProviderError('UNKNOWN_ERROR', '非法的 IPC 来源帧');
  }
  const frameUrl = frame.url ?? '';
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
  if (isOnlineProviderId(value)) return value;
  throw new ProviderError('UNKNOWN_ERROR', '不支持的在线音乐平台');
}

export function providerArgs(provider: unknown): [] | [OnlineProviderId] {
  return provider === undefined ? [] : [assertOnlineProviderId(provider)];
}

export function assertProviderEntityId(
  provider: OnlineProviderId,
  kind: keyof ProviderDescriptor['idPatterns'],
  value: unknown,
  fieldName: string
): string {
  const id = assertNonEmptyString(value, fieldName, 64);
  if (!PROVIDER_DESCRIPTORS[assertOnlineProviderId(provider)].idPatterns[kind].test(id)) {
    throw new ProviderError('UNKNOWN_ERROR', `${fieldName} 必须为有效的平台 ID`, provider);
  }
  return id;
}

export function assertProviderId(value: unknown): ProviderId {
  if (isProviderId(value)) return value;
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
  if (isOnlineProviderId(value) || value === 'all') return value;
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

export interface ResolvedLoginItemTarget {
  ok: true;
  path: string;
  args: string[];
  mode: 'dev' | 'installed' | 'portable';
}

export interface UnresolvedLoginItemTarget {
  ok: false;
  error: string;
  mode: 'portable';
}

/** 统一解析开发态、NSIS 安装版与便携版（校验 PORTABLE_EXECUTABLE_FILE）的登录自启目标路径与参数。 */
export function resolveLoginItemTarget(
  startMinimizedToTray: boolean,
  env: NodeJS.ProcessEnv = process.env
): ResolvedLoginItemTarget | UnresolvedLoginItemTarget {
  const hiddenArgs = startMinimizedToTray ? ['--hidden'] : [];
  if (!app.isPackaged) {
    return {
      ok: true,
      path: process.execPath,
      args: [path.resolve(app.getAppPath()), ...hiddenArgs],
      mode: 'dev'
    };
  }
  const hasPortableEnv = Boolean(env.PORTABLE_EXECUTABLE_FILE?.trim() || env.PORTABLE_EXECUTABLE_DIR?.trim());
  if (hasPortableEnv) {
    const portableExe = env.PORTABLE_EXECUTABLE_FILE?.trim() ?? '';
    const isValidExt = process.platform === 'win32' ? /\.exe$/i.test(portableExe) : true;
    let existsFile = false;
    if (portableExe && path.isAbsolute(portableExe) && isValidExt) {
      try {
        existsFile = fs.existsSync(portableExe) && fs.statSync(portableExe).isFile();
      } catch {
        existsFile = false;
      }
    }
    if (!existsFile) {
      return {
        ok: false,
        mode: 'portable',
        error: '便携版未找到有效的外层启动程序路径，无法设置开机自启动'
      };
    }
    return {
      ok: true,
      path: portableExe,
      args: hiddenArgs,
      mode: 'portable'
    };
  }
  return {
    ok: true,
    path: process.execPath,
    args: hiddenArgs,
    mode: 'installed'
  };
}

export function applyLoginItemSettings(
  launchAtLogin: boolean,
  startMinimizedToTray: boolean,
  env: NodeJS.ProcessEnv = process.env
): { launchAtLogin: boolean; launchAtLoginError?: string } {
  const target = resolveLoginItemTarget(startMinimizedToTray, env);
  if (!target.ok) {
    if (!launchAtLogin) return { launchAtLogin: false };
    return { launchAtLogin: false, launchAtLoginError: target.error };
  }
  if (typeof app.setLoginItemSettings !== 'function') {
    return launchAtLogin
      ? { launchAtLogin: false, launchAtLoginError: '当前运行环境不支持开机自启动设置' }
      : { launchAtLogin: false };
  }

  let writeError: string | undefined;
  try {
    app.setLoginItemSettings({
      openAtLogin: launchAtLogin,
      path: target.path,
      args: target.args
    });
  } catch (err) {
    console.warn('[qianli] Failed to update login item settings:', err);
    writeError = (err as Error)?.message || '系统拒绝修改开机自启动项';
  }

  if (typeof app.getLoginItemSettings === 'function') {
    try {
      const actual = Boolean(
        app.getLoginItemSettings({ path: target.path, args: target.args })?.openAtLogin
      );
      if (writeError || actual !== launchAtLogin) {
        return {
          launchAtLogin: actual,
          launchAtLoginError: writeError ?? (launchAtLogin ? '未能登记开机自启动项，请检查系统权限或安全软件拦截' : '未能取消开机自启动项')
        };
      }
      return { launchAtLogin: actual };
    } catch (err) {
      if (writeError) {
        return { launchAtLogin: false, launchAtLoginError: writeError };
      }
      return {
        launchAtLogin: false,
        launchAtLoginError: (err as Error)?.message || '无法确认开机自启动状态'
      };
    }
  }

  if (writeError) {
    return { launchAtLogin: false, launchAtLoginError: writeError };
  }
  return { launchAtLogin };
}

export function assertOptionalAudioQuality(value: unknown): AudioQuality | undefined {
  if (value === undefined) return undefined;
  const parsed = parseAudioQuality(value);
  if (!parsed) {
    throw new ProviderError('UNKNOWN_ERROR', '不支持的音质参数');
  }
  return parsed;
}

// 仅为已确认的完整音源推断缓存档位，不改写返回给播放器的实际音质。
export function streamCacheQuality({ isPreviewOnly, quality, bitrate }: RawStreamResult): AudioQuality | undefined {
  if (isPreviewOnly) return undefined;
  if (quality) return quality;
  if (isPreviewOnly !== false) return undefined;
  if (typeof bitrate !== 'number' || !Number.isFinite(bitrate) || bitrate <= 0) return undefined;
  if (bitrate >= 900_000) return 'lossless';
  if (bitrate >= 300_000) return 'exhigh';
  if (bitrate >= 180_000) return 'higher';
  return 'standard';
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

export function assertPersistedMetaState(value: unknown): PersistedPlayerMetaState {
  const sanitized = sanitizePersistedMetaState(value);
  if (!sanitized) {
    throw new ProviderError('UNKNOWN_ERROR', '播放器状态元数据格式非法');
  }
  return sanitized;
}

export function parseOptionalQueueVersion(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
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
  const rawTitle = assertNonEmptyString(obj.title, 'title', Number.MAX_SAFE_INTEGER);
  const title = truncateDisplayText(
    rawTitle.replace(/[\r\n\t]+/g, ' ').trim(),
    DISPLAY_TEXT_LIMITS.trayTitle
  );
  if (!title) {
    throw new ProviderError('UNKNOWN_ERROR', 'title 不能为空');
  }
  const artist = truncateDisplayText(
    assertOptionalString(obj.artist, 'artist', Number.MAX_SAFE_INTEGER)
      .replace(/[\r\n\t]+/g, ' ')
      .trim(),
    DISPLAY_TEXT_LIMITS.trayArtist
  );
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
  const trackTitle = truncateDisplayText(
    assertOptionalString(obj.trackTitle, 'trackTitle', Number.MAX_SAFE_INTEGER),
    DISPLAY_TEXT_LIMITS.desktopLyricsTitle
  );
  const artist = truncateDisplayText(
    assertOptionalString(obj.artist, 'artist', Number.MAX_SAFE_INTEGER),
    DISPLAY_TEXT_LIMITS.desktopLyricsArtist
  );
  const isPlaying = assertBoolean(obj.isPlaying, 'isPlaying');
  const currentLine = truncateDisplayText(
    assertOptionalString(obj.currentLine, 'currentLine', Number.MAX_SAFE_INTEGER),
    DISPLAY_TEXT_LIMITS.desktopLyricsLine
  );
  const nextLine = truncateDisplayText(
    assertOptionalString(obj.nextLine, 'nextLine', Number.MAX_SAFE_INTEGER),
    DISPLAY_TEXT_LIMITS.desktopLyricsLine
  );
  const translation =
    obj.translation === undefined
      ? undefined
      : truncateDisplayText(
          assertOptionalString(obj.translation, 'translation', Number.MAX_SAFE_INTEGER),
          DISPLAY_TEXT_LIMITS.desktopLyricsLine
        );

  let words: LyricWord[] | undefined;
  if (obj.words !== undefined) {
    if (!Array.isArray(obj.words)) {
      throw new ProviderError('UNKNOWN_ERROR', 'words 必须为数组');
    }
    words = [];
    for (const item of obj.words.slice(0, DISPLAY_TEXT_LIMITS.desktopLyricsMaxWords)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const w = item as Record<string, unknown>;
      if (
        typeof w.startMs === 'number' &&
        Number.isFinite(w.startMs) &&
        typeof w.durationMs === 'number' &&
        Number.isFinite(w.durationMs) &&
        typeof w.text === 'string'
      ) {
        words.push({
          startMs: Math.max(0, w.startMs),
          durationMs: Math.max(0, w.durationMs),
          text: truncateDisplayText(w.text, DISPLAY_TEXT_LIMITS.desktopLyricsWordText)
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
