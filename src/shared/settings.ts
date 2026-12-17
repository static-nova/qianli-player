import type {
  AppSettings,
  CloseAction,
  LyricAlign,
  LyricFontSize,
  SmartTransitionDuration,
  ThemeMode,
  ThemePreference,
  WindowMaterial
} from './types';

export const DEFAULT_APP_SETTINGS: AppSettings = {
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
  lyricBlur: true
};

const VALID_THEME_PREFS = new Set<ThemePreference>(['dark', 'light', 'system']);
const VALID_WINDOW_MATERIALS = new Set<WindowMaterial>(['acrylic', 'mica', 'tabbed', 'solid']);
const VALID_CLOSE_ACTIONS = new Set<CloseAction>(['tray', 'quit']);
const VALID_LYRIC_FONT_SIZES = new Set<LyricFontSize>(['sm', 'md', 'lg']);
const VALID_LYRIC_ALIGNS = new Set<LyricAlign>(['left', 'center']);
const VALID_SMART_TRANSITION_DURATIONS = new Set<SmartTransitionDuration>([0, 3, 5, 8, 12]);

export function sanitizeThemePreference(raw: unknown, fallback: ThemeMode = 'dark'): ThemePreference {
  return typeof raw === 'string' && VALID_THEME_PREFS.has(raw as ThemePreference)
    ? (raw as ThemePreference)
    : fallback;
}

export function sanitizeWindowMaterial(raw: unknown): WindowMaterial {
  return typeof raw === 'string' && VALID_WINDOW_MATERIALS.has(raw as WindowMaterial)
    ? (raw as WindowMaterial)
    : DEFAULT_APP_SETTINGS.windowMaterial;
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

/** 清洗应用设置对象，缺失或非法字段回退至默认值（themePreference 回退至兼容主题）。 */
export function sanitizeAppSettings(raw: unknown, fallbackTheme: ThemeMode = 'dark'): AppSettings {
  const obj =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

  return {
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
    lyricBlur: typeof obj.lyricBlur === 'boolean' ? obj.lyricBlur : DEFAULT_APP_SETTINGS.lyricBlur
  };
}
