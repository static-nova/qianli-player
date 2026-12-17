import { useCallback, useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { ArrowUpRight, Link2, Loader2, Music2, Play, Plus, Search, X } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { detectShareTarget } from '@shared/share-url';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';

interface SearchViewProps {
  focusSeq: number;
}

export function SearchView({ focusSeq }: SearchViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const searchKeyword = useLibraryStore((s) => s.searchKeyword);
  const searchResults = useLibraryStore((s) => s.searchResults);
  const searching = useLibraryStore((s) => s.searching);
  const resolvedShare = useLibraryStore((s) => s.resolvedShare);
  const likedIds = useLibraryStore((s) => s.likedIds.netease);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const setSearchKeyword = useLibraryStore((s) => s.setSearchKeyword);
  const executeSearch = useLibraryStore((s) => s.executeSearch);
  const clearResolvedShare = useLibraryStore((s) => s.clearResolvedShare);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const detectedShare = useMemo(() => detectShareTarget(searchKeyword), [searchKeyword]);
  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);
  const shareTrack = resolvedShare?.track ?? null;
  const sharePlaylist = resolvedShare?.playlist ?? null;

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch();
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

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="w-full max-w-[1440px] mx-auto">
        <div className="px-7 xl:px-10 pt-3 pb-4 space-y-4">
          {/* 磨砂搜索栏 */}
          <form onSubmit={handleSubmit} className="relative flex items-center gap-2.5">
            <div
              className="flex-1 h-11 px-3.5 rounded-2xl flex items-center gap-2.5 transition-colors"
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
                onChange={(e) => {
                  setSearchKeyword(e.target.value);
                  if (resolvedShare) clearResolvedShare();
                }}
                placeholder="搜索网易云歌曲、歌手，或粘贴分享链接直达…"
                className="flex-1 bg-transparent border-none outline-none text-[13.5px]"
                style={{ color: 'var(--text-primary)' }}
              />
              {searchKeyword && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchKeyword('');
                    clearResolvedShare();
                    void executeSearch('');
                    inputRef.current?.focus();
                  }}
                  aria-label="清空搜索"
                  className="qianli-press-icon qianli-ripple p-1 rounded-full acrylic-hover cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={searching || !searchKeyword.trim()}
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
        </div>

        {/* 结果区域 */}
        <div className="px-5 xl:px-8">
          {searching ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在检索曲库…
              </span>
            </div>
          ) : searchResults.length > 0 ? (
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
          ) : !searchKeyword.trim() ? (
            <div className="py-16 text-center space-y-2">
              <Search className="w-8 h-8 mx-auto opacity-30" style={{ color: 'var(--text-secondary)' }} />
              <p className="text-[13.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                网易云曲库搜索 · 分享链接直达
              </p>
              <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                输入歌名或歌手回车搜索，或直接粘贴 music.163.com / 163cn.tv 分享链
              </p>
            </div>
          ) : !resolvedShare ? (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              按回车开始搜索，或未找到匹配结果
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
