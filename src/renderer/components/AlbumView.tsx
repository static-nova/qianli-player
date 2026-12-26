import { useDisplayedEntry } from './NavigationPage';
import { artworkName, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { PROVIDER_META } from '@shared/providers';
import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Disc3, Loader2, UserRound } from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import type { UnifiedTrack } from '@shared/types';
import { canOpenDetail, useLibraryStore } from '@renderer/stores/library-store';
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
  const morph = useUiStore((s) => s.morphArtwork);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // 首次请求尚未完成时，沿用歌手页已缓存的封面作为转场目标。
  const routeKey = useDisplayedEntry().key;
  const preview = useLibraryStore((s) =>
    morph && s.loadingAlbum && !s.activeAlbum
      ? s.activeArtist?.albums.find((item) =>
          item.uid === morph.uid && `${item.provider}:${item.id}` === routeKey)
      : undefined
  );
  const activeAlbum = useLibraryStore((s) => s.activeAlbum);
  const loadingAlbum = useLibraryStore((s) => s.loadingAlbum);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const openArtist = useLibraryStore((s) => s.openArtist);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const showToast = useUiStore((s) => s.showToast);

  const [brokenUid, setBrokenUid] = useState<string | null>(null);
  const [descExpanded, setDescExpanded] = useState(false);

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
      <div role="status" className="h-full overflow-hidden w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)] pt-3">
        <span className="sr-only">正在加载专辑详情…</span>
        <div className="flex flex-col sm:flex-row sm:items-end gap-6 xl:gap-7 pb-7">
          {preview?.coverUrl && preview.uid !== brokenUid ? (
            <ViewTransition name={artworkName(morph, preview.uid)} default="none" share="glaze-art-morph">
              <div className="w-[164px] h-[164px] xl:w-[196px] xl:h-[196px] rounded-[12px] overflow-hidden shrink-0">
                <img src={preview.coverUrl} alt={preview.name} onError={() => setBrokenUid(preview.uid)}
                  className="w-full h-full object-cover scale-[1.016]" />
              </div>
            </ViewTransition>
          ) : (
            <div className="glaze-skeleton w-[164px] h-[164px] xl:w-[196px] xl:h-[196px] rounded-[12px]" />
          )}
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

  if (!activeAlbum) {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 pb-8 text-center">
        <Disc3 className="w-10 h-10 mb-3 opacity-35" style={{ color: 'var(--text-secondary)' }} />
        <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
          暂无选中的专辑
        </p>
        <p className="text-[12px] mt-1.5" style={{ color: 'var(--text-muted)' }}>
          可在曲目列表、搜索结果、歌手主页或歌曲右键菜单中点击专辑打开
        </p>
      </div>
    );
  }

  const { album, description } = activeAlbum;
  const showCover = Boolean(album.coverUrl) && brokenUid !== album.uid;
  const publishDate = formatPublishDate(album.publishTime);

  const canOpenArtist = canOpenDetail(album.provider, 'artist', album.artistId);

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
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="glaze-reveal w-full max-w-[var(--stage-max-width)] mx-auto">
        {/* Apple Music 风格专辑头部 */}
        <div className="px-[var(--stage-gutter)] pt-3 pb-7 flex flex-col sm:flex-row sm:items-end gap-6 xl:gap-7">
          <div
            className="am-artwork-hero w-[164px] h-[164px] xl:w-[196px] xl:h-[196px] rounded-[12px] overflow-hidden shrink-0 flex items-center justify-center"
            style={{
              background: 'var(--surface-2)'
            }}
          >
            {showCover ? (
              <ViewTransition name={artworkName(morph, album.uid)} default="none" share="glaze-art-morph">
                <div className="w-full h-full overflow-hidden">
                  <img
                    src={album.coverUrl}
                    alt={album.name}
                    onError={() => setBrokenUid(album.uid)}
                    className="w-full h-full object-cover scale-[1.016]"
                  />
                </div>
              </ViewTransition>
            ) : (
              <Disc3 className="w-14 h-14 opacity-40" style={{ color: 'var(--text-secondary)' }} />
            )}
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <h1
              className="am-display-title text-[26px] xl:text-[30px] font-bold leading-[1.16] truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {album.name}
            </h1>
            {activeAlbum.trackNotice && <div role="status" className="mt-2 text-[13px]">
              {activeAlbum.trackNotice}
              <button type="button" data-btn="ghost" className="ml-3 underline cursor-pointer" disabled={loadingAlbum}
                onClick={() => void useLibraryStore.getState().openAlbum(album.id, album.provider)}>
                {loadingAlbum ? '正在加载' : '重试曲目'}
              </button>
            </div>}

            {album.artist && (canOpenArtist ? (
              <button
                type="button"
                onClick={() => void openArtist(album.artistId!, album.provider)}
                className="qianli-press mt-1 inline-flex items-center gap-1.5 text-[16px] font-medium hover:underline cursor-pointer"
                style={{ color: 'var(--am-accent-text)' }}
              >
                <UserRound className="w-4 h-4 shrink-0" />
                <span>{album.artist}</span>
              </button>
            ) : (
              <span
                className="mt-1 inline-flex items-center gap-1.5 text-[15px] font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                <UserRound className="w-4 h-4 shrink-0 opacity-75" aria-hidden="true" />
                <span>{album.artist}</span>
              </span>
            ))}

            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              <span>{PROVIDER_META[album.provider].shortName}专辑</span>
              {publishDate && (
                <>
                  <span>·</span>
                  <span className="tabular-nums">{publishDate} 发行</span>
                </>
              )}
              <span>·</span>
              <span className="tabular-nums">{activeAlbum.trackNotice ? '已找到 ' + tracks.length : tracks.length || album.size || 0} 首曲目</span>
              {loadingAlbum && <Loader2 className="w-3.5 h-3.5 animate-spin ml-1" />}
            </div>

            {description && (
              <div className="mt-2 max-w-[660px]">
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
                    data-btn="ghost"
                    className="text-[11.5px] mt-0.5 font-medium cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--am-accent-text)' }}
                  >
                    {descExpanded ? '收起简介' : '展开全部简介'}
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 mt-5">
              <button
                type="button"
                onClick={handlePlayAll}
                disabled={tracks.length === 0}
                data-ripple="accent"
                className="am-btn-primary qianli-ripple track-list-action"
              >
                <PlayIcon />
                <span>播放全部</span>
              </button>

              <button
                type="button"
                onClick={handleShuffle}
                disabled={tracks.length === 0}
                className="am-btn-secondary qianli-ripple track-list-action"
              >
                <ShuffleIcon />
                <span>随机混排</span>
              </button>
            </div>
          </div>
        </div>

        {/* 曲目列表 */}
        <div className="px-[calc(var(--stage-gutter)-12px)]">
          {tracks.length > 0 ? (
            <VirtualTrackList
              tracks={tracks}
              scrollContainerRef={scrollRef}
              currentTrackUid={currentTrackUid}
              isPlaying={isPlaying}
              hideAlbumColumn
              onPlayTrack={handlePlayRow}
              onEnqueueTrack={handleEnqueueRow}
              onToggleLike={handleToggleLike}
              onTrackContextMenu={handleTrackContextMenu}
            />
          ) : (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              {activeAlbum.trackNotice ? '暂未获取到曲目' : '该专辑暂无可显示的曲目'}
              <button type="button" data-btn="ghost" className="ml-3 underline cursor-pointer" onClick={() => {
                useUiStore.getState().setActiveView('search');
                if (album.provider !== 'local') void useLibraryStore.getState().executeSearch(album.name, 'song', album.provider);
              }}>搜索专辑名</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
