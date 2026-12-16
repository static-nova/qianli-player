import * as ncmApi from '@neteasecloudmusicapienhanced/api';
import { parseLrc } from '@shared/lyrics';
import { detectShareTarget } from '@shared/share-url';
import type {
  AuthStatus,
  LyricLine,
  QrLoginPollResult,
  QrLoginSession,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import type { CredentialStore } from '@main/storage/credential-store';
import { ProviderError, type MusicProvider, type RawStreamResult } from '../provider.interface';
import { mapNeteasePlaylist, mapNeteaseTrack } from './netease-mapper';

type NcmFn = (params: Record<string, unknown>) => Promise<{ status: number; body: Record<string, any> }>;

function isAllowedNeteaseShareHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === '163cn.tv' || host === 'music.163.com' || host.endsWith('.music.163.com');
}

export class NeteaseProvider implements MusicProvider {
  readonly id = 'netease' as const;
  private cachedUid: number | null = null;

  constructor(private readonly credentials: CredentialStore) {}

  private cookie(): string {
    return this.credentials.getCookie('netease');
  }

  private async callApi(name: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const fn = (ncmApi as unknown as Record<string, NcmFn | undefined>)[name];
    if (typeof fn !== 'function') {
      throw new ProviderError('UNKNOWN_ERROR', `网易云接口 ${name} 不可用`, 'netease');
    }
    try {
      const payload: Record<string, unknown> = {
        ...params,
        realIP: '116.25.146.177'
      };
      if (params.noCookie !== true) {
        payload.cookie = this.cookie();
      }
      const res = await fn(payload);
      if (res.body?.code === 301) {
        throw new ProviderError('AUTH_EXPIRED', '网易云登录状态已失效，请重新扫码登录', 'netease');
      }
      return res.body ?? {};
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('NETWORK_ERROR', `网易云请求失败：${(err as Error).message}`, 'netease');
    }
  }

  async getAuthStatus(): Promise<AuthStatus> {
    if (!this.cookie()) {
      this.cachedUid = null;
      return { provider: 'netease', loggedIn: false };
    }
    try {
      const body = await this.callApi('user_account');
      const profile = body.profile;
      const account = body.account;
      if (!profile?.userId) {
        this.cachedUid = null;
        return { provider: 'netease', loggedIn: false, expired: true };
      }
      this.cachedUid = Number(profile.userId);
      const isVip = Number(account?.vipType ?? profile.vipType ?? 0) > 0;
      return {
        provider: 'netease',
        loggedIn: true,
        nickname: String(profile.nickname ?? '网易云用户'),
        avatarUrl: String(profile.avatarUrl ?? '').replace(/^http:\/\//i, 'https://'),
        vipLabel: isVip ? 'VIP' : undefined
      };
    } catch (err) {
      if (err instanceof ProviderError && err.code === 'AUTH_EXPIRED') {
        this.cachedUid = null;
        return { provider: 'netease', loggedIn: false, expired: true };
      }
      return { provider: 'netease', loggedIn: false };
    }
  }

  async startQrLogin(): Promise<QrLoginSession> {
    const keyRes = await this.callApi('login_qr_key', { timestamp: Date.now() });
    const key = String(keyRes.data?.unikey ?? '');
    if (!key) throw new ProviderError('NETWORK_ERROR', '获取网易云登录二维码 key 失败', 'netease');
    const qrRes = await this.callApi('login_qr_create', { key, qrimg: true, timestamp: Date.now() });
    const qrImageDataUrl = String(qrRes.data?.qrimg ?? '');
    if (!qrImageDataUrl) throw new ProviderError('NETWORK_ERROR', '生成网易云登录二维码失败', 'netease');
    return { key, qrImageDataUrl };
  }

  async pollQrLogin(key: string): Promise<QrLoginPollResult> {
    const res = await this.callApi('login_qr_check', { key, timestamp: Date.now(), noCookie: true });
    const code = Number(res.code);
    if (code === 800) return { status: 'expired' };
    if (code === 801) return { status: 'waiting' };
    if (code === 802) return { status: 'scanned' };
    if (code === 803 && res.cookie) {
      this.credentials.setCookie('netease', String(res.cookie));
      const authStatus = await this.getAuthStatus();
      return { status: 'confirmed', authStatus };
    }
    return { status: 'waiting' };
  }

  async setManualCookie(cookie: string): Promise<AuthStatus> {
    this.credentials.setCookie('netease', cookie);
    return this.getAuthStatus();
  }

  async logout(): Promise<AuthStatus> {
    this.credentials.clearCookie('netease');
    this.cachedUid = null;
    return { provider: 'netease', loggedIn: false };
  }

  async getUserPlaylists(): Promise<UnifiedPlaylist[]> {
    if (!this.cachedUid) {
      const status = await this.getAuthStatus();
      if (!status.loggedIn || !this.cachedUid) return [];
    }
    const body = await this.callApi('user_playlist', { uid: this.cachedUid, limit: 100, offset: 0 });
    const list = Array.isArray(body.playlist) ? body.playlist : [];
    return list.map((item: Record<string, any>, idx: number) => mapNeteasePlaylist(item, idx));
  }

  async getPlaylistTracks(playlistId: string, limit = 100, offset = 0): Promise<UnifiedTrack[]> {
    const body = await this.callApi('playlist_track_all', { id: playlistId, limit, offset });
    const songs = Array.isArray(body.songs) ? body.songs : [];
    const privileges = Array.isArray(body.privileges) ? body.privileges : [];
    const privMap = new Map<string, Record<string, any>>();
    for (const p of privileges) privMap.set(String(p.id), p);

    return songs.map((s: Record<string, any>) =>
      mapNeteaseTrack({ ...s, privilege: privMap.get(String(s.id)) ?? s.privilege })
    );
  }

  async searchTracks(keyword: string, limit = 30, offset = 0): Promise<UnifiedTrack[]> {
    const body = await this.callApi('cloudsearch', { keywords: keyword, type: 1, limit, offset });
    const songs = Array.isArray(body.result?.songs) ? body.result.songs : [];
    return songs.map((s: Record<string, any>) => mapNeteaseTrack(s));
  }

  async resolveShare(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult> {
    let targetKind = kind;
    let targetId = idOrUrl;

    if (kind === 'shortlink') {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(idOrUrl);
      } catch {
        throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
      }

      if (
        (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
        !isAllowedNeteaseShareHost(parsedUrl.hostname)
      ) {
        throw new ProviderError('INVALID_SHARE_URL', '不支持的网易云分享短链域名或协议', 'netease');
      }

      let res: Response;
      try {
        res = await fetch(parsedUrl.toString(), {
          redirect: 'follow',
          signal: AbortSignal.timeout(10_000)
        });
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        throw new ProviderError('NETWORK_ERROR', `网易云短链请求失败：${(err as Error).message}`, 'netease');
      }

      let finalParsed: URL;
      try {
        finalParsed = new URL(res.url);
      } catch {
        throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
      }
      if (
        (finalParsed.protocol !== 'http:' && finalParsed.protocol !== 'https:') ||
        !isAllowedNeteaseShareHost(finalParsed.hostname)
      ) {
        throw new ProviderError('INVALID_SHARE_URL', '网易云短链重定向目标不受信任', 'netease');
      }

      const finalUrl = finalParsed.toString();
      const detected = detectShareTarget(finalUrl);
      if (
        detected?.provider === 'netease' &&
        (detected.kind === 'track' || detected.kind === 'playlist') &&
        detected.id
      ) {
        targetKind = detected.kind;
        targetId = detected.id;
      } else {
        throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
      }
    }

    if (targetKind === 'track') {
      const body = await this.callApi('song_detail', { ids: targetId });
      const song = body.songs?.[0];
      if (!song) throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应网易云歌曲', 'netease');
      return { provider: 'netease', track: mapNeteaseTrack(song) };
    }

    const body = await this.callApi('playlist_detail', { id: targetId });
    if (!body.playlist) throw new ProviderError('INVALID_SHARE_URL', '未找到对应网易云歌单', 'netease');
    return { provider: 'netease', playlist: mapNeteasePlaylist(body.playlist, 1) };
  }

  async resolveRawStream(trackId: string): Promise<RawStreamResult> {
    for (const level of ['exhigh', 'standard']) {
      const body = await this.callApi('song_url_v1', { id: trackId, level });
      const item = Array.isArray(body.data) ? body.data[0] : null;
      if (item?.url) {
        const trial = item.freeTrialInfo;
        return {
          url: String(item.url).replace(/^http:\/\//i, 'https://'),
          headers: { Referer: 'https://music.163.com/' },
          isPreviewOnly: Boolean(trial && (trial.end > 0 || trial.start > 0)),
          previewStartMs: trial?.start != null ? Number(trial.start) * 1000 : undefined,
          previewEndMs: trial?.end != null ? Number(trial.end) * 1000 : undefined,
          bitrate: Number(item.br ?? 0) || undefined
        };
      }
    }
    throw new ProviderError('UNAVAILABLE_TRACK', '该网易云曲目暂无可用播放版权或音源', 'netease');
  }

  async getLyrics(trackId: string): Promise<LyricLine[]> {
    const body = await this.callApi('lyric', { id: trackId });
    return parseLrc(String(body.lrc?.lyric ?? ''), String(body.tlyric?.lyric ?? ''));
  }
}
