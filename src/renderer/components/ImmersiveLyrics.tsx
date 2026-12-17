import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  ClipboardCopy,
  Copy,
  Download,
  Heart,
  Languages,
  ListMusic,
  Loader2,
  Minus,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
  X
} from 'lucide-react';
import { exportLinesToLrc, findActiveLyricIndex, getInterludeState } from '@shared/lyrics';
import type { LyricAlign, LyricFontSize, LyricWord, UnifiedTrack } from '@shared/types';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useActiveQueue } from '@renderer/stores/use-active-queue';
import { useUiStore } from '@renderer/stores/ui-store';
import { QualityPicker } from './QualityPicker';
import { VolumeSlider } from './VolumeSlider';
import { CrossfadeImage } from './CrossfadeImage';
import { copyTextToClipboard } from '@renderer/utils/clipboard';
import { usePresence } from '@renderer/utils/use-presence';

const CLOSE_DURATION_MS = 290;
const QUEUE_PANE_CLOSE_MS = 320;
const KARAOKE_RAF_MAX_DRIFT_MS = 350;

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function formatOffsetLabel(offsetMs: number): string {
  const sec = offsetMs / 1000;
  if (offsetMs > 0) return `+${sec.toFixed(1)}s`;
  return `${sec.toFixed(1)}s`;
}

function sanitizeFilenamePart(raw: string): string {
  return raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
}

interface ActiveKaraokeLineProps {
  words: LyricWord[];
  isDark: boolean;
  draggingMs: number | null;
  hidden: boolean;
}

/**
 * 仅在当前激活行且存在逐字时间戳时挂载的卡拉 OK 扫色组件：
 * 通过 store 订阅 + 播放态 rAF 插值直接写入每个字词的 CSS 变量，
 * 避免 4-10Hz/60Hz 高频进度触发歌词列表或外层组件重渲染，暂停/隐藏时停止 rAF 零能耗。
 */
const ActiveKaraokeLine = memo(function ActiveKaraokeLine({
  words,
  isDark,
  draggingMs,
  hidden
}: ActiveKaraokeLineProps) {
  const wordRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const lastPaintedRef = useRef<number[]>([]);
  wordRefs.current.length = words.length;

  useLayoutEffect(() => {
    lastPaintedRef.current = new Array<number>(words.length).fill(-1);

    const paintAt = (effectiveTimeMs: number) => {
      for (let i = 0; i < words.length; i++) {
        const el = wordRefs.current[i];
        if (!el) continue;
        const w = words[i];
        let pct: number;
        if (w.durationMs <= 0) {
          pct = effectiveTimeMs >= w.startMs ? 100 : 0;
        } else if (effectiveTimeMs <= w.startMs) {
          pct = 0;
        } else if (effectiveTimeMs >= w.startMs + w.durationMs) {
          pct = 100;
        } else {
          pct = ((effectiveTimeMs - w.startMs) / w.durationMs) * 100;
        }
        const quantized = Math.round(pct * 4) / 4;
        if (lastPaintedRef.current[i] === quantized) continue;
        lastPaintedRef.current[i] = quantized;
        if (quantized <= 0) {
          el.style.setProperty('--am-word-fill', '0%');
          el.style.setProperty('--am-word-soft', '0%');
        } else if (quantized >= 100) {
          el.style.setProperty('--am-word-fill', '100%');
          el.style.setProperty('--am-word-soft', '100%');
        } else {
          const fill = Math.max(0, quantized - 4);
          const soft = Math.min(100, quantized + 6);
          el.style.setProperty('--am-word-fill', `${fill}%`);
          el.style.setProperty('--am-word-soft', `${soft}%`);
        }
      }
    };

    const computeEffectiveMs = (audioMs: number, state: ReturnType<typeof usePlayerStore.getState>) => {
      const previewOffset = state.isPreviewOnly && state.previewStartMs > 0 ? state.previewStartMs : 0;
      return audioMs + previewOffset + state.lyricOffsetMs;
    };

    const initialState = usePlayerStore.getState();
    let anchorAudioMs = initialState.currentTimeMs;
    let anchorPerf = performance.now();

    paintAt(computeEffectiveMs(draggingMs ?? initialState.currentTimeMs, initialState));

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion || draggingMs !== null || hidden) {
      return undefined;
    }

    let rafId: number | null = null;

    const stopRaf = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = () => {
      rafId = null;
      const s = usePlayerStore.getState();
      if (!s.isPlaying) return;
      const elapsed = Math.max(0, Math.min(KARAOKE_RAF_MAX_DRIFT_MS, performance.now() - anchorPerf));
      paintAt(computeEffectiveMs(anchorAudioMs + elapsed, s));
      rafId = window.requestAnimationFrame(tick);
    };

    const startRaf = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (initialState.isPlaying) {
      startRaf();
    }

    const unsub = usePlayerStore.subscribe((state, prev) => {
      if (
        state.currentTimeMs === prev.currentTimeMs &&
        state.isPlaying === prev.isPlaying &&
        state.lyricOffsetMs === prev.lyricOffsetMs &&
        state.previewStartMs === prev.previewStartMs &&
        state.isPreviewOnly === prev.isPreviewOnly
      ) {
        return;
      }
      anchorAudioMs = state.currentTimeMs;
      anchorPerf = performance.now();
      paintAt(computeEffectiveMs(state.currentTimeMs, state));
      if (state.isPlaying) {
        startRaf();
      } else {
        stopRaf();
      }
    });

    return () => {
      stopRaf();
      unsub();
    };
  }, [words, draggingMs, hidden]);

  return (
    <span
      className="am-karaoke-line"
      style={{
        ['--am-karaoke-filled' as string]: isDark ? '#ffffff' : '#101522',
        ['--am-karaoke-unfilled' as string]: isDark
          ? 'rgba(255, 255, 255, 0.36)'
          : 'rgba(16, 21, 34, 0.30)'
      }}
    >
      {words.map((word, idx) => (
        <span
          key={`${word.startMs}-${idx}`}
          ref={(el) => {
            wordRefs.current[idx] = el;
          }}
          className="am-karaoke-word"
        >
          {word.text}
        </span>
      ))}
    </span>
  );
});

interface ImmersiveProgressBarProps {
  currentTrack: UnifiedTrack;
  isDark: boolean;
  onDraggingChange: (draggingMs: number | null) => void;
}

/** 独立订阅 currentTimeMs 的进度条子组件，避免 4-10Hz timeupdate 触发整页重渲染 */
const ImmersiveProgressBar = memo(function ImmersiveProgressBar({
  currentTrack,
  isDark,
  onDraggingChange
}: ImmersiveProgressBarProps) {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const seek = usePlayerStore((s) => s.seek);

  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const [showRemainingTime, setShowRemainingTime] = useState(true);
  const isPointerDraggingRef = useRef(false);
  const latestDragMsRef = useRef<number | null>(null);

  useEffect(() => {
    isPointerDraggingRef.current = false;
    latestDragMsRef.current = null;
    setDraggingMs(null);
    onDraggingChange(null);
  }, [currentTrack.uid, onDraggingChange]);

  const effectiveTimeMs = draggingMs ?? currentTimeMs;
  const effectiveDuration = durationMs > 0 ? durationMs : currentTrack.durationMs || 1;
  const progressPct = Math.min(100, Math.max(0, (effectiveTimeMs / effectiveDuration) * 100));
  const remainingMs = Math.max(0, effectiveDuration - effectiveTimeMs);

  const commitDrag = (fallbackVal: number) => {
    if (!isPointerDraggingRef.current) return;
    isPointerDraggingRef.current = false;
    const target = latestDragMsRef.current ?? fallbackVal;
    latestDragMsRef.current = null;
    setDraggingMs(null);
    onDraggingChange(null);
    seek(target);
  };

  return (
    <div
      data-dragging={draggingMs !== null ? 'true' : 'false'}
      className="am-capsule-bar w-full mt-3.5 xl:mt-5 space-y-1.5"
    >
      <div className="relative h-4 flex items-center">
        <div
          className="am-capsule-track pointer-events-none relative w-full h-[5px] rounded-full overflow-hidden transition-all duration-200"
          style={{
            background: isDark ? 'rgba(255,255,255,0.20)' : 'rgba(15,23,42,0.14)'
          }}
        >
          <div
            className={`h-full rounded-full ${draggingMs === null ? 'transition-[width] duration-150 ease-linear' : ''}`}
            style={{
              width: `${progressPct}%`,
              background: 'var(--text-primary)'
            }}
          />
        </div>
        <input
          type="range"
          min={0}
          max={effectiveDuration}
          step={200}
          value={Math.min(effectiveTimeMs, effectiveDuration)}
          aria-label="播放进度"
          onPointerDown={(e) => {
            isPointerDraggingRef.current = true;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // 忽略合成事件不支持 pointer capture
            }
          }}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (isPointerDraggingRef.current) {
              latestDragMsRef.current = val;
              setDraggingMs(val);
              onDraggingChange(val);
            } else {
              seek(val);
            }
          }}
          onPointerUp={(e) => {
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // 忽略释放异常
            }
            commitDrag(Number(e.currentTarget.value));
          }}
          onLostPointerCapture={(e) => {
            commitDrag(Number(e.currentTarget.value));
          }}
          onPointerCancel={() => {
            isPointerDraggingRef.current = false;
            latestDragMsRef.current = null;
            setDraggingMs(null);
            onDraggingChange(null);
          }}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
        />
      </div>

      <div
        className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 pt-0.5 text-[11px] font-medium tabular-nums"
        style={{ color: 'var(--text-muted)' }}
      >
        <span className="justify-self-start">{formatTime(effectiveTimeMs)}</span>
        <div className="justify-self-center">
          <QualityPicker
            isDark={isDark}
            align="center"
            variant="apple-badge"
            isLocal={currentTrack.provider === 'local'}
          />
        </div>
        <button
          type="button"
          onClick={() => setShowRemainingTime((v) => !v)}
          title="点击切换剩余时长 / 总时长"
          className="qianli-press justify-self-end hover:opacity-90 cursor-pointer"
        >
          {showRemainingTime ? `-${formatTime(remainingMs)}` : formatTime(effectiveDuration)}
        </button>
      </div>
    </div>
  );
});

interface ImmersiveLyricsStageProps {
  trackUid: string;
  isDark: boolean;
  showTranslation: boolean;
  showRomanization: boolean;
  lyricFontSize: LyricFontSize;
  lyricAlign: LyricAlign;
  lyricBlur: boolean;
  lyricsQueueOpen: boolean;
  draggingMs: number | null;
}

const LYRIC_SIZE_CLASSES: Record<
  LyricFontSize,
  { main: string; trans: string; roma: string }
> = {
  sm: {
    main: 'text-[clamp(24px,2.3vw,36px)]',
    trans: 'text-[clamp(14.5px,1.15vw,18.5px)]',
    roma: 'text-[clamp(12px,0.95vw,15px)]'
  },
  md: {
    main: 'text-[clamp(29px,2.85vw,45px)]',
    trans: 'text-[clamp(16px,1.35vw,21.5px)]',
    roma: 'text-[clamp(13px,1.05vw,16.5px)]'
  },
  lg: {
    main: 'text-[clamp(34px,3.35vw,54px)]',
    trans: 'text-[clamp(18px,1.52vw,24.5px)]',
    roma: 'text-[clamp(14px,1.15vw,18px)]'
  }
};

/**
 * 仅在当前歌词行或间奏状态变化时重渲染的歌词舞台：
 * 通过标量 selector（`${activeIdx}:${interludePosition}`）将 4-10Hz timeupdate 折叠为换句级渲染
 */
const ImmersiveLyricsStage = memo(function ImmersiveLyricsStage({
  trackUid,
  isDark,
  showTranslation,
  showRomanization,
  lyricFontSize,
  lyricAlign,
  lyricBlur,
  lyricsQueueOpen,
  draggingMs
}: ImmersiveLyricsStageProps) {
  const lyrics = usePlayerStore((s) => s.lyrics);
  const isPreviewOnly = usePlayerStore((s) => s.isPreviewOnly);
  const previewStartMs = usePlayerStore((s) => s.previewStartMs);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const seek = usePlayerStore((s) => s.seek);

  // 仅订阅折叠后的歌词行索引与间奏状态标量，避免每次 timeupdate 触发全量重渲染
  const playbackSyncKey = usePlayerStore((s) => {
    const previewOffset = s.isPreviewOnly && s.previewStartMs > 0 ? s.previewStartMs : 0;
    const lyricTimeMs = s.currentTimeMs + previewOffset + s.lyricOffsetMs;
    const idx = findActiveLyricIndex(s.lyrics, lyricTimeMs);
    const inter = getInterludeState(s.lyrics, idx, lyricTimeMs);
    return `${idx}:${inter.active ? inter.position : 'none'}`;
  });

  const { activeLyricIndex, interludePosition } = useMemo(() => {
    if (draggingMs !== null) {
      const previewOffset = isPreviewOnly && previewStartMs > 0 ? previewStartMs : 0;
      const lyricTimeMs = draggingMs + previewOffset + lyricOffsetMs;
      const idx = findActiveLyricIndex(lyrics, lyricTimeMs);
      const inter = getInterludeState(lyrics, idx, lyricTimeMs);
      return {
        activeLyricIndex: idx,
        interludePosition: inter.active ? inter.position : ('none' as const)
      };
    }
    const [rawIdx, rawPos] = playbackSyncKey.split(':');
    return {
      activeLyricIndex: Number(rawIdx),
      interludePosition: (rawPos as 'intro' | 'gap' | 'none') || 'none'
    };
  }, [draggingMs, isPreviewOnly, previewStartMs, lyricOffsetMs, lyrics, playbackSyncKey]);

  const [isManualScrolling, setIsManualScrolling] = useState(false);
  const [isInstantSnap, setIsInstantSnap] = useState(true);
  const [cameraY, setCameraY] = useState(0);
  const [cascadeDirection, setCascadeDirection] = useState<1 | -1>(1);
  const [layoutVersion, setLayoutVersion] = useState(0);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const flowRef = useRef<HTMLDivElement | null>(null);
  const introDotsRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const lineRefSettersRef = useRef<Array<(el: HTMLDivElement | null) => void>>([]);
  const prevActiveIdxRef = useRef(-1);
  const cameraYRef = useRef(0);
  const isInstantSnapRef = useRef(true);
  const scrollResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 歌词切换时截断过期行引用，避免旧曲目更长歌词槽位残留
  lineRefs.current.length = lyrics.length;
  const getLineRefSetter = useCallback((idx: number) => {
    if (!lineRefSettersRef.current[idx]) {
      lineRefSettersRef.current[idx] = (el: HTMLDivElement | null) => {
        lineRefs.current[idx] = el;
      };
    }
    return lineRefSettersRef.current[idx];
  }, []);

  useEffect(() => {
    setIsManualScrolling(false);
    isInstantSnapRef.current = true;
    setIsInstantSnap(true);
    prevActiveIdxRef.current = activeLyricIndex;
    if (scrollResumeTimerRef.current) {
      clearTimeout(scrollResumeTimerRef.current);
      scrollResumeTimerRef.current = null;
    }
  }, [trackUid]);

  const hasLyrics = lyrics.length > 0;

  // 监听窗口/歌词容器尺寸变化（含 lyrics 异步加载后首次挂载 viewport/flow）
  useEffect(() => {
    if (!hasLyrics) return;
    const vp = viewportRef.current;
    const flow = flowRef.current;
    if (!vp || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setLayoutVersion((v) => v + 1);
    });
    observer.observe(vp);
    if (flow) observer.observe(flow);
    return () => observer.disconnect();
  }, [hasLyrics]);

  const computeTargetCameraY = useCallback((): number => {
    const vp = viewportRef.current;
    if (!vp) return 0;
    const vpHeight = vp.clientHeight;
    if (vpHeight <= 0) return 0;

    if (activeLyricIndex < 0) {
      const firstTarget = introDotsRef.current ?? lineRefs.current[0];
      if (!firstTarget) return 0;
      return Math.max(0, firstTarget.offsetTop - vpHeight * 0.35 + firstTarget.offsetHeight / 2);
    }

    const row = lineRefs.current[activeLyricIndex];
    if (!row) return 0;
    return Math.max(0, row.offsetTop - vpHeight * 0.35 + row.offsetHeight / 2);
  }, [activeLyricIndex]);

  useLayoutEffect(() => {
    if (isManualScrolling) return;

    const prevIdx = prevActiveIdxRef.current;
    if (activeLyricIndex !== prevIdx) {
      setCascadeDirection(activeLyricIndex >= prevIdx ? 1 : -1);
      prevActiveIdxRef.current = activeLyricIndex;
    }

    const nextY = computeTargetCameraY();
    cameraYRef.current = nextY;
    setCameraY(nextY);

    if (isInstantSnapRef.current) {
      const raf = window.requestAnimationFrame(() => {
        isInstantSnapRef.current = false;
        setIsInstantSnap(false);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    return undefined;
  }, [
    activeLyricIndex,
    interludePosition,
    isManualScrolling,
    showTranslation,
    showRomanization,
    lyricFontSize,
    lyricAlign,
    lyrics.length,
    layoutVersion,
    computeTargetCameraY
  ]);

  useEffect(() => {
    return () => {
      if (scrollResumeTimerRef.current) clearTimeout(scrollResumeTimerRef.current);
    };
  }, []);

  const handleWheelScroll = (e: React.WheelEvent<HTMLDivElement>) => {
    if (lyrics.length === 0) return;
    const vp = viewportRef.current;
    const flow = flowRef.current;
    if (!vp || !flow) return;

    const maxY = Math.max(0, flow.scrollHeight - vp.clientHeight);
    const nextY = Math.min(maxY, Math.max(0, cameraYRef.current + e.deltaY * 0.85));
    cameraYRef.current = nextY;
    setCameraY(nextY);
    setIsManualScrolling(true);
    isInstantSnapRef.current = false;
    setIsInstantSnap(false);

    if (scrollResumeTimerRef.current) clearTimeout(scrollResumeTimerRef.current);
    scrollResumeTimerRef.current = setTimeout(() => {
      setIsManualScrolling(false);
    }, 2800);
  };

  const handleJumpToLine = (timeMs: number, idx: number) => {
    if (scrollResumeTimerRef.current) {
      clearTimeout(scrollResumeTimerRef.current);
      scrollResumeTimerRef.current = null;
    }
    setCascadeDirection(idx >= activeLyricIndex ? 1 : -1);
    setIsManualScrolling(false);
    isInstantSnapRef.current = false;
    setIsInstantSnap(false);
    const previewOffset = isPreviewOnly && previewStartMs > 0 ? previewStartMs : 0;
    const targetMs = Math.max(0, timeMs - previewOffset - lyricOffsetMs);
    seek(targetMs);
  };

  const isCentered = lyricAlign === 'center';
  const sizeClasses = LYRIC_SIZE_CLASSES[lyricFontSize];
  const inkBase = isDark ? '#ffffff' : '#101522';
  const inkSub = isDark ? 'rgba(255, 255, 255, 0.84)' : 'rgba(16, 21, 34, 0.72)';
  const inkRoma = isDark ? 'rgba(255, 255, 255, 0.66)' : 'rgba(16, 21, 34, 0.56)';

  const interludeDots = (
    <div
      className={`flex items-center gap-3 px-4 py-3 ${isCentered ? 'justify-center' : ''}`}
      aria-label="间奏律动"
    >
      <span
        className="am-interlude-dot-1 w-[11px] h-[11px] rounded-full"
        style={{
          background: inkBase,
          boxShadow: isDark ? '0 0 14px rgba(255, 255, 255, 0.45)' : 'none'
        }}
      />
      <span
        className="am-interlude-dot-2 w-[11px] h-[11px] rounded-full"
        style={{
          background: inkBase,
          boxShadow: isDark ? '0 0 14px rgba(255, 255, 255, 0.45)' : 'none'
        }}
      />
      <span
        className="am-interlude-dot-3 w-[11px] h-[11px] rounded-full"
        style={{
          background: inkBase,
          boxShadow: isDark ? '0 0 14px rgba(255, 255, 255, 0.45)' : 'none'
        }}
      />
    </div>
  );

  return (
    <div
      data-pane="lyrics"
      data-active={lyricsQueueOpen ? 'false' : 'true'}
      aria-hidden={lyricsQueueOpen}
      className="am-stage-pane am-lyrics-font absolute inset-0 flex flex-col justify-center overflow-hidden"
    >
      {lyrics.length === 0 ? (
        <div className={`${isCentered ? 'text-center px-6' : 'text-left pl-6'} space-y-2.5`}>
          <p
            className="text-[28px] font-extrabold tracking-[-0.02em]"
            style={{ color: inkSub }}
          >
            纯音乐，静享旋律
          </p>
          <p className="text-[14px] font-medium" style={{ color: inkRoma }}>
            当前曲目暂无同步歌词
          </p>
        </div>
      ) : (
        <div
          ref={viewportRef}
          onWheel={handleWheelScroll}
          className={`lyrics-mask relative h-full overflow-hidden select-none ${
            isManualScrolling ? 'am-manual-mode' : ''
          } ${isInstantSnap ? 'am-instant-mode' : ''}`}
        >
          <div ref={flowRef} className="relative px-2 lg:px-5 py-[36vh] space-y-6 xl:space-y-7">
            {/* 前奏三点呼吸律动 */}
            {interludePosition === 'intro' && (
              <div
                ref={introDotsRef}
                data-near="true"
                className="am-cascade-row"
                style={{
                  transform: `translate3d(0, ${-cameraY}px, 0)`,
                  transitionDelay: '0ms'
                }}
              >
                {interludeDots}
              </div>
            )}

            {lyrics.map((line, idx) => {
              const isActive = idx === activeLyricIndex;
              const delta = activeLyricIndex >= 0 ? idx - activeLyricIndex : idx + 1;
              const dist = Math.abs(delta);
              const passed = activeLyricIndex >= 0 && delta < 0;
              const nearViewport = isManualScrolling || dist <= 9;

              let delayMs = 0;
              if (!isManualScrolling && !isInstantSnap && nearViewport) {
                if (cascadeDirection === 1) {
                  delayMs =
                    delta < 0
                      ? Math.min(80, Math.abs(delta) * 18)
                      : Math.min(300, Math.round(delta * 38 + Math.max(0, delta - 1) * 6));
                } else {
                  delayMs =
                    delta > 0
                      ? Math.min(80, delta * 18)
                      : Math.min(300, Math.round(Math.abs(delta) * 38 + Math.max(0, Math.abs(delta) - 1) * 6));
                }
              }

              const blurPx =
                !lyricBlur || !nearViewport || isActive || isManualScrolling
                  ? 0
                  : passed
                    ? dist === 1
                      ? 1.35
                      : dist === 2
                        ? 2.35
                        : 3.4
                    : dist === 1
                      ? 0.75
                      : dist === 2
                        ? 1.65
                        : dist === 3
                          ? 2.5
                          : 3.35;

              const opacity = isActive
                ? 1
                : isManualScrolling
                  ? 0.80
                  : !nearViewport
                    ? 0
                    : passed
                      ? dist === 1
                        ? 0.25
                        : dist === 2
                          ? 0.16
                          : 0.10
                      : dist === 1
                        ? 0.48
                        : dist === 2
                          ? 0.34
                          : dist === 3
                            ? 0.22
                            : 0.14;

              const scaleVal = isActive ? 1.032 : isManualScrolling ? 0.98 : dist === 1 ? 0.965 : 0.945;

              const isKaraokeActive = isActive && Boolean(line.words && line.words.length > 0);

              return (
                <div
                  key={`${line.timeMs}-${idx}`}
                  ref={getLineRefSetter(idx)}
                  data-near={nearViewport ? 'true' : 'false'}
                  data-active={isActive ? 'true' : 'false'}
                  className="am-cascade-row rounded-2xl"
                  style={{
                    transformOrigin: isCentered ? 'center center' : 'left center',
                    transform: `translate3d(0, ${-cameraY}px, 0) scale(${scaleVal})`,
                    transitionDelay: `${delayMs}ms, 0ms, 0ms, 0ms`,
                    opacity,
                    filter: blurPx > 0 ? `blur(${blurPx}px)` : 'none'
                  }}
                >
                  <button
                    type="button"
                    tabIndex={lyricsQueueOpen ? -1 : 0}
                    onClick={() => handleJumpToLine(line.timeMs, idx)}
                    className={`qianli-press block w-full rounded-2xl px-4 py-2 cursor-pointer ${
                      isCentered ? 'text-center' : 'text-left'
                    }`}
                    style={{ color: inkBase }}
                  >
                    <div
                      className={`am-lyric-text ${sizeClasses.main} font-extrabold leading-[1.18] tracking-[-0.028em] text-pretty`}
                      style={{
                        textShadow: isKaraokeActive
                          ? 'none'
                          : isActive && isDark
                            ? '0 0 28px rgba(255, 255, 255, 0.24), 0 4px 18px rgba(0, 0, 0, 0.24)'
                            : isActive
                              ? '0 2px 16px rgba(15, 23, 42, 0.08)'
                              : 'none'
                      }}
                    >
                      {isKaraokeActive && line.words ? (
                        <ActiveKaraokeLine
                          words={line.words}
                          isDark={isDark}
                          draggingMs={draggingMs}
                          hidden={lyricsQueueOpen}
                        />
                      ) : (
                        line.text
                      )}
                    </div>
                    {showRomanization && line.romanization && (
                      <div
                        className={`am-lyric-text ${sizeClasses.roma} mt-1.5 font-medium tracking-[0.01em] leading-snug text-pretty`}
                        style={{
                          color: inkRoma,
                          opacity: isActive ? 0.86 : 0.68
                        }}
                      >
                        {line.romanization}
                      </div>
                    )}
                    {showTranslation && line.translation && (
                      <div
                        className={`am-lyric-text ${sizeClasses.trans} mt-2 font-semibold tracking-[-0.012em] leading-[1.32] text-pretty`}
                        style={{
                          color: inkSub,
                          opacity: isActive ? 0.90 : 0.74
                        }}
                      >
                        {line.translation}
                      </div>
                    )}
                  </button>

                  {/* 长间奏三点呼吸律动 */}
                  {isActive && interludePosition === 'gap' && interludeDots}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});

interface ImmersiveQueuePaneProps {
  isDark: boolean;
  active: boolean;
  onCloseQueue: () => void;
}

/** 按需挂载并在关闭时完整播完退场景深过渡的沉浸页播放列表 */
const ImmersiveQueuePane = memo(function ImmersiveQueuePane({
  isDark,
  active,
  onCloseQueue
}: ImmersiveQueuePaneProps) {
  const { activeProvider, items: queueItems, currentIndex } = useActiveQueue();
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const queueListRef = useRef<HTMLDivElement | null>(null);
  const activeQueueItemRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = queueListRef.current;
    const item = activeQueueItemRef.current;
    if (!container || !item) return;
    const targetTop = item.offsetTop - (container.clientHeight - item.clientHeight) / 2;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: 'auto' });
  }, [currentIndex]);

  return (
    <div
      data-pane="queue"
      data-active={active ? 'true' : 'false'}
      className="am-stage-pane absolute inset-0 py-4 px-2 lg:px-4 flex flex-col justify-center"
    >
      <div
        className="w-full h-full max-h-[min(82vh,760px)] rounded-3xl flex flex-col overflow-hidden backdrop-blur-2xl"
        style={{
          background: isDark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(255, 255, 255, 0.60)',
          border: isDark
            ? '1px solid rgba(255, 255, 255, 0.12)'
            : '1px solid rgba(255, 255, 255, 0.85)',
          boxShadow: isDark
            ? '0 22px 54px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.10)'
            : '0 18px 44px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.92)'
        }}
      >
        {/* 列表头部 */}
        <div
          className="px-5 py-4 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <h2
              className="text-[16px] font-bold tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              播放列表
            </h2>
            <span
              className="text-[11px] px-2 py-0.5 rounded-full font-medium tabular-nums"
              style={{ background: 'var(--pill-bg)', color: 'var(--text-secondary)' }}
            >
              {queueItems.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {queueItems.length > 0 && (
              <button
                type="button"
                onClick={() => clearQueue(activeProvider ?? undefined)}
                title="清空当前播放列表"
                className="qianli-press qianli-ripple h-7 px-2.5 rounded-full text-[11.5px] inline-flex items-center gap-1 acrylic-hover cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空</span>
              </button>
            )}
            <button
              type="button"
              onClick={onCloseQueue}
              title="返回歌词视图"
              className="qianli-press qianli-ripple h-7 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              style={{
                background: 'var(--pill-bg)',
                color: 'var(--text-primary)'
              }}
            >
              <AlignLeft className="w-3.5 h-3.5" />
              <span>歌词</span>
            </button>
          </div>
        </div>

        {/* 曲目列表 */}
        <div
          ref={queueListRef}
          className="relative flex-1 min-h-0 overflow-y-auto thin-scroll p-2.5 space-y-1"
        >
          {queueItems.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6">
              <Music2
                className="w-8 h-8 opacity-30 mb-2.5"
                style={{ color: 'var(--text-secondary)' }}
              />
              <p className="text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
                当前播放列表为空
              </p>
            </div>
          ) : (
            queueItems.map(({ track, queueIndex }, displayIdx) => {
              const isCurrent = queueIndex === currentIndex;
              return (
                <div
                  key={track.uid}
                  ref={isCurrent ? activeQueueItemRef : null}
                  role="button"
                  tabIndex={0}
                  data-current={isCurrent ? 'true' : 'false'}
                  onClick={() => void playIndex(queueIndex)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void playIndex(queueIndex);
                    }
                  }}
                  className="qianli-press-row qianli-ripple group px-3 py-2 rounded-2xl flex items-center gap-3 cursor-pointer"
                  style={{
                    ['--row-active-bg' as string]: isDark
                      ? 'rgba(255, 255, 255, 0.12)'
                      : 'rgba(255, 255, 255, 0.78)',
                    ['--row-hover-bg' as string]: isDark
                      ? 'rgba(255, 255, 255, 0.06)'
                      : 'rgba(255, 255, 255, 0.45)'
                  }}
                >
                  {/* 序号或封面缩略图 + 正在播放律动覆盖 */}
                  <div
                    className="relative w-10 h-10 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
                    style={{
                      background: 'var(--surface-2)',
                      border: '1px solid var(--divider)'
                    }}
                  >
                    {track.coverUrl ? (
                      <img
                        src={track.coverUrl}
                        alt=""
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span
                        className="text-[11px] tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {displayIdx + 1}
                      </span>
                    )}
                    {isCurrent && (
                      <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                        {isPlaying ? (
                          <div className="flex items-end gap-[2.5px] h-3.5">
                            <span className="w-[2.5px] h-full rounded-full bg-white eq-bar-1" />
                            <span className="w-[2.5px] h-full rounded-full bg-white eq-bar-2" />
                            <span className="w-[2.5px] h-full rounded-full bg-white eq-bar-3" />
                          </div>
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current text-white ml-0.5" />
                        )}
                      </div>
                    )}
                  </div>

                  {/* 曲名与歌手 */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="text-[13px] font-semibold truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {track.title}
                      </span>
                      {track.isPreviewOnly && (
                        <span
                          className="text-[9.5px] px-1.5 py-[1px] rounded font-medium shrink-0"
                          style={{
                            background: 'var(--badge-preview-bg)',
                            color: 'var(--badge-preview-text)'
                          }}
                        >
                          试听
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[11.5px] truncate mt-0.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {track.artists.join(' / ') || '未知歌手'}
                    </div>
                  </div>

                  {/* 时长与移除按钮 */}
                  <span
                    className="text-[11px] tabular-nums shrink-0 group-hover:hidden"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {formatTime(track.durationMs)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFromQueue(track.uid);
                    }}
                    title="从列表移除"
                    aria-label={`从列表移除 ${track.title}`}
                    className="qianli-press-icon qianli-ripple w-7 h-7 rounded-lg hidden group-hover:flex items-center justify-center acrylic-hover shrink-0 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});

interface ImmersiveLyricToolbarProps {
  currentTrack: UnifiedTrack;
  isDark: boolean;
}

/** 独立订阅歌词偏移与开关的右下角紧凑工具条，避免偏移微调触发外层封面流光树重渲染 */
const ImmersiveLyricToolbar = memo(function ImmersiveLyricToolbar({
  currentTrack,
  isDark
}: ImmersiveLyricToolbarProps) {
  const settings = useUiStore((s) => s.settings);
  const updateSettings = useUiStore((s) => s.updateSettings);
  const showToast = useUiStore((s) => s.showToast);

  const hasLyrics = usePlayerStore((s) => s.lyrics.length > 0);
  const hasTranslations = usePlayerStore((s) => s.lyrics.some((line) => Boolean(line.translation)));
  const hasRomanizations = usePlayerStore((s) => s.lyrics.some((line) => Boolean(line.romanization)));
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const adjustLyricOffset = usePlayerStore((s) => s.adjustLyricOffset);
  const resetLyricOffset = usePlayerStore((s) => s.resetLyricOffset);

  if (!hasLyrics && !hasTranslations && !hasRomanizations) return null;

  const pillInactiveBg = isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(255, 255, 255, 0.54)';
  const pillActiveBg = isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 23, 42, 0.10)';

  const handleCopyLyrics = async () => {
    const lines = usePlayerStore.getState().lyrics;
    if (lines.length === 0) return;
    const text = lines
      .map((line) =>
        settings.lyricShowTranslation && line.translation
          ? `${line.text}\n${line.translation}`
          : line.text
      )
      .join('\n');
    const ok = await copyTextToClipboard(text);
    showToast(ok ? '已复制歌词到剪贴板' : '复制歌词失败，请重试');
  };

  const handleExportLrc = () => {
    const state = usePlayerStore.getState();
    if (state.lyrics.length === 0) return;
    const content = exportLinesToLrc(state.lyrics, {
      includeTranslation: settings.lyricShowTranslation,
      offsetMs: -state.lyricOffsetMs
    });
    if (!content) {
      showToast('当前曲目无可导出的歌词');
      return;
    }
    const titlePart = sanitizeFilenamePart(currentTrack.title) || 'lyrics';
    const artistsPart = sanitizeFilenamePart(currentTrack.artists.join('、') || '未知歌手');
    const fileName = `${titlePart} - ${artistsPart}.lrc`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast('已导出 .lrc 歌词');
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  return (
    <div className="fixed bottom-5 right-6 z-20 flex items-center gap-1.5 max-w-[calc(100vw-340px)] flex-wrap justify-end">
      {hasLyrics && (
        <>
          {/* 歌词时间偏移微调（-0.5s / 点击重置 / +0.5s） */}
          <div
            className="h-8 px-1 rounded-full inline-flex items-center gap-0.5 text-[11px] font-medium backdrop-blur-xl"
            style={{
              background: lyricOffsetMs !== 0 ? pillActiveBg : pillInactiveBg,
              border: '1px solid var(--divider)',
              opacity: lyricOffsetMs !== 0 ? 0.94 : 0.78
            }}
          >
            <button
              type="button"
              disabled={lyricOffsetMs <= -5000}
              onClick={() => adjustLyricOffset(-500)}
              title="歌词推迟 0.5 秒"
              aria-label="歌词偏移减 0.5 秒"
              className="qianli-press h-6 px-1.5 rounded-full tabular-nums acrylic-hover disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              -0.5s
            </button>
            <button
              type="button"
              onClick={resetLyricOffset}
              title="点击重置歌词时间偏移"
              aria-label={`当前歌词时间偏移 ${formatOffsetLabel(lyricOffsetMs)}，点击重置`}
              className="qianli-press h-6 min-w-[40px] px-1.5 rounded-full tabular-nums acrylic-hover cursor-pointer"
              style={{
                color: lyricOffsetMs !== 0 ? 'var(--text-primary)' : 'var(--text-muted)'
              }}
            >
              {formatOffsetLabel(lyricOffsetMs)}
            </button>
            <button
              type="button"
              disabled={lyricOffsetMs >= 5000}
              onClick={() => adjustLyricOffset(500)}
              title="歌词提前 0.5 秒"
              aria-label="歌词偏移加 0.5 秒"
              className="qianli-press h-6 px-1.5 rounded-full tabular-nums acrylic-hover disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              +0.5s
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleCopyLyrics()}
            title="复制歌词"
            aria-label="复制歌词"
            className="qianli-press qianli-ripple h-8 px-2.5 rounded-full inline-flex items-center gap-1 text-[11.5px] font-medium backdrop-blur-xl cursor-pointer"
            style={{
              background: pillInactiveBg,
              color: 'var(--text-secondary)',
              border: '1px solid var(--divider)',
              opacity: 0.78
            }}
          >
            <ClipboardCopy className="w-3.5 h-3.5" />
            <span>复制</span>
          </button>

          <button
            type="button"
            onClick={handleExportLrc}
            title="导出 .lrc 歌词文件"
            aria-label="导出 .lrc 歌词文件"
            className="qianli-press qianli-ripple h-8 px-2.5 rounded-full inline-flex items-center gap-1 text-[11.5px] font-medium backdrop-blur-xl cursor-pointer"
            style={{
              background: pillInactiveBg,
              color: 'var(--text-secondary)',
              border: '1px solid var(--divider)',
              opacity: 0.78
            }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>.lrc</span>
          </button>
        </>
      )}

      {hasRomanizations && (
        <button
          type="button"
          onClick={() =>
            updateSettings({ lyricShowRomanization: !settings.lyricShowRomanization })
          }
          title={settings.lyricShowRomanization ? '隐藏罗马音' : '显示罗马音'}
          aria-label={settings.lyricShowRomanization ? '隐藏罗马音' : '显示罗马音'}
          aria-pressed={settings.lyricShowRomanization}
          className="qianli-press qianli-ripple h-8 px-3 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium backdrop-blur-xl cursor-pointer"
          style={{
            background: settings.lyricShowRomanization ? pillActiveBg : pillInactiveBg,
            color: settings.lyricShowRomanization ? 'var(--text-primary)' : 'var(--text-muted)',
            border: '1px solid var(--divider)',
            opacity: settings.lyricShowRomanization ? 0.88 : 0.68
          }}
        >
          <span>音</span>
        </button>
      )}
      {hasTranslations && (
        <button
          type="button"
          onClick={() =>
            updateSettings({ lyricShowTranslation: !settings.lyricShowTranslation })
          }
          title={settings.lyricShowTranslation ? '隐藏歌词翻译' : '显示歌词翻译'}
          aria-label={settings.lyricShowTranslation ? '隐藏歌词翻译' : '显示歌词翻译'}
          aria-pressed={settings.lyricShowTranslation}
          className="qianli-press qianli-ripple h-8 px-3 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium backdrop-blur-xl cursor-pointer"
          style={{
            background: settings.lyricShowTranslation ? pillActiveBg : pillInactiveBg,
            color: settings.lyricShowTranslation ? 'var(--text-primary)' : 'var(--text-muted)',
            border: '1px solid var(--divider)',
            opacity: settings.lyricShowTranslation ? 0.88 : 0.68
          }}
        >
          <Languages className="w-3.5 h-3.5" />
          <span>译</span>
        </button>
      )}
    </div>
  );
});

/** 记忆化沉浸歌词主体：收起仅切换外层 data-state，避免关闭首帧触发歌词行与封面树同步重渲染 */
const ImmersiveLyricsBody = memo(function ImmersiveLyricsBody() {
  const lyricsQueueOpen = useUiStore((s) => s.lyricsQueueOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);
  const setLyricsQueueOpen = useUiStore((s) => s.setLyricsQueueOpen);
  const theme = useUiStore((s) => s.theme);
  const ambientColors = useUiStore((s) => s.ambientColors);
  const settings = useUiStore((s) => s.settings);
  const windowMaximized = useUiStore((s) => s.windowMaximized);
  const windowFocused = useUiStore((s) => s.windowFocused);

  const likedIds = useLibraryStore((s) => s.likedIds);
  const likingTrackUid = useLibraryStore((s) => s.likingTrackUid);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);

  const currentTrack = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex] ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoadingStream = usePlayerStore((s) => s.isLoadingStream);
  const volume = usePlayerStore((s) => s.volume);
  const playMode = usePlayerStore((s) => s.playMode);
  const isPreviewOnly = usePlayerStore((s) => s.isPreviewOnly);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);

  const [brokenCoverUid, setBrokenCoverUid] = useState<string | null>(null);
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const queuePresence = usePresence(lyricsQueueOpen, QUEUE_PANE_CLOSE_MS);

  const handleCloseQueue = useCallback(() => setLyricsQueueOpen(false), [setLyricsQueueOpen]);

  if (!currentTrack) return null;

  const isDark = theme === 'dark';
  const isLocalTrack = currentTrack.provider === 'local';
  const showCover = Boolean(currentTrack.coverUrl) && brokenCoverUid !== currentTrack.uid;

  const isLiked =
    currentTrack.provider === 'netease'
      ? (likedIds[currentTrack.provider] ?? []).includes(currentTrack.id)
      : false;
  const isLiking = likingTrackUid === currentTrack.uid;

  const playModeTitle =
    playMode === 'list'
      ? '列表顺序循环'
      : playMode === 'shuffle'
        ? '随机播放'
        : '单曲循环';

  return (
    <>
      {/* Apple Music 风格多层高饱和液体封面流光画布（独立合成层 + 切歌双层叠化，消除硬切与卡顿） */}
      <div className="am-fluid-canvas pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        {/* 全幅封面基底色彩浸润层，切歌平滑叠化 */}
        {showCover && (
          <CrossfadeImage
            src={currentTrack.coverUrl}
            alt=""
            durationMs={680}
            className="absolute inset-0 w-full h-full scale-[1.48] blur-[110px] saturate-[2.1] transition-opacity duration-700"
            style={{
              opacity: settings.ambientGlow
                ? isDark
                  ? 0.58
                  : 0.34
                : isDark
                  ? 0.32
                  : 0.22
            }}
          />
        )}
        {settings.ambientGlow && (
          <>
            {showCover && (
              <>
                <CrossfadeImage
                  src={currentTrack.coverUrl}
                  alt=""
                  durationMs={760}
                  className="am-cover-mesh-a absolute -top-[22%] -left-[16%] w-[96%] h-[96%] blur-[88px] saturate-[2.25] transition-opacity duration-700"
                  style={{
                    opacity: isDark ? 0.62 : 0.36,
                    mixBlendMode: isDark ? 'screen' : 'soft-light'
                  }}
                />
                <CrossfadeImage
                  src={currentTrack.coverUrl}
                  alt=""
                  durationMs={760}
                  className="am-cover-mesh-b absolute -bottom-[24%] -right-[16%] w-[94%] h-[94%] blur-[96px] saturate-[2.15] transition-opacity duration-700"
                  style={{
                    opacity: isDark ? 0.52 : 0.32,
                    mixBlendMode: isDark ? 'soft-light' : 'multiply'
                  }}
                />
                <CrossfadeImage
                  src={currentTrack.coverUrl}
                  alt=""
                  durationMs={760}
                  className="am-cover-mesh-c absolute top-[10%] left-[26%] w-[72%] h-[72%] blur-[108px] saturate-[2.0] transition-opacity duration-700"
                  style={{
                    opacity: isDark ? 0.34 : 0.22,
                    mixBlendMode: isDark ? 'soft-light' : 'soft-light'
                  }}
                />
              </>
            )}
            <div
              className="am-fluid-orb-a absolute -top-[22%] -left-[10%] w-[640px] h-[640px] rounded-full blur-[130px] transition-colors duration-1000"
              style={{
                background: ambientColors[0],
                opacity: isDark ? 0.42 : 0.26
              }}
            />
            <div
              className="am-fluid-orb-b absolute -bottom-[24%] -right-[8%] w-[680px] h-[680px] rounded-full blur-[140px] transition-colors duration-1000"
              style={{
                background: ambientColors[1],
                opacity: isDark ? 0.38 : 0.24
              }}
            />
            <div
              className="am-fluid-orb-c absolute top-[22%] left-[38%] w-[480px] h-[480px] rounded-full blur-[130px] transition-colors duration-1000"
              style={{
                background: `linear-gradient(135deg, ${ambientColors[0]}, ${ambientColors[1]})`,
                opacity: isDark ? 0.24 : 0.16
              }}
            />
          </>
        )}
        {/* 自适应对比度暗角与右侧歌词阅读柔幕：保证多彩流体背景上的歌词高可读性 */}
        <div
          className="absolute inset-0"
          style={{
            background: isDark
              ? 'linear-gradient(108deg, rgba(6, 9, 16, 0.26) 0%, rgba(6, 9, 16, 0.40) 48%, rgba(5, 8, 15, 0.54) 100%)'
              : 'linear-gradient(108deg, rgba(255, 255, 255, 0.44) 0%, rgba(246, 249, 254, 0.58) 50%, rgba(240, 245, 252, 0.68) 100%)'
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background: isDark
              ? 'radial-gradient(ellipse 85% 80% at 24% 48%, rgba(255, 255, 255, 0.04) 0%, rgba(4, 6, 12, 0.34) 100%)'
              : 'radial-gradient(ellipse 85% 80% at 24% 48%, rgba(255, 255, 255, 0.16) 0%, rgba(232, 238, 248, 0.36) 100%)'
          }}
        />
        <div className="acrylic-noise absolute inset-0" />
      </div>

      {/* 顶部栏：居中下拉横条（方案 B）+ 右侧窗口控制 */}
      <header className="h-[48px] shrink-0 pl-5 pr-0 flex items-center justify-end app-drag relative z-20">
        <button
          type="button"
          onClick={() => setLyricsOpen(false)}
          title="收起沉浸歌词"
          aria-label="收起沉浸歌词"
          className="am-grabber-btn app-no-drag absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-7 py-3 flex items-center justify-center cursor-pointer focus:outline-none"
        >
          <span className="am-grabber-bar block w-[42px] h-[4px] rounded-full" />
          <span
            className="am-grabber-hint pointer-events-none absolute top-[28px] text-[10.5px] font-medium tracking-wider whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
          >
            收起
          </span>
        </button>

        <div
          className={`flex items-center h-full app-no-drag transition-opacity duration-200 ${
            windowFocused ? 'opacity-100' : 'opacity-65'
          }`}
        >
          <button
            type="button"
            onClick={() => void window.qianliAPI.minimizeWindow()}
            aria-label="最小化"
            className="qianli-press-win qianli-ripple w-[46px] h-[48px] flex items-center justify-center acrylic-hover text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus:outline-none cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void window.qianliAPI.toggleMaximizeWindow()}
            title={windowMaximized ? '还原窗口' : '最大化'}
            aria-label={windowMaximized ? '还原窗口' : '最大化'}
            className="qianli-press-win qianli-ripple w-[46px] h-[48px] flex items-center justify-center acrylic-hover text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus:outline-none cursor-pointer"
          >
            {windowMaximized ? (
              <Copy className="w-3 h-3 -scale-x-100" />
            ) : (
              <Square className="w-3 h-3" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void window.qianliAPI.closeWindow()}
            aria-label={settings.closeAction === 'quit' ? '退出浅璃' : '隐藏到系统托盘'}
            className="qianli-press-win qianli-ripple w-[46px] h-[48px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-rose-500/85 hover:text-white active:bg-rose-600/90 focus:outline-none cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 主体：大窗/小窗统一的高饱满左右双栏比例 */}
      <div className="flex-1 min-h-0 w-full max-w-[1640px] mx-auto px-[clamp(32px,5.5vw,104px)] pb-5 xl:pb-8 pt-1 flex items-center gap-[clamp(44px,6vw,116px)] relative z-10">
        {/* 左侧：封面与播控 */}
        <div className="w-[clamp(260px,min(33vw,44vh),470px)] shrink-0 flex flex-col">
          {/* 专辑封面：播放 1.0 / 暂停 0.90 苹果式弹性缩放 */}
          <div className="relative w-full">
            <div
              className="pointer-events-none absolute inset-4 rounded-[34px] blur-3xl transition-opacity duration-700"
              style={{
                background: `linear-gradient(135deg, ${ambientColors[0]}, ${ambientColors[1]})`,
                opacity: isPlaying ? (isDark ? 0.54 : 0.34) : 0.16
              }}
            />
            <div
              className="am-cover-spring relative w-full aspect-square rounded-[22px] overflow-hidden flex items-center justify-center"
              style={{
                background: 'var(--surface-2)',
                border: isDark
                  ? '1px solid rgba(255, 255, 255, 0.16)'
                  : '1px solid rgba(255, 255, 255, 0.92)',
                transform: isPlaying ? 'scale(1)' : 'scale(0.88)',
                boxShadow: isPlaying
                  ? isDark
                    ? `0 30px 70px rgba(0, 0, 0, 0.56), 0 12px 36px ${ambientColors[0]}33, inset 0 1px 0 rgba(255, 255, 255, 0.22)`
                    : `0 26px 56px rgba(15, 23, 42, 0.18), 0 10px 28px ${ambientColors[0]}26`
                  : isDark
                    ? '0 14px 32px rgba(0, 0, 0, 0.34)'
                    : '0 12px 26px rgba(15, 23, 42, 0.10)'
              }}
            >
              {showCover ? (
                <CrossfadeImage
                  src={currentTrack.coverUrl}
                  alt={currentTrack.title}
                  durationMs={460}
                  onError={() => setBrokenCoverUid(currentTrack.uid)}
                  className="relative w-full h-full"
                />
              ) : (
                <Music2 className="w-16 h-16 opacity-40" style={{ color: 'var(--text-secondary)' }} />
              )}
            </div>
          </div>

          {/* 左对齐歌曲信息 + 喜欢 */}
          <div className="relative w-full mt-4 xl:mt-6 flex items-start justify-between gap-2.5">
            <div key={currentTrack.uid} className="am-track-meta-enter min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <h1
                  className="text-[clamp(20px,1.72vw,28px)] font-bold tracking-[-0.025em] leading-snug truncate"
                  style={{ color: isDark ? '#ffffff' : 'var(--text-primary)' }}
                >
                  {currentTrack.title}
                </h1>
                {isLocalTrack && (
                  <span
                    className="text-[10px] px-1.5 py-[1px] rounded-full font-medium shrink-0"
                    style={{
                      background: 'var(--badge-local-bg)',
                      color: 'var(--badge-local-text)'
                    }}
                  >
                    本地
                  </span>
                )}
                {isPreviewOnly && (
                  <span
                    className="text-[10px] px-1.5 py-[1px] rounded-full font-medium shrink-0"
                    style={{
                      background: 'var(--badge-preview-bg)',
                      color: 'var(--badge-preview-text)'
                    }}
                  >
                    试听
                  </span>
                )}
              </div>
              <p
                className="text-[clamp(13.5px,1.02vw,17px)] font-medium tracking-[-0.01em] truncate mt-0.5"
                style={{ color: isDark ? 'rgba(255, 255, 255, 0.68)' : 'var(--text-secondary)' }}
              >
                {currentTrack.artists.join(' / ') || '未知歌手'}
              </p>
            </div>

            {!isLocalTrack && (
              <div className="flex items-center shrink-0 pt-0.5">
                <button
                  type="button"
                  disabled={isLiking}
                  onClick={() => void toggleLikeTrack(currentTrack)}
                  title={isLiked ? '取消喜欢' : '添加到我喜欢的音乐'}
                  aria-label={isLiked ? '取消喜欢' : '添加到我喜欢的音乐'}
                  aria-pressed={isLiked}
                  className="qianli-press-icon qianli-ripple w-8 h-8 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-50 cursor-pointer"
                  style={{
                    color: isLiked ? (isDark ? '#fb7185' : '#e11d48') : 'var(--text-secondary)'
                  }}
                >
                  <Heart
                    className={`w-4 h-4 transition-transform ${
                      isLiked ? 'fill-current scale-105 qianli-heart-pop' : ''
                    }`}
                  />
                </button>
              </div>
            )}
          </div>

          {/* 隔离 currentTimeMs 订阅的胶囊进度条 */}
          <ImmersiveProgressBar
            currentTrack={currentTrack}
            isDark={isDark}
            onDraggingChange={setDraggingMs}
          />

          {/* 极简播控 */}
          <div className="flex items-center justify-between mt-3.5 xl:mt-4 px-1">
            <button
              type="button"
              onClick={cyclePlayMode}
              title={playModeTitle}
              aria-label={playModeTitle}
              className="qianli-press-icon qianli-ripple w-9 h-9 rounded-full flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              {playMode === 'shuffle' ? (
                <Shuffle className="w-4 h-4" />
              ) : playMode === 'repeat-one' ? (
                <Repeat1 className="w-4 h-4" />
              ) : (
                <Repeat className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void prevTrack()}
              title="上一首"
              aria-label="上一首"
              className="qianli-press-icon qianli-ripple w-10 h-10 rounded-full flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <SkipBack className="w-5 h-5 fill-current" />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              title={isPlaying ? '暂停' : '播放'}
              aria-label={isPlaying ? '暂停' : '播放'}
              data-ripple="accent"
              className="qianli-press-icon qianli-ripple w-[50px] h-[50px] xl:w-[58px] xl:h-[58px] rounded-full flex items-center justify-center hover:scale-[1.04] shadow-xl cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)'
              }}
            >
              {isLoadingStream ? (
                <Loader2 className="w-5 h-5 xl:w-6 xl:h-6 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-5 h-5 xl:w-6 xl:h-6 fill-current" />
              ) : (
                <Play className="w-5 h-5 xl:w-6 xl:h-6 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void nextTrack()}
              title="下一首"
              aria-label="下一首"
              className="qianli-press-icon qianli-ripple w-10 h-10 rounded-full flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <SkipForward className="w-5 h-5 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => setLyricsQueueOpen(!lyricsQueueOpen)}
              title={lyricsQueueOpen ? '返回歌词' : '展开播放列表'}
              aria-label={lyricsQueueOpen ? '返回歌词' : '展开播放列表'}
              aria-pressed={lyricsQueueOpen}
              className="qianli-press-icon qianli-ripple w-9 h-9 rounded-full flex items-center justify-center acrylic-hover cursor-pointer"
              style={{
                background: lyricsQueueOpen ? 'var(--pill-active-bg)' : 'transparent',
                color: lyricsQueueOpen ? 'var(--pill-active-text)' : 'var(--text-secondary)'
              }}
            >
              <ListMusic className="w-4 h-4" />
            </button>
          </div>

          {/* 底部极简音量条 */}
          <VolumeSlider
            volume={volume}
            isDark={isDark}
            onChange={setVolume}
            className="w-full mt-3.5 xl:mt-5 gap-2.5 px-1"
            trackHeightClass="h-[4px]"
            showMaxIcon
            muteButtonClassName="w-6 h-6 rounded-full"
            muteIconClassName="w-3.5 h-3.5"
            muteIconColor="var(--text-muted)"
          />
        </div>

        {/* 右侧：双态舞台（波浪级联歌词 ↔ 按需挂载的播放列表） */}
        <div className="flex-1 min-w-0 h-full relative overflow-hidden">
          <ImmersiveLyricsStage
            trackUid={currentTrack.uid}
            isDark={isDark}
            showTranslation={settings.lyricShowTranslation}
            showRomanization={settings.lyricShowRomanization}
            lyricFontSize={settings.lyricFontSize}
            lyricAlign={settings.lyricAlign}
            lyricBlur={settings.lyricBlur}
            lyricsQueueOpen={lyricsQueueOpen}
            draggingMs={draggingMs}
          />
          {queuePresence.rendered && (
            <ImmersiveQueuePane
              isDark={isDark}
              active={queuePresence.visible}
              onCloseQueue={handleCloseQueue}
            />
          )}
        </div>
      </div>

      {/* 右下角紧凑歌词工具条：时间偏移、复制、导出 .lrc 与罗马音/翻译开关 */}
      {!lyricsQueueOpen && (
        <ImmersiveLyricToolbar currentTrack={currentTrack} isDark={isDark} />
      )}
    </>
  );
});

/** 轻量外层挂载门控：关闭态零订阅 currentTimeMs / queue / lyrics，收起仅切外层 data-state 零主体重渲染 */
export function ImmersiveLyrics() {
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const theme = useUiStore((s) => s.theme);
  const hasCurrentTrack = usePlayerStore(
    (s) => s.currentIndex >= 0 && Boolean(s.queue[s.currentIndex])
  );

  const shouldShow = lyricsOpen && hasCurrentTrack;
  const { rendered, stateAttr } = usePresence(shouldShow, CLOSE_DURATION_MS);

  if (!rendered || !hasCurrentTrack) return null;

  const isDark = theme === 'dark';
  return (
    <div
      data-state={stateAttr}
      className="am-lyrics-overlay am-lyrics-font fixed inset-0 z-40 flex flex-col overflow-hidden"
      style={{
        background: isDark ? '#070a12' : '#edf2fa',
        ['--am-row-hover' as string]: isDark ? 'rgba(255, 255, 255, 0.085)' : 'rgba(15, 23, 42, 0.055)',
        ['--am-row-active' as string]: isDark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(15, 23, 42, 0.09)'
      }}
    >
      <ImmersiveLyricsBody />
    </div>
  );
}
