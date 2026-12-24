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
  Sparkles,
  Trophy
} from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import { ProviderBrandIcon } from './ProviderBrandIcon';
import type { UnifiedPlaylist, UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

const NETEASE_MOOD_CARDS = [
  { title: '民谣诗意', subtitle: '木吉他与旧故事', query: '华语民谣', amber: false },
  { title: '独立摇滚', subtitle: '失真音墙', query: '独立摇滚', amber: true },
  { title: '酒馆 R&B', subtitle: '微醺律动', query: 'R&B 灵魂', amber: false },
  { title: '后摇纯音', subtitle: '辽阔器乐', query: '后摇 纯音乐', amber: true },
  { title: '华语金曲', subtitle: '黄金年代', query: '华语经典', amber: false },
  { title: 'ACG 幻想', subtitle: '动漫原声', query: '日语 ACG', amber: true }
] as const;

const QQ_QUICK_GENRES = [
  { label: '流行热歌', query: '华语流行' },
  { label: '韩流 K-Pop', query: 'K-Pop 韩流' },
  { label: '新锐说唱', query: '说唱 Hip-Hop' },
  { label: '国风新韵', query: '国风 流行' }
] as const;

const QQ_SCENE_CARDS = [
  { title: '通勤能量', subtitle: '元气节拍', query: '通勤 流行' },
  { title: '健身燃脂', subtitle: '高燃鼓点', query: '健身 运动' },
  { title: 'KTV 必点', subtitle: '合唱金曲', query: 'KTV 经典' },
  { title: '专注自习室', subtitle: '轻盈纯音', query: '学习 轻音乐' },
  { title: '深夜 EMO', subtitle: '氛围慢歌', query: '深夜 情绪' },
  { title: '游戏战歌', subtitle: '燃系电音', query: '电子 游戏' }
] as const;

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function getHomeHeading(timestamp: number) {
  const now = new Date(timestamp);
  const hour = now.getHours();
  const [neteaseHeadline, qqHeadline] =
    hour < 6
      ? ['深夜静下来，听一张耐听的老唱片', '深夜热播，捕捉此刻流行风向']
      : hour < 11
        ? ['晨间漫步，先放一张温柔开场唱片', '早间上线，开启今日潮流歌单']
        : hour < 14
          ? ['午间小憩，用舒缓旋律慢下来', '午间热歌，听见此刻流行风向']
          : hour < 18
            ? ['午后慢下来，挑一张耐听的好唱片', '午后热播，听见此刻流行风向']
            : ['今夜慢下来，选一张陪你的好唱片', '今晚热播，听见此刻流行风向'];
  return {
    month: String(now.getMonth() + 1),
    day: String(now.getDate()).padStart(2, '0'),
    weekday: WEEKDAY_LABELS[now.getDay()],
    neteaseHeadline,
    qqHeadline
  };
}

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿`;
  if (count >= 10_000) return `${(count / 10_000).toFixed(count >= 1_000_000 ? 0 : 1)}万`;
  return String(count);
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return '--:--';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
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
  variant: 'netease' | 'qq';
  featuredLead?: boolean;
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
  variant,
  featuredLead = false,
  loading,
  brokenCovers,
  onMarkBroken,
  onOpenPlaylist,
  onPlayPlaylist
}: PlaylistShelfProps) {
  const morph = useUiStore((s) => s.morphArtwork);
  const setMorphArtwork = useUiStore((s) => s.setMorphArtwork);
  const columns = collapsed ? 6 : 5;
  const isLeadActive = variant === 'netease' && featuredLead && items.length > 0;
  const firstPageSize = isLeadActive ? Math.max(1, columns - 1) : columns;
  const entry = useDisplayedEntry();
  const pageKey = `${variant}:${title}`;
  const [page, setPage] = useState(() => shelfPages.get(entry)?.get(pageKey) ?? 0);
  const [direction, setDirection] = useState<'next' | 'prev'>();
  const restCount = Math.max(0, items.length - firstPageSize);
  const maxPage = items.length <= firstPageSize ? 0 : Math.ceil(restCount / columns);
  const safePage = Math.min(page, maxPage);
  const startIdx = safePage === 0 ? 0 : firstPageSize + (safePage - 1) * columns;
  const pageSize = safePage === 0 ? firstPageSize : columns;
  const visibleItems = items.slice(startIdx, startIdx + pageSize);
  const showLeadCard = isLeadActive && safePage === 0 && visibleItems.length > 0;

  const changePage = (step: -1 | 1) => {
    const next = safePage + step;
    const pages = shelfPages.get(entry) ?? new Map<string, number>();
    pages.set(pageKey, next);
    shelfPages.set(entry, pages);
    setDirection(step > 0 ? 'next' : 'prev');
    setPage(next);
  };

  const renderStandardCard = (pl: UnifiedPlaylist, idx: number, slotPrefix: string) => {
    const slot = `${slotPrefix}-${idx}`;
    const showImg = Boolean(pl.coverUrl) && !brokenCovers[pl.uid];
    const playText = formatPlayCount(pl.playCount);
    const badgeText = playText || (pl.trackCount > 0 ? `${pl.trackCount}首` : '');
    const isNetease = variant === 'netease';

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
        <div className={isNetease ? 'relative mb-2 pr-[6px]' : 'relative mb-2'}>
          {isNetease && <div className="qianli-home-vinyl-peek" aria-hidden="true" />}
          <div
            className={`am-artwork-ring relative z-10 aspect-square ${
              isNetease ? 'rounded-[10px]' : 'rounded-[14px]'
            } overflow-hidden flex items-center justify-center`}
            style={{ background: 'var(--surface-2)' }}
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
              <Heart className="w-9 h-9 fill-current" style={{ color: 'var(--heart-red)' }} />
            ) : (
              <Disc3 className="w-9 h-9 opacity-35" style={{ color: 'var(--text-secondary)' }} />
            )}

            {badgeText && (
              <span className="absolute top-2 right-2 px-1.5 py-[2px] rounded-full text-[10px] font-semibold text-white bg-black/50 backdrop-blur-md flex items-center gap-1 tabular-nums">
                {!isNetease && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: 'var(--home-accent-hi)' }}
                    aria-hidden="true"
                  />
                )}
                <span>{badgeText}</span>
              </span>
            )}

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
        </div>

        <div
          className={`text-[12.5px] xl:text-[13px] ${
            isNetease ? 'font-semibold' : 'font-medium'
          } leading-[1.35] tracking-[-0.006em] line-clamp-2`}
          style={{ color: 'var(--text-primary)' }}
        >
          {pl.name}
        </div>
        {isNetease && pl.copywriter && (
          <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {pl.copywriter}
          </div>
        )}
      </div>
    );
  };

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

        {maxPage > 0 && (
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
          {Array.from({ length: columns }).map((_, idx) => (
            <div key={idx} className="space-y-2 glaze-skeleton">
              <div
                className={`aspect-square ${variant === 'netease' ? 'rounded-[10px]' : 'rounded-[14px]'}`}
                style={{ background: 'var(--surface-1)' }}
              />
              <div className="h-3 w-4/5 rounded-md" style={{ background: 'var(--surface-1)' }} />
            </div>
          ))}
        </div>
      ) : (
        <div
          className="grid gap-3.5 xl:gap-4"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {showLeadCard && (() => {
            const lead = visibleItems[0];
            const slot = `home-${variant}-${title}-${safePage}-0`;
            const showImg = Boolean(lead.coverUrl) && !brokenCovers[lead.uid];
            const playText = formatPlayCount(lead.playCount);
            const metaText = [
              lead.trackCount > 0 ? `${lead.trackCount} 首` : '',
              playText
            ]
              .filter(Boolean)
              .join(' · ');

            return (
              <div
                key={lead.uid}
                data-home-magazine-lead="true"
                onClick={() => {
                  setMorphArtwork({ uid: lead.uid, slot });
                  onOpenPlaylist(lead);
                }}
                className={`col-span-2 qianli-card-lift group rounded-[14px] p-3 xl:p-3.5 flex items-center gap-3 xl:gap-3.5 cursor-pointer min-w-0 ${
                  direction ? 'glaze-shelf-enter-' + direction : 'glaze-reveal'
                }`}
                style={{
                  background: 'var(--home-card-bg)',
                  border: '1px solid var(--home-accent-border)'
                }}
              >
                <div
                  className="am-artwork-ring relative w-[104px] h-[104px] min-[1180px]:w-[126px] min-[1180px]:h-[126px] rounded-[12px] overflow-hidden shrink-0 flex items-center justify-center"
                  style={{ background: 'var(--surface-2)' }}
                >
                  {showImg ? (
                    <ViewTransition name={artworkName(morph, lead.uid, slot)} default="none" share="glaze-art-morph">
                      <img
                        src={lead.coverUrl}
                        alt={lead.name}
                        loading="lazy"
                        onError={() => onMarkBroken(lead.uid)}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                      />
                    </ViewTransition>
                  ) : (
                    <Disc3 className="w-8 h-8 opacity-35" style={{ color: 'var(--text-secondary)' }} />
                  )}
                </div>

                <div className="min-w-0 flex-1 flex flex-col justify-between gap-1.5 self-stretch py-0.5">
                  <div className="min-w-0">
                    <span
                      className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold mb-1.5"
                      style={{
                        background: 'var(--home-accent-soft)',
                        border: '1px solid var(--home-accent-border)',
                        color: 'var(--home-accent-hi)'
                      }}
                    >
                      云村编辑精选
                    </span>
                    <div
                      className="text-[13.5px] xl:text-[14.5px] font-bold leading-snug line-clamp-2"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {lead.name}
                    </div>
                    <div
                      className="text-[11px] xl:text-[11.5px] mt-1 line-clamp-2 leading-relaxed"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {lead.copywriter || lead.description || '根据你的听歌品味为你甄选'}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[10.5px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                      {metaText || '点击探索'}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayPlaylist(lead);
                      }}
                      data-ripple="accent"
                      className="home-cta-brand qianli-ripple h-7 px-3 rounded-full text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>收听</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

          {(showLeadCard ? visibleItems.slice(1) : visibleItems).map((pl, i) =>
            renderStandardCard(pl, showLeadCard ? i + 1 : i, `home-${variant}-${title}-${safePage}`)
          )}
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
  const currentTrackProvider = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.provider ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);

  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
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
  const radarCoverTrack = dailyTracks[2] ?? dailyTracks[0] ?? null;
  const leadChart = featuredCharts[0] ?? null;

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

  const renderPauseEq = (title: string, color: string) => (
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
      aria-label={`暂停 ${title}`}
      className="w-5 h-5 rounded-[5px] flex items-center justify-center shrink-0 cursor-pointer"
      style={{ color }}
    >
      <span className="flex items-end gap-[2px] h-3" aria-hidden="true">
        <span className="w-[2px] h-3 rounded-full bg-current eq-bar-1" />
        <span className="w-[2px] h-3 rounded-full bg-current eq-bar-2" />
        <span className="w-[2px] h-3 rounded-full bg-current eq-bar-3" />
      </span>
    </span>
  );

  const renderLoginBanner = () =>
    !statuses[provider].loggedIn ? (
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
        <button
          type="button"
          onClick={() => openAuthModal(provider)}
          data-ripple="accent"
          className="home-cta-brand qianli-ripple h-8 px-4 rounded-full text-[12px] font-semibold cursor-pointer shrink-0"
        >
          登录{meta.shortName}
        </button>
      </section>
    ) : null;

  const refreshBtn = (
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
  );

  if (isQq) {
    const trioTracks = dailyTracks.slice(0, 3);
    return (
      <div className="h-full overflow-y-auto thin-scroll pb-7">
        <div
          className="qianli-home w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)] pt-1"
          data-home-provider="qq"
        >
          {/* QQ 音乐报头：潮流导览台 + 顶栏快捷流派胶囊 */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 pb-3.5 mb-5 xl:mb-6"
            style={{ borderBottom: '1px solid var(--home-accent-border)' }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <ProviderBrandIcon provider="qq" size={26} />
              <div className="min-w-0">
                <div
                  className="text-[11px] font-bold tracking-[0.04em] truncate"
                  style={{ color: 'var(--home-accent-hi)' }}
                >
                  QQ 音乐馆 · 潮流风向
                </div>
                <h1
                  className="am-display-title text-[22px] xl:text-[26px] font-bold leading-tight truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {dateParts.qqHeadline}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div
                data-home-quick-genres="true"
                className="hidden lg:inline-flex items-center gap-1.5"
                role="group"
                aria-label="快捷流派"
              >
                {QQ_QUICK_GENRES.map((genre) => (
                  <button
                    key={genre.label}
                    type="button"
                    onClick={() => handleOpenMood(genre.query)}
                    className="qianli-press qianli-ripple h-7 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer acrylic-hover whitespace-nowrap"
                    style={{
                      background: 'var(--surface-1)',
                      border: '1px solid var(--home-accent-border)',
                      color: 'var(--text-secondary)'
                    }}
                  >
                    {genre.label}
                  </button>
                ))}
              </div>
              {refreshBtn}
            </div>
          </div>

          {/* QQ 首屏：三核声波 Bento（私人雷达 + 每日推荐阶梯三联 + 巅峰榜实时） */}
          <div className="qianli-home-qq-hero mb-6 xl:mb-8">
            {fm && (
              <section
                data-home-sonar="true"
                className="relative rounded-[18px] p-4 xl:p-5 overflow-hidden backdrop-blur-xl flex flex-col justify-between gap-3"
                style={{
                  background: 'var(--home-hero-bg)',
                  border: '1px solid var(--home-hero-border)',
                  boxShadow: 'var(--hero-shadow)'
                }}
              >
                <div
                  className="pointer-events-none absolute -left-8 -top-8 w-40 h-40 rounded-full blur-[54px] opacity-40"
                  style={{ background: 'var(--home-glow-a)' }}
                  aria-hidden="true"
                />
                <div className="relative z-10 flex items-center gap-3 min-w-0">
                  <div className="relative w-[84px] h-[84px] xl:w-[94px] xl:h-[94px] shrink-0 flex items-center justify-center">
                    <span className="qianli-home-sonar-wave" aria-hidden="true" />
                    <span className="qianli-home-sonar-wave qianli-home-sonar-wave-2" aria-hidden="true" />
                    <svg viewBox="0 0 96 96" className="absolute inset-0 w-full h-full pointer-events-none" aria-hidden="true">
                      <circle cx="48" cy="48" r="44" fill="none" stroke="var(--home-accent)" strokeOpacity="0.24" strokeDasharray="4 4" />
                      <circle cx="48" cy="48" r="32" fill="none" stroke="var(--home-accent)" strokeOpacity="0.40" />
                      <circle cx="71" cy="25" r="3.5" fill="var(--home-accent-hi)" />
                    </svg>
                    <div
                      className="relative z-10 w-[44px] h-[44px] xl:w-[48px] xl:h-[48px] rounded-full overflow-hidden flex items-center justify-center"
                      style={{
                        border: '2px solid var(--home-accent)',
                        background: 'var(--surface-2)',
                        boxShadow: '0 0 18px var(--home-glow-a)'
                      }}
                    >
                      {radarCoverTrack?.coverUrl && !brokenCovers[`radar-${radarCoverTrack.uid}`] ? (
                        <img
                          src={radarCoverTrack.coverUrl}
                          alt={radarCoverTrack.title}
                          onError={() => markBroken(`radar-${radarCoverTrack.uid}`)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Radio className="w-5 h-5" style={{ color: 'var(--home-accent-hi)' }} />
                      )}
                    </div>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div
                      className="inline-flex items-center gap-1 text-[10.5px] font-semibold mb-0.5"
                      style={{ color: 'var(--home-accent-hi)' }}
                    >
                      <Radio className="w-3 h-3" />
                      <span>声波探测</span>
                    </div>
                    <h2
                      className="text-[18px] xl:text-[20px] font-bold tracking-tight leading-snug"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      私人雷达
                    </h2>
                    <p
                      className="text-[11px] xl:text-[11.5px] mt-0.5 leading-relaxed line-clamp-2"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      匿名也可畅听，顺着好歌锁定同频惊喜
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveView('fm', undefined, undefined, { navType: 'nav-forward' })}
                  className="relative z-10 qianli-press qianli-ripple w-full h-8 px-3 rounded-[10px] flex items-center justify-between text-[12px] font-semibold acrylic-hover cursor-pointer"
                  style={{
                    background: 'var(--home-accent-soft)',
                    border: '1px solid var(--home-accent-border)',
                    color: 'var(--text-primary)'
                  }}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Play className="w-3 h-3 fill-current" />
                    <span>开启雷达漫游</span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 opacity-75" />
                </button>
              </section>
            )}

            {daily && (
              <section
                data-home-trio-gallery="true"
                className="relative rounded-[18px] p-4 xl:p-5 overflow-hidden backdrop-blur-xl flex flex-col justify-between gap-3"
                style={{
                  background: 'var(--home-hero-bg)',
                  border: '1px solid var(--home-hero-border)',
                  boxShadow: 'var(--hero-shadow)'
                }}
              >
                <div
                  className="pointer-events-none absolute -right-8 -top-8 w-44 h-44 rounded-full blur-[58px] opacity-35"
                  style={{ background: 'var(--home-glow-b)' }}
                  aria-hidden="true"
                />
                <div className="relative z-10 flex items-start justify-between gap-2.5 min-w-0">
                  <div className="min-w-0 flex-1">
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold mb-1.5"
                      style={{
                        background: 'var(--home-accent-soft)',
                        border: '1px solid var(--home-accent-border)',
                        color: 'var(--home-accent-hi)'
                      }}
                    >
                      <Sparkles className="w-2.5 h-2.5" />
                      <span>
                        {homeDiscover?.dailyIsPersonalized
                          ? `QQ · 今日 ${dailyTracks.length} 首专属`
                          : 'QQ · 今日精选'}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveView('daily', undefined, undefined, { navType: 'nav-forward' })}
                      className="block text-left cursor-pointer group"
                    >
                      <h2
                        className="text-[19px] xl:text-[21px] font-bold tracking-tight leading-snug group-hover:opacity-85 transition-opacity"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        每日推荐
                      </h2>
                    </button>
                    <p
                      className="text-[11px] xl:text-[11.5px] mt-0.5 truncate"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {heroArtistsSubtitle}
                    </p>
                  </div>

                  {/* 横向阶梯三封面画廊 */}
                  <button
                    type="button"
                    onClick={handlePlayDailyAll}
                    title="播放每日推荐"
                    className="qianli-press shrink-0 flex items-end h-[64px] xl:h-[72px] cursor-pointer"
                  >
                    {trioTracks.length > 0 ? (
                      trioTracks.map((t, idx) => {
                        const isMid = idx === 1;
                        return (
                          <div
                            key={t.uid}
                            className={`rounded-[11px] overflow-hidden flex items-center justify-center shadow-lg ${
                              idx > 0 ? '-ml-3.5' : ''
                            } ${
                              isMid
                                ? 'w-[54px] h-[54px] xl:w-[64px] xl:h-[64px] mb-1 z-20'
                                : 'w-[48px] h-[48px] xl:w-[56px] xl:h-[56px] opacity-90 z-10'
                            }`}
                            style={{
                              background: 'var(--surface-2)',
                              border: `2px solid ${isMid ? 'var(--home-accent-hi)' : 'rgba(255,255,255,0.22)'}`
                            }}
                          >
                            {t.coverUrl && !brokenCovers[`trio-${t.uid}`] ? (
                              <img
                                src={t.coverUrl}
                                alt={t.title}
                                onError={() => markBroken(`trio-${t.uid}`)}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Music2 className="w-4 h-4 opacity-45" style={{ color: 'var(--text-muted)' }} />
                            )}
                          </div>
                        );
                      })
                    ) : (
                      <div
                        className="w-[56px] h-[56px] rounded-[12px] flex items-center justify-center"
                        style={{ background: 'var(--surface-2)', border: '1px solid var(--home-accent-border)' }}
                      >
                        <Disc3 className="w-6 h-6 opacity-40" style={{ color: 'var(--home-accent-hi)' }} />
                      </div>
                    )}
                  </button>
                </div>

                <div className="relative z-10 flex items-center gap-2" role="group" aria-label="每日推荐操作">
                  <button
                    type="button"
                    onClick={handlePlayDailyAll}
                    disabled={loadingHome && dailyTracks.length === 0}
                    aria-label="播放每日推荐"
                    title="播放每日推荐"
                    data-ripple="accent"
                    className="home-cta-brand qianli-ripple h-8 px-4 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                  >
                    <PlayIcon size={15} />
                    <span>{dailyTracks.length > 0 ? `播放 ${dailyTracks.length} 首` : '播放'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleShuffleDaily}
                    disabled={dailyTracks.length === 0}
                    aria-label="随机播放每日推荐"
                    title="随机播放每日推荐"
                    className="am-btn-secondary qianli-ripple h-8 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <ShuffleIcon size={15} />
                    <span>随机</span>
                  </button>
                </div>
              </section>
            )}

            {/* 右核：巅峰榜 · 实时风向直达卡 */}
            <section
              className="qianli-home-qq-chart-card relative rounded-[18px] p-4 xl:p-5 overflow-hidden backdrop-blur-xl flex flex-col justify-between gap-2.5"
              style={{
                background: 'var(--home-hero-bg)',
                border: '1px solid var(--home-hero-border)',
                boxShadow: 'var(--hero-shadow)'
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13px] font-bold" style={{ color: 'var(--text-primary)' }}>
                  <Trophy className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--home-gold)' }} />
                  <span>巅峰榜 · 实时</span>
                </div>
                {leadChart && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-semibold truncate max-w-[110px]"
                    style={{
                      background: 'var(--home-accent-soft)',
                      color: 'var(--home-accent-hi)'
                    }}
                  >
                    {leadChart.playlist.name}
                  </span>
                )}
              </div>

              {leadChart && leadChart.previewTracks.length > 0 ? (
                <div
                  onClick={() => void selectPlaylist(leadChart.playlist)}
                  className="space-y-1.5 cursor-pointer min-w-0"
                >
                  {leadChart.previewTracks.slice(0, 3).map((pt, idx) => (
                    <div key={`${leadChart.playlist.uid}-hero-${idx}`} className="flex items-center gap-2 text-[11.5px] min-w-0">
                      <span
                        className="w-3.5 font-extrabold tabular-nums shrink-0"
                        style={{ color: idx === 0 ? 'var(--home-gold)' : 'var(--home-accent-hi)' }}
                      >
                        {idx + 1}
                      </span>
                      <span className="font-semibold truncate flex-1" style={{ color: 'var(--text-primary)' }}>
                        {pt.first}
                      </span>
                      {pt.second && (
                        <span className="truncate max-w-[38%]" style={{ color: 'var(--text-muted)' }}>
                          {pt.second}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  探索 QQ 音乐实时热歌与飙升榜单
                </div>
              )}

              <button
                type="button"
                onClick={() => setActiveView('toplist', undefined, undefined, { navType: 'nav-forward' })}
                className="qianli-press qianli-ripple w-full h-8 px-3 rounded-[10px] flex items-center justify-between text-[12px] font-semibold acrylic-hover cursor-pointer"
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--divider)',
                  color: 'var(--text-primary)'
                }}
              >
                <span>查看全部巅峰榜</span>
                <ChevronRight className="w-3.5 h-3.5 opacity-75" />
              </button>
            </section>
          </div>

          {/* QQ 分区一：潮流单曲速递（前置 3×3 声波矩阵） */}
          {daily && featuredDailyTracks.length > 0 && (
            <section className="mb-6 xl:mb-8">
              <div className="flex items-center justify-between mb-3 xl:mb-3.5">
                <div className="flex items-baseline gap-2.5 min-w-0">
                  <h2
                    className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    潮流单曲速递
                  </h2>
                  <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                    即点即播 · 精选新歌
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
                      className="qianli-press-row qianli-ripple group flex items-center gap-3 p-2 rounded-[13px] text-left cursor-pointer min-w-0"
                      style={{
                        background: isCurrent ? 'var(--home-accent-soft)' : 'var(--home-card-bg)',
                        border: `1px solid ${isCurrent ? 'var(--home-accent)' : 'var(--divider)'}`
                      }}
                    >
                      <div
                        className="relative w-11 h-11 rounded-[10px] overflow-hidden shrink-0 flex items-center justify-center"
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
                        {isCurrent && isPlaying && (
                          <div
                            className="absolute inset-0 flex items-center justify-center"
                            style={{ background: 'rgba(5, 36, 25, 0.54)' }}
                          >
                            {renderPauseEq(track.title, 'var(--home-accent-hi)')}
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div
                          className="text-[13px] font-semibold truncate"
                          style={{ color: isCurrent ? 'var(--home-accent-hi)' : 'var(--text-primary)' }}
                        >
                          {track.title}
                        </div>
                        <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {track.artists.join(' / ') || '未知歌手'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* QQ 分区二：巅峰榜专区（提至歌单前，2×2 大字号几何水印横卡） */}
          {featuredCharts.length > 0 && (
            <section className="mb-6 xl:mb-8" data-home-peak-charts="true">
              <div className="flex items-center justify-between mb-3 xl:mb-3.5">
                <div className="flex items-baseline gap-2.5 min-w-0">
                  <h2
                    className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    巅峰榜专区
                  </h2>
                  <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                    QQ 音乐权威趋势榜单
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
                  const slot = `featured-qq-${index}`;
                  const pl = item.playlist;
                  const showImg = Boolean(pl.coverUrl) && !brokenCovers[`chart-${pl.uid}`];
                  return (
                    <div
                      key={pl.uid}
                      onClick={() => {
                        setMorphArtwork({ uid: pl.uid, slot });
                        void selectPlaylist(pl);
                      }}
                      className="qianli-card-lift group relative overflow-hidden p-3 rounded-[15px] flex items-center gap-3.5 cursor-pointer acrylic-hover min-w-0"
                      style={{
                        background: 'var(--home-card-bg)',
                        border: '1px solid var(--home-accent-border)'
                      }}
                    >
                      <span className="qianli-home-chart-watermark" aria-hidden="true">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <div
                        className="am-artwork-ring relative z-10 w-[82px] h-[82px] rounded-[12px] overflow-hidden shrink-0 flex items-center justify-center"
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

                      <div className="relative z-10 min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-[14px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                            {pl.name}
                          </h3>
                          {item.updateFrequency && (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                              style={{
                                background: 'var(--home-accent-soft)',
                                color: 'var(--home-accent-hi)'
                              }}
                            >
                              {item.updateFrequency}
                            </span>
                          )}
                        </div>
                        <div className="space-y-0.5">
                          {item.previewTracks.slice(0, 3).map((pt, idx) => (
                            <div
                              key={`${pl.uid}-p-${idx}`}
                              className="text-[11.5px] truncate flex items-center gap-1.5"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <span
                                className="text-[10.5px] font-extrabold tabular-nums w-3 shrink-0"
                                style={{ color: idx === 0 ? 'var(--home-gold)' : 'var(--home-accent-hi)' }}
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

          {/* QQ 分区三：整齐圆角歌单广场 */}
          <PlaylistShelf
            title="今日为你推荐"
            subtitle={statuses.qq.loggedIn ? '为你定制 · 高清圆角货架' : '热门口味 · 高清圆角货架'}
            items={homeDiscover?.recommendPlaylists ?? []}
            collapsed={sidebarCollapsed}
            variant="qq"
            loading={loadingHome}
            brokenCovers={brokenCovers}
            onMarkBroken={markBroken}
            onOpenPlaylist={(pl) => void selectPlaylist(pl)}
            onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
          />

          <PlaylistShelf
            title="精选好歌单"
            subtitle="QQ 音乐歌单广场"
            items={homeDiscover?.curatedPlaylists ?? []}
            collapsed={sidebarCollapsed}
            variant="qq"
            loading={loadingHome}
            brokenCovers={brokenCovers}
            onMarkBroken={markBroken}
            onOpenPlaylist={(pl) => void selectPlaylist(pl)}
            onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
          />

          {/* QQ 分区四：轻透薄荷场景电台胶囊 */}
          <section className="mb-6 xl:mb-8">
            <div className="flex items-baseline gap-2.5 mb-3 xl:mb-3.5">
              <h2
                className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                多元场景电台
              </h2>
              <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                点击即搜对应场景歌单
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {QQ_SCENE_CARDS.map((card) => (
                <button
                  key={card.title}
                  type="button"
                  onClick={() => handleOpenMood(card.query)}
                  className="qianli-home-scene-pill qianli-ripple p-3 text-left cursor-pointer"
                >
                  <div className="text-[13px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                    {card.title}
                  </div>
                  <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--home-accent-hi)' }}>
                    {card.subtitle}
                  </div>
                </button>
              ))}
            </div>
          </section>

          {renderLoginBanner()}
        </div>
      </div>
    );
  }

  /* 网易云音乐主页：绯红黑胶唱片室 · 独立音乐杂志风 */
  const neteaseLinerTracks = featuredDailyTracks.slice(0, 8);
  const neteaseCharts = featuredCharts.slice(0, 3);
  const nickname = statuses.netease.loggedIn ? statuses.netease.nickname : '';

  return (
    <div className="h-full overflow-y-auto thin-scroll pb-7">
      <div
        className="qianli-home w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)] pt-1"
        data-home-provider="netease"
      >
        {/* 网易云日历刊头报头 */}
        <div
          className="flex items-end justify-between gap-4 pb-3.5 mb-5 xl:mb-6"
          style={{ borderBottom: '1px solid var(--home-accent-border)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="qianli-home-cal-stamp" aria-hidden="true">
              <div className="qianli-home-cal-top">{dateParts.month}月</div>
              <div className="qianli-home-cal-day">{dateParts.day}</div>
            </div>
            <div className="min-w-0">
              <div
                className="flex items-center gap-1.5 text-[11.5px] font-semibold mb-0.5 min-w-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                <ProviderBrandIcon provider="netease" size={15} />
                <span className="truncate">
                  云村日刊 · {dateParts.weekday}
                  {nickname ? ` · ${nickname} 的私人唱片室` : ''}
                </span>
              </div>
              <h1
                className="am-display-title text-[22px] xl:text-[26px] font-bold leading-tight truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {dateParts.neteaseHeadline}
              </h1>
            </div>
          </div>

          {refreshBtn}
        </div>

        {/* 网易云首屏双栏：黑胶唱盘日推主舞台 + 调频私人 FM */}
        <div
          className={`grid grid-cols-1 gap-4 mb-6 xl:mb-8 ${
            daily && fm ? 'lg:grid-cols-[minmax(0,1.62fr)_252px] xl:grid-cols-[minmax(0,1.65fr)_276px]' : ''
          }`}
        >
          {daily && (
            <section
              className="relative rounded-[18px] px-4 py-4 xl:px-6 xl:py-5 overflow-hidden backdrop-blur-xl flex flex-col justify-center"
              style={{
                background: 'var(--home-hero-bg)',
                border: '1px solid var(--home-hero-border)',
                boxShadow: 'var(--hero-shadow)'
              }}
            >
              <div
                className="pointer-events-none absolute -right-12 -top-14 w-64 h-64 rounded-full blur-[78px] opacity-30"
                style={{ background: 'var(--home-glow-a)' }}
                aria-hidden="true"
              />
              <div
                className="pointer-events-none absolute left-[18%] -bottom-16 w-48 h-48 rounded-full blur-[68px] opacity-25"
                style={{ background: 'var(--home-glow-b)' }}
                aria-hidden="true"
              />

              <div className="relative z-10 flex items-center justify-between gap-4 xl:gap-5">
                {/* 探出旋转黑胶唱盘的日历专辑封套 */}
                <div className="flex items-center gap-4 min-w-0">
                  <button
                    type="button"
                    onClick={handlePlayDailyAll}
                    title="播放每日推荐"
                    className="qianli-press relative w-[128px] h-[96px] xl:w-[140px] xl:h-[104px] shrink-0 text-left cursor-pointer group"
                  >
                    <div
                      data-home-vinyl="true"
                      data-spinning={isPlaying && currentTrackProvider === 'netease' ? 'true' : 'false'}
                      className="qianli-home-vinyl-disc"
                      aria-hidden="true"
                    />
                    <div
                      className="am-artwork-hero relative z-10 w-[96px] h-[96px] xl:w-[104px] xl:h-[104px] rounded-[11px] overflow-hidden flex items-center justify-center"
                      style={{ background: 'var(--surface-2)' }}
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
                      <span
                        className="absolute left-1.5 bottom-1.5 px-1.5 py-[1px] rounded text-[10.5px] font-extrabold text-white tabular-nums bg-black/62 backdrop-blur-md"
                        style={{ border: '1px solid rgba(255,255,255,0.20)' }}
                      >
                        {dateParts.day}
                      </span>
                    </div>
                  </button>

                  <div className="w-[172px] xl:w-[192px] shrink-0">
                    <div
                      className="inline-flex items-center gap-1 text-[10.5px] xl:text-[11px] font-semibold mb-0.5"
                      style={{ color: 'var(--home-accent-hi)' }}
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>
                        {homeDiscover?.dailyIsPersonalized
                          ? `网易云 · 今日 ${dailyTracks.length} 首专属`
                          : '网易云 · 今日精选新歌'}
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
                      className="text-[11px] xl:text-[11.5px] mt-0.5 mb-2.5 xl:mb-3 truncate"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {heroArtistsSubtitle}
                    </p>
                    <div className="flex items-center gap-2" role="group" aria-label="每日推荐操作">
                      <button
                        type="button"
                        onClick={handlePlayDailyAll}
                        disabled={loadingHome && dailyTracks.length === 0}
                        aria-label="播放每日推荐"
                        title="播放每日推荐"
                        data-ripple="accent"
                        className="home-cta-brand qianli-ripple h-8 px-4 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                      >
                        <PlayIcon size={15} />
                        <span>播放</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleShuffleDaily}
                        disabled={dailyTracks.length === 0}
                        aria-label="随机播放每日推荐"
                        title="随机播放每日推荐"
                        className="am-btn-secondary qianli-ripple h-8 px-3 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <ShuffleIcon size={15} />
                        <span>随机</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* 右侧 3 首缩略封面快捷试听（无伪序号） */}
                <div
                  className="flex-1 min-w-0 hidden min-[1100px]:flex flex-col gap-1 pl-3"
                  style={{ borderLeft: '1px solid var(--divider)' }}
                >
                  {loadingHome && heroPreviewTracks.length === 0 ? (
                    <div className="space-y-2 py-1.5">
                      {[0, 1, 2].map((idx) => (
                        <div
                          key={idx}
                          className="h-7 rounded-lg glaze-skeleton"
                          style={{ width: `${82 - idx * 8}%`, background: 'var(--surface-1)' }}
                        />
                      ))}
                    </div>
                  ) : heroPreviewTracks.length > 0 ? (
                    heroPreviewTracks.map((track) => {
                      const isCurrent = currentTrackUid === track.uid;
                      return (
                        <button
                          key={track.uid}
                          type="button"
                          data-current={isCurrent ? 'true' : 'false'}
                          onClick={() => void playTrack(track, sourceTracks)}
                          className="qianli-press-row qianli-ripple group flex items-center gap-2.5 px-2 py-1 rounded-[10px] text-left cursor-pointer min-w-0"
                          style={{ background: isCurrent ? 'var(--home-accent-soft)' : 'transparent' }}
                        >
                          <div
                            className="w-7 h-7 rounded-[6px] overflow-hidden shrink-0 flex items-center justify-center"
                            style={{ background: 'var(--surface-2)' }}
                          >
                            {track.coverUrl && !brokenCovers[`hmini-${track.uid}`] ? (
                              <img
                                src={track.coverUrl}
                                alt={track.title}
                                onError={() => markBroken(`hmini-${track.uid}`)}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Music2 className="w-3.5 h-3.5 opacity-40" style={{ color: 'var(--text-muted)' }} />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-[12.5px] font-semibold truncate"
                              style={{ color: isCurrent ? 'var(--home-accent-hi)' : 'var(--text-primary)' }}
                            >
                              {track.title}
                            </div>
                            <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                              {track.artists.join(' / ') || '未知歌手'}
                            </div>
                          </div>
                          {isCurrent && isPlaying && renderPauseEq(track.title, 'var(--home-accent-hi)')}
                        </button>
                      );
                    })
                  ) : (
                    <div className="text-[12px] py-2.5" style={{ color: 'var(--text-muted)' }}>
                      暂无日推曲目，点击右上角「换一批」重试
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* 右辅卡：模拟调频私人 FM */}
          {fm && (
            <section
              data-home-fm-tuner="true"
              className="relative rounded-[18px] p-4 xl:p-5 overflow-hidden backdrop-blur-xl flex flex-col justify-between gap-3"
              style={{
                background: 'var(--home-hero-bg)',
                border: '1px solid var(--home-hero-border)',
                boxShadow: 'var(--hero-shadow)'
              }}
            >
              <div
                className="pointer-events-none absolute -right-10 -bottom-10 w-40 h-40 rounded-full blur-[58px] opacity-30"
                style={{ background: 'var(--home-glow-a)' }}
                aria-hidden="true"
              />
              <div className="relative z-10">
                <div
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold mb-0.5"
                  style={{ color: 'var(--home-accent-hi)' }}
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>网易云 · 口味电台</span>
                </div>
                <h2
                  className="text-[19px] xl:text-[21px] font-bold tracking-tight leading-snug"
                  style={{ color: 'var(--text-primary)' }}
                >
                  私人 FM
                </h2>
                <div className="my-2">
                  <svg viewBox="0 0 240 34" className="w-full h-[34px]" aria-hidden="true">
                    <line x1="6" y1="18" x2="234" y2="18" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1" />
                    {Array.from({ length: 23 }).map((_, i) => (
                      <line
                        key={i}
                        x1={10 + i * 10}
                        y1={i % 5 === 0 ? 10 : 14}
                        x2={10 + i * 10}
                        y2={18}
                        stroke="currentColor"
                        strokeOpacity={i % 5 === 0 ? 0.62 : 0.28}
                        strokeWidth={i % 5 === 0 ? 1.5 : 1}
                      />
                    ))}
                    <line x1="112" y1="5" x2="112" y2="23" stroke="var(--home-accent)" strokeWidth="2.5" strokeLinecap="round" />
                    <circle cx="112" cy="6" r="3" fill="var(--home-accent)" />
                    <text x="8" y="32" fill="currentColor" fillOpacity="0.58" fontSize="11">88</text>
                    <text x="88" y="32" fill="var(--home-accent-hi)" fontSize="11" fontWeight="700">98.6 MHz</text>
                    <text x="208" y="32" fill="currentColor" fillOpacity="0.58" fontSize="11">108</text>
                  </svg>
                </div>
                <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  顺着红心轨迹持续漫游，随时遇见下一首偏爱
                </p>
              </div>

              <button
                type="button"
                onClick={() => setActiveView('fm', undefined, undefined, { navType: 'nav-forward' })}
                className="relative z-10 qianli-press qianli-ripple w-full h-9 px-3.5 rounded-[10px] flex items-center justify-between text-[12.5px] font-semibold acrylic-hover cursor-pointer"
                style={{
                  background: 'var(--home-accent-soft)',
                  border: '1px solid var(--home-accent-border)',
                  color: 'var(--text-primary)'
                }}
              >
                <span className="inline-flex items-center gap-2">
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>开启电台漫游</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 opacity-75" />
              </button>
            </section>
          )}
        </div>

        {/* 网易云分区一（歌单前置）：不对称杂志焦点推荐歌单 */}
        <PlaylistShelf
          title="今日为你推荐"
          subtitle={statuses.netease.loggedIn ? '云村甄选 · 编辑手记' : '热门口味 · 云村甄选'}
          items={homeDiscover?.recommendPlaylists ?? []}
          collapsed={sidebarCollapsed}
          variant="netease"
          featuredLead
          loading={loadingHome}
          brokenCovers={brokenCovers}
          onMarkBroken={markBroken}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 网易云分区二：双列黑胶内页曲目单（去独立外框、细横线分隔） */}
        {daily && neteaseLinerTracks.length > 0 && (
          <section className="mb-6 xl:mb-8" data-home-liner-tracks="true">
            <div className="flex items-center justify-between mb-3 xl:mb-3.5">
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h2
                  className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  今日私藏单曲
                </h2>
                <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  黑胶内页曲目单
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

            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-7">
              {neteaseLinerTracks.map((track) => {
                const isCurrent = currentTrackUid === track.uid;
                const showCover = Boolean(track.coverUrl) && !brokenCovers[`liner-${track.uid}`];
                const metaLine = [track.artists.join(' / ') || '未知歌手', track.album].filter(Boolean).join(' · ');
                return (
                  <button
                    key={track.uid}
                    type="button"
                    data-current={isCurrent ? 'true' : 'false'}
                    onClick={() => void playTrack(track, sourceTracks)}
                    className="qianli-press-row qianli-ripple group flex items-center gap-3 px-1.5 py-2 text-left cursor-pointer min-w-0 transition-colors"
                    style={{
                      background: isCurrent ? 'var(--home-accent-soft)' : 'transparent',
                      borderBottom: `1px solid ${isCurrent ? 'var(--home-accent-border)' : 'var(--divider)'}`
                    }}
                  >
                    <div
                      className="w-[38px] h-[38px] rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                      style={{ background: 'var(--surface-2)' }}
                    >
                      {showCover ? (
                        <img
                          src={track.coverUrl}
                          alt={track.title}
                          loading="lazy"
                          onError={() => markBroken(`liner-${track.uid}`)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music2 className="w-4 h-4 opacity-45" style={{ color: 'var(--text-muted)' }} />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[13px] font-semibold truncate"
                        style={{ color: isCurrent ? 'var(--home-accent-hi)' : 'var(--text-primary)' }}
                      >
                        {track.title}
                      </div>
                      <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {metaLine}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isCurrent && isPlaying && renderPauseEq(track.title, 'var(--home-accent-hi)')}
                      <span
                        className="text-[11.5px] tabular-nums"
                        style={{ color: isCurrent ? 'var(--home-accent-hi)' : 'var(--text-muted)' }}
                      >
                        {formatDuration(track.durationMs)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 网易云分区三：三联紧凑官方榜 */}
        {neteaseCharts.length > 0 && (
          <section className="mb-6 xl:mb-8">
            <div className="flex items-center justify-between mb-3 xl:mb-3.5">
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h2
                  className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  云音乐官方榜
                </h2>
                <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  每日更新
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

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {neteaseCharts.map((item, index) => {
                const slot = `featured-ne-${index}`;
                const pl = item.playlist;
                const showImg = Boolean(pl.coverUrl) && !brokenCovers[`chart-${pl.uid}`];
                return (
                  <div
                    key={pl.uid}
                    onClick={() => {
                      setMorphArtwork({ uid: pl.uid, slot });
                      void selectPlaylist(pl);
                    }}
                    className="qianli-card-lift group p-3 rounded-[14px] flex items-center gap-3 cursor-pointer acrylic-hover min-w-0"
                    style={{
                      background: 'var(--surface-1)',
                      border: '1px solid var(--divider)'
                    }}
                  >
                    <div
                      className="am-artwork-ring relative w-[70px] h-[70px] rounded-[10px] overflow-hidden shrink-0 flex items-center justify-center"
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
                        <Disc3 className="w-6 h-6 opacity-35" style={{ color: 'var(--text-secondary)' }} />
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
                        className="qianli-card-fab qianli-ripple absolute bottom-1 right-1 w-6 h-6 rounded-full flex items-center justify-center shadow-md cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current ml-0.5" />
                      </button>
                    </div>

                    <div className="min-w-0 flex-1 space-y-0.5">
                      <h3 className="text-[13.5px] font-bold truncate mb-1" style={{ color: 'var(--text-primary)' }}>
                        {pl.name}
                      </h3>
                      {item.previewTracks.slice(0, 3).map((pt, idx) => (
                        <div
                          key={`${pl.uid}-p-${idx}`}
                          className="text-[11.5px] truncate flex items-center gap-1.5"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <span
                            className="text-[10.5px] font-bold tabular-nums w-3 shrink-0"
                            style={{ color: idx === 0 ? 'var(--home-accent-hi)' : 'var(--text-muted)' }}
                          >
                            {idx + 1}
                          </span>
                          <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                            {pt.first}
                          </span>
                          {pt.second && (
                            <span className="truncate text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                              - {pt.second}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 网易云分区四：精选好歌单 */}
        <PlaylistShelf
          title="精选好歌单"
          subtitle="黑胶唱片架 · 编辑精选"
          items={homeDiscover?.curatedPlaylists ?? []}
          collapsed={sidebarCollapsed}
          variant="netease"
          loading={loadingHome}
          brokenCovers={brokenCovers}
          onMarkBroken={markBroken}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 网易云分区五：云村曲风馆（烟熏琉璃书签条） */}
        <section className="mb-6 xl:mb-8">
          <div className="flex items-baseline gap-2.5 mb-3 xl:mb-3.5">
            <h2
              className="am-display-title text-[17px] xl:text-[18px] font-bold truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              云村曲风馆
            </h2>
            <span className="text-[11.5px] truncate" style={{ color: 'var(--text-muted)' }}>
              烟熏琉璃书签
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {NETEASE_MOOD_CARDS.map((card) => (
              <button
                key={card.title}
                type="button"
                data-tone={card.amber ? 'amber' : 'crimson'}
                onClick={() => handleOpenMood(card.query)}
                className="qianli-home-mood-slip qianli-ripple px-3 py-2.5 text-left cursor-pointer"
              >
                <div className="text-[13px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                  {card.title}
                </div>
                <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                  {card.subtitle}
                </div>
              </button>
            ))}
          </div>
        </section>

        {renderLoginBanner()}
      </div>
    </div>
  );
}
