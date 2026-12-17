import type { PlayMode, ProviderId, UnifiedTrack } from '@shared/types';

export const MAX_CONSECUTIVE_FAILURES = 3;
export const MAX_PERSISTED_QUEUE_LENGTH = 200;

export type NextIndexReason = 'ended' | 'manual' | 'error';

export interface ActiveProviderContext {
  currentTrack: UnifiedTrack | null;
  activePlaylistProvider: ProviderId | null;
  activeView: string;
  searchFilter: ProviderId | 'all';
  loggedInProviders: ProviderId[];
  queue: UnifiedTrack[];
}

export interface QueueDisplayItem {
  track: UnifiedTrack;
  queueIndex: number;
}

export function resolveActiveQueueProvider(ctx: ActiveProviderContext): ProviderId | null {
  // 混合队列（同时包含在线与本地曲目）返回 null，避免因切换或播放本地曲目隐藏在线曲目
  if (ctx.queue.length > 0) {
    const firstProvider = ctx.queue[0].provider;
    if (ctx.queue.some((t) => t.provider !== firstProvider)) {
      return null;
    }
    return firstProvider;
  }
  if (ctx.currentTrack) return ctx.currentTrack.provider;
  if (ctx.activeView === 'local') return 'local';
  if (ctx.activeView === 'search' && ctx.searchFilter !== 'all') {
    return ctx.searchFilter;
  }
  if (ctx.activePlaylistProvider) return ctx.activePlaylistProvider;
  if (ctx.searchFilter !== 'all') return ctx.searchFilter;
  if (ctx.loggedInProviders.length === 1) return ctx.loggedInProviders[0];
  return null;
}

export function filterQueueByProvider(
  queue: UnifiedTrack[],
  provider: ProviderId | null
): QueueDisplayItem[] {
  const result: QueueDisplayItem[] = [];
  for (let i = 0; i < queue.length; i++) {
    const track = queue[i];
    if (!provider || track.provider === provider) {
      result.push({ track, queueIndex: i });
    }
  }
  return result;
}

export function createInitialQueueState(): { queue: UnifiedTrack[]; currentIndex: number } {
  return { queue: [], currentIndex: -1 };
}

export function enqueueTrack(queue: UnifiedTrack[], track: UnifiedTrack): UnifiedTrack[] {
  if (queue.some((t) => t.uid === track.uid)) return queue;
  return [...queue, track];
}

/**
 * Fisher-Yates 真洗牌算法：生成 0..length-1 的无重复随机序列。
 * 若 anchorIndex 合法，则将其固定在索引 0（当前正在播放曲目位于本轮首位），避免首轮重复播放。
 */
export function buildShuffledOrder(
  length: number,
  anchorIndex: number,
  rand: () => number = Math.random
): number[] {
  if (!Number.isInteger(length) || length <= 0) return [];
  if (length === 1) return [0];

  const hasValidAnchor =
    Number.isInteger(anchorIndex) && anchorIndex >= 0 && anchorIndex < length;
  const pool: number[] = [];
  for (let i = 0; i < length; i++) {
    if (!hasValidAnchor || i !== anchorIndex) {
      pool.push(i);
    }
  }

  for (let i = pool.length - 1; i > 0; i--) {
    const raw = rand();
    const normalized = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999999) : 0;
    const j = Math.floor(normalized * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  return hasValidAnchor ? [anchorIndex, ...pool] : pool;
}

/**
 * 将曲目插入到 currentIndex + 1 作为「下一首播放」：
 * - 空队列时插入 index 0；
 * - 若已在队列中且就是当前曲目，保持原队列与 currentIndex 不变；
 * - 若已在队列中但不是当前曲目，移至 currentIndex + 1 并校正 currentIndex 仍指向原播放曲目。
 */
export function insertTrackNext(
  queue: UnifiedTrack[],
  currentIndex: number,
  track: UnifiedTrack
): { queue: UnifiedTrack[]; currentIndex: number } {
  if (queue.length === 0) {
    return { queue: [track], currentIndex: -1 };
  }

  const hasValidCurrent =
    Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < queue.length;
  if (hasValidCurrent && queue[currentIndex].uid === track.uid) {
    return { queue, currentIndex };
  }

  const nextQueue = [...queue];
  let nextCurrentIndex = hasValidCurrent ? currentIndex : -1;
  const existingIdx = nextQueue.findIndex((t) => t.uid === track.uid);
  if (existingIdx >= 0) {
    nextQueue.splice(existingIdx, 1);
    if (hasValidCurrent && existingIdx < nextCurrentIndex) {
      nextCurrentIndex -= 1;
    }
  }

  const insertIndex = nextCurrentIndex >= 0 ? nextCurrentIndex + 1 : 0;
  nextQueue.splice(insertIndex, 0, track);
  return { queue: nextQueue, currentIndex: nextCurrentIndex };
}

/** 移动队列中指定曲目到新位置，并精确维护 currentIndex 仍指向原播放曲目。 */
export function reorderQueue(
  queue: UnifiedTrack[],
  currentIndex: number,
  fromIndex: number,
  toIndex: number
): { queue: UnifiedTrack[]; currentIndex: number } {
  if (
    queue.length === 0 ||
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= queue.length ||
    toIndex < 0 ||
    toIndex >= queue.length ||
    fromIndex === toIndex
  ) {
    return { queue, currentIndex };
  }

  const nextQueue = [...queue];
  const [moved] = nextQueue.splice(fromIndex, 1);
  nextQueue.splice(toIndex, 0, moved);

  let nextCurrentIndex = currentIndex;
  if (currentIndex >= 0 && currentIndex < queue.length) {
    if (fromIndex === currentIndex) {
      nextCurrentIndex = toIndex;
    } else if (fromIndex < currentIndex && toIndex >= currentIndex) {
      nextCurrentIndex = currentIndex - 1;
    } else if (fromIndex > currentIndex && toIndex <= currentIndex) {
      nextCurrentIndex = currentIndex + 1;
    }
  }

  return { queue: nextQueue, currentIndex: nextCurrentIndex };
}

export function computeNextIndex(
  currentIndex: number,
  length: number,
  mode: PlayMode,
  step: 1 | -1,
  rand: () => number = Math.random,
  reason: NextIndexReason = 'ended'
): number {
  if (length <= 0) return -1;
  if (mode === 'repeat-one') {
    if (reason === 'ended') return currentIndex >= 0 ? currentIndex : 0;
    if (reason === 'error') return -1;
    // 手动切歌时按列表步进，不锁死在当前单曲
    if (length === 1) return 0;
    const base = currentIndex < 0 ? 0 : currentIndex;
    return (base + step + length) % length;
  }
  if (length === 1) return 0;
  if (mode === 'shuffle') {
    let idx = Math.floor(rand() * length);
    if (idx === currentIndex) idx = (idx + 1) % length;
    return idx;
  }
  const base = currentIndex < 0 ? 0 : currentIndex;
  return (base + step + length) % length;
}

export function slicePersistedQueue(
  queue: UnifiedTrack[],
  currentIndex: number,
  maxLength: number = MAX_PERSISTED_QUEUE_LENGTH
): { queue: UnifiedTrack[]; currentIndex: number } {
  if (queue.length <= maxLength) {
    return {
      queue,
      currentIndex: currentIndex >= 0 && currentIndex < queue.length ? currentIndex : -1
    };
  }
  if (currentIndex < 0 || currentIndex >= queue.length) {
    return { queue: queue.slice(0, maxLength), currentIndex: -1 };
  }
  const half = Math.floor(maxLength / 2);
  let start = Math.max(0, currentIndex - half);
  if (start + maxLength > queue.length) {
    start = Math.max(0, queue.length - maxLength);
  }
  return {
    queue: queue.slice(start, start + maxLength),
    currentIndex: currentIndex - start
  };
}

export function recordPlaybackFailure(currentCount: number): {
  nextCount: number;
  shouldTripCircuit: boolean;
} {
  const nextCount = currentCount + 1;
  return { nextCount, shouldTripCircuit: nextCount >= MAX_CONSECUTIVE_FAILURES };
}
