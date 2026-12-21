import type { OnlineProviderId, ProviderId } from './types';

export interface ShareTarget {
  provider: OnlineProviderId;
  kind: 'track' | 'playlist' | 'shortlink';
  id?: string;
  url: string;
}

const URL_RE = /https?:\/\/[^\s<>"{}|\\^`[\]\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]+/i;
const TRAILING_PUNCT_RE = /[.,;:!?)"'>@']+$/;

export const NETEASE_SONG_ID_RE = /(?:song\?(?:[^#]*&)?id=|\/song\/)(\d+)(?=$|[/?#&])/i;
export const NETEASE_PLAYLIST_ID_RE = /(?:playlist\?(?:[^#]*&)?id=|\/playlist\/)(\d+)(?=$|[/?#&])/i;

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * 从输入文本或分享文案中识别音乐平台分享链接类型与目标 ID。
 */
export function detectShareTarget(input: string): ShareTarget | null {
  const urlMatch = input.match(URL_RE);
  if (!urlMatch) return null;
  const rawUrl = urlMatch[0].replace(TRAILING_PUNCT_RE, '');
  if (!rawUrl) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port !== '') return null;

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

  if (host === 'y.qq.com' || host === 'i.y.qq.com') {
    const match = parsed.pathname.match(/^\/n\/ryqq\/(songDetail|playlist)\/([A-Za-z0-9]{1,64})\/?$/i);
    if (match) {
      const kind = match[1].toLowerCase() === 'playlist' ? 'playlist' : 'track';
      if (kind === 'playlist' && !/^\d{1,24}$/.test(match[2])) return null;
      return { provider: 'qq', kind, id: match[2], url: rawUrl };
    }
    if (parsed.pathname === '/v8/playsong.html') {
      const id = parsed.searchParams.get('songmid') || parsed.searchParams.get('songid');
      if (id && /^[a-zA-Z0-9]{1,64}$/.test(id)) return { provider: 'qq', kind: 'track', id, url: rawUrl };
    }
  }
  if (host === 'c6.y.qq.com') {
    parsed.protocol = 'https:';
    return { provider: 'qq', kind: 'shortlink', url: parsed.href };
  }

  if (host === '163cn.tv') {
    const upgradedUrl = rawUrl.replace(/^http:\/\//i, 'https://');
    return { provider: 'netease', kind: 'shortlink', url: upgradedUrl };
  }

  return null;
}

export function getTrackShareUrl(provider: ProviderId, id: string): string {
  if (provider === 'qq') return 'https://y.qq.com/n/ryqq/songDetail/' + encodeURIComponent(id);
  return provider === 'netease' ? 'https://music.163.com/song?id=' + encodeURIComponent(id) : '';
}
