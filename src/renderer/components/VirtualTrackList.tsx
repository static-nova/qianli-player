import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type { UnifiedTrack } from '@shared/types';
import { openTrackContextMenu } from './TrackContextMenu';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { TrackRow } from './TrackRow';

const DEFAULT_ROW_PITCH = 54; // 52px 行高 + 2px 间距
const DEFAULT_OVERSCAN = 8;
const VIRTUALIZE_THRESHOLD = 40;

interface VirtualTrackListProps {
  tracks: UnifiedTrack[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  currentTrackUid: string | null;
  isPlaying: boolean;
  likedIdSet?: ReadonlySet<string>;
  showHeader?: boolean;
  hideAlbumColumn?: boolean;
  onOpenAlbum?: (track: UnifiedTrack) => void;
  onPlayTrack: (track: UnifiedTrack) => void;
  onEnqueueTrack: (track: UnifiedTrack) => void;
  onToggleLike?: (track: UnifiedTrack) => void;
  onCollectTrack?: (track: UnifiedTrack, e: MouseEvent<HTMLButtonElement>) => void;
  onTrackContextMenu?: (track: UnifiedTrack, e: MouseEvent<HTMLDivElement>) => void;
  getTrackMetaLabel?: (track: UnifiedTrack) => string | undefined;
  rowPitch?: number;
  overscan?: number;
  onEndReached?: () => void;
}

export function VirtualTrackList({
  tracks,
  scrollContainerRef,
  currentTrackUid,
  isPlaying,
  likedIdSet,
  showHeader = true,
  hideAlbumColumn = false,
  onOpenAlbum,
  onPlayTrack,
  onEnqueueTrack,
  onToggleLike,
  onCollectTrack,
  onTrackContextMenu,
  getTrackMetaLabel,
  rowPitch = DEFAULT_ROW_PITCH,
  overscan = DEFAULT_OVERSCAN,
  onEndReached
}: VirtualTrackListProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const onEndReachedRef = useRef(onEndReached);
  onEndReachedRef.current = onEndReached;

  const handleDefaultCollect = useCallback(
    (track: UnifiedTrack, e: MouseEvent<HTMLButtonElement>) => {
      if (onCollectTrack) {
        onCollectTrack(track, e);
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      openTrackContextMenu({
        track,
        x: Math.max(8, rect.right - 236),
        y: rect.bottom + 6,
        mode: 'collect',
        onPlay: onPlayTrack
      });
    },
    [onCollectTrack, onPlayTrack]
  );

  const shouldVirtualize = tracks.length > VIRTUALIZE_THRESHOLD;
  const [range, setRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: Math.min(tracks.length, 32)
  });

  useEffect(() => {
    const scrollEl = scrollContainerRef.current;
    if (!scrollEl) return;

    let rafId = 0;

    const updateRange = () => {
      rafId = 0;
      const listEl = listRef.current;
      const vpHeight = scrollEl.clientHeight || 600;
      const scrollTop = scrollEl.scrollTop;

      if (onEndReachedRef.current) {
        const remaining = scrollEl.scrollHeight - (scrollTop + vpHeight);
        if (remaining < 260) {
          onEndReachedRef.current();
        }
      }

      if (!shouldVirtualize || !listEl) return;

      const listRect = listEl.getBoundingClientRect();
      const scrollRect = scrollEl.getBoundingClientRect();
      const listOffsetTop = listRect.top - scrollRect.top + scrollTop;
      const relScrollTop = Math.max(0, scrollTop - listOffsetTop);

      const nextStart = Math.max(0, Math.floor(relScrollTop / rowPitch) - overscan);
      const nextEnd = Math.min(
        tracks.length,
        Math.ceil((relScrollTop + vpHeight) / rowPitch) + overscan
      );

      setRange((prev) =>
        prev.start === nextStart && prev.end === nextEnd
          ? prev
          : { start: nextStart, end: nextEnd }
      );
    };

    const scheduleUpdate = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(updateRange);
      }
    };

    updateRange();
    scrollEl.addEventListener('scroll', scheduleUpdate, { passive: true });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(scheduleUpdate);
      observer.observe(scrollEl);
    }

    return () => {
      scrollEl.removeEventListener('scroll', scheduleUpdate);
      observer?.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [scrollContainerRef, shouldVirtualize, tracks.length, rowPitch, overscan]);

  const lists = useLibraryStore(s => s.playlists.netease);
  const [chosen, choose] = useState<Set<string> | null>(null);
  const anchor = useRef('');
  const [busy, setBusy] = useState(false);
  const cancel = useRef(false);
  useEffect(() => () => { cancel.current = true; }, []);
  const selected = chosen ? tracks.filter(t => chosen.has(t.uid)) : [];
  const selectRow = useCallback((index: number, range: boolean) => {
    if (busy) return;
    const id = tracks[index].uid;
    const start = range ? tracks.findIndex(t => t.uid === anchor.current) : -1;
    if (start < 0) anchor.current = id;
    choose(previous => {
      const next = new Set(previous);
      if (start >= 0) {
        for (let i = Math.min(start,index); i <= Math.max(start,index); i++) next.add(tracks[i].uid);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [tracks, busy]);

  async function collect(id: string) {
    const list = lists.find(p => p.id === id);
    if (!list || busy) return;
    setBusy(true);
    cancel.current = false;
    const epoch = useLibraryStore.getState().accountEpoch;
    const remaining = new Set(selected.map(t => t.uid));
    try {
      for (const track of selected) {
        if (cancel.current || useLibraryStore.getState().accountEpoch !== epoch) break;
        if (track.provider !== 'netease') continue;
        const res = await window.qianliAPI.addTrackToPlaylist('netease', list.id, track.id);
        if (!res.ok || !res.data) break;
        remaining.delete(track.uid);
      }
    } catch { /* 保留未完成项 */ }
    if (useLibraryStore.getState().accountEpoch === epoch) {
      const lib = useLibraryStore.getState();
      if (remaining.size !== selected.length) {
        void lib.fetchPlaylists('netease');
        if (lib.activePlaylist?.uid === list.uid) void lib.loadPlaylistTracks(list);
      }
      useUiStore.getState().showToast('已收藏 ' + (selected.length - remaining.size) + ' 首，未完成 ' + remaining.size + ' 首');
      choose(remaining.size ? remaining : null);
    }
    setBusy(false);
  }

  const headerEl = chosen ? (
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 px-3 py-2 mb-1 rounded-xl bg-[var(--settings-card-bg)] backdrop-blur-xl text-xs">
      <span>已选 {selected.length} 首</span>
      {!busy && <>
        <button onClick={() => choose(new Set(selected.length === tracks.length ? [] : tracks.map(t => t.uid)))}>
          {selected.length === tracks.length ? '取消全选' : '全选'}</button>
        <button disabled={!selected.length} onClick={() => { void usePlayerStore.getState().playTrack(selected[0], selected); choose(null); }}>播放所选</button>
        <button disabled={!selected.length} onClick={() => {
          const count = usePlayerStore.getState().appendQueuePage(selected);
          useUiStore.getState().showToast('已加入队列 ' + count + ' 首');
          choose(null);
        }}>加入队列</button>
        {selected.some(t => t.provider === 'netease') && lists.some(p => p.isMine && !p.isLiked) && (
          <select aria-label="收藏到歌单" className="max-w-36 bg-transparent" value="" onChange={e => void collect(e.target.value)}>
            <option value="" disabled>收藏到歌单</option>
            {lists.filter(p => p.isMine && !p.isLiked).map(p => <option key={p.uid} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </>}
      <button className="ml-auto text-[var(--am-accent-text)]" onClick={() => { if (busy) cancel.current = true; else choose(null); }}>{busy ? '停止收藏' : '完成'}</button>
    </div>
  ) : showHeader && tracks.length > 0 ? (
    <div
      className="flex items-center gap-3 px-3 pb-2 mb-1.5 text-[11px] font-medium select-none"
      style={{
        color: 'var(--text-muted)',
        borderBottom: '1px solid var(--divider)'
      }}
    >
      <span className="w-7 text-center shrink-0">#</span>
      <span className="flex-1 min-w-0">歌曲</span>
      <button type="button" className="text-[var(--am-accent-text)]" title="Ctrl 多选，Shift 连选" onClick={() => choose(new Set())}>多选</button>
      {!hideAlbumColumn && (
        <span className="hidden md:block w-[26%] lg:w-[28%] shrink-0 pr-2">专辑</span>
      )}
      <span className="w-11 text-right shrink-0">时长</span>
    </div>
  ) : null;

  if (!shouldVirtualize) {
    return (
      <div>
        {headerEl}
        <div ref={listRef} className="space-y-0.5">
          {tracks.map((track, idx) => (
            <TrackRow
              key={track.uid}
              track={track}
              index={idx} selected={chosen ? chosen.has(track.uid) : undefined} onSelectRow={selectRow}
              isCurrent={currentTrackUid === track.uid}
              isPlaying={isPlaying}
              isLiked={likedIdSet?.has(track.id) ?? false}
              metaLabel={getTrackMetaLabel?.(track)}
              hideAlbumColumn={hideAlbumColumn}
              onOpenAlbum={onOpenAlbum}
              onPlay={onPlayTrack}
              onEnqueue={onEnqueueTrack}
              onToggleLike={onToggleLike}
              onCollect={handleDefaultCollect}
              onContextMenu={onTrackContextMenu}
            />
          ))}
        </div>
      </div>
    );
  }

  const safeStart = Math.min(range.start, tracks.length);
  const safeEnd = Math.min(Math.max(range.end, safeStart), tracks.length);
  const visibleSlice = tracks.slice(safeStart, safeEnd);

  return (
    <div>
      {headerEl}
      <div
        ref={listRef}
        className="relative"
        style={{ height: tracks.length * rowPitch }}
      >
        <div
          className="absolute inset-x-0 top-0 space-y-0.5"
          style={{ transform: `translate3d(0, ${safeStart * rowPitch}px, 0)` }}
        >
          {visibleSlice.map((track, offset) => {
            const idx = safeStart + offset;
            return (
              <TrackRow
                key={track.uid}
                track={track}
                index={idx} selected={chosen ? chosen.has(track.uid) : undefined} onSelectRow={selectRow}
                isCurrent={currentTrackUid === track.uid}
                isPlaying={isPlaying}
                isLiked={likedIdSet?.has(track.id) ?? false}
                metaLabel={getTrackMetaLabel?.(track)}
                hideAlbumColumn={hideAlbumColumn}
                onOpenAlbum={onOpenAlbum}
                onPlay={onPlayTrack}
                onEnqueue={onEnqueueTrack}
                onToggleLike={onToggleLike}
                onCollect={handleDefaultCollect}
                onContextMenu={onTrackContextMenu}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
