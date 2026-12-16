import { useEffect, useRef, useState } from 'react';
import {
  AlignLeft,
  ChevronUp,
  ListMusic,
  Loader2,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX
} from 'lucide-react';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function FloatingDock() {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoadingStream = usePlayerStore((s) => s.isLoadingStream);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const volume = usePlayerStore((s) => s.volume);
  const playMode = usePlayerStore((s) => s.playMode);
  const isPreviewOnly = usePlayerStore((s) => s.isPreviewOnly);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const seek = usePlayerStore((s) => s.seek);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);

  const queueOpen = useUiStore((s) => s.queueOpen);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);

  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const isPointerDraggingRef = useRef(false);
  const latestDragMsRef = useRef<number | null>(null);
  const prevVolumeRef = useRef(0.72);
  const [brokenCoverUid, setBrokenCoverUid] = useState<string | null>(null);

  const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;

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
  const effectiveDuration = durationMs > 0 ? durationMs : currentTrack?.durationMs || 1;
  const displayTimeMs = draggingMs ?? currentTimeMs;
  const progressPct = Math.min(100, Math.max(0, (displayTimeMs / effectiveDuration) * 100));

  const handleToggleMute = () => {
    if (volume > 0) {
      prevVolumeRef.current = volume;
      setVolume(0);
    } else {
      setVolume(prevVolumeRef.current > 0 ? prevVolumeRef.current : 0.72);
    }
  };

  const playModeTitle =
    playMode === 'list'
      ? '列表顺序循环'
      : playMode === 'shuffle'
        ? '双平台随机混排'
        : '单曲循环';

  const isNetease = currentTrack?.provider === 'netease';
  const showCover = Boolean(currentTrack?.coverUrl) && brokenCoverUid !== currentTrack?.uid;

  return (
    <div
      className="fixed left-4 right-4 bottom-4 h-[74px] rounded-2xl px-4 flex items-center justify-between gap-4 z-20 backdrop-blur-2xl"
      style={{
        background: 'var(--dock-bg)',
        border: '1px solid var(--dock-border)',
        boxShadow: 'var(--shadow-dock)'
      }}
    >
      {/* 左区：当前曲目封面与元信息（点击展开沉浸歌词） */}
      <div className="w-[30%] min-w-[200px] flex items-center gap-3">
        <button
          type="button"
          disabled={!currentTrack}
          onClick={() => currentTrack && setLyricsOpen(true)}
          title={currentTrack ? '展开沉浸歌词页' : '暂无播放曲目'}
          className="group relative w-12 h-12 rounded-xl overflow-hidden shrink-0 flex items-center justify-center transition-transform active:scale-95 disabled:cursor-default cursor-pointer"
          style={{
            background: 'var(--surface-2)',
            border: '1px solid var(--divider)'
          }}
        >
          {showCover && currentTrack ? (
            <img
              src={currentTrack.coverUrl}
              alt={currentTrack.title}
              onError={() => setBrokenCoverUid(currentTrack.uid)}
              className="w-full h-full object-cover"
            />
          ) : (
            <Music2 className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
          )}

          {currentTrack && (
            <span className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
              <ChevronUp className="w-4 h-4" />
            </span>
          )}
        </button>

        {currentTrack ? (
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => setLyricsOpen(true)}
                className="text-[13.5px] font-medium truncate text-left hover:underline cursor-pointer"
                style={{ color: 'var(--text-primary)' }}
              >
                {currentTrack.title}
              </button>
              <span
                className="text-[10px] px-1.5 py-[1px] rounded-md font-medium shrink-0"
                style={{
                  background: isNetease ? 'var(--badge-netease-bg)' : 'var(--badge-qishui-bg)',
                  color: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)'
                }}
              >
                {isNetease ? '云' : '汽'}
              </span>
              {isPreviewOnly && (
                <span
                  className="text-[10px] px-1.5 py-[1px] rounded-md font-medium shrink-0"
                  style={{
                    background: 'var(--badge-preview-bg)',
                    color: 'var(--badge-preview-text)'
                  }}
                >
                  试听
                </span>
              )}
            </div>
            <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              {currentTrack.artists.join(' / ') || '未知歌手'}
            </div>
          </div>
        ) : (
          <div className="min-w-0">
            <div className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              浅璃 · 静待旋律
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              选择歌单或搜索曲目开始播放
            </div>
          </div>
        )}
      </div>

      {/* 中区：播控按钮与细线进度拖动条 */}
      <div className="flex-1 max-w-[460px] flex flex-col items-center justify-center gap-1.5">
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={cyclePlayMode}
            title={playModeTitle}
            aria-label={playModeTitle}
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors acrylic-hover cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            {playMode === 'shuffle' ? (
              <Shuffle className="w-3.5 h-3.5" />
            ) : playMode === 'repeat-one' ? (
              <Repeat1 className="w-3.5 h-3.5" />
            ) : (
              <Repeat className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void prevTrack()}
            disabled={queue.length === 0}
            title="上一首"
            aria-label="上一首"
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors acrylic-hover disabled:opacity-35 cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <SkipBack className="w-4 h-4 fill-current" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            disabled={queue.length === 0}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
            className="w-9 h-9 rounded-full flex items-center justify-center transition-transform active:scale-95 disabled:opacity-40 cursor-pointer"
            style={{
              background: 'var(--accent-btn-bg)',
              color: 'var(--accent-btn-text)'
            }}
          >
            {isLoadingStream ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void nextTrack()}
            disabled={queue.length === 0}
            title="下一首"
            aria-label="下一首"
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors acrylic-hover disabled:opacity-35 cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <SkipForward className="w-4 h-4 fill-current" />
          </button>

          <button
            type="button"
            onClick={() => currentTrack && setLyricsOpen(!lyricsOpen)}
            disabled={!currentTrack}
            title="沉浸歌词"
            aria-label="沉浸歌词"
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors acrylic-hover disabled:opacity-35 cursor-pointer"
            style={{
              color: lyricsOpen ? 'var(--text-primary)' : 'var(--text-secondary)',
              background: lyricsOpen ? 'var(--surface-2)' : 'transparent'
            }}
          >
            <AlignLeft className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 细线进度条 */}
        <div className="range-group w-full flex items-center gap-2.5">
          <span
            className="w-9 text-right text-[10.5px] tabular-nums shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            {formatTime(displayTimeMs)}
          </span>

          <div className="relative flex-1 h-4 flex items-center">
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
              disabled={!currentTrack}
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

          <span
            className="w-9 text-[10.5px] tabular-nums shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            {formatTime(currentTrack ? effectiveDuration : 0)}
          </span>
        </div>
      </div>

      {/* 右区：音量控制与混排队列抽屉入口 */}
      <div className="w-[26%] min-w-[175px] flex items-center justify-end gap-2.5">
        <div className="range-group flex items-center gap-1.5 w-[112px]">
          <button
            type="button"
            onClick={handleToggleMute}
            title={volume === 0 ? '取消静音' : '静音'}
            aria-label={volume === 0 ? '取消静音' : '静音'}
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors acrylic-hover shrink-0 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            {volume === 0 ? (
              <VolumeX className="w-4 h-4" />
            ) : volume < 0.5 ? (
              <Volume1 className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>

          <div className="relative flex-1 h-4 flex items-center">
            <div
              className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2 h-[3px] rounded-full"
              style={{
                width: `${Math.round(volume * 100)}%`,
                background: 'var(--text-primary)'
              }}
            />
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              aria-label="音量"
              onChange={(e) => setVolume(Number(e.target.value))}
              className="acrylic-range w-full relative z-10"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => setQueueOpen(!queueOpen)}
          title="混排播放队列"
          aria-label="混排播放队列"
          className="h-8 px-2.5 rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
          style={{
            background: queueOpen ? 'var(--pill-active-bg)' : 'var(--surface-1)',
            color: queueOpen ? 'var(--pill-active-text)' : 'var(--text-secondary)',
            border: '1px solid var(--divider)'
          }}
        >
          <ListMusic className="w-4 h-4" />
          <span className="text-[11.5px] font-medium tabular-nums">{queue.length}</span>
        </button>
      </div>
    </div>
  );
}
