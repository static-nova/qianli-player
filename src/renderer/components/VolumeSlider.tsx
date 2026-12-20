import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { usePlayerStore } from '@renderer/stores/player-store';

const WHEEL_VOLUME_STEP_PCT = 5;

/** Apple Music 风格细线圆润扬声器 + 渐进声波弧线图标（与底栏 1.7px 线性图标等重） */
function SfSpeakerIcon({ level, className }: { level: 0 | 1 | 2; className: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M11.05 5.45 7.35 8.75H4.9c-.88 0-1.6.72-1.6 1.6v3.3c0 .88.72 1.6 1.6 1.6h2.45l3.7 3.3c.65.57 1.65.11 1.65-.75V6.2c0-.86-1-1.32-1.65-.75Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {level === 0 ? (
        <path
          d="M16.2 9.8 20.4 14.2M20.4 9.8 16.2 14.2"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      ) : (
        <>
          <path
            d="M15.75 9.3a4.05 4.05 0 0 1 0 5.4"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          {level === 2 && (
            <path
              d="M18.65 6.7a7.75 7.75 0 0 1 0 10.6"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          )}
        </>
      )}
    </svg>
  );
}

interface VolumeSliderProps {
  volume: number;
  isDark: boolean;
  onChange(volume: number): void;
  className?: string;
  trackHeightClass?: string;
  showMaxIcon?: boolean;
  muteButtonClassName?: string;
  muteIconClassName?: string;
  muteIconColor?: string;
}

export function VolumeSlider({
  volume,
  isDark,
  onChange,
  className = 'w-[92px]',
  trackHeightClass = 'h-[3.5px]',
  showMaxIcon = false,
  muteButtonClassName = 'w-8 h-8 rounded-full',
  muteIconClassName = 'w-[16px] h-[16px]',
  muteIconColor = 'var(--text-secondary)'
}: VolumeSliderProps) {
  const lastNonZeroVolume = usePlayerStore((s) => s.lastNonZeroVolume);
  const safeVolume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0.72;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const volumeRef = useRef(safeVolume);
  const onChangeRef = useRef(onChange);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isHovering, setIsHovering] = useState(false);

  volumeRef.current = safeVolume;
  onChangeRef.current = onChange;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const dir =
        e.deltaY !== 0
          ? e.deltaY < 0
            ? 1
            : -1
          : e.deltaX !== 0
            ? e.deltaX > 0
              ? 1
              : -1
            : 0;
      if (dir === 0) return;

      e.preventDefault();
      e.stopPropagation();

      const step = e.shiftKey ? 1 : WHEEL_VOLUME_STEP_PCT;
      const curPct = Math.round(Math.min(1, Math.max(0, volumeRef.current)) * 100);
      const nextPct = Math.min(100, Math.max(0, curPct + dir * step));
      setIsHovering(true);
      if (nextPct !== curPct) {
        // 一帧内可能收到多个滚轮事件，不能等 React 重绘后才更新基准。
        volumeRef.current = nextPct / 100;
        onChangeRef.current(volumeRef.current);
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const volumePct = Math.round(safeVolume * 100);
  const tooltipVisible = isDragging || isHovering || keyboardFocus;
  const clampedLeftPct = Math.min(88, Math.max(12, volumePct));

  const handleToggleMute = () => {
    if (safeVolume > 0) {
      onChange(0);
    } else {
      const restore =
        Number.isFinite(lastNonZeroVolume) && lastNonZeroVolume > 0 ? lastNonZeroVolume : 0.72;
      onChange(restore);
    }
  };

  // 透明的原生滑块仍有一个可拖动的滑块头。按可见轨道位置取值，避免点在滑块头上时不响应。
  const updateFromPointer = (event: PointerEvent<HTMLInputElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width <= 0) return;
    const offset = event.clientX - left;
    const fraction = offset <= 2 ? 0 : offset >= width - 2 ? 1 : offset / width;
    const next = Math.round(fraction * 100) / 100;
    if (next !== volumeRef.current) {
      volumeRef.current = next;
      onChangeRef.current(next);
    }
  };

  const endDrag = () => {
    setIsDragging(false);
    setIsHovering(false);
  };

  return (
    <div
      ref={containerRef}
      data-keyboard-focus={keyboardFocus}
      data-dragging={isDragging ? 'true' : 'false'}
      onPointerLeave={() => {
        if (!isDragging) setIsHovering(false);
      }}
      className={`am-capsule-bar flex items-center gap-1 ${className}`}
    >
      <button
        type="button"
        onClick={handleToggleMute}
        title={safeVolume === 0 ? '取消静音' : '静音'}
        aria-label={safeVolume === 0 ? '取消静音' : '静音'}
        className={`qianli-press-icon qianli-ripple ${muteButtonClassName} flex items-center justify-center acrylic-hover shrink-0 cursor-pointer`}
        style={{ color: muteIconColor }}
      >
        <SfSpeakerIcon
          level={safeVolume === 0 ? 0 : safeVolume < 0.5 ? 1 : 2}
          className={muteIconClassName}
        />
      </button>

      <div
        className="relative flex-1 h-4 flex items-center"
        onPointerEnter={() => setIsHovering(true)}
        onPointerLeave={() => {
          if (!isDragging) setIsHovering(false);
        }}
      >
        {/* 悬停 / 拖动时显示的音量百分比玻璃气泡（贴近音量轨上方，避让顶置进度线） */}
        <div
          aria-hidden={!tooltipVisible}
          className="pointer-events-none absolute bottom-[calc(100%-2px)] px-1.5 py-[1px] rounded text-[10px] leading-[15px] font-medium tabular-nums backdrop-blur-xl shadow-md transition-all duration-150"
          style={{
            left: `${clampedLeftPct}%`,
            opacity: tooltipVisible ? 1 : 0,
            transform: tooltipVisible
              ? 'translate3d(-50%, 0, 0) scale(1)'
              : 'translate3d(-50%, 3px, 0) scale(0.92)',
            background: 'var(--modal-bg)',
            color: 'var(--text-primary)',
            border: '1px solid var(--dock-border)'
          }}
        >
          {volumePct}%
        </div>

        <div
          className={`am-capsule-track pointer-events-none relative w-full ${trackHeightClass} rounded-full overflow-hidden transition-all duration-200`}
          style={{
            background: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.13)'
          }}
        >
          <div
            className="h-full rounded-full"
            style={{
              width: `${volumePct}%`,
              background: 'var(--text-primary)'
            }}
          />
        </div>

        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={safeVolume}
          aria-label="音量"
          aria-valuetext={volumePct + '%'}
          onFocus={(e) => setKeyboardFocus(e.currentTarget.matches(':focus-visible'))}
          onKeyDown={(e) => { if (e.key !== 'Tab') setKeyboardFocus(true); }}
          onBlur={() => setKeyboardFocus(false)}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            setKeyboardFocus(false);
            setIsDragging(true);
            updateFromPointer(e);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) updateFromPointer(e);
          }}
          onChange={(e) => onChange(Number(e.target.value))}
          onPointerUp={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            updateFromPointer(e);
            e.currentTarget.releasePointerCapture(e.pointerId);
            endDrag();
          }}
          onLostPointerCapture={endDrag}
          onPointerCancel={endDrag}
          className="absolute inset-0 w-full h-full touch-none opacity-0 cursor-pointer z-10"
        />
      </div>

      {showMaxIcon && (
        <span className="shrink-0 inline-flex" style={{ color: 'var(--text-muted)' }}>
          <SfSpeakerIcon level={2} className="w-[15px] h-[15px]" />
        </span>
      )}
    </div>
  );
}
