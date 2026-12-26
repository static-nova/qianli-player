import { SlidingPill } from './SlidingIndicator';
import { isOnlineProviderId, getProviderDescriptor } from '@shared/providers';
import type { OnlineProviderId } from '@shared/types';

interface ProviderTabsProps<T extends OnlineProviderId | 'all'> {
  label: string;
  options: readonly T[];
  selected: T;
  onSelect: (provider: T) => void;
}

export function ProviderTabs<T extends OnlineProviderId | 'all'>({
  label, options, selected, onSelect
}: ProviderTabsProps<T>) {
  if (options.length < 2) return null;
  return (
    <div
      role="group"
      aria-label={label}
      className="relative isolate inline-flex items-center gap-0.5 rounded-full p-[3px] shrink-0"
      style={{ background: 'var(--surface-1)', border: '1px solid var(--divider)' }}
    >
      <SlidingPill style={{
        borderRadius: '999px',
        backgroundColor: isOnlineProviderId(selected)
          ? getProviderDescriptor(selected).badgeBg : 'var(--am-accent-soft)'
      }} />
      {options.map(id => {
        const active = selected === id;
        const meta = isOnlineProviderId(id) ? getProviderDescriptor(id) : null;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            data-active={active}
            data-btn="secondary"
            onClick={() => { if (!active) onSelect(id); }}
            className="qianli-press qianli-ripple acrylic-hover rounded-full h-7 px-3.5 text-[12px] font-medium cursor-pointer"
            style={active ? {
              color: meta?.badgeText ?? 'var(--am-accent-text)'
            } : { color: 'var(--text-secondary)' }}
          >
            {meta ? (meta.shortName.length <= 2 ? meta.name : meta.shortName) : '全部'}
          </button>
        );
      })}
    </div>
  );
}
