import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Disc3, Loader2, Play, Shuffle, UserRound } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatPublishDate(publishTime?: number): string {
  if (!publishTime || publishTime <= 0) return '';
  const d = new Date(publishTime);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  if (y < 1900 || y > 2100) return '';
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function AlbumView() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeAlbum = useLibraryStore((s) => s.activeAlbum);
  const loadingAlbum = useLibraryStore((s) => s.loadingAlbum);
  const likedIds = useLibraryStore((s) => s.likedIds.netease);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const openArtist = useLibraryStore((s) => s.openArtist);
  const setSearchKeyword = useLibraryStore((s) => s.setSearchKeyword);
  const executeSearch = useLibraryStore((s) => s.executeSearch);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const showToast = useUiStore((s) => s.showToast);

  const [brokenUid, setBrokenUid] = useState<string | null>(null);
  const [descExpanded, setDescExpanded] = useState(false);

  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);
  const tracks = activeAlbum?.tracks ?? [];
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

  if (loadingAlbum && !activeAlbum) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-2.5 pb-[104px]">
        <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
        <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
          正在加载专辑详情…
        </span>
      </div>
    );
  }

  if (!activeAlbum) {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 pb-[104px] text-center">
        <Disc3 className="w-10 h-10 mb-3 opacity-35" style={{ color: 'var(--text-secondary)' }} />
        <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
          暂无选中的专辑
        </p>
        <p className="text-[12px] mt-1.5" style={{ color: 'var(--text-muted)' }}>
          可在搜索结果、歌手主页或歌曲右键菜单中打开专辑
        </p>
      </div>
    );
  }

  const { album, description } = activeAlbum;
  const showCover = Boolean(album.coverUrl) && brokenUid !== album.uid;
  const publishDate = formatPublishDate(album.publishTime);

  const handleOpenArtist = () => {
    if (album.artistId) {
      void openArtist(album.artistId);
      return;
    }
    if (album.artist) {
      setSearchKeyword(album.artist);
      setActiveView('search');
      void executeSearch(album.artist, 'artist');
    }
  };

  const handlePlayAll = () => {
    const list = playableTracks.length > 0 ? playableTracks : tracks;
    if (list.length === 0) return;
    void playTrack(list[0], list);
  };

  const handleShuffle = () => {
    const base = playableTracks.length > 0 ? playableTracks : tracks;
    if (base.length === 0) return;
    const shuffled = shuffleCopy(base);
    showToast(`已随机混排 · ${album.name}`);
    void playTrack(shuffled[0], shuffled);
  };

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="w-full max-w-[1440px] mx-auto">
        {/* 专辑头部 */}
        <div className="px-7 xl:px-10 pt-3 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
          <div
            className="w-[136px] h-[136px] xl:w-[148px] xl:h-[148px] rounded-2xl overflow-hidden shrink-0 flex items-center justify-center shadow-lg"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--border-subtle)'
            }}
          >
            {showCover ? (
              <img
                src={album.coverUrl}
                alt={album.name}
                onError={() => setBrokenUid(album.uid)}
                className="w-full h-full object-cover"
              />
            ) : (
              <Disc3 className="w-12 h-12 opacity-40" style={{ color: 'var(--text-secondary)' }} />
            )}
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span
                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                style={{
                  background: 'var(--badge-netease-bg)',
                  color: 'var(--badge-netease-text)'
                }}
              >
                网易云专辑
              </span>
              {publishDate && (
                <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {publishDate} 发行
                </span>
              )}
              <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {tracks.length || album.size || 0} 首曲目
              </span>
              {loadingAlbum && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--text-muted)' }} />
              )}
            </div>

            <h1
              className="text-[24px] font-semibold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {album.name}
            </h1>

            {album.artist && (
              <button
                type="button"
                onClick={handleOpenArtist}
                className="qianli-press mt-1.5 inline-flex items-center gap-1.5 text-[13px] font-medium hover:opacity-80 cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <UserRound className="w-3.5 h-3.5" />
                <span>{album.artist}</span>
              </button>
            )}

            {description && (
              <div className="mt-1.5 max-w-[660px]">
                <p
                  className={`text-[12px] leading-relaxed ${descExpanded ? '' : 'line-clamp-2'}`}
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {description}
                </p>
                {description.length > 90 && (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((v) => !v)}
                    className="text-[11px] mt-0.5 font-medium cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {descExpanded ? '收起简介' : '展开全部简介'}
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 mt-4">
              <button
                type="button"
                onClick={handlePlayAll}
                disabled={tracks.length === 0}
                data-ripple="accent"
                className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--accent-btn-bg)',
                  color: 'var(--accent-btn-text)'
                }}
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>播放全部</span>
              </button>

              <button
                type="button"
                onClick={handleShuffle}
                disabled={tracks.length === 0}
                className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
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
          </div>
        </div>

        {/* 曲目列表 */}
        <div className="px-5 xl:px-7">
          {tracks.length > 0 ? (
            <VirtualTrackList
              tracks={tracks}
              scrollContainerRef={scrollRef}
              currentTrackUid={currentTrackUid}
              isPlaying={isPlaying}
              likedIdSet={likedIdSet}
              onPlayTrack={handlePlayRow}
              onEnqueueTrack={handleEnqueueRow}
              onToggleLike={handleToggleLike}
              onTrackContextMenu={handleTrackContextMenu}
            />
          ) : (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              该专辑暂无可显示的曲目
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
