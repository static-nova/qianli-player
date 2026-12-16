import type { UnifiedPlaylist, UnifiedTrack } from '@shared/types';

function toHttpsCover(url?: string): string {
  if (!url) return '';
  const httpsUrl = url.replace(/^http:\/\//i, 'https://');
  return httpsUrl.includes('?') ? httpsUrl : `${httpsUrl}?param=400y400`;
}

export function mapNeteaseTrack(raw: Record<string, any>): UnifiedTrack {
  const id = String(raw.id ?? '');
  const artistsRaw = Array.isArray(raw.ar) ? raw.ar : Array.isArray(raw.artists) ? raw.artists : [];
  const albumRaw = raw.al ?? raw.album ?? {};
  const privilege = raw.privilege ?? {};
  const st = typeof privilege.st === 'number' ? privilege.st : 0;

  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    title: String(raw.name ?? '未知歌曲'),
    artists: artistsRaw.map((a: Record<string, any>) => String(a?.name ?? '')).filter(Boolean),
    album: String(albumRaw.name ?? ''),
    coverUrl: toHttpsCover(albumRaw.picUrl),
    durationMs: Number(raw.dt ?? raw.duration ?? 0),
    isPreviewOnly: false,
    playable: st >= 0
  };
}

export function mapNeteasePlaylist(raw: Record<string, any>, index: number): UnifiedPlaylist {
  const id = String(raw.id ?? '');
  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    name: String(raw.name ?? '未命名歌单'),
    description: String(raw.description ?? ''),
    coverUrl: toHttpsCover(raw.coverImgUrl),
    trackCount: Number(raw.trackCount ?? 0),
    isLiked: raw.specialType === 5 || index === 0
  };
}
