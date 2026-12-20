import { create } from 'zustand';
import type { AuthStatus, OnlineProviderId } from '@shared/types';

interface AuthStore {
  statuses: Record<OnlineProviderId, AuthStatus>;
  loading: boolean;
  refreshAll(): Promise<void>;
  updateStatus(status: AuthStatus): void;
  logout(provider: OnlineProviderId): Promise<boolean>;
}

let authRevision = 0;

export const useAuthStore = create<AuthStore>((set) => ({
  statuses: {
    netease: { provider: 'netease', loggedIn: false }
  },
  loading: false,

  async refreshAll() {
    const revision = ++authRevision;
    set({ loading: true });
    try {
      const res = await window.qianliAPI.getAllAuthStatus();
      if (revision === authRevision && res.ok && res.data) {
        set({ statuses: res.data });
      }
    } catch {
      if (revision !== authRevision) return;
      set((s) => ({
        statuses: {
          ...s.statuses,
          netease: { ...s.statuses.netease, offline: true }
        }
      }));
    } finally {
      if (revision === authRevision) set({ loading: false });
    }
  },

  updateStatus(status) {
    authRevision++;
    set((s) => ({
      loading: false,
      statuses: { ...s.statuses, [status.provider]: status }
    }));
  },

  async logout(provider) {
    const revision = authRevision;
    try {
      const res = await window.qianliAPI.logout(provider);
      if (res.ok && res.data) {
        if (revision !== authRevision) return true;
        authRevision++;
        set((s) => ({
          loading: false,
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
