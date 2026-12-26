import { CrossfadeImage } from './CrossfadeImage';
import { prefersReducedMotion } from '@renderer/utils/view-transition';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Disc3,
  Heart,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  SkipForward,
  ThumbsDown
} from 'lucide-react';
import { getProviderDescriptor, hasProviderCapability } from '@shared/providers';
import { useAuthStore } from '@renderer/stores/auth-store';
import { beginListPlayback, canOpenDetail, useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { openTrackContextMenu } from './TrackContextMenu';

const EMPTY_IDS: string[] = [];

export function FmView() {
  const activeProvider = useUiStore((s) => s.activeProvider);
  const providerMeta = getProviderDescriptor(activeProvider);
  const isQq = activeProvider === 'qq';
  const featureName = isQq ? '私人雷达' : '私人 FM';
  const providerStatus = useAuthStore((s) => s.statuses[activeProvider]);
  const providerHealthy = providerStatus.loggedIn && !providerStatus.expired;
  const requiresLogin = activeProvider === 'netease' && !providerHealthy;

  const fmTracks = useLibraryStore((s) =>
    s.fmTracksByProvider[activeProvider].length > 0
      ? s.fmTracksByProvider[activeProvider]
      : s.fmProvider === activeProvider
        ? s.fmTracks
        : s.fmTracksByProvider[activeProvider]
  );
  const accountEpoch = useLibraryStore((s) => s.providerEpochs[activeProvider]);
  const loadingFm = useLibraryStore(
    (s) => s.loadingFmByProvider[activeProvider] || (s.fmProvider === activeProvider && s.loadingFm)
  );
  const likedIdSet = useLibraryStore((s) => s.likedIdSets[activeProvider]);
  const fetchPersonalFm = useLibraryStore((s) => s.fetchPersonalFm);
  const trashFmTrack = useLibraryStore((s) => s.trashFmTrack);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const openArtist = useLibraryStore((s) => s.openArtist);
  const openAlbum = useLibraryStore((s) => s.openAlbum);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isFmQueue = usePlayerStore((s) => s.isFmQueue);
  const fmQueueProvider = usePlayerStore((s) => s.fmQueueProvider);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const togglePlay = usePlayerStore((s) => s.togglePlay);

  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);

  const [brokenCoverUid, setBrokenCoverUid] = useState<string | null>(null);
  const coverRef = useRef<HTMLButtonElement>(null);
  const lastPrefetchLenRef = useRef<number>(-1);

  useEffect(() => {
    const library = useLibraryStore.getState();
    const list =
      library.fmTracksByProvider[activeProvider].length > 0
        ? library.fmTracksByProvider[activeProvider]
        : library.fmProvider === activeProvider
          ? library.fmTracks
          : [];
    const busy =
      library.loadingFmByProvider[activeProvider] ||
      (library.fmProvider === activeProvider && library.loadingFm);
    if (!requiresLogin && list.length === 0 && !busy) {
      void fetchPersonalFm(false, activeProvider);
    }
  }, [activeProvider, requiresLogin, accountEpoch, fetchPersonalFm]);

  const currentTrack = currentIndex >= 0 ? (queue[currentIndex] ?? null) : null;
  const activeFmIndex = useMemo(() => {
    if (!currentTrack) return 0;
    const idx = fmTracks.findIndex((t) => t.uid === currentTrack.uid);
    return idx >= 0 ? idx : 0;
  }, [currentTrack, fmTracks]);

  const matchesActiveFmQueue = isFmQueue && (fmQueueProvider ?? 'netease') === activeProvider;
  const displayTrack = fmTracks[activeFmIndex] ?? null;
  const isCurrentFmPlaying = Boolean(
    displayTrack && matchesActiveFmQueue && currentTrack?.uid === displayTrack.uid && isPlaying
  );
  const isCurrentFmSelected = Boolean(
    displayTrack && matchesActiveFmQueue && currentTrack?.uid === displayTrack.uid
  );
  const canLike = Boolean(displayTrack && hasProviderCapability(displayTrack.provider, 'library.toggleLike'));
  const isLiked = Boolean(canLike && displayTrack && likedIdSet.has(displayTrack.id));

  // 当列表剩余 <= 2 首时自动静默续拉
  useEffect(() => {
    if (requiresLogin || loadingFm || fmTracks.length === 0) return;
    const remaining = fmTracks.length - activeFmIndex - 1;
    if (remaining <= 2 && lastPrefetchLenRef.current !== fmTracks.length) {
      lastPrefetchLenRef.current = fmTracks.length;
      void fetchPersonalFm(true, activeProvider);
    } else if (remaining > 2) {
      lastPrefetchLenRef.current = -1;
    }
  }, [activeProvider, requiresLogin, loadingFm, fmTracks.length, activeFmIndex, fetchPersonalFm]);

  if (requiresLogin) {
    return (
      <div className="h-full overflow-y-auto thin-scroll flex flex-col items-center justify-center px-8 pb-8 text-center animate-fade-soft">
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center mb-5"
          style={{
            background: 'var(--surface-1)',
            border: '1px solid var(--divider)'
          }}
        >
          <Radio className="w-7 h-7" style={{ color: 'var(--badge-netease-text)' }} />
        </div>
        <h1 className="text-[22px] font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          私人 FM 漫游
        </h1>
        <p className="text-[13px] max-w-[400px] mt-2 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          登录网易云音乐账号后，即可基于你的实时听歌口味持续推送专属私人电台。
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

  const handlePlayOrPause = () => {
    if (!displayTrack) return;
    if (isCurrentFmSelected) {
      togglePlay();
    } else {
      void playTrack(displayTrack, fmTracks, { isFmQueue: true });
    }
  };

  const handleNextFm = async () => {
    const current = beginListPlayback();
    if (fmTracks.length === 0) {
      await fetchPersonalFm(false, activeProvider);
      if (!current()) return;
      const lib = useLibraryStore.getState();
      const refreshed = lib.fmTracksByProvider[activeProvider] ?? [];
      if (refreshed[0]) {
        void playTrack(refreshed[0], refreshed, { isFmQueue: true });
      }
      return;
    }
    const nextTrack = fmTracks[activeFmIndex + 1];
    if (nextTrack) {
      void playTrack(nextTrack, fmTracks, { isFmQueue: true });
    } else {
      const prevLen = fmTracks.length;
      await fetchPersonalFm(true, activeProvider);
      if (!current()) return;
      const lib = useLibraryStore.getState();
      const latestFm = lib.fmTracksByProvider[activeProvider] ?? [];
      const fetchedNext = latestFm[prevLen] ?? latestFm[activeFmIndex + 1] ?? latestFm[0];
      if (fetchedNext) {
        void playTrack(fetchedNext, latestFm, { isFmQueue: true });
      }
    }
  };

  const handleTrashFm = () => {
    if (!displayTrack) return;
    if (!prefersReducedMotion()) {
      coverRef.current?.animate?.([
        { transform: 'translateX(0)', opacity: 1 },
        { transform: 'translateX(-14px) rotate(-2deg)', opacity: 0.4, offset: 0.45 },
        { transform: 'translateX(0)', opacity: 1 }
      ], { duration: 300, easing: 'ease-out' });
    }
    void trashFmTrack(displayTrack.id, activeProvider);
  };

  const upcomingTracks = fmTracks.slice(activeFmIndex + 1, activeFmIndex + 3);
  const showCover = Boolean(displayTrack?.coverUrl) && brokenCoverUid !== displayTrack?.uid;
  const displayArtistId = displayTrack?.artistIds?.[0]?.trim() ?? '';
  const canOpenDisplayArtist = Boolean(
    displayTrack && canOpenDetail(displayTrack.provider, 'artist', displayArtistId)
  );
  const displayAlbumId = displayTrack?.albumId?.trim() ?? '';
  const canOpenDisplayAlbum = Boolean(
    displayTrack && canOpenDetail(displayTrack.provider, 'album', displayAlbumId)
  );

  return (
    <div className="h-full overflow-y-auto thin-scroll px-[var(--stage-gutter)] pt-4 pb-7">
      <div className="w-full max-w-[980px] mx-auto">
        {/* 顶栏 */}
        <div
          className="flex items-end justify-between gap-4 pb-3.5 mb-6"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div>
            <div className="flex items-center gap-1.5 text-[11.5px] font-medium mb-0.5">
              <Radio className="w-3.5 h-3.5" style={{ color: 'var(--am-accent)' }} />
              <span className="font-semibold" style={{ color: 'var(--am-accent-text)' }}>
                私人漫游
              </span>
              <span style={{ color: 'var(--text-muted)' }}>·</span>
              <span style={{ color: 'var(--text-muted)' }}>
                {isQq
                  ? providerHealthy
                    ? `根据你的${providerMeta.name}口味持续推荐`
                    : `${providerMeta.name}匿名雷达 · 登录可获取个性化推荐`
                  : `根据你的${providerMeta.name}听歌偏好实时调音`}
              </span>
            </div>
            <h1
              className="am-display-title text-[26px] xl:text-[30px] font-bold leading-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              {featureName}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isQq && !providerHealthy && (
              <button
                type="button"
                onClick={() => openAuthModal('qq')}
                className="qianli-press qianli-ripple h-8 px-3 rounded-[9px] text-[12px] font-medium cursor-pointer"
                style={{
                  background: 'var(--am-accent-soft)',
                  color: 'var(--am-accent-text)'
                }}
              >
                登录 QQ 音乐
              </button>
            )}
            <button
              type="button"
              onClick={() => void fetchPersonalFm(false, activeProvider)}
              disabled={loadingFm}
              className="qianli-press qianli-ripple h-8 px-3 rounded-[9px] text-[12px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-50 cursor-pointer"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--divider)',
                color: 'var(--text-secondary)'
              }}
            >
              {loadingFm ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>换一批</span>
            </button>
          </div>
        </div>

        {/* 主漫游卡片 */}
        {loadingFm && !displayTrack ? (
          <div
            className="rounded-3xl p-12 flex flex-col items-center justify-center gap-3"
            style={{
              background: 'var(--hero-card-bg)',
              border: '1px solid var(--hero-card-border)',
              boxShadow: 'var(--hero-shadow)'
            }}
          >
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--text-secondary)' }} />
            <span className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
              正在调谐你的私人电台…
            </span>
          </div>
        ) : !displayTrack ? (
          <div
            className="rounded-3xl p-12 text-center space-y-3"
            style={{
              background: 'var(--hero-card-bg)',
              border: '1px solid var(--hero-card-border)'
            }}
          >
            <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
              暂未获取到{featureName}曲目
            </p>
            <button
              type="button"
              onClick={() => void fetchPersonalFm(false, activeProvider)}
              className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)'
              }}
            >
              重新加载
            </button>
          </div>
        ) : (
          <div
            onContextMenu={(e) => {
              e.preventDefault();
              openTrackContextMenu({
                track: displayTrack,
                x: e.clientX,
                y: e.clientY,
                onPlay: (t) => void playTrack(t, fmTracks, { isFmQueue: true })
              });
            }}
            className="rounded-[18px] p-6 xl:p-8 backdrop-blur-xl flex flex-col sm:flex-row items-center gap-7"
            style={{
              background: 'var(--hero-card-bg)',
              border: '1px solid var(--hero-card-border)',
              boxShadow: 'var(--hero-shadow)'
            }}
          >
            {/* 大封面 */}
            <button
              type="button"
              onClick={() => {
                if (!isCurrentFmSelected) void playTrack(displayTrack, fmTracks, { isFmQueue: true });
                setLyricsOpen(true);
              }}
              title="点击展开沉浸歌词"
              ref={coverRef}
              className="qianli-press am-artwork-hero relative w-[188px] h-[188px] xl:w-[220px] xl:h-[220px] rounded-[12px] overflow-hidden shrink-0 flex items-center justify-center cursor-pointer group"
              style={{
                background: 'var(--surface-2)'
              }}
            >
              {showCover ? (
                <CrossfadeImage
                  durationMs={400}
                  src={displayTrack.coverUrl}
                  alt={displayTrack.title}
                  onError={() => setBrokenCoverUid(displayTrack.uid)}
                  className="relative w-full h-full transition-transform duration-500 group-hover:scale-[1.03]"
                />
              ) : (
                <Disc3 className="w-16 h-16 opacity-35" style={{ color: 'var(--text-secondary)' }} />
              )}
            </button>

            {/* 曲目信息与操作控制 */}
            <div className="min-w-0 flex-1 w-full text-center sm:text-left">
              <div className="text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                {isCurrentFmPlaying ? '正在漫游播放' : '准备就绪 · 点击播放'}
              </div>

              <div key={displayTrack.uid} className="am-track-meta-enter">
                <h2
                  className="text-[22px] xl:text-[26px] font-bold tracking-tight truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {displayTrack.title}
                </h2>

                <div
                  className="mt-1.5 flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1 text-[13.5px]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <button
                    type="button"
                    disabled={!canOpenDisplayArtist}
                    data-btn="ghost"
                    onClick={() => {
                      if (displayTrack && canOpenDisplayArtist) void openArtist(displayArtistId, displayTrack.provider);
                    }}
                    className={canOpenDisplayArtist ? 'hover:underline cursor-pointer' : ''}
                  >
                    {displayTrack.artists.join(' / ') || '未知歌手'}
                  </button>
                  {displayTrack.album && (
                    <>
                      <span style={{ color: 'var(--text-muted)' }}>·</span>
                      <button
                        type="button"
                        disabled={!canOpenDisplayAlbum}
                        data-btn="ghost"
                        onClick={() => {
                          if (displayTrack && canOpenDisplayAlbum) void openAlbum(displayAlbumId, displayTrack.provider);
                        }}
                        title={canOpenDisplayAlbum ? `打开专辑 · ${displayTrack.album}` : displayTrack.album}
                        className={canOpenDisplayAlbum ? 'hover:underline cursor-pointer truncate max-w-[260px]' : 'truncate max-w-[260px]'}
                      >
                        {displayTrack.album}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* 控制按钮组 */}
              <div className="mt-6 flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                <button
                  type="button"
                  onClick={handlePlayOrPause}
                  data-ripple="accent"
                  className="am-btn-primary qianli-ripple h-10 px-6 rounded-[10px] text-[13.5px] font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  {isCurrentFmPlaying ? (
                    <>
                      <Pause className="w-4 h-4 fill-current" />
                      <span>暂停</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4 fill-current" />
                      <span>播放</span>
                    </>
                  )}
                </button>

                {canLike && (
                  <button
                    type="button"
                    onClick={() => void toggleLikeTrack(displayTrack)}
                    title={isLiked ? '取消喜欢' : '喜欢'}
                    aria-label={isLiked ? '取消喜欢' : '喜欢'}
                    aria-pressed={isLiked}
                    className="qianli-press-icon qianli-ripple w-10 h-10 rounded-[10px] flex items-center justify-center acrylic-hover cursor-pointer"
                    style={{
                      background: isLiked ? 'var(--heart-red-soft)' : 'var(--surface-2)',
                      border: isLiked ? '1px solid var(--heart-red-border)' : '1px solid var(--divider)',
                      color: isLiked ? 'var(--heart-red)' : 'var(--text-primary)'
                    }}
                  >
                    <Heart className={`w-4 h-4 ${isLiked ? 'fill-current qianli-heart-pop' : ''}`} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleTrashFm}
                  title={isQq ? '不喜欢，换一首（本次会话不再推送）' : '不喜欢，跳过并移入垃圾桶'}
                  aria-label="不喜欢并跳过"
                  className="qianli-press-icon qianli-ripple w-10 h-10 rounded-[10px] flex items-center justify-center acrylic-hover cursor-pointer"
                  style={{
                    background: 'var(--surface-2)',
                    border: '1px solid var(--divider)',
                    color: 'var(--text-secondary)'
                  }}
                >
                  <ThumbsDown className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => void handleNextFm()}
                  title="下一首"
                  aria-label="下一首 FM"
                  className="am-btn-secondary qianli-ripple h-10 px-4 rounded-[10px] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <SkipForward className="w-4 h-4" />
                  <span>下一首</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 即将漫游队列预览 */}
        {upcomingTracks.length > 0 && (
          <div className="mt-6">
            <div className="text-[12px] font-medium mb-2.5 px-1" style={{ color: 'var(--text-muted)' }}>
              即将漫游
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {upcomingTracks.map((t) => (
                <button
                  key={t.uid}
                  type="button"
                  onClick={() => void playTrack(t, fmTracks, { isFmQueue: true })}
                  className="qianli-press-row qianli-ripple p-2.5 rounded-2xl flex items-center gap-3 text-left acrylic-hover cursor-pointer min-w-0"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  <div
                    className="w-10 h-10 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
                    style={{ background: 'var(--surface-2)' }}
                  >
                    {t.coverUrl ? (
                      <img src={t.coverUrl} alt={t.title} className="w-full h-full object-cover" />
                    ) : (
                      <Disc3 className="w-4 h-4 opacity-45" style={{ color: 'var(--text-muted)' }} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {t.title}
                    </div>
                    <div className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                      {t.artists.join(' / ') || '未知歌手'}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
