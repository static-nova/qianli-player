import { PROVIDER_DESCRIPTORS } from '@shared/providers';
import type {
  SearchSuggestResult, ToplistItem, UnifiedAlbum, UnifiedArtist, UnifiedPlaylist, UnifiedTrack
} from '@shared/types';

export type QQData = Record<string, unknown>;

export function record(value: unknown): QQData {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as QQData : {};
}

export function rows(value: unknown): QQData[] {
  return Array.isArray(value) ? value.map(record) : [];
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function count(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

const patterns = PROVIDER_DESCRIPTORS.qq.idPatterns;
export function entityId(value: unknown, kind: keyof typeof patterns = 'track'): string {
  const id = typeof value === 'number' && count(value) ? String(value) : text(value);
  return id !== '0' && patterns[kind].test(id) ? id : '';
}

export function httpsImage(value: unknown): string {
  const raw = text(value);
  if (!/^(?:https?:)?\/\//i.test(raw)) return '';
  try {
    const url = new URL(raw.startsWith('//') ? 'https:' + raw : raw);
    url.protocol = 'https:';
    return url.username || url.password || url.port ? '' : url.href;
  } catch {
    return '';
  }
}

function artwork(mid: string, type = 'T002'): string {
  return mid ? `https://y.gtimg.cn/music/photo_new/${type}R300x300M000${mid}.jpg` : '';
}

function singers(item: QQData): UnifiedArtist[] {
  return rows(item.singer_list ?? item.singerList ?? item.singer).map(mapQQArtist).filter(a => a.name);
}

export function qqSongRecord(raw: unknown): QQData {
  const source = record(raw);
  return record(source.songInfo ?? source.Track ?? source.track ?? source);
}

export function mapQQTrack(raw: unknown): UnifiedTrack {
  const item = qqSongRecord(raw);
  const id = entityId(item.mid ?? item.songmid);
  const artists = singers(item);
  const album = record(item.album);
  const albumId = entityId(album.mid ?? item.albummid, 'album');
  const action = record(item.action);
  const canTry = Number(action.try ?? item.try_play) === 1;
  const denied = action.play === 0 || action.play === false;
  const paid = count(record(item.pay).pay_play) > 0;
  return {
    provider: 'qq', uid: 'qq:' + id, id,
    title: text(item.title ?? item.name ?? item.songname) || '未知歌曲',
    artists: artists.map(a => a.name), artistIds: artists.map(a => a.id),
    album: text(album.name ?? album.title ?? item.albumname), albumId: albumId || undefined,
    coverUrl: artwork(albumId) || httpsImage(album.picUrl ?? item.picurl),
    durationMs: count(item.interval) * 1000,
    playable: !!id && (!denied || canTry),
    isPreviewOnly: canTry && (denied || (paid && !action.play))
  };
}

export function mapQQPlaylist(raw: unknown, mine = false): UnifiedPlaylist {
  const p = record(raw);
  const id = entityId(p.tid ?? p.dissid ?? p.id, 'playlist');
  const coverObj = record(p.cover);
  return {
    provider: 'qq', id, uid: 'qq:' + id,
    name: text(p.title ?? p.dirName ?? p.dissname ?? p.name) || '未命名歌单',
    description: text(p.desc ?? p.description),
    coverUrl: httpsImage(
      p.picurl ?? p.logo ?? p.picUrl ?? p.imgurl ?? coverObj.big_url ?? coverObj.default_url ?? p.cover ?? p.albumPicUrl
    ),
    trackCount: count(p.songnum ?? p.songNum ?? p.song_cnt ?? p.song_count),
    playCount: count(p.play_cnt ?? p.listennum ?? p.listenCnt),
    isLiked: mine && count(p.dirId ?? p.dirid) === 201, isMine: mine
  };
}

export function mapQQArtist(raw: unknown): UnifiedArtist {
  const p = record(raw);
  const id = entityId(p.mid ?? p.singerMID ?? p.singerMid ?? p.singer_mid, 'artist');
  return {
    provider: 'qq', id, uid: 'qq:' + id,
    name: text(p.name ?? p.singerName ?? p.singer_name),
    avatarUrl: httpsImage(p.pic ?? p.picUrl) || artwork(id, 'T001'),
    musicCount: count(p.songNum), albumCount: count(p.albumNum)
  };
}

export function mapQQAlbum(raw: unknown): UnifiedAlbum {
  const p = record(raw);
  const id = entityId(p.mid ?? p.albumMID ?? p.albumMid, 'album');
  const artists = singers(p);
  const publishTime = Date.parse(text(p.publishDate ?? p.publicTime));
  return {
    provider: 'qq', id, uid: 'qq:' + id, name: text(p.name ?? p.albumName ?? p.title),
    artist: artists.map(a => a.name).join(' / ') || text(p.singerName ?? p.singer),
    artistId: artists[0]?.id || undefined, coverUrl: artwork(id) || httpsImage(p.picUrl),
    publishTime: Number.isFinite(publishTime) ? publishTime : undefined, size: count(p.songNum)
  };
}

export function mapQQToplist(p: QQData): ToplistItem {
  const id = count(p.topId);
  const playlist = mapQQPlaylist({ ...p, id: id ? 'top' + id : '', picUrl: p.frontPicUrl ?? p.headPicUrl });
  return {
    playlist, updateFrequency: text(p.updateTips),
    previewTracks: rows(p.song).slice(0, 3).map(s => ({ first: text(s.title), second: text(s.singerName) }))
  };
}

export function mapQQSuggestions(raw: unknown): SearchSuggestResult {
  const data = record(raw);
  const keywords = new Set<string>();
  function suggest(field: string, kind: keyof typeof patterns) {
    const section = record(data[field]);
    return rows(section.itemlist ?? section[field + '_list']).map(item => {
      const name = text(item.name);
      if (name) keywords.add(name);
      return { id: entityId(item.mid ?? item.dissid, kind), name, artist: text(item.singer) };
    }).filter(item => item.id && item.name);
  }
  const songs = suggest('song', 'track');
  const artists = suggest('singer', 'artist');
  const albums = suggest('album', 'album');
  const playlists = suggest('songlist', 'playlist');
  return { songs, albums, artists, playlists, keywords: [...keywords] };
}

export function decodeQQLyric(value: unknown): string {
  const raw = text(value);
  if (!raw || /^\[|^</.test(raw)) return raw;
  if (!/^[A-Za-z0-9+/\s]+={0,2}$/.test(raw)) return '';
  const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
  return decoded.includes('\uFFFD') ? '' : decoded;
}
