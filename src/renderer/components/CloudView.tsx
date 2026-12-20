import { useCallback, useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { Cloud, Loader2, RefreshCw } from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { playPagedTrack, beginListPlayback, useLibraryStore } from '@renderer/stores/library-store';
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

function formatStorageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function CloudView() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const neteaseStatus = useAuthStore((s) => s.statuses.netease);
  const neteaseHealthy = neteaseStatus.loggedIn && !neteaseStatus.expired;

  const cloudTracks = useLibraryStore((s) => s.cloudTracks);
  const cloudMeta = useLibraryStore((s) => s.cloudMeta);
  const accountEpoch = useLibraryStore((s) => s.accountEpoch);
  const loadingCloud = useLibraryStore((s) => s.loadingCloud);
  const loadingMoreCloud = useLibraryStore((s) => s.loadingMoreCloud);
  const likedIds = useLibraryStore((s) => s.likedIds.netease);
  const fetchUserCloud = useLibraryStore((s) => s.fetchUserCloud);
  const loadMoreCloudTracks = useLibraryStore((s) => s.loadMoreCloudTracks);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);

  useEffect(() => {
    const library = useLibraryStore.getState();
    if (neteaseHealthy && library.cloudTracks.length === 0 && !library.loadingCloud) {
      void fetchUserCloud(true);
    }
  }, [neteaseHealthy, accountEpoch, fetchUserCloud]);

  const handlePlayRow = useCallback(
    (track: UnifiedTrack) => {
      playPagedTrack(track, cloudTracks, true);
    },
    [playTrack, cloudTracks]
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

  const handleEndReached = useCallback(() => {
    if (cloudMeta.hasMore && !loadingMoreCloud && !loadingCloud) {
      void loadMoreCloudTracks();
    }
  }, [cloudMeta.hasMore, loadingMoreCloud, loadingCloud, loadMoreCloudTracks]);

  if (!neteaseHealthy) {
    return (
      <div className="h-full overflow-y-auto thin-scroll flex flex-col items-center justify-center px-8 pb-8 text-center animate-fade-soft">
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center mb-5"
          style={{
            background: 'var(--surface-1)',
            border: '1px solid var(--divider)'
          }}
        >
          <Cloud className="w-7 h-7" style={{ color: 'var(--badge-netease-text)' }} />
        </div>
        <h1 className="text-[22px] font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          网易云音乐云盘
        </h1>
        <p className="text-[13px] max-w-[400px] mt-2 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          登录网易云音乐账号后，即可访问并播放你在云盘中备份的个人音乐曲库。
        </p>
        <button
          type="button"
          onClick={() => openAuthModal('netease')}
          data-ripple="accent"
          className="am-btn-primary qianli-ripple mt-6 h-10 px-6 rounded-[10px] text-[13px] font-semibold cursor-pointer"
        >
          扫码登录网易云解锁
        </button>
      </div>
    );
  }

  const ratio =
    cloudMeta.maxSizeBytes > 0
      ? Math.min(100, Math.max(0, (cloudMeta.sizeBytes / cloudMeta.maxSizeBytes) * 100))
      : 0;

  const playAll = async (shuffle: boolean) => {
    const current = beginListPlayback();
    const before = useLibraryStore.getState();
    if (!shuffle && before.cloudMeta.hasMore && before.cloudTracks.some(t => t.playable)) {
      playPagedTrack(before.cloudTracks.find(t => t.playable)!, before.cloudTracks, true);
      return;
    }
    if (before.cloudMeta.hasMore) await before.loadAllCloudTracks();
    const latest = useLibraryStore.getState();
    if (!current() || latest.accountEpoch !== before.accountEpoch) return;
    if (latest.cloudMeta.hasMore) {
      showToast('云盘尚未加载完整，请稍后重试');
      return;
    }
    const tracks = latest.cloudTracks;
    if (!tracks.length) return;
    const playable = tracks.filter((t) => t.playable);
    const base = playable.length ? playable : tracks;
    const list = shuffle ? shuffleCopy(base) : base;
    if (shuffle) showToast('已随机混排 · ' + list.length + ' 首');
    void playTrack(list[0], list);
  };

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="w-full max-w-[1440px] mx-auto">
        {/* Apple Music 风格云盘头部 */}
        <div className="px-7 xl:px-10 pt-3 pb-7 flex flex-col sm:flex-row sm:items-end gap-6">
          <div
            className="am-artwork-hero w-[140px] h-[140px] xl:w-[164px] xl:h-[164px] rounded-[12px] shrink-0 flex items-center justify-center"
            style={{
              background: 'linear-gradient(145deg, var(--am-accent-soft) 0%, var(--surface-2) 100%)'
            }}
          >
            <Cloud className="w-12 h-12" style={{ color: 'var(--am-accent-text)' }} />
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <h1 className="am-display-title text-[26px] xl:text-[30px] font-bold leading-tight" style={{ color: 'var(--text-primary)' }}>
              音乐云盘
            </h1>

            <div className="flex items-center gap-1.5 mt-1.5 text-[12.5px]">
              <span className="font-semibold" style={{ color: 'var(--am-accent-text)' }}>
                网易云云盘
              </span>
              <span style={{ color: 'var(--text-muted)' }}>·</span>
              <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                共 {cloudMeta.count || cloudTracks.length} 首曲目
              </span>
            </div>

            {/* 云盘容量进度条 */}
            {cloudMeta.maxSizeBytes > 0 && (
              <div className="mt-2.5 max-w-[360px]">
                <div className="flex items-center justify-between text-[11px] mb-1 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  <span>云盘空间</span>
                  <span>
                    {formatStorageSize(cloudMeta.sizeBytes)} / {formatStorageSize(cloudMeta.maxSizeBytes)}
                  </span>
                </div>
                <div
                  className="h-1.5 rounded-full overflow-hidden"
                  style={{ background: 'var(--surface-2)' }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${ratio}%`,
                      background: 'var(--am-accent)'
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 mt-5">
              <button
                type="button"
                onClick={() => void playAll(false)}
                disabled={cloudTracks.length === 0}
                data-ripple="accent"
                className="am-btn-primary qianli-ripple track-list-action"
              >
                <PlayIcon />
                <span>播放全部</span>
              </button>

              <button
                type="button"
                onClick={() => void playAll(true)}
                disabled={cloudTracks.length === 0}
                className="am-btn-secondary qianli-ripple track-list-action"
              >
                <ShuffleIcon />
                <span>随机混排</span>
              </button>

              <button
                type="button"
                onClick={() => void fetchUserCloud(true)}
                disabled={loadingCloud}
                className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--surface-1)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--divider)'
                }}
              >
                {loadingCloud ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>刷新</span>
              </button>
            </div>
          </div>
        </div>

        {/* 曲目列表 */}
        <div className="px-5 xl:px-7">
          {loadingCloud && cloudTracks.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在同步云盘曲目…
              </span>
            </div>
          ) : cloudTracks.length === 0 && !cloudMeta.hasMore ? (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              云盘中暂无可播放的曲目
            </div>
          ) : (
            <>
              <VirtualTrackList
                tracks={cloudTracks}
                scrollContainerRef={scrollRef}
                currentTrackUid={currentTrackUid}
                isPlaying={isPlaying}
                likedIdSet={likedIdSet}
                onPlayTrack={handlePlayRow}
                onEnqueueTrack={handleEnqueueRow}
                onToggleLike={handleToggleLike}
                onTrackContextMenu={handleTrackContextMenu}
                onEndReached={handleEndReached}
              />

              {cloudMeta.hasMore && (
                <div className="py-5 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingMoreCloud}
                    onClick={() => void loadMoreCloudTracks()}
                    className="qianli-press qianli-ripple h-9 px-5 rounded-xl text-[12px] font-medium inline-flex items-center gap-2 acrylic-hover disabled:opacity-50 cursor-pointer"
                    style={{
                      background: 'var(--surface-1)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--divider)'
                    }}
                  >
                    {loadingMoreCloud && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{loadingMoreCloud ? '正在加载更多…' : '加载更多云盘曲目'}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
