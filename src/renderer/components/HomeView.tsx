import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  Heart,
  Loader2,
  Music2,
  Play,
  RefreshCw,
  Shuffle,
  Sparkles
} from 'lucide-react';
import type { UnifiedPlaylist, UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

function getGreetingPrefix(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

function getDateParts(): { month: string; day: string; label: string } {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { month: m, day: d, label: `${now.getMonth() + 1}月${now.getDate()}日` };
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
  const columns = collapsed ? 6 : 5;
  const pageSize = columns;
  const [page, setPage] = useState(0);
  const maxPage = Math.max(0, Math.ceil(items.length / pageSize) - 1);
  const safePage = Math.min(page, maxPage);
  const visibleItems = items.slice(safePage * pageSize, safePage * pageSize + pageSize);

  return (
    <section className="mb-5 xl:mb-7">
      <div className="flex items-center justify-between mb-2.5 xl:mb-3">
        <div className="flex items-baseline gap-2 min-w-0">
          <h2
            className="text-[15px] xl:text-[15.5px] font-bold tracking-tight truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            {title}
          </h2>
          {subtitle && (
            <span className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {subtitle}
            </span>
          )}
        </div>

        {items.length > pageSize && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={safePage === 0}
              aria-label={`上一组${title}`}
              className="qianli-press-icon qianli-ripple w-6 h-6 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-30 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(maxPage, p + 1))}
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
          className="grid gap-3 xl:gap-3.5"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: pageSize }).map((_, idx) => (
            <div key={idx} className="space-y-2 animate-pulse">
              <div
                className="aspect-square rounded-[14px]"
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
          className="grid gap-3 xl:gap-3.5"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {visibleItems.map((pl) => {
            const showImg = Boolean(pl.coverUrl) && !brokenCovers[pl.uid];
            const playText = formatPlayCount(pl.playCount);
            const badgeText = playText || (pl.trackCount > 0 ? `${pl.trackCount}首` : '');

            return (
              <div
                key={pl.uid}
                className="qianli-card-lift group cursor-pointer min-w-0"
                onClick={() => onOpenPlaylist(pl)}
              >
                <div
                  className="relative aspect-square rounded-[14px] overflow-hidden mb-2 flex items-center justify-center shadow-md"
                  style={{
                    background: 'var(--surface-2)',
                    border: '1px solid var(--border-subtle)'
                  }}
                >
                  {showImg ? (
                    <img
                      src={pl.coverUrl}
                      alt={pl.name}
                      loading="lazy"
                      onError={() => onMarkBroken(pl.uid)}
                      className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                    />
                  ) : pl.isLiked ? (
                    <Heart
                      className="w-9 h-9"
                      style={{ color: 'var(--badge-netease-text)' }}
                    />
                  ) : (
                    <Disc3 className="w-9 h-9 opacity-35" style={{ color: 'var(--text-secondary)' }} />
                  )}

                  {/* 右上角热度磨砂徽标 */}
                  {badgeText && (
                    <span className="absolute top-2 right-2 px-1.5 py-[2px] rounded-full text-[9.5px] font-semibold text-white bg-black/40 backdrop-blur-md flex items-center gap-1 tabular-nums">
                      {badgeText}
                    </span>
                  )}

                  {/* 右下角悬浮播放钮（延续原版黑白极简主按钮配色） */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayPlaylist(pl);
                    }}
                    title={`立即播放 ${pl.name}`}
                    aria-label={`立即播放 ${pl.name}`}
                    data-ripple="accent"
                    className="qianli-card-fab qianli-ripple absolute bottom-2.5 right-2.5 w-9 h-9 rounded-full flex items-center justify-center shadow-lg cursor-pointer"
                    style={{
                      background: 'var(--accent-btn-bg)',
                      color: 'var(--accent-btn-text)',
                      boxShadow: '0 6px 18px rgba(0, 0, 0, 0.28)'
                    }}
                  >
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  </button>
                </div>

                <div
                  className="text-[12px] xl:text-[12.5px] font-medium leading-[1.36] line-clamp-2"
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

export function HomeView() {
  const statuses = useAuthStore((s) => s.statuses);
  const playlists = useLibraryStore((s) => s.playlists);
  const homeDiscover = useLibraryStore((s) => s.homeDiscover);
  const loadingHome = useLibraryStore((s) => s.loadingHome);
  const fetchHomeDiscover = useLibraryStore((s) => s.fetchHomeDiscover);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);
  const playPlaylistDirect = useLibraryStore((s) => s.playPlaylistDirect);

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

  const dateParts = useMemo(() => getDateParts(), [clockTick]);
  const greeting = useMemo(() => getGreetingPrefix(), [clockTick]);

  const userName =
    statuses.netease.loggedIn && statuses.netease.nickname
      ? statuses.netease.nickname
      : '浅璃听众';

  const myPlaylists = useMemo(() => {
    return statuses.netease.loggedIn ? playlists.netease : [];
  }, [playlists.netease, statuses.netease.loggedIn]);

  const dailyTracks = homeDiscover?.dailyTracks ?? [];
  const heroPreviewTracks = dailyTracks.slice(0, 3);
  const heroFrontTrack = dailyTracks[0] ?? null;
  const heroBackTrack = dailyTracks[1] ?? dailyTracks[0] ?? null;

  const heroArtistsSubtitle = useMemo(() => {
    const artists = Array.from(
      new Set(dailyTracks.flatMap((t) => t.artists).filter(Boolean))
    ).slice(0, 3);
    if (artists.length > 0) {
      return `${artists.join(' · ')} 等 ${dailyTracks.length} 首`;
    }
    return statuses.netease.loggedIn
      ? '根据你的网易云听歌偏好实时生成'
      : '连接网易云音乐即可解锁专属每日推荐';
  }, [dailyTracks, statuses.netease.loggedIn]);

  const handlePlayDailyAll = () => {
    if (dailyTracks.length === 0) {
      void fetchHomeDiscover(true);
      return;
    }
    const playable = dailyTracks.filter((t) => t.playable);
    const list = playable.length > 0 ? playable : dailyTracks;
    void playTrack(list[0], list);
  };

  const handleShuffleDaily = () => {
    if (dailyTracks.length === 0) return;
    const playable = dailyTracks.filter((t) => t.playable);
    const list = shuffleCopy(playable.length > 0 ? playable : dailyTracks);
    showToast('已随机混排 · 每日推荐');
    void playTrack(list[0], list);
  };

  return (
    <div className="h-full overflow-y-auto thin-scroll pb-[104px]">
      <div className="w-full max-w-[1440px] mx-auto px-6 xl:px-9 pt-1">
        {/* 问候头部 */}
        <div className="flex items-end justify-between gap-4 mb-3.5 xl:mb-5">
          <div className="min-w-0">
            <div
              className="text-[11px] font-medium tracking-wide mb-0.5 flex items-center gap-1.5"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>{dateParts.label}</span>
              <span>·</span>
              <span>
                {statuses.netease.loggedIn
                  ? '网易云已连接 · 推荐已就绪'
                  : '网易云音乐 · 浅璃曲库'}
              </span>
            </div>
            <h1
              className="text-[22px] xl:text-[24px] font-bold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {greeting}，{userName}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => void fetchHomeDiscover(true)}
            disabled={loadingHome}
            title="刷新推荐内容"
            className="qianli-press qianli-ripple h-8 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-50 cursor-pointer shrink-0"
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
            <span>换一批</span>
          </button>
        </div>

        {/* 英雄卡片：每日推荐（紧凑高度 + 歌名歌手紧邻 + 错位双封面） */}
        <section
          className="relative rounded-[18px] xl:rounded-[20px] px-5 py-3.5 xl:px-6 xl:py-5 mb-5 xl:mb-7 overflow-hidden backdrop-blur-2xl"
          style={{
            background: 'var(--hero-card-bg)',
            border: '1px solid var(--hero-card-border)',
            boxShadow: 'var(--hero-shadow)'
          }}
        >
          {/* 背景巨型日期水印 */}
          <div
            className="pointer-events-none select-none absolute left-[32%] top-1/2 -translate-y-1/2 text-[88px] xl:text-[108px] font-black tracking-tighter leading-none tabular-nums"
            style={{ color: 'var(--hero-watermark)' }}
            aria-hidden="true"
          >
            {dateParts.month}·{dateParts.day}
          </div>

          {/* 封面氛围微光底衬（与原版氛围光球配色一致） */}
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
                    ? `今日 ${dailyTracks.length} 首专属 · 每日 6:00 更新`
                    : '网易云精选新歌推荐'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setActiveView('daily')}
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

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePlayDailyAll}
                  disabled={loadingHome && dailyTracks.length === 0}
                  data-ripple="accent"
                  className="qianli-press qianli-ripple h-7.5 xl:h-8 px-3.5 xl:px-4 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  style={{
                    background: 'var(--accent-btn-bg)',
                    color: 'var(--accent-btn-text)'
                  }}
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>播放</span>
                </button>

                <button
                  type="button"
                  onClick={handleShuffleDaily}
                  disabled={dailyTracks.length === 0}
                  title="随机漫游每日推荐"
                  className="qianli-press-icon qianli-ripple w-7.5 h-7.5 xl:w-8 xl:h-8 rounded-full inline-flex items-center justify-center acrylic-hover disabled:opacity-40 cursor-pointer"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)',
                    color: 'var(--text-secondary)'
                  }}
                >
                  <Shuffle className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => setActiveView('daily')}
                  className="qianli-press qianli-ripple h-7.5 xl:h-8 px-2.5 rounded-full text-[11.5px] font-medium acrylic-hover cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  全部 &gt;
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
                      className="h-5 rounded-lg animate-pulse"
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
                      onClick={() => void playTrack(track, dailyTracks)}
                      className="qianli-press-row qianli-ripple group flex items-center gap-2 px-2.5 py-1 xl:py-1.5 rounded-xl text-left cursor-pointer min-w-0"
                    >
                      <span
                        className="text-[11px] font-bold tabular-nums w-5 shrink-0"
                        style={{
                          color: isCurrent ? 'var(--text-primary)' : 'var(--text-muted)'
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
                            ? 'var(--text-primary)'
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
                          className="ml-auto flex items-end gap-[2px] h-3 shrink-0"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          <span className="w-[2px] h-3 rounded-full bg-current eq-bar-1" />
                          <span className="w-[2px] h-3 rounded-full bg-current eq-bar-2" />
                          <span className="w-[2px] h-3 rounded-full bg-current eq-bar-3" />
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
                className="w-[68px] h-[68px] xl:w-[78px] xl:h-[78px] rounded-[13px] xl:rounded-[14px] overflow-hidden shadow-md absolute left-1 top-1/2 -translate-y-1/2 -rotate-6 opacity-85 flex items-center justify-center"
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border-subtle)'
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
                className="relative z-10 w-[88px] h-[88px] xl:w-[100px] xl:h-[100px] rounded-[15px] xl:rounded-[16px] overflow-hidden shadow-xl flex items-center justify-center transition-transform duration-300 group-hover:scale-[1.03]"
                style={{
                  background: 'var(--surface-2)',
                  border: '2px solid var(--border-subtle)'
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
        </section>

        {/* 分区一：今日为你推荐（网易云推荐歌单接口） */}
        <PlaylistShelf
          title="今日为你推荐"
          subtitle={statuses.netease.loggedIn ? '网易云每日推荐歌单' : '网易云热门口味推荐'}
          items={homeDiscover?.recommendPlaylists ?? []}
          collapsed={sidebarCollapsed}
          loading={loadingHome}
          brokenCovers={brokenCovers}
          onMarkBroken={markBroken}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 分区二：精选好歌单（首屏优先紧接露出两排发现推荐） */}
        <PlaylistShelf
          title="精选好歌单"
          subtitle="网易云热度精选"
          items={homeDiscover?.curatedPlaylists ?? []}
          collapsed={sidebarCollapsed}
          loading={loadingHome}
          brokenCovers={brokenCovers}
          onMarkBroken={markBroken}
          onOpenPlaylist={(pl) => void selectPlaylist(pl)}
          onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
        />

        {/* 分区三：已登录的网易云个人歌单 */}
        {myPlaylists.length > 0 ? (
          <PlaylistShelf
            title="我的歌单"
            subtitle="网易云已同步歌单"
            items={myPlaylists}
            collapsed={sidebarCollapsed}
            brokenCovers={brokenCovers}
            onMarkBroken={markBroken}
            onOpenPlaylist={(pl) => void selectPlaylist(pl)}
            onPlayPlaylist={(pl) => void playPlaylistDirect(pl)}
          />
        ) : (
          <section
            className="mb-7 px-5 py-3.5 rounded-2xl flex flex-wrap items-center justify-between gap-3"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--divider)'
            }}
          >
            <div className="min-w-0">
              <div className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                连接网易云账号，解锁私人日推与个人歌单
              </div>
              <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                登录后自动在主页与左侧边栏同步你的收藏歌单
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openAuthModal('netease')}
                data-ripple="accent"
                className="qianli-press qianli-ripple h-8 px-3.5 rounded-full text-[12px] font-medium hover:opacity-90 cursor-pointer"
                style={{
                  background: 'var(--accent-btn-bg)',
                  color: 'var(--accent-btn-text)'
                }}
              >
                登录网易云
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
