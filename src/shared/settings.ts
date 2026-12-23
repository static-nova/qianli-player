import { sanitizeEqBands, sanitizeEqPreset, sanitizePlaybackRate } from './audio-eq';
import { isOnlineProviderId } from './providers';
import { isWindowMaterial } from './types';
import type {
  AppSettings,
  CloseAction,
  DesktopLyricsBounds,
  LyricAlign,
  LyricFontSize,
  OnlineProviderId,
  SmartTransitionDuration,
  ThemeMode,
  ThemePreference,
  WindowMaterial
} from './types';

export const DESKTOP_LYRICS_FONT_SIZE_MIN = 18;
export const DESKTOP_LYRICS_FONT_SIZE_MAX = 48;
export const DESKTOP_LYRICS_OPACITY_MIN = 0.35;
export const DESKTOP_LYRICS_OPACITY_MAX = 1;
export const DESKTOP_LYRICS_DEFAULT_WIDTH = 560;
export const DESKTOP_LYRICS_DEFAULT_HEIGHT = 86;
export const DESKTOP_LYRICS_MIN_WIDTH = 280;
export const DESKTOP_LYRICS_MIN_HEIGHT = 58;
export const DESKTOP_LYRICS_MAX_WIDTH = 1040;
export const DESKTOP_LYRICS_MAX_HEIGHT = 180;
export const AUDIO_CACHE_MAX_MB_MIN = 0;
export const AUDIO_CACHE_MAX_MB_MAX = 4096;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  activeProvider: 'netease',
  themePreference: 'dark',
  windowMaterial: 'acrylic',
  ambientGlow: true,
  closeAction: 'tray',
  launchAtLogin: false,
  startMinimizedToTray: false,
  globalMediaShortcuts: false,
  audioFade: true,
  smartTransition: true,
  smartTransitionDuration: 0,
  skipPreviewTracks: false,
  rememberProgress: true,
  autoPlayOnStartup: false,
  lyricShowTranslation: true,
  lyricShowRomanization: false,
  lyricFontSize: 'md',
  lyricAlign: 'left',
  lyricBlur: true,
  desktopLyricsEnabled: false,
  desktopLyricsLocked: false,
  desktopLyricsFontSize: 28,
  desktopLyricsOpacity: 0.95,
  audioCacheMaxMb: 512,
  eqEnabled: false,
  eqPreset: 'flat',
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  loudnessNormalization: false,
  audioOutputDeviceId: '',
  playbackRate: 1
};

const VALID_THEME_PREFS = new Set<ThemePreference>(['dark', 'light', 'system']);
const VALID_CLOSE_ACTIONS = new Set<CloseAction>(['tray', 'quit']);
const VALID_LYRIC_FONT_SIZES = new Set<LyricFontSize>(['sm', 'md', 'lg']);
const VALID_LYRIC_ALIGNS = new Set<LyricAlign>(['left', 'center']);
const VALID_SMART_TRANSITION_DURATIONS = new Set<SmartTransitionDuration>([0, 3, 5, 8, 12]);

export function sanitizeActiveProvider(raw: unknown): OnlineProviderId {
  return isOnlineProviderId(raw) ? raw : DEFAULT_APP_SETTINGS.activeProvider;
}

export function sanitizeThemePreference(raw: unknown, fallback: ThemeMode = 'dark'): ThemePreference {
  return typeof raw === 'string' && VALID_THEME_PREFS.has(raw as ThemePreference)
    ? (raw as ThemePreference)
    : fallback;
}

export function sanitizeWindowMaterial(raw: unknown): WindowMaterial {
  // 兼容旧版播放状态和设置备份，保留原来关闭透明合成的偏好。
  if (raw === 'mica') return 'aurora';
  if (raw === 'tabbed') return 'sunset';
  if (raw === 'solid') return 'satin';
  return isWindowMaterial(raw) ? raw : DEFAULT_APP_SETTINGS.windowMaterial;
}

export function sanitizeCloseAction(raw: unknown): CloseAction {
  return typeof raw === 'string' && VALID_CLOSE_ACTIONS.has(raw as CloseAction)
    ? (raw as CloseAction)
    : DEFAULT_APP_SETTINGS.closeAction;
}

export function sanitizeLyricFontSize(raw: unknown): LyricFontSize {
  return typeof raw === 'string' && VALID_LYRIC_FONT_SIZES.has(raw as LyricFontSize)
    ? (raw as LyricFontSize)
    : DEFAULT_APP_SETTINGS.lyricFontSize;
}

export function sanitizeLyricAlign(raw: unknown): LyricAlign {
  return typeof raw === 'string' && VALID_LYRIC_ALIGNS.has(raw as LyricAlign)
    ? (raw as LyricAlign)
    : DEFAULT_APP_SETTINGS.lyricAlign;
}

export function sanitizeSmartTransitionDuration(raw: unknown): SmartTransitionDuration {
  return typeof raw === 'number' && VALID_SMART_TRANSITION_DURATIONS.has(raw as SmartTransitionDuration)
    ? (raw as SmartTransitionDuration)
    : DEFAULT_APP_SETTINGS.smartTransitionDuration;
}

export function sanitizeDesktopLyricsFontSize(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_APP_SETTINGS.desktopLyricsFontSize;
  }
  return Math.min(
    DESKTOP_LYRICS_FONT_SIZE_MAX,
    Math.max(DESKTOP_LYRICS_FONT_SIZE_MIN, Math.round(raw))
  );
}

export function sanitizeDesktopLyricsOpacity(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_APP_SETTINGS.desktopLyricsOpacity;
  }
  const clamped = Math.min(DESKTOP_LYRICS_OPACITY_MAX, Math.max(DESKTOP_LYRICS_OPACITY_MIN, raw));
  return Math.round(clamped * 100) / 100;
}

export function sanitizeDesktopLyricsBounds(raw: unknown): DesktopLyricsBounds | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const { x, y, width, height } = obj;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return undefined;
  }
  if (width <= 0 || height <= 0) return undefined;
  // 丢弃旧版本异常膨胀落盘的超大尺寸（如全屏或半屏），自动回退为紧凑默认尺寸与位置
  if (width > DESKTOP_LYRICS_MAX_WIDTH * 1.15 || height > DESKTOP_LYRICS_MAX_HEIGHT * 1.35) {
    return undefined;
  }
  return {
    x: Math.max(-32_768, Math.min(32_768, Math.round(x))),
    y: Math.max(-32_768, Math.min(32_768, Math.round(y))),
    width: Math.max(
      DESKTOP_LYRICS_MIN_WIDTH,
      Math.min(DESKTOP_LYRICS_MAX_WIDTH, Math.round(width))
    ),
    height: Math.max(
      DESKTOP_LYRICS_MIN_HEIGHT,
      Math.min(DESKTOP_LYRICS_MAX_HEIGHT, Math.round(height))
    )
  };
}

export function sanitizeAudioCacheMaxMb(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_APP_SETTINGS.audioCacheMaxMb;
  }
  return Math.min(AUDIO_CACHE_MAX_MB_MAX, Math.max(AUDIO_CACHE_MAX_MB_MIN, Math.round(raw)));
}

export function sanitizeAudioOutputDeviceId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 256);
}

/** 清洗应用设置对象，缺失或非法字段回退至默认值（themePreference 回退至兼容主题）。 */
export function sanitizeAppSettings(raw: unknown, fallbackTheme: ThemeMode = 'dark'): AppSettings {
  const obj =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const desktopLyricsBounds = sanitizeDesktopLyricsBounds(obj.desktopLyricsBounds);

  return {
    activeProvider: sanitizeActiveProvider(obj.activeProvider),
    themePreference: sanitizeThemePreference(obj.themePreference, fallbackTheme),
    windowMaterial: sanitizeWindowMaterial(obj.windowMaterial),
    ambientGlow: typeof obj.ambientGlow === 'boolean' ? obj.ambientGlow : DEFAULT_APP_SETTINGS.ambientGlow,
    closeAction: sanitizeCloseAction(obj.closeAction),
    launchAtLogin:
      typeof obj.launchAtLogin === 'boolean' ? obj.launchAtLogin : DEFAULT_APP_SETTINGS.launchAtLogin,
    startMinimizedToTray:
      typeof obj.startMinimizedToTray === 'boolean'
        ? obj.startMinimizedToTray
        : DEFAULT_APP_SETTINGS.startMinimizedToTray,
    globalMediaShortcuts:
      typeof obj.globalMediaShortcuts === 'boolean'
        ? obj.globalMediaShortcuts
        : DEFAULT_APP_SETTINGS.globalMediaShortcuts,
    audioFade: typeof obj.audioFade === 'boolean' ? obj.audioFade : DEFAULT_APP_SETTINGS.audioFade,
    smartTransition:
      typeof obj.smartTransition === 'boolean'
        ? obj.smartTransition
        : DEFAULT_APP_SETTINGS.smartTransition,
    smartTransitionDuration: sanitizeSmartTransitionDuration(obj.smartTransitionDuration),
    skipPreviewTracks:
      typeof obj.skipPreviewTracks === 'boolean'
        ? obj.skipPreviewTracks
        : DEFAULT_APP_SETTINGS.skipPreviewTracks,
    rememberProgress:
      typeof obj.rememberProgress === 'boolean'
        ? obj.rememberProgress
        : DEFAULT_APP_SETTINGS.rememberProgress,
    autoPlayOnStartup:
      typeof obj.autoPlayOnStartup === 'boolean'
        ? obj.autoPlayOnStartup
        : DEFAULT_APP_SETTINGS.autoPlayOnStartup,
    lyricShowTranslation:
      typeof obj.lyricShowTranslation === 'boolean'
        ? obj.lyricShowTranslation
        : DEFAULT_APP_SETTINGS.lyricShowTranslation,
    lyricShowRomanization:
      typeof obj.lyricShowRomanization === 'boolean'
        ? obj.lyricShowRomanization
        : DEFAULT_APP_SETTINGS.lyricShowRomanization,
    lyricFontSize: sanitizeLyricFontSize(obj.lyricFontSize),
    lyricAlign: sanitizeLyricAlign(obj.lyricAlign),
    lyricBlur: typeof obj.lyricBlur === 'boolean' ? obj.lyricBlur : DEFAULT_APP_SETTINGS.lyricBlur,
    desktopLyricsEnabled:
      typeof obj.desktopLyricsEnabled === 'boolean'
        ? obj.desktopLyricsEnabled
        : DEFAULT_APP_SETTINGS.desktopLyricsEnabled,
    desktopLyricsLocked:
      typeof obj.desktopLyricsLocked === 'boolean'
        ? obj.desktopLyricsLocked
        : DEFAULT_APP_SETTINGS.desktopLyricsLocked,
    desktopLyricsFontSize: sanitizeDesktopLyricsFontSize(obj.desktopLyricsFontSize),
    desktopLyricsOpacity: sanitizeDesktopLyricsOpacity(obj.desktopLyricsOpacity),
    ...(desktopLyricsBounds ? { desktopLyricsBounds } : {}),
    audioCacheMaxMb: sanitizeAudioCacheMaxMb(obj.audioCacheMaxMb),
    eqEnabled: typeof obj.eqEnabled === 'boolean' ? obj.eqEnabled : DEFAULT_APP_SETTINGS.eqEnabled,
    eqPreset: sanitizeEqPreset(obj.eqPreset),
    eqBands: sanitizeEqBands(obj.eqBands),
    loudnessNormalization:
      typeof obj.loudnessNormalization === 'boolean'
        ? obj.loudnessNormalization
        : DEFAULT_APP_SETTINGS.loudnessNormalization,
    audioOutputDeviceId: sanitizeAudioOutputDeviceId(obj.audioOutputDeviceId),
    playbackRate: sanitizePlaybackRate(obj.playbackRate)
  };
}
