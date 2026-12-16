import { parseLrc } from '@shared/lyrics';
import type { LyricLine, UnifiedPlaylist, UnifiedTrack } from '@shared/types';

function pickCoverUrl(obj: Record<string, any> | string | undefined): string {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (Array.isArray(obj.urls) && obj.urls[0]) return String(obj.urls[0]);
  if (obj.uri && Array.isArray(obj.url_list) && obj.url_list[0]) return String(obj.url_list[0]);
  if (obj.url_cover) return pickCoverUrl(obj.url_cover);
  if (obj.cover) return pickCoverUrl(obj.cover);
  return '';
}

export function mapQishuiTrack(rawInput: Record<string, any>): UnifiedTrack {
  const raw = rawInput.track ?? rawInput.entity?.track ?? rawInput;
  const id = String(raw.id ?? raw.track_id ?? '');
  const artistsRaw = Array.isArray(raw.artists) ? raw.artists : [];
  const albumRaw = raw.album ?? {};
  const durationVal = Number(raw.duration ?? raw.duration_ms ?? 0);
  const durationMs = durationVal > 0 && durationVal < 10_000 ? durationVal * 1000 : durationVal;

  return {
    uid: `qishui:${id}`,
    id,
    provider: 'qishui',
    title: String(raw.name ?? raw.title ?? '未知歌曲'),
    artists: artistsRaw.map((a: Record<string, any>) => String(a?.name ?? '')).filter(Boolean),
    album: String(albumRaw.name ?? ''),
    coverUrl: pickCoverUrl(albumRaw.url_cover ?? raw.url_cover ?? albumRaw),
    durationMs,
    isPreviewOnly: Boolean(raw.only_vip_playable),
    playable: raw.status !== -1
  };
}

export function mapQishuiPlaylist(rawInput: Record<string, any>, index: number): UnifiedPlaylist {
  const raw = rawInput.playlist ?? rawInput;
  const id = String(raw.id ?? raw.playlist_id ?? '');
  const title = String(raw.title ?? raw.name ?? '未命名歌单');
  return {
    uid: `qishui:${id}`,
    id,
    provider: 'qishui',
    name: title,
    description: String(raw.desc ?? raw.description ?? ''),
    coverUrl: pickCoverUrl(raw.url_cover ?? raw.cover),
    trackCount: Number(raw.count_tracks ?? raw.track_count ?? 0),
    isLiked: Boolean(raw.is_default || raw.type === 'liked' || title.includes('我喜欢') || index === 0)
  };
}

export function extractQishuiSeoStreamAndLyrics(body: Record<string, any>): {
  streamUrl: string;
  isPreviewOnly: boolean;
  lyrics: LyricLine[];
  track?: UnifiedTrack;
} {
  const player = body.track_player ?? body.player_info ?? {};
  const urlList: string[] = [];
  if (typeof player.url_player_info === 'string') urlList.push(player.url_player_info);
  if (typeof player.main_url === 'string') urlList.push(player.main_url);
  if (Array.isArray(player.url_list)) {
    for (const u of player.url_list) {
      if (typeof u === 'string') urlList.push(u);
    }
  }
  const streamUrl = urlList.find((u) => /^https?:\/\//i.test(u)) ?? '';
  const lrcRaw = String(body.lyric?.content ?? body.lyrics?.content ?? '');
  const transRaw = String(body.lyric?.translation ?? '');
  const isPreviewOnly = Boolean(
    body.track?.only_vip_playable ||
      (body.track?.preview?.duration &&
        body.track?.duration &&
        Number(body.track.preview.duration) < Number(body.track.duration))
  );

  return {
    streamUrl,
    isPreviewOnly,
    lyrics: parseLrc(lrcRaw, transRaw),
    track: body.track ? mapQishuiTrack(body.track) : undefined
  };
}
