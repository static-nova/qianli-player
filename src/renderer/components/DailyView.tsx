import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { CalendarDays, Loader2, Play, RefreshCw, Shuffle } from 'lucide-react';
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

function getTodayLabel(): string {
  const now = new Date();
  return `${String(now.getMonth() + 1).padStart(2, '0')} / ${String(now.getDate()).padStart(2, '0')}`;
}

export function DailyView() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const neteaseLoggedIn = useAuthStore((s) => s.statuses.netease.loggedIn);
  const homeDiscover = useLibraryStore((s) => s.homeDiscover);
  const loadingHome = useLibraryStore((s) => s.loadingHome);
  const likedIds = useLibraryStore((s) => s.likedIds.netease);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const fetchHomeDiscover = useLibraryStore((s) => s.fetchHomeDiscover);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  const tracks = homeDiscover?.dailyTracks ?? [];
  const playableTracks = useMemo(() => tracks.filter((t) => t.playable), [tracks]);
  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);

  const [todayLabel, setTodayLabel] = useState(getTodayLabel);
  useEffect(() => {
    const syncDate = () => setTodayLabel(getTodayLabel());
    const timer = window.setInterval(syncDate, 60_000);
    window.addEventListener('focus', syncDate);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', syncDate);
    };
  }, []);

  const handlePlayAll = () => {
    const list = playableTracks.length > 0 ? playableTracks : tracks;
    if (list.length === 0) return;
    void playTrack(list[0], list);
  };

  const handleShuffle = () => {
    const list = playableTracks.length > 0 ? playableTracks : tracks;
    if (list.length === 0) return;
    const shuffled = shuffleCopy(list);
    showToast('已随机混排 · 每日推荐');
    void playTrack(shuffled[0], shuffled);
  };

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

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="w-full max-w-[1440px] mx-auto">
        {/* 头部 */}
        <div className="px-7 xl:px-9 pt-2 pb-6 flex items-end gap-6">
          <div
            className="w-[128px] h-[128px] rounded-2xl shrink-0 flex flex-col items-center justify-center shadow-lg relative overflow-hidden"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--border-subtle)'
            }}
          >
            <CalendarDays className="w-6 h-6 mb-1" style={{ color: 'var(--text-secondary)' }} />
            <span
              className="text-[22px] font-bold tracking-tight tabular-nums"
              style={{ color: 'var(--text-primary)' }}
            >
              {todayLabel}
            </span>
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <div className="flex items-center gap-2 mb-2">
              <span
                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                style={{
                  background: 'var(--badge-netease-bg)',
                  color: 'var(--badge-netease-text)'
                }}
              >
                {homeDiscover?.dailyIsPersonalized ? '网易云私人日推' : '网易云新歌精选'}
              </span>
              <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {tracks.length} 首曲目
              </span>
            </div>

            <h1
              className="text-[24px] font-bold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              每日推荐
            </h1>
            <p className="text-[12.5px] mt-1" style={{ color: 'var(--text-secondary)' }}>
              {homeDiscover?.dailyIsPersonalized
                ? '根据你的音乐口味生成，每天 6:00 更新'
                : '登录网易云账号后即可切换为你的专属个性化每日推荐'}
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
                onClick={() => void fetchHomeDiscover(true)}
                disabled={loadingHome}
                className="qianli-press qianli-ripple h-9 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--surface-1)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--divider)'
                }}
              >
                {loadingHome ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>刷新</span>
              </button>

              {!neteaseLoggedIn && (
                <button
                  type="button"
                  onClick={() => openAuthModal('netease')}
                  className="qianli-press qianli-ripple h-9 px-3.5 rounded-xl text-[12px] font-medium cursor-pointer"
                  style={{
                    background: 'var(--pill-bg)',
                    color: 'var(--text-primary)'
                  }}
                >
                  扫码登录网易云解锁私人日推
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 曲目列表 */}
        <div className="px-5 xl:px-7">
          {loadingHome && tracks.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在加载每日推荐…
              </span>
            </div>
          ) : tracks.length === 0 ? (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              暂未获取到每日推荐曲目，请点击上方「刷新」重试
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
            />
          )}
        </div>
      </div>
    </div>
  );
}
