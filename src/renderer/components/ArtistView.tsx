import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Disc3, Loader2, Play, Shuffle, User } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';

type ArtistTab = 'songs' | 'albums';

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatYear(publishTime?: number): string {
  if (!publishTime || publishTime <= 0) return '';
  const year = new Date(publishTime).getFullYear();
  return Number.isFinite(year) && year >= 1900 && year <= 2100 ? String(year) : '';
}

export function ArtistView() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeArtist = useLibraryStore((s) => s.activeArtist);
  const loadingArtist = useLibraryStore((s) => s.loadingArtist);
  const likedIds = useLibraryStore((s) => s.likedIds.netease);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const openAlbum = useLibraryStore((s) => s.openAlbum);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const showToast = useUiStore((s) => s.showToast);

  const [tab, setTab] = useState<ArtistTab>('songs');
  const [descExpanded, setDescExpanded] = useState(false);
  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});

  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);
  const hotTracks = activeArtist?.hotTracks ?? [];
  const albums = activeArtist?.albums ?? [];
  const playableTracks = useMemo(() => hotTracks.filter((t) => t.playable), [hotTracks]);

  const handlePlayRow = useCallback(
    (track: UnifiedTrack) => {
      void playTrack(track, hotTracks);
    },
    [playTrack, hotTracks]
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

  if (loadingArtist && !activeArtist) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-2.5 pb-[104px]">
        <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
        <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
          正在加载歌手主页…
        </span>
      </div>
    );
  }

  if (!activeArtist) {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 pb-[104px] text-center">
        <User className="w-10 h-10 mb-3 opacity-35" style={{ color: 'var(--text-secondary)' }} />
        <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
          暂无选中的歌手
        </p>
        <p className="text-[12px] mt-1.5" style={{ color: 'var(--text-muted)' }}>
          可在搜索结果或歌曲右键菜单中点击「查看歌手」
        </p>
      </div>
    );
  }

  const { artist, briefDesc } = activeArtist;
  const avatarBroken = Boolean(brokenCovers[`avatar:${artist.uid}`]);
  const showAvatar = Boolean(artist.avatarUrl) && !avatarBroken;

  const handlePlayAll = () => {
    const list = playableTracks.length > 0 ? playableTracks : hotTracks;
    if (list.length === 0) return;
    void playTrack(list[0], list);
  };

  const handleShuffle = () => {
    const base = playableTracks.length > 0 ? playableTracks : hotTracks;
    if (base.length === 0) return;
    const shuffled = shuffleCopy(base);
    showToast(`已随机混排 · ${artist.name}`);
    void playTrack(shuffled[0], shuffled);
  };

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="w-full max-w-[1440px] mx-auto">
        {/* 歌手头部 */}
        <div className="px-7 xl:px-10 pt-3 pb-5 flex flex-col sm:flex-row sm:items-end gap-5">
          <div
            className="w-[124px] h-[124px] xl:w-[136px] xl:h-[136px] rounded-full overflow-hidden shrink-0 flex items-center justify-center shadow-lg"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--border-subtle)'
            }}
          >
            {showAvatar ? (
              <img
                src={artist.avatarUrl}
                alt={artist.name}
                onError={() => setBrokenCovers((prev) => ({ ...prev, [`avatar:${artist.uid}`]: true }))}
                className="w-full h-full object-cover"
              />
            ) : (
              <User className="w-12 h-12 opacity-40" style={{ color: 'var(--text-secondary)' }} />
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
                网易云歌手
              </span>
              {artist.musicCount ? (
                <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  单曲 {artist.musicCount}
                </span>
              ) : null}
              {artist.albumCount ? (
                <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  专辑 {artist.albumCount}
                </span>
              ) : null}
              {loadingArtist && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--text-muted)' }} />
              )}
            </div>

            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1
                className="text-[24px] xl:text-[26px] font-bold tracking-tight truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {artist.name}
              </h1>
              {artist.alias && (
                <span className="text-[13px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {artist.alias}
                </span>
              )}
            </div>

            {briefDesc && (
              <div className="mt-1.5 max-w-[680px]">
                <p
                  className={`text-[12px] leading-relaxed ${descExpanded ? '' : 'line-clamp-2'}`}
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {briefDesc}
                </p>
                {briefDesc.length > 90 && (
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

            <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handlePlayAll}
                  disabled={hotTracks.length === 0}
                  data-ripple="accent"
                  className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-40 cursor-pointer"
                  style={{
                    background: 'var(--accent-btn-bg)',
                    color: 'var(--accent-btn-text)'
                  }}
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>播放热门歌曲</span>
                </button>

                <button
                  type="button"
                  onClick={handleShuffle}
                  disabled={hotTracks.length === 0}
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

              <div
                role="tablist"
                aria-label="歌手内容分类"
                className="inline-flex items-center gap-1 p-1 rounded-xl"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'songs'}
                  onClick={() => setTab('songs')}
                  className="qianli-press h-7 px-3 rounded-lg text-[12px] font-medium cursor-pointer"
                  style={
                    tab === 'songs'
                      ? { background: 'var(--pill-active-bg)', color: 'var(--pill-active-text)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  热门歌曲 ({hotTracks.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'albums'}
                  onClick={() => setTab('albums')}
                  className="qianli-press h-7 px-3 rounded-lg text-[12px] font-medium cursor-pointer"
                  style={
                    tab === 'albums'
                      ? { background: 'var(--pill-active-bg)', color: 'var(--pill-active-text)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  专辑 ({albums.length})
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 内容区 */}
        <div className="px-5 xl:px-7">
          {tab === 'songs' ? (
            hotTracks.length > 0 ? (
              <VirtualTrackList
                tracks={hotTracks}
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
              <div className="py-14 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
                暂无该歌手的热门歌曲数据
              </div>
            )
          ) : albums.length > 0 ? (
            <div className="px-2 xl:px-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
              {albums.map((album) => {
                const showImg = Boolean(album.coverUrl) && !brokenCovers[`al:${album.uid}`];
                const year = formatYear(album.publishTime);
                return (
                  <div
                    key={album.uid}
                    onClick={() => void openAlbum(album.id)}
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
                          onError={() =>
                            setBrokenCovers((prev) => ({ ...prev, [`al:${album.uid}`]: true }))
                          }
                          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                        />
                      ) : (
                        <Disc3 className="w-9 h-9 opacity-35" style={{ color: 'var(--text-secondary)' }} />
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
                    <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {year || '专辑'}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-14 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              暂无该歌手的专辑数据
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
