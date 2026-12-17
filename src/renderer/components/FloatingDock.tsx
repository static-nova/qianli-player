import { memo, useEffect, useRef, useState } from 'react';
import {
  ChevronUp,
  Heart,
  ListMusic,
  Loader2,
  Music2,
  Repeat,
  Repeat1,
  Shuffle
} from 'lucide-react';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useActiveQueue } from '@renderer/stores/use-active-queue';
import { useUiStore } from '@renderer/stores/ui-store';
import { AudioEffectsPopover } from './AudioEffectsPopover';
import { CollectPlaylistButton } from './CollectPlaylistButton';
import { CrossfadeImage } from './CrossfadeImage';
import { QualityPicker } from './QualityPicker';
import { VolumeSlider } from './VolumeSlider';

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/** 独立订阅高频 currentTimeMs 的顶置流光进度条，避免 FloatingDock 整树高频重渲染 */
const DockTopProgressBar = memo(function DockTopProgressBar({
  currentTrackUid,
  trackDurationMs,
  ambientColors,
  isDark
}: {
  currentTrackUid: string | null;
  trackDurationMs: number;
  ambientColors: [string, string];
  isDark: boolean;
}) {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const hasLoadedCurrentTrack = usePlayerStore((s) => s.hasLoadedCurrentTrack);
  const seek = usePlayerStore((s) => s.seek);

  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ pct: number; ms: number } | null>(null);
  const isPointerDraggingRef = useRef(false);
  const latestDragMsRef = useRef<number | null>(null);

  useEffect(() => {
    isPointerDraggingRef.current = false;
    latestDragMsRef.current = null;
    setDraggingMs(null);
    setHoverInfo(null);
  }, [currentTrackUid]);

  const hasTrack = Boolean(currentTrackUid);
  const canSeek = hasTrack && hasLoadedCurrentTrack;
  const effectiveDuration = durationMs > 0 ? durationMs : trackDurationMs || 1;
  const displayTimeMs = draggingMs ?? currentTimeMs;
  const progressPct = Math.min(100, Math.max(0, (displayTimeMs / effectiveDuration) * 100));

  const commitDrag = (fallbackVal: number) => {
    if (!isPointerDraggingRef.current) return;
    isPointerDraggingRef.current = false;
    const target = latestDragMsRef.current ?? fallbackVal;
    latestDragMsRef.current = null;
    setDraggingMs(null);
    if (canSeek) {
      seek(target);
    }
  };

  const tooltipPct =
    draggingMs !== null
      ? Math.min(96, Math.max(4, progressPct))
      : hoverInfo
        ? Math.min(96, Math.max(4, hoverInfo.pct))
        : null;
  const tooltipTimeMs = draggingMs !== null ? draggingMs : hoverInfo?.ms ?? null;

  return (
    <div
      data-dock-control="true"
      data-dragging={draggingMs !== null ? 'true' : 'false'}
      className="dock-top-progress absolute -top-[1px] left-6 right-6 h-4 flex items-start z-20"
      onPointerMove={(e) => {
        if (!canSeek) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
        setHoverInfo({ pct: ratio * 100, ms: Math.round(ratio * effectiveDuration) });
      }}
      onPointerLeave={() => {
        setHoverInfo(null);
      }}
    >
      {canSeek && tooltipPct !== null && tooltipTimeMs !== null && (
        <div
          className="pointer-events-none absolute bottom-full mb-1.5 -translate-x-1/2 px-2 py-0.5 rounded-md text-[10.5px] font-medium tabular-nums backdrop-blur-xl shadow-md"
          style={{
            left: `${tooltipPct}%`,
            background: 'var(--modal-bg)',
            color: 'var(--text-primary)',
            border: '1px solid var(--dock-border)'
          }}
        >
          {formatTime(tooltipTimeMs)}
        </div>
      )}

      <div
        className="dock-top-track pointer-events-none relative w-full h-[2px] rounded-full transition-all duration-200"
        style={{
          background: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.10)'
        }}
      >
        <div
          className={`h-full rounded-full relative ${draggingMs === null ? 'transition-[width] duration-150 ease-linear' : ''}`}
          style={{
            width: `${hasTrack ? progressPct : 0}%`,
            background: `linear-gradient(90deg, ${ambientColors[0]}, ${ambientColors[1]})`,
            boxShadow: hasTrack ? `0 0 10px ${ambientColors[0]}` : 'none'
          }}
        >
          {canSeek && (
            <span
              className="dock-top-thumb transition-all duration-150 absolute right-0 top-1/2 w-2 h-2 rounded-full"
              style={{
                background: 'var(--text-primary)',
                boxShadow: `0 0 8px ${ambientColors[0]}`
              }}
            />
          )}
        </div>
      </div>

      <input
        type="range"
        min={0}
        max={effectiveDuration}
        step={200}
        value={Math.min(displayTimeMs, effectiveDuration)}
        disabled={!canSeek}
        aria-label="播放进度"
        onPointerDown={(e) => {
          if (!canSeek) return;
          isPointerDraggingRef.current = true;
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // 忽略合成事件不支持 pointer capture
          }
        }}
        onChange={(e) => {
          if (!canSeek) return;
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
        className="absolute inset-0 w-full h-full opacity-0 disabled:cursor-default cursor-pointer z-10"
      />
    </div>
  );
});

/** 独立订阅高频时间文本，并在小窗口（< lg）自动隐藏避免 960×640 拥挤 */
const DockTimeLabel = memo(function DockTimeLabel({ trackDurationMs }: { trackDurationMs: number }) {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const effectiveDuration = durationMs > 0 ? durationMs : trackDurationMs || 1;

  return (
    <>
      <span className="hidden lg:inline opacity-40 shrink-0">·</span>
      <span
        className="hidden lg:inline tabular-nums shrink-0"
        style={{ color: 'var(--text-muted)' }}
      >
        {formatTime(currentTimeMs)} / {formatTime(effectiveDuration)}
      </span>
    </>
  );
});

/** Apple Music 风格圆润实心播控图标 */
function PrevIcon() {
  return (
    <svg className="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6.5 6.5a1 1 0 0 1 1 1v9a1 1 0 1 1-2 0v-9a1 1 0 0 1 1-1Zm11.1.9c.7-.45 1.65.05 1.65.88v7.44c0 .83-.95 1.33-1.65.88l-6.15-3.72a1.02 1.02 0 0 1 0-1.76l6.15-3.72Z" />
    </svg>
  );
}

function NextIcon() {
  return (
    <svg className="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M17.5 6.5a1 1 0 0 1 1 1v9a1 1 0 1 1-2 0v-9a1 1 0 0 1 1-1Zm-11.1.9 6.15 3.72c.65.4.65 1.36 0 1.76L6.4 16.6c-.7.45-1.65-.05-1.65-.88V8.28c0-.83.95-1.33 1.65-.88Z" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg className="w-[17px] h-[17px] ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 6.4c0-1.1 1.2-1.78 2.15-1.22l8.6 5.1c.92.54.92 1.88 0 2.42l-8.6 5.1C9.2 18.36 8 17.68 8 16.58V6.4Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg className="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6.5" y="5.5" width="4" height="13" rx="1.4" />
      <rect x="13.5" y="5.5" width="4" height="13" rx="1.4" />
    </svg>
  );
}

export function FloatingDock() {
  const queue = usePlayerStore((s) => s.queue);
  const { activeProvider, items: visibleQueueItems, currentTrack } = useActiveQueue();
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

  const queueOpen = useUiStore((s) => s.queueOpen);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const ambientColors = useUiStore((s) => s.ambientColors);
  const ambientGlow = useUiStore((s) => s.settings.ambientGlow);
  const desktopLyricsEnabled = useUiStore((s) => s.settings.desktopLyricsEnabled);
  const desktopLyricsLocked = useUiStore((s) => s.settings.desktopLyricsLocked);
  const theme = useUiStore((s) => s.theme);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);
  const updateSettings = useUiStore((s) => s.updateSettings);

  const likedIds = useLibraryStore((s) => s.likedIds);
  const likingTrackUid = useLibraryStore((s) => s.likingTrackUid);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);

  const [brokenCoverUid, setBrokenCoverUid] = useState<string | null>(null);

  const queueButtonTitle =
    activeProvider === 'netease'
      ? '网易云音乐播放列表'
      : activeProvider === 'local'
        ? '本地音乐播放列表'
        : '播放列表';

  const playModeTitle =
    playMode === 'list'
      ? '列表顺序循环'
      : playMode === 'shuffle'
        ? '随机播放'
        : '单曲循环';

  const isDark = theme === 'dark';
  const isLocalTrack = currentTrack?.provider === 'local';
  const showCover = Boolean(currentTrack?.coverUrl) && brokenCoverUid !== currentTrack?.uid;
  const isLiked =
    currentTrack && currentTrack.provider === 'netease'
      ? (likedIds[currentTrack.provider] ?? []).includes(currentTrack.id)
      : false;
  const isLiking = Boolean(currentTrack && likingTrackUid === currentTrack.uid);
  const isSpecialPlayMode = playMode !== 'list';
  const desktopLyricsTitle = desktopLyricsEnabled
    ? desktopLyricsLocked
      ? '桌面歌词已锁定，右键托盘或在设置中解锁'
      : '关闭桌面歌词'
    : '开启桌面歌词';

  const handleDockClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!currentTrack) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-dock-control="true"], button, input')) {
      return;
    }
    setLyricsOpen(true);
  };

  return (
    <div
      className="qianli-dock-positioner pointer-events-none fixed right-0 bottom-3.5 z-20 flex justify-center px-4 lg:px-5"
      style={{
        left: sidebarCollapsed ? 68 : 232
      }}
    >
      <div
        data-lyrics-open={lyricsOpen && Boolean(currentTrack) ? 'true' : 'false'}
        onClick={handleDockClick}
        title={currentTrack ? '点击底栏展开沉浸歌词' : undefined}
        className={`qianli-dock-shell group/dock pointer-events-auto relative w-full max-w-[780px] rounded-[20px] backdrop-blur-2xl ${
          currentTrack ? 'cursor-pointer' : ''
        }`}
        style={{
          background: 'var(--dock-surface-grad)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
        }}
      >
        {/* 极轻封面氛围微光底衬（独立裁切容器，不裁切顶部浮窗） */}
        {ambientGlow && (
          <div
            className="pointer-events-none absolute inset-0 rounded-2xl overflow-hidden"
            aria-hidden="true"
          >
            <div
              className="absolute -left-10 -bottom-14 w-[320px] h-[150px] rounded-full blur-[56px] transition-colors duration-1000"
              style={{
                background: ambientColors[0],
                opacity: isDark ? 0.16 : 0.12
              }}
            />
            <div
              className="absolute right-12 -top-14 w-[280px] h-[140px] rounded-full blur-[56px] transition-colors duration-1000"
              style={{
                background: ambientColors[1],
                opacity: isDark ? 0.13 : 0.10
              }}
            />
          </div>
        )}

        {/* 顶置纤细流光进度线（独立订阅进度，不触发整个 Dock 重渲染） */}
        <DockTopProgressBar
          currentTrackUid={currentTrack?.uid ?? null}
          trackDurationMs={currentTrack?.durationMs ?? 0}
          ambientColors={ambientColors}
          isDark={isDark}
        />

        {/* B1+ 主体：居中悬浮玻璃胶囊 */}
        <div className="relative z-10 h-[62px] px-3.5 lg:px-4 flex items-center justify-between gap-2 lg:gap-3">
          {/* 左区：封面 + 紧凑文字紧贴红心/收藏 */}
          <div className="flex-1 min-w-0 flex items-center gap-2.5 lg:gap-3">
            <button
              type="button"
              disabled={!currentTrack}
              onClick={() => currentTrack && setLyricsOpen(true)}
              title={currentTrack ? '展开沉浸歌词页' : '暂无播放曲目'}
              className="qianli-press relative w-[44px] h-[44px] lg:w-[46px] lg:h-[46px] rounded-[12px] overflow-hidden shrink-0 flex items-center justify-center disabled:cursor-default cursor-pointer"
              style={{
                background: 'var(--surface-2)',
                border: isDark
                  ? '1px solid rgba(255, 255, 255, 0.14)'
                  : '1px solid rgba(255, 255, 255, 0.85)',
                boxShadow: isPlaying
                  ? `0 6px 18px color-mix(in srgb, ${ambientColors[0]} 20%, transparent)`
                  : '0 4px 12px rgba(0, 0, 0, 0.18)'
              }}
            >
              {showCover && currentTrack ? (
                <CrossfadeImage
                  src={currentTrack.coverUrl}
                  alt={currentTrack.title}
                  durationMs={380}
                  onError={() => setBrokenCoverUid(currentTrack.uid)}
                  className="relative w-full h-full"
                />
              ) : (
                <Music2 className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
              )}

              {currentTrack && (
                <span className="absolute inset-0 bg-black/42 opacity-0 group-hover/dock:opacity-100 transition-opacity flex items-center justify-center text-white">
                  <ChevronUp className="w-4 h-4" strokeWidth={2.2} />
                </span>
              )}
            </button>

            {currentTrack ? (
              <>
                <div
                  key={currentTrack.uid}
                  className="am-track-meta-enter min-w-0 flex-1 max-w-[200px] xl:max-w-[270px] 2xl:max-w-[340px]"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="text-[13.5px] font-semibold tracking-[-0.01em] truncate"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {currentTrack.title}
                    </span>
                    {isLocalTrack && (
                      <span
                        className="text-[9.5px] px-1.5 py-[1px] rounded-full font-medium shrink-0"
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
                        className="text-[9.5px] px-1.5 py-[1px] rounded-full font-medium shrink-0"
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
                    className="flex items-center gap-1.5 text-[11px] mt-0.5 min-w-0"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <span className="truncate">{currentTrack.artists.join(' / ') || '未知歌手'}</span>
                    <DockTimeLabel trackDurationMs={currentTrack.durationMs} />
                  </div>
                </div>

                {/* 紧贴曲目信息右侧的红心与收藏按钮（仅在线曲目展示） */}
                {!isLocalTrack && (
                  <div
                    data-dock-control="true"
                    className="flex items-center gap-0.5 pl-0.5 shrink-0 cursor-default"
                  >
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
                        className={`w-[15px] h-[15px] transition-transform ${
                          isLiked ? 'fill-current scale-105 qianli-heart-pop' : ''
                        }`}
                        strokeWidth={1.85}
                      />
                    </button>
                    <CollectPlaylistButton track={currentTrack} align="left" />
                  </div>
                )}
              </>
            ) : (
              <div className="min-w-0">
                <div className="text-[13px] font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
                  浅璃 · 静待旋律
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  选择歌单或搜索曲目开始播放
                </div>
              </div>
            )}
          </div>

          {/* 中区：圆润实心 Apple 风格播控 */}
          <div
            data-dock-control="true"
            className="flex items-center justify-center gap-2.5 lg:gap-3.5 shrink-0 cursor-default"
          >
            <button
              type="button"
              onClick={() => void prevTrack()}
              disabled={queue.length === 0}
              title="上一首"
              aria-label="上一首"
              className="qianli-press-icon qianli-ripple w-8 h-8 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-35 cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <PrevIcon />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              disabled={queue.length === 0}
              title={isPlaying ? '暂停' : '播放'}
              aria-label={isPlaying ? '暂停' : '播放'}
              data-ripple="accent"
              className="qianli-press-icon qianli-ripple w-9 h-9 rounded-full flex items-center justify-center hover:scale-[1.05] disabled:opacity-40 cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)',
                boxShadow: isDark
                  ? '0 6px 18px rgba(0, 0, 0, 0.36)'
                  : '0 6px 16px rgba(15, 23, 42, 0.18)'
              }}
            >
              {isLoadingStream ? (
                <Loader2 className="w-[17px] h-[17px] animate-spin" />
              ) : isPlaying ? (
                <PauseIcon />
              ) : (
                <PlayIcon />
              )}
            </button>

            <button
              type="button"
              onClick={() => void nextTrack()}
              disabled={queue.length === 0}
              title="下一首"
              aria-label="下一首"
              className="qianli-press-icon qianli-ripple w-8 h-8 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-35 cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <NextIcon />
            </button>
          </div>

          {/* 右区：音质 · 循环 · 音量 · 队列（窄屏自适应收缩避免挤压左侧曲目信息） */}
          <div
            data-dock-control="true"
            className="shrink-0 lg:flex-1 min-w-0 flex items-center justify-end gap-1 lg:gap-1.5 cursor-default"
          >
            <QualityPicker
              isDark={isDark}
              align="right"
              variant="apple-badge"
              compact
              isLocal={isLocalTrack}
            />

            <span
              className="w-[1px] h-3.5 mx-0.5 shrink-0 opacity-70"
              style={{ background: 'var(--divider)' }}
              aria-hidden="true"
            />

            <button
              type="button"
              onClick={cyclePlayMode}
              title={playModeTitle}
              aria-label={playModeTitle}
              className="qianli-press-icon qianli-ripple relative w-8 h-8 rounded-full flex items-center justify-center acrylic-hover shrink-0 cursor-pointer"
              style={{ color: isSpecialPlayMode ? 'var(--text-primary)' : 'var(--text-secondary)' }}
            >
              {playMode === 'shuffle' ? (
                <Shuffle className="w-[15px] h-[15px]" strokeWidth={1.8} />
              ) : playMode === 'repeat-one' ? (
                <Repeat1 className="w-[15px] h-[15px]" strokeWidth={1.8} />
              ) : (
                <Repeat className="w-[15px] h-[15px]" strokeWidth={1.8} />
              )}
              {isSpecialPlayMode && (
                <span
                  className="w-1 h-1 rounded-full absolute bottom-1"
                  style={{ background: 'var(--text-primary)' }}
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => updateSettings({ desktopLyricsEnabled: !desktopLyricsEnabled })}
              title={desktopLyricsTitle}
              aria-label={desktopLyricsTitle}
              aria-pressed={desktopLyricsEnabled}
              className="qianli-press-icon qianli-ripple relative w-7 h-7 lg:w-8 lg:h-8 rounded-full flex items-center justify-center acrylic-hover shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              style={{
                background: desktopLyricsEnabled ? 'var(--pill-active-bg)' : 'transparent',
                color: desktopLyricsEnabled ? 'var(--pill-active-text)' : 'var(--text-secondary)'
              }}
            >
              <span className="text-[12px] font-semibold leading-none">词</span>
              {desktopLyricsEnabled && desktopLyricsLocked && (
                <span
                  className="w-1.5 h-1.5 rounded-full absolute top-1 right-1"
                  style={{ background: 'var(--status-warning)' }}
                  aria-hidden="true"
                />
              )}
            </button>

            <AudioEffectsPopover isDark={isDark} />

            <VolumeSlider
              volume={volume}
              isDark={isDark}
              onChange={setVolume}
              className="w-[64px] lg:w-[86px] xl:w-[106px]"
            />

            <button
              type="button"
              onClick={() => setQueueOpen(!queueOpen)}
              title={queueButtonTitle}
              aria-label={queueButtonTitle}
              aria-expanded={queueOpen}
              className="qianli-press qianli-ripple h-8 px-2 lg:px-2.5 rounded-full flex items-center gap-1 acrylic-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer shrink-0"
              style={{
                background: queueOpen ? 'var(--pill-active-bg)' : 'transparent',
                color: queueOpen ? 'var(--pill-active-text)' : 'var(--text-primary)'
              }}
            >
              <ListMusic
                className="w-[15px] h-[15px] transition-transform duration-200"
                strokeWidth={1.85}
                style={{ transform: queueOpen ? 'scale(1.06)' : 'scale(1)' }}
              />
              <span
                className="text-[11px] font-medium tabular-nums"
                style={{ opacity: queueOpen ? 1 : 0.72 }}
              >
                {visibleQueueItems.length}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
