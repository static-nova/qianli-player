import type { PlayMode, ProviderId, UnifiedTrack } from '@shared/types';

export const MAX_CONSECUTIVE_FAILURES = 3;
export const MAX_PERSISTED_QUEUE_LENGTH = 200;

export type NextIndexReason = 'ended' | 'manual' | 'error';

export interface ActiveProviderContext {
  currentTrack: UnifiedTrack | null;
  activePlaylistProvider: ProviderId | null;
  activeView: 'home' | 'daily' | 'playlist' | 'search';
  searchFilter: ProviderId | 'all';
  loggedInProviders: ProviderId[];
  queue: UnifiedTrack[];
}

export interface QueueDisplayItem {
  track: UnifiedTrack;
  queueIndex: number;
}

export function resolveActiveQueueProvider(ctx: ActiveProviderContext): ProviderId | null {
  if (ctx.currentTrack) return ctx.currentTrack.provider;
  if (ctx.activeView === 'search' && ctx.searchFilter !== 'all') {
    return ctx.searchFilter;
  }
  if (ctx.activePlaylistProvider) return ctx.activePlaylistProvider;
  if (ctx.searchFilter !== 'all') return ctx.searchFilter;
  if (ctx.loggedInProviders.length === 1) return ctx.loggedInProviders[0];
  if (ctx.queue.length > 0) return ctx.queue[0].provider;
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
