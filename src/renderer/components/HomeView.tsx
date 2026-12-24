import { useDisplayedEntry } from './NavigationPage';
import { artworkName, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { hasProviderCapability, PROVIDER_META } from '@shared/providers';
import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  Heart,
  Loader2,
  Music2,
  Play,
  Radio,
  RefreshCw,
  Sparkles
} from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import type { UnifiedPlaylist, UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

const HOME_MOOD_CARDS = [
  {
    title: '深夜 R&B',
    subtitle: '微醺节奏 · 灵魂律动',
    query: 'R&B 灵魂',
    gradient: 'linear-gradient(135deg, #4338ca 0%, #6d28d9 52%, #a855f7 100%)'
  },
  {
    title: '华语精选',
    subtitle: '动人旋律 · 热播金曲',
    query: '华语流行',
    gradient: 'linear-gradient(135deg, #0284c7 0%, #0ea5e9 55%, #38bdf8 100%)'
  },
  {
    title: '欧美流行',
    subtitle: '全球榜单 · 潮流热单',
    query: '欧美流行',
    gradient: 'linear-gradient(135deg, #e11d48 0%, #f43f5e 52%, #fb7185 100%)'
  },
  {
    title: '日系 ACG',
    subtitle: '动漫原声 · 都市流行',
    query: '日语 ACG',
    gradient: 'linear-gradient(135deg, #0f766e 0%, #14b8a6 55%, #2dd4bf 100%)'
  },
  {
    title: '专注轻音乐',
    subtitle: '学习工作 · 舒缓纯音',
    query: '轻音乐 专注',
    gradient: 'linear-gradient(135deg, #1d4ed8 0%, #2563eb 52%, #60a5fa 100%)'
  },
  {
    title: '电子氛围',
    subtitle: '合成器 · 夜间漫游',
    query: '电子 氛围',
    gradient: 'linear-gradient(135deg, #b45309 0%, #ea580c 52%, #fb923c 100%)'
  }
] as const;

function getHomeHeading(timestamp: number) {
  const now = new Date(timestamp);
  const hour = now.getHours();
  const [period, eyebrowEn, eyebrowZh] =
    hour < 6
      ? ['深夜', 'LATE NIGHT', '深夜静听']
      : hour < 11
        ? ['早上', 'MORNING', '晨间唤醒']
        : hour < 14
          ? ['午间', 'MIDDAY', '午间片刻']
          : hour < 18
            ? ['下午', 'AFTERNOON', '午后漫游']
            : ['今晚', 'EVENING', '今夜精选'];
  return {
    month: String(now.getMonth() + 1).padStart(2, '0'),
    day: String(now.getDate()).padStart(2, '0'),
    eyebrowEn,
    eyebrowZh,
    title: period + '想听什么？'
  };
}

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿`;
  if (count >= 10_000) return `${(count / 10_000).toFixed(count >= 1_000_000 ? 0 : 1)}万`;
  return String(count);
}

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Keep the originating page available for the reverse artwork transition.
const shelfPages = new WeakMap<ReturnType<typeof useDisplayedEntry>, Map<string, number>>();

interface PlaylistShelfProps {
  title: string;
  subtitle?: string;
  items: UnifiedPlaylist[];
  collapsed: boolean;
  loading?: boolean;
  brokenCovers: Record<string, boolean>;
  onMarkBroken: (uid: string) => void;
  onOpenPlaylist: (pl: UnifiedPlaylist) => void;
  onPlayPlaylist: (pl: UnifiedPlaylist) => void;
}

function PlaylistShelf({
  title,
  subtitle,
  items,
  collapsed,
  loading,
  brokenCovers,
  onMarkBroken,
  onOpenPlaylist,
  onPlayPlaylist
}: PlaylistShelfProps) {
  const morph = useUiStore((s) => s.morphArtwork);
  const setMorphArtwork = useUiStore((s) => s.setMorphArtwork);
  const columns = collapsed ? 6 : 5;
  const pageSize = columns;
  const entry = useDisplayedEntry();
  const [page, setPage] = useState(() => shelfPages.get(entry)?.get(title) ?? 0);
  const [direction, setDirection] = useState<'next' | 'prev'>();
  const maxPage = Math.max(0, Math.ceil(items.length / pageSize) - 1);
  const safePage = Math.min(page, maxPage);
  const changePage = (step: -1 | 1) => {
    const next = safePage + step;
    const pages = shelfPages.get(entry) ?? new Map<string, number>();
    pages.set(title, next);
    shelfPages.set(entry, pages);
    setDirection(step > 0 ? 'next' : 'prev');
    setPage(next);
  };
  const visibleItems = items.slice(safePage * pageSize, safePage * pageSize + pageSize);

  return (
    <section className="mb-6 xl:mb-8">
      <div className="flex items-center justify-between mb-3 xl:mb-3.5">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h2
            className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            {title}
          </h2>
          {subtitle && (
            <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              {subtitle}
            </span>
          )}
        </div>

        {items.length > pageSize && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => changePage(-1)}
              disabled={safePage === 0}
              aria-label={`上一组${title}`}
              className="qianli-press-icon qianli-ripple w-6 h-6 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-30 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => changePage(1)}
              disabled={safePage >= maxPage}
              aria-label={`下一组${title}`}
              className="qianli-press-icon qianli-ripple w-6 h-6 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-30 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {loading && items.length === 0 ? (
        <div
          className="grid gap-3.5 xl:gap-4"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: pageSize }).map((_, idx) => (
            <div key={idx} className="space-y-2 glaze-skeleton">
              <div
                className="aspect-square rounded-[10px]"
                style={{ background: 'var(--surface-1)' }}
              />
              <div
                className="h-3 w-4/5 rounded-md"
                style={{ background: 'var(--surface-1)' }}
              />
            </div>
          ))}
        </div>
      ) : (
        <div
          className="grid gap-3.5 xl:gap-4"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {visibleItems.map((pl, idx) => {
            const slot = `home-${title}-${safePage}-${idx}`;
            const showImg = Boolean(pl.coverUrl) && !brokenCovers[pl.uid];
            const playText = formatPlayCount(pl.playCount);
            const badgeText = playText || (pl.trackCount > 0 ? `${pl.trackCount}首` : '');

            return (
              <div
                key={pl.uid}
                className={`qianli-card-lift group cursor-pointer min-w-0 ${direction ? 'glaze-shelf-enter-' + direction : 'glaze-reveal'}`}
                style={{ animationDelay: `${Math.min(idx * 22, 110)}ms` }}
                onClick={() => {
                  setMorphArtwork({ uid: pl.uid, slot });
                  onOpenPlaylist(pl);
                }}
              >
                <div
                  className="am-artwork-ring relative aspect-square rounded-[10px] overflow-hidden mb-2 flex items-center justify-center"
                  style={{
                    background: 'var(--surface-2)'
                  }}
                >
                  {showImg ? (
                    <ViewTransition name={artworkName(morph, pl.uid, slot)} default="none" share="glaze-art-morph">
                      <img
                        src={pl.coverUrl}
                        alt={pl.name}
                        loading="lazy"
                        onError={() => onMarkBroken(pl.uid)}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                      />
                    </ViewTransition>
                  ) : pl.isLiked ? (
                    <Heart
                      className="w-9 h-9 fill-current"
                      style={{ color: 'var(--heart-red)' }}
                    />
                  ) : (
                    <Disc3 className="w-9 h-9 opacity-35" style={{ color: 'var(--text-secondary)' }} />
                  )}

                  {/* 右上角热度磨砂徽标 */}
                  {badgeText && (
                    <span className="absolute top-2 right-2 px-1.5 py-[2px] rounded-full text-[9.5px] font-semibold text-white bg-black/42 backdrop-blur-md flex items-center gap-1 tabular-nums">
                      {badgeText}
                    </span>
                  )}

                  {/* 右下角 Apple Music 风格磨砂悬浮播放钮（悬停切为苹果红） */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayPlaylist(pl);
                    }}
                    title={`立即播放 ${pl.name}`}
                    aria-label={`立即播放 ${pl.name}`}
                    data-ripple="accent"
                    className="qianli-card-fab qianli-ripple absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full flex items-center justify-center shadow-lg cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  </button>
                </div>

                <div
                  className="text-[12.5px] xl:text-[13px] font-medium leading-[1.35] tracking-[-0.006em] line-clamp-2"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {pl.name}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

const EMPTY_TRACKS: UnifiedTrack[] = [];

export function HomeView() {
  const morph = useUiStore((s) => s.morphArtwork);
  const setMorphArtwork = useUiStore((s) => s.setMorphArtwork);
  const provider = useUiStore((s) => s.activeProvider);
  const isQq = provider === 'qq';
  const meta = PROVIDER_META[provider];
  const daily = hasProviderCapability(provider, 'discover.daily');
  const fm = hasProviderCapability(provider, 'discover.personalFm');
  const statuses = useAuthStore((s) => s.statuses);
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
  const fetchHomeDiscover = useLibraryStore((s) => s.fetchHomeDiscover);
  const toplists = useLibraryStore((s) =>
    s.toplistsByProvider[provider].length > 0
      ? s.toplistsByProvider[provider]
      : s.toplistProvider === provider
        ? s.toplists
        : s.toplistsByProvider[provider]
  );
  const fetchToplists = useLibraryStore((s) => s.fetchToplists);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);
  const playPlaylistDirect = useLibraryStore((s) => s.playPlaylistDirect);
  const executeSearch = useLibraryStore((s) => s.executeSearch);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);

  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const ambientColors = useUiStore((s) => s.ambientColors);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});
  const markBroken = (uid: string) => {
    setBrokenCovers((prev) => (prev[uid] ? prev : { ...prev, [uid]: true }));
  };

  const [clockTick, setClockTick] = useState(() => Date.now());
  useEffect(() => {
    const syncClock = () => setClockTick(Date.now());
    const timer = window.setInterval(syncClock, 60_000);
    window.addEventListener('focus', syncClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', syncClock);
    };
  }, []);

  useEffect(() => {
    void fetchHomeDiscover(false, provider);
    void fetchToplists(false, provider);
  }, [provider, fetchHomeDiscover, fetchToplists]);

  const dateParts = useMemo(() => getHomeHeading(clockTick), [clockTick]);

  const dailyTracks = homeDiscover?.dailyTracks ?? [];
  const heroPreviewTracks = dailyTracks.slice(0, 3);
  const featuredDailyTracks = useMemo(() => dailyTracks.slice(3, 12), [dailyTracks]);
  const featuredCharts = useMemo(() => {
    const official = toplists.filter((item) => item.previewTracks.length > 0);
    return (official.length > 0 ? official : toplists).slice(0, 4);
  }, [toplists]);
  const heroFrontTrack = dailyTracks[0] ?? null;
  const heroBackTrack = dailyTracks[1] ?? dailyTracks[0] ?? null;

  const handleOpenMood = (query: string) => {
    setActiveView('search');
    void executeSearch(query, 'playlist', provider);
  };

  const heroArtistsSubtitle = useMemo(() => {
    const artists = Array.from(
      new Set(dailyTracks.flatMap((t) => t.artists).filter(Boolean))
    ).slice(0, 3);
    if (artists.length > 0) {
      return `${artists.join(' · ')} 等 ${dailyTracks.length} 首`;
    }
    return statuses[provider].loggedIn
      ? `根据你的${meta.shortName}听歌偏好实时生成`
      : `连接${meta.name}即可解锁专属每日推荐`;
  }, [dailyTracks, statuses[provider].loggedIn, meta]);

  const handlePlayDailyAll = () => {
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
    showToast('已随机混排 · 每日推荐');
    void playTrack(list[0], list);
  };

  return (
    <div className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)] pt-1">
        {/* 日期与时段标题 */}
        <div
          className="flex items-end justify-between gap-4 pb-3.5 mb-5 xl:mb-6"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="min-w-0">
            <div
              className="text-[11px] font-semibold tracking-[0.12em] uppercase mb-1.5 flex items-center gap-1.5"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>{dateParts.eyebrowEn}</span>
              <span className="opacity-45">·</span>
              <span className="tracking-[0.06em]">{dateParts.eyebrowZh}</span>
            </div>
            <h1
              className="am-display-title text-[26px] xl:text-[30px] font-bold leading-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {dateParts.title}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => void fetchHomeDiscover('next', provider)}
            disabled={loadingHome}
            title="刷新推荐内容"
            className="qianli-press qianli-ripple h-8 px-3 rounded-[9px] text-[12px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-50 cursor-pointer shrink-0"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--divider)',
              color: 'var(--text-secondary)'
            }}
          >
            {loadingHome ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{loadingHome ? '更新中' : '换一批'}</span>
          </button>
        </div>

        {/* 首屏双栏 Bento：每日推荐 + 私人 FM */}
        <div className={`grid grid-cols-1 gap-4 mb-6 xl:mb-8 ${daily && fm ? 'lg:grid-cols-[minmax(0,1fr)_248px] xl:grid-cols-[minmax(0,1fr)_276px]' : ''}`}>
          {daily && <section
            className="relative rounded-[16px] xl:rounded-[18px] px-5 py-4 xl:px-6 xl:py-5 overflow-hidden backdrop-blur-xl flex flex-col justify-center"
            style={{
              background: 'var(--hero-card-bg)',
              border: '1px solid var(--hero-card-border)',
              boxShadow: 'var(--hero-shadow)'
            }}
          >
            {/* 封面氛围微光底衬 */}
            <div
              className="pointer-events-none absolute -right-12 -top-14 w-64 h-64 rounded-full blur-[78px] opacity-20 transition-colors duration-1000"
              style={{ background: ambientColors[0] }}
              aria-hidden="true"
            />

          <div className="relative z-10 flex items-center justify-between gap-4 xl:gap-5">
            {/* 左区：标题与主操作钮 */}
            <div className="w-[196px] xl:w-[210px] shrink-0">
              <div
                className="inline-flex items-center gap-1.5 text-[10.5px] xl:text-[11px] font-medium mb-0.5 xl:mb-1"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Sparkles className="w-3 h-3" />
                <span>
                  {homeDiscover?.dailyIsPersonalized
                    ? `${meta.shortName} · 今日 ${dailyTracks.length} 首专属`
                    : `${meta.shortName} · 今日精选新歌`}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setActiveView('daily', undefined, undefined, { navType: 'nav-forward' })}
                className="block text-left group cursor-pointer"
              >
                <h2
                  className="text-[20px] xl:text-[22px] font-bold tracking-tight leading-snug group-hover:opacity-85 transition-opacity"
                  style={{ color: 'var(--text-primary)' }}
                >
                  每日推荐
                </h2>
              </button>

              <p
                className="text-[11.5px] xl:text-[12px] mt-0.5 mb-2.5 xl:mb-3.5 truncate"
                style={{ color: 'var(--text-secondary)' }}
              >
                {heroArtistsSubtitle}
              </p>

              <div className="daily-actions" role="group" aria-label="每日推荐操作">
                <button
                  type="button"
                  onClick={handlePlayDailyAll}
                  disabled={loadingHome && dailyTracks.length === 0}
                  aria-label="播放每日推荐"
                  title="播放每日推荐"
                  data-ripple="accent"
                  className="am-btn-primary qianli-ripple"
                >
                  <PlayIcon size={16} />
                  <span>播放</span>
                </button>
                <button
                  type="button"
                  onClick={handleShuffleDaily}
                  disabled={dailyTracks.length === 0}
                  aria-label="随机播放每日推荐"
                  title="随机播放每日推荐"
                  className="am-btn-secondary qianli-ripple"
                >
                  <ShuffleIcon size={16} />
                  <span>随机</span>
                </button>
              </div>
            </div>

            {/* 中区：前 3 首精选曲目快捷播放（歌名与歌手紧邻展示，消除中间空隙） */}
            <div className="flex-1 min-w-0 hidden md:flex flex-col gap-0.5 xl:gap-1 pl-2 xl:pl-3">
              {loadingHome && heroPreviewTracks.length === 0 ? (
                <div className="space-y-2 py-1.5">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="h-5 rounded-lg glaze-skeleton"
                      style={{
                        width: `${76 - idx * 10}%`,
                        background: 'var(--surface-1)'
                      }}
                    />
                  ))}
                </div>
              ) : heroPreviewTracks.length > 0 ? (
                heroPreviewTracks.map((track, idx) => {
                  const isCurrent = currentTrackUid === track.uid;
                  return (
                    <button
                      key={track.uid}
                      type="button"
                      data-current={isCurrent ? 'true' : 'false'}
                      onClick={() => void playTrack(track, sourceTracks)}
                      className="qianli-press-row qianli-ripple group flex items-center gap-2 px-2.5 py-1 xl:py-1.5 rounded-xl text-left cursor-pointer min-w-0"
                    >
                      <span
                        className="text-[11px] font-bold tabular-nums w-5 shrink-0"
                        style={{
                          color: isCurrent ? 'var(--am-accent-text)' : 'var(--text-muted)'
                        }}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span
                        className={`text-[12.5px] xl:text-[13px] truncate max-w-[62%] ${
                          idx === 0 || isCurrent ? 'font-semibold' : 'font-medium'
                        }`}
                        style={{
                          color: isCurrent
                            ? 'var(--am-accent-text)'
                            : idx === 2
                              ? 'var(--text-secondary)'
                              : 'var(--text-primary)'
                        }}
                      >
                        {track.title}
                      </span>
                      <span
                        className="text-[11.5px] truncate shrink min-w-0"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        - {track.artists.join(' / ') || '未知歌手'}
                      </span>
                      {isCurrent && isPlaying && (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            usePlayerStore.getState().togglePlay();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              usePlayerStore.getState().togglePlay();
                            }
                          }}
                          title="暂停"
                          aria-label={`暂停 ${track.title}`}
                          className="ml-auto w-5 h-5 rounded-[5px] flex items-center justify-center shrink-0 cursor-pointer"
                          style={{ color: 'var(--am-accent)' }}
                        >
                          <span className="flex items-end gap-[2px] h-3" aria-hidden="true">
                            <span className="w-[2px] h-3 rounded-full bg-current eq-bar-1" />
                            <span className="w-[2px] h-3 rounded-full bg-current eq-bar-2" />
                            <span className="w-[2px] h-3 rounded-full bg-current eq-bar-3" />
                          </span>
                        </span>
                      )}
                    </button>
                  );
                })
              ) : (
                <div className="text-[12px] py-2.5" style={{ color: 'var(--text-muted)' }}>
                  暂无日推曲目，点击右上角「换一批」重试
                </div>
              )}
            </div>

            {/* 右区：倾斜错位双封面展示 */}
            <button
              type="button"
              onClick={handlePlayDailyAll}
              title="播放每日推荐"
              className="qianli-press relative w-[118px] h-[94px] xl:w-[132px] xl:h-[108px] shrink-0 flex items-center justify-end pr-1 cursor-pointer group"
            >
              <div
                className="am-artwork-ring w-[68px] h-[68px] xl:w-[78px] xl:h-[78px] rounded-[10px] overflow-hidden absolute left-1 top-1/2 -translate-y-1/2 -rotate-6 transition-transform duration-300 group-hover:-rotate-12 group-hover:-translate-x-1.5 opacity-85 flex items-center justify-center"
                style={{
                  background: 'var(--surface-2)'
                }}
              >
                {heroBackTrack?.coverUrl && !brokenCovers[`hero-b-${heroBackTrack.uid}`] ? (
                  <img
                    src={heroBackTrack.coverUrl}
                    alt={heroBackTrack.title}
                    onError={() => markBroken(`hero-b-${heroBackTrack.uid}`)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Music2 className="w-6 h-6 opacity-40" style={{ color: 'var(--text-muted)' }} />
                )}
              </div>

              <div
                className="am-artwork-hero relative z-10 w-[88px] h-[88px] xl:w-[100px] xl:h-[100px] rounded-[11px] overflow-hidden flex items-center justify-center group-hover:-translate-y-1 transition-transform duration-300 group-hover:scale-[1.03]"
                style={{
                  background: 'var(--surface-2)'
                }}
              >
                {heroFrontTrack?.coverUrl && !brokenCovers[`hero-f-${heroFrontTrack.uid}`] ? (
                  <img
                    src={heroFrontTrack.coverUrl}
                    alt={heroFrontTrack.title}
                    onError={() => markBroken(`hero-f-${heroFrontTrack.uid}`)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Disc3 className="w-8 h-8 opacity-45" style={{ color: 'var(--text-secondary)' }} />
                )}
              </div>
            </button>
          </div>
        </section>}

          {/* 右辅卡：私人 FM 漫游入口 */}
          {fm && <section
            className="relative rounded-[16px] xl:rounded-[18px] p-5 overflow-hidden backdrop-blur-xl flex flex-col justify-between gap-4"
            style={{
              background: 'var(--hero-card-bg)',
              border: '1px solid var(--hero-card-border)',
              boxShadow: 'var(--hero-shadow)'
            }}
          >
            <div
              className="pointer-events-none absolute -right-10 -bottom-10 w-40 h-40 rounded-full blur-[60px] opacity-25"
              style={{ background: 'var(--am-accent)' }}
              aria-hidden="true"
            />
            <div className="relative z-10">
              <div
                className="inline-flex items-center gap-1.5 text-[11px] font-medium mb-1"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>{isQq ? 'QQ · PERSONAL RADAR' : `${meta.shortName} · PERSONAL RADIO`}</span>
              </div>
              <h2
                className="text-[19px] xl:text-[21px] font-bold tracking-tight leading-snug"
                style={{ color: 'var(--text-primary)' }}
              >
                {isQq ? '私人雷达' : '私人 FM'}
              </h2>
              <p
                className="text-[11.5px] xl:text-[12px] mt-1 leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                {isQq
                  ? '匿名也可畅听，顺着好歌持续发现惊喜'
                  : '顺着你的口味持续播放，随时遇见下一首喜欢的歌'}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setActiveView('fm', undefined, undefined, { navType: 'nav-forward' })}
              className="relative z-10 qianli-press qianli-ripple w-full h-9 px-3.5 rounded-[10px] flex items-center justify-between text-[12.5px] font-semibold acrylic-hover cursor-pointer"
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--divider)',
                color: 'var(--text-primary)'
              }}
            >
              <span className="inline-flex items-center gap-2">
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>开启漫游</span>
              </span>
              <ChevronRight className="w-3.5 h-3.5 opacity-70" />
            </button>
          </section>}
        </div>

        {/* 分区一：今日精选单曲（展示日推第 4~12 首，点选即播） */}
        {daily && featuredDailyTracks.length > 0 && (
          <section className="mb-6 xl:mb-8">
            <div className="flex items-center justify-between mb-3 xl:mb-3.5">
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h2
                  className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  今日精选单曲
                </h2>
                <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  为你挑出的好听新歌
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('daily', undefined, undefined, { navType: 'nav-forward' })}
                className="qianli-press inline-flex items-center gap-0.5 text-[12px] font-medium cursor-pointer hover:opacity-80 transition-opacity"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span>全部日推</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {featuredDailyTracks.map((track) => {
                const isCurrent = currentTrackUid === track.uid;
                const showCover = Boolean(track.coverUrl) && !brokenCovers[`pick-${track.uid}`];
                return (
                  <button
                    key={track.uid}
                    type="button"
                    data-current={isCurrent ? 'true' : 'false'}
                    onClick={() => void playTrack(track, sourceTracks)}
                    className="qianli-press-row qianli-ripple group flex items-center gap-3 p-2 rounded-[11px] text-left cursor-pointer min-w-0"
                    style={{
                      background: isCurrent ? 'var(--nav-active-bg)' : 'var(--surface-1)',
                      border: '1px solid var(--divider)'
                    }}
                  >
                    <div
                      className="relative w-11 h-11 rounded-[8px] overflow-hidden shrink-0 flex items-center justify-center"
                      style={{ background: 'var(--surface-2)' }}
                    >
                      {showCover ? (
                        <img
                          src={track.coverUrl}
                          alt={track.title}
                          loading="lazy"
                          onError={() => markBroken(`pick-${track.uid}`)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music2 className="w-4 h-4 opacity-45" style={{ color: 'var(--text-muted)' }} />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[13px] font-semibold truncate"
                        style={{ color: isCurrent ? 'var(--am-accent-text)' : 'var(--text-primary)' }}
                      >
                        {track.title}
                      </div>
                      <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {track.artists.join(' / ') || '未知歌手'}
                      </div>
                    </div>

                    {isCurrent && isPlaying && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          usePlayerStore.getState().togglePlay();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            usePlayerStore.getState().togglePlay();
                          }
                        }}
                        title="暂停"
                        aria-label={`暂停 ${track.title}`}
                        className="w-6 h-6 rounded-[6px] flex items-center justify-center shrink-0 cursor-pointer"
                        style={{ color: 'var(--am-accent)' }}
                      >
                        <span className="flex items-end gap-[2px] h-3" aria-hidden="true">
                          <span className="w-[2px] h-3 rounded-full bg-current eq-bar-1" />
                          <span className="w-[2px] h-3 rounded-full bg-current eq-bar-2" />
                          <span className="w-[2px] h-3 rounded-full bg-current eq-bar-3" />
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 分区二：今日为你推荐 */}
        <PlaylistShelf
          title="今日为你推荐"
          subtitle={statuses[provider].loggedIn ? '为你定制' : '热门口味'}
          items={homeDiscover?.recommendPlaylists ?? []}
          collapsed={sidebarCollapsed}
          loading={loadingHome}
          brokenCovers={brokenCovers}
          onMarkBroken={markBroken}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 分区三：热门榜单精选（2x2 官方榜单预览） */}
        {featuredCharts.length > 0 && (
          <section className="mb-6 xl:mb-8">
            <div className="flex items-center justify-between mb-3 xl:mb-3.5">
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h2
                  className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  热门榜单
                </h2>
                <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {meta.name}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('toplist', undefined, undefined, { navType: 'nav-forward' })}
                className="qianli-press inline-flex items-center gap-0.5 text-[12px] font-medium cursor-pointer hover:opacity-80 transition-opacity"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span>全部榜单</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {featuredCharts.map((item, index) => {
                const slot = `featured-${index}`;
                const pl = item.playlist;
                const showImg = Boolean(pl.coverUrl) && !brokenCovers[`chart-${pl.uid}`];
                return (
                  <div
                    key={pl.uid}
                    onClick={() => {
                      setMorphArtwork({ uid: pl.uid, slot });
                      void selectPlaylist(pl);
                    }}
                    className="qianli-card-lift group p-3 rounded-[14px] flex items-center gap-3.5 cursor-pointer acrylic-hover min-w-0"
                    style={{
                      background: 'var(--surface-1)',
                      border: '1px solid var(--divider)'
                    }}
                  >
                    <div
                      className="am-artwork-ring relative w-[84px] h-[84px] rounded-[10px] overflow-hidden shrink-0 flex items-center justify-center"
                      style={{ background: 'var(--surface-2)' }}
                    >
                      {showImg ? (
                        <ViewTransition name={artworkName(morph, pl.uid, slot)} default="none" share="glaze-art-morph">
                          <img
                            src={pl.coverUrl}
                            alt={pl.name}
                            loading="lazy"
                            onError={() => markBroken(`chart-${pl.uid}`)}
                            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                          />
                        </ViewTransition>
                      ) : (
                        <Disc3 className="w-7 h-7 opacity-35" style={{ color: 'var(--text-secondary)' }} />
                      )}
                      {item.updateFrequency && (
                        <span className="absolute top-1 left-1 px-1.5 py-[1px] rounded text-[9px] font-medium text-white bg-black/45 backdrop-blur-md">
                          {item.updateFrequency}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void playPlaylistDirect(pl);
                        }}
                        title={`立即播放 ${pl.name}`}
                        aria-label={`立即播放 ${pl.name}`}
                        data-ripple="accent"
                        className="qianli-card-fab qianli-ripple absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full flex items-center justify-center shadow-md cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current ml-0.5" />
                      </button>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {pl.name}
                        </h3>
                        {pl.playCount ? (
                          <span className="text-[10.5px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                            {formatPlayCount(pl.playCount)}
                          </span>
                        ) : null}
                      </div>
                      <div className="space-y-0.5">
                        {item.previewTracks.slice(0, 3).map((pt, idx) => (
                          <div
                            key={`${pl.uid}-p-${idx}`}
                            className="text-[11.5px] truncate flex items-center gap-1.5"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <span
                              className="text-[10.5px] font-bold tabular-nums w-3 shrink-0"
                              style={{ color: idx === 0 ? PROVIDER_META[pl.provider].badgeText : 'var(--text-muted)' }}
                            >
                              {idx + 1}
                            </span>
                            <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                              {pt.first}
                            </span>
                            {pt.second && (
                              <span className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                - {pt.second}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 分区四：精选好歌单 */}
        <PlaylistShelf
          title="精选好歌单"
          subtitle="编辑精选"
          items={homeDiscover?.curatedPlaylists ?? []}
          collapsed={sidebarCollapsed}
          loading={loadingHome}
          brokenCovers={brokenCovers}
          onMarkBroken={markBroken}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 分区五：按氛围与场景探索 */}
        <section className="mb-6 xl:mb-8">
          <div className="flex items-baseline gap-2.5 mb-3 xl:mb-3.5">
            <h2
              className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              按氛围探索
            </h2>
            <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              流派与场景歌单
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {HOME_MOOD_CARDS.map((card) => (
              <button
                key={card.title}
                type="button"
                onClick={() => handleOpenMood(card.query)}
                className="qianli-card-lift qianli-ripple group relative h-[78px] rounded-[12px] p-3 overflow-hidden text-left cursor-pointer flex flex-col justify-end"
                style={{ background: card.gradient }}
              >
                <Music2
                  className="pointer-events-none absolute -right-2 -top-2 w-12 h-12 text-white/15 rotate-12 transition-transform duration-300 group-hover:scale-110"
                  aria-hidden="true"
                />
                <div className="relative z-10 text-[13.5px] font-bold text-white leading-tight truncate">
                  {card.title}
                </div>
                <div className="relative z-10 text-[10.5px] text-white/80 mt-0.5 truncate">
                  {card.subtitle}
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* 未登录提示横幅（已登录时歌单已在侧边栏展示，不再重复占位） */}
        {!statuses[provider].loggedIn && (
          <section
            className="mb-7 px-5 py-3.5 rounded-[14px] flex flex-wrap items-center justify-between gap-3"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--divider)'
            }}
          >
            <div className="min-w-0">
              <div className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                连接{meta.shortName}账号，同步个人歌单
              </div>
              <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                登录后自动在左侧边栏同步你的收藏歌单
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openAuthModal(provider)}
                data-ripple="accent"
                className="am-btn-primary qianli-ripple h-8 px-4 rounded-[9px] text-[12px] font-semibold cursor-pointer"
              >
                登录{meta.shortName}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
