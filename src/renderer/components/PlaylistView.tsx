import { useDisplayedEntry } from './NavigationPage';
import { SlidingPill } from './SlidingIndicator';
import { artworkName, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { hasProviderCapability, ONLINE_PROVIDERS, PROVIDER_META } from '@shared/providers';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookmarkCheck,
  BookmarkPlus,
  Disc3,
  Heart,
  Loader2,
  Pencil,
  Search,
  Trash2,
  UserRound,
  X
} from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { playPagedTrack, beginListPlayback, filterPlaylistTracks, useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { PlaylistEditorModal } from './PlaylistEditorModal';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';

type PlaylistSortKey = 'default' | 'title' | 'artist' | 'duration';
type SortDirection = 'asc' | 'desc';

const viewMemory = new Map<string, { query: string; sort: PlaylistSortKey; direction: SortDirection; top: number }>();

const SORT_OPTIONS: ReadonlyArray<{ key: PlaylistSortKey; label: string }> = [
  { key: 'default', label: '默认' },
  { key: 'title', label: '歌名' },
  { key: 'artist', label: '歌手' },
  { key: 'duration', label: '时长' }
];

const zhCollator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

function sortPlaylistTracks(
  tracks: UnifiedTrack[],
  sortKey: PlaylistSortKey,
  direction: SortDirection
): UnifiedTrack[] {
  if (sortKey === 'default') return tracks;
  const factor = direction === 'desc' ? -1 : 1;
  return [...tracks].sort((a, b) => {
    let cmp = 0;
    if (sortKey === 'title') {
      cmp = zhCollator.compare(a.title, b.title);
    } else if (sortKey === 'artist') {
      cmp = zhCollator.compare(a.artists.join(' / '), b.artists.join(' / '));
    } else {
      cmp = (a.durationMs || 0) - (b.durationMs || 0);
    }
    return cmp * factor;
  });
}

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function PlaylistView() {
  const morph = useUiStore((s) => s.morphArtwork);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const statuses = useAuthStore((s) => s.statuses);
  const playlists = useLibraryStore((s) => s.playlists);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const activeTracks = useLibraryStore((s) => s.activeTracks);
  const activePlaylistHasMore = useLibraryStore((s) => s.activePlaylistHasMore);
  const loadingTracks = useLibraryStore((s) => s.loadingTracks);
  const loadingMoreTracks = useLibraryStore((s) => s.loadingMoreTracks);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const removeTrackFromPlaylist = useLibraryStore((s) => s.removeTrackFromPlaylist);
  const toggleSubscribePlaylist = useLibraryStore((s) => s.toggleSubscribePlaylist);
  const loadMorePlaylistTracks = useLibraryStore((s) => s.loadMorePlaylistTracks);
  const loadAllActivePlaylistTracks = useLibraryStore((s) => s.loadAllActivePlaylistTracks);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const showToast = useUiStore((s) => s.showToast);

  const [coverBrokenUid, setCoverBrokenUid] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [sortKey, setSortKey] = useState<PlaylistSortKey>('default');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [editorModal, setEditorModal] = useState<{ open: boolean; mode: 'rename' | 'delete' }>({
    open: false,
    mode: 'rename'
  });
  const [subscribing, setSubscribing] = useState(false);

  const entry = useDisplayedEntry();
  const provider = activePlaylist?.provider ?? ONLINE_PROVIDERS[0];
  const viewKey = (statuses[provider].accountId ?? 'guest') + '/' + activePlaylist?.uid;
  const restoreTop = useRef<number | null>(null);
  const view = useRef({ query: filterQuery, sort: sortKey, direction: sortDirection, top: 0 });
  useEffect(() => {
    const saved = entry.playlistState ?? viewMemory.get(viewKey);
    setFilterQuery(saved?.query ?? '');
    setSortKey(saved?.sort ?? 'default');
    setSortDirection(saved?.direction ?? 'asc');
    restoreTop.current = saved?.top ?? 0;
    view.current = saved ?? { query: '', sort: 'default', direction: 'asc', top: 0 };
    setEditorModal((prev) => (prev.open ? { ...prev, open: false } : prev));
    setSubscribing(false);
    return () => {
      entry.playlistState = view.current;
      viewMemory.set(viewKey, view.current);
      if (viewMemory.size > 100) viewMemory.delete(viewMemory.keys().next().value!);
    };
  }, [viewKey, entry]);

  useEffect(() => {
    view.current = { ...view.current, query: filterQuery, sort: sortKey, direction: sortDirection };
    const el = scrollRef.current;
    if (!el || loadingTracks || restoreTop.current === null) return;
    const top = restoreTop.current;
    el.scrollTop = top;
    if (el.scrollTop >= top - 1 || !activePlaylistHasMore) restoreTop.current = null;
  }, [filterQuery, sortKey, sortDirection, loadingTracks, activeTracks, activePlaylistHasMore, viewKey]);

  const ownsPlaylist = Boolean(
    activePlaylist && activePlaylist.isMine && !activePlaylist.isLiked
  );
  const canEditActivePlaylist = ownsPlaylist && hasProviderCapability(provider, 'library.playlistCrud');
  const canRemoveTracks = ownsPlaylist && hasProviderCapability(provider, 'library.removeFromPlaylist');
  const canSubscribeActivePlaylist = hasProviderCapability(provider, 'library.subscribePlaylist') && Boolean(
    activePlaylist && !activePlaylist.isMine && !activePlaylist.isLiked
  );
  const isSubscribed = useMemo(
    () =>
      Boolean(
        activePlaylist &&
          statuses[provider].loggedIn &&
          playlists[provider].some((pl) => pl.id === activePlaylist.id)
      ),
    [activePlaylist, playlists[provider], statuses[provider].loggedIn]
  );

  const normalizedQuery = filterQuery.trim();
  const isFiltering = normalizedQuery.length > 0;
  const isSorting = sortKey !== 'default';
  const needsAllTracks = isFiltering || isSorting;

  // 在任意歌单内搜索或按字段排序时，若仍有未加载分页，自动在后台补齐全部曲目以免漏搜或排序不全
  useEffect(() => {
    if (needsAllTracks && activePlaylistHasMore && !loadingTracks) {
      void loadAllActivePlaylistTracks();
    }
  }, [needsAllTracks, activePlaylistHasMore, loadingTracks, loadAllActivePlaylistTracks]);

  const displayedTracks = useMemo(() => {
    const filtered = isFiltering ? filterPlaylistTracks(activeTracks, normalizedQuery) : activeTracks;
    return isSorting ? sortPlaylistTracks(filtered, sortKey, sortDirection) : filtered;
  }, [activeTracks, isFiltering, normalizedQuery, isSorting, sortKey, sortDirection]);


  const handleSelectSort = (key: PlaylistSortKey) => {
    if (key === 'default') {
      setSortKey('default');
      setSortDirection('asc');
      return;
    }
    if (sortKey === key) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDirection('asc');
    }
  };

  const handlePlayRow = useCallback(
    (track: UnifiedTrack) => {
      if (needsAllTracks) void playTrack(track, displayedTracks, { sourceId: activePlaylist?.id });
      else playPagedTrack(track, displayedTracks, false, activePlaylist?.id);
    },
    [playTrack, displayedTracks, needsAllTracks, activePlaylist?.id]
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

  const handleRemoveFromPlaylist = useCallback(
    (track: UnifiedTrack) => {
      if (!activePlaylist || !activePlaylist.isMine || activePlaylist.isLiked) return;
      void removeTrackFromPlaylist(activePlaylist, track);
    },
    [activePlaylist, removeTrackFromPlaylist]
  );

  const handleTrackContextMenu = useCallback(
    (track: UnifiedTrack, e: MouseEvent<HTMLDivElement>) => {
      openTrackContextMenu({
        track,
        x: e.clientX,
        y: e.clientY,
        onPlay: handlePlayRow,
        ...(canRemoveTracks ? { onRemoveFromPlaylist: handleRemoveFromPlaylist } : {})
      });
    },
    [handlePlayRow, canRemoveTracks, handleRemoveFromPlaylist]
  );

  const handleEndReached = useCallback(() => {
    if (activePlaylistHasMore && !loadingMoreTracks) {
      void loadMorePlaylistTracks();
    }
  }, [activePlaylistHasMore, loadingMoreTracks, loadMorePlaylistTracks]);

  const anyLoggedIn = ONLINE_PROVIDERS.some(id => statuses[id].loggedIn);

  // 未登录且无已选歌单时的简约欢迎引导
  if (!activePlaylist && !anyLoggedIn) {
    return (
      <div className="h-full overflow-y-auto thin-scroll flex flex-col items-center justify-center px-8 pb-8 text-center animate-fade-soft">
        <div
          className="w-14 h-14 rounded-2xl flex items-center justify-center mb-5"
          style={{
            background: 'var(--surface-1)',
            border: '1px solid var(--divider)'
          }}
        >
          <span
            className="w-5 h-5 rounded-[6px] rotate-45 inline-block"
            style={{
              background: 'linear-gradient(135deg, rgba(125,211,252,0.95), rgba(244,114,182,0.88))'
            }}
          />
        </div>

        <h1
          className="text-[24px] font-semibold tracking-tight"
          style={{ color: 'var(--text-primary)' }}
        >
          欢迎来到浅璃 · GLAZE
        </h1>
        <p
          className="text-[13px] max-w-[420px] mt-2 leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          连接音乐账号，同步个人歌单，在全屏流光歌词中静享高品音源。
        </p>

        <div className="flex flex-wrap items-center justify-center gap-3 mt-7">
          <button
            type="button"
            onClick={() => openAuthModal(provider)}
            data-ripple="accent"
            className="qianli-press qianli-ripple h-10 px-5 rounded-xl text-[13px] font-medium flex items-center gap-2 hover:opacity-90 cursor-pointer"
            style={{
              background: 'var(--accent-btn-bg)',
              color: 'var(--accent-btn-text)'
            }}
          >
            <UserRound className="w-4 h-4" />
            <span>登录音乐账号</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setActiveView('search')}
          className="qianli-press mt-5 inline-flex items-center gap-1.5 text-[12px] hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
        >
          <Search className="w-3.5 h-3.5" />
          <span>暂不登录，直接搜索歌曲或粘贴分享链接</span>
        </button>
      </div>
    );
  }

  // 已登录但尚未选择歌单
  if (!activePlaylist) {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 pb-8 text-center">
        <Disc3 className="w-10 h-10 mb-3 opacity-35" style={{ color: 'var(--text-secondary)' }} />
        <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
          从左侧选择任意歌单开始聆听
        </p>
        <p className="text-[12px] mt-1.5" style={{ color: 'var(--text-muted)' }}>
          也可以按 Ctrl+K 打开曲库搜索
        </p>
      </div>
    );
  }

  const showCoverImg = Boolean(activePlaylist.coverUrl) && coverBrokenUid !== activePlaylist.uid;
  const trackCountLabel =
    activePlaylist.trackCount > activeTracks.length && activeTracks.length > 0
      ? `已加载 ${activeTracks.length} / ${activePlaylist.trackCount} 首`
      : `${activeTracks.length || activePlaylist.trackCount} 首曲目`;

  const playAll = async (shuffle: boolean) => {
    const current = beginListPlayback();
    const before = useLibraryStore.getState();
    if (!needsAllTracks && !shuffle && before.activePlaylistHasMore) {
      const first = before.activeTracks.find(t => t.playable);
      if (first) {
        playPagedTrack(first, before.activeTracks, false, before.activePlaylist?.id);
        return;
      }
    }
    if (before.activePlaylistHasMore) await loadAllActivePlaylistTracks();
    const latest = useLibraryStore.getState();
    if (!current() || latest.activePlaylist !== before.activePlaylist) return;
    if (latest.activePlaylistHasMore) {
      showToast('歌单尚未加载完整，请稍后重试');
      return;
    }
    const filtered = isFiltering ? filterPlaylistTracks(latest.activeTracks, normalizedQuery) : latest.activeTracks;
    const tracks = isSorting ? sortPlaylistTracks(filtered, sortKey, sortDirection) : filtered;
    if (!tracks.length) return;
    const playable = tracks.filter((t) => t.playable);
    const base = playable.length ? playable : tracks;
    const list = shuffle ? shuffleCopy(base) : base;
    if (shuffle) showToast('已随机混排 · ' + list.length + ' 首');
    void playTrack(list[0], list, { sourceId: latest.activePlaylist?.id });
  };

  const handleToggleSubscribe = async () => {
    if (!activePlaylist || subscribing) return;
    if (!statuses[provider].loggedIn || statuses[provider].expired) {
      openAuthModal(provider);
      showToast(`请先登录${PROVIDER_META[provider].shortName}账号后再收藏歌单`);
      return;
    }
    setSubscribing(true);
    try {
      await toggleSubscribePlaylist(activePlaylist, !isSubscribed);
    } finally {
      setSubscribing(false);
    }
  };

  return (
    <div ref={scrollRef} onWheel={() => { restoreTop.current = null; }}
      onScroll={e => { if (restoreTop.current === null) view.current.top = e.currentTarget.scrollTop; }} className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="w-full max-w-[var(--stage-max-width)] mx-auto">
        {/* Apple Music 风格编辑级歌单头部 */}
        <div className="px-[var(--stage-gutter)] pt-3 pb-7 flex items-end gap-6 xl:gap-7">
          <div
            className="am-artwork-hero w-[164px] h-[164px] xl:w-[196px] xl:h-[196px] rounded-[12px] overflow-hidden shrink-0 flex items-center justify-center"
            style={{
              background: 'var(--surface-1)'
            }}
          >
            {showCoverImg ? (
              <ViewTransition name={artworkName(morph, activePlaylist.uid)} default="none" share="glaze-art-morph">
                <div className="w-full h-full overflow-hidden">
                  <img
                    src={activePlaylist.coverUrl}
                    alt={activePlaylist.name}
                    onError={() => setCoverBrokenUid(activePlaylist.uid)}
                    className="w-full h-full object-cover scale-[1.016]"
                  />
                </div>
              </ViewTransition>
            ) : activePlaylist.isLiked ? (
              <Heart
                className="w-14 h-14 fill-current"
                style={{ color: 'var(--heart-red)' }}
              />
            ) : (
              <Disc3 className="w-14 h-14 opacity-40" style={{ color: 'var(--text-secondary)' }} />
            )}
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <h1
              className="am-display-title text-[26px] xl:text-[30px] font-bold leading-[1.16] truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {activePlaylist.name}
            </h1>

            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[12.5px]">
              <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {PROVIDER_META[provider].name} · {trackCountLabel}
                {!hasProviderCapability(provider, 'library.addToPlaylist') && ' · 只读'}
              </span>
            </div>

            {activePlaylist.description && (
              <p
                className="text-[12.5px] leading-relaxed mt-2 line-clamp-2 max-w-[600px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                {activePlaylist.description}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 mt-5">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void playAll(false)}
                  disabled={displayedTracks.length === 0}
                  data-ripple="accent"
                  className="am-btn-primary qianli-ripple track-list-action"
                >
                  <PlayIcon />
                  <span>{isFiltering ? '播放筛选结果' : '播放全部'}</span>
                </button>

                <button type="button" onClick={() => void playAll(true)} disabled={!displayedTracks.length}
                  className="am-btn-secondary qianli-ripple track-list-action">
                  <ShuffleIcon /><span>随机混排</span>
                </button>

                {canEditActivePlaylist && (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditorModal({ open: true, mode: 'rename' })}
                      className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover cursor-pointer"
                      style={{
                        background: 'var(--surface-1)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--divider)'
                      }}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>重命名</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setEditorModal({ open: true, mode: 'delete' })}
                      data-btn="secondary"
                      data-tone="danger"
                      className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
                      style={{
                        background: 'var(--surface-1)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--divider)'
                      }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>删除</span>
                    </button>
                  </>
                )}

                {canSubscribeActivePlaylist && (
                  <button
                    type="button"
                    onClick={() => void handleToggleSubscribe()}
                    disabled={subscribing}
                    aria-pressed={isSubscribed}
                    className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-50 cursor-pointer"
                    style={{
                      background: isSubscribed ? 'var(--am-accent-soft)' : 'var(--surface-1)',
                      color: isSubscribed ? 'var(--am-accent-text)' : 'var(--text-primary)',
                      border: isSubscribed ? '1px solid var(--am-accent-border)' : '1px solid var(--divider)'
                    }}
                  >
                    {subscribing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : isSubscribed ? (
                      <BookmarkCheck className="w-3.5 h-3.5" />
                    ) : (
                      <BookmarkPlus className="w-3.5 h-3.5" />
                    )}
                    <span>{isSubscribed ? '已收藏' : '收藏歌单'}</span>
                  </button>
                )}
              </div>

              {/* 全歌单通用：macOS 风格排序分段控件 + 歌单内快捷搜索框 */}
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="歌单曲目排序"
                  className="relative isolate glaze-tabs inline-flex items-center p-[3px] rounded-[9px] shrink-0"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  <SlidingPill className="rounded-[7px]" />
                  {SORT_OPTIONS.map((opt) => {
                    const active = sortKey === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        data-active={active ? 'true' : 'false'}
                        onClick={() => handleSelectSort(opt.key)}
                        aria-pressed={active}
                        title={
                          opt.key === 'default'
                            ? '恢复歌单默认顺序'
                            : active
                              ? `按${opt.label}${sortDirection === 'asc' ? '升序' : '降序'}（点击切换方向）`
                              : `按${opt.label}排序`
                        }
                        className="am-segmented-item qianli-press qianli-ripple h-[26px] px-2.5 rounded-[7px] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        style={active ? undefined : { color: 'var(--text-secondary)' }}
                      >
                        <span>{opt.label}</span>
                        {active &&
                          opt.key !== 'default' &&
                          (sortDirection === 'asc' ? (
                            <ArrowUp className="w-3 h-3" />
                          ) : (
                            <ArrowDown className="w-3 h-3" />
                          ))}
                      </button>
                    );
                  })}
                </div>

                <div
                  className="am-search-field h-[34px] w-full sm:w-[216px] lg:w-[248px] max-w-full px-3 rounded-[9px] flex items-center gap-2 transition-colors"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  {loadingMoreTracks && needsAllTracks ? (
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin shrink-0"
                      style={{ color: 'var(--text-secondary)' }}
                    />
                  ) : (
                    <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  )}
                  <input
                    type="text"
                    value={filterQuery}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && filterQuery) {
                        e.preventDefault();
                        e.stopPropagation();
                        setFilterQuery('');
                      }
                    }}
                    placeholder="搜索歌单内歌曲、歌手或专辑…"
                    aria-label={`搜索歌单 ${activePlaylist.name}`}
                    className="flex-1 min-w-0 bg-transparent border-none outline-none text-[12.5px]"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  {isFiltering && (
                    <span
                      className="text-[10.5px] tabular-nums shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {displayedTracks.length}
                    </span>
                  )}
                  {filterQuery && (
                    <button
                      type="button"
                      onClick={() => setFilterQuery('')}
                      title="清空搜索"
                      aria-label="清空歌单内搜索"
                      className="qianli-press-icon qianli-ripple w-5 h-5 rounded-full flex items-center justify-center acrylic-hover shrink-0 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 虚拟化曲目列表 */}
        <div className="px-[calc(var(--stage-gutter)-12px)]">
          {loadingTracks ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在同步歌单曲目…
              </span>
            </div>
          ) : displayedTracks.length === 0 ? (
            isFiltering ? (
              <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-center">
                {loadingMoreTracks || activePlaylistHasMore ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
                    <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                      正在同步剩余曲目以继续搜索（已加载 {activeTracks.length}
                      {activePlaylist.trackCount > 0 ? ` / ${activePlaylist.trackCount}` : ''} 首）…
                    </span>
                  </>
                ) : (
                  <>
                    <Search className="w-7 h-7 opacity-30" style={{ color: 'var(--text-secondary)' }} />
                    <p className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                      未在歌单中找到与「{normalizedQuery}」匹配的歌曲
                    </p>
                    <button
                      type="button"
                      onClick={() => setFilterQuery('')}
                      className="qianli-press qianli-ripple mt-1 h-7 px-3 rounded-lg text-[11.5px] font-medium acrylic-hover cursor-pointer"
                      style={{
                        background: 'var(--surface-1)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--divider)'
                      }}
                    >
                      清空搜索
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                该歌单暂无可显示的曲目
              </div>
            )
          ) : (
            <>
              {needsAllTracks && (loadingMoreTracks || activePlaylistHasMore) && (
                <div
                  className="px-3 pb-2 flex items-center gap-2 text-[11.5px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  <span className="tabular-nums">
                    正在补齐全部曲目以完整{isFiltering ? '匹配' : '排序'}（已加载 {activeTracks.length}
                    {activePlaylist.trackCount > 0 ? ` / ${activePlaylist.trackCount}` : ''} 首）…
                  </span>
                </div>
              )}

              <VirtualTrackList
                tracks={displayedTracks}
                scrollContainerRef={scrollRef}
                currentTrackUid={currentTrackUid}
                isPlaying={isPlaying}
                onPlayTrack={handlePlayRow}
                onEnqueueTrack={handleEnqueueRow}
                onToggleLike={handleToggleLike}
                onTrackContextMenu={handleTrackContextMenu}
                onEndReached={needsAllTracks ? undefined : handleEndReached}
              />

              {!needsAllTracks && activePlaylistHasMore && (
                <div className="py-5 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingMoreTracks}
                    onClick={() => void loadMorePlaylistTracks()}
                    className="qianli-press qianli-ripple h-9 px-5 rounded-xl text-[12px] font-medium inline-flex items-center gap-2 acrylic-hover disabled:opacity-50 cursor-pointer"
                    style={{
                      background: 'var(--surface-1)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--divider)'
                    }}
                  >
                    {loadingMoreTracks && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{loadingMoreTracks ? '正在加载更多曲目…' : '加载更多曲目'}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <PlaylistEditorModal
        open={editorModal.open}
        mode={editorModal.mode}
        playlist={activePlaylist}
        onClose={() => setEditorModal((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
}
