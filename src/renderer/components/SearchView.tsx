import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent
} from 'react';
import {
  ArrowUpRight,
  Clock,
  Disc3,
  Flame,
  Link2,
  ListMusic,
  Loader2,
  Music2,
  Play,
  Plus,
  Search,
  Trash2,
  User,
  X
} from 'lucide-react';
import type { SearchType, UnifiedTrack } from '@shared/types';
import { detectShareTarget } from '@shared/share-url';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';

interface SearchViewProps {
  focusSeq: number;
}

interface SuggestEntry {
  key: string;
  label: string;
  sublabel?: string;
  category: 'keyword' | 'song' | 'artist' | 'album' | 'playlist';
  categoryLabel: string;
  query: string;
  targetType?: SearchType;
}

const SEARCH_TABS: Array<{ key: SearchType; label: string }> = [
  { key: 'song', label: '单曲' },
  { key: 'playlist', label: '歌单' },
  { key: 'album', label: '专辑' },
  { key: 'artist', label: '歌手' }
];

function formatCompactCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿`;
  if (count >= 10_000) return `${(count / 10_000).toFixed(count >= 1_000_000 ? 0 : 1)}万`;
  return String(count);
}

function formatYear(publishTime?: number): string {
  if (!publishTime || publishTime <= 0) return '';
  const year = new Date(publishTime).getFullYear();
  return Number.isFinite(year) && year >= 1900 && year <= 2100 ? String(year) : '';
}

export function SearchView({ focusSeq }: SearchViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  const searchKeyword = useLibraryStore((s) => s.searchKeyword);
  const searchType = useLibraryStore((s) => s.searchType);
  const searchResults = useLibraryStore((s) => s.searchResults);
  const searchPlaylists = useLibraryStore((s) => s.searchPlaylists);
  const searchAlbums = useLibraryStore((s) => s.searchAlbums);
  const searchArtists = useLibraryStore((s) => s.searchArtists);
  const searchTotal = useLibraryStore((s) => s.searchTotal);
  const searchHasMore = useLibraryStore((s) => s.searchHasMore);
  const loadingMoreSearch = useLibraryStore((s) => s.loadingMoreSearch);
  const searchHistory = useLibraryStore((s) => s.searchHistory);
  const hotSearches = useLibraryStore((s) => s.hotSearches);
  const loadingHotSearches = useLibraryStore((s) => s.loadingHotSearches);
  const searchSuggest = useLibraryStore((s) => s.searchSuggest);
  const searching = useLibraryStore((s) => s.searching);
  const resolvedShare = useLibraryStore((s) => s.resolvedShare);
  const likedIds = useLibraryStore((s) => s.likedIds.netease);

  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const setSearchKeyword = useLibraryStore((s) => s.setSearchKeyword);
  const setSearchType = useLibraryStore((s) => s.setSearchType);
  const executeSearch = useLibraryStore((s) => s.executeSearch);
  const loadMoreSearchResults = useLibraryStore((s) => s.loadMoreSearchResults);
  const fetchHotSearches = useLibraryStore((s) => s.fetchHotSearches);
  const fetchSearchSuggestions = useLibraryStore((s) => s.fetchSearchSuggestions);
  const removeSearchHistoryItem = useLibraryStore((s) => s.removeSearchHistoryItem);
  const clearSearchHistory = useLibraryStore((s) => s.clearSearchHistory);
  const clearResolvedShare = useLibraryStore((s) => s.clearResolvedShare);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);
  const playPlaylistDirect = useLibraryStore((s) => s.playPlaylistDirect);
  const openArtist = useLibraryStore((s) => s.openArtist);
  const openAlbum = useLibraryStore((s) => s.openAlbum);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeSuggestIdx, setActiveSuggestIdx] = useState(-1);
  const [inputFocused, setInputFocused] = useState(false);
  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});

  const markBroken = useCallback((key: string) => {
    setBrokenCovers((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const detectedShare = useMemo(() => detectShareTarget(searchKeyword), [searchKeyword]);
  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);
  const shareTrack = resolvedShare?.track ?? null;
  const sharePlaylist = resolvedShare?.playlist ?? null;

  // 进入搜索页时自动加载热搜榜
  useEffect(() => {
    void fetchHotSearches();
  }, [fetchHotSearches]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  // 输入态 200ms 防抖拉取联想建议
  useEffect(() => {
    const trimmed = searchKeyword.trim();
    if (!inputFocused || !trimmed || detectedShare) {
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchSearchSuggestions(trimmed);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchKeyword, inputFocused, detectedShare, fetchSearchSuggestions]);

  // 点击搜索框与浮层外部时关闭联想建议
  useEffect(() => {
    if (!suggestOpen) return;
    const handleOutsideClick = (e: globalThis.MouseEvent) => {
      const target = e.target as Node | null;
      if (target && searchBoxRef.current?.contains(target)) return;
      setSuggestOpen(false);
      setActiveSuggestIdx(-1);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [suggestOpen]);

  // 将多分类联想结果展平为可上下键导航的有序列表
  const flatSuggestions = useMemo<SuggestEntry[]>(() => {
    if (!searchSuggest) return [];
    const items: SuggestEntry[] = [];
    for (const song of searchSuggest.songs.slice(0, 4)) {
      items.push({
        key: `song:${song.id}`,
        label: song.name,
        sublabel: song.artist || undefined,
        category: 'song',
        categoryLabel: '单曲',
        query: song.artist ? `${song.name} ${song.artist}` : song.name,
        targetType: 'song'
      });
    }
    for (const artist of searchSuggest.artists.slice(0, 3)) {
      items.push({
        key: `artist:${artist.id}`,
        label: artist.name,
        category: 'artist',
        categoryLabel: '歌手',
        query: artist.name,
        targetType: 'artist'
      });
    }
    for (const album of searchSuggest.albums.slice(0, 3)) {
      items.push({
        key: `album:${album.id}`,
        label: album.name,
        sublabel: album.artist || undefined,
        category: 'album',
        categoryLabel: '专辑',
        query: album.name,
        targetType: 'album'
      });
    }
    for (const pl of searchSuggest.playlists.slice(0, 3)) {
      items.push({
        key: `playlist:${pl.id}`,
        label: pl.name,
        category: 'playlist',
        categoryLabel: '歌单',
        query: pl.name,
        targetType: 'playlist'
      });
    }
    if (items.length === 0) {
      for (const kw of searchSuggest.keywords.slice(0, 8)) {
        items.push({
          key: `kw:${kw}`,
          label: kw,
          category: 'keyword',
          categoryLabel: '搜索',
          query: kw
        });
      }
    }
    return items;
  }, [searchSuggest]);

  useEffect(() => {
    setActiveSuggestIdx(-1);
  }, [flatSuggestions]);

  const showSuggestDropdown =
    suggestOpen && Boolean(searchKeyword.trim()) && !detectedShare && flatSuggestions.length > 0;

  const triggerKeywordSearch = useCallback(
    (word: string, targetType?: SearchType) => {
      setSuggestOpen(false);
      setActiveSuggestIdx(-1);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      void executeSearch(word, targetType);
    },
    [executeSearch]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSuggestOpen(false);
    setActiveSuggestIdx(-1);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    void executeSearch();
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (suggestOpen) {
        e.preventDefault();
        setSuggestOpen(false);
        setActiveSuggestIdx(-1);
      }
      return;
    }

    if (!showSuggestDropdown) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestIdx((prev) => (prev + 1) % flatSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestIdx((prev) => (prev <= 0 ? flatSuggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeSuggestIdx >= 0 && flatSuggestions[activeSuggestIdx]) {
      e.preventDefault();
      const picked = flatSuggestions[activeSuggestIdx];
      triggerKeywordSearch(picked.query, picked.targetType);
    }
  };

  const handlePlayRow = useCallback(
    (track: UnifiedTrack) => {
      void playTrack(track);
    },
    [playTrack]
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
    if (searchType === 'song' && searchHasMore && !loadingMoreSearch && !searching) {
      void loadMoreSearchResults();
    }
  }, [searchType, searchHasMore, loadingMoreSearch, searching, loadMoreSearchResults]);

  const handleTabSwitch = (nextType: SearchType) => {
    setSuggestOpen(false);
    setActiveSuggestIdx(-1);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setSearchType(nextType);
  };

  const trimmedKeyword = searchKeyword.trim();

  const renderSuggestIcon = (category: SuggestEntry['category']) => {
    switch (category) {
      case 'song':
        return <Music2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />;
      case 'artist':
        return <User className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />;
      case 'album':
        return <Disc3 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />;
      case 'playlist':
        return <ListMusic className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />;
      default:
        return <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />;
    }
  };

  const renderLoadMoreFooter = (itemCount: number) => {
    if (itemCount === 0) return null;
    if (loadingMoreSearch) {
      return (
        <div className="py-5 flex items-center justify-center gap-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在加载更多…</span>
        </div>
      );
    }
    if (searchHasMore) {
      return (
        <div className="py-5 flex justify-center">
          <button
            type="button"
            onClick={() => void loadMoreSearchResults()}
            className="qianli-press qianli-ripple h-9 px-5 rounded-full text-[12.5px] font-medium acrylic-hover cursor-pointer"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--divider)',
              color: 'var(--text-primary)'
            }}
          >
            加载更多
          </button>
        </div>
      );
    }
    return (
      <div className="py-5 text-center text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
        已显示全部结果
      </div>
    );
  };

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="w-full max-w-[1440px] mx-auto">
        <div className="px-6 xl:px-10 pt-3 pb-3 space-y-3.5">
          {/* 磨砂搜索栏 + 联想建议浮层 */}
          <div ref={searchBoxRef} className="relative">
            <form onSubmit={handleSubmit} className="flex items-center gap-2.5">
              <div
                className="flex-1 h-11 px-3.5 rounded-2xl flex items-center gap-2.5 transition-colors min-w-0"
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--divider)'
                }}
              >
                <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                <input
                  ref={inputRef}
                  type="text"
                  value={searchKeyword}
                  onFocus={() => {
                    setInputFocused(true);
                    if (searchKeyword.trim() && !detectedShare) {
                      setSuggestOpen(true);
                    }
                  }}
                  onBlur={() => setInputFocused(false)}
                  onKeyDown={handleInputKeyDown}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSearchKeyword(val);
                    setSuggestOpen(Boolean(val.trim()));
                    if (resolvedShare) clearResolvedShare();
                  }}
                  placeholder="搜索网易云歌曲、歌单、专辑、歌手，或粘贴分享链接直达…"
                  className="flex-1 min-w-0 bg-transparent border-none outline-none text-[13.5px]"
                  style={{ color: 'var(--text-primary)' }}
                />
                {searchKeyword && (
                  <button
                    type="button"
                    onClick={() => {
                      setSuggestOpen(false);
                      setActiveSuggestIdx(-1);
                      setSearchKeyword('');
                      clearResolvedShare();
                      void executeSearch('');
                      inputRef.current?.focus();
                    }}
                    aria-label="清空搜索"
                    className="qianli-press-icon qianli-ripple p-1 rounded-full acrylic-hover cursor-pointer shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={searching || !trimmedKeyword}
                data-ripple="accent"
                className="qianli-press qianli-ripple h-11 px-5 rounded-2xl text-[13px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0"
                style={{
                  background: 'var(--accent-btn-bg)',
                  color: 'var(--accent-btn-text)'
                }}
              >
                {searching ? '检索中…' : detectedShare ? '解析直达' : '搜索'}
              </button>
            </form>

            {/* 联想建议浮层 */}
            {showSuggestDropdown && (
              <div
                role="listbox"
                aria-label="搜索联想建议"
                className="absolute left-0 right-0 top-[calc(100%+8px)] z-30 rounded-2xl py-1.5 backdrop-blur-2xl overflow-hidden animate-fade-soft"
                style={{
                  background: 'var(--modal-bg)',
                  border: '1px solid var(--border-subtle)',
                  boxShadow: 'var(--shadow-dock)'
                }}
              >
                {flatSuggestions.map((item, idx) => {
                  const isActive = idx === activeSuggestIdx;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseDown={(e) => {
                        // 阻止触发 input blur 导致点击丢失
                        e.preventDefault();
                      }}
                      onMouseEnter={() => setActiveSuggestIdx(idx)}
                      onClick={() => triggerKeywordSearch(item.query, item.targetType)}
                      className="w-full px-3.5 py-2 flex items-center gap-2.5 text-left transition-colors cursor-pointer"
                      style={{
                        background: isActive ? 'var(--surface-hover)' : 'transparent'
                      }}
                    >
                      {renderSuggestIcon(item.category)}
                      <span
                        className="text-[13px] font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {item.label}
                      </span>
                      {item.sublabel && (
                        <span
                          className="text-[11.5px] truncate min-w-0"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          - {item.sublabel}
                        </span>
                      )}
                      <span
                        className="ml-auto text-[10.5px] px-1.5 py-[1px] rounded-md shrink-0"
                        style={{
                          background: 'var(--pill-bg)',
                          color: 'var(--text-secondary)'
                        }}
                      >
                        {item.categoryLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 分享链接实时识别横幅 */}
          {detectedShare && !resolvedShare && (
            <div
              className="px-4 py-3 rounded-2xl flex items-center justify-between gap-3 animate-fade-soft"
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--divider)'
              }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Link2
                  className="w-4 h-4 shrink-0"
                  style={{ color: 'var(--badge-netease-text)' }}
                />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                    检测到网易云音乐
                    {detectedShare.kind === 'playlist'
                      ? '歌单分享链接'
                      : detectedShare.kind === 'track'
                        ? '单曲分享链接'
                        : '分享短链'}
                  </div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {detectedShare.url}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void executeSearch()}
                disabled={searching}
                data-ripple="accent"
                className="qianli-press qianli-ripple h-8 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                style={{
                  background: 'var(--accent-btn-bg)',
                  color: 'var(--accent-btn-text)'
                }}
              >
                <span>直达解析</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* 已解析的分享直达卡片 */}
          {(shareTrack || sharePlaylist) && (
            <div
              onContextMenu={(e) => {
                if (!shareTrack) return;
                e.preventDefault();
                openTrackContextMenu({
                  track: shareTrack,
                  x: e.clientX,
                  y: e.clientY,
                  onPlay: handlePlayRow
                });
              }}
              className="p-4 rounded-2xl flex items-center justify-between gap-4 animate-fade-soft"
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--border-subtle)'
              }}
            >
              {shareTrack ? (
                <>
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className="w-12 h-12 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
                      style={{ background: 'var(--surface-1)' }}
                    >
                      {shareTrack.coverUrl ? (
                        <img
                          src={shareTrack.coverUrl}
                          alt={shareTrack.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music2 className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-[10px] px-1.5 py-[1px] rounded-md font-medium"
                          style={{
                            background: 'var(--badge-netease-bg)',
                            color: 'var(--badge-netease-text)'
                          }}
                        >
                          分享直达 · 网易云
                        </span>
                      </div>
                      <div
                        className="text-[14px] font-semibold truncate mt-0.5"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {shareTrack.title}
                      </div>
                      <div className="text-[12px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {shareTrack.artists.join(' / ')}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void playTrack(shareTrack)}
                      data-ripple="accent"
                      className="qianli-press qianli-ripple h-8 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      style={{
                        background: 'var(--accent-btn-bg)',
                        color: 'var(--accent-btn-text)'
                      }}
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>立即播放</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addToQueue(shareTrack)}
                      className="qianli-press qianli-ripple h-8 px-3 rounded-xl text-[12px] inline-flex items-center gap-1 cursor-pointer"
                      style={{
                        background: 'var(--pill-bg)',
                        color: 'var(--text-primary)'
                      }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>加入队列</span>
                    </button>
                  </div>
                </>
              ) : sharePlaylist ? (
                <>
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className="w-12 h-12 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
                      style={{ background: 'var(--surface-1)' }}
                    >
                      {sharePlaylist.coverUrl ? (
                        <img
                          src={sharePlaylist.coverUrl}
                          alt={sharePlaylist.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music2 className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
                      )}
                    </div>
                    <div className="min-w-0">
                      <span
                        className="text-[10px] px-1.5 py-[1px] rounded-md font-medium"
                        style={{
                          background: 'var(--badge-netease-bg)',
                          color: 'var(--badge-netease-text)'
                        }}
                      >
                        歌单直达 · 网易云
                      </span>
                      <div
                        className="text-[14px] font-semibold truncate mt-0.5"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {sharePlaylist.name}
                      </div>
                      <div className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                        共 {sharePlaylist.trackCount} 首曲目
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void selectPlaylist(sharePlaylist)}
                    data-ripple="accent"
                    className="qianli-press qianli-ripple h-8 px-4 rounded-xl text-[12px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    style={{
                      background: 'var(--accent-btn-bg)',
                      color: 'var(--accent-btn-text)'
                    }}
                  >
                    <span>打开歌单</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : null}
            </div>
          )}

          {/* 多分类结果 Tab 栏 */}
          {trimmedKeyword && !detectedShare && !resolvedShare && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div
                role="tablist"
                aria-label="搜索结果分类"
                className="inline-flex items-center gap-1 p-1 rounded-xl"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                {SEARCH_TABS.map((tab) => {
                  const active = searchType === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => handleTabSwitch(tab.key)}
                      className={`qianli-press h-7.5 px-3.5 rounded-lg text-[12.5px] font-medium transition-colors cursor-pointer ${
                        active ? '' : 'acrylic-hover'
                      }`}
                      style={
                        active
                          ? {
                              background: 'var(--pill-active-bg)',
                              color: 'var(--pill-active-text)'
                            }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {!searching && searchTotal > 0 && (
                <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  共 {searchTotal.toLocaleString()} 条结果
                </span>
              )}
            </div>
          )}
        </div>

        {/* 主体区域：空搜索词态（历史 + 热搜）或结果态 */}
        <div className="px-6 xl:px-10">
          {!trimmedKeyword && !resolvedShare ? (
            <div className="space-y-6 pt-1 animate-fade-soft">
              {/* 搜索历史 */}
              {searchHistory.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                      <h2
                        className="text-[13.5px] font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        搜索历史
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => clearSearchHistory()}
                      className="qianli-press inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] acrylic-hover cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>清空</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {searchHistory.map((word) => (
                      <div
                        key={word}
                        className="group inline-flex items-center max-w-[240px] rounded-full transition-colors"
                        style={{
                          background: 'var(--surface-1)',
                          border: '1px solid var(--divider)'
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => triggerKeywordSearch(word)}
                          className="qianli-press pl-3 pr-1.5 py-1.5 text-[12px] truncate cursor-pointer"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {word}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSearchHistoryItem(word);
                          }}
                          aria-label={`删除历史 ${word}`}
                          className="pr-2 pl-0.5 py-1.5 opacity-60 hover:opacity-100 cursor-pointer shrink-0"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* 热搜榜 */}
              <section className="space-y-2.5">
                <div className="flex items-center gap-1.5">
                  <Flame className="w-4 h-4" style={{ color: 'var(--badge-netease-text)' }} />
                  <h2
                    className="text-[13.5px] font-semibold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    热搜榜
                  </h2>
                </div>

                {loadingHotSearches && hotSearches.length === 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {Array.from({ length: 8 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="h-12 rounded-xl animate-pulse"
                        style={{ background: 'var(--surface-1)' }}
                      />
                    ))}
                  </div>
                ) : hotSearches.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {hotSearches.slice(0, 20).map((item, idx) => {
                      const rank = idx + 1;
                      const isTop = rank <= 3;
                      const scoreText = formatCompactCount(item.score);
                      return (
                        <button
                          key={`${item.searchWord}-${idx}`}
                          type="button"
                          onClick={() => triggerKeywordSearch(item.searchWord)}
                          className="qianli-press-row qianli-ripple px-3 py-2.5 rounded-xl flex items-center gap-3 text-left acrylic-hover cursor-pointer min-w-0"
                        >
                          <span
                            className={`w-5 text-center text-[13px] tabular-nums shrink-0 ${
                              isTop ? 'font-bold' : 'font-medium'
                            }`}
                            style={{
                              color: isTop ? 'var(--badge-netease-text)' : 'var(--text-muted)'
                            }}
                          >
                            {rank}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`text-[13px] truncate ${isTop ? 'font-semibold' : 'font-medium'}`}
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {item.searchWord}
                              </span>
                              {item.iconType === 1 && (
                                <span
                                  className="text-[9.5px] px-1 py-[1px] rounded font-semibold shrink-0"
                                  style={{
                                    background: 'var(--badge-netease-bg)',
                                    color: 'var(--badge-netease-text)'
                                  }}
                                >
                                  HOT
                                </span>
                              )}
                            </div>
                            {item.content && (
                              <div
                                className="text-[11px] truncate mt-0.5"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {item.content}
                              </div>
                            )}
                          </div>
                          {scoreText && (
                            <span
                              className="text-[11px] tabular-nums shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {scoreText}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-12 text-center space-y-2">
                    <Search
                      className="w-8 h-8 mx-auto opacity-30"
                      style={{ color: 'var(--text-secondary)' }}
                    />
                    <p className="text-[13.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      网易云曲库搜索 · 分享链接直达
                    </p>
                    <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                      输入歌名、歌手或专辑回车搜索，或直接粘贴 music.163.com / 163cn.tv 分享链
                    </p>
                  </div>
                )}
              </section>
            </div>
          ) : searching ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在检索曲库…
              </span>
            </div>
          ) : resolvedShare ? (
            searchResults.length > 0 ? (
              <VirtualTrackList
                tracks={searchResults}
                scrollContainerRef={scrollRef}
                currentTrackUid={currentTrackUid}
                isPlaying={isPlaying}
                likedIdSet={likedIdSet}
                onPlayTrack={handlePlayRow}
                onEnqueueTrack={handleEnqueueRow}
                onToggleLike={handleToggleLike}
                onTrackContextMenu={handleTrackContextMenu}
              />
            ) : null
          ) : searchType === 'song' ? (
            searchResults.length > 0 ? (
              <>
                <VirtualTrackList
                  tracks={searchResults}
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
                {renderLoadMoreFooter(searchResults.length)}
              </>
            ) : (
              <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                按回车开始搜索，或未找到匹配单曲
              </div>
            )
          ) : searchType === 'playlist' ? (
            searchPlaylists.length > 0 ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
                  {searchPlaylists.map((pl) => {
                    const showImg = Boolean(pl.coverUrl) && !brokenCovers[`pl:${pl.uid}`];
                    const playText = formatCompactCount(pl.playCount);
                    const badgeText = playText || (pl.trackCount > 0 ? `${pl.trackCount}首` : '');
                    return (
                      <div
                        key={pl.uid}
                        onClick={() => void selectPlaylist(pl)}
                        className="qianli-card-lift group cursor-pointer min-w-0"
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
                              onError={() => markBroken(`pl:${pl.uid}`)}
                              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                            />
                          ) : (
                            <Disc3
                              className="w-9 h-9 opacity-35"
                              style={{ color: 'var(--text-secondary)' }}
                            />
                          )}
                          {badgeText && (
                            <span className="absolute top-2 right-2 px-1.5 py-[2px] rounded-full text-[9.5px] font-semibold text-white bg-black/45 backdrop-blur-md tabular-nums">
                              {badgeText}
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
                          className="text-[12.5px] font-medium leading-[1.36] line-clamp-2"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {pl.name}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {renderLoadMoreFooter(searchPlaylists.length)}
              </>
            ) : (
              <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                未找到匹配歌单
              </div>
            )
          ) : searchType === 'album' ? (
            searchAlbums.length > 0 ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
                  {searchAlbums.map((album) => {
                    const showImg = Boolean(album.coverUrl) && !brokenCovers[`al:${album.uid}`];
                    const year = formatYear(album.publishTime);
                    return (
                      <div
                        key={album.uid}
                        onClick={() =>
                          album.id ? void openAlbum(album.id) : triggerKeywordSearch(album.name, 'song')
                        }
                        className="qianli-card-lift group cursor-pointer min-w-0"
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
                              src={album.coverUrl}
                              alt={album.name}
                              loading="lazy"
                              onError={() => markBroken(`al:${album.uid}`)}
                              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                            />
                          ) : (
                            <Disc3
                              className="w-9 h-9 opacity-35"
                              style={{ color: 'var(--text-secondary)' }}
                            />
                          )}
                          {album.size && album.size > 0 && (
                            <span className="absolute top-2 right-2 px-1.5 py-[2px] rounded-full text-[9.5px] font-semibold text-white bg-black/45 backdrop-blur-md tabular-nums">
                              {album.size}首
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[12.5px] font-medium truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {album.name}
                        </div>
                        <div
                          className="text-[11px] truncate mt-0.5"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {[album.artist, year].filter(Boolean).join(' · ') || '专辑'}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {renderLoadMoreFooter(searchAlbums.length)}
              </>
            ) : (
              <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                未找到匹配专辑
              </div>
            )
          ) : searchArtists.length > 0 ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {searchArtists.map((artist) => {
                  const showImg = Boolean(artist.avatarUrl) && !brokenCovers[`ar:${artist.uid}`];
                  const metaParts: string[] = [];
                  if (artist.musicCount) metaParts.push(`单曲 ${artist.musicCount}`);
                  if (artist.albumCount) metaParts.push(`专辑 ${artist.albumCount}`);
                  const subtitle = artist.alias || metaParts.join(' · ') || '歌手';
                  return (
                    <div
                      key={artist.uid}
                      onClick={() =>
                        artist.id ? void openArtist(artist.id) : triggerKeywordSearch(artist.name, 'song')
                      }
                      className="qianli-card-lift group cursor-pointer min-w-0 flex flex-col items-center text-center p-3 rounded-2xl transition-colors acrylic-hover"
                      style={{
                        background: 'var(--surface-1)',
                        border: '1px solid var(--divider)'
                      }}
                    >
                      <div
                        className="w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden mb-2.5 flex items-center justify-center shadow-md shrink-0"
                        style={{
                          background: 'var(--surface-2)',
                          border: '1px solid var(--border-subtle)'
                        }}
                      >
                        {showImg ? (
                          <img
                            src={artist.avatarUrl}
                            alt={artist.name}
                            loading="lazy"
                            onError={() => markBroken(`ar:${artist.uid}`)}
                            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.05]"
                          />
                        ) : (
                          <User
                            className="w-9 h-9 opacity-40"
                            style={{ color: 'var(--text-secondary)' }}
                          />
                        )}
                      </div>
                      <div
                        className="w-full text-[13px] font-semibold truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {artist.name}
                      </div>
                      <div
                        className="w-full text-[11px] truncate mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {subtitle}
                      </div>
                    </div>
                  );
                })}
              </div>
              {renderLoadMoreFooter(searchArtists.length)}
            </>
          ) : (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              未找到匹配歌手
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
