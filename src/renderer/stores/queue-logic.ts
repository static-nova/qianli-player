import type { PlayMode, UnifiedTrack } from '@shared/types';

export const MAX_CONSECUTIVE_FAILURES = 3;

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
  rand: () => number = Math.random
): number {
  if (length <= 0) return -1;
  if (length === 1) return 0;
  if (mode === 'repeat-one') return currentIndex >= 0 ? currentIndex : 0;
  if (mode === 'shuffle') {
    let idx = Math.floor(rand() * length);
    if (idx === currentIndex) idx = (idx + 1) % length;
    return idx;
  }
  const base = currentIndex < 0 ? 0 : currentIndex;
  return (base + step + length) % length;
}

export function recordPlaybackFailure(currentCount: number): {
  nextCount: number;
  shouldTripCircuit: boolean;
} {
  const nextCount = currentCount + 1;
  return { nextCount, shouldTripCircuit: nextCount >= MAX_CONSECUTIVE_FAILURES };
}
