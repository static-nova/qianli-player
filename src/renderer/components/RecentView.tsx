import { useCallback, useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { History, Loader2, Play, RefreshCw, Shuffle } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatRelativeTime(timestampMs: number): string {
  if (!timestampMs || timestampMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days === 1) return '昨天';
  if (days < 30) return `${days}天前`;
  const d = new Date(timestampMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function RecentView() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const neteaseStatus = useAuthStore((s) => s.statuses.netease);
  const neteaseHealthy = neteaseStatus.loggedIn && !neteaseStatus.expired;

  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const loadingRecent = useLibraryStore((s) => s.loadingRecent);
  const likedIds = useLibraryStore((s) => s.likedIds.netease);
  const fetchRecentPlayed = useLibraryStore((s) => s.fetchRecentPlayed);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  useEffect(() => {
    void fetchRecentPlayed();
  }, [fetchRecentPlayed, neteaseHealthy]);

  const tracks = useMemo(() => recentTracks.map((item) => item.track), [recentTracks]);
  const timeLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of recentTracks) {
      const label = formatRelativeTime(item.playedAt);
      if (label) map.set(item.track.uid, label);
    }
    return map;
  }, [recentTracks]);

  const playableTracks = useMemo(() => tracks.filter((t) => t.playable), [tracks]);
  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);

  const handlePlayRow = useCallback(
    (track: UnifiedTrack) => {
      void playTrack(track, tracks);
    },
    [playTrack, tracks]
  );

  const handleEnqueueRow = useCallback(
    (track: UnifiedTrack) => {
      addToQueue(track);
    },
    [addToQueue]
  );

  const handleToggleLike = useCallback(
    (track: UnifiedTrack) => {
      void toggleLikeTrack(track);
    },
    [toggleLikeTrack]
  );

  const handleTrackContextMenu = useCallback(
    (track: UnifiedTrack, e: MouseEvent<HTMLDivElement>) => {
      openTrackContextMenu({
        track,
        x: e.clientX,
        y: e.clientY,
        onPlay: handlePlayRow
      });
    },
    [handlePlayRow]
  );

  const getTrackMetaLabel = useCallback(
    (track: UnifiedTrack) => timeLabelMap.get(track.uid),
    [timeLabelMap]
  );

  const handlePlayAll = () => {
    const list = playableTracks.length > 0 ? playableTracks : tracks;
    if (list.length === 0) return;
    void playTrack(list[0], list);
  };

  const handleShuffle = () => {
    const base = playableTracks.length > 0 ? playableTracks : tracks;
    if (base.length === 0) return;
    const shuffled = shuffleCopy(base);
    showToast('已随机混排 · 最近播放');
    void playTrack(shuffled[0], shuffled);
  };

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="w-full max-w-[1440px] mx-auto">
        {/* 头部 */}
        <div className="px-7 xl:px-9 pt-2 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
          <div
            className="w-[120px] h-[120px] rounded-2xl shrink-0 flex items-center justify-center shadow-lg"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--border-subtle)'
            }}
          >
            <History className="w-11 h-11" style={{ color: 'var(--text-secondary)' }} />
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <div className="flex items-center gap-2 mb-1.5">
              <span
                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                style={{
                  background: 'var(--badge-netease-bg)',
                  color: 'var(--badge-netease-text)'
                }}
              >
                {neteaseHealthy ? '本地与云端同步' : '本地听歌记录'}
              </span>
              <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                共 {tracks.length} 首曲目
              </span>
            </div>

            <h1 className="text-[24px] font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              最近播放
            </h1>

            <p className="text-[12.5px] mt-1" style={{ color: 'var(--text-secondary)' }}>
              {neteaseHealthy
                ? '已聚合本机播放历史与网易云云端听歌记录（上限 100 首）'
                : '当前展示本机最近播放记录，登录网易云可自动同步云端记录并支持听歌打卡'}
            </p>

            <div className="flex flex-wrap items-center gap-2.5 mt-4">
              <button
                type="button"
                onClick={handlePlayAll}
                disabled={tracks.length === 0}
                data-ripple="accent"
                className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--accent-btn-bg)',
                  color: 'var(--accent-btn-text)'
                }}
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>播放全部</span>
              </button>

              <button
                type="button"
                onClick={handleShuffle}
                disabled={tracks.length === 0}
                className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--surface-2)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--divider)'
                }}
              >
                <Shuffle className="w-3.5 h-3.5" />
                <span>随机混排</span>
              </button>

              <button
                type="button"
                onClick={() => void fetchRecentPlayed()}
                disabled={loadingRecent}
                className="qianli-press qianli-ripple h-9 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--surface-1)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--divider)'
                }}
              >
                {loadingRecent ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>刷新</span>
              </button>

              {!neteaseHealthy && (
                <button
                  type="button"
                  onClick={() => openAuthModal('netease')}
                  className="qianli-press qianli-ripple h-9 px-3.5 rounded-xl text-[12px] font-medium cursor-pointer"
                  style={{
                    background: 'var(--pill-bg)',
                    color: 'var(--text-primary)'
                  }}
                >
                  扫码登录同步云端记录
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 曲目列表 */}
        <div className="px-5 xl:px-7">
          {loadingRecent && tracks.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在同步最近播放记录…
              </span>
            </div>
          ) : tracks.length === 0 ? (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              暂无最近播放记录，播放任意歌曲后将自动出现在这里
            </div>
          ) : (
            <VirtualTrackList
              tracks={tracks}
              scrollContainerRef={scrollRef}
              currentTrackUid={currentTrackUid}
              isPlaying={isPlaying}
              likedIdSet={likedIdSet}
              onPlayTrack={handlePlayRow}
              onEnqueueTrack={handleEnqueueRow}
              onToggleLike={handleToggleLike}
              onTrackContextMenu={handleTrackContextMenu}
              getTrackMetaLabel={getTrackMetaLabel}
            />
          )}
        </div>
      </div>
    </div>
  );
}
