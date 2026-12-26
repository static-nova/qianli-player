import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Cloud, Heart, Loader2, Play, Radio, RefreshCw, Trophy } from 'lucide-react';
import { hasProviderCapability, PROVIDER_META } from '@shared/providers';
import { formatDuration, shuffleCopy } from '@renderer/utils/format';
import { artworkName, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import { TrackArtwork } from './TrackArtwork';
import { PlaylistShelf } from './home/PlaylistShelf';

const EMPTY_TRACKS: UnifiedTrack[] = [];
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function getEditorialHeaderCopy(
  provider: 'netease' | 'qq',
  now: Date,
  healthyLogin: boolean,
  likedCount: number
): { dateLabel: string; moodTag: string; title: string; subtitle: string } {
  const dateLabel = `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAY_LABELS[now.getDay()]}`;
  const hour = now.getHours();

  if (provider === 'netease') {
    if (hour < 5 || hour >= 22) {
      return {
        dateLabel,
        moodTag: '凌晨慢转',
        title: '现在就听',
        subtitle:
          healthyLogin && likedCount > 0
            ? `夜色渐深，顺着你偏爱的 ${likedCount} 首旋律挑一张耐听的唱片陪你入夜`
            : '世界安静下来，挑一张耐听的唱片陪你度过深夜'
      };
    }
    if (hour < 11) {
      return {
        dateLabel,
        moodTag: '晨间序曲',
        title: '现在就听',
        subtitle:
          healthyLogin && likedCount > 0
            ? `第一缕光线落下，从你珍藏的 ${likedCount} 首旋律里唤醒今日听感`
            : '第一缕光线落下，用一段轻盈的前奏推开新的一天'
      };
    }
    if (hour < 14) {
      return {
        dateLabel,
        moodTag: '午间留白',
        title: '现在就听',
        subtitle:
          healthyLogin && likedCount > 0
            ? `暂别喧嚣片刻，顺着你收藏的 ${likedCount} 首心动曲目慢慢舒展耳朵`
            : '暂别喧嚣片刻，让温润的人声与器乐替思绪松绑'
      };
    }
    if (hour < 18) {
      return {
        dateLabel,
        moodTag: '午后余音',
        title: '现在就听',
        subtitle:
          healthyLogin && likedCount > 0
            ? `光线正好，沿着你钟爱的 ${likedCount} 首私藏轨迹漫游熟悉与未知`
            : '光线正好，放一段不疾不徐的旋律填满此刻留白'
      };
    }
    return {
      dateLabel,
      moodTag: '夜色独白',
      title: '现在就听',
      subtitle:
        healthyLogin && likedCount > 0
          ? `暮色微沉，从你留下的 ${likedCount} 首红心印记继续今晚的私人聆听`
          : '暮色微沉，把白昼的疲惫交给一段有温度的旋律'
    };
  }

  if (hour < 5 || hour >= 22) {
    return {
      dateLabel,
      moodTag: '午夜电波',
      title: '探索新声',
      subtitle:
        healthyLogin && likedCount > 0
          ? `城市调暗灯光，顺着你钟情的 ${likedCount} 首频率捕捉夜里的微醺节拍`
          : '城市调暗灯光，在低音与合成器的余波里捕捉同频信号'
    };
  }
  if (hour < 11) {
    return {
      dateLabel,
      moodTag: '早安律动',
      title: '探索新声',
      subtitle:
        healthyLogin && likedCount > 0
          ? `耳机戴好的瞬间，从 ${likedCount} 首偏爱曲目出发遇见耳畔的新鲜节拍`
          : '耳机戴好的瞬间，让清亮的鼓点与新声唤醒整日灵感'
    };
  }
  if (hour < 14) {
    return {
      dateLabel,
      moodTag: '正午声场',
      title: '探索新声',
      subtitle:
        healthyLogin && likedCount > 0
          ? `换一种呼吸节奏，沿着 ${likedCount} 首心动旋律探寻耳畔的新鲜声浪`
          : '换一种呼吸节奏，在跃动的鼓点与鲜活人声里重拾轻快'
    };
  }
  if (hour < 18) {
    return {
      dateLabel,
      moodTag: '午后漫游',
      title: '探索新声',
      subtitle:
        healthyLogin && likedCount > 0
          ? `顺着耳畔的风向，从 ${likedCount} 首心头好滑向下一段惊喜旋律`
          : '顺着耳畔的风向，在流动的声波里偶遇下一首单曲循环'
    };
  }
  return {
    dateLabel,
    moodTag: '晚风节拍',
    title: '探索新声',
    subtitle:
      healthyLogin && likedCount > 0
        ? `霓虹初上，让 ${likedCount} 首熟悉旋律与正在升温的新歌接管今晚耳畔`
        : '霓虹初上，让鲜活的旋律与律动接管今晚的自由时刻'
  };
}

const MOOD_FILTERS = {
  netease: [
    { label: '民谣', query: '华语民谣' },
    { label: '独立', query: '独立摇滚' },
    { label: 'R&B', query: 'R&B 灵魂' },
    { label: '器乐', query: '后摇 纯音乐' },
    { label: '经典', query: '华语经典' },
    { label: 'ACG', query: '日语 ACG' }
  ],
  qq: [
    { label: '流行', query: '华语流行' },
    { label: 'K-Pop', query: 'K-Pop 韩流' },
    { label: '说唱', query: '说唱 Hip-Hop' },
    { label: '国风', query: '国风 流行' },
    { label: '纯音', query: '学习 轻音乐' },
    { label: '电子', query: '电子 游戏' }
  ]
} as const;

export function HomeView() {
  const morph = useUiStore((s) => s.morphArtwork);
  const setMorphArtwork = useUiStore((s) => s.setMorphArtwork);
  const provider = useUiStore((s) => s.activeProvider);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  const authStatus = useAuthStore((s) => s.statuses[provider]);
  const loggedIn = authStatus.loggedIn;
  const healthyLogin = authStatus.loggedIn && !authStatus.expired;
  const likedCount = useLibraryStore((s) => s.likedIdSets[provider].size);
  const meta = PROVIDER_META[provider];
  const hasDaily = hasProviderCapability(provider, 'discover.daily');
  const hasFm = hasProviderCapability(provider, 'discover.personalFm');
  const hasCloud = hasProviderCapability(provider, 'discover.cloudDisk');

  const homeDiscover = useLibraryStore(
    (s) =>
      s.homePreviewByProvider[provider] ??
      s.homeDiscoverByProvider[provider] ??
      (s.homeProvider === provider ? (s.homePreview ?? s.homeDiscover) : null)
  );
  const sourceTracks =
    useLibraryStore(
      (s) =>
        (s.homeDiscoverByProvider[provider] ?? (s.homeProvider === provider ? s.homeDiscover : null))
          ?.dailyTracks
    ) ?? EMPTY_TRACKS;
  const loadingHome = useLibraryStore(
    (s) => s.loadingHomeByProvider[provider] || (s.homeProvider === provider && s.loadingHome)
  );
  const toplists = useLibraryStore((s) =>
    s.toplistsByProvider[provider].length > 0
      ? s.toplistsByProvider[provider]
      : s.toplistProvider === provider
        ? s.toplists
        : s.toplistsByProvider[provider]
  );

  const fetchHomeDiscover = useLibraryStore((s) => s.fetchHomeDiscover);
  const fetchToplists = useLibraryStore((s) => s.fetchToplists);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);
  const openLikedPlaylist = useLibraryStore((s) => s.openLikedPlaylist);
  const playPlaylistDirect = useLibraryStore((s) => s.playPlaylistDirect);
  const executeSearch = useLibraryStore((s) => s.executeSearch);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const togglePlay = usePlayerStore((s) => s.togglePlay);

  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const syncDate = () => {
      if (document.hidden) return;
      setNowTick(Date.now());
    };
    const timer = window.setInterval(syncDate, 60_000);
    window.addEventListener('focus', syncDate);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', syncDate);
    };
  }, []);

  const headerCopy = useMemo(
    () => getEditorialHeaderCopy(provider, new Date(nowTick), healthyLogin, likedCount),
    [provider, nowTick, healthyLogin, likedCount]
  );

  useEffect(() => {
    void fetchHomeDiscover(false, provider);
    void fetchToplists(false, provider);
  }, [provider, fetchHomeDiscover, fetchToplists]);

  const dailyTracks = homeDiscover?.dailyTracks ?? EMPTY_TRACKS;
  const heroLead = dailyTracks[0] ?? null;
  const heroQueue = useMemo(() => dailyTracks.slice(0, 3), [dailyTracks]);
  const gridTracks = useMemo(() => dailyTracks.slice(3, 12), [dailyTracks]);
  const featuredCharts = useMemo(() => {
    const withPreviews = toplists.filter((item) => item.previewTracks.length > 0);
    return (withPreviews.length > 0 ? withPreviews : toplists).slice(0, 3);
  }, [toplists]);

  const heroSubtitle = useMemo(() => {
    const names = Array.from(new Set(dailyTracks.flatMap((t) => t.artists).filter(Boolean))).slice(0, 3);
    if (names.length > 0) return `${names.join('、')} · ${dailyTracks.length} 首`;
    return loggedIn ? '基于近期听歌生成' : '登录解锁个性化推荐';
  }, [dailyTracks, loggedIn]);

  const handlePlayAllDaily = () => {
    if (sourceTracks.length === 0) {
      void fetchHomeDiscover(true, provider);
      return;
    }
    const playable = sourceTracks.filter((t) => t.playable);
    const list = playable.length > 0 ? playable : sourceTracks;
    void playTrack(list[0], list);
  };

  const handleShuffleDaily = () => {
    if (sourceTracks.length === 0) return;
    const playable = sourceTracks.filter((t) => t.playable);
    const list = shuffleCopy(playable.length > 0 ? playable : sourceTracks);
    showToast('已随机播放每日推荐');
    void playTrack(list[0], list);
  };

  const handleSearchMood = (query: string) => {
    setActiveView('search');
    void executeSearch(query, 'playlist', provider);
  };

  const moodItems = MOOD_FILTERS[provider];

  return (
    <div className="h-full overflow-y-auto thin-scroll pb-28">
      <div
        className="qianli-home w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)] pt-2"
        data-home-provider={provider}
      >
        {/* 双平台差异化 Apple Music 编辑感页眉 */}
        <header
          data-home-header={provider}
          className="flex flex-wrap items-end justify-between gap-4 pb-4 mb-6"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="min-w-0 flex-1">
            <div
              className="mb-1.5 flex flex-wrap items-center gap-2 text-[11.5px] font-medium"
              style={{ color: 'var(--text-muted)' }}
            >
              <span className="qianli-home-jewel-dot" aria-hidden="true" />
              <span className="tabular-nums">{headerCopy.dateLabel}</span>
              <span
                className="w-px h-3 shrink-0"
                style={{ background: 'var(--divider)' }}
                aria-hidden="true"
              />
              <span style={{ color: 'var(--text-secondary)' }}>{headerCopy.moodTag}</span>
            </div>

            <h1
              className="am-display-title text-[28px] xl:text-[30px] font-bold tracking-[-0.032em] leading-[1.15]"
              style={{ color: 'var(--text-primary)' }}
            >
              {headerCopy.title}
            </h1>

            <p
              className="mt-1.5 text-[12.5px] xl:text-[13px] truncate"
              style={{ color: 'var(--text-secondary)' }}
            >
              {headerCopy.subtitle}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              className="inline-flex items-center gap-0.5 p-[3px] rounded-full shrink-0"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--border-subtle)'
              }}
            >
              <button
                type="button"
                onClick={() => void openLikedPlaylist(provider)}
                className="qianli-press qianli-ripple h-[28px] px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover cursor-pointer whitespace-nowrap"
                style={{ color: 'var(--text-primary)' }}
              >
                <Heart
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: 'var(--home-jewel)' }}
                  aria-hidden="true"
                />
                <span>{provider === 'netease' ? '红心私藏' : '心动收藏'}</span>
              </button>

              <span
                className="w-px h-3.5 shrink-0"
                style={{ background: 'var(--divider)' }}
                aria-hidden="true"
              />

              {provider === 'netease' && hasCloud ? (
                <button
                  type="button"
                  onClick={() => setActiveView('cloud', undefined, undefined, { navType: 'nav-forward' })}
                  className="qianli-press qianli-ripple h-[28px] px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover cursor-pointer whitespace-nowrap"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <Cloud className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>私人云盘</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveView('toplist', undefined, undefined, { navType: 'nav-forward' })}
                  className="qianli-press qianli-ripple h-[28px] px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover cursor-pointer whitespace-nowrap"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <Trophy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>热歌榜单</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => void fetchHomeDiscover('next', provider)}
              disabled={loadingHome}
              aria-label="换一批"
              className="qianli-press qianli-ripple h-[34px] px-3.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-45 cursor-pointer shrink-0 whitespace-nowrap"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)'
              }}
            >
              {loadingHome ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>换一批</span>
            </button>
          </div>
        </header>

        {/* 首屏 Bento：每日推荐主卡 + 电台入口卡 */}
        <div className={`grid gap-4 mb-8 ${hasFm ? 'grid-cols-1 md:grid-cols-[minmax(0,1.5fr)_minmax(200px,0.72fr)]' : 'grid-cols-1'}`}>
          {hasDaily && (
            <section
              className="rounded-[18px] p-5 flex flex-col xl:flex-row xl:items-center gap-5 min-w-0"
              style={{
                background: 'var(--home-hero-bg)',
                border: '1px solid var(--home-hero-border)'
              }}
            >
              <div className="flex items-center gap-4 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={handlePlayAllDaily}
                  aria-label="播放每日推荐"
                  className="qianli-press am-artwork-ring relative w-[88px] h-[88px] xl:w-[92px] xl:h-[92px] rounded-[14px] overflow-hidden shrink-0 cursor-pointer"
                  style={{ background: 'var(--surface-2)' }}
                >
                  <TrackArtwork
                    src={heroLead?.coverUrl}
                    alt={heroLead?.title ?? '每日推荐'}
                    iconClassName="w-7 h-7 opacity-40"
                    lazy={false}
                  />
                </button>

                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    data-btn="ghost"
                    onClick={() => setActiveView('daily', undefined, undefined, { navType: 'nav-forward' })}
                    className="block text-left cursor-pointer hover:opacity-80"
                  >
                    <h2
                      className="text-[21px] xl:text-[22px] font-bold tracking-[-0.025em] leading-tight whitespace-nowrap"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      每日推荐
                    </h2>
                  </button>
                  <p className="text-[12.5px] mt-1 truncate" style={{ color: 'var(--text-secondary)' }}>
                    {heroSubtitle}
                  </p>
                  <div className="flex items-center gap-2 mt-3.5 flex-wrap">
                    <button
                      type="button"
                      onClick={handlePlayAllDaily}
                      data-btn="primary"
                      className="home-cta-brand qianli-ripple h-8 px-4 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <PlayIcon size={14} />
                      <span>播放</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleShuffleDaily}
                      disabled={sourceTracks.length === 0}
                      className="qianli-press qianli-ripple h-8 px-3.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 acrylic-hover disabled:opacity-40 cursor-pointer"
                      style={{
                        background: 'var(--surface-2)',
                        border: '1px solid var(--divider)',
                        color: 'var(--text-primary)'
                      }}
                    >
                      <ShuffleIcon size={14} />
                      <span>随机</span>
                    </button>
                  </div>
                </div>
              </div>

              {heroQueue.length > 0 && (
                <div className="hidden xl:flex flex-col gap-1 w-[240px] shrink-0 pl-4 border-l" style={{ borderColor: 'var(--divider)' }}>
                  {heroQueue.map((track) => {
                    const isCurrent = currentTrackUid === track.uid;
                    return (
                      <button
                        key={track.uid}
                        type="button"
                        onClick={() => (isCurrent ? togglePlay() : void playTrack(track, sourceTracks))}
                        className="qianli-press-row flex items-center gap-2.5 p-1.5 rounded-[10px] text-left min-w-0 cursor-pointer acrylic-hover"
                        style={{ background: isCurrent ? 'var(--surface-2)' : 'transparent' }}
                      >
                        <div className="w-9 h-9 rounded-[7px] overflow-hidden shrink-0">
                          <TrackArtwork src={track.coverUrl} alt={track.title} iconClassName="w-4 h-4 opacity-40" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                            {track.title}
                          </div>
                          <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                            {track.artists.join(' / ') || '未知歌手'}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {hasFm && (
            <section
              className="rounded-[18px] p-5 flex flex-col justify-between gap-4 min-w-0"
              style={{
                background: 'var(--home-hero-bg)',
                border: '1px solid var(--home-hero-border)'
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    <span className="qianli-home-jewel-dot" aria-hidden="true" />
                    <span>{provider === 'qq' ? '雷达' : '电台'}</span>
                  </div>
                  <h2
                    className="text-[20px] font-bold tracking-[-0.025em] leading-tight"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {provider === 'qq' ? '私人雷达' : '私人 FM'}
                  </h2>
                </div>
                <div
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
                  style={{ background: 'var(--surface-2)', color: 'var(--home-jewel)' }}
                >
                  <Radio className="w-[18px] h-[18px]" />
                </div>
              </div>

              <button
                type="button"
                onClick={() => setActiveView('fm', undefined, undefined, { navType: 'nav-forward' })}
                className="qianli-press qianli-ripple w-full h-9 px-3.5 rounded-full flex items-center justify-between text-[12.5px] font-medium acrylic-hover cursor-pointer"
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--divider)',
                  color: 'var(--text-primary)'
                }}
              >
                <span className="inline-flex items-center gap-2">
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>开始收听</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 opacity-65" />
              </button>
            </section>
          )}
        </div>

        {/* 推荐歌单 */}
        <PlaylistShelf
          title="为你推荐"
          items={homeDiscover?.recommendPlaylists ?? []}
          collapsed={sidebarCollapsed}
          loading={loadingHome}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 单曲列表（两列 hairline，紧凑清晰） */}
        {hasDaily && gridTracks.length > 0 && (
          <section className="mb-8">
            <div className="flex items-center justify-between mb-3">
              <h2
                className="text-[18px] font-semibold tracking-[-0.02em]"
                style={{ color: 'var(--text-primary)' }}
              >
                精选单曲
              </h2>
              <button
                type="button"
                onClick={() => setActiveView('daily', undefined, undefined, { navType: 'nav-forward' })}
                className="qianli-press inline-flex items-center gap-0.5 text-[12px] font-medium cursor-pointer hover:opacity-80"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span>全部</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6">
              {gridTracks.map((track) => {
                const isCurrent = currentTrackUid === track.uid;
                return (
                  <button
                    key={track.uid}
                    type="button"
                    data-btn="row"
                    onClick={() => (isCurrent ? togglePlay() : void playTrack(track, sourceTracks))}
                    className="qianli-press-row flex items-center gap-3 px-2 py-2 text-left min-w-0 cursor-pointer hover:bg-[var(--surface-1)] rounded-[8px]"
                    style={{
                      background: isCurrent ? 'var(--surface-2)' : 'transparent',
                      borderBottom: '1px solid var(--divider)'
                    }}
                  >
                    <div className="am-artwork-ring w-10 h-10 rounded-[8px] overflow-hidden shrink-0">
                      <TrackArtwork src={track.coverUrl} alt={track.title} iconClassName="w-4 h-4 opacity-40" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-[13px] truncate ${isCurrent ? 'font-semibold' : 'font-medium'}`}
                        style={{ color: isCurrent && isPlaying ? 'var(--home-jewel)' : 'var(--text-primary)' }}
                      >
                        {track.title}
                      </div>
                      <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {track.artists.join(' / ') || '未知歌手'}
                      </div>
                    </div>
                    <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {formatDuration(track.durationMs)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 榜单速览 */}
        {featuredCharts.length > 0 && (
          <section className="mb-8">
            <div className="flex items-center justify-between mb-3.5">
              <h2
                className="text-[18px] font-semibold tracking-[-0.02em]"
                style={{ color: 'var(--text-primary)' }}
              >
                榜单
              </h2>
              <button
                type="button"
                onClick={() => setActiveView('toplist', undefined, undefined, { navType: 'nav-forward' })}
                className="qianli-press inline-flex items-center gap-0.5 text-[12px] font-medium cursor-pointer hover:opacity-80"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span>全部</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
              {featuredCharts.map((item, idx) => {
                const pl = item.playlist;
                const slot = `chart-${provider}-${idx}`;
                return (
                  <article
                    key={pl.uid}
                    onClick={() => {
                      setMorphArtwork({ uid: pl.uid, slot });
                      void selectPlaylist(pl);
                    }}
                    className="group p-3.5 rounded-[14px] flex items-center gap-3.5 cursor-pointer acrylic-hover min-w-0"
                    style={{
                      background: 'var(--home-hero-bg)',
                      border: '1px solid var(--home-hero-border)'
                    }}
                  >
                    <div
                      className="am-artwork-ring relative w-[68px] h-[68px] rounded-[10px] overflow-hidden shrink-0"
                      style={{ background: 'var(--surface-2)' }}
                    >
                      <ViewTransition name={artworkName(morph, pl.uid, slot)} default="none" share="glaze-art-morph">
                        <div className="w-full h-full overflow-hidden">
                          <TrackArtwork src={pl.coverUrl} alt={pl.name} fallback="disc" iconClassName="w-6 h-6 opacity-35" />
                        </div>
                      </ViewTransition>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void playPlaylistDirect(pl);
                        }}
                        aria-label={`播放 ${pl.name}`}
                        data-btn="icon"
                        className="qianli-card-fab qianli-ripple absolute bottom-1 right-1 w-6 h-6 rounded-full flex items-center justify-center shadow-md cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current ml-0.5" />
                      </button>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <h3 className="text-[13.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {pl.name}
                      </h3>
                      {item.previewTracks.slice(0, 3).map((pt, i) => (
                        <div key={`${pl.uid}-${i}`} className="text-[11.5px] truncate flex items-center gap-1.5">
                          <span
                            className="text-[10.5px] font-semibold tabular-nums w-3 shrink-0"
                            style={{ color: i === 0 ? 'var(--home-jewel)' : 'var(--text-muted)' }}
                          >
                            {i + 1}
                          </span>
                          <span className="truncate" style={{ color: 'var(--text-primary)' }}>{pt.first}</span>
                          {pt.second && (
                            <span className="truncate text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                              {pt.second}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* 更多歌单 */}
        <PlaylistShelf
          title="精选歌单"
          items={homeDiscover?.curatedPlaylists ?? []}
          collapsed={sidebarCollapsed}
          loading={loadingHome}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 简洁流派标签条（取代装饰性花哨卡片） */}
        <section className="mb-8">
          <h2
            className="text-[18px] font-semibold tracking-[-0.02em] mb-3"
            style={{ color: 'var(--text-primary)' }}
          >
            分类
          </h2>
          <div className="flex flex-wrap gap-2">
            {moodItems.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => handleSearchMood(item.query)}
                className="qianli-press qianli-ripple h-9 px-4 rounded-full text-[13px] font-medium acrylic-hover cursor-pointer"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)',
                  color: 'var(--text-primary)'
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </section>

        {/* 未登录轻提示 */}
        {!loggedIn && (
          <section
            className="mb-4 px-5 py-3.5 rounded-[14px] flex items-center justify-between gap-4"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--divider)'
            }}
          >
            <span className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
              登录{meta.shortName}，同步个人歌单
            </span>
            <button
              type="button"
              onClick={() => openAuthModal(provider)}
              className="home-cta-brand qianli-press qianli-ripple h-8 px-4 rounded-full text-[12px] font-semibold cursor-pointer shrink-0"
            >
              登录
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
