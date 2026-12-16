import { create } from 'zustand';
import type { ProviderId, ThemeMode } from '@shared/types';

export type ActiveView = 'playlist' | 'search';

interface ToastState {
  id: number;
  message: string;
}

interface UiStore {
  theme: ThemeMode;
  activeView: ActiveView;
  queueOpen: boolean;
  lyricsOpen: boolean;
  authModalProvider: ProviderId | null;
  toast: ToastState | null;
  ambientColors: [string, string];

  setTheme(theme: ThemeMode): void;
  toggleTheme(): void;
  setActiveView(view: ActiveView): void;
  setQueueOpen(open: boolean): void;
  setLyricsOpen(open: boolean): void;
  openAuthModal(provider: ProviderId): void;
  closeAuthModal(): void;
  showToast(message: string): void;
  setAmbientColors(colors: [string, string]): void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiStore>((set, get) => ({
  theme: 'dark',
  activeView: 'playlist',
  queueOpen: false,
  lyricsOpen: false,
  authModalProvider: null,
  toast: null,
  ambientColors: ['#38bdf8', '#6366f1'],

  setTheme(theme) {
    set({ theme });
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
    if (typeof window !== 'undefined') {
      void window.qianliAPI?.setTheme(theme);
    }
  },

  toggleTheme() {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },

  setActiveView(activeView) {
    set({ activeView, lyricsOpen: false });
  },

  setQueueOpen(queueOpen) {
    set({ queueOpen });
  },

  setLyricsOpen(lyricsOpen) {
    set({ lyricsOpen, ...(lyricsOpen ? { queueOpen: false } : {}) });
  },

  openAuthModal(provider) {
    set({ authModalProvider: provider });
  },

  closeAuthModal() {
    set({ authModalProvider: null });
  },

  showToast(message) {
    const id = Date.now();
    set({ toast: { id, message } });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 2600);
  },

  setAmbientColors(ambientColors) {
    set({ ambientColors });
  }
}));
