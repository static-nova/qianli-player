import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { getProviderDescriptor, hasProviderCapability } from '@shared/providers';
import { History, Loader2, RefreshCw } from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';
import { SlidingPill } from './SlidingIndicator';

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
  const activeProvider = useUiStore((s) => s.activeProvider);
  const providerMeta = getProviderDescriptor(activeProvider);
  const supportsCloudRecent = hasProviderCapability(activeProvider, 'discover.recentPlayed');
  const providerStatus = useAuthStore((s) => s.statuses[activeProvider]);
  const providerHealthy = providerStatus.loggedIn && !providerStatus.expired;
  const providerAccountId = providerStatus.accountId ?? '';
  const accountEpoch = useLibraryStore((s) => s.providerEpochs[activeProvider]);

  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const loadingRecent = useLibraryStore((s) => s.loadingRecent);
  const fetchRecentPlayed = useLibraryStore((s) => s.fetchRecentPlayed);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);

  const [scope, setScope] = useState<'provider' | 'all'>(() => {
    try { return localStorage.getItem('qianli.recentScope') === 'provider' ? 'provider' : 'all'; }
    catch { return 'all'; }
  });
  useEffect(() => {
    try { localStorage.setItem('qianli.recentScope', scope); } catch { /* 存储不可用 */ }
  }, [scope]);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  useEffect(() => {
    void fetchRecentPlayed(scope === 'all' ? undefined : activeProvider);
  }, [fetchRecentPlayed, activeProvider, scope, providerHealthy, providerAccountId, accountEpoch]);

  const visibleEntries = useMemo(
    () =>
      scope === 'all'
        ? recentTracks
        : recentTracks.filter((item) => item.track.provider === activeProvider),
    [recentTracks, scope, activeProvider]
  );

  const tracks = useMemo(() => visibleEntries.map((item) => item.track), [visibleEntries]);
  const timeLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of visibleEntries) {
      const label = formatRelativeTime(item.playedAt);
      if (label) map.set(item.track.uid, label);
    }
    return map;
  }, [visibleEntries]);

  const playableTracks = useMemo(() => tracks.filter((t) => t.playable), [tracks]);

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
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="w-full max-w-[var(--stage-max-width)] mx-auto">
        {/* Apple Music 风格最近播放头部 */}
        <div className="px-[var(--stage-gutter)] pt-3 pb-7 flex flex-col sm:flex-row sm:items-end gap-6">
          <div
            className="am-artwork-hero w-[140px] h-[140px] xl:w-[164px] xl:h-[164px] rounded-[12px] shrink-0 flex items-center justify-center"
            style={{
              background: 'linear-gradient(145deg, var(--am-accent-soft) 0%, var(--surface-2) 100%)'
            }}
          >
            <History className="w-12 h-12" style={{ color: 'var(--am-accent-text)' }} />
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <h1 className="am-display-title text-[26px] xl:text-[30px] font-bold leading-tight" style={{ color: 'var(--text-primary)' }}>
              最近播放
            </h1>

            <div className="flex items-center gap-1.5 mt-1.5 text-[12.5px]">
              <span className="font-semibold" style={{ color: 'var(--am-accent-text)' }}>
                {scope === 'all'
                  ? '全平台聚合记录'
                  : supportsCloudRecent && providerHealthy
                    ? `${providerMeta.shortName} · 本地与云端同步`
                    : `${providerMeta.shortName} · 本机听歌记录`}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>·</span>
              <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                共 {tracks.length} 首曲目
              </span>
            </div>

            <p className="text-[12.5px] mt-1.5" style={{ color: 'var(--text-secondary)' }}>
              {scope === 'all'
                ? '已聚合本机播放历史与已登录平台的云端听歌记录（上限 100 首）'
                : supportsCloudRecent
                  ? providerHealthy
                    ? `已聚合本机播放历史与${providerMeta.name}云端听歌记录（上限 100 首）`
                    : `当前展示${providerMeta.shortName}本机最近播放记录，登录${providerMeta.shortName}可同步云端记录`
                  : `当前展示${providerMeta.name}本机最近播放记录（上限 100 首）`}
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
                onClick={() => void fetchRecentPlayed(scope === 'all' ? undefined : activeProvider)}
                disabled={loadingRecent}
                className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--surface-1)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--divider)'
                }}
              >
                {loadingRecent ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>刷新</span>
              </button>

              <div
                className="relative isolate inline-flex items-center gap-0.5 p-[3px] rounded-[9px]"
                style={{ background: 'var(--surface-1)', border: '1px solid var(--divider)' }}
                role="tablist"
                aria-label="最近播放筛选范围"
              >
                <SlidingPill className="rounded-[7px]" />
                <button
                  type="button"
                  role="tab"
                  data-active={scope === 'provider' ? 'true' : 'false'}
                  aria-selected={scope === 'provider'}
                  data-btn="secondary"
                  onClick={() => setScope('provider')}
                  className="am-segmented-item qianli-press qianli-ripple h-[26px] px-3 rounded-[7px] text-[12px] font-medium cursor-pointer"
                  style={scope === 'provider' ? undefined : { color: 'var(--text-secondary)' }}
                >
                  仅{providerMeta.shortName}
                </button>
                <button
                  type="button"
                  role="tab"
                  data-active={scope === 'all' ? 'true' : 'false'}
                  aria-selected={scope === 'all'}
                  onClick={() => setScope('all')}
                  data-btn="secondary"
                  className="am-segmented-item qianli-press qianli-ripple h-[26px] px-3 rounded-[7px] text-[12px] font-medium cursor-pointer"
                  style={scope === 'all' ? undefined : { color: 'var(--text-secondary)' }}
                >
                  全部平台
                </button>
              </div>

              {supportsCloudRecent && !providerHealthy && (
                <button
                  type="button"
                  onClick={() => openAuthModal(activeProvider)}
                  className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12px] font-medium cursor-pointer"
                  style={{
                    background: 'var(--am-accent-soft)',
                    color: 'var(--am-accent-text)'
                  }}
                >
                  扫码登录{providerMeta.shortName}同步云端记录
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 曲目列表 */}
        <div className="px-[calc(var(--stage-gutter)-12px)]">
          {loadingRecent && tracks.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在同步最近播放记录…
              </span>
            </div>
          ) : tracks.length === 0 ? (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              {scope === 'all' ? '暂无最近播放记录，播放任意歌曲后将自动出现在这里' :
                <>暂无{providerMeta.name}播放记录
                  <button type="button" data-btn="ghost" className="ml-3 underline cursor-pointer" onClick={() => setScope('all')}>查看全部平台</button>
                </>}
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
              getTrackMetaLabel={getTrackMetaLabel}
            />
          )}
        </div>
      </div>
    </div>
  );
}
