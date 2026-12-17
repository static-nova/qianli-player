import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Disc3, Heart, Loader2, Play, Search, Shuffle, X } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { filterPlaylistTracks, useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { VirtualTrackList } from './VirtualTrackList';

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function PlaylistView() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const statuses = useAuthStore((s) => s.statuses);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const activeTracks = useLibraryStore((s) => s.activeTracks);
  const activePlaylistHasMore = useLibraryStore((s) => s.activePlaylistHasMore);
  const loadingTracks = useLibraryStore((s) => s.loadingTracks);
  const loadingMoreTracks = useLibraryStore((s) => s.loadingMoreTracks);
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

  // 切换歌单时清空歌单内搜索词
  useEffect(() => {
    setFilterQuery('');
  }, [activePlaylist?.uid]);

  const isLikedPlaylist = Boolean(activePlaylist?.isLiked);
  const normalizedQuery = isLikedPlaylist ? filterQuery.trim() : '';
  const isFiltering = normalizedQuery.length > 0;

  // 在「我喜欢的音乐」内输入搜索词时，若仍有未加载分页，自动在后台补齐全部曲目以免漏搜
  useEffect(() => {
    if (isFiltering && activePlaylistHasMore && !loadingTracks) {
      void loadAllActivePlaylistTracks();
    }
  }, [isFiltering, activePlaylistHasMore, loadingTracks, loadAllActivePlaylistTracks]);

  const displayedTracks = useMemo(
    () => (isFiltering ? filterPlaylistTracks(activeTracks, normalizedQuery) : activeTracks),
    [activeTracks, isFiltering, normalizedQuery]
  );

  const playableTracks = useMemo(
    () => displayedTracks.filter((t) => t.playable),
    [displayedTracks]
  );

  const handlePlayRow = useCallback(
    (track: UnifiedTrack) => {
      void playTrack(track, activeTracks);
    },
    [playTrack, activeTracks]
  );

  const handleEnqueueRow = useCallback(
    (track: UnifiedTrack) => {
      addToQueue(track);
    },
    [addToQueue]
  );

  const handleEndReached = useCallback(() => {
    if (activePlaylistHasMore && !loadingMoreTracks) {
      void loadMorePlaylistTracks();
    }
  }, [activePlaylistHasMore, loadingMoreTracks, loadMorePlaylistTracks]);

  const anyLoggedIn = statuses.netease.loggedIn;

  // 未登录且无已选歌单时的简约欢迎引导
  if (!activePlaylist && !anyLoggedIn) {
    return (
      <div className="h-full overflow-y-auto thin-scroll flex flex-col items-center justify-center px-8 pb-[104px] text-center animate-fade-soft">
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
          连接你的网易云音乐账号，同步歌单与每日推荐，在全屏流光歌词中静享高品音源。
        </p>

        <div className="flex flex-wrap items-center justify-center gap-3 mt-7">
          <button
            type="button"
            onClick={() => openAuthModal('netease')}
            data-ripple="accent"
            className="qianli-press qianli-ripple h-10 px-5 rounded-xl text-[13px] font-medium flex items-center gap-2 hover:opacity-90 cursor-pointer"
            style={{
              background: 'var(--accent-btn-bg)',
              color: 'var(--accent-btn-text)'
            }}
          >
            <span
              className="w-4 h-4 rounded-[5px] inline-flex items-center justify-center text-[10px] font-semibold"
              style={{ background: '#e11d48', color: '#ffffff' }}
            >
              云
            </span>
            <span>扫码登录网易云</span>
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
      <div className="h-full flex flex-col items-center justify-center px-8 pb-[104px] text-center">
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

  const handlePlayAll = () => {
    const list = playableTracks.length > 0 ? playableTracks : displayedTracks;
    if (list.length === 0) return;
    void playTrack(list[0], list);
  };

  const handleShufflePlay = () => {
    const base = playableTracks.length > 0 ? playableTracks : displayedTracks;
    if (base.length === 0) return;
    const shuffled = shuffleCopy(base);
    showToast(isFiltering ? `已随机混排 · 筛选结果 (${shuffled.length} 首)` : `已随机混排 · ${activePlaylist.name}`);
    void playTrack(shuffled[0], shuffled);
  };

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="w-full max-w-[1440px] mx-auto">
        {/* 大留白歌单头部 */}
        <div className="px-8 xl:px-10 pt-3 pb-6 flex items-end gap-6">
          <div
            className="w-[140px] h-[140px] rounded-2xl overflow-hidden shrink-0 flex items-center justify-center shadow-lg"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--border-subtle)'
            }}
          >
            {showCoverImg ? (
              <img
                src={activePlaylist.coverUrl}
                alt={activePlaylist.name}
                onError={() => setCoverBrokenUid(activePlaylist.uid)}
                className="w-full h-full object-cover"
              />
            ) : activePlaylist.isLiked ? (
              <Heart
                className="w-12 h-12"
                style={{ color: 'var(--badge-netease-text)' }}
              />
            ) : (
              <Disc3 className="w-12 h-12 opacity-40" style={{ color: 'var(--text-secondary)' }} />
            )}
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
                网易云音乐
              </span>
              {activePlaylist.isLiked && (
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full"
                  style={{ background: 'var(--pill-bg)', color: 'var(--text-secondary)' }}
                >
                  我喜欢
                </span>
              )}
              <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {trackCountLabel}
              </span>
            </div>

            <h1
              className="text-[24px] font-semibold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {activePlaylist.name}
            </h1>

            {activePlaylist.description && (
              <p
                className="text-[12.5px] mt-1.5 line-clamp-2 max-w-[560px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                {activePlaylist.description}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handlePlayAll}
                  disabled={displayedTracks.length === 0}
                  data-ripple="accent"
                  className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-40 cursor-pointer"
                  style={{
                    background: 'var(--accent-btn-bg)',
                    color: 'var(--accent-btn-text)'
                  }}
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{isFiltering ? '播放筛选结果' : '播放全部'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleShufflePlay}
                  disabled={displayedTracks.length === 0}
                  className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-40 cursor-pointer"
                  style={{
                    background: 'var(--surface-2)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>随机混排</span>
                </button>
              </div>

              {/* 我喜欢的音乐：歌单内快捷搜索框 */}
              {isLikedPlaylist && (
                <div
                  className="h-9 w-full sm:w-[260px] lg:w-[290px] px-3 rounded-xl flex items-center gap-2 transition-colors"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  {loadingMoreTracks && isFiltering ? (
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
                        e.stopPropagation();
                        setFilterQuery('');
                      }
                    }}
                    placeholder="搜索歌单内歌曲、歌手或专辑…"
                    aria-label="搜索我喜欢的音乐"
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
              )}
            </div>
          </div>
        </div>

        {/* 虚拟化曲目列表 */}
        <div className="px-5 xl:px-7">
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
              {isFiltering && (loadingMoreTracks || activePlaylistHasMore) && (
                <div
                  className="px-3 pb-2 flex items-center gap-2 text-[11.5px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  <span className="tabular-nums">
                    正在补齐全部曲目以完整匹配（已加载 {activeTracks.length}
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
                onEndReached={isFiltering ? undefined : handleEndReached}
              />

              {!isFiltering && activePlaylistHasMore && (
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
    </div>
  );
}
