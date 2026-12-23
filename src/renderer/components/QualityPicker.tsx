import { getProviderDescriptor, isOnlineProviderId } from '@shared/providers';
import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import {
  getAudioQualityMeta,
  getProviderQualityOptions
} from '@shared/audio-quality';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';

const POPOVER_CLOSE_MS = 170;

/** Apple Lossless 风格双弧声波徽标 */
function AppleLosslessIcon() {
  return (
    <svg
      className="w-[14px] h-[14px] shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4.5 10.2v3.6M8.2 7.5v9M12 5.2v13.6M15.8 7.5v9M19.5 10.2v3.6" />
    </svg>
  );
}

/** Apple 空间音频环绕声波徽标 */
function AppleSpatialIcon() {
  return (
    <svg
      className="w-[14px] h-[14px] shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <path d="M8.4 8.7a4.9 4.9 0 0 0 0 6.6M15.6 8.7a4.9 4.9 0 0 1 0 6.6" />
      <path d="M5.4 6.2a8.6 8.6 0 0 0 0 11.6M18.6 6.2a8.6 8.6 0 0 1 0 11.6" />
    </svg>
  );
}

interface QualityPickerProps {
  isDark: boolean;
  align?: 'left' | 'center' | 'right';
  variant?: 'apple-badge';
  compact?: boolean;
  disabled?: boolean;
  isLocal?: boolean;
}

export function QualityPicker({
  isDark,
  align = 'right',
  compact = false,
  disabled = false,
  isLocal = false
}: QualityPickerProps) {
  const provider = usePlayerStore(s => s.queue[s.currentIndex]?.provider);
  const activeProvider = useUiStore((s) => s.activeProvider);
  const targetProvider = isOnlineProviderId(provider) ? provider : activeProvider;
  const source = getProviderDescriptor(targetProvider);
  const audioQuality = usePlayerStore((s) => s.audioQualityByProvider?.[targetProvider] ?? s.audioQuality);
  const resolvedQuality = usePlayerStore((s) => s.resolvedQuality);
  const currentBitrate = usePlayerStore((s) => s.currentBitrate);
  const setAudioQuality = usePlayerStore((s) => s.setAudioQuality);
  const qualityOptions = getProviderQualityOptions(targetProvider);

  const [open, setOpen] = useState(false);
  const { rendered: popoverRendered, stateAttr: popoverState } = usePresence(open, POPOVER_CLOSE_MS);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (wrapRef.current && target && !wrapRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const currentMeta = getAudioQualityMeta(audioQuality, targetProvider);
  const actualMeta = resolvedQuality ? getAudioQualityMeta(resolvedQuality, targetProvider) : null;
  const bitrateKbps = currentBitrate ? Math.round(currentBitrate / 1000) : null;

  const titleParts = [`切换音质（当前偏好：${currentMeta.label}`];
  if (actualMeta && resolvedQuality !== audioQuality) {
    titleParts.push(`，当前曲目实际：${actualMeta.label}`);
  }
  if (bitrateKbps) {
    titleParts.push(` · ${bitrateKbps} kbps`);
  }
  titleParts.push('）');

  const isSpatialQuality =
    currentMeta.value === 'vivid' ||
    currentMeta.value === 'sky' ||
    currentMeta.value === 'jyeffect' ||
    currentMeta.value === 'jymaster';

  const compactAppleLabel =
    currentMeta.value === 'jymaster'
      ? '母带'
      : currentMeta.value === 'vivid'
        ? '全景声'
        : currentMeta.value === 'sky'
          ? '环绕声'
          : currentMeta.value === 'jyeffect'
            ? '臻音'
            : currentMeta.value === 'hires'
              ? 'Hi-Res'
              : currentMeta.value === 'lossless'
                ? '无损'
                : currentMeta.value === 'exhigh'
                  ? '极高'
                  : currentMeta.value === 'higher'
                    ? '较高'
                    : '标准';

  const displayAppleLabel = compact ? compactAppleLabel : currentMeta.label;

  const popoverAlignClass =
    align === 'left'
      ? 'left-0'
      : align === 'center'
        ? 'left-1/2 -translate-x-1/2'
        : 'right-0';

  if (isLocal) {
    return (
      <div className="relative shrink-0">
        <button
          type="button"
          disabled
          title="本地音频按原文件播放，无需切换在线音质"
          aria-label="本地音频原声"
          className={`${compact ? 'h-7 px-2' : 'h-[22px] px-2'} rounded-full text-[11px] font-medium tracking-[0.02em] inline-flex items-center gap-1 opacity-75 cursor-default whitespace-nowrap`}
          style={{
            background: 'var(--badge-local-bg)',
            color: 'var(--badge-local-text)'
          }}
        >
          <AppleLosslessIcon />
          <span>{compact ? '本地' : '本地原声'}</span>
        </button>
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        title={titleParts.join('')}
        aria-label="切换音质"
        aria-expanded={open}
        className={`qianli-press qianli-ripple ${compact ? 'h-8 px-2.5' : 'h-[22px] px-2'} rounded-full text-[11px] font-medium tracking-[0.02em] inline-flex items-center gap-1 acrylic-hover disabled:opacity-40 cursor-pointer whitespace-nowrap`}
        style={{
          background: open ? 'var(--surface-2)' : 'transparent',
          color: open
            ? 'var(--am-accent-text)'
            : currentMeta.premium
              ? isDark
                ? 'rgba(255, 255, 255, 0.88)'
                : 'rgba(15, 23, 42, 0.82)'
              : 'var(--text-secondary)'
        }}
      >
        {isSpatialQuality ? <AppleSpatialIcon /> : <AppleLosslessIcon />}
        <span>{displayAppleLabel}</span>
      </button>

      {popoverRendered && (
        <div className={`absolute bottom-full mb-2.5 z-30 ${popoverAlignClass}`}>
          <div
            data-state={popoverState}
            className="am-popover am-glass-vibrancy w-[248px] rounded-[14px] overflow-hidden"
            style={{
              background: 'var(--modal-bg)',
              border: '1px solid var(--dock-border)',
              boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
            }}
          >
            <div
              className="px-3 py-2 flex items-center justify-between text-[11px]"
              style={{
                color: 'var(--text-muted)',
                borderBottom: '1px solid var(--divider)'
              }}
            >
              <span>{source?.name ?? '在线'}音质</span>
              {(actualMeta || bitrateKbps) && (
                <span className="tabular-nums">
                  {actualMeta ? actualMeta.short : ''}
                  {actualMeta && bitrateKbps ? ' · ' : ''}
                  {bitrateKbps ? `${bitrateKbps}k` : ''}
                </span>
              )}
            </div>

            <div className="max-h-[304px] overflow-y-auto thin-scroll p-1.5 space-y-0.5">
              {qualityOptions.map((opt) => {
                const active = currentMeta.value === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      void setAudioQuality(opt.value, targetProvider);
                    }}
                    data-current={active ? 'true' : 'false'}
                    className="qianli-press-row qianli-ripple w-full px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-[12.5px] font-semibold truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {opt.label}
                        </span>
                        <span
                          className="text-[9.5px] px-1.5 py-[1px] rounded font-semibold shrink-0"
                          style={{
                            background: opt.premium ? 'var(--badge-preview-bg)' : 'var(--pill-bg)',
                            color: opt.premium ? 'var(--badge-preview-text)' : 'var(--text-secondary)'
                          }}
                        >
                          {opt.short}
                        </span>
                      </div>
                      <div className="text-[10.5px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                        {targetProvider === 'qq' && opt.value === 'higher'
                          ? '128 kbps · MP3'
                          : targetProvider === 'qq' && opt.value === 'standard'
                            ? '96 kbps · M4A'
                            : opt.desc}
                      </div>
                    </div>
                    {active && (
                      <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--am-accent)' }} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
