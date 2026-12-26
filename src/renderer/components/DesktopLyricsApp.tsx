import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Lock, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { installClickFeedback } from '@renderer/utils/click-feedback';
import {
  DESKTOP_LYRICS_DEFAULT_HEIGHT,
  DESKTOP_LYRICS_DEFAULT_WIDTH,
  DESKTOP_LYRICS_FONT_SIZE_MAX,
  DESKTOP_LYRICS_FONT_SIZE_MIN
} from '@shared/settings';
import type {
  DesktopLyricsCommand,
  DesktopLyricsPayload,
  DesktopLyricsResizeEdge,
  LyricWord
} from '@shared/types';

const KARAOKE_RAF_MAX_DRIFT_MS = 350;
const WHEEL_ZOOM_THROTTLE_MS = 70;

const RESIZE_HANDLES: ReadonlyArray<{
  edge: DesktopLyricsResizeEdge;
  className: string;
  label: string;
}> = [
  { edge: 'n', className: 'top-0 left-3 right-3 h-1.5 z-20 cursor-ns-resize', label: '向上调整桌面歌词高度' },
  { edge: 's', className: 'bottom-0 left-3 right-3 h-1.5 z-20 cursor-ns-resize', label: '向下调整桌面歌词高度' },
  { edge: 'w', className: 'left-0 top-3 bottom-3 w-1.5 z-20 cursor-ew-resize', label: '向左调整桌面歌词宽度' },
  { edge: 'e', className: 'right-0 top-3 bottom-3 w-1.5 z-20 cursor-ew-resize', label: '向右调整桌面歌词宽度' },
  { edge: 'nw', className: 'top-0 left-0 w-3 h-3 z-30 cursor-nwse-resize', label: '左上角调整桌面歌词大小' },
  { edge: 'ne', className: 'top-0 right-0 w-3 h-3 z-30 cursor-nesw-resize', label: '右上角调整桌面歌词大小' },
  { edge: 'sw', className: 'bottom-0 left-0 w-3 h-3 z-30 cursor-nesw-resize', label: '左下角调整桌面歌词大小' },
  { edge: 'se', className: 'bottom-0 right-0 w-3 h-3 z-30 cursor-nwse-resize', label: '右下角调整桌面歌词大小' }
];

const DEFAULT_PAYLOAD: DesktopLyricsPayload = {
  trackTitle: '',
  artist: '',
  isPlaying: false,
  currentLine: '',
  nextLine: '',
  currentTimeMs: 0,
  updatedAt: 0,
  locked: false,
  fontSize: 28,
  opacity: 0.95,
  theme: 'dark'
};

interface DesktopKaraokeLineProps {
  words: LyricWord[];
  playbackRate: number;
  currentTimeMs: number;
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
  playbackRate,
  currentTimeMs,
  updatedAt,
  isPlaying
}: DesktopKaraokeLineProps) {
  const wordRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const lastPaintedRef = useRef<number[]>([]);
  const anchorRef = useRef({
    effectiveBaseMs: currentTimeMs,
    anchorPerf: performance.now(),
    isPlaying
  });

  wordRefs.current.length = words.length;

  useLayoutEffect(() => {
    const nowPerf = performance.now();
    const ipcLagMs = updatedAt > 0 ? Math.max(0, Math.min(120, Date.now() - updatedAt)) : 0;
    const baseMs = currentTimeMs + (isPlaying ? ipcLagMs * playbackRate : 0);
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
      paintAt(anchor.effectiveBaseMs + elapsed * playbackRate);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [words, currentTimeMs, updatedAt, isPlaying, playbackRate]);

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
  const [resizingEdge, setResizingEdge] = useState<DesktopLyricsResizeEdge | null>(null);
  const [winSize, setWinSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : DESKTOP_LYRICS_DEFAULT_WIDTH,
    height: typeof window !== 'undefined' ? window.innerHeight : DESKTOP_LYRICS_DEFAULT_HEIGHT
  }));
  const dragStateRef = useRef<{
    pointerId: number;
    lastScreenX: number;
    lastScreenY: number;
  } | null>(null);
  const resizeStateRef = useRef<{
    edge: DesktopLyricsResizeEdge;
    pointerId: number;
    lastScreenX: number;
    lastScreenY: number;
  } | null>(null);
  const lastWheelZoomAtRef = useRef(0);

  useEffect(() => {
    return installClickFeedback(document);
  }, []);

  useEffect(() => {
    const off = window.qianliAPI?.onDesktopLyricsState?.((next) => {
      setPayload(next);
    });
    return () => {
      off?.();
    };
  }, []);

  useEffect(() => {
    const handleResize = () => {
      setWinSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', payload.theme);
  }, [payload.theme]);

  useEffect(() => {
    if (payload.locked) {
      if (dragStateRef.current) {
        dragStateRef.current = null;
        setIsDragging(false);
      }
      if (resizeStateRef.current) {
        resizeStateRef.current = null;
        setResizingEdge(null);
      }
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

  const endPointerResize = (target?: EventTarget | null, pointerId?: number) => {
    if (!resizeStateRef.current) return;
    if (pointerId !== undefined && resizeStateRef.current.pointerId !== pointerId) return;
    const activeId = resizeStateRef.current.pointerId;
    resizeStateRef.current = null;
    setResizingEdge(null);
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
    if (payload.locked || e.button !== 0 || resizeStateRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag="true"]')) return;
    sendCommand('drag-start');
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

  const handleResizePointerDown = (
    edge: DesktopLyricsResizeEdge,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (payload.locked || e.button !== 0) return;
    e.stopPropagation();
    resizeStateRef.current = {
      edge,
      pointerId: e.pointerId,
      lastScreenX: e.screenX,
      lastScreenY: e.screenY
    };
    setResizingEdge(edge);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 忽略合成事件不支持 pointer capture
    }
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const resize = resizeStateRef.current;
    if (!resize || resize.pointerId !== e.pointerId || payload.locked) return;
    e.stopPropagation();
    const dx = Math.round(e.screenX - resize.lastScreenX);
    const dy = Math.round(e.screenY - resize.lastScreenY);
    if (dx === 0 && dy === 0) return;
    resize.lastScreenX += dx;
    resize.lastScreenY += dy;
    window.qianliAPI?.resizeDesktopLyricsBy?.(resize.edge, dx, dy);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (payload.locked || !e.ctrlKey || e.deltaY === 0) return;
    e.preventDefault();
    const now = Date.now();
    if (now - lastWheelZoomAtRef.current < WHEEL_ZOOM_THROTTLE_MS) return;
    lastWheelZoomAtRef.current = now;
    sendCommand(e.deltaY < 0 ? 'font-up' : 'font-down');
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

  const isInteracting = isDragging || resizingEdge !== null;
  const canDecreaseFont = fontSize > DESKTOP_LYRICS_FONT_SIZE_MIN;
  const canIncreaseFont = fontSize < DESKTOP_LYRICS_FONT_SIZE_MAX;
  const cornerStrokeColor = isDark ? 'rgba(248, 250, 252, 0.56)' : 'rgba(15, 23, 42, 0.44)';

  return (
    <div
      data-locked={locked ? 'true' : 'false'}
      data-dragging={isDragging ? 'true' : 'false'}
      data-resizing={resizingEdge ?? ''}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => endPointerDrag(e.currentTarget, e.pointerId)}
      onPointerCancel={(e) => endPointerDrag(e.currentTarget, e.pointerId)}
      onLostPointerCapture={(e) => endPointerDrag(e.currentTarget, e.pointerId)}
      onWheel={handleWheel}
      className={`desktop-lyrics-root group relative w-full h-full flex flex-col items-center justify-center px-3.5 py-1.5 overflow-hidden select-none ${
        locked ? 'pointer-events-none' : isDragging ? 'cursor-grabbing' : 'cursor-grab'
      }`}
    >
      {/* 非锁定态悬停磨砂底衬与四角缩放视觉提示；不使用 -webkit-app-region: drag 以保留 Windows 原生 :hover */}
      {!locked && (
        <div
          className={`desktop-lyrics-hover-bg pointer-events-none absolute inset-0.5 rounded-xl transition-[opacity,translate] duration-150 ${
            isInteracting
              ? 'opacity-100'
              : 'opacity-0 -translate-y-[3px] group-hover:translate-y-0 group-focus-within:translate-y-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
          style={{
            background: isDark
              ? 'linear-gradient(180deg, rgba(32, 34, 42, 0.62) 0%, rgba(20, 22, 28, 0.70) 100%)'
              : 'linear-gradient(180deg, rgba(255, 255, 255, 0.76) 0%, rgba(246, 248, 252, 0.84) 100%)',
            border: isDark
              ? '1px solid rgba(255, 255, 255, 0.15)'
              : '1px solid rgba(15, 23, 42, 0.10)',
            backdropFilter: 'blur(20px) saturate(165%)',
            WebkitBackdropFilter: 'blur(20px) saturate(165%)',
            boxShadow: isDark
              ? '0 10px 28px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
              : '0 8px 24px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.94)'
          }}
          aria-hidden="true"
        >
          {/* 四角极简缩放指示角标 */}
          <span
            className="absolute top-1 left-1 w-2 h-2 rounded-tl border-t-[1.5px] border-l-[1.5px]"
            style={{ borderColor: cornerStrokeColor }}
          />
          <span
            className="absolute top-1 right-1 w-2 h-2 rounded-tr border-t-[1.5px] border-r-[1.5px]"
            style={{ borderColor: cornerStrokeColor }}
          />
          <span
            className="absolute bottom-1 left-1 w-2 h-2 rounded-bl border-b-[1.5px] border-l-[1.5px]"
            style={{ borderColor: cornerStrokeColor }}
          />
          <span
            className="absolute bottom-1 right-1 w-2.5 h-2.5 rounded-br border-b-2 border-r-2"
            style={{ borderColor: cornerStrokeColor }}
          />
        </div>
      )}

      {/* 8 方向透明边缘/角点缩放热区（替代 Windows 透明无边框窗缺失的原生 WS_THICKFRAME） */}
      {!locked &&
        RESIZE_HANDLES.map((handle) => (
          <div
            key={handle.edge}
            data-no-drag="true"
            data-resize-edge={handle.edge}
            aria-label={handle.label}
            title="拖拽边缘或角点调整窗口大小"
            onPointerDown={(e) => handleResizePointerDown(handle.edge, e)}
            onPointerMove={handleResizePointerMove}
            onPointerUp={(e) => endPointerResize(e.currentTarget, e.pointerId)}
            onPointerCancel={(e) => endPointerResize(e.currentTarget, e.pointerId)}
            onLostPointerCapture={(e) => endPointerResize(e.currentTarget, e.pointerId)}
            className={`absolute ${handle.className}`}
          />
        ))}

      {/* 缩放进行中的实时窗口尺寸胶囊提示 */}
      {!locked && resizingEdge && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-1.5 left-2.5 z-40 px-2 py-0.5 rounded-full text-[10px] font-medium tabular-nums"
          style={{
            background: isDark
              ? 'linear-gradient(180deg, rgba(38, 40, 48, 0.88) 0%, rgba(24, 26, 33, 0.92) 100%)'
              : 'linear-gradient(180deg, rgba(255, 255, 255, 0.90) 0%, rgba(246, 248, 252, 0.94) 100%)',
            border: isDark
              ? '1px solid rgba(255, 255, 255, 0.14)'
              : '1px solid rgba(15, 23, 42, 0.10)',
            backdropFilter: 'blur(24px) saturate(175%)',
            WebkitBackdropFilter: 'blur(24px) saturate(175%)',
            color: isDark ? 'rgba(255, 255, 255, 0.94)' : 'rgba(28, 28, 30, 0.92)',
            boxShadow: isDark
              ? '0 6px 16px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
              : '0 4px 12px rgba(15, 23, 42, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.95)'
          }}
        >
          {winSize.width} × {winSize.height}
        </div>
      )}

      {!locked && (
        <div
          data-no-drag="true"
          className={`absolute top-1.5 right-2 z-40 flex items-center gap-0.5 px-1 py-0.5 rounded-full transition-[opacity,translate] duration-150 ${
            isInteracting
              ? 'opacity-100'
              : 'opacity-0 -translate-y-[3px] group-hover:translate-y-0 group-focus-within:translate-y-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
          style={{
            background: isDark
              ? 'linear-gradient(180deg, rgba(38, 40, 48, 0.88) 0%, rgba(24, 26, 33, 0.92) 100%)'
              : 'linear-gradient(180deg, rgba(255, 255, 255, 0.90) 0%, rgba(246, 248, 252, 0.94) 100%)',
            border: isDark
              ? '1px solid rgba(255, 255, 255, 0.14)'
              : '1px solid rgba(15, 23, 42, 0.10)',
            backdropFilter: 'blur(24px) saturate(175%)',
            WebkitBackdropFilter: 'blur(24px) saturate(175%)',
            color: isDark ? 'rgba(255, 255, 255, 0.94)' : 'rgba(28, 28, 30, 0.92)',
            boxShadow: isDark
              ? '0 8px 20px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.15)'
              : '0 6px 18px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.96)'
          }}
        >
          <button
            type="button"
            onClick={() => sendCommand('prev')}
            title="上一首"
            aria-label="上一首"
            data-btn="icon"
            data-size="xs"
            className={`w-5 h-5 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer`}
          >
            <SkipBack className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => sendCommand('play-pause')}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
            data-btn="icon"
            data-size="xs"
            className={`w-5 h-5 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer`}
          >
            {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => sendCommand('next')}
            title="下一首"
            aria-label="下一首"
            data-btn="icon"
            data-size="xs"
            className={`w-5 h-5 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer`}
          >
            <SkipForward className="w-3 h-3" />
          </button>
          <span
            className="w-[1px] h-2.5 mx-0.5 opacity-25"
            style={{ background: 'currentColor' }}
            aria-hidden="true"
          />
          <button
            type="button"
            disabled={!canDecreaseFont}
            onClick={() => sendCommand('font-down')}
            title={`缩小字号（当前 ${fontSize}px，也可 Ctrl + 滚轮调节）`}
            aria-label="缩小桌面歌词字号"
            data-btn="icon"
            data-size="xs"
            className={`h-5 px-1 rounded-full flex items-center justify-center text-[10px] font-semibold leading-none ${toolbarBtnHoverClass} cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed`}
          >
            A-
          </button>
          <button
            type="button"
            disabled={!canIncreaseFont}
            onClick={() => sendCommand('font-up')}
            title={`放大字号（当前 ${fontSize}px，也可 Ctrl + 滚轮调节）`}
            aria-label="放大桌面歌词字号"
            data-btn="icon"
            data-size="xs"
            className={`h-5 px-1 rounded-full flex items-center justify-center text-[10px] font-semibold leading-none ${toolbarBtnHoverClass} cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed`}
          >
            A+
          </button>
          <span
            className="w-[1px] h-2.5 mx-0.5 opacity-25"
            style={{ background: 'currentColor' }}
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={() => sendCommand('toggle-lock')}
            title="锁定桌面歌词（鼠标穿透）"
            aria-label="锁定桌面歌词"
            data-btn="icon"
            data-size="xs"
            className={`w-5 h-5 rounded-full flex items-center justify-center ${toolbarBtnHoverClass} cursor-pointer`}
          >
            <Lock className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => sendCommand('close')}
            title="关闭桌面歌词"
            aria-label="关闭桌面歌词"
            data-btn="icon"
            data-size="xs"
            data-tone="danger"
            className={`w-5 h-5 rounded-full flex items-center justify-center ${closeBtnHoverClass} cursor-pointer`}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* 居中通透歌词正文 */}
      <div
        className="relative z-10 w-full max-w-full flex flex-col items-center justify-center text-center px-2"
        style={{ opacity }}
      >
        <div
          key={primaryText}
          className="glaze-desktop-line-enter desktop-lyrics-primary-text w-full font-bold leading-snug tracking-tight truncate"
          style={{ fontSize: `${fontSize}px` }}
        >
          {hasWords && words ? (
            <DesktopKaraokeLine
              words={words}
              playbackRate={payload.playbackRate ?? 1}
              currentTimeMs={currentTimeMs}
              updatedAt={updatedAt}
              isPlaying={isPlaying}
            />
          ) : (
            primaryText
          )}
        </div>

        {secondaryText && (
          <div
            key={`secondary-${secondaryText}`}
            className="glaze-desktop-line-enter desktop-lyrics-secondary-text w-full font-medium leading-snug truncate mt-0.5"
            style={{ fontSize: `${secondaryFontSize}px` }}
          >
            {secondaryText}
          </div>
        )}
      </div>
    </div>
  );
}
