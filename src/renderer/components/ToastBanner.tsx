import { ONLINE_PROVIDERS, getProviderDescriptor } from '@shared/providers';
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import type { OnlineProviderId } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';

const TOAST_CLOSE_MS = 210;

export function ExpiredAuthBanner() {
  const statuses = useAuthStore((s) => s.statuses);
  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const [dismissed, setDismissed] = useState<Partial<Record<OnlineProviderId, boolean>>>({});

  // 当过期态恢复正常后重置忽略标记，确保后续再次过期可重新提示
  useEffect(() => {
    setDismissed((prev) => {
      const next = { ...prev };
      for (const provider of ONLINE_PROVIDERS) {
        if (!statuses[provider]?.expired) delete next[provider];
      }
      return next;
    });
  }, [statuses]);

  return ONLINE_PROVIDERS.map(provider => (
    <ExpiredNotice key={provider} provider={provider}
      open={Boolean(statuses[provider]?.expired && !dismissed[provider])}
      onDismiss={() => setDismissed(d => ({ ...d, [provider]: true }))}
      onLogin={() => openAuthModal(provider)} />
  ));
}

function ExpiredNotice({ provider, open, onDismiss, onLogin }: {
  provider: OnlineProviderId;
  open: boolean;
  onDismiss: () => void;
  onLogin: () => void;
}) {
  const { rendered, stateAttr } = usePresence(open, 180);
  if (!rendered) return null;
  return (
    <div inert={!open} data-state={stateAttr} className="glaze-auth-notice app-no-drag relative z-20 shrink-0">
      <div className="overflow-hidden min-h-0 pr-[var(--stage-scrollbar)]">
        <div className="w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)] mt-1 mb-1.5">
        <div
          className="px-3.5 py-2 rounded-xl flex items-center justify-between gap-3 backdrop-blur-xl"
          style={{
            background: 'var(--surface-2)',
            border: '1px solid rgba(245, 158, 11, 0.35)'
          }}
        >
          <div className="flex items-center gap-2 min-w-0 text-[12px]">
            <AlertCircle
              className="w-4 h-4 shrink-0"
              style={{ color: 'var(--status-warning)' }}
            />
            <span className="truncate" style={{ color: 'var(--text-primary)' }}>
              {getProviderDescriptor(provider).name}登录已过期，请重新扫码登录以同步歌单与会员音质
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onLogin}
              data-ripple="accent"
              className="qianli-press qianli-ripple h-6 px-2.5 rounded-lg text-[11.5px] font-medium cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)'
              }}
            >
              重新登录
            </button>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="忽略提示"
              className="qianli-press-icon qianli-ripple w-6 h-6 rounded-lg flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}

export function ToastBanner() {
  const toast = useUiStore((s) => s.toast);
  const [cachedToast, setCachedToast] = useState(toast);
  const { rendered, stateAttr } = usePresence(Boolean(toast), TOAST_CLOSE_MS);

  const previous = useRef(toast);
  const [bump, setBump] = useState<'a' | 'b'>();
  useEffect(() => {
    if (!toast) setBump(undefined);
    else if (previous.current && previous.current.id !== toast.id) {
      setBump(value => value === 'a' ? 'b' : 'a');
    }
    previous.current = toast;
    if (toast) {
      setCachedToast(toast);
    }
  }, [toast]);

  if (!rendered || !cachedToast) return null;

  return (
    <div style={{ viewTransitionName: 'glaze-chrome-toast' }} className="pointer-events-none fixed top-[56px] left-1/2 -translate-x-1/2 z-[60]">
      <div
        role="status"
        aria-live="polite"
        data-state={stateAttr}
        data-bump={bump}
        className="glaze-toast-bump qianli-toast-pill max-w-[440px] px-4 py-2 rounded-full backdrop-blur-2xl text-[12.5px] font-medium text-center"
        style={{
          background: 'var(--modal-bg)',
          color: 'var(--text-primary)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock)'
        }}
      >
        <span className="block glaze-reveal" key={cachedToast.id}>{cachedToast.message}</span>
      </div>
    </div>
  );
}
