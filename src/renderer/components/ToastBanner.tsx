import { useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import type { ProviderId } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useUiStore } from '@renderer/stores/ui-store';

export function ExpiredAuthBanner() {
  const statuses = useAuthStore((s) => s.statuses);
  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const [dismissed, setDismissed] = useState<Partial<Record<ProviderId, boolean>>>({});

  // 当任一平台过期态恢复正常后重置其忽略标记，确保后续再次过期可重新提示
  useEffect(() => {
    setDismissed((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const p of ['netease', 'qishui'] as ProviderId[]) {
        if (!statuses[p].expired && next[p]) {
          delete next[p];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [statuses.netease.expired, statuses.qishui.expired]);

  const expiredProviders = (['netease', 'qishui'] as ProviderId[]).filter(
    (p) => statuses[p].expired && !dismissed[p]
  );

  if (expiredProviders.length === 0) return null;

  return (
    <div className="relative z-20 shrink-0 px-4 py-1.5 space-y-1">
      {expiredProviders.map((provider) => (
        <div
          key={provider}
          className="px-3.5 py-2 rounded-xl flex items-center justify-between gap-3 backdrop-blur-xl animate-fade-soft"
          style={{
            background: 'var(--surface-2)',
            border: '1px solid rgba(245, 158, 11, 0.35)'
          }}
        >
          <div className="flex items-center gap-2 min-w-0 text-[12px]">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="truncate" style={{ color: 'var(--text-primary)' }}>
              {provider === 'netease' ? '网易云音乐' : '汽水音乐'}登录已过期，另一平台与当前播放队列不受影响
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => openAuthModal(provider)}
              className="h-6 px-2.5 rounded-lg text-[11.5px] font-medium cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)'
              }}
            >
              重新登录
            </button>
            <button
              type="button"
              onClick={() => setDismissed((d) => ({ ...d, [provider]: true }))}
              aria-label="忽略提示"
              className="w-6 h-6 rounded-lg flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ToastBanner() {
  const toast = useUiStore((s) => s.toast);

  if (!toast) return null;

  return (
    <div
      key={toast.id}
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed top-[56px] left-1/2 -translate-x-1/2 z-[60] max-w-[440px] px-4 py-2 rounded-full backdrop-blur-2xl text-[12.5px] font-medium text-center animate-fade-soft"
      style={{
        background: 'var(--modal-bg)',
        color: 'var(--text-primary)',
        border: '1px solid var(--dock-border)',
        boxShadow: 'var(--shadow-dock)'
      }}
    >
      {toast.message}
    </div>
  );
}
