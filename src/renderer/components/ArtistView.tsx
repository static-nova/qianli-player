import { useDisplayedEntry } from './NavigationPage';
import { SlidingPill } from './SlidingIndicator';
import { artworkName, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { PROVIDER_META } from '@shared/providers';
import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Disc3, Loader2, User } from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import type { UnifiedTrack } from '@shared/types';
import { canOpenDetail, useLibraryStore } from '@renderer/stores/library-store';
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
  const morph = useUiStore((s) => s.morphArtwork);
  const setMorphArtwork = useUiStore((s) => s.setMorphArtwork);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeArtist = useLibraryStore((s) => s.activeArtist);
  const loadingArtist = useLibraryStore((s) => s.loadingArtist);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const openAlbum = useLibraryStore((s) => s.openAlbum);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const showToast = useUiStore((s) => s.showToast);

  const entry = useDisplayedEntry();
  const [tab, changeTab] = useState<ArtistTab>(entry.artistTab ?? 'songs');
  const setTab = (value: ArtistTab) => {
    entry.artistTab = value;
    changeTab(value);
  };
  const [descExpanded, setDescExpanded] = useState(false);
  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});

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
      <div role="status" className="h-full overflow-hidden w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)] pt-3">
        <span className="sr-only">正在加载歌手主页…</span>
        <div className="flex flex-col sm:flex-row sm:items-end gap-6 xl:gap-7 pb-7">
          <div className="glaze-skeleton w-[136px] h-[136px] xl:w-[158px] xl:h-[158px] rounded-full" />
          <div className="flex-1 space-y-4">
            <div className="glaze-skeleton h-8 w-2/3 rounded-lg" />
            <div className="glaze-skeleton h-4 w-1/3 rounded-lg" />
            <div className="glaze-skeleton h-9 w-48 rounded-lg" />
          </div>
        </div>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="glaze-skeleton rounded-lg h-10 mb-3" />
        ))}
      </div>
    );
  }

  if (!activeArtist) {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 pb-8 text-center">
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
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="glaze-reveal w-full max-w-[var(--stage-max-width)] mx-auto">
        {/* Apple Music 风格歌手头部 */}
        <div className="px-[var(--stage-gutter)] pt-3 pb-7 flex flex-col sm:flex-row sm:items-end gap-6">
          <div
            className="am-artwork-hero w-[136px] h-[136px] xl:w-[158px] xl:h-[158px] rounded-full overflow-hidden shrink-0 flex items-center justify-center"
            style={{
              background: 'var(--surface-2)'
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
              <User className="w-14 h-14 opacity-40" style={{ color: 'var(--text-secondary)' }} />
            )}
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1
                className="am-display-title text-[28px] xl:text-[32px] font-bold leading-tight truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {artist.name}
              </h1>
              {artist.alias && (
                <span className="text-[13.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {artist.alias}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              <span className="font-semibold" style={{ color: 'var(--am-accent-text)' }}>
                {PROVIDER_META[artist.provider].shortName}歌手
              </span>
              {artist.musicCount ? (
                <>
                  <span>·</span>
                  <span className="tabular-nums">单曲 {artist.musicCount}</span>
                </>
              ) : null}
              {artist.albumCount ? (
                <>
                  <span>·</span>
                  <span className="tabular-nums">专辑 {artist.albumCount}</span>
                </>
              ) : null}
              {loadingArtist && <Loader2 className="w-3.5 h-3.5 animate-spin ml-1" />}
            </div>

            {briefDesc && (
              <div className="mt-2 max-w-[680px]">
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
                    data-btn="ghost"
                    className="text-[11.5px] mt-0.5 font-medium cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--am-accent-text)' }}
                  >
                    {descExpanded ? '收起简介' : '展开全部简介'}
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 mt-5">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handlePlayAll}
                  disabled={hotTracks.length === 0}
                  data-ripple="accent"
                  className="am-btn-primary qianli-ripple track-list-action"
                >
                  <PlayIcon />
                  <span>播放热门歌曲</span>
                </button>

                <button
                  type="button"
                  onClick={handleShuffle}
                  disabled={hotTracks.length === 0}
                  className="am-btn-secondary qianli-ripple track-list-action"
                >
                  <ShuffleIcon />
                  <span>随机混排</span>
                </button>
              </div>

              <div
                role="tablist"
                aria-label="歌手内容分类"
                className="relative isolate glaze-tabs inline-flex items-center gap-0.5 p-[3px] rounded-[9px]"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <SlidingPill className="rounded-[7px]" />
                <button
                  type="button"
                  role="tab"
                  data-active={tab === 'songs' ? 'true' : 'false'}
                  aria-selected={tab === 'songs'}
                  onClick={() => setTab('songs')}
                  className="am-segmented-item qianli-press h-[26px] px-3 rounded-[7px] text-[12px] font-medium cursor-pointer"
                  style={tab === 'songs' ? undefined : { color: 'var(--text-secondary)' }}
                >
                  热门歌曲 ({hotTracks.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  data-active={tab === 'albums' ? 'true' : 'false'}
                  aria-selected={tab === 'albums'}
                  onClick={() => setTab('albums')}
                  className="am-segmented-item qianli-press h-[26px] px-3 rounded-[7px] text-[12px] font-medium cursor-pointer"
                  style={tab === 'albums' ? undefined : { color: 'var(--text-secondary)' }}
                >
                  专辑 ({albums.length})
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 内容区 */}
        <div className="px-[calc(var(--stage-gutter)-12px)]">
          {tab === 'songs' ? (
            hotTracks.length > 0 ? (
              <VirtualTrackList
                tracks={hotTracks}
                scrollContainerRef={scrollRef}
                currentTrackUid={currentTrackUid}
                isPlaying={isPlaying}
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
            <div className="px-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
              {albums.map((album, index) => {
                const slot = `artist-${artist.uid}-${index}`;
                const showImg = Boolean(album.coverUrl) && !brokenCovers[`al:${album.uid}`];
                const year = formatYear(album.publishTime);
                const albumId = album.id?.trim() ?? '';
                const canOpen = canOpenDetail(album.provider, 'album', albumId);
                const handleOpenAlbumCard = () => {
                  if (!canOpen) return;
                  setMorphArtwork({ uid: album.uid, slot });
                  void openAlbum(albumId, album.provider);
                };
                return (
                  <div
                    key={album.uid}
                    role={canOpen ? "button" : undefined}
                    tabIndex={canOpen ? 0 : undefined}
                    onClick={canOpen ? handleOpenAlbumCard : undefined}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleOpenAlbumCard();
                      }
                    }}
                    className={canOpen ? "qianli-card-lift group cursor-pointer min-w-0 rounded-[10px]" : "min-w-0 rounded-[10px]"}
                  >
                    <div
                      className="am-artwork-ring relative aspect-square rounded-[10px] overflow-hidden mb-2 flex items-center justify-center"
                      style={{
                        background: 'var(--surface-2)'
                      }}
                    >
                      {showImg ? (
                        <ViewTransition name={artworkName(morph, album.uid, slot)} default="none" share="glaze-art-morph">
                          <div className="w-full h-full overflow-hidden">
                            <img
                              src={album.coverUrl}
                              alt={album.name}
                              loading="lazy"
                              onError={() =>
                                setBrokenCovers((prev) => ({ ...prev, [`al:${album.uid}`]: true }))
                              }
                              className="w-full h-full object-cover scale-[1.016] transition-transform duration-500 group-hover:scale-[1.04]"
                            />
                          </div>
                        </ViewTransition>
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
