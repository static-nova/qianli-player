const prefix = 'qianli:sidebar-playlist-order:';

export function readPlaylistOrder(scope: string): string[] {
  if (!scope) return [];
  try {
    const order: unknown = JSON.parse(localStorage.getItem(prefix + scope) ?? '[]');
    return Array.isArray(order) ? order.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function savePlaylistOrder(scope: string, order: string[]): boolean {
  if (!scope) return false;
  try {
    if (order.length) localStorage.setItem(prefix + scope, JSON.stringify(order));
    else localStorage.removeItem(prefix + scope);
    return true;
  } catch {
    return false;
  }
}

export type PlaylistLabels = Record<string, { pinned: boolean; group: string }>;

export function loadLabels(scope: string): PlaylistLabels {
  const labels: PlaylistLabels = {};
  try {
    const data = JSON.parse(localStorage.getItem(prefix + 'labels:' + scope) ?? '{}');
    for (const [id, value] of Object.entries(data)) {
      if (!id.startsWith('netease:') || !value || typeof value !== 'object') continue;
      const item = value as Partial<PlaylistLabels[string]>;
      labels[id] = { pinned: item.pinned === true, group: typeof item.group === 'string' ? item.group.slice(0, 24) : '' };
    }
  } catch { return {}; }
  return labels;
}

export function saveLabels(scope: string, labels: PlaylistLabels) {
  try {
    localStorage.setItem(prefix + 'labels:' + scope, JSON.stringify(labels));
    return true;
  } catch { return false; }
}

export function applyPlaylistOrder<T extends { uid: string }>(items: T[], order: string[]): T[] {
  if (!order.length) return items;
  const remaining = new Map(items.map(item => [item.uid, item]));
  const sorted: T[] = [];
  for (const id of order) {
    const item = remaining.get(id);
    if (item) {
      sorted.push(item);
      remaining.delete(id);
    }
  }
  return sorted.concat([...remaining.values()]);
}

export function movePlaylist(ids: string[], source: string, target: string, side: 'before' | 'after') {
  const from = ids.indexOf(source);
  const to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return ids;
  const insert = to + (side === 'after' ? 1 : 0) - (from < to ? 1 : 0);
  if (from === insert) return ids;
  const next = ids.slice();
  next.splice(from, 1);
  next.splice(insert, 0, source);
  return next;
}
