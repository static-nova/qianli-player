import type { BrowserWindow } from 'electron';
import type {
  AuthStatus,
  LyricLine,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import type { CredentialStore } from '@main/storage/credential-store';
import { ProviderError, type MusicProvider, type RawStreamResult } from '../provider.interface';
import {
  extractQishuiSeoStreamAndLyrics,
  mapQishuiPlaylist,
  mapQishuiTrack
} from './qishui-mapper';
import { QishuiSessionManager } from './qishui-session';

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://music.douyin.com/'
};

const REQUEST_TIMEOUT_MS = 10_000;

function isAllowedQishuiShareHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'douyin.com' ||
    host.endsWith('.douyin.com') ||
    host === 'qishui.com' ||
    host.endsWith('.qishui.com')
  );
}

function validateQishuiShareUrl(rawUrl: string, invalidHostMessage: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ProviderError('INVALID_SHARE_URL', '无法解析该汽水音乐分享短链', 'qishui');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !isAllowedQishuiShareHost(parsed.hostname)
  ) {
    throw new ProviderError('INVALID_SHARE_URL', invalidHostMessage, 'qishui');
  }
  return parsed;
}

export class QishuiProvider implements MusicProvider {
  readonly id = 'qishui' as const;

  constructor(
    private readonly credentials: CredentialStore,
    private readonly sessionManager: QishuiSessionManager
  ) {}

  private async buildCookie(): Promise<string> {
    const sessionCookie = await this.sessionManager.getCookieHeader();
    return sessionCookie || this.credentials.getCookie('qishui');
  }

  private async fetchLunaJson(url: string, allowBridgeFallback = true): Promise<Record<string, any>> {
    const cookie = await this.buildCookie();
    try {
      const res = await fetch(url, {
        headers: {
          ...DEFAULT_HEADERS,
          ...(cookie ? { Cookie: cookie } : {})
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (res.status === 429) {
        throw new ProviderError('RATE_LIMITED', '汽水音乐接口触发限流，请稍后再试', 'qishui');
      }
      if (res.ok) {
        const json = (await res.json()) as Record<string, any>;
        if (json && json.status_code !== 8 && json.status_code !== 2483) {
          return json;
        }
      }
    } catch (err) {
      if (err instanceof ProviderError) throw err;
    }

    if (allowBridgeFallback) {
      try {
        return await this.sessionManager.fetchJsonViaBridge(url);
      } catch {
        // fallback handled by caller
      }
    }
    throw new ProviderError('NETWORK_ERROR', '汽水音乐接口请求受限或网络异常', 'qishui');
  }

  async openOfficialLogin(parent?: BrowserWindow | null): Promise<AuthStatus> {
    const ok = await this.sessionManager.openLoginWindow(parent);
    if (ok) {
      const cookie = await this.sessionManager.getCookieHeader();
      if (cookie) this.credentials.setCookie('qishui', cookie);
    }
    return this.getAuthStatus();
  }

  async getAuthStatus(): Promise<AuthStatus> {
    const cookie = await this.buildCookie();
    if (!cookie) return { provider: 'qishui', loggedIn: false };

    const hasSessionToken = /(?:^|;\s*)(sessionid|sessionid_ss|sid_tt|passport_auth_status)=[^;]+/i.test(cookie);
    if (!hasSessionToken) {
      return { provider: 'qishui', loggedIn: false, expired: true };
    }

    try {
      const body = await this.fetchLunaJson('https://api.qishui.com/luna/pc/user/profile?device_platform=web', false);
      const user = body.user ?? body.data?.user;
      if (user?.nickname) {
        return {
          provider: 'qishui',
          loggedIn: true,
          nickname: String(user.nickname),
          avatarUrl: String(user.avatar_thumb?.urls?.[0] ?? ''),
          vipLabel: user.vip_info?.is_vip ? 'VIP' : undefined
        };
      }
    } catch {
      // Cookie 存在但 profile 端点受风控时保持已连接态
    }

    return {
      provider: 'qishui',
      loggedIn: true,
      nickname: '汽水音乐用户'
    };
  }

  async setManualCookie(cookie: string): Promise<AuthStatus> {
    this.credentials.setCookie('qishui', cookie);
    await this.sessionManager.importCookieString(cookie);
    return this.getAuthStatus();
  }

  async logout(): Promise<AuthStatus> {
    this.credentials.clearCookie('qishui');
    await this.sessionManager.clearSession();
    return { provider: 'qishui', loggedIn: false };
  }

  async getUserPlaylists(): Promise<UnifiedPlaylist[]> {
    const cookie = await this.buildCookie();
    if (!cookie) return [];

    try {
      const body = await this.fetchLunaJson(
        'https://api.qishui.com/luna/pc/me/playlists?count=50&device_platform=web'
      );
      const list = Array.isArray(body.playlists)
        ? body.playlists
        : Array.isArray(body.data?.playlists)
          ? body.data.playlists
          : [];
      if (list.length > 0) {
        return list.map((item: Record<string, any>, idx: number) => mapQishuiPlaylist(item, idx));
      }
    } catch {
      // 回退到公开推荐歌单以便至少可浏览
    }

    try {
      const discover = await this.fetchLunaJson(
        'https://beta-luna.douyin.com/luna/discover/mix?device_platform=web',
        false
      );
      const blocks = Array.isArray(discover.blocks) ? discover.blocks : [];
      const playlists: UnifiedPlaylist[] = [];
      for (const block of blocks) {
        for (const item of block.resources ?? []) {
          if (item.entity?.playlist) {
            playlists.push(mapQishuiPlaylist(item.entity.playlist, playlists.length));
          }
        }
      }
      return playlists.slice(0, 12);
    } catch {
      return [];
    }
  }

  async getPlaylistTracks(playlistId: string, limit = 100): Promise<UnifiedTrack[]> {
    const body = await this.fetchLunaJson(
      `https://api.qishui.com/luna/pc/playlist/detail?playlist_id=${encodeURIComponent(playlistId)}&count=${limit}&device_platform=web`
    );
    const resources = Array.isArray(body.media_resources)
      ? body.media_resources
      : Array.isArray(body.tracks)
        ? body.tracks
        : [];
    return resources
      .map((item: Record<string, any>) => mapQishuiTrack(item))
      .filter((t: UnifiedTrack) => Boolean(t.id));
  }

  async searchTracks(keyword: string, limit = 20, offset = 0): Promise<UnifiedTrack[]> {
    const url = `https://api.qishui.com/luna/pc/search/track?q=${encodeURIComponent(keyword)}&count=${limit}&cursor=${offset}&device_platform=web`;
    const body = await this.fetchLunaJson(url);
    const items = Array.isArray(body.result_groups)
      ? body.result_groups.flatMap((g: Record<string, any>) => g.data ?? [])
      : Array.isArray(body.tracks)
        ? body.tracks
        : [];
    return items
      .map((item: Record<string, any>) => mapQishuiTrack(item))
      .filter((t: UnifiedTrack) => Boolean(t.id));
  }

  async resolveShare(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult> {
    let targetKind = kind;
    let targetId = idOrUrl;

    if (kind === 'shortlink') {
      const initialUrl = validateQishuiShareUrl(idOrUrl, '不支持的汽水音乐分享短链域名或协议');

      let res: Response;
      try {
        res = await fetch(initialUrl.toString(), {
          redirect: 'follow',
          headers: DEFAULT_HEADERS,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        throw new ProviderError('NETWORK_ERROR', `汽水分享短链请求失败：${(err as Error).message}`, 'qishui');
      }

      const parsed = validateQishuiShareUrl(res.url, '汽水分享短链重定向目标不受信任');
      const isPlaylistPath = parsed.pathname.includes('playlist');
      const tid = parsed.searchParams.get('track_id') || (!isPlaylistPath ? parsed.searchParams.get('id') : null);
      const pid = parsed.searchParams.get('playlist_id') || (isPlaylistPath ? parsed.searchParams.get('id') : null);
      if (tid) {
        targetKind = 'track';
        targetId = tid;
      } else if (pid) {
        targetKind = 'playlist';
        targetId = pid;
      } else {
        throw new ProviderError('INVALID_SHARE_URL', '无法从汽水分享短链中提取曲目或歌单 ID', 'qishui');
      }
    }

    if (targetKind === 'track') {
      const seoBody = await this.fetchH5SeoTrack(targetId);
      const parsed = extractQishuiSeoStreamAndLyrics(seoBody);
      if (!parsed.track?.id) {
        throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应汽水音乐曲目', 'qishui');
      }
      return { provider: 'qishui', track: parsed.track };
    }

    const detail = await this.fetchLunaJson(
      `https://api.qishui.com/luna/pc/playlist/detail?playlist_id=${encodeURIComponent(targetId)}&count=1&device_platform=web`
    );
    const pl = detail.playlist;
    if (!pl) throw new ProviderError('INVALID_SHARE_URL', '未找到对应汽水歌单', 'qishui');
    return { provider: 'qishui', playlist: mapQishuiPlaylist(pl, 1) };
  }

  async resolveRawStream(trackId: string): Promise<RawStreamResult> {
    // 1. 主链路：已登录会话 / 隐藏签名桥请求完整流
    const hasCookie = Boolean(await this.buildCookie());
    if (hasCookie) {
      try {
        const body = await this.fetchLunaJson(
          `https://api.qishui.com/luna/pc/track_v2?track_id=${encodeURIComponent(trackId)}&device_platform=web`
        );
        const parsed = extractQishuiSeoStreamAndLyrics(body);
        if (parsed.streamUrl) {
          return {
            url: parsed.streamUrl,
            headers: DEFAULT_HEADERS,
            isPreviewOnly: parsed.isPreviewOnly
          };
        }
      } catch {
        // 降级到 H5 公开接口
      }
    }

    // 2. 兜底链路：H5 公开 seo_track 接口（免签名）
    const seoBody = await this.fetchH5SeoTrack(trackId);
    const parsed = extractQishuiSeoStreamAndLyrics(seoBody);
    if (parsed.streamUrl) {
      return {
        url: parsed.streamUrl,
        headers: DEFAULT_HEADERS,
        isPreviewOnly: parsed.isPreviewOnly
      };
    }

    throw new ProviderError('UNAVAILABLE_TRACK', '该汽水曲目暂无可用播放流（可能需要 VIP 或重新登录）', 'qishui');
  }

  async getLyrics(trackId: string): Promise<LyricLine[]> {
    try {
      const seoBody = await this.fetchH5SeoTrack(trackId);
      return extractQishuiSeoStreamAndLyrics(seoBody).lyrics;
    } catch {
      return [];
    }
  }

  private async fetchH5SeoTrack(trackId: string): Promise<Record<string, any>> {
    const url = `https://beta-luna.douyin.com/luna/h5/seo_track?track_id=${encodeURIComponent(trackId)}&device_platform=web`;
    try {
      const res = await fetch(url, {
        headers: DEFAULT_HEADERS,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (!res.ok) {
        throw new ProviderError('NETWORK_ERROR', `汽水 H5 曲目接口异常 (${res.status})`, 'qishui');
      }
      return (await res.json()) as Record<string, any>;
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('NETWORK_ERROR', `汽水 H5 曲目请求失败：${(err as Error).message}`, 'qishui');
    }
  }
}
