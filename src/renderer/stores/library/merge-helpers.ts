import type { UnifiedTrack } from '@shared/types';

const lowerHaystackCache = new WeakMap<UnifiedTrack[], string[]>();

function getLowerHaystacks(tracks: UnifiedTrack[]): string[] {
  let cached = lowerHaystackCache.get(tracks);
  if (cached) return cached;
  cached = new Array<string>(tracks.length);
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const artistText = t.artists.length > 0 ? t.artists.join(' ') : '';
    cached[i] = `${t.title}\0${artistText}\0${t.album ?? ''}`.toLowerCase();
  }
  lowerHaystackCache.set(tracks, cached);
  return cached;
}

/**
 * 高性能曲目过滤纯函数：基于 WeakMap 缓存小写检索索引，连续键入多关键词零重复分配。
 */
export function filterPlaylistTracks(tracks: UnifiedTrack[], rawQuery: string): UnifiedTrack[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return tracks;
  const tokens = q.split(/\s+/);
  const tokenCount = tokens.length;
  const haystacks = getLowerHaystacks(tracks);

  const out: UnifiedTrack[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const hay = haystacks[i];
    let allMatch = true;
    for (let k = 0; k < tokenCount; k++) {
      if (!hay.includes(tokens[k])) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) out.push(tracks[i]);
  }
  return out;
}

export function mergeUniqueByUid<T extends { uid: string }>(
  existing: T[],
  incoming: T[]
): { merged: T[]; addedCount: number } {
  const seen = new Set(existing.map((item) => item.uid));
  const next = [...existing];
  let addedCount = 0;
  for (const item of incoming) {
    if (!seen.has(item.uid)) {
      seen.add(item.uid);
      next.push(item);
      addedCount++;
    }
  }
  return { merged: next, addedCount };
}

export function mergeUniqueTracks(
  existing: UnifiedTrack[],
  incoming: UnifiedTrack[]
): { merged: UnifiedTrack[]; addedCount: number } {
  return mergeUniqueByUid(existing, incoming);
}

/** 限制可变 Map 的最大容量（按插入顺序淘汰最旧键），防止长时间运行内存无界增长。 */
export function pruneMapToLimit<K, V>(map: Map<K, V>, maxSize: number): void {
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** 限制可变 Set 的最大容量（FIFO）。 */
export function pruneSetToLimit<T>(set: Set<T>, maxSize: number): void {
  while (set.size > maxSize) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}
