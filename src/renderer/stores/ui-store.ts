import { create } from 'zustand';
import { DEFAULT_APP_SETTINGS, sanitizeAppSettings } from '@shared/settings';
import type {
  AppSettings,
  DesktopLyricsSettingsPatch,
  OnlineProviderId,
  ThemeMode,
  WindowMaterial,
  WindowStateSnapshot,
  WindowTransitionPhase
} from '@shared/types';

export type ActiveView =
  | 'home'
  | 'daily'
  | 'fm'
  | 'toplist'
  | 'cloud'
  | 'recent'
  | 'local'
  | 'playlist'
  | 'artist'
  | 'album'
  | 'search';

interface ToastState {
  id: number;
  message: string;
}

interface UiStore {
  theme: ThemeMode;
  settings: AppSettings;
  activeView: ActiveView;
  sidebarCollapsed: boolean;
  navHistory: ActiveView[];
  navIndex: number;
  queueOpen: boolean;
  lyricsOpen: boolean;
  lyricsQueueOpen: boolean;
  settingsOpen: boolean;
  authModalProvider: OnlineProviderId | null;
  toast: ToastState | null;
  ambientColors: [string, string];
  windowMaximized: boolean;
  windowFocused: boolean;
  windowTransition: WindowTransitionPhase;

  setTheme(theme: ThemeMode): void;
  toggleTheme(): void;
  updateSettings(patch: Partial<AppSettings>): void;
  syncDesktopLyricsFromMain(patch: DesktopLyricsSettingsPatch): void;
  hydrateSettings(settings: AppSettings, fallbackTheme?: ThemeMode): void;
  applyResolvedSystemTheme(effectiveTheme: ThemeMode): void;
  setActiveView(view: ActiveView): void;
  goBack(): void;
  goForward(): void;
  setSidebarCollapsed(collapsed: boolean): void;
  toggleSidebarCollapsed(): void;
  setQueueOpen(open: boolean): void;
  setLyricsOpen(open: boolean): void;
  setLyricsQueueOpen(open: boolean): void;
  setSettingsOpen(open: boolean): void;
  toggleSettingsOpen(): void;
  openAuthModal(provider: OnlineProviderId): void;
  closeAuthModal(): void;
  showToast(message: string): void;
  setAmbientColors(colors: [string, string]): void;
  applyWindowState(snapshot: WindowStateSnapshot): void;
}

const SIDEBAR_COLLAPSED_KEY = 'qianli:sidebar-collapsed';

function readInitialSidebarCollapsed(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function readInitialAppearance(): { theme: ThemeMode; windowMaterial: WindowMaterial } {
  const fromPreload = typeof window !== 'undefined' ? window.qianliAPI?.initialAppearance : undefined;
  return {
    theme: fromPreload?.theme === 'light' ? 'light' : 'dark',
    windowMaterial: fromPreload?.windowMaterial ?? DEFAULT_APP_SETTINGS.windowMaterial
  };
}

const initialAppearance = readInitialAppearance();

function syncDomAppearance(theme: ThemeMode, material: WindowMaterial): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-material', material);
}

function resolveOptimisticTheme(
  themePreference: AppSettings['themePreference'],
  currentTheme: ThemeMode
): ThemeMode {
  if (themePreference === 'dark' || themePreference === 'light') {
    return themePreference;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return currentTheme;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;

export const useUiStore = create<UiStore>((set, get) => ({
  theme: initialAppearance.theme,
  settings: {
    ...DEFAULT_APP_SETTINGS,
    eqBands: [...DEFAULT_APP_SETTINGS.eqBands],
    themePreference: initialAppearance.theme,
    windowMaterial: initialAppearance.windowMaterial
  },
  activeView: 'home',
  sidebarCollapsed: readInitialSidebarCollapsed(),
  navHistory: ['home'],
  navIndex: 0,
  queueOpen: false,
  lyricsOpen: false,
  lyricsQueueOpen: false,
  settingsOpen: false,
  authModalProvider: null,
  toast: null,
  ambientColors: ['#38bdf8', '#6366f1'],
  windowMaximized: false,
  windowFocused: true,
  windowTransition: 'idle',

  setTheme(theme) {
    const nextSettings: AppSettings = {
      ...get().settings,
      themePreference: theme
    };
    set({ theme, settings: nextSettings });
    syncDomAppearance(theme, nextSettings.windowMaterial);
    if (typeof window !== 'undefined') {
      void window.qianliAPI?.setTheme(theme);
    }
  },

  toggleTheme() {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },

  updateSettings(patch) {
    const prev = get().settings;
    const next = sanitizeAppSettings({ ...prev, ...patch }, get().theme);
    const nextTheme = resolveOptimisticTheme(next.themePreference, get().theme);

    set({ settings: next, theme: nextTheme });
    syncDomAppearance(nextTheme, next.windowMaterial);

    const systemChanged =
      prev.themePreference !== next.themePreference ||
      prev.windowMaterial !== next.windowMaterial ||
      prev.closeAction !== next.closeAction ||
      prev.launchAtLogin !== next.launchAtLogin ||
      prev.startMinimizedToTray !== next.startMinimizedToTray ||
      prev.globalMediaShortcuts !== next.globalMediaShortcuts;

    if (systemChanged && typeof window !== 'undefined' && window.qianliAPI?.applySystemSettings) {
      void window.qianliAPI
        .applySystemSettings({
          themePreference: next.themePreference,
          windowMaterial: next.windowMaterial,
          closeAction: next.closeAction,
          launchAtLogin: next.launchAtLogin,
          startMinimizedToTray: next.startMinimizedToTray,
          globalMediaShortcuts: next.globalMediaShortcuts
        })
        .then((res) => {
          if (res?.ok && res.data && get().settings.themePreference === next.themePreference) {
            const authoritativeTheme = res.data.effectiveTheme;
            set({ theme: authoritativeTheme });
            syncDomAppearance(authoritativeTheme, get().settings.windowMaterial);
          }
        })
        .catch(() => {});
    }

    if (typeof window !== 'undefined') {
      if (prev.desktopLyricsEnabled !== next.desktopLyricsEnabled) {
        void window.qianliAPI?.setDesktopLyricsOpen?.(next.desktopLyricsEnabled);
      }
      if (prev.desktopLyricsLocked !== next.desktopLyricsLocked) {
        void window.qianliAPI?.setDesktopLyricsLocked?.(next.desktopLyricsLocked);
      }
    }
  },

  syncDesktopLyricsFromMain(patch) {
    const prev = get().settings;
    const rawNext: Partial<AppSettings> = {};
    let changed = false;

    if (typeof patch.enabled === 'boolean' && patch.enabled !== prev.desktopLyricsEnabled) {
      rawNext.desktopLyricsEnabled = patch.enabled;
      changed = true;
    }
    if (typeof patch.locked === 'boolean' && patch.locked !== prev.desktopLyricsLocked) {
      rawNext.desktopLyricsLocked = patch.locked;
      changed = true;
    }
    if (patch.bounds) {
      const pb = prev.desktopLyricsBounds;
      if (
        !pb ||
        pb.x !== patch.bounds.x ||
        pb.y !== patch.bounds.y ||
        pb.width !== patch.bounds.width ||
        pb.height !== patch.bounds.height
      ) {
        rawNext.desktopLyricsBounds = patch.bounds;
        changed = true;
      }
    }

    if (!changed) return;
    const next = sanitizeAppSettings({ ...prev, ...rawNext }, get().theme);
    set({ settings: next });
  },

  hydrateSettings(settings, fallbackTheme = 'dark') {
    const clean = sanitizeAppSettings(settings, fallbackTheme);
    const nextTheme = resolveOptimisticTheme(clean.themePreference, fallbackTheme);
    set({ settings: clean, theme: nextTheme });
    syncDomAppearance(nextTheme, clean.windowMaterial);

    if (typeof window !== 'undefined' && window.qianliAPI?.applySystemSettings) {
      void window.qianliAPI
        .applySystemSettings({
          themePreference: clean.themePreference,
          windowMaterial: clean.windowMaterial,
          closeAction: clean.closeAction,
          launchAtLogin: clean.launchAtLogin,
          startMinimizedToTray: clean.startMinimizedToTray,
          globalMediaShortcuts: clean.globalMediaShortcuts
        })
        .then((res) => {
          if (res?.ok && res.data && get().settings.themePreference === clean.themePreference) {
            set({ theme: res.data.effectiveTheme });
            syncDomAppearance(res.data.effectiveTheme, get().settings.windowMaterial);
          }
        })
        .catch(() => {});
    }
  },

  applyResolvedSystemTheme(effectiveTheme) {
    if (get().settings.themePreference !== 'system') return;
    set({ theme: effectiveTheme });
    syncDomAppearance(effectiveTheme, get().settings.windowMaterial);
  },

  setActiveView(activeView) {
    const { navHistory, navIndex } = get();
    const current = navHistory[navIndex];
    if (current === activeView) {
      set({ activeView, lyricsOpen: false, lyricsQueueOpen: false });
      return;
    }
    const nextHistory = [...navHistory.slice(0, navIndex + 1), activeView].slice(-20);
    set({
      activeView,
      navHistory: nextHistory,
      navIndex: nextHistory.length - 1,
      lyricsOpen: false,
      lyricsQueueOpen: false
    });
  },

  goBack() {
    const { navHistory, navIndex } = get();
    if (navIndex <= 0) return;
    const nextIdx = navIndex - 1;
    set({
      activeView: navHistory[nextIdx],
      navIndex: nextIdx,
      lyricsOpen: false,
      lyricsQueueOpen: false
    });
  },

  goForward() {
    const { navHistory, navIndex } = get();
    if (navIndex >= navHistory.length - 1) return;
    const nextIdx = navIndex + 1;
    set({
      activeView: navHistory[nextIdx],
      navIndex: nextIdx,
      lyricsOpen: false,
      lyricsQueueOpen: false
    });
  },

  setSidebarCollapsed(sidebarCollapsed) {
    set({ sidebarCollapsed });
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? '1' : '0');
      }
    } catch {
      // 忽略存储不可用
    }
  },

  toggleSidebarCollapsed() {
    get().setSidebarCollapsed(!get().sidebarCollapsed);
  },

  setQueueOpen(queueOpen) {
    set({ queueOpen });
  },

  setLyricsOpen(lyricsOpen) {
    set({
      lyricsOpen,
      lyricsQueueOpen: false,
      ...(lyricsOpen ? { queueOpen: false } : {})
    });
  },

  setLyricsQueueOpen(lyricsQueueOpen) {
    set({ lyricsQueueOpen });
  },

  setSettingsOpen(settingsOpen) {
    set({
      settingsOpen,
      ...(settingsOpen ? { authModalProvider: null } : {})
    });
  },

  toggleSettingsOpen() {
    get().setSettingsOpen(!get().settingsOpen);
  },

  openAuthModal(provider) {
    set({ authModalProvider: provider, settingsOpen: false });
  },

  closeAuthModal() {
    set({ authModalProvider: null });
  },

  showToast(message) {
    const id = ++toastSeq;
    set({ toast: { id, message } });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 2600);
  },

  setAmbientColors(ambientColors) {
    set({ ambientColors });
  },

  applyWindowState(snapshot) {
    set((prev) => ({
      windowMaximized: snapshot.isMaximized,
      windowFocused: snapshot.isFocused,
      windowTransition: snapshot.transition ?? prev.windowTransition
    }));
  }
}));
