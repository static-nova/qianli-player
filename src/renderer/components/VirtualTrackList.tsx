import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type { UnifiedTrack } from '@shared/types';
import { openTrackContextMenu } from './TrackContextMenu';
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

  if (!shouldVirtualize) {
    return (
      <div ref={listRef} className="space-y-0.5">
        {tracks.map((track, idx) => (
          <TrackRow
            key={track.uid}
            track={track}
            index={idx}
            isCurrent={currentTrackUid === track.uid}
            isPlaying={isPlaying}
            isLiked={likedIdSet?.has(track.id) ?? false}
            metaLabel={getTrackMetaLabel?.(track)}
            onPlay={onPlayTrack}
            onEnqueue={onEnqueueTrack}
            onToggleLike={onToggleLike}
            onCollect={handleDefaultCollect}
            onContextMenu={onTrackContextMenu}
          />
        ))}
      </div>
    );
  }

  const safeStart = Math.min(range.start, tracks.length);
  const safeEnd = Math.min(Math.max(range.end, safeStart), tracks.length);
  const visibleSlice = tracks.slice(safeStart, safeEnd);

  return (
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
              index={idx}
              isCurrent={currentTrackUid === track.uid}
              isPlaying={isPlaying}
              isLiked={likedIdSet?.has(track.id) ?? false}
              metaLabel={getTrackMetaLabel?.(track)}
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
  );
}
