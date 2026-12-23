import type { UnifiedAlbum, UnifiedArtist, UnifiedPlaylist, UnifiedTrack } from '@shared/types';

function toHttpsCover(url?: unknown): string {
  if (typeof url !== 'string' || !url.trim()) return '';
  const httpsUrl = url.trim().replace(/^http:\/\//i, 'https://');
  return httpsUrl.includes('?') ? httpsUrl : `${httpsUrl}?param=400y400`;
}

function toSafeNonNegNumber(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function toSafeEntityId(value: unknown): string {
  if (value == null) return '';
  const trimmed = String(value).trim();
  return trimmed && trimmed !== '0' ? trimmed : '';
}

export function mapNeteaseTrack(raw: Record<string, any> | null | undefined): UnifiedTrack {
  const item = raw && typeof raw === 'object' ? raw : {};
  const id = item.id != null ? String(item.id) : '';
  const pc = item.pc && typeof item.pc === 'object' ? item.pc : null;
  const cloudTitle = typeof pc?.sn === 'string' ? pc.sn.trim() : '';
  const cloudArtist = typeof pc?.ar === 'string' ? pc.ar.trim() : '';
  const cloudAlbum = typeof pc?.alb === 'string' ? pc.alb.trim() : '';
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

  const artistIds = artistsRaw
    .map((a: Record<string, any> | null | undefined) =>
      a && typeof a === 'object' ? toSafeEntityId(a.id) : ''
    )
    .filter(Boolean);
  const albumId = toSafeEntityId(albumRaw.id);

  return {
    uid: `netease:${id}`,
    id,
    ...(pc && id ? { cloudSongId: id } : {}),
    provider: 'netease',
    title: cloudTitle || String(item.name ?? '未知歌曲'),
    artists: cloudArtist ? [cloudArtist] : artistsRaw
      .map((a: Record<string, any> | null | undefined) => (a && typeof a === 'object' ? String(a.name ?? '') : ''))
      .filter(Boolean),
    ...(artistIds.length > 0 ? { artistIds } : {}),
    album: cloudAlbum || String(albumRaw.name ?? ''),
    ...(albumId ? { albumId } : {}),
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

/** 映射网易云歌手条目 */
export function mapNeteaseArtist(raw: Record<string, any> | null | undefined): UnifiedArtist {
  const item = raw && typeof raw === 'object' ? raw : {};
  const id = item.id != null ? String(item.id) : '';
  const name =
    typeof item.name === 'string' && item.name.trim()
      ? item.name.trim()
      : item.name != null && String(item.name).trim()
        ? String(item.name).trim()
        : '未知歌手';

  const rawAlias = Array.isArray(item.alias)
    ? item.alias.find((x: unknown) => typeof x === 'string' && x.trim())
    : typeof item.alias === 'string'
      ? item.alias
      : Array.isArray(item.tns)
        ? item.tns.find((x: unknown) => typeof x === 'string' && x.trim())
        : Array.isArray(item.transNames)
          ? item.transNames.find((x: unknown) => typeof x === 'string' && x.trim())
          : typeof item.trans === 'string'
            ? item.trans
            : '';
  const alias = typeof rawAlias === 'string' ? rawAlias.trim() : '';

  const albumCount = toSafeNonNegNumber(item.albumSize ?? item.albumCount);
  const musicCount = toSafeNonNegNumber(item.musicSize ?? item.musicCount);

  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    name,
    avatarUrl: toHttpsCover(item.picUrl || item.cover || item.avatar || item.img1v1Url),
    ...(alias ? { alias } : {}),
    ...(albumCount > 0 ? { albumCount } : {}),
    ...(musicCount > 0 ? { musicCount } : {})
  };
}

/** 映射网易云专辑条目 */
export function mapNeteaseAlbum(raw: Record<string, any> | null | undefined): UnifiedAlbum {
  const item = raw && typeof raw === 'object' ? raw : {};
  const id = item.id != null ? String(item.id) : '';
  const name =
    typeof item.name === 'string' && item.name.trim()
      ? item.name.trim()
      : item.name != null && String(item.name).trim()
        ? String(item.name).trim()
        : '未知专辑';

  const artistsArr = Array.isArray(item.artists) ? item.artists : [];
  const primaryArtist =
    item.artist && typeof item.artist === 'object'
      ? (item.artist as Record<string, any>)
      : artistsArr[0] && typeof artistsArr[0] === 'object'
        ? (artistsArr[0] as Record<string, any>)
        : null;

  const artistNames = artistsArr
    .map((a: Record<string, any> | null | undefined) =>
      a && typeof a === 'object' && typeof a.name === 'string' ? a.name.trim() : ''
    )
    .filter(Boolean);
  const artist =
    artistNames.length > 0
      ? artistNames.join(' / ')
      : primaryArtist && typeof primaryArtist.name === 'string'
        ? primaryArtist.name.trim()
        : '';

  const artistId = toSafeEntityId(primaryArtist?.id);
  const publishTime = toSafeNonNegNumber(item.publishTime);
  const size = toSafeNonNegNumber(item.size);

  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    name,
    artist,
    ...(artistId ? { artistId } : {}),
    coverUrl: toHttpsCover(item.picUrl || item.blurPicUrl),
    ...(publishTime > 0 ? { publishTime } : {}),
    ...(size > 0 ? { size } : {})
  };
}
