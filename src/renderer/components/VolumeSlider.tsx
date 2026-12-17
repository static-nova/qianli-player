import { useEffect, useRef, useState } from 'react';
import { Volume1, Volume2, VolumeX } from 'lucide-react';
import { usePlayerStore } from '@renderer/stores/player-store';

const WHEEL_VOLUME_STEP_PCT = 5;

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
  muteIconClassName = 'w-[15px] h-[15px]',
  muteIconColor = 'var(--text-secondary)'
}: VolumeSliderProps) {
  const lastNonZeroVolume = usePlayerStore((s) => s.lastNonZeroVolume);
  const safeVolume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0.72;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const volumeRef = useRef(safeVolume);
  const onChangeRef = useRef(onChange);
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
        onChangeRef.current(nextPct / 100);
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const volumePct = Math.round(safeVolume * 100);
  const tooltipVisible = isDragging || isHovering;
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

  const endDrag = () => {
    setIsDragging(false);
    setIsHovering(false);
  };

  return (
    <div
      ref={containerRef}
      data-dragging={isDragging ? 'true' : 'false'}
      onPointerLeave={() => {
        if (!isDragging) setIsHovering(false);
      }}
      className={`am-capsule-bar flex items-center gap-1.5 ${className}`}
    >
      <button
        type="button"
        onClick={handleToggleMute}
        title={safeVolume === 0 ? '取消静音' : '静音'}
        aria-label={safeVolume === 0 ? '取消静音' : '静音'}
        className={`qianli-press-icon qianli-ripple ${muteButtonClassName} flex items-center justify-center acrylic-hover shrink-0 cursor-pointer`}
        style={{ color: muteIconColor }}
      >
        {safeVolume === 0 ? (
          <VolumeX className={muteIconClassName} strokeWidth={1.8} />
        ) : safeVolume < 0.5 ? (
          <Volume1 className={muteIconClassName} strokeWidth={1.8} />
        ) : (
          <Volume2 className={muteIconClassName} strokeWidth={1.8} />
        )}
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
          onPointerDown={(e) => {
            setIsDragging(true);
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // 忽略合成事件不支持 pointer capture
            }
          }}
          onChange={(e) => onChange(Number(e.target.value))}
          onPointerUp={(e) => {
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // 忽略释放异常
            }
            endDrag();
          }}
          onLostPointerCapture={endDrag}
          onPointerCancel={endDrag}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
        />
      </div>

      {showMaxIcon && (
        <Volume2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
      )}
    </div>
  );
}
