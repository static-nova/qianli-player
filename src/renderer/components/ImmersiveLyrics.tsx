import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ListMusic,
  Loader2,
  Minus,
  Moon,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Square,
  Sun,
  X
} from 'lucide-react';
import { findActiveLyricIndex } from '@shared/lyrics';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function ImmersiveLyrics() {
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const ambientColors = useUiStore((s) => s.ambientColors);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoadingStream = usePlayerStore((s) => s.isLoadingStream);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const playMode = usePlayerStore((s) => s.playMode);
  const isPreviewOnly = usePlayerStore((s) => s.isPreviewOnly);
  const lyrics = usePlayerStore((s) => s.lyrics);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const seek = usePlayerStore((s) => s.seek);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);

  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const [brokenCoverUid, setBrokenCoverUid] = useState<string | null>(null);
  const isPointerDraggingRef = useRef(false);
  const latestDragMsRef = useRef<number | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userScrollingRef = useRef(false);
  const scrollResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
  const activeLyricIndex = useMemo(
    () => findActiveLyricIndex(lyrics, draggingMs ?? currentTimeMs),
    [lyrics, draggingMs, currentTimeMs]
  );

  useEffect(() => {
    isPointerDraggingRef.current = false;
    latestDragMsRef.current = null;
    setDraggingMs(null);
  }, [currentTrack?.uid]);

  const commitDrag = (fallbackVal: number) => {
    if (!isPointerDraggingRef.current) return;
    isPointerDraggingRef.current = false;
    const target = latestDragMsRef.current ?? fallbackVal;
    latestDragMsRef.current = null;
    setDraggingMs(null);
    seek(target);
  };

  useEffect(() => {
    userScrollingRef.current = false;
  }, [currentTrack?.uid, lyricsOpen]);

  useEffect(() => {
    if (!lyricsOpen || activeLyricIndex < 0 || userScrollingRef.current) return;
    const el = lineRefs.current[activeLyricIndex];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, lyricsOpen]);

  useEffect(() => {
    return () => {
      if (scrollResumeTimerRef.current) clearTimeout(scrollResumeTimerRef.current);
    };
  }, []);

  if (!lyricsOpen || !currentTrack) return null;

  const effectiveDuration = durationMs > 0 ? durationMs : currentTrack.durationMs || 1;
  const displayTimeMs = draggingMs ?? currentTimeMs;
  const progressPct = Math.min(100, Math.max(0, (displayTimeMs / effectiveDuration) * 100));
  const isNetease = currentTrack.provider === 'netease';
  const showCover = Boolean(currentTrack.coverUrl) && brokenCoverUid !== currentTrack.uid;

  const handleManualScroll = () => {
    userScrollingRef.current = true;
    if (scrollResumeTimerRef.current) clearTimeout(scrollResumeTimerRef.current);
    scrollResumeTimerRef.current = setTimeout(() => {
      userScrollingRef.current = false;
    }, 3000);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col overflow-hidden backdrop-blur-3xl animate-lyrics-enter"
      style={{ background: 'var(--overlay-bg)' }}
    >
      {/* 封面主色双氛围光晕 */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="ambient-orb-a absolute -top-[15%] -left-[8%] w-[560px] h-[560px] rounded-full blur-[120px]"
          style={{
            background: ambientColors[0],
            opacity: theme === 'dark' ? 0.28 : 0.24
          }}
        />
        <div
          className="ambient-orb-b absolute -bottom-[18%] -right-[6%] w-[580px] h-[580px] rounded-full blur-[130px]"
          style={{
            background: ambientColors[1],
            opacity: theme === 'dark' ? 0.26 : 0.22
          }}
        />
        <div className="acrylic-noise absolute inset-0" />
      </div>

      {/* 顶部返回与主题/窗口控制栏 */}
      <header className="h-[44px] shrink-0 pl-4 pr-0 flex items-center justify-between app-drag relative z-10">
        <button
          type="button"
          onClick={() => setLyricsOpen(false)}
          className="app-no-drag h-8 px-3 rounded-xl inline-flex items-center gap-1.5 text-[12.5px] transition-colors hover:opacity-90 cursor-pointer"
          style={{
            background: 'var(--surface-1)',
            color: 'var(--text-primary)',
            border: '1px solid var(--divider)'
          }}
        >
          <ChevronDown className="w-4 h-4" />
          <span>返回主界面</span>
        </button>

        <div className="flex items-center h-full app-no-drag">
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换浅色冰透模式' : '切换暗夜磨砂模式'}
            className="h-7 px-2.5 mr-2 rounded-lg flex items-center gap-1.5 text-[11px] transition-colors cursor-pointer"
            style={{
              background: 'var(--surface-1)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--divider)'
            }}
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === 'dark' ? '冰透' : '暗夜'}</span>
          </button>

          <button
            type="button"
            onClick={() => void window.qianliAPI.minimizeWindow()}
            aria-label="最小化"
            className="w-[46px] h-[44px] flex items-center justify-center transition-colors acrylic-hover cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void window.qianliAPI.toggleMaximizeWindow()}
            aria-label="最大化或还原"
            className="w-[46px] h-[44px] flex items-center justify-center transition-colors acrylic-hover cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void window.qianliAPI.closeWindow()}
            aria-label="隐藏到系统托盘"
            className="w-[46px] h-[44px] flex items-center justify-center transition-colors hover:bg-rose-500/85 hover:text-white cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 主体左右双栏 */}
      <div className="flex-1 min-h-0 w-full max-w-[1220px] mx-auto px-10 pb-8 pt-2 flex items-center gap-12 relative z-10">
        {/* 左侧：大封面 + 元数据 + 极简播控 */}
        <div className="w-[360px] shrink-0 flex flex-col items-center">
          <div className="relative">
            <div
              className="pointer-events-none absolute -inset-4 rounded-[36px] blur-2xl opacity-35"
              style={{
                background: `linear-gradient(135deg, ${ambientColors[0]}, ${ambientColors[1]})`
              }}
            />
            <div
              className="relative w-[276px] h-[276px] rounded-3xl overflow-hidden flex items-center justify-center shadow-2xl"
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--border-subtle)'
              }}
            >
              {showCover ? (
                <img
                  src={currentTrack.coverUrl}
                  alt={currentTrack.title}
                  onError={() => setBrokenCoverUid(currentTrack.uid)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Music2 className="w-16 h-16 opacity-40" style={{ color: 'var(--text-secondary)' }} />
              )}
            </div>
          </div>

          <div className="w-full text-center mt-6 space-y-1.5 px-2">
            <div className="flex items-center justify-center gap-1.5">
              <span
                className="text-[10.5px] px-2 py-0.5 rounded-full font-medium"
                style={{
                  background: isNetease ? 'var(--badge-netease-bg)' : 'var(--badge-qishui-bg)',
                  color: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)'
                }}
              >
                {isNetease ? '网易云音乐' : '汽水音乐'}
              </span>
              {isPreviewOnly && (
                <span
                  className="text-[10.5px] px-2 py-0.5 rounded-full font-medium"
                  style={{
                    background: 'var(--badge-preview-bg)',
                    color: 'var(--badge-preview-text)'
                  }}
                >
                  试听片段
                </span>
              )}
            </div>

            <h1
              className="text-[20px] font-semibold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {currentTrack.title}
            </h1>
            <p className="text-[13px] truncate" style={{ color: 'var(--text-secondary)' }}>
              {currentTrack.artists.join(' / ') || '未知歌手'}
              {currentTrack.album ? ` · ${currentTrack.album}` : ''}
            </p>
          </div>

          {/* 细线进度拖动条 */}
          <div className="range-group w-full mt-6 space-y-1">
            <div className="relative h-4 flex items-center">
              <div
                className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2 h-[3px] rounded-full"
                style={{
                  width: `${progressPct}%`,
                  background: 'var(--text-primary)'
                }}
              />
              <input
                type="range"
                min={0}
                max={effectiveDuration}
                step={200}
                value={Math.min(displayTimeMs, effectiveDuration)}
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
                }}
                className="acrylic-range w-full relative z-10"
              />
            </div>

            <div
              className="flex items-center justify-between text-[11px] tabular-nums"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>{formatTime(displayTimeMs)}</span>
              <span>{formatTime(effectiveDuration)}</span>
            </div>
          </div>

          {/* 极简播控 */}
          <div className="flex items-center justify-center gap-5 mt-4">
            <button
              type="button"
              onClick={cyclePlayMode}
              title="切换播放模式"
              className="w-8 h-8 rounded-lg flex items-center justify-center acrylic-hover transition-colors cursor-pointer"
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
              className="w-9 h-9 rounded-xl flex items-center justify-center acrylic-hover transition-colors cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <SkipBack className="w-5 h-5 fill-current" />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              title={isPlaying ? '暂停' : '播放'}
              className="w-12 h-12 rounded-full flex items-center justify-center transition-transform active:scale-95 shadow-lg cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)'
              }}
            >
              {isLoadingStream ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void nextTrack()}
              title="下一首"
              className="w-9 h-9 rounded-xl flex items-center justify-center acrylic-hover transition-colors cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <SkipForward className="w-5 h-5 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => {
                setLyricsOpen(false);
                setQueueOpen(true);
              }}
              title="查看混排队列"
              className="w-8 h-8 rounded-lg flex items-center justify-center acrylic-hover transition-colors cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ListMusic className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 右侧：自动居中同步歌词滚动区 */}
        <div className="flex-1 min-w-0 h-full flex flex-col justify-center overflow-hidden">
          {lyrics.length === 0 ? (
            <div className="text-center space-y-2">
              <p className="text-[18px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                纯音乐或暂无同步歌词
              </p>
              <p className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                静享当下流光旋律
              </p>
            </div>
          ) : (
            <div
              onWheel={handleManualScroll}
              onTouchMove={handleManualScroll}
              className="lyrics-mask h-full overflow-y-auto thin-scroll px-6 py-[36vh] space-y-5"
            >
              {lyrics.map((line, idx) => {
                const isActive = idx === activeLyricIndex;
                const dist = activeLyricIndex >= 0 ? Math.abs(idx - activeLyricIndex) : 2;
                const blurPx = isActive ? 0 : dist === 1 ? 0.6 : 1.3;
                const opacity = isActive ? 1 : dist === 1 ? 0.56 : 0.34;

                return (
                  <button
                    key={`${line.timeMs}-${idx}`}
                    ref={(el) => {
                      lineRefs.current[idx] = el;
                    }}
                    type="button"
                    onClick={() => {
                      userScrollingRef.current = false;
                      seek(line.timeMs);
                    }}
                    className="lyric-line-transition block w-full text-left rounded-xl px-3 py-1.5 hover:!opacity-95 hover:!blur-none cursor-pointer"
                    style={{
                      opacity,
                      filter: blurPx > 0 ? `blur(${blurPx}px)` : 'none',
                      transform: isActive ? 'scale(1.02)' : 'scale(1)',
                      transformOrigin: 'left center',
                      color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)'
                    }}
                  >
                    <div
                      className={
                        isActive
                          ? 'text-[25px] font-semibold leading-snug tracking-tight'
                          : 'text-[19px] font-medium leading-snug'
                      }
                    >
                      {line.text}
                    </div>
                    {line.translation && (
                      <div
                        className={
                          isActive
                            ? 'text-[14.5px] mt-1 font-normal opacity-80'
                            : 'text-[13px] mt-1 font-normal opacity-75'
                        }
                      >
                        {line.translation}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
