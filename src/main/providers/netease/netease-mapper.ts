import type { UnifiedPlaylist, UnifiedTrack } from '@shared/types';

function toHttpsCover(url?: unknown): string {
  if (typeof url !== 'string' || !url.trim()) return '';
  const httpsUrl = url.trim().replace(/^http:\/\//i, 'https://');
  return httpsUrl.includes('?') ? httpsUrl : `${httpsUrl}?param=400y400`;
}

function toSafeNonNegNumber(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function mapNeteaseTrack(raw: Record<string, any> | null | undefined): UnifiedTrack {
  const item = raw && typeof raw === 'object' ? raw : {};
  const id = item.id != null ? String(item.id) : '';
  const artistsRaw = Array.isArray(item.ar) ? item.ar : Array.isArray(item.artists) ? item.artists : [];
  const albumRaw = (
    item.al && typeof item.al === 'object'
      ? item.al
      : item.album && typeof item.album === 'object'
        ? item.album
        : {}
  ) as Record<string, any>;
  const privilege = (item.privilege && typeof item.privilege === 'object' ? item.privilege : {}) as Record<string, any>;
  const st = typeof privilege.st === 'number' && Number.isFinite(privilege.st) ? privilege.st : 0;
  const fee = Number(privilege.fee ?? item.fee ?? 0);
  const payed = Number(privilege.payed ?? 0);
  const freeTrialPrivilege =
    privilege.freeTrialPrivilege && typeof privilege.freeTrialPrivilege === 'object'
      ? (privilege.freeTrialPrivilege as Record<string, any>)
      : null;
  const isVipPreviewHint =
    st >= 0 &&
    fee === 1 &&
    payed === 0 &&
    (privilege.pl === 0 || freeTrialPrivilege?.userConsumable === false);

  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    title: typeof item.name === 'string' && item.name.trim() ? item.name : String(item.name ?? '未知歌曲'),
    artists: artistsRaw
      .map((a: Record<string, any> | null | undefined) => (a && typeof a === 'object' ? String(a.name ?? '') : ''))
      .filter(Boolean),
    album: typeof albumRaw.name === 'string' ? albumRaw.name : String(albumRaw.name ?? ''),
    coverUrl: toHttpsCover(albumRaw.picUrl),
    durationMs: toSafeNonNegNumber(item.dt ?? item.duration),
    isPreviewOnly: isVipPreviewHint,
    playable: st >= 0
  };
}

export function mapNeteasePlaylist(raw: Record<string, any> | null | undefined, index: number): UnifiedPlaylist {
  const item = raw && typeof raw === 'object' ? raw : {};
  const id = item.id != null ? String(item.id) : '';
  const playCount = toSafeNonNegNumber(item.playCount ?? item.playcount);
  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    name: typeof item.name === 'string' && item.name.trim() ? item.name : String(item.name ?? '未命名歌单'),
    description: typeof item.description === 'string' ? item.description : String(item.description ?? ''),
    coverUrl: toHttpsCover(item.coverImgUrl ?? item.picUrl),
    trackCount: toSafeNonNegNumber(item.trackCount),
    ...(playCount > 0 ? { playCount } : {}),
    isLiked: item.specialType === 5 || index === 0,
    isMine: item.subscribed === false || item.specialType === 5 || index === 0
  };
}

/** 映射网易云推荐/精选/分享歌单（非个人歌单，不触发 isLiked/isMine 误判） */
export function mapNeteaseDiscoverPlaylist(raw: Record<string, any> | null | undefined): UnifiedPlaylist {
  const item = raw && typeof raw === 'object' ? raw : {};
  const id = item.id != null ? String(item.id) : '';
  const playCount = toSafeNonNegNumber(item.playCount ?? item.playcount);
  const copywriter = typeof item.copywriter === 'string' ? item.copywriter.trim() : '';
  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    name: typeof item.name === 'string' && item.name.trim() ? item.name : String(item.name ?? '精选歌单'),
    description:
      typeof item.description === 'string'
        ? item.description
        : String(item.description ?? copywriter ?? ''),
    coverUrl: toHttpsCover(item.picUrl ?? item.coverImgUrl),
    trackCount: toSafeNonNegNumber(item.trackCount),
    ...(playCount > 0 ? { playCount } : {}),
    ...(copywriter ? { copywriter } : {}),
    isLiked: false,
    isMine: false
  };
}

/** 映射网易云推荐新音乐（personalized_newsong 兜底结构） */
export function mapNeteaseNewSong(raw: Record<string, any> | null | undefined): UnifiedTrack {
  const item = raw && typeof raw === 'object' ? raw : {};
  const song = item.song && typeof item.song === 'object' ? (item.song as Record<string, any>) : item;
  const albumRaw = (
    song.album && typeof song.album === 'object'
      ? song.album
      : song.al && typeof song.al === 'object'
        ? song.al
        : {}
  ) as Record<string, any>;
  const picUrl = albumRaw.picUrl ?? item.picUrl ?? '';
  return mapNeteaseTrack({
    ...song,
    id: song.id ?? item.id,
    name: song.name ?? item.name,
    privilege: song.privilege ?? item.privilege,
    al: {
      ...albumRaw,
      picUrl
    }
  });
}
