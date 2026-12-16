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

const COOKIE_ATTR_KEYS = new Set([
  'max-age',
  'expires',
  'path',
  'domain',
  'samesite',
  'secure',
  'httponly',
  'priority'
]);

/** 清洗 Set-Cookie 属性字段（Max-Age/Expires/Path 等），仅保留有效 Cookie 键值对。 */
export function sanitizeNeteaseCookie(raw: string): string {
  if (!raw?.trim()) return '';
  const map = new Map<string, string>();
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!key || COOKIE_ATTR_KEYS.has(key.toLowerCase())) continue;
    map.set(key, val);
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function toNeteaseProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const obj = typeof err === 'object' && err !== null ? (err as Record<string, any>) : null;
  const body = obj?.body && typeof obj.body === 'object' ? (obj.body as Record<string, any>) : null;
  const bodyCode = Number(body?.code ?? obj?.code);
  const status = Number(obj?.status);
  const rawMsg =
    (typeof body?.message === 'string' && body.message) ||
    (typeof body?.msg === 'string' && body.msg) ||
    (err instanceof Error && err.message) ||
    (typeof obj?.message === 'string' && obj.message) ||
    '';

  if (bodyCode === 301) {
    return new ProviderError('AUTH_EXPIRED', '网易云登录状态已失效，请重新扫码登录', 'netease');
  }
  if (bodyCode === -460 || bodyCode === 405 || bodyCode === 429 || status === 429) {
    return new ProviderError('RATE_LIMITED', rawMsg || '网易云接口触发风控或限流，请稍后再试', 'netease');
  }
  return new ProviderError('NETWORK_ERROR', `网易云请求失败：${rawMsg || '网络异常'}`, 'netease');
}

function isAllowedNeteaseShareHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === '163cn.tv' || host === 'music.163.com' || host.endsWith('.music.163.com');
}

export class NeteaseProvider implements MusicProvider {
  readonly id = 'netease' as const;
  private cachedUid: number | null = null;

  constructor(private readonly credentials: CredentialStore) {}

  private cookie(): string {
    return sanitizeNeteaseCookie(this.credentials.getCookie('netease'));
  }

  private async callApi(name: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const fn = (ncmApi as unknown as Record<string, NcmFn | undefined>)[name];
    if (typeof fn !== 'function') {
      throw new ProviderError('UNKNOWN_ERROR', `网易云接口 ${name} 不可用`, 'netease');
    }
    try {
      const payload: Record<string, unknown> = { ...params };
      if (params.noCookie !== true) {
        const cleanCookie = this.cookie();
        if (cleanCookie) {
          payload.cookie = cleanCookie;
        }
      }
      const res = await fn(payload);
      const code = Number(res.body?.code);
      if (code === 301) {
        throw new ProviderError('AUTH_EXPIRED', '网易云登录状态已失效，请重新扫码登录', 'netease');
      }
      if (code === -460 || code === 405 || code === 429) {
        const msg = String(res.body?.message ?? res.body?.msg ?? '网易云接口触发风控或限流，请稍后再试');
        throw new ProviderError('RATE_LIMITED', msg, 'netease');
      }
      return res.body ?? {};
    } catch (err) {
      throw toNeteaseProviderError(err);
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
      this.credentials.setCookie('netease', sanitizeNeteaseCookie(String(res.cookie)));
      const authStatus = await this.getAuthStatus();
      return { status: 'confirmed', authStatus };
    }
    return { status: 'waiting' };
  }

  async setManualCookie(cookie: string): Promise<AuthStatus> {
    this.credentials.setCookie('netease', sanitizeNeteaseCookie(cookie));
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

  private mapRawStreamItem(item: Record<string, any> | null | undefined): RawStreamResult | null {
    if (!item?.url) return null;
    const trial = item.freeTrialInfo && typeof item.freeTrialInfo === 'object' ? item.freeTrialInfo : null;
    return {
      url: String(item.url).replace(/^http:\/\//i, 'https://'),
      headers: { Referer: 'https://music.163.com/' },
      isPreviewOnly: Boolean(trial && (Number(trial.end) > 0 || Number(trial.start) > 0)),
      previewStartMs: trial?.start != null ? Number(trial.start) * 1000 : undefined,
      previewEndMs: trial?.end != null ? Number(trial.end) * 1000 : undefined,
      bitrate: Number(item.br ?? 0) || undefined
    };
  }

  async resolveRawStream(trackId: string): Promise<RawStreamResult> {
    let lastError: ProviderError | null = null;

    // 1. 优先 song_url_v1 + weapi（规避 @neteasecloudmusicapienhanced/api 默认 xeapi 缺少公钥报错）
    for (const level of ['exhigh', 'standard'] as const) {
      try {
        const body = await this.callApi('song_url_v1', { id: trackId, level, crypto: 'weapi' });
        const item = Array.isArray(body.data) ? body.data[0] : null;
        const resolved = this.mapRawStreamItem(item);
        if (resolved) return resolved;
      } catch (err) {
        const pe = toNeteaseProviderError(err);
        if (pe.code === 'AUTH_EXPIRED') throw pe;
        lastError = pe;
      }
    }

    // 2. 兜底回退经典 song_url（/api/song/enhance/player/url）
    for (const br of [320000, 128000] as const) {
      try {
        const body = await this.callApi('song_url', { id: trackId, br });
        const item = Array.isArray(body.data) ? body.data[0] : null;
        const resolved = this.mapRawStreamItem(item);
        if (resolved) return resolved;
      } catch (err) {
        const pe = toNeteaseProviderError(err);
        if (pe.code === 'AUTH_EXPIRED') throw pe;
        lastError = pe;
      }
    }

    if (lastError && (lastError.code === 'RATE_LIMITED' || lastError.code === 'NETWORK_ERROR')) {
      throw lastError;
    }
    throw new ProviderError('UNAVAILABLE_TRACK', '该网易云曲目暂无可用播放版权或音源', 'netease');
  }

  async getLyrics(trackId: string): Promise<LyricLine[]> {
    const body = await this.callApi('lyric', { id: trackId });
    return parseLrc(String(body.lrc?.lyric ?? ''), String(body.tlyric?.lyric ?? ''));
  }
}
