import { prefersReducedMotion } from '@renderer/utils/view-transition';
import { useLayoutEffect, useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { QueueShelf } from './QueueShelf';
import { GripVertical, Music2, Play, Trash2, X } from 'lucide-react';
import { PROVIDER_META } from '@shared/providers';
import type { UnifiedTrack } from '@shared/types';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useActiveQueue } from '@renderer/stores/use-active-queue';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';
import { closeTrackContextMenu, openTrackContextMenu } from './TrackContextMenu';

const CLOSE_DURATION_MS = 250;
const QUEUE_ROW_PITCH = 56; // 54px 行高 + 2px 间距
const QUEUE_OVERSCAN = 8;
const QUEUE_VIRTUALIZE_THRESHOLD = 40;



function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function QueueDrawer() {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);

  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const reorderQueueItem = usePlayerStore((s) => s.reorderQueueItem);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const { activeProvider, items, currentTrack, currentIndex } = useActiveQueue();
  const currentTrackUid = currentTrack?.uid ?? null;
  const hasMixedOnlineProviders =
    new Set(items.filter((item) => item.track.provider !== 'local').map((item) => item.track.provider)).size > 1;

  const { rendered, stateAttr } = usePresence(queueOpen, CLOSE_DURATION_MS);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowTops = useRef<Map<HTMLElement, number> | null>(null);

  useLayoutEffect(() => {
    const previous = rowTops.current;
    rowTops.current = null;
    if (!previous || prefersReducedMotion()) return;
    for (const [row, top] of previous) {
      if (!row.isConnected) continue;
      const delta = top - row.getBoundingClientRect().top;
      if (delta) row.animate?.(
        [{ transform: `translate3d(0, ${delta}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
        { duration: 240, easing: getComputedStyle(row).getPropertyValue('--spring-gentle').trim() || 'ease-out' }
      );
    }
  });

  const draggingQueueIndexRef = useRef<number | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const currentIndexRef = useRef(currentIndex);
  currentIndexRef.current = currentIndex;

  const [draggingQueueIndex, setDraggingQueueIndex] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<{
    queueIndex: number;
    position: 'before' | 'after';
  } | null>(null);
  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});

  const shouldVirtualize = items.length > QUEUE_VIRTUALIZE_THRESHOLD;
  const [range, setRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: Math.min(items.length, 28)
  });

  const syncVisibleRange = useCallback(() => {
    const container = listRef.current;
    if (!container || !shouldVirtualize) return;
    const vpHeight = container.clientHeight || 480;
    const scrollTop = Math.max(0, container.scrollTop - 8);
    const nextStart = Math.max(0, Math.floor(scrollTop / QUEUE_ROW_PITCH) - QUEUE_OVERSCAN);
    const nextEnd = Math.min(
      items.length,
      Math.ceil((scrollTop + vpHeight) / QUEUE_ROW_PITCH) + QUEUE_OVERSCAN
    );
    setRange((prev) =>
      prev.start === nextStart && prev.end === nextEnd ? prev : { start: nextStart, end: nextEnd }
    );
  }, [items.length, shouldVirtualize]);

  const syncVisibleRangeRef = useRef(syncVisibleRange);
  syncVisibleRangeRef.current = syncVisibleRange;

  // 订阅滚动与容器尺寸变化，驱动虚拟化窗口
  useEffect(() => {
    if (!rendered) return;
    const container = listRef.current;
    if (!container) return;

    let rafId = 0;
    const schedule = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          syncVisibleRange();
        });
      }
    };

    syncVisibleRange();
    container.addEventListener('scroll', schedule, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(schedule);
      observer.observe(container);
    }

    return () => {
      container.removeEventListener('scroll', schedule);
      observer?.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [rendered, syncVisibleRange]);

  // 仅在抽屉打开或当前播放曲目切换时自动居中定位，避免删除/新增曲目或拖拽排序时跳动滚动条
  useEffect(() => {
    if (!queueOpen || !rendered) return;
    const container = listRef.current;
    if (!container) return;
    const targetQueueIndex = currentIndexRef.current;
    const activeDisplayIdx = itemsRef.current.findIndex((it) => it.queueIndex === targetQueueIndex);
    if (activeDisplayIdx < 0) return;

    const targetTop =
      activeDisplayIdx * QUEUE_ROW_PITCH - (container.clientHeight - QUEUE_ROW_PITCH) / 2;
    container.scrollTop = Math.max(0, targetTop);
    syncVisibleRangeRef.current();
  }, [queueOpen, rendered, currentTrackUid]);

  const clearDragState = useCallback(() => {
    draggingQueueIndexRef.current = null;
    setDraggingQueueIndex(null);
    setDragOver(null);
  }, []);

  // 虚拟化列表滚出源节点后兜底监听全局 dragend，防止取消拖拽残留高亮状态
  useEffect(() => {
    if (draggingQueueIndex === null) return;
    window.addEventListener('dragend', clearDragState);
    return () => window.removeEventListener('dragend', clearDragState);
  }, [draggingQueueIndex, clearDragState]);

  if (!rendered) return null;

  const providerMeta = activeProvider ? PROVIDER_META[activeProvider] : null;

  const handleRowDragStart = (queueIndex: number, e: DragEvent<HTMLDivElement>) => {
    closeTrackContextMenu();
    draggingQueueIndexRef.current = queueIndex;
    setDraggingQueueIndex(queueIndex);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', String(queueIndex));
    } catch {
      // 忽略部分环境不支持 setData
    }
  };

  const handleRowDragOver = (queueIndex: number, e: DragEvent<HTMLDivElement>) => {
    const fromIdx = draggingQueueIndexRef.current;
    if (fromIdx === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    // 拖拽贴近抽屉顶部或底部边缘时平滑辅助滚动
    const container = listRef.current;
    if (container) {
      const cRect = container.getBoundingClientRect();
      if (e.clientY - cRect.top < 36) {
        container.scrollTop = Math.max(0, container.scrollTop - 10);
      } else if (cRect.bottom - e.clientY < 36) {
        container.scrollTop += 10;
      }
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDragOver((prev) =>
      prev && prev.queueIndex === queueIndex && prev.position === position
        ? prev
        : { queueIndex, position }
    );
  };

  const handleRowDrop = (targetQueueIndex: number, e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rawFrom = draggingQueueIndexRef.current;
    const fallbackFrom = Number(e.dataTransfer.getData('text/plain'));
    const fromIdx = rawFrom !== null ? rawFrom : Number.isInteger(fallbackFrom) ? fallbackFrom : null;
    if (fromIdx === null) {
      clearDragState();
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    const rawInsert = position === 'after' ? targetQueueIndex + 1 : targetQueueIndex;
    const toIdx = fromIdx < rawInsert ? rawInsert - 1 : rawInsert;
    if (toIdx !== fromIdx) {
      const list = listRef.current;
      if (list && !prefersReducedMotion()) {
        const bounds = list.getBoundingClientRect();
        const tops = new Map<HTMLElement, number>();
        for (const row of list.querySelectorAll<HTMLElement>('[data-queue-row]')) {
          const { top, bottom } = row.getBoundingClientRect();
          if (top >= bounds.bottom || tops.size >= 25) break;
          if (bottom > bounds.top) tops.set(row, top);
        }
        rowTops.current = tops;
      }
      reorderQueueItem(fromIdx, toIdx);
    }
    clearDragState();
  };

  const handleRowContextMenu = (
    track: UnifiedTrack,
    queueIndex: number,
    e: MouseEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    openTrackContextMenu({
      track,
      x: e.clientX,
      y: e.clientY,
      onPlay: () => void playIndex(queueIndex),
      onRemoveFromQueue: (t) => removeFromQueue(t.uid)
    });
  };

  const renderRow = (track: UnifiedTrack, queueIndex: number, displayIdx: number) => {
    const isCurrent = queueIndex === currentIndex;
    const isDragging = draggingQueueIndex === queueIndex;
    const showTopIndicator =
      dragOver !== null &&
      dragOver.queueIndex === queueIndex &&
      dragOver.position === 'before' &&
      draggingQueueIndex !== queueIndex;
    const showBottomIndicator =
      dragOver !== null &&
      dragOver.queueIndex === queueIndex &&
      dragOver.position === 'after' &&
      draggingQueueIndex !== queueIndex;
    const showCover = Boolean(track.coverUrl) && !brokenCovers[track.uid];

    return (
      <div
        key={track.uid}
        data-queue-row=""
        role="button"
        tabIndex={0}
        draggable
        data-current={isCurrent ? 'true' : 'false'}
        onClick={() => void playIndex(queueIndex)}
        onContextMenu={(e) => handleRowContextMenu(track, queueIndex, e)}
        onDragStart={(e) => handleRowDragStart(queueIndex, e)}
        onDragOver={(e) => handleRowDragOver(queueIndex, e)}
        onDrop={(e) => handleRowDrop(queueIndex, e)}
        onDragEnd={clearDragState}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void playIndex(queueIndex);
          }
        }}
        className={`qianli-press-row qianli-ripple group relative h-[54px] px-2 rounded-[9px] flex items-center gap-2 cursor-pointer transition-opacity ${
          isDragging ? 'opacity-45' : ''
        }`}
      >
        {showTopIndicator && (
          <div
            className="glaze-drop-line pointer-events-none absolute inset-x-2 top-0 h-[2px] rounded-full z-10"
            style={{ background: 'var(--am-accent)' }}
          />
        )}
        {showBottomIndicator && (
          <div
            className="glaze-drop-line pointer-events-none absolute inset-x-2 bottom-0 h-[2px] rounded-full z-10"
            style={{ background: 'var(--am-accent)' }}
          />
        )}

        {/* 拖拽手柄 */}
        <span
          title="拖拽调整播放顺序"
          aria-hidden="true"
          className="w-3.5 shrink-0 flex items-center justify-center opacity-30 group-hover:opacity-80 cursor-grab active:cursor-grabbing transition-opacity"
          style={{ color: 'var(--text-muted)' }}
        >
          <GripVertical className="w-3.5 h-3.5" />
        </span>

        {/* 序号 / 播放动效 */}
        <div className="w-5 shrink-0 flex items-center justify-center">
          {isCurrent && isPlaying ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                usePlayerStore.getState().togglePlay();
              }}
              title="暂停"
              aria-label={`暂停 ${track.title}`}
              className="qianli-press-icon w-5 h-5 rounded-[5px] flex items-center justify-center cursor-pointer"
            >
              <span className="flex items-end gap-[2px] h-3" aria-hidden="true">
                <span
                  className="w-[2px] h-full rounded-full eq-bar-1"
                  style={{ background: 'var(--am-accent)' }}
                />
                <span
                  className="w-[2px] h-full rounded-full eq-bar-2"
                  style={{ background: 'var(--am-accent)' }}
                />
                <span
                  className="w-[2px] h-full rounded-full eq-bar-3"
                  style={{ background: 'var(--am-accent)' }}
                />
              </span>
            </button>
          ) : isCurrent ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                usePlayerStore.getState().togglePlay();
              }}
              title="继续播放"
              aria-label={`继续播放 ${track.title}`}
              className="glaze-hover-swap qianli-press-icon w-5 h-5 rounded-[5px] cursor-pointer"
            >
              <span
                className="text-[11px] tabular-nums"
                style={{ color: 'var(--am-accent-text)' }}
              >
                {displayIdx + 1}
              </span>
              <Play
                className="w-3 h-3 fill-current"
                style={{ color: 'var(--am-accent)' }}
              />
            </button>
          ) : (
            <span
              className="text-[11px] tabular-nums"
              style={{ color: 'var(--text-muted)' }}
            >
              {displayIdx + 1}
            </span>
          )}
        </div>

        {/* 封面缩略图 */}
        <div
          className="w-9 h-9 rounded-[6px] overflow-hidden shrink-0 flex items-center justify-center"
          style={{
            background: 'var(--surface-1)',
            boxShadow: 'inset 0 0 0 1px var(--artwork-ring)'
          }}
        >
          {showCover ? (
            <img
              src={track.coverUrl}
              alt=""
              loading="lazy"
              draggable={false}
              onError={() =>
                setBrokenCovers((prev) => (prev[track.uid] ? prev : { ...prev, [track.uid]: true }))
              }
              className="w-full h-full object-cover"
            />
          ) : (
            <Music2 className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
          )}
        </div>

        {/* 曲名与歌手 */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`text-[12.5px] truncate ${isCurrent ? 'font-semibold' : 'font-medium'}`}
              style={{ color: isCurrent ? 'var(--am-accent-text)' : 'var(--text-primary)' }}
            >
              {track.title}
            </span>
            {track.provider === 'local' && (
              <span
                className="text-[9.5px] px-1 py-[1px] rounded font-medium shrink-0"
                style={{
                  background: 'var(--badge-local-bg)',
                  color: 'var(--badge-local-text)'
                }}
              >
                本地
              </span>
            )}
            {track.provider !== 'local' && hasMixedOnlineProviders && (
              <span
                className="text-[9.5px] px-1 py-[1px] rounded font-medium shrink-0"
                style={{
                  background: PROVIDER_META[track.provider].badgeBg,
                  color: PROVIDER_META[track.provider].badgeText
                }}
              >
                {PROVIDER_META[track.provider].shortName}
              </span>
            )}
            {track.isPreviewOnly && (
              <span
                className="text-[9.5px] px-1 py-[1px] rounded font-medium shrink-0"
                style={{
                  background: 'var(--badge-preview-bg)',
                  color: 'var(--badge-preview-text)'
                }}
              >
                试听
              </span>
            )}
          </div>
          <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
            {track.artists.join(' / ') || '未知歌手'}
          </div>
        </div>

        {/* 时长（悬停时切换为移除按钮，避免窄抽屉拥挤） */}
        <div className="glaze-hover-swap shrink-0">
          <span
            className="text-[11px] tabular-nums shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            {formatDuration(track.durationMs)}
          </span>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              removeFromQueue(track.uid);
            }}
            title="从列表移除"
            aria-label={`从列表移除 ${track.title}`}
            className="qianli-press-icon qianli-ripple w-6 h-6 rounded-md flex items-center justify-center acrylic-hover shrink-0 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const safeStart = Math.min(range.start, items.length);
  const safeEnd = Math.min(Math.max(range.end, safeStart), items.length);
  const visibleSlice = shouldVirtualize ? items.slice(safeStart, safeEnd) : items;

  return (
    <>
      {/* 轻薄点击遮罩 */}
      <div
        data-state={stateAttr}
        className="queue-backdrop fixed inset-0 z-20"
        onClick={() => setQueueOpen(false)}
        aria-hidden="true"
      />

      {/* 右下角锚定展开的 Apple Music 风格磨砂播放列表抽屉 */}
      <aside
        data-state={stateAttr}
        aria-label={providerMeta ? `${providerMeta.name}播放列表` : '播放列表'}
        className="queue-drawer-panel am-glass-vibrancy fixed top-[56px] right-4 bottom-[80px] w-[352px] xl:w-[392px] rounded-[16px] z-30 flex flex-col overflow-hidden"
        style={{
          background: 'var(--modal-bg)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
        }}
      >
        {/* 头部 */}
        <div
          className="px-4 py-3.5 flex items-center justify-between shrink-0"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                播放列表
              </h2>
              <span
                className="text-[11px] px-1.5 py-0.5 rounded-md tabular-nums"
                style={{ background: 'var(--pill-bg)', color: 'var(--text-secondary)' }}
              >
                {items.length}
              </span>
            </div>
            {providerMeta ? (
              <div className="flex items-center gap-1.5 mt-1">
                <span
                  className="text-[10px] px-1.5 py-[1px] rounded-md font-medium"
                  style={{
                    background: providerMeta.badgeBg,
                    color: providerMeta.badgeText
                  }}
                >
                  {providerMeta.name}
                </span>
                {items.length > 1 && (
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    支持拖拽排序 · 右键更多
                  </span>
                )}
              </div>
            ) : items.length > 0 ? (
              <div className="flex items-center gap-1.5 mt-1">
                <span
                  className="text-[10px] px-1.5 py-[1px] rounded-md font-medium"
                  style={{
                    background: 'var(--pill-bg)',
                    color: 'var(--text-secondary)'
                  }}
                >
                  混合队列
                </span>
                {items.length > 1 && (
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    支持拖拽排序 · 右键更多
                  </span>
                )}
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => clearQueue(activeProvider ?? undefined)}
                title={providerMeta ? `清空${providerMeta.name}播放列表` : '清空播放列表'}
                className="qianli-press qianli-ripple h-7 px-2.5 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1 acrylic-hover cursor-pointer"
                style={{ color: 'var(--am-accent-text)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              title="关闭播放列表"
              aria-label="关闭播放列表"
              className="qianli-press-icon qianli-ripple w-7 h-7 rounded-lg flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <QueueShelf />
        {/* 虚拟化队列曲目列表 */}
        <div
          ref={listRef}
          data-state={stateAttr}
          className="queue-drawer-body relative flex-1 min-h-0 overflow-y-auto thin-scroll p-2"
        >
          {items.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6">
              <Music2 className="w-8 h-8 opacity-30 mb-2.5" style={{ color: 'var(--text-secondary)' }} />
              <p className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                {providerMeta ? `${providerMeta.name}播放列表为空` : '播放列表为空'}
              </p>
              <p className="text-[11.5px] mt-1" style={{ color: 'var(--text-muted)' }}>
                {providerMeta
                  ? `可在${providerMeta.name}歌单或搜索页添加歌曲`
                  : '可在歌单或搜索页选择歌曲加入播放列表'}
              </p>
            </div>
          ) : !shouldVirtualize ? (
            <div className="space-y-0.5">
              {items.map(({ track, queueIndex }, displayIdx) =>
                renderRow(track, queueIndex, displayIdx)
              )}
            </div>
          ) : (
            <div className="relative" style={{ height: items.length * QUEUE_ROW_PITCH }}>
              <div
                className="absolute inset-x-0 top-0 space-y-0.5"
                style={{ transform: `translate3d(0, ${safeStart * QUEUE_ROW_PITCH}px, 0)` }}
              >
                {visibleSlice.map(({ track, queueIndex }, offset) =>
                  renderRow(track, queueIndex, safeStart + offset)
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
