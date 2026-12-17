import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Lock, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import type { DesktopLyricsCommand, DesktopLyricsPayload, LyricWord } from '@shared/types';

const KARAOKE_RAF_MAX_DRIFT_MS = 350;

const DEFAULT_PAYLOAD: DesktopLyricsPayload = {
  trackTitle: '',
  artist: '',
  isPlaying: false,
  currentLine: '',
  nextLine: '',
  currentTimeMs: 0,
  lyricOffsetMs: 0,
  updatedAt: 0,
  locked: false,
  fontSize: 28,
  opacity: 0.95,
  theme: 'dark'
};

interface DesktopKaraokeLineProps {
  words: LyricWord[];
  currentTimeMs: number;
  lyricOffsetMs: number;
  updatedAt: number;
  isPlaying: boolean;
}

/**
 * 桌面悬浮歌词逐字扫色组件：
 * 基于主窗口推送的时间锚点做本地 rAF 平滑插值，直接写入每词 CSS 变量，
 * 暂停或启用减弱动效时停止 rAF 零额外消耗。
 */
const DesktopKaraokeLine = memo(function DesktopKaraokeLine({
  words,
  currentTimeMs,
  lyricOffsetMs,
  updatedAt,
  isPlaying
}: DesktopKaraokeLineProps) {
  const wordRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const lastPaintedRef = useRef<number[]>([]);
  const anchorRef = useRef({
    effectiveBaseMs: currentTimeMs + lyricOffsetMs,
    anchorPerf: performance.now(),
    isPlaying
  });

  wordRefs.current.length = words.length;

  useLayoutEffect(() => {
    const nowPerf = performance.now();
    const ipcLagMs = updatedAt > 0 ? Math.max(0, Math.min(120, Date.now() - updatedAt)) : 0;
    const baseMs = currentTimeMs + lyricOffsetMs + (isPlaying ? ipcLagMs : 0);
    anchorRef.current = {
      effectiveBaseMs: baseMs,
      anchorPerf: nowPerf,
      isPlaying
    };

    const paintAt = (effectiveMs: number) => {
      for (let i = 0; i < words.length; i++) {
        const el = wordRefs.current[i];
        if (!el) continue;
        const w = words[i];
        let pct: number;
        if (w.durationMs <= 0) {
          pct = effectiveMs >= w.startMs ? 100 : 0;
        } else if (effectiveMs <= w.startMs) {
          pct = 0;
        } else if (effectiveMs >= w.startMs + w.durationMs) {
          pct = 100;
        } else {
          pct = ((effectiveMs - w.startMs) / w.durationMs) * 100;
        }
        const quantized = Math.round(pct * 4) / 4;
        if (lastPaintedRef.current[i] === quantized) continue;
        lastPaintedRef.current[i] = quantized;
        if (quantized <= 0) {
          el.style.setProperty('--dl-word-fill', '0%');
          el.style.setProperty('--dl-word-soft', '0%');
        } else if (quantized >= 100) {
          el.style.setProperty('--dl-word-fill', '100%');
          el.style.setProperty('--dl-word-soft', '100%');
        } else {
          const fill = Math.max(0, quantized - 4);
          const soft = Math.min(100, quantized + 6);
          el.style.setProperty('--dl-word-fill', `${fill}%`);
          el.style.setProperty('--dl-word-soft', `${soft}%`);
        }
      }
    };

    lastPaintedRef.current = new Array<number>(words.length).fill(-1);
    paintAt(baseMs);

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!isPlaying || reducedMotion) {
      return undefined;
    }

    let rafId: number | null = null;
    const tick = () => {
      rafId = null;
      const anchor = anchorRef.current;
      if (!anchor.isPlaying) return;
      const elapsed = Math.max(
        0,
        Math.min(KARAOKE_RAF_MAX_DRIFT_MS, performance.now() - anchor.anchorPerf)
      );
      paintAt(anchor.effectiveBaseMs + elapsed);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [words, currentTimeMs, lyricOffsetMs, updatedAt, isPlaying]);

  return (
    <span className="desktop-lyrics-karaoke-line">
      {words.map((word, idx) => (
        <span
          key={`${word.startMs}-${idx}`}
          ref={(el) => {
            wordRefs.current[idx] = el;
          }}
          className="desktop-lyrics-karaoke-word"
        >
          {word.text}
        </span>
      ))}
    </span>
  );
});

export function DesktopLyricsApp() {
  const [payload, setPayload] = useState<DesktopLyricsPayload>(DEFAULT_PAYLOAD);
  const [isDragging, setIsDragging] = useState(false);
  const dragStateRef = useRef<{
    pointerId: number;
    lastScreenX: number;
    lastScreenY: number;
  } | null>(null);

  useEffect(() => {
    const off = window.qianliAPI?.onDesktopLyricsState?.((next) => {
      setPayload(next);
    });
    return () => {
      off?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', payload.theme);
  }, [payload.theme]);

  useEffect(() => {
    if (payload.locked && dragStateRef.current) {
      dragStateRef.current = null;
      setIsDragging(false);
    }
  }, [payload.locked]);

  const sendCommand = (cmd: DesktopLyricsCommand) => {
    window.qianliAPI?.sendDesktopLyricsCommand?.(cmd);
  };

  const endPointerDrag = (target?: EventTarget | null, pointerId?: number) => {
    if (!dragStateRef.current) return;
    if (pointerId !== undefined && dragStateRef.current.pointerId !== pointerId) return;
    const activeId = dragStateRef.current.pointerId;
    dragStateRef.current = null;
    setIsDragging(false);
    const el = target as HTMLElement | null;
    try {
      if (el && typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(activeId)) {
        el.releasePointerCapture(activeId);
      }
    } catch {
      // 忽略释放指针捕获异常
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (payload.locked || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag="true"]')) return;
    dragStateRef.current = {
      pointerId: e.pointerId,
      lastScreenX: e.screenX,
      lastScreenY: e.screenY
    };
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 忽略合成事件不支持 pointer capture
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId || payload.locked) return;
    const dx = Math.round(e.screenX - drag.lastScreenX);
    const dy = Math.round(e.screenY - drag.lastScreenY);
    if (dx === 0 && dy === 0) return;
    drag.lastScreenX += dx;
    drag.lastScreenY += dy;
    window.qianliAPI?.moveDesktopLyricsBy?.(dx, dy);
  };

  const {
    trackTitle,
    artist,
    isPlaying,
    currentLine,
    nextLine,
    translation,
    words,
    currentTimeMs,
    lyricOffsetMs,
    updatedAt,
    locked,
    fontSize,
    opacity,
    theme
  } = payload;

  const isDark = theme === 'dark';
  const hasWords = Boolean(words && words.length > 0 && currentLine.trim());
  const fallbackHeadline = trackTitle.trim()
    ? artist.trim()
      ? `${trackTitle} · ${artist}`
      : trackTitle
    : '浅璃 · 桌面歌词';
  const primaryText = currentLine.trim() || fallbackHeadline;
  const secondaryText = translation?.trim() || nextLine.trim() || '';
  const secondaryFontSize = Math.max(12, Math.min(22, Math.round(fontSize * 0.5)));
  const toolbarBtnHoverClass = isDark ? 'hover:bg-white/15' : 'hover:bg-slate-900/10';
  const closeBtnHoverClass = isDark
    ? 'hover:bg-rose-500/25 hover:text-rose-300'
    : 'hover:bg-rose-500/15 hover:text-rose-600';

  return (
    <div
      data-locked={locked ? 'true' : 'false'}
      data-dragging={isDragging ? 'true' : 'false'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => endPointerDrag(e.currentTarget, e.pointerId)}
      onPointerCancel={(e) => endPointerDrag(e.currentTarget, e.pointerId)}
      onLostPointerCapture={(e) => endPointerDrag(e.currentTarget, e.pointerId)}
      className={`desktop-lyrics-root group relative w-full h-full flex flex-col items-center justify-center px-4 py-2 overflow-hidden select-none ${
        locked ? 'pointer-events-none' : isDragging ? 'cursor-grabbing' : 'cursor-grab'
      }`}
    >
      {/* 非锁定态悬停磨砂底衬与迷你播控工具栏；不使用 -webkit-app-region: drag 以保留 Windows 原生 :hover */}
      {!locked && (
        <div
          className={`desktop-lyrics-hover-bg pointer-events-none absolute inset-1 rounded-2xl transition-opacity duration-150 ${
            isDragging
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
          style={{
            background: isDark ? 'rgba(14, 18, 28, 0.58)' : 'rgba(248, 250, 254, 0.72)',
            border: isDark
              ? '1px solid rgba(255, 255, 255, 0.16)'
              : '1px solid rgba(15, 23, 42, 0.12)',
            backdropFilter: 'blur(16px)',
            boxShadow: isDark
              ? '0 10px 30px rgba(0, 0, 0, 0.34)'
              : '0 10px 28px rgba(15, 23, 42, 0.14)'
          }}
          aria-hidden="true"
        />
      )}

      {!locked && (
        <div
          data-no-drag="true"
          className={`absolute top-2 right-3 z-20 flex items-center gap-0.5 px-1.5 py-0.5 rounded-full transition-opacity duration-150 ${
            isDragging
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
          style={{
            background: isDark ? 'rgba(24, 29, 44, 0.82)' : 'rgba(255, 255, 255, 0.88)',
            border: isDark
              ? '1px solid rgba(255, 255, 255, 0.14)'
              : '1px solid rgba(15, 23, 42, 0.10)',
            color: isDark ? 'rgba(248, 250, 252, 0.92)' : 'rgba(18, 23, 34, 0.88)',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.22)'
          }}
        >
          <button
            type="button"
            onClick={() => sendCommand('prev')}
            title="上一首"
            aria-label="上一首"
            className={`w-6 h-6 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer transition-colors`}
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => sendCommand('play-pause')}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
            className={`w-6 h-6 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer transition-colors`}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => sendCommand('next')}
            title="下一首"
            aria-label="下一首"
            className={`w-6 h-6 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer transition-colors`}
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
          <span
            className="w-[1px] h-3 mx-0.5 opacity-25"
            style={{ background: 'currentColor' }}
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={() => sendCommand('toggle-lock')}
            title="锁定桌面歌词（鼠标穿透）"
            aria-label="锁定桌面歌词"
            className={`w-6 h-6 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer transition-colors`}
          >
            <Lock className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => sendCommand('close')}
            title="关闭桌面歌词"
            aria-label="关闭桌面歌词"
            className={`w-6 h-6 rounded-full flex items-center justify-center ${closeBtnHoverClass} cursor-pointer transition-colors`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 居中通透歌词正文 */}
      <div
        className="relative z-10 w-full max-w-full flex flex-col items-center justify-center text-center px-2"
        style={{ opacity }}
      >
        <div
          className="desktop-lyrics-primary-text w-full font-bold leading-snug tracking-tight truncate"
          style={{ fontSize: `${fontSize}px` }}
        >
          {hasWords && words ? (
            <DesktopKaraokeLine
              words={words}
              currentTimeMs={currentTimeMs}
              lyricOffsetMs={lyricOffsetMs}
              updatedAt={updatedAt}
              isPlaying={isPlaying}
            />
          ) : (
            primaryText
          )}
        </div>

        {secondaryText && (
          <div
            className="desktop-lyrics-secondary-text w-full font-medium leading-snug truncate mt-0.5"
            style={{ fontSize: `${secondaryFontSize}px` }}
          >
            {secondaryText}
          </div>
        )}
      </div>
    </div>
  );
}
