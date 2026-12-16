import type { ProviderId } from './types';

export interface ShareTarget {
  provider: ProviderId;
  kind: 'track' | 'playlist' | 'shortlink';
  id?: string;
  url: string;
}

const URL_RE = /https?:\/\/[^\s<>"{}|\\^`[\]\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]+/i;

export const NETEASE_SONG_ID_RE = /song\?(?:[^#]*&)?id=(\d+)/i;
export const NETEASE_PLAYLIST_ID_RE = /playlist\?(?:[^#]*&)?id=(\d+)/i;

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * 从输入文本或分享文案中识别网易云音乐 / 汽水音乐分享链接类型与目标 ID。
 */
export function detectShareTarget(input: string): ShareTarget | null {
  const urlMatch = input.match(URL_RE);
  if (!urlMatch) return null;
  const rawUrl = urlMatch[0];

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const fullPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;

  if (matchesDomain(host, 'music.163.com')) {
    const songMatch = fullPath.match(NETEASE_SONG_ID_RE);
    if (songMatch) {
      return { provider: 'netease', kind: 'track', id: songMatch[1], url: rawUrl };
    }
    const playlistMatch = fullPath.match(NETEASE_PLAYLIST_ID_RE);
    if (playlistMatch) {
      return { provider: 'netease', kind: 'playlist', id: playlistMatch[1], url: rawUrl };
    }
  }

  if (host === '163cn.tv') {
    return { provider: 'netease', kind: 'shortlink', url: rawUrl };
  }

  if (host === 'qishui.douyin.com' && parsed.pathname.startsWith('/s/')) {
    return { provider: 'qishui', kind: 'shortlink', url: rawUrl };
  }

  if (matchesDomain(host, 'douyin.com') || matchesDomain(host, 'qishui.com')) {
    const trackId = parsed.searchParams.get('track_id') || parsed.searchParams.get('id');
    if (parsed.pathname.includes('track') && trackId) {
      return { provider: 'qishui', kind: 'track', id: trackId, url: rawUrl };
    }
    const playlistId = parsed.searchParams.get('playlist_id') || parsed.searchParams.get('id');
    if (parsed.pathname.includes('playlist') && playlistId) {
      return { provider: 'qishui', kind: 'playlist', id: playlistId, url: rawUrl };
    }
  }

  return null;
}
