import type { OnlineProviderId } from './types';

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
 * 从输入文本或分享文案中识别网易云音乐分享链接类型与目标 ID。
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
  if (parsed.port !== '') return null;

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
    const upgradedUrl = rawUrl.replace(/^http:\/\//i, 'https://');
    return { provider: 'netease', kind: 'shortlink', url: upgradedUrl };
  }

  return null;
}
