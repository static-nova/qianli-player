import { createProviderRecord, ONLINE_PROVIDERS } from '@shared/providers';
import { create } from 'zustand';
import type { AuthStatus, OnlineProviderId } from '@shared/types';

interface AuthStore {
  statuses: Record<OnlineProviderId, AuthStatus>;
  loading: boolean;
  refreshAll(): Promise<void>;
  canAcceptStatus(status: AuthStatus): boolean;
  updateStatus(status: AuthStatus): boolean;
  logout(provider: OnlineProviderId): Promise<AuthStatus | null>;
}

let authRevision = 0;
const lastSessionRevision = createProviderRecord(() => -1);
const updates = createProviderRecord(() => 0);

function isAcceptableStatus(status: AuthStatus): boolean {
  if (status.superseded) return false;
  if (typeof status.sessionRevision === 'number') {
    if (status.sessionRevision < lastSessionRevision[status.provider]) return false;
  }
  return true;
}

function recordSessionRevision(status: AuthStatus): void {
  if (typeof status.sessionRevision === 'number' && status.sessionRevision > lastSessionRevision[status.provider]) {
    lastSessionRevision[status.provider] = status.sessionRevision;
  }
}

export const useAuthStore = create<AuthStore>((set) => ({
  statuses: createProviderRecord(provider => ({ provider, loggedIn: false })),
  loading: false,

  async refreshAll() {
    const revision = ++authRevision;
    const before = { ...updates };
    set({ loading: true });
    try {
      const res = await window.qianliAPI.getAllAuthStatus();
      if (!res.ok || !res.data) throw new Error('认证服务不可用');
      if (revision === authRevision) {
        set((s) => {
          const next = { ...s.statuses };
          for (const key of ONLINE_PROVIDERS) {
            const incoming = res.data![key];
            if (before[key] === updates[key] && incoming && isAcceptableStatus(incoming)) {
              recordSessionRevision(incoming);
              next[key] = incoming;
            }
          }
          return { statuses: next };
        });
      }
    } catch {
      if (revision !== authRevision) return;
      set((s) => ({
        statuses: createProviderRecord(p => before[p] === updates[p] ? { ...s.statuses[p], offline: true } : s.statuses[p])
      }));
    } finally {
      if (revision === authRevision) set({ loading: false });
    }
  },

  canAcceptStatus(status) {
    return isAcceptableStatus(status);
  },

  updateStatus(status) {
    if (!isAcceptableStatus(status)) return false;
    recordSessionRevision(status);
    updates[status.provider]++;
    set((s) => ({
      loading: false,
      statuses: { ...s.statuses, [status.provider]: status }
    }));
    return true;
  },

  async logout(provider) {
    const revision = updates[provider];
    try {
      const res = await window.qianliAPI.logout(provider);
      if (res.ok && res.data) {
        if (isAcceptableStatus(res.data)) {
          const sameRevision = revision === updates[provider];
          const newerSession =
            typeof res.data.sessionRevision === 'number' &&
            res.data.sessionRevision >= lastSessionRevision[provider];
          if (sameRevision || newerSession) {
            recordSessionRevision(res.data);
            updates[provider]++;
            set((s) => ({
              loading: false,
              statuses: { ...s.statuses, [provider]: res.data! }
            }));
          }
        }
        return res.data;
      }
      return null;
    } catch {
      return null;
    }
  }
}));
