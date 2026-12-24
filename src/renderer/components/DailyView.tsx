import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { getProviderDescriptor } from '@shared/providers';
import { CalendarDays, Loader2, RefreshCw } from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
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
  const activeProvider = useUiStore((s) => s.activeProvider);
  const providerMeta = getProviderDescriptor(activeProvider);
  const providerLoggedIn = useAuthStore((s) => s.statuses[activeProvider].loggedIn);
  const homeDiscover = useLibraryStore(
    (s) => s.homeDiscoverByProvider[activeProvider] ?? (s.homeProvider === activeProvider ? s.homeDiscover : null)
  );
  const loadingHome = useLibraryStore(
    (s) => s.loadingHomeByProvider[activeProvider] || (s.homeProvider === activeProvider && s.loadingHome)
  );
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

  useEffect(() => {
    if (!homeDiscover && !loadingHome) {
      void fetchHomeDiscover(false, activeProvider);
    }
  }, [activeProvider, homeDiscover, loadingHome, fetchHomeDiscover]);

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
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="w-full max-w-[var(--stage-max-width)] mx-auto">
        {/* Apple Music 风格每日推荐头部 */}
        <div className="px-[var(--stage-gutter)] pt-3 pb-7 flex items-end gap-6 xl:gap-7">
          <div
            className="am-artwork-hero w-[148px] h-[148px] xl:w-[172px] xl:h-[172px] rounded-[12px] shrink-0 flex flex-col items-center justify-center relative overflow-hidden"
            style={{
              background: 'linear-gradient(145deg, rgba(56, 189, 248, 0.22) 0%, var(--surface-2) 100%)'
            }}
          >
            <CalendarDays className="w-7 h-7 mb-1.5" style={{ color: 'var(--am-accent-text)' }} />
            <span
              className="am-display-title text-[26px] font-bold tabular-nums"
              style={{ color: 'var(--text-primary)' }}
            >
              {todayLabel}
            </span>
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <h1
              className="am-display-title text-[26px] xl:text-[30px] font-bold leading-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              每日推荐
            </h1>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[12.5px]">
              <span className="font-semibold" style={{ color: 'var(--am-accent-text)' }}>
                {homeDiscover?.dailyIsPersonalized
                  ? `${providerMeta.shortName}私人日推`
                  : `${providerMeta.shortName}新歌精选`}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>·</span>
              <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {tracks.length} 首曲目
              </span>
            </div>
            <p className="text-[12.5px] mt-1.5" style={{ color: 'var(--text-secondary)' }}>
              {homeDiscover?.dailyIsPersonalized
                ? activeProvider === 'qq'
                  ? `基于你的${providerMeta.name}口味每日更新`
                  : '根据你的音乐口味生成，每天 6:00 更新'
                : `登录${providerMeta.shortName}账号后即可切换为你的专属个性化每日推荐`}
            </p>

            <div className="flex flex-wrap items-center gap-2.5 mt-5">
              <button
                type="button"
                onClick={handlePlayAll}
                disabled={tracks.length === 0}
                data-ripple="accent"
                className="am-btn-primary qianli-ripple track-list-action"
              >
                <PlayIcon />
                <span>播放全部</span>
              </button>

              <button
                type="button"
                onClick={handleShuffle}
                disabled={tracks.length === 0}
                className="am-btn-secondary qianli-ripple track-list-action"
              >
                <ShuffleIcon />
                <span>随机混排</span>
              </button>

              <button
                type="button"
                onClick={() => void fetchHomeDiscover(true, activeProvider)}
                disabled={loadingHome}
                className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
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

              {!providerLoggedIn && (
                <button
                  type="button"
                  onClick={() => openAuthModal(activeProvider)}
                  className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12px] font-medium cursor-pointer"
                  style={{
                    background: 'var(--am-accent-soft)',
                    color: 'var(--am-accent-text)'
                  }}
                >
                  扫码登录{providerMeta.shortName}解锁私人日推
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 曲目列表 */}
        <div className="px-[calc(var(--stage-gutter)-12px)]">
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
