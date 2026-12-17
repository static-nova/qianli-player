import { create } from 'zustand';
import type { AuthStatus, OnlineProviderId } from '@shared/types';

interface AuthStore {
  statuses: Record<OnlineProviderId, AuthStatus>;
  loading: boolean;
  refreshAll(): Promise<void>;
  updateStatus(status: AuthStatus): void;
  logout(provider: OnlineProviderId): Promise<boolean>;
}

export const useAuthStore = create<AuthStore>((set) => ({
  statuses: {
    netease: { provider: 'netease', loggedIn: false }
  },
  loading: false,

  async refreshAll() {
    set({ loading: true });
    try {
      const res = await window.qianliAPI.getAllAuthStatus();
      if (res.ok && res.data) {
        set({ statuses: res.data });
      }
    } catch {
      set((s) => ({
        statuses: {
          ...s.statuses,
          netease: { ...s.statuses.netease, offline: true }
        }
      }));
    } finally {
      set({ loading: false });
    }
  },

  updateStatus(status) {
    set((s) => ({
      statuses: { ...s.statuses, [status.provider]: status }
    }));
  },

  async logout(provider) {
    try {
      const res = await window.qianliAPI.logout(provider);
      if (res.ok && res.data) {
        set((s) => ({
          statuses: { ...s.statuses, [provider]: res.data! }
        }));
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
}));
