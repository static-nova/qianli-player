import { hasProviderCapability, isOnlineProviderId, ONLINE_PROVIDERS, PROVIDER_META } from '@shared/providers';
import { SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { startTransition, useCallback, useMemo, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ListChecks, Play } from 'lucide-react';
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
    let cachedOffsetTop = 0;

    const measureOffset = () => {
      const listEl = listRef.current;
      if (!listEl) return;
      const listRect = listEl.getBoundingClientRect();
      const scrollRect = scrollEl.getBoundingClientRect();
      cachedOffsetTop = listRect.top - scrollRect.top + scrollEl.scrollTop;
    };

    const updateRange = () => {
      rafId = 0;
      const vpHeight = scrollEl.clientHeight || 600;
      const scrollTop = scrollEl.scrollTop;

      if (onEndReachedRef.current) {
        const remaining = scrollEl.scrollHeight - (scrollTop + vpHeight);
        if (remaining < 260) {
          onEndReachedRef.current();
        }
      }

      if (!shouldVirtualize || !listRef.current) return;

      const relScrollTop = Math.max(0, scrollTop - cachedOffsetTop);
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

    const onResize = () => {
      measureOffset();
      scheduleUpdate();
    };

    measureOffset();
    updateRange();
    scrollEl.addEventListener('scroll', scheduleUpdate, { passive: true });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(onResize);
      observer.observe(scrollEl);
    }

    return () => {
      scrollEl.removeEventListener('scroll', scheduleUpdate);
      observer?.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [scrollContainerRef, shouldVirtualize, tracks.length, rowPitch, overscan]);

  const playlists = useLibraryStore(s => s.playlists);
  const likedIdSets = useLibraryStore(s => s.likedIdSets);
  const isLiked = (track: UnifiedTrack) => isOnlineProviderId(track.provider) && likedIdSets[track.provider].has(track.id);
  const [chosen, choose] = useState<Set<string> | null>(null);
  const anchor = useRef('');
  const [busy, setBusy] = useState(false);
  const cancel = useRef(false);
  useEffect(() => () => { cancel.current = true; }, []);
  const selected = useMemo(() => (chosen ? tracks.filter(t => chosen.has(t.uid)) : []), [chosen, tracks]);
  const selectRow = useCallback((index: number, range: boolean) => {
    if (busy) return;
    const id = tracks[index].uid;
    const start = range ? tracks.findIndex(t => t.uid === anchor.current) : -1;
    if (start < 0) anchor.current = id;
    startTransition(() => choose(previous => {
      const next = new Set(previous);
      if (start >= 0) {
        for (let i = Math.min(start,index); i <= Math.max(start,index); i++) next.add(tracks[i].uid);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    }));
  }, [tracks, busy]);

  const lists = ONLINE_PROVIDERS.flatMap(id =>
    hasProviderCapability(id, 'library.addToPlaylist') && selected.some(t => t.provider === id)
      ? playlists[id].filter(p => p.provider === id && p.isMine && !p.isLiked)
      : []
  );

  async function collect(uid: string) {
    const list = lists.find((p) => p.uid === uid);
    if (!list || busy) return;
    setBusy(true);
    cancel.current = false;
    const epoch = useLibraryStore.getState().providerEpochs[list.provider];
    const targets = selected.filter((t) => t.provider === list.provider);
    const retryable = new Set<string>();
    let added = 0;
    let existed = 0;
    let failed = 0;
    let unattempted = 0;
    let hadUnconfirmed = false;
    let stopReason = '';

    for (let i = 0; i < targets.length; i++) {
      if (cancel.current || useLibraryStore.getState().providerEpochs[list.provider] !== epoch) {
        if (useLibraryStore.getState().providerEpochs[list.provider] === epoch) {
          for (let j = i; j < targets.length; j++) retryable.add(targets[j].uid);
        }
        unattempted += targets.length - i;
        stopReason = cancel.current ? '已取消' : '账号已切换';
        break;
      }
      const track = targets[i];
      try {
        const res = await window.qianliAPI.addTrackToPlaylist(list.provider, list.id, track.id);
        if (useLibraryStore.getState().providerEpochs[list.provider] !== epoch) {
          unattempted += targets.length - i - 1;
          stopReason = '账号已切换';
          break;
        }
        if (res.ok && res.data) {
          added++;
          continue;
        }
        const errCode = res.error?.code;
        if (errCode === 'ALREADY_EXISTS') {
          existed++;
          continue;
        }
        if (
          errCode === 'AUTH_REQUIRED' ||
          errCode === 'AUTH_EXPIRED' ||
          errCode === 'RATE_LIMITED' ||
          errCode === 'NETWORK_ERROR'
        ) {
          failed++;
          retryable.add(track.uid);
          for (let j = i + 1; j < targets.length; j++) retryable.add(targets[j].uid);
          unattempted += targets.length - i - 1;
          stopReason = res.error?.message ?? '网络或登录异常';
          break;
        }
        if (errCode === 'WRITE_UNCONFIRMED') {
          hadUnconfirmed = true;
        }
        failed++;
        retryable.add(track.uid);
      } catch {
        if (useLibraryStore.getState().providerEpochs[list.provider] === epoch) {
          failed++;
          retryable.add(track.uid);
          for (let j = i + 1; j < targets.length; j++) retryable.add(targets[j].uid);
          unattempted += targets.length - i - 1;
          stopReason = '请求异常';
        }
        break;
      }
    }

    if (useLibraryStore.getState().providerEpochs[list.provider] === epoch) {
      const lib = useLibraryStore.getState();
      if (added > 0 || hadUnconfirmed) {
        void lib.fetchPlaylists(list.provider);
        if (lib.activePlaylist?.uid === list.uid) void lib.loadPlaylistTracks(lib.activePlaylist);
      }
      const parts = [`已添加 ${added} 首`];
      if (selected.length > targets.length) parts.push(`已跳过其他平台的 ${selected.length - targets.length} 首`);
      if (existed > 0) parts.push(`已存在 ${existed} 首`);
      if (failed > 0) parts.push(`失败 ${failed} 首`);
      if (unattempted > 0) parts.push(`未尝试 ${unattempted} 首`);
      if (stopReason) parts.push(stopReason);
      useUiStore.getState().showToast(parts.join('，'));
      startTransition(() => choose(retryable.size ? retryable : null));
    }
    setBusy(false);
  }

  const headerEl = chosen ? (
    <ViewTransition default="none" enter="glaze-disclosure-in" exit="glaze-disclosure-out">
      <div className="sticky top-0 z-10 mb-1.5 px-3 py-2 rounded-[12px] am-popover-vibrancy am-popover-surface flex flex-wrap items-center gap-2 text-[12px]">
        <span
          className="inline-flex items-center gap-1.5 pr-1 font-semibold tabular-nums"
          style={{ color: 'var(--text-primary)' }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ background: 'var(--am-accent)' }}
            aria-hidden="true"
          />
          <span>已选 {selected.length} 首</span>
        </span>
        {!busy && (
          <>
            <button
              type="button"
              disabled={!selected.length}
              onClick={() => {
                const sourceId =
                  useUiStore.getState().activeView === 'playlist'
                    ? useLibraryStore.getState().activePlaylist?.id
                    : undefined;
                void usePlayerStore
                  .getState()
                  .playTrack(selected[0], selected, sourceId ? { sourceId } : undefined);
                startTransition(() => choose(null));
              }}
              data-ripple="accent"
              className="am-btn-primary qianli-ripple h-7 px-3 rounded-[8px] text-[11.5px] font-semibold inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
            >
              <Play className="w-3 h-3 fill-current" aria-hidden="true" />
              <span>播放所选</span>
            </button>
            <button
              type="button"
              onClick={() =>
                choose(new Set(selected.length === tracks.length ? [] : tracks.map((t) => t.uid)))
              }
              className="qianli-press qianli-ripple h-7 px-2.5 rounded-[8px] text-[11.5px] font-medium acrylic-hover cursor-pointer"
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)'
              }}
            >
              {selected.length === tracks.length ? '取消全选' : '全选'}
            </button>
            <button
              type="button"
              disabled={!selected.length}
              onClick={() => {
                const count = usePlayerStore.getState().appendQueuePage(selected);
                useUiStore.getState().showToast('已加入队列 ' + count + ' 首');
                startTransition(() => choose(null));
              }}
              className="qianli-press qianli-ripple h-7 px-2.5 rounded-[8px] text-[11.5px] font-medium acrylic-hover disabled:opacity-40 cursor-pointer"
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)'
              }}
            >
              加入队列
            </button>
            {lists.length > 0 && (
              <select
                aria-label="收藏到歌单"
                className="am-select h-7 max-w-[156px] rounded-[8px] text-[11.5px] font-medium truncate cursor-pointer"
                value=""
                onChange={(e) => void collect(e.target.value)}
              >
                <option value="" disabled>
                  收藏到歌单
                </option>
                {lists.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {PROVIDER_META[p.provider].shortName} · {p.name}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
        <button
          type="button"
          className="ml-auto qianli-press qianli-ripple h-7 px-3 rounded-[8px] text-[11.5px] font-semibold cursor-pointer"
          style={{
            background: 'var(--am-accent-soft)',
            color: 'var(--am-accent-text)',
            border: '1px solid var(--am-accent-border)'
          }}
          onClick={() => {
            if (busy) cancel.current = true;
            else startTransition(() => choose(null));
          }}
        >
          {busy ? '停止收藏' : '完成'}
        </button>
      </div>
    </ViewTransition>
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
      <button
        type="button"
        className="qianli-press h-[22px] px-2 rounded-[6px] text-[11px] font-medium inline-flex items-center gap-1 acrylic-hover cursor-pointer shrink-0"
        style={{ color: 'var(--text-secondary)' }}
        title="Ctrl 多选，Shift 连选"
        onClick={() => startTransition(() => choose(new Set()))}
      >
        <ListChecks className="w-3 h-3" aria-hidden="true" />
        <span>多选</span>
      </button>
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
              isLiked={isLiked(track)}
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
          style={{ transform: `translateY(${safeStart * rowPitch}px)` }}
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
                isLiked={isLiked(track)}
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
