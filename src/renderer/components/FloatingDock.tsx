import { isOnlineProviderId, hasProviderCapability, PROVIDER_META } from '@shared/providers';
import { memo, useEffect, useRef, useState } from 'react';
import { ChevronUp, Loader2, Music2 } from 'lucide-react';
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
  const [hoverInfo, setHoverInfo] = useState<{ pct: number; ms: number; visible: boolean } | null>(null);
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
      ? Math.min(97, Math.max(3, progressPct))
      : hoverInfo
        ? Math.min(97, Math.max(3, hoverInfo.pct))
        : null;
  const tipVisible = canSeek && (draggingMs !== null || Boolean(hoverInfo?.visible));
  const tooltipTimeMs = draggingMs !== null ? draggingMs : hoverInfo?.ms ?? null;

  return (
    <div
      data-dock-control="true"
      data-dragging={draggingMs !== null ? 'true' : 'false'}
      className="dock-top-progress absolute -top-[1px] inset-x-6 h-4 flex items-start z-20"
      onPointerMove={(e) => {
        if (!canSeek) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
        setHoverInfo({ visible: true, pct: ratio * 100, ms: Math.round(ratio * effectiveDuration) });
      }}
      onPointerLeave={() => {
        setHoverInfo((previous) => previous && { ...previous, visible: false });
      }}
    >
      <div
        aria-hidden={!tipVisible}
        data-visible={tipVisible}
        className="pointer-events-none glaze-seek-tip absolute bottom-full mb-1.5 -translate-x-1/2 px-2 py-0.5 rounded-md text-[10.5px] font-medium tabular-nums backdrop-blur-xl shadow-md"
        style={{
          left: `${tooltipPct ?? progressPct}%`,
          background: 'var(--modal-bg)',
          color: 'var(--text-primary)',
          border: '1px solid var(--dock-border)'
        }}
      >
        {formatTime(tooltipTimeMs ?? displayTimeMs)}
      </div>

      <div className="dock-top-track pointer-events-none relative w-full h-[2.5px] rounded-full transition-transform duration-200">
        <div
          className={`h-full rounded-full relative ${draggingMs === null ? 'transition-transform duration-150 ease-linear' : ''}`}
          style={{
            transformOrigin: 'left center',
            transform: `scaleX(${hasTrack ? progressPct / 100 : 0})`,
            background: isDark
              ? `linear-gradient(90deg, rgba(255,255,255,0.72), rgba(255,255,255,0.96))`
              : `linear-gradient(90deg, rgba(28,28,30,0.68), rgba(28,28,30,0.92))`,
            boxShadow: hasTrack
              ? isDark
                ? `0 0 10px color-mix(in srgb, ${ambientColors[0]} 45%, rgba(255,255,255,0.3))`
                : 'none'
              : 'none'
          }}
        />
        {canSeek && (
          <span
            className="dock-top-thumb transition-[opacity,transform] duration-150 absolute top-1/2 w-2.5 h-2.5 rounded-full"
            style={{
              left: `${progressPct}%`,
              background: isDark ? '#ffffff' : '#1c1c1e',
              boxShadow: isDark
                ? '0 1px 6px rgba(0,0,0,0.45)'
                : '0 1px 4px rgba(0,0,0,0.24)'
            }}
          />
        )}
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

/** Apple Music SF Symbols 风格全套底栏定制图标（统一 1.65px 光学线宽与圆润几何） */
function DockHeartIcon({ filled }: { filled: boolean }) {
  return (
    <svg className="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 20.15c-.36 0-.7-.13-.98-.36-3.78-3.09-7.52-6.18-7.52-10.02 0-2.83 2.13-4.97 4.78-4.97 1.62 0 3.04.83 3.72 2.1.68-1.27 2.1-2.1 3.72-2.1 2.65 0 4.78 2.14 4.78 4.97 0 3.84-3.74 6.93-7.52 10.02-.28.23-.62.36-.98.36Z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PrevIcon() {
  return (
    <svg className="w-[19px] h-[19px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.65 7.45c.72-.45 1.65.06 1.65.91v2.4l6.25-3.31c.72-.38 1.6.14 1.6.96v7.18c0 .82-.88 1.34-1.6.96L13.3 13.24v2.4c0 .85-.93 1.36-1.65.91l-7.25-3.64a1.02 1.02 0 0 1 0-1.82l7.25-3.64Z" />
    </svg>
  );
}

function NextIcon() {
  return (
    <svg className="w-[19px] h-[19px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.35 7.45c-.72-.45-1.65.06-1.65.91v2.4L4.45 7.45c-.72-.38-1.6.14-1.6.96v7.18c0 .82.88 1.34 1.6.96l6.25-3.31v2.4c0 .85.93 1.36 1.65.91l7.25-3.64a1.02 1.02 0 0 0 0-1.82l-7.25-3.64Z" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg className="w-[17px] h-[17px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6.55 6.54c0-1.08 1.18-1.74 2.11-1.18l9.12 5.45c.9.54.9 1.84 0 2.38l-9.12 5.45c-.93.56-2.11-.1-2.11-1.18V6.54Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg className="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6.5" y="5.2" width="4.1" height="13.6" rx="1.6" />
      <rect x="13.4" y="5.2" width="4.1" height="13.6" rx="1.6" />
    </svg>
  );
}

function DockShuffleIcon() {
  return (
    <svg className="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 7.2h2.7c1.6 0 2.9.8 3.9 2.1l3.8 5.4c1 1.3 2.3 2.1 3.9 2.1h2.4" />
      <path d="M18.1 4.8 20.5 7.2 18.1 9.6" />
      <path d="M18.1 14.4 20.5 16.8 18.1 19.2" />
      <path d="M3.5 16.8h2.7c1.4 0 2.6-.6 3.5-1.7" />
      <path d="M14.2 8.9c.9-1.1 2.1-1.7 3.6-1.7h2.4" />
    </svg>
  );
}

function DockRepeatIcon({ single = false }: { single?: boolean }) {
  return (
    <svg className="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17.5 4.8 20 7.2 17.5 9.6" />
      <path d="M4.2 11.4v-.5A3.7 3.7 0 0 1 7.9 7.2h11.8" />
      <path d="M6.5 19.2 4 16.8l2.5-2.4" />
      <path d="M19.8 12.6v.5a3.7 3.7 0 0 1-3.7 3.7H4.3" />
      {single && (
        <path d="M12.2 14.2V9.9l-1.3.9" strokeWidth="1.65" />
      )}
    </svg>
  );
}

function DockLyricsBubbleIcon({ active }: { active: boolean }) {
  return (
    <svg className="w-[16px] h-[16px]" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6.6 4.6h10.8a2.8 2.8 0 0 1 2.8 2.8v7.6a2.8 2.8 0 0 1-2.8 2.8h-5.1l-3.4 2.55c-.58.44-1.4.02-1.4-.71V17.8H6.6a2.8 2.8 0 0 1-2.8-2.8V7.4a2.8 2.8 0 0 1 2.8-2.8Z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.16 : 0}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.6 10.6h.01M14.4 10.6h.01"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <path
        d="M9.6 10.8c0 1.25-.45 2.05-1.2 2.55M14.4 10.8c0 1.25-.45 2.05-1.2 2.55"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Apple Music 风格待播队列图标（左上圆润播放三角 + 三道等距圆角横线） */
export function DockQueueIcon({ className = 'w-[16px] h-[16px]' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4.2 4.75c0-.66.72-1.07 1.29-.73l3.2 1.88c.56.33.56 1.13 0 1.46l-3.2 1.88c-.57.34-1.29-.07-1.29-.73V4.75Z"
        fill="currentColor"
      />
      <path
        d="M11.6 6.65h8M4.4 12.1h15.2M4.4 17.55h15.2"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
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
    activeProvider && isOnlineProviderId(activeProvider)
      ? PROVIDER_META[activeProvider].name + '播放列表'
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
    currentTrack && isOnlineProviderId(currentTrack.provider)
      ? (likedIds[currentTrack.provider] ?? []).includes(currentTrack.id)
      : false;
  const isLiking = Boolean(currentTrack && likingTrackUid === currentTrack.uid);
  const isSpecialPlayMode = playMode !== 'list';
  const desktopLyricsTitle = desktopLyricsEnabled
    ? desktopLyricsLocked
      ? '桌面歌词已锁定，请在设置的「歌词」页解锁'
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
    <div className="pointer-events-none absolute inset-x-0 bottom-3.5 z-20 pr-[var(--stage-scrollbar)]">
      <div className="w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)]">
        <div
          style={{ viewTransitionName: 'glaze-chrome-dock' }}
          data-lyrics-open={lyricsOpen && Boolean(currentTrack) ? 'true' : 'false'}
          onClick={handleDockClick}
          title={currentTrack ? '点击底栏展开沉浸歌词' : undefined}
          className={`qianli-dock-shell group/dock pointer-events-auto relative w-full rounded-[18px] ${
            currentTrack ? 'cursor-pointer' : ''
          }`}
        >
      {/* 单独模糊底板，避免裁切音质、音效等弹层 */}
      <div
        className="am-glass-vibrancy pointer-events-none absolute inset-0 rounded-[inherit]"
        style={{
          background: 'var(--dock-surface-grad)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
        }}
        aria-hidden="true"
      />
      {/* 极轻封面氛围微光底衬（独立裁切容器，不裁切顶部浮窗） */}
      {ambientGlow && (
        <div
          className="pointer-events-none absolute inset-0 rounded-[inherit] overflow-hidden"
          aria-hidden="true"
        >
          <div
            className="absolute -left-10 -bottom-14 w-[320px] h-[150px] rounded-full blur-[56px] transition-colors duration-1000"
            style={{
              background: ambientColors[0],
              opacity: isDark ? 0.14 : 0.09
            }}
          />
          <div
            className="absolute right-12 -top-14 w-[280px] h-[140px] rounded-full blur-[56px] transition-colors duration-1000"
            style={{
              background: ambientColors[1],
              opacity: isDark ? 0.11 : 0.08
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

      <div className="relative z-10 h-[62px] px-3.5 lg:px-4 flex items-center justify-between gap-2 lg:gap-3">
          {/* 左区：封面 + 紧凑文字紧贴红心/收藏 */}
          <div className="flex-1 min-w-0 flex items-center gap-2.5 lg:gap-3">
            <button
              type="button"
              disabled={!currentTrack}
              onClick={() => currentTrack && setLyricsOpen(true)}
              title={currentTrack ? '展开沉浸歌词页' : '暂无播放曲目'}
              className="qianli-press am-artwork-ring relative w-[44px] h-[44px] lg:w-[46px] lg:h-[46px] rounded-[8px] overflow-hidden shrink-0 flex items-center justify-center disabled:cursor-default cursor-pointer"
              style={{
                background: 'var(--surface-2)'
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

                {/* 紧贴曲目信息右侧的红心与收藏按钮（按平台能力独立展示） */}
                {currentTrack && (hasProviderCapability(currentTrack.provider, 'library.toggleLike') || hasProviderCapability(currentTrack.provider, 'library.addToPlaylist')) && (
                  <div
                    data-dock-control="true"
                    className="flex items-center gap-0.5 pl-0.5 shrink-0 cursor-default"
                  >
                    {hasProviderCapability(currentTrack.provider, 'library.toggleLike') && (
                      <button
                        type="button"
                        disabled={isLiking}
                        onClick={() => void toggleLikeTrack(currentTrack)}
                        title={isLiked ? '取消喜欢' : '添加到我喜欢的音乐'}
                        aria-label={isLiked ? '取消喜欢' : '添加到我喜欢的音乐'}
                        aria-pressed={isLiked}
                        className="qianli-press-icon qianli-ripple w-8 h-8 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-50 cursor-pointer"
                        style={{
                          color: isLiked ? 'var(--heart-red)' : 'var(--text-secondary)'
                        }}
                      >
                        <span className={isLiked ? 'inline-flex qianli-heart-pop' : 'inline-flex'}>
                          <DockHeartIcon filled={isLiked} />
                        </span>
                      </button>
                    )}
                    {hasProviderCapability(currentTrack.provider, 'library.addToPlaylist') && (
                      <CollectPlaylistButton track={currentTrack} align="left" />
                    )}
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

          {/* 中区：Apple Music 双三角切歌 + 圆润主播控 */}
          <div
            data-dock-control="true"
            className="flex items-center justify-center gap-2 lg:gap-3 shrink-0 cursor-default"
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
              className="qianli-press-icon qianli-ripple w-[38px] h-[38px] rounded-full flex items-center justify-center hover:scale-[1.04] disabled:opacity-40 cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)',
                boxShadow: isDark
                  ? '0 4px 14px rgba(6, 14, 26, 0.26)'
                  : '0 5px 14px rgba(0, 0, 0, 0.16)'
              }}
            >
              {isLoadingStream ? (
                <Loader2 className="w-[17px] h-[17px] animate-spin" />
              ) : (
                <span className="glaze-play-icons" aria-hidden="true">
                  <span data-visible={isPlaying}><PauseIcon /></span>
                  <span data-visible={!isPlaying}><PlayIcon /></span>
                </span>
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

          {/* 右区：音质 · 循环 · 桌面歌词 · 音效 · 音量 · 队列（去冗余底框，统一 Apple Music 轻盈激活态） */}
          <div
            data-dock-control="true"
            className="shrink-0 lg:flex-1 min-w-min flex items-center justify-end gap-0.5 lg:gap-1 cursor-default"
          >
            <QualityPicker
              isDark={isDark}
              align="right"
              variant="apple-badge"
              compact
              isLocal={isLocalTrack}
            />

            <span
              className="w-[1px] h-3.5 mx-1 shrink-0 opacity-70"
              style={{ background: 'var(--divider)' }}
              aria-hidden="true"
            />

            <button
              type="button"
              onClick={cyclePlayMode}
              title={playModeTitle}
              aria-label={playModeTitle}
              className="qianli-press-icon qianli-ripple relative w-[30px] h-[30px] lg:w-8 lg:h-8 rounded-full flex items-center justify-center acrylic-hover shrink-0 cursor-pointer"
              style={{
                color: isSpecialPlayMode ? 'var(--am-accent-text)' : 'var(--text-secondary)'
              }}
            >
              <span key={playMode} className="glaze-mode-enter">
                {playMode === 'shuffle' ? (
                  <DockShuffleIcon />
                ) : playMode === 'repeat-one' ? (
                  <DockRepeatIcon single />
                ) : (
                  <DockRepeatIcon />
                )}
              </span>
              <span data-active={isSpecialPlayMode}
                className="glaze-active-dot w-[3.5px] h-[3.5px] rounded-full absolute bottom-[2.5px]"
                style={{ background: 'var(--am-accent)' }}
              />
            </button>

            <button
              type="button"
              onClick={() => updateSettings({ desktopLyricsEnabled: !desktopLyricsEnabled })}
              title={desktopLyricsTitle}
              aria-label={desktopLyricsTitle}
              aria-pressed={desktopLyricsEnabled}
              className="qianli-press-icon qianli-ripple relative w-[30px] h-[30px] lg:w-8 lg:h-8 rounded-full flex items-center justify-center acrylic-hover shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              style={{
                color: desktopLyricsEnabled ? 'var(--am-accent-text)' : 'var(--text-secondary)'
              }}
            >
              <DockLyricsBubbleIcon active={desktopLyricsEnabled} />
              <span data-active={desktopLyricsEnabled}
                className="glaze-active-dot w-[3.5px] h-[3.5px] rounded-full absolute bottom-[2.5px]"
                style={{
                  background: desktopLyricsLocked ? 'var(--status-warning)' : 'var(--am-accent)'
                }}
                aria-hidden="true"
              />
            </button>

            <AudioEffectsPopover isDark={isDark} />

            <VolumeSlider
              volume={volume}
              isDark={isDark}
              onChange={setVolume}
              className="w-[88px] lg:w-auto lg:flex-1 lg:min-w-[52px] lg:max-w-[104px] xl:max-w-[118px] ml-0.5"
              muteButtonClassName="w-7 h-7 rounded-full"
            />

            <button
              type="button"
              onClick={() => setQueueOpen(!queueOpen)}
              title={queueButtonTitle}
              aria-label={queueButtonTitle}
              aria-expanded={queueOpen}
              className="qianli-press qianli-ripple h-[30px] lg:h-8 px-2 rounded-full flex items-center gap-1.5 acrylic-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer shrink-0"
              style={{
                background: queueOpen ? 'var(--surface-2)' : 'transparent',
                color: queueOpen ? 'var(--am-accent-text)' : 'var(--text-secondary)'
              }}
            >
              <DockQueueIcon />
              <span
                className="text-[11px] font-medium tabular-nums"
                style={{ opacity: queueOpen ? 1 : 0.82 }}
              >
                {visibleQueueItems.length}
              </span>
            </button>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
