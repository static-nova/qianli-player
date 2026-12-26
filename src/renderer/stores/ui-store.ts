import { runThemeOrMaterialTransition, type MorphArtworkRef, type NavTransitionType } from '@renderer/utils/view-transition';
import { create } from 'zustand';
import { isOnlineProviderId } from '@shared/providers';
import {
  DEFAULT_APP_SETTINGS,
  sanitizeActiveProvider,
  sanitizeAppSettings,
  sanitizeDesktopLyricsFontSize
} from '@shared/settings';
import type {
  AppSettings,
  DesktopLyricsSettingsPatch,
  OnlineProviderId,
  SearchType,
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

export interface NavigationEntry {
  scrollTop?: number;
  localState?: { query: string; sortBy: 'default' | 'title' | 'artist' | 'duration' };
  submitted?: { keyword: string; type: SearchType; filter: OnlineProviderId | 'all' };
  playlistState?: { query: string; sort: 'default' | 'title' | 'artist' | 'duration'; direction: 'asc' | 'desc'; top: number };
  artistTab?: 'songs' | 'albums';
  snapshot?: () => boolean;
  view: ActiveView;
  key?: string;
  restore?: () => void;
}

interface ToastState {
  id: number;
  message: string;
}

interface UiStore {
  theme: ThemeMode;
  activeProvider: OnlineProviderId;
  hasExplicitActiveProvider: boolean;
  settings: AppSettings;
  activeView: ActiveView;
  navTransitionType: NavTransitionType;
  navSeq: number;
  morphArtwork: MorphArtworkRef;
  setMorphArtwork(value: MorphArtworkRef): void;
  sidebarCollapsed: boolean;
  navHistory: NavigationEntry[];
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
  updateSettingsAsync(patch: Partial<AppSettings>): Promise<{ ok: boolean; failedItems: string[]; errors: string[] }>;
  syncDesktopLyricsFromMain(patch: DesktopLyricsSettingsPatch): void;
  hydrateSettings(settings: AppSettings, fallbackTheme?: ThemeMode, explicitActiveProvider?: boolean): void;
  setActiveProvider(provider: OnlineProviderId, explicit?: boolean): void;
  pruneNavForProviderSwitch(nextProvider: OnlineProviderId, ctx?: { activePlaylistProvider?: OnlineProviderId | null; activeArtistProvider?: OnlineProviderId | null; activeAlbumProvider?: OnlineProviderId | null }): void;
  applyResolvedSystemTheme(effectiveTheme: ThemeMode): void;
  setActiveView(view: ActiveView, key?: string, restore?: () => void, options?: { navType?: NavTransitionType; morphArtwork?: MorphArtworkRef }): void;
  pushSearch(): void;
  forgetPlaylists(uid?: string, provider?: OnlineProviderId): void;
  goBack(): void;
  goForward(): void;
  goHome(): void;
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
let systemSettingsSeq = 0;

export const useUiStore = create<UiStore>((set, get) => ({
  theme: initialAppearance.theme,
  activeProvider: DEFAULT_APP_SETTINGS.activeProvider,
  hasExplicitActiveProvider: false,
  settings: {
    ...DEFAULT_APP_SETTINGS,
    eqBands: [...DEFAULT_APP_SETTINGS.eqBands],
    themePreference: initialAppearance.theme,
    windowMaterial: initialAppearance.windowMaterial
  },
  navTransitionType: 'nav-lateral',
  navSeq: 0,
  morphArtwork: null,
  setMorphArtwork: (morphArtwork) => set({ morphArtwork }),
  activeView: 'home',
  sidebarCollapsed: readInitialSidebarCollapsed(),
  navHistory: [{ view: 'home' }],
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
    const changed = theme !== get().theme;
    set({ theme, settings: nextSettings });
    if (changed) runThemeOrMaterialTransition(() => syncDomAppearance(get().theme, get().settings.windowMaterial));
    if (typeof window !== 'undefined') {
      void window.qianliAPI?.setTheme(theme);
    }
  },

  toggleTheme() {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },

  updateSettings(patch) {
    void get().updateSettingsAsync(patch);
  },

  async updateSettingsAsync(patch) {
    const prev = get().settings;
    const next = sanitizeAppSettings({ ...prev, ...patch }, get().theme);
    const nextTheme = resolveOptimisticTheme(next.themePreference, get().theme);

    const changed = nextTheme !== get().theme || prev.windowMaterial !== next.windowMaterial;
    set({ settings: next, theme: nextTheme });
    if (changed) runThemeOrMaterialTransition(() => syncDomAppearance(get().theme, get().settings.windowMaterial));

    const failedItems: string[] = [];
    const errors: string[] = [];

    const systemChanged =
      prev.themePreference !== next.themePreference ||
      prev.windowMaterial !== next.windowMaterial ||
      prev.closeAction !== next.closeAction ||
      prev.launchAtLogin !== next.launchAtLogin ||
      prev.startMinimizedToTray !== next.startMinimizedToTray ||
      prev.globalMediaShortcuts !== next.globalMediaShortcuts;

    if (systemChanged && typeof window !== 'undefined' && window.qianliAPI?.applySystemSettings) {
      const seq = ++systemSettingsSeq;
      try {
        const res = await window.qianliAPI.applySystemSettings({
          themePreference: next.themePreference,
          windowMaterial: next.windowMaterial,
          closeAction: next.closeAction,
          launchAtLogin: next.launchAtLogin,
          startMinimizedToTray: next.startMinimizedToTray,
          globalMediaShortcuts: next.globalMediaShortcuts
        });
        if (seq === systemSettingsSeq) {
          if (res?.ok && res.data) {
            if (get().settings.themePreference === next.themePreference) {
              const authoritativeTheme = res.data.effectiveTheme;
              if (get().theme !== authoritativeTheme) {
                set({ theme: authoritativeTheme });
                syncDomAppearance(authoritativeTheme, get().settings.windowMaterial);
              }
            }
            const actualLaunch = res.data.launchAtLogin;
            if (typeof actualLaunch === 'boolean' && get().settings.launchAtLogin !== actualLaunch) {
              set((s) => ({ settings: { ...s.settings, launchAtLogin: actualLaunch } }));
            }
            if (res.data.launchAtLoginError) {
              failedItems.push('开机自启动');
              errors.push(res.data.launchAtLoginError);
              get().showToast(res.data.launchAtLoginError);
            }
          } else {
            failedItems.push('系统设置');
            const msg = res?.error?.message ?? '系统设置应用失败';
            errors.push(msg);
            if (prev.launchAtLogin !== next.launchAtLogin) {
              set((s) => ({ settings: { ...s.settings, launchAtLogin: prev.launchAtLogin } }));
            }
            get().showToast(msg);
          }
        }
      } catch {
        if (seq === systemSettingsSeq) {
          failedItems.push('系统设置');
          errors.push('系统设置应用失败');
          if (prev.launchAtLogin !== next.launchAtLogin) {
            set((s) => ({ settings: { ...s.settings, launchAtLogin: prev.launchAtLogin } }));
          }
          get().showToast('系统设置应用失败');
        }
      }
    }

    if (typeof window !== 'undefined') {
      if (prev.desktopLyricsEnabled !== next.desktopLyricsEnabled && window.qianliAPI?.setDesktopLyricsOpen) {
        try {
          const res = await window.qianliAPI.setDesktopLyricsOpen(next.desktopLyricsEnabled);
          if (!res?.ok) {
            failedItems.push('桌面歌词开关');
            errors.push(res?.error?.message ?? '桌面歌词设置失败');
          }
        } catch {
          failedItems.push('桌面歌词开关');
          errors.push('桌面歌词设置失败');
        }
      }
      if (prev.desktopLyricsLocked !== next.desktopLyricsLocked && window.qianliAPI?.setDesktopLyricsLocked) {
        try {
          const res = await window.qianliAPI.setDesktopLyricsLocked(next.desktopLyricsLocked);
          if (!res?.ok) {
            failedItems.push('桌面歌词锁定');
            errors.push(res?.error?.message ?? '桌面歌词锁定设置失败');
          }
        } catch {
          failedItems.push('桌面歌词锁定');
          errors.push('桌面歌词锁定设置失败');
        }
      }
    }

    return { ok: failedItems.length === 0, failedItems, errors };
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
    if (typeof patch.fontSize === 'number' && Number.isFinite(patch.fontSize)) {
      const safeFont = sanitizeDesktopLyricsFontSize(patch.fontSize);
      if (safeFont !== prev.desktopLyricsFontSize) {
        rawNext.desktopLyricsFontSize = safeFont;
        changed = true;
      }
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

  hydrateSettings(settings, fallbackTheme = 'dark', explicitActiveProvider) {
    const clean = sanitizeAppSettings(settings, fallbackTheme);
    const nextTheme = resolveOptimisticTheme(clean.themePreference, fallbackTheme);
    const isExplicit =
      typeof explicitActiveProvider === 'boolean'
        ? explicitActiveProvider
        : isOnlineProviderId((settings as Partial<AppSettings> | undefined)?.activeProvider);
    set({
      settings: clean,
      theme: nextTheme,
      activeProvider: clean.activeProvider,
      hasExplicitActiveProvider: isExplicit
    });
    syncDomAppearance(nextTheme, clean.windowMaterial);

    if (typeof window !== 'undefined' && window.qianliAPI?.applySystemSettings) {
      const seq = ++systemSettingsSeq;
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
          if (seq !== systemSettingsSeq) return;
          if (res?.ok && res.data) {
            if (get().settings.themePreference === clean.themePreference) {
              set({ theme: res.data.effectiveTheme });
              syncDomAppearance(res.data.effectiveTheme, get().settings.windowMaterial);
            }
            if (
              typeof res.data.launchAtLogin === 'boolean' &&
              get().settings.launchAtLogin !== res.data.launchAtLogin
            ) {
              set((s) => ({ settings: { ...s.settings, launchAtLogin: res.data!.launchAtLogin } }));
            }
            if (res.data.launchAtLoginError) {
              get().showToast(res.data.launchAtLoginError);
            }
          }
        })
        .catch(() => {});
    }
  },

  setActiveProvider(provider, explicit = true) {
    const clean = sanitizeActiveProvider(provider);
    set((s) => ({
      activeProvider: clean,
      hasExplicitActiveProvider: explicit ? true : s.hasExplicitActiveProvider,
      settings: s.settings.activeProvider === clean ? s.settings : { ...s.settings, activeProvider: clean }
    }));
  },

  pruneNavForProviderSwitch(nextProvider, ctx) {
    const { navHistory, navIndex, activeView } = get();
    const isOtherOnline = (key?: string, fallbackProvider?: OnlineProviderId | null) => {
      const prefix = key?.split(':')[0];
      const p = isOnlineProviderId(prefix) ? prefix : fallbackProvider;
      return Boolean(p && p !== nextProvider);
    };
    const isIncompatible = (entry: NavigationEntry) => {
      if (entry.view === 'cloud' && nextProvider !== 'netease') return true;
      if (entry.view === 'playlist' && isOtherOnline(entry.key, ctx?.activePlaylistProvider)) return true;
      if (entry.view === 'artist' && isOtherOnline(entry.key, ctx?.activeArtistProvider)) return true;
      if (entry.view === 'album' && isOtherOnline(entry.key, ctx?.activeAlbumProvider)) return true;
      return false;
    };
    const current = navHistory[navIndex];
    if (!current || !isIncompatible(current)) return;
    set({
      navTransitionType: 'nav-lateral', navSeq: get().navSeq + 1, morphArtwork: null,
      activeView: 'home',
      navHistory: [{ view: 'home' }],
      navIndex: 0,
      lyricsOpen: activeView === 'home' ? get().lyricsOpen : false,
      lyricsQueueOpen: false
    });
  },

  applyResolvedSystemTheme(effectiveTheme) {
    if (get().settings.themePreference !== 'system') return;
    set({ theme: effectiveTheme });
    syncDomAppearance(effectiveTheme, get().settings.windowMaterial);
  },

  pushSearch() {
    const { navHistory, navIndex } = get();
    const history: NavigationEntry[] = navHistory.slice(0, navIndex + 1);
    history.push({ view: 'search' });
    const trimmed = history.slice(-20);
    set({
      navTransitionType: 'nav-lateral', navSeq: get().navSeq + 1, morphArtwork: null,
      activeView: 'search', navHistory: trimmed, navIndex: trimmed.length - 1
    });
  },

  forgetPlaylists(uid, provider) {
    const { navHistory, navIndex } = get();
    const keep = (entry: NavigationEntry) => entry.view !== 'playlist' ||
      (uid !== undefined && entry.key !== uid) ||
      (provider !== undefined && !entry.key?.startsWith(provider + ':'));
    if (navHistory.every(keep)) return;
    const previous = navHistory.slice(0, navIndex).filter(keep);
    const current = navHistory[navIndex];
    const next: NavigationEntry = keep(current) ? current : { view: 'home' };
    if (!keep(current) && previous.at(-1)?.view === 'home') previous.pop();
    set({
      navHistory: [...previous, next, ...navHistory.slice(navIndex + 1).filter(keep)],
      navIndex: previous.length,
      activeView: next.view
    });
  },

  setActiveView(activeView, key, restore, options) {
    const { navHistory, navIndex } = get();
    const current = navHistory[navIndex];
    if (current?.view === activeView && current.key === key) {
      set({ activeView, lyricsOpen: false, lyricsQueueOpen: false });
      return;
    }
    const detail = ['playlist', 'artist', 'album'].includes(activeView);
    const morphArtwork = options?.morphArtwork !== undefined
      ? options.morphArtwork
      : detail ? get().morphArtwork : null;
    const nextHistory = [...navHistory.slice(0, navIndex + 1), { view: activeView, key, restore }].slice(-20);
    set({
      activeView,
      navTransitionType: options?.navType ?? (detail ? 'nav-forward' : 'nav-lateral'),
      navSeq: get().navSeq + 1,
      morphArtwork,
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
      navTransitionType: 'nav-back', navSeq: get().navSeq + 1,
      activeView: navHistory[nextIdx].view,
      navIndex: nextIdx,
      lyricsOpen: false,
      lyricsQueueOpen: false
    });
    const target = navHistory[nextIdx];
    if (!target.snapshot?.()) target.restore?.();
  },

  goForward() {
    const { navHistory, navIndex } = get();
    if (navIndex >= navHistory.length - 1) return;
    const nextIdx = navIndex + 1;
    set({
      navTransitionType: 'nav-forward', navSeq: get().navSeq + 1,
      activeView: navHistory[nextIdx].view,
      navIndex: nextIdx,
      lyricsOpen: false,
      lyricsQueueOpen: false
    });
    const target = navHistory[nextIdx];
    if (!target.snapshot?.()) target.restore?.();
  },

  goHome() {
    set({
      navTransitionType: 'nav-lateral', navSeq: get().navSeq + 1, morphArtwork: null,
      activeView: 'home',
      navHistory: [{ view: 'home' }],
      navIndex: 0,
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
