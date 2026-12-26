import { randomUUID } from 'node:crypto';
import { StreamBudget, retryDeadline } from '../stream-budget';
import { postNeteaseEapi } from './netease-eapi';
import * as ncmApi from './netease-api';
import {
  getNeteaseFallbackBitrates,
  getNeteaseQualityFallbackOrder,
  parseAudioQuality
} from '@shared/audio-quality';
import { parseLyricsBundle } from '@shared/lyrics';
import { PROVIDER_DESCRIPTORS } from '@shared/providers';
import { detectShareTarget } from '@shared/share-url';
import type {
  AlbumDetailData,
  ArtistDetailData,
  AudioQuality,
  AuthStatus,
  CloudTracksPage,
  HomeDiscoverData,
  HotSearchItem,
  LyricLine,
  QrLoginPollResult,
  QrLoginSession,
  RecentTrackEntry,
  SearchPageResult,
  SearchSuggestResult,
  SearchType,
  ShareResolveResult,
  ToplistItem,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import type { CredentialStore, CredentialWriteResult } from '@main/storage/credential-store';
import { ProviderError, type MusicProvider, type RawStreamResult } from '../provider.interface';
import {
  mapNeteaseAlbum,
  mapNeteaseArtist,
  mapNeteaseDiscoverPlaylist,
  mapNeteaseNewSong,
  mapNeteasePlaylist,
  mapNeteaseTrack
} from './netease-mapper';

type NcmFn = (params: Record<string, unknown>) => Promise<{ status: number; body: Record<string, any>; cookie?: string[]; headers?: HeadersInit }>;

const API_TIMEOUT_MS = 12_000;
const MAX_SHORTLINK_REDIRECTS = 5;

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

/** 清洗 Set-Cookie 属性、Cookie: 请求头前缀与 CRLF，仅保留合法 Cookie 键值对。 */
export function sanitizeNeteaseCookie(raw: string): string {
  if (!raw?.trim()) return '';
  const normalized = raw.replace(/[\r\n]+/g, '; ').replace(/^\s*cookie\s*:\s*/i, '');
  const map = new Map<string, string>();
  for (const part of normalized.split(';')) {
    const trimmed = part.trim().replace(/^cookie\s*:\s*/i, '').trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!key || /[\s;:,]/.test(key) || COOKIE_ATTR_KEYS.has(key.toLowerCase())) continue;
    map.set(key, val);
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function hasNeteaseMusicU(sanitizedCookie: string): boolean {
  if (!sanitizedCookie) return false;
  for (const part of sanitizedCookie.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() === 'MUSIC_U' && trimmed.slice(eq + 1).trim().length > 0) {
      return true;
    }
  }
  return false;
}

const riskCodes = new Set([-460, -462, 403, 405, 429, 460, 461, 462, 480, 481, 8821]);

function riskError(code: number) {
  const message = [8821, 462, -462].includes(code) ? '触发安全验证，建议改用 Cookie 登录'
    : '检测到您的网络环境存在风险或请求过频，请稍后再试';
  return new ProviderError('RATE_LIMITED', message, 'netease');
}

function toNeteaseProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof ReferenceError && /\bresult is not defined\b/i.test(err.message)) {
    return new ProviderError('NETWORK_ERROR', '网易云二维码状态校验失败，请检查网络后重试', 'netease');
  }
  const obj = typeof err === 'object' && err !== null ? (err as Record<string, any>) : null;
  const body = obj?.body && typeof obj.body === 'object' ? (obj.body as Record<string, any>) : null;
  const innerBody = body?.body && typeof body.body === 'object' ? (body.body as Record<string, any>) : null;
  const bodyCode = Number(innerBody?.code ?? body?.code ?? obj?.code);
  const status = Number(obj?.status);
  const rawMsg =
    (typeof innerBody?.message === 'string' && innerBody.message) ||
    (typeof innerBody?.msg === 'string' && innerBody.msg) ||
    (typeof body?.message === 'string' && body.message) ||
    (typeof body?.msg === 'string' && body.msg) ||
    (err instanceof Error && err.message) ||
    (typeof obj?.message === 'string' && obj.message) ||
    '';

  if (bodyCode === 301 || bodyCode === 401 || status === 401) {
    return new ProviderError('AUTH_EXPIRED', '网易云登录状态已失效，请重新扫码登录', 'netease');
  }
  for (const code of [bodyCode, Number(body?.code), status]) {
    if (riskCodes.has(code)) return riskError(code);
  }
  if (/\bstatus code (?:403|429)\b/i.test(rawMsg)) return riskError(429);
  return new ProviderError('NETWORK_ERROR', '网易云请求失败，请检查网络', 'netease');
}

const UNSUPPORTED_AUDIO_CODECS = new Set([
  'av3a',
  'ac3',
  'ac-3',
  'eac3',
  'ec-3',
  'alac',
  'dts',
  'dolby',
  'atmos',
  'ncm'
]);

function isUnsupportedNeteaseStreamItem(item: Record<string, any>, resolvedQuality?: AudioQuality): boolean {
  // Audio Vivid (av3a) 在 Electron/Chromium 原生 <audio> 中无解码器，跳过并由上层回退可播档位
  if (resolvedQuality === 'vivid') return true;
  const encodeType = typeof item.encodeType === 'string' ? item.encodeType.trim().toLowerCase() : '';
  const fileType = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
  if (UNSUPPORTED_AUDIO_CODECS.has(encodeType) || UNSUPPORTED_AUDIO_CODECS.has(fileType)) {
    return true;
  }
  const urlStr = typeof item.url === 'string' ? item.url : '';
  if (/\.(?:av3a|ac3|eac3|dts|ncm)(?:$|[?#])/i.test(urlStr)) {
    return true;
  }
  return false;
}

function isAllowedNeteaseShareHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === '163cn.tv' || host === 'music.163.com' || host.endsWith('.music.163.com');
}

/** 结合 user_account 与 vip_info/vip_info_v2 精准识别黑胶 SVIP 与普通 VIP。 */
export function resolveNeteaseVipLabel(
  account: Record<string, any> | null | undefined,
  profile: Record<string, any> | null | undefined,
  vipInfoBody?: Record<string, any> | null,
  nowMs = Date.now()
): string | undefined {
  const isVipByAccount = Number(account?.vipType ?? profile?.vipType ?? 0) > 0;
  const data =
    vipInfoBody && typeof vipInfoBody.data === 'object' && vipInfoBody.data !== null
      ? (vipInfoBody.data as Record<string, any>)
      : null;

  if (data) {
    const redplus =
      data.redplus && typeof data.redplus === 'object' ? (data.redplus as Record<string, any>) : null;
    const associator =
      data.associator && typeof data.associator === 'object'
        ? (data.associator as Record<string, any>)
        : null;
    const musicPackage =
      data.musicPackage && typeof data.musicPackage === 'object'
        ? (data.musicPackage as Record<string, any>)
        : null;

    const redplusExpire = Number(redplus?.expireTime ?? 0);
    const hasActiveSvip =
      redplusExpire > nowMs ||
      redplus?.rights === true ||
      (redplusExpire === 0 &&
        Number(redplus?.vipCode ?? 0) > 0 &&
        Boolean(redplus?.isSign || redplus?.dynamicIconUrl || redplus?.iconUrl)) ||
      Number(associator?.vipCode ?? 0) >= 200 ||
      (typeof associator?.iconUrl === 'string' && /svip/i.test(associator.iconUrl)) ||
      (typeof data.redVipDynamicIconUrl === 'string' && /svip/i.test(data.redVipDynamicIconUrl));

    if (hasActiveSvip) return 'SVIP';

    const hasActiveVip =
      Number(associator?.expireTime ?? 0) > nowMs ||
      associator?.rights === true ||
      Number(musicPackage?.expireTime ?? 0) > nowMs ||
      musicPackage?.rights === true ||
      isVipByAccount;

    if (hasActiveVip) return 'VIP';
  }

  return isVipByAccount ? 'VIP' : undefined;
}

function isAllowedNeteaseShareUrl(parsed: URL, allowHttp = false): boolean {
  if (parsed.port !== '') return false;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    return false;
  }
  return isAllowedNeteaseShareHost(parsed.hostname);
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (
    h === '::1' ||
    h === '::' ||
    h.startsWith('fe80:') ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('::ffff:')
  ) {
    return true;
  }
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isSafeUpstreamStreamUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  return !isPrivateOrLocalHostname(parsed.hostname);
}

function parseStrictCode(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isInteger(parsed) && Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function classifyPlaylistTracks502(rawMsg: unknown, allowDuplicate: boolean): never {
  if (typeof rawMsg !== 'string') {
    throw new ProviderError('NETWORK_ERROR', '网络连接异常，请稍后重试', 'netease');
  }
  const msg = rawMsg.trim();
  if (/\bstatus code (?:403|429)\b/i.test(msg)) {
    throw new ProviderError('RATE_LIMITED', '请求过于频繁，请稍后再试', 'netease');
  }
  if (allowDuplicate && /歌单内歌曲重复|已在此歌单|已存在|歌曲重复|duplicate|already exist/i.test(msg)) {
    throw new ProviderError('ALREADY_EXISTS', '该歌曲已在此歌单中', 'netease');
  }
  if (
    !msg ||
    /timeout|timed out|network error|econn|enotfound|eai_again|socket|request failed with status code|err_network|ehostunreach|epipe|aborted|hang up|fetch failed/i.test(msg)
  ) {
    throw new ProviderError('NETWORK_ERROR', '网络连接异常，请稍后重试', 'netease');
  }
  throw new ProviderError('UNKNOWN_ERROR', '歌单操作失败，请稍后重试', 'netease');
}

function assertNeteaseWriteSuccess(
  body: Record<string, any>,
  options: {
    allowNestedBody: boolean;
    fallbackErrorMessage: string;
    handle502?: (rawMsg: unknown) => never;
  }
): void {
  const outerCode = parseStrictCode(body.code);
  const outerStatus = parseStrictCode(body.status);
  const innerObj =
    body.body && typeof body.body === 'object' && !Array.isArray(body.body)
      ? (body.body as Record<string, any>)
      : null;

  // Only display known business errors. Upstream text may echo credentials.
  const message = innerObj?.message ?? innerObj?.msg ?? body.message ?? body.msg;
  const safeMessage = message === '无权移出' ? '无权移出' : options.fallbackErrorMessage;

  if (!options.allowNestedBody) {
    if (outerCode === null) {
      throw new ProviderError('WRITE_UNCONFIRMED', '操作结果待确认，请刷新后查看', 'netease');
    }
    if (outerCode !== 200) {
      throw new ProviderError(
        'UNKNOWN_ERROR',
        safeMessage,
        'netease'
      );
    }
    if (innerObj) {
      const innerCode = parseStrictCode(innerObj.code);
      if (innerCode !== null && innerCode !== 200) {
        throw new ProviderError(
          'UNKNOWN_ERROR',
          safeMessage,
          'netease'
        );
      }
      if (
        innerCode === null &&
        Object.keys(innerObj).length > 0 &&
        ('code' in innerObj || 'message' in innerObj || 'msg' in innerObj)
      ) {
        throw new ProviderError('WRITE_UNCONFIRMED', '操作结果待确认，请刷新后查看', 'netease');
      }
    }
    return;
  }

  if (innerObj) {
    const innerCode = parseStrictCode(innerObj.code);
    const outerFailed =
      (outerCode !== null && outerCode !== 200) || (outerStatus !== null && outerStatus !== 200);
    if (outerFailed) {
      if (innerCode === 200) {
        throw new ProviderError('WRITE_UNCONFIRMED', '操作结果待确认，请刷新后查看', 'netease');
      }
      if (innerCode === 502 && options.handle502) {
        options.handle502(innerObj.message ?? innerObj.msg ?? body.message ?? body.msg);
      }
      throw new ProviderError(
        'UNKNOWN_ERROR',
        safeMessage,
        'netease'
      );
    }
    if (innerCode === null) {
      throw new ProviderError('WRITE_UNCONFIRMED', '操作结果待确认，请刷新后查看', 'netease');
    }
    if (innerCode === 200) return;
    if (innerCode === 502 && options.handle502) {
      options.handle502(innerObj.message ?? innerObj.msg ?? body.message ?? body.msg);
    }
    throw new ProviderError(
      'UNKNOWN_ERROR',
      safeMessage,
      'netease'
    );
  }

  if (outerCode === null) {
    throw new ProviderError('WRITE_UNCONFIRMED', '操作结果待确认，请刷新后查看', 'netease');
  }
  if (outerCode === 200) return;
  if (outerCode === 502 && options.handle502) {
    options.handle502(body.message ?? body.msg);
  }
  throw new ProviderError(
    'UNKNOWN_ERROR',
    safeMessage,
    'netease'
  );
}

export class NeteaseProvider implements MusicProvider {
  readonly id = 'netease' as const;
  readonly capabilities = PROVIDER_DESCRIPTORS.netease.capabilities;
  private sessionRevision = 0;
  private streamLimit?: { revision: number; until: number };

  private streamError(err: unknown, revision: number, budget: StreamBudget): ProviderError {
    budget.signal.throwIfAborted();
    if (revision !== this.sessionRevision) throw new ProviderError('AUTH_REQUIRED', '账号已切换，请重试', 'netease');
    const pe = toNeteaseProviderError(err);
    if (pe.code === 'RATE_LIMITED') {
      const response = err as { headers?: HeadersInit; response?: { headers?: HeadersInit } };
      const headers = response?.headers ?? response?.response?.headers;
      const until = retryDeadline(new Headers(headers).get('retry-after'));
      this.streamLimit = { revision, until };
      throw pe;
    }
    if (pe.code === 'AUTH_EXPIRED' || pe.code === 'AUTH_REQUIRED') throw pe;
    return pe;
  }
  private loginAttemptSeq = 0;
  private activeLoginAttemptId = 0;
  private activeQrSession: { key: string; attemptId: number } | null = null;
  private readonly qrKeyAttempts = new Map<string, number>();
  private lastCommittedStatus: AuthStatus | null = null;
  private playlistDetailSeq = 0;
  private playlistPageCache?: {
    id: string; revision: number; ids: string[]; tracks: Map<string, UnifiedTrack>; expires: number
  };
  private readonly cloudIdMap = new Map<string, string>();
  private authExpired = false;
  private cachedUid: number | null = null;
  private anonymousCookie: string | null = null;
  private anonymousInitPromise: Promise<string> | null = null;
  private readonly lyricsCache = new Map<string, { lines: LyricLine[]; expiresAt: number }>();
  private readonly lyricsInFlight = new Map<string, Promise<LyricLine[]>>();

  private static readonly LYRICS_CACHE_MAX = 300;
  private static readonly LYRICS_CACHE_TTL_MS = 30 * 60 * 1000;
  private static readonly LYRICS_EMPTY_TTL_MS = 5 * 60 * 1000;

  private readonly deviceId: string;

  constructor(private readonly credentials: CredentialStore,
    private readonly options: { fetchImpl?: typeof fetch; enablePcEapi?: boolean } = {}) {
    if (options.fetchImpl && typeof ncmApi.setNeteaseApiFetch === 'function') {
      ncmApi.setNeteaseApiFetch(options.fetchImpl);
    }
    this.deviceId = credentials.getCredentialPayload?.('netease')?.extra?.deviceId || randomUUID();
  }

  private saveProfile(cookie: string, status: AuthStatus) {
    const { nickname = '', avatarUrl = '', vipLabel = '', accountId } = status;
    const deviceId = cookie.match(/(?:^|;\s*)deviceId=([^;]+)/)?.[1] || this.deviceId;
    return this.credentials.setCredentialPayload('netease', {
      v: 1, cookie, accountId, extra: { nickname, avatarUrl, vipLabel, deviceId }
    });
  }

  getSessionRevision(): number {
    return this.sessionRevision;
  }

  cancelPendingLogin(key?: string): boolean {
    if (key !== undefined && this.activeQrSession?.key !== key) {
      return false;
    }
    this.activeLoginAttemptId = ++this.loginAttemptSeq;
    this.activeQrSession = null;
    return true;
  }

  private rememberQrKey(key: string, attemptId: number): void {
    this.qrKeyAttempts.set(key, attemptId);
    if (this.qrKeyAttempts.size > 32) {
      const oldestKey = this.qrKeyAttempts.keys().next().value;
      if (oldestKey !== undefined) this.qrKeyAttempts.delete(oldestKey);
    }
  }

  private normalizeWriteResult(raw: unknown): CredentialWriteResult {
    if (raw && typeof raw === 'object' && 'persistence' in raw) {
      const res = raw as CredentialWriteResult;
      if (res.persistence === 'persisted' || res.persistence === 'memory-only' || res.persistence === 'failed') {
        return res;
      }
    }
    return { persistence: 'persisted' };
  }

  private applyPersistenceMetadata(status: AuthStatus, writeRes: CredentialWriteResult): AuthStatus {
    if (writeRes.persistence === 'persisted') {
      return { ...status, persistence: 'persisted' };
    }
    return {
      ...status,
      persistence: writeRes.persistence,
      ...(writeRes.reason ? { persistenceReason: writeRes.reason } : {}),
      ...(writeRes.logoutMarkerWritten !== undefined ? { logoutMarkerWritten: writeRes.logoutMarkerWritten } : {})
    };
  }

  private cookie(): string {
    return sanitizeNeteaseCookie(this.credentials.getCookie('netease'));
  }

  private async ensureAnonymousCookie(budget?: StreamBudget): Promise<string> {
    if (this.anonymousCookie !== null) return this.anonymousCookie;
    if (!this.anonymousInitPromise) {
      this.anonymousInitPromise = (async () => {
        const fn = (ncmApi as unknown as Record<string, NcmFn | undefined>).register_anonimous;
        if (typeof fn !== 'function') {
          this.anonymousCookie = '';
          return '';
        }
        try {
          const res = await fn({ timeout: budget ? Math.min(API_TIMEOUT_MS, budget.next()) : API_TIMEOUT_MS });
          if (riskCodes.has(Number(res?.status)) || riskCodes.has(Number(res?.body?.code))) throw res;
          const rawCookie =
            typeof res?.body?.cookie === 'string'
              ? res.body.cookie
              : Array.isArray(res?.cookie)
                ? res.cookie.join('; ')
                : '';
          const cleaned = sanitizeNeteaseCookie(rawCookie);
          this.anonymousCookie = cleaned;
          return cleaned;
        } catch (err) {
          if (toNeteaseProviderError(err).code === 'RATE_LIMITED') throw err;
          if (budget) throw new ProviderError('AUTH_REQUIRED', '匿名会话初始化失败，请稍后重试', 'netease');
          return '';
        } finally {
          this.anonymousInitPromise = null;
        }
      })();
    }
    return this.anonymousInitPromise;
  }

  private async callApi(name: string, params: Record<string, unknown> = {}, budget?: StreamBudget): Promise<Record<string, any>> {
    const fn = (ncmApi as unknown as Record<string, NcmFn | undefined>)[name];
    if (typeof fn !== 'function') {
      throw new ProviderError('UNKNOWN_ERROR', `网易云接口 ${name} 不可用`, 'netease');
    }
    const revision = this.sessionRevision;
    const usesExplicitCookie = typeof params.cookie === 'string';
    const sessionCookie = !params.noCookie && !usesExplicitCookie ? this.cookie() : '';
    try {
      const { noCookie, ...restParams } = params;
      const payload: Record<string, unknown> = {
        timeout: API_TIMEOUT_MS,
        ...restParams
      };
      if (noCookie !== true && !usesExplicitCookie) {
        if (sessionCookie) {
          payload.cookie = sessionCookie;
        } else {
          const anonCookie = await this.ensureAnonymousCookie(budget);
          if (anonCookie) {
            payload.cookie = anonCookie;
          }
        }
      }
      if (budget) {
        if (revision !== this.sessionRevision) throw new ProviderError('AUTH_REQUIRED', '账号已切换，请重试', 'netease');
        payload.timeout = Math.min(API_TIMEOUT_MS, budget.next());
      }
      const res = await fn(payload);
      budget?.signal.throwIfAborted();
      if (budget && revision !== this.sessionRevision) throw new ProviderError('AUTH_REQUIRED', '账号已切换，请重试', 'netease');
      if (name === 'playlist_tracks' || name === 'playlist_delete' || name === 'like') {
        this.playlistDetailSeq++;
        this.playlistPageCache = undefined;
      }
      const rawBody = res?.body && typeof res.body === 'object' ? res.body : {};
      const innerBody =
        rawBody.body && typeof rawBody.body === 'object' ? (rawBody.body as Record<string, any>) : null;
      const outerCode = parseStrictCode(rawBody.code);
      const innerCode = innerBody ? parseStrictCode(innerBody.code) : null;
      if (outerCode === 301 || innerCode === 301 || (budget && [outerCode, innerCode, res?.status].includes(401))) {
        throw new ProviderError('AUTH_EXPIRED', '网易云登录状态已失效，请重新扫码登录', 'netease');
      }
      const streamCode = budget ? parseStrictCode(rawBody.data?.[0]?.code) : null;
      if (streamCode === 301 || streamCode === 401) throw new ProviderError('AUTH_EXPIRED', '网易云登录状态已失效，请重新扫码登录', 'netease');
      for (const code of [outerCode, innerCode, Number(res?.status), streamCode]) {
        if (code !== null && riskCodes.has(code)) throw Object.assign(riskError(code), { headers: res?.headers });
      }
      const rawMsg = innerBody?.message ?? innerBody?.msg ?? rawBody.message ?? rawBody.msg;
      if (
        (outerCode === 502 || innerCode === 502) &&
        typeof rawMsg === 'string' &&
        /\bstatus code (?:403|429)\b/i.test(rawMsg)
      ) {
        throw new ProviderError('RATE_LIMITED', '网易云接口触发风控或限流，请稍后再试', 'netease');
      }
      return rawBody;
    } catch (err) {
      budget?.signal.throwIfAborted();
      // 上游 song_url.js 在 res.body.data 缺失时执行 result.sort() 会抛出 TypeError，视为无可用音源
      if (name === 'song_url' && err instanceof TypeError) {
        return { data: [] };
      }
      const pe = toNeteaseProviderError(err);
      if (pe.code === 'AUTH_EXPIRED' && !usesExplicitCookie) {
        // 匿名请求的 301 只影响本次调用，不能广播为当前账号过期。
        if (!hasNeteaseMusicU(sessionCookie)) {
          throw new ProviderError('AUTH_REQUIRED', '该请求需要登录', 'netease');
        }
        if (revision !== this.sessionRevision) {
          throw new ProviderError('AUTH_REQUIRED', '账号已切换，请重试', 'netease');
        }
        this.authExpired = true;
        this.cachedUid = null;
      }
      if (budget) throw this.streamError(err, revision, budget);
      throw pe;
    }
  }

  private async fetchVipInfoQuietly(uid: number, explicitCookie?: string): Promise<Record<string, any> | null> {
    const params: Record<string, unknown> = { uid };
    if (explicitCookie) params.cookie = explicitCookie;

    for (const apiName of ['vip_info', 'vip_info_v2'] as const) {
      try {
        const body = await this.callApi(apiName, params);
        if (body && typeof body.data === 'object' && body.data !== null) {
          return body;
        }
      } catch {
        // 会员详情端点失败时静默回退，避免阻塞主登录态判定
      }
    }
    return null;
  }

  private async verifyCookieStatus(cleanedCookie: string): Promise<AuthStatus & { uid?: number }> {
    try {
      const body = await this.callApi('user_account', { cookie: cleanedCookie });
      const profile = body.profile;
      const account = body.account;
      if (!profile?.userId) {
        return { provider: 'netease', loggedIn: false, expired: true };
      }
      const uid = Number(profile.userId);
      const vipInfo = await this.fetchVipInfoQuietly(uid, cleanedCookie);
      const vipLabel = resolveNeteaseVipLabel(account, profile, vipInfo);
      return {
        uid,
        accountId: String(uid),
        provider: 'netease',
        loggedIn: true,
        nickname: String(profile.nickname ?? '网易云用户'),
        avatarUrl: String(profile.avatarUrl ?? '').replace(/^http:\/\//i, 'https://'),
        vipLabel
      };
    } catch (err) {
      if (err instanceof ProviderError && err.code === 'AUTH_EXPIRED') {
        return { provider: 'netease', loggedIn: false, expired: true };
      }
      if (err instanceof ProviderError && err.code === 'NETWORK_ERROR') {
        return { provider: 'netease', loggedIn: false, offline: true };
      }
      return { provider: 'netease', loggedIn: false };
    }
  }

  async getAuthStatus(): Promise<AuthStatus> {
    const revision = this.sessionRevision;
    const currentCookie = this.cookie();
    if (!currentCookie || !hasNeteaseMusicU(currentCookie)) {
      this.cachedUid = null;
      const status: AuthStatus = { provider: 'netease', loggedIn: false };
      this.lastCommittedStatus = status;
      return status;
    }
    try {
      const body = await this.callApi('user_account').catch(async err => {
        if (!(err instanceof ProviderError && err.code === 'NETWORK_ERROR')) throw err;
        await new Promise(resolve => setTimeout(resolve, 800));
        if (revision !== this.sessionRevision) throw err;
        return this.callApi('user_account');
      });
      if (revision !== this.sessionRevision) {
        return this.lastCommittedStatus ?? { provider: 'netease', loggedIn: false };
      }
      const profile = body.profile;
      const account = body.account;
      if (!profile?.userId) {
        this.authExpired = true;
        this.cachedUid = null;
        const status: AuthStatus = { provider: 'netease', loggedIn: false, expired: true };
        this.lastCommittedStatus = status;
        return status;
      }
      const uid = Number(profile.userId);
      const vipInfo = await this.fetchVipInfoQuietly(uid);
      if (revision !== this.sessionRevision) {
        return this.lastCommittedStatus ?? { provider: 'netease', loggedIn: false };
      }
      this.authExpired = false;
      this.cachedUid = uid;
      const vipLabel = resolveNeteaseVipLabel(account, profile, vipInfo);
      const status: AuthStatus = {
        accountId: String(uid),
        provider: 'netease',
        loggedIn: true,
        nickname: String(profile.nickname ?? '网易云用户'),
        avatarUrl: String(profile.avatarUrl ?? '').replace(/^http:\/\//i, 'https://'),
        vipLabel,
        sessionRevision: revision
      };
      const saved = this.applyPersistenceMetadata(status, this.normalizeWriteResult(this.saveProfile(currentCookie, status)));
      this.lastCommittedStatus = saved;
      return saved;
    } catch (err) {
      if (revision !== this.sessionRevision) {
        return this.lastCommittedStatus ?? { provider: 'netease', loggedIn: false };
      }
      if (err instanceof ProviderError && err.code === 'AUTH_EXPIRED') {
        this.cachedUid = null;
        const status: AuthStatus = { provider: 'netease', loggedIn: false, expired: true };
        this.lastCommittedStatus = status;
        return status;
      }
      if (err instanceof ProviderError && err.code === 'NETWORK_ERROR') {
        const saved = this.credentials.getCredentialPayload?.('netease');
        if (!this.authExpired && saved?.accountId && saved.cookie === currentCookie) {
          const { nickname, avatarUrl, vipLabel } = saved.extra ?? {};
          this.cachedUid = Number(saved.accountId);
          return { provider: 'netease', loggedIn: true, offline: true, accountId: saved.accountId,
            nickname, avatarUrl, vipLabel, sessionRevision: revision };
        }
        return { provider: 'netease', loggedIn: false, offline: true };
      }
      return { provider: 'netease', loggedIn: false };
    }
  }

  async startQrLogin(): Promise<QrLoginSession> {
    const attemptId = ++this.loginAttemptSeq;
    this.activeLoginAttemptId = attemptId;
    this.activeQrSession = null;

    const keyRes = await this.callApi('login_qr_key', { timestamp: Date.now(), noCookie: true });
    const key = String(keyRes.data?.unikey ?? '');
    if (!key) throw new ProviderError('NETWORK_ERROR', '获取网易云登录二维码 key 失败', 'netease');
    const qrRes = await this.callApi('login_qr_create', {
      key,
      qrimg: true,
      timestamp: Date.now(),
      noCookie: true
    });
    const qrImageDataUrl = String(qrRes.data?.qrimg ?? '');
    if (!qrImageDataUrl) throw new ProviderError('NETWORK_ERROR', '生成网易云登录二维码失败', 'netease');

    this.rememberQrKey(key, attemptId);
    if (attemptId === this.activeLoginAttemptId) {
      this.activeQrSession = { key, attemptId };
    }
    return { key, qrImageDataUrl };
  }

  async pollQrLogin(key: string): Promise<QrLoginPollResult> {
    let attemptId: number;
    if (this.activeQrSession?.key === key) {
      attemptId = this.activeQrSession.attemptId;
    } else if (this.qrKeyAttempts.has(key)) {
      return { status: 'cancelled' };
    } else {
      attemptId = ++this.loginAttemptSeq;
      this.activeLoginAttemptId = attemptId;
      this.activeQrSession = { key, attemptId };
      this.rememberQrKey(key, attemptId);
    }

    const res = await this.callApi('login_qr_check', { key, timestamp: Date.now(), noCookie: true });
    if (attemptId !== this.activeLoginAttemptId) return { status: 'cancelled' };

    const code = Number(res.code);
    if (code === 800) return { status: 'expired' };
    if (code === 801) return { status: 'waiting' };
    if (code === 802) return { status: 'scanned' };
    if (code === 803) {
      const cleaned = sanitizeNeteaseCookie(String(res.cookie ?? ''));
      if (!cleaned || !hasNeteaseMusicU(cleaned)) {
        throw new ProviderError('AUTH_REQUIRED', '网易云扫码确认未返回有效登录凭证，请重新扫码', 'netease');
      }
      const { uid, ...verifiedStatus } = await this.verifyCookieStatus(cleaned);
      if (attemptId !== this.activeLoginAttemptId) return { status: 'cancelled' };
      if (!verifiedStatus.loggedIn) {
        throw new ProviderError(
          verifiedStatus.offline ? 'NETWORK_ERROR' : 'AUTH_REQUIRED',
          verifiedStatus.offline
            ? '扫码已完成，但校验登录状态时网络异常，请重试'
            : '网易云扫码登录凭证校验失败，请重新扫码',
          'netease'
        );
      }
      // 提交前立即消耗当前尝试编号，杜绝同 key 并发轮询二次覆盖
      this.activeQrSession = null;
      this.activeLoginAttemptId = ++this.loginAttemptSeq;
      const writeRes = this.normalizeWriteResult(this.saveProfile(cleaned, verifiedStatus));
      this.sessionRevision++;
      this.cloudIdMap.clear();
      this.authExpired = false;
      this.cachedUid = uid ?? null;
      const authStatus = this.applyPersistenceMetadata(
        { ...verifiedStatus, sessionRevision: this.sessionRevision },
        writeRes
      );
      this.lastCommittedStatus = authStatus;
      return { status: 'confirmed', authStatus };
    }
    return { status: 'waiting' };
  }

  async setManualCookie(cookie: string): Promise<AuthStatus> {
    const token = cookie.trim();
    const cleaned = sanitizeNeteaseCookie(/^[^=\s;]{16,}$/.test(token) ? 'MUSIC_U=' + token : token);
    if (!cleaned || !hasNeteaseMusicU(cleaned)) {
      throw new ProviderError('AUTH_REQUIRED', 'Cookie 缺少有效的 MUSIC_U 字段，请检查后重试', 'netease');
    }
    const attemptId = ++this.loginAttemptSeq;
    this.activeLoginAttemptId = attemptId;
    this.activeQrSession = null;

    const { uid, ...verifiedStatus } = await this.verifyCookieStatus(cleaned);
    if (attemptId !== this.activeLoginAttemptId) {
      return {
        provider: 'netease',
        loggedIn: false,
        superseded: true,
        sessionRevision: this.sessionRevision
      };
    }
    if (!verifiedStatus.loggedIn) {
      if (verifiedStatus.offline) {
        throw new ProviderError('NETWORK_ERROR', '校验网易云 Cookie 时网络异常，请稍后重试', 'netease');
      }
      throw new ProviderError('AUTH_REQUIRED', '网易云 Cookie 无效或已过期，请检查后重试', 'netease');
    }
    const writeRes = this.normalizeWriteResult(this.saveProfile(cleaned, verifiedStatus));
    this.sessionRevision++;
    this.cloudIdMap.clear();
    this.authExpired = false;
    this.cachedUid = uid ?? null;
    const authStatus = this.applyPersistenceMetadata(
      { ...verifiedStatus, sessionRevision: this.sessionRevision },
      writeRes
    );
    this.lastCommittedStatus = authStatus;
    return authStatus;
  }

  async logout(): Promise<AuthStatus> {
    this.activeLoginAttemptId = ++this.loginAttemptSeq;
    this.activeQrSession = null;
    const writeRes = this.normalizeWriteResult(this.credentials.clearCookie('netease'));
    this.sessionRevision++;
    this.cloudIdMap.clear();
    this.authExpired = false;
    this.cachedUid = null;
    const status = this.applyPersistenceMetadata(
      {
        provider: 'netease',
        loggedIn: false,
        sessionRevision: this.sessionRevision,
        ...(writeRes.persistence !== 'persisted' ? { pendingDiskClear: true } : {})
      },
      writeRes
    );
    this.lastCommittedStatus = status;
    return status;
  }

  async getUserPlaylists(): Promise<UnifiedPlaylist[]> {
    if (!this.cachedUid) {
      const status = await this.getAuthStatus();
      if (!status.loggedIn || !this.cachedUid) return [];
    }
    const PAGE_SIZE = 100;
    const MAX_PAGES = 20;
    const seen = new Set<string>();
    const results: UnifiedPlaylist[] = [];
    let likedFound = false;

    for (let page = 0; page < MAX_PAGES; page++) {
      const offset = page * PAGE_SIZE;
      const body = await this.callApi('user_playlist', {
        uid: this.cachedUid,
        limit: PAGE_SIZE,
        offset
      });
      const list = Array.isArray(body.playlist) ? body.playlist : [];
      for (const item of list) {
        const mapped = mapNeteasePlaylist(item, -1);
        if (!mapped.id || seen.has(mapped.uid)) continue;
        seen.add(mapped.uid);
        if (mapped.isLiked) {
          mapped.isLiked = !likedFound;
          likedFound = true;
        }
        results.push(mapped);
      }
      if (body.more !== true || list.length < PAGE_SIZE) {
        break;
      }
    }
    if (!likedFound && results.length) {
      results[0].isLiked = true;
      results[0].isMine = true;
    }
    return results;
  }

  async getPlaylistTracks(playlistId: string, limit = 100, offset = 0, reportTotal?: (total: number) => void): Promise<UnifiedTrack[]> {
    const safeOffset = Math.max(0, Math.floor(offset));
    const safeLimit = Math.max(1, Math.floor(limit));
    const revision = this.sessionRevision;
    const cached = this.playlistPageCache;
    let ids: string[];
    let embedded = new Map<string, UnifiedTrack>();
    if (safeOffset > 0 && cached?.id === playlistId && cached.revision === revision && cached.expires > Date.now()) {
      ids = cached.ids;
      embedded = cached.tracks;
    } else {
      const detailSeq = ++this.playlistDetailSeq;
      const detail = await this.callApi('playlist_detail', { id: playlistId });
      const playlist = detail.playlist;
      if (!playlist || typeof playlist !== 'object') {
        throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应网易云歌单或歌单不可访问', 'netease');
      }
      const trackIds = Array.isArray(playlist.trackIds) ? playlist.trackIds : [];
      ids = trackIds.map((item: { id?: number | string } | null) => String(item?.id ?? ''));
      const privileges = new Map<string, unknown>();
      for (const item of Array.isArray(detail.privileges) ? detail.privileges : []) {
        if (item?.id != null) privileges.set(String(item.id), item);
      }
      for (const song of Array.isArray(playlist.tracks) ? playlist.tracks.slice(0, 1000) : []) {
        if (song?.id == null || !(song.name || song.pc?.sn)) continue;
        const id = String(song.id);
        embedded.set(id, mapNeteaseTrack({ ...song, privilege: privileges.get(id) ?? song.privilege }));
      }
      // 旧请求仍可返回给原调用方，但不能覆盖后续分页使用的 ID 快照。
      if (detailSeq === this.playlistDetailSeq && revision === this.sessionRevision) {
        this.playlistPageCache = ids.length
          ? { id: playlistId, revision, ids, tracks: embedded, expires: Date.now() + 60_000 }
          : undefined;
      }
      if (!ids.length) {
        const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
        reportTotal?.(tracks.length);
        return tracks.slice(safeOffset, safeOffset + safeLimit).map((song: Record<string, any>) => mapNeteaseTrack(song));
      }
    }
    reportTotal?.(ids.length);
    const slicedIds = ids.slice(safeOffset, safeOffset + safeLimit).filter(Boolean);
    if (!slicedIds.length) return [];

    const missing = [...new Set(slicedIds.filter(id => !embedded.has(id)))];
    const body = missing.length ? await this.callApi('song_detail', { ids: missing.join(',') }) : {};
    const songs = Array.isArray(body.songs) ? body.songs : [];
    const privileges = Array.isArray(body.privileges) ? body.privileges : [];
    const privMap = new Map<string, Record<string, any>>();
    for (const p of privileges) {
      if (p && typeof p === 'object' && p.id != null) {
        privMap.set(String(p.id), p);
      }
    }

    const byId = new Map(embedded);
    for (const song of songs) {
      if (song?.id == null) continue;
      const id = String(song.id);
      if (!byId.has(id)) byId.set(id, mapNeteaseTrack({ ...song, privilege: privMap.get(id) ?? song.privilege }));
    }
    return slicedIds.flatMap(id => byId.get(id) ?? []);
  }

  async getLikedTrackIds(): Promise<string[]> {
    if (!this.cachedUid) {
      const status = await this.getAuthStatus();
      if (!status.loggedIn || !this.cachedUid) return [];
    }
    const body = await this.callApi('likelist', { uid: this.cachedUid });
    const ids = Array.isArray(body.ids) ? body.ids : [];
    return ids.map((id: unknown) => String(id));
  }

  async toggleLikeTrack(trackId: string, liked: boolean): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再收藏喜欢', 'netease');
    }
    const body = await this.callApi('like', {
      id: trackId,
      like: liked ? 'true' : 'false'
    });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: false,
      fallbackErrorMessage: '更新喜欢状态失败'
    });
    return liked;
  }

  async addTrackToPlaylist(playlistId: string, trackId: string): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再收藏到歌单', 'netease');
    }
    const body = await this.callApi('playlist_tracks', {
      op: 'add',
      pid: playlistId,
      tracks: trackId
    });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: true,
      fallbackErrorMessage: '收藏到歌单失败',
      handle502: (rawMsg) => classifyPlaylistTracks502(rawMsg, true)
    });
    return true;
  }

  async createPlaylist(name: string, privacy = false): Promise<UnifiedPlaylist> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再新建歌单', 'netease');
    }
    const cleanName = name.trim();
    const body = await this.callApi('playlist_create', {
      name: cleanName,
      ...(privacy ? { privacy: '10' } : {})
    });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: false,
      fallbackErrorMessage: '新建歌单失败'
    });
    const raw =
      body.playlist && typeof body.playlist === 'object'
        ? (body.playlist as Record<string, any>)
        : { id: body.id, name: cleanName };
    const mapped = mapNeteasePlaylist(
      {
        ...raw,
        id: raw.id ?? body.id,
        name: raw.name ?? cleanName
      },
      1
    );
    return {
      ...mapped,
      isMine: true,
      isLiked: false
    };
  }

  async renamePlaylist(playlistId: string, name: string): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再重命名歌单', 'netease');
    }
    const body = await this.callApi('playlist_name_update', {
      id: playlistId,
      name: name.trim()
    });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: false,
      fallbackErrorMessage: '重命名歌单失败'
    });
    return true;
  }

  async deletePlaylist(playlistId: string): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再删除歌单', 'netease');
    }
    const body = await this.callApi('playlist_delete', { id: playlistId });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: false,
      fallbackErrorMessage: '删除歌单失败'
    });
    return true;
  }

  async removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再移出歌单曲目', 'netease');
    }
    const body = await this.callApi('playlist_tracks', {
      op: 'del',
      pid: playlistId,
      tracks: trackId
    });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: true,
      fallbackErrorMessage: '从歌单移除曲目失败',
      handle502: (rawMsg) => classifyPlaylistTracks502(rawMsg, false)
    });
    return true;
  }

  async toggleSubscribePlaylist(playlistId: string, subscribe: boolean): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再收藏歌单', 'netease');
    }
    const body = await this.callApi('playlist_subscribe', {
      t: subscribe ? 1 : 2,
      id: playlistId
    });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: false,
      fallbackErrorMessage: subscribe ? '收藏歌单失败' : '取消收藏歌单失败'
    });
    return true;
  }

  async searchTracks(keyword: string, limit = 30, offset = 0): Promise<UnifiedTrack[]> {
    const body = await this.callApi('cloudsearch', { keywords: keyword, type: 1, limit, offset });
    const songs = Array.isArray(body.result?.songs) ? body.result.songs : [];
    return songs.map((s: Record<string, any>) => mapNeteaseTrack(s));
  }

  async searchComposite(
    keyword: string,
    type: SearchType,
    limit = 30,
    offset = 0
  ): Promise<SearchPageResult> {
    const q = keyword.trim();
    if (!q) {
      return {
        type,
        tracks: [],
        playlists: [],
        albums: [],
        artists: [],
        total: 0,
        hasMore: false
      };
    }

    const typeCodeMap: Record<SearchType, number> = {
      song: 1,
      album: 10,
      artist: 100,
      playlist: 1000
    };
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const safeOffset = Math.max(0, Math.floor(offset));

    const body = await this.callApi('cloudsearch', {
      keywords: q,
      type: typeCodeMap[type],
      limit: safeLimit,
      offset: safeOffset
    });
    const result = body.result && typeof body.result === 'object' ? body.result : {};

    const toCount = (val: unknown): number => {
      const n = Number(val);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    };

    if (type === 'song') {
      const rawItems = Array.isArray(result.songs) ? result.songs : [];
      const tracks = rawItems.map((s: Record<string, any>) => mapNeteaseTrack(s));
      const total = toCount(result.songCount);
      return {
        type,
        tracks,
        playlists: [],
        albums: [],
        artists: [],
        total,
        hasMore: safeOffset + rawItems.length < total && rawItems.length > 0,
        nextOffset: safeOffset + rawItems.length
      };
    }

    if (type === 'playlist') {
      const rawItems = Array.isArray(result.playlists) ? result.playlists : [];
      const playlists = rawItems.map((p: Record<string, any>) => mapNeteaseDiscoverPlaylist(p));
      const total = toCount(result.playlistCount);
      return {
        type,
        tracks: [],
        playlists,
        albums: [],
        artists: [],
        total,
        hasMore: safeOffset + rawItems.length < total && rawItems.length > 0,
        nextOffset: safeOffset + rawItems.length
      };
    }

    if (type === 'album') {
      const rawItems = Array.isArray(result.albums) ? result.albums : [];
      const albums = rawItems.map((a: Record<string, any>) => mapNeteaseAlbum(a));
      const total = toCount(result.albumCount);
      return {
        type,
        tracks: [],
        playlists: [],
        albums,
        artists: [],
        total,
        hasMore: safeOffset + rawItems.length < total && rawItems.length > 0,
        nextOffset: safeOffset + rawItems.length
      };
    }

    const rawItems = Array.isArray(result.artists) ? result.artists : [];
    const artists = rawItems.map((ar: Record<string, any>) => mapNeteaseArtist(ar));
    const total = toCount(result.artistCount);
    return {
      type,
      tracks: [],
      playlists: [],
      albums: [],
      artists,
      total,
      hasMore: safeOffset + rawItems.length < total && rawItems.length > 0,
      nextOffset: safeOffset + rawItems.length
    };
  }

  async getSearchSuggestions(keyword: string): Promise<SearchSuggestResult> {
    const q = keyword.trim();
    if (!q) {
      return { keywords: [], songs: [], artists: [], albums: [], playlists: [] };
    }

    const body = await this.callApi('search_suggest', { keywords: q });
    const result = body.result && typeof body.result === 'object' ? body.result : {};

    const rawSongs: unknown[] = Array.isArray(result.songs) ? result.songs : [];
    const songs = rawSongs
      .map((rawItem) => {
        if (!rawItem || typeof rawItem !== 'object') return null;
        const s = rawItem as Record<string, any>;
        const id = s.id != null ? String(s.id).trim() : '';
        const name = typeof s.name === 'string' ? s.name.trim() : '';
        if (!id || !name) return null;
        const artistList = Array.isArray(s.artists) ? s.artists : Array.isArray(s.ar) ? s.ar : [];
        const artist = artistList
          .map((a: Record<string, any>) => (a && typeof a.name === 'string' ? a.name.trim() : ''))
          .filter(Boolean)
          .join(' / ');
        return { id, name, artist };
      })
      .filter((x): x is { id: string; name: string; artist: string } => x !== null);

    const rawArtists: unknown[] = Array.isArray(result.artists) ? result.artists : [];
    const artists = rawArtists
      .map((rawItem) => {
        if (!rawItem || typeof rawItem !== 'object') return null;
        const a = rawItem as Record<string, any>;
        const id = a.id != null ? String(a.id).trim() : '';
        const name = typeof a.name === 'string' ? a.name.trim() : '';
        if (!id || !name) return null;
        return { id, name };
      })
      .filter((x): x is { id: string; name: string } => x !== null);

    const rawAlbums: unknown[] = Array.isArray(result.albums) ? result.albums : [];
    const albums = rawAlbums
      .map((rawItem) => {
        if (!rawItem || typeof rawItem !== 'object') return null;
        const al = rawItem as Record<string, any>;
        const id = al.id != null ? String(al.id).trim() : '';
        const name = typeof al.name === 'string' ? al.name.trim() : '';
        if (!id || !name) return null;
        const artist =
          al.artist && typeof al.artist === 'object' && typeof al.artist.name === 'string'
            ? al.artist.name.trim()
            : Array.isArray(al.artists)
              ? al.artists
                  .map((a: Record<string, any>) => (a && typeof a.name === 'string' ? a.name.trim() : ''))
                  .filter(Boolean)
                  .join(' / ')
              : '';
        return { id, name, artist };
      })
      .filter((x): x is { id: string; name: string; artist: string } => x !== null);

    const rawPlaylists: unknown[] = Array.isArray(result.playlists) ? result.playlists : [];
    const playlists = rawPlaylists
      .map((rawItem) => {
        if (!rawItem || typeof rawItem !== 'object') return null;
        const p = rawItem as Record<string, any>;
        const id = p.id != null ? String(p.id).trim() : '';
        const name = typeof p.name === 'string' ? p.name.trim() : '';
        if (!id || !name) return null;
        return { id, name };
      })
      .filter((x): x is { id: string; name: string } => x !== null);

    const keywordSet = new Set<string>();
    if (Array.isArray(result.allMatch)) {
      for (const m of result.allMatch) {
        const kw = m && typeof m === 'object' && typeof m.keyword === 'string' ? m.keyword.trim() : '';
        if (kw) keywordSet.add(kw);
      }
    }
    for (const a of artists) keywordSet.add(a.name);
    for (const s of songs) keywordSet.add(s.name);
    for (const al of albums) keywordSet.add(al.name);
    for (const p of playlists) keywordSet.add(p.name);

    return {
      keywords: Array.from(keywordSet),
      songs,
      artists,
      albums,
      playlists
    };
  }

  async getHotSearches(): Promise<HotSearchItem[]> {
    const toScore = (val: unknown): number => {
      const n = Number(val);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    };

    try {
      const body = await this.callApi('search_hot_detail');
      const rawList: unknown[] = Array.isArray(body.data) ? body.data : [];
      const items = rawList
        .map((rawItem) => {
          if (!rawItem || typeof rawItem !== 'object') return null;
          const item = rawItem as Record<string, any>;
          const searchWord = typeof item.searchWord === 'string' ? item.searchWord.trim() : '';
          if (!searchWord) return null;
          const content = typeof item.content === 'string' ? item.content.trim() : '';
          const iconType =
            typeof item.iconType === 'number' && Number.isFinite(item.iconType)
              ? item.iconType
              : undefined;
          return {
            searchWord,
            score: toScore(item.score),
            ...(content ? { content } : {}),
            ...(iconType !== undefined ? { iconType } : {})
          } as HotSearchItem;
        })
        .filter((x): x is HotSearchItem => x !== null);
      if (items.length > 0) return items;
    } catch {
      // search_hot_detail 失败时自动回退至基础热搜 search_hot
    }

    const fallbackBody = await this.callApi('search_hot');
    const hots: unknown[] = Array.isArray(fallbackBody.result?.hots) ? fallbackBody.result.hots : [];
    return hots
      .map((rawItem) => {
        if (!rawItem || typeof rawItem !== 'object') return null;
        const item = rawItem as Record<string, any>;
        const searchWord = typeof item.first === 'string' ? item.first.trim() : '';
        if (!searchWord) return null;
        const iconType =
          typeof item.iconType === 'number' && Number.isFinite(item.iconType)
            ? item.iconType
            : undefined;
        return {
          searchWord,
          score: toScore(item.second),
          ...(iconType !== undefined ? { iconType } : {})
        } as HotSearchItem;
      })
      .filter((x): x is HotSearchItem => x !== null);
  }

  async resolveShare(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult> {
    let targetKind = kind;
    let targetId = idOrUrl;

    if (kind === 'shortlink') {
      let currentUrl: URL;
      try {
        currentUrl = new URL(idOrUrl);
      } catch {
        throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
      }

      if (!isAllowedNeteaseShareUrl(currentUrl, true)) {
        throw new ProviderError('INVALID_SHARE_URL', '不支持的网易云分享短链域名或协议', 'netease');
      }
      if (currentUrl.protocol === 'http:') {
        currentUrl.protocol = 'https:';
      }

      let resolvedTarget: { kind: 'track' | 'playlist'; id: string } | null = null;
      for (let hop = 0; hop <= MAX_SHORTLINK_REDIRECTS; hop++) {
        const direct = detectShareTarget(currentUrl.toString());
        if (
          direct?.provider === 'netease' &&
          (direct.kind === 'track' || direct.kind === 'playlist') &&
          direct.id
        ) {
          resolvedTarget = { kind: direct.kind, id: direct.id };
          break;
        }
        if (hop === MAX_SHORTLINK_REDIRECTS) {
          throw new ProviderError('INVALID_SHARE_URL', '网易云短链重定向次数过多', 'netease');
        }

        let res: Response;
        try {
          res = await (this.options.fetchImpl ?? fetch)(currentUrl.toString(), {
            redirect: 'manual',
            signal: AbortSignal.timeout(10_000)
          });
        } catch (err) {
          if (err instanceof ProviderError) throw err;
          throw new ProviderError('NETWORK_ERROR', '网易云短链请求失败', 'netease');
        }

        const location = res.headers?.get?.('location') ?? null;
        try {
          await res.body?.cancel?.();
        } catch {
          // 忽略响应流取消异常
        }

        if (res.status >= 300 && res.status < 400 && location) {
          let nextUrl: URL;
          try {
            nextUrl = new URL(location, currentUrl);
          } catch {
            throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
          }
          if (nextUrl.protocol === 'http:' && nextUrl.port === '' && isAllowedNeteaseShareHost(nextUrl.hostname)) {
            nextUrl.protocol = 'https:';
          }
          if (!isAllowedNeteaseShareUrl(nextUrl, false)) {
            throw new ProviderError('INVALID_SHARE_URL', '网易云短链重定向目标不受信任', 'netease');
          }
          currentUrl = nextUrl;
          continue;
        }

        if (res.url) {
          let finalParsed: URL;
          try {
            finalParsed = new URL(res.url);
          } catch {
            throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
          }
          if (!isAllowedNeteaseShareUrl(finalParsed, false)) {
            throw new ProviderError('INVALID_SHARE_URL', '网易云短链重定向目标不受信任', 'netease');
          }
          const detected = detectShareTarget(finalParsed.toString());
          if (
            detected?.provider === 'netease' &&
            (detected.kind === 'track' || detected.kind === 'playlist') &&
            detected.id
          ) {
            resolvedTarget = { kind: detected.kind, id: detected.id };
          }
        }
        break;
      }

      if (!resolvedTarget) {
        throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
      }
      targetKind = resolvedTarget.kind;
      targetId = resolvedTarget.id;
    }

    if (targetKind === 'track') {
      const body = await this.callApi('song_detail', { ids: targetId });
      const song = body.songs?.[0];
      if (!song) throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应网易云歌曲', 'netease');
      const privilege = Array.isArray(body.privileges) ? body.privileges[0] : undefined;
      return {
        provider: 'netease',
        track: mapNeteaseTrack({ ...song, privilege: privilege ?? song.privilege })
      };
    }

    const body = await this.callApi('playlist_detail', { id: targetId });
    if (!body.playlist) throw new ProviderError('INVALID_SHARE_URL', '未找到对应网易云歌单', 'netease');
    return { provider: 'netease', playlist: mapNeteaseDiscoverPlaylist(body.playlist) };
  }

  private mapRawStreamItem(item: Record<string, any> | null | undefined): RawStreamResult | null {
    if (!item || typeof item.url !== 'string') return null;
    const rawUrl = item.url.trim();
    if (!rawUrl || !isSafeUpstreamStreamUrl(rawUrl)) return null;
    const trial = item.freeTrialInfo && typeof item.freeTrialInfo === 'object' ? item.freeTrialInfo : null;
    const resolvedQuality = parseAudioQuality(item.level);
    if (isUnsupportedNeteaseStreamItem(item, resolvedQuality)) {
      return null;
    }
    return {
      url: rawUrl,
      headers: { Referer: 'https://music.163.com/' },
      isPreviewOnly: Boolean(trial && (Number(trial.end) > 0 || Number(trial.start) > 0)),
      previewStartMs: trial?.start != null ? Number(trial.start) * 1000 : undefined,
      previewEndMs: trial?.end != null ? Number(trial.end) * 1000 : undefined,
      bitrate: Number(item.br ?? 0) || undefined,
      ...(resolvedQuality ? { quality: resolvedQuality } : {})
    };
  }

  async resolveRawStream(trackId: string, quality: AudioQuality = 'exhigh', signal?: AbortSignal): Promise<RawStreamResult> {
    const budget = new StreamBudget('netease', signal);
    budget.signal.throwIfAborted();
    if (this.streamLimit?.revision === this.sessionRevision && this.streamLimit.until > Date.now()) {
      throw new ProviderError('RATE_LIMITED', '网易云取流受限，请稍后再试', 'netease');
    }
    const cloudId = this.cloudIdMap.get(trackId);
    if (cloudId && cloudId !== trackId) {
      try {
        return await this.resolveSingleStream(cloudId, quality, budget);
      } catch (err) {
        const pe = toNeteaseProviderError(err);
        if (pe.code === 'AUTH_EXPIRED' || pe.code === 'AUTH_REQUIRED' || pe.code === 'RATE_LIMITED') throw pe;
      }
    }
    return this.resolveSingleStream(trackId, quality, budget);
  }

  private async resolveSingleStream(trackId: string, quality: AudioQuality, budget: StreamBudget): Promise<RawStreamResult> {
    budget.signal.throwIfAborted();
    const revision = this.sessionRevision;
    let lastError: ProviderError | null = null;

    const cookie = this.cookie();
    if (this.options.enablePcEapi && hasNeteaseMusicU(cookie)) {
      try {
        budget.next();
        const body = await postNeteaseEapi('/api/song/enhance/player/url/v1', {
          ids: JSON.stringify([trackId]), level: quality, encodeType: 'flac',
          ...(quality === 'sky' ? { immerseType: 'c51' } : {})
        }, cookie, { fetchImpl: this.options.fetchImpl, deviceId: this.deviceId, signal: budget.signal });
        budget.signal.throwIfAborted();
        if (revision !== this.sessionRevision) throw new ProviderError('AUTH_REQUIRED', '账号已切换，请重试', 'netease');
        const item = body.data?.[0];
        for (const code of [body.code, item?.code]) {
          if (riskCodes.has(Number(code)) || [301, 401].includes(Number(code))) throw toNeteaseProviderError({ code });
        }
        if (body.code == null || Number(body.code) === 200) {
          const resolved = this.mapRawStreamItem(item);
          if (resolved) return resolved;
        }
      } catch (err) {
        this.streamError(err, revision, budget);
      }
    }

    // PC 接口无可用链接时尝试 song_url_v1 + weapi（规避 @neteasecloudmusicapienhanced/api 默认 xeapi 缺少公钥报错）
    for (const level of getNeteaseQualityFallbackOrder(quality)) {
      try {
        const params: Record<string, unknown> = { id: trackId, level, crypto: 'weapi' };
        if (level === 'sky') params.immerseType = 'c51';
        const body = await this.callApi('song_url_v1', params, budget);
        const item = Array.isArray(body.data) ? body.data[0] : null;
        const resolved = this.mapRawStreamItem(item);
        if (resolved) return resolved;
      } catch (err) {
        budget.signal.throwIfAborted();
        const pe = toNeteaseProviderError(err);
        if (pe.code === 'AUTH_EXPIRED' || pe.code === 'AUTH_REQUIRED' || pe.code === 'RATE_LIMITED') throw pe;
        lastError = pe;
      }
    }

    // 兜底回退经典 song_url（/api/song/enhance/player/url）
    for (const br of getNeteaseFallbackBitrates(quality)) {
      try {
        const body = await this.callApi('song_url', { id: trackId, br }, budget);
        const item = Array.isArray(body.data) ? body.data[0] : null;
        const resolved = this.mapRawStreamItem(item);
        if (resolved) return resolved;
      } catch (err) {
        budget.signal.throwIfAborted();
        const pe = toNeteaseProviderError(err);
        if (pe.code === 'AUTH_EXPIRED' || pe.code === 'AUTH_REQUIRED' || pe.code === 'RATE_LIMITED') throw pe;
        lastError = pe;
      }
    }

    if (lastError && (lastError.code === 'RATE_LIMITED' || lastError.code === 'NETWORK_ERROR')) {
      throw lastError;
    }
    throw new ProviderError('UNAVAILABLE_TRACK', '该网易云曲目暂无可用播放版权或音源', 'netease');
  }

  private getCachedLyrics(trackId: string): LyricLine[] | null {
    const entry = this.lyricsCache.get(trackId);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.lyricsCache.delete(trackId);
      return null;
    }
    this.lyricsCache.delete(trackId);
    this.lyricsCache.set(trackId, entry);
    return entry.lines;
  }

  private setCachedLyrics(trackId: string, lines: LyricLine[]): void {
    const ttl =
      lines.length > 0
        ? NeteaseProvider.LYRICS_CACHE_TTL_MS
        : NeteaseProvider.LYRICS_EMPTY_TTL_MS;
    if (this.lyricsCache.has(trackId)) {
      this.lyricsCache.delete(trackId);
    } else if (this.lyricsCache.size >= NeteaseProvider.LYRICS_CACHE_MAX) {
      const oldestKey = this.lyricsCache.keys().next().value;
      if (oldestKey !== undefined) this.lyricsCache.delete(oldestKey);
    }
    this.lyricsCache.set(trackId, { lines, expiresAt: Date.now() + ttl });
  }

  async getLyrics(trackId: string): Promise<LyricLine[]> {
    const lines = await this.getSingleLyrics(trackId);
    const cloudId = this.cloudIdMap.get(trackId);
    return !lines.length && cloudId && cloudId !== trackId ? this.getSingleLyrics(cloudId) : lines;
  }

  private async getSingleLyrics(trackId: string): Promise<LyricLine[]> {
    const cached = this.getCachedLyrics(trackId);
    if (cached !== null) return cached;

    const existing = this.lyricsInFlight.get(trackId);
    if (existing) return existing;

    const toBundle = (body: Record<string, any>) => ({
      yrc: typeof body.yrc?.lyric === 'string' ? body.yrc.lyric : '',
      lrc: typeof body.lrc?.lyric === 'string' ? body.lrc.lyric : '',
      tlyric: typeof body.tlyric?.lyric === 'string' ? body.tlyric.lyric : '',
      romalrc: typeof body.romalrc?.lyric === 'string' ? body.romalrc.lyric : '',
      ytlrc: typeof body.ytlrc?.lyric === 'string' ? body.ytlrc.lyric : '',
      yromalrc: typeof body.yromalrc?.lyric === 'string' ? body.yromalrc.lyric : ''
    });

    const task = (async (): Promise<LyricLine[]> => {
      // 未登录时跳过匿名 Cookie 握手直接拉取公开歌词，减少一次上游 RTT
      const noCookie = !this.cookie();
      const params: Record<string, unknown> = noCookie ? { id: trackId, noCookie: true } : { id: trackId };

      try {
        const body = await this.callApi('lyric_new', params);
        const lines = parseLyricsBundle(toBundle(body));
        if (lines.length > 0) {
          this.setCachedLyrics(trackId, lines);
          return lines;
        }
        // 明确标记无歌词/未收录时直接返回，避免无意义的第二次串行请求
        if (body.nolyric === true || body.uncollected === true) {
          this.setCachedLyrics(trackId, []);
          return [];
        }
      } catch (err) {
        const pe = toNeteaseProviderError(err);
        if (pe.code === 'AUTH_REQUIRED' || pe.code === 'AUTH_EXPIRED' || pe.code === 'RATE_LIMITED') {
          throw pe;
        }
        // 非鉴权/风控异常自动回退经典 lyric 接口
      }

      const fallbackBody = await this.callApi('lyric', params);
      const fallbackLines = parseLyricsBundle(toBundle(fallbackBody));
      this.setCachedLyrics(trackId, fallbackLines);
      return fallbackLines;
    })();

    this.lyricsInFlight.set(trackId, task);
    try {
      return await task;
    } finally {
      if (this.lyricsInFlight.get(trackId) === task) {
        this.lyricsInFlight.delete(trackId);
      }
    }
  }

  /**
   * 聚合网易云首页发现内容：
   * - 已登录：优先拉取每日推荐歌曲（recommend_songs）+ 每日推荐歌单（recommend_resource）；若返回 AUTH_EXPIRED 则上抛同步过期态
   * - 未登录或单接口非鉴权受限：自动兜底新歌推荐（personalized_newsong）+ 推荐歌单（personalized）+ 热门精选歌单（top_playlist）
   */
  async getHomeDiscover(): Promise<HomeDiscoverData> {
    const hasLogin = !this.authExpired && hasNeteaseMusicU(this.cookie());

    const fetchDaily = async (): Promise<{ tracks: UnifiedTrack[]; personalized: boolean }> => {
      if (hasLogin) {
        try {
          const body = await this.callApi('recommend_songs');
          const rawSongs = Array.isArray(body.data?.dailySongs)
            ? body.data.dailySongs
            : Array.isArray(body.recommend)
              ? body.recommend
              : [];
          if (rawSongs.length > 0) {
            return {
              tracks: rawSongs.map((s: Record<string, any>) => mapNeteaseTrack(s)),
              personalized: true
            };
          }
        } catch (err) {
          if (err instanceof ProviderError && err.code === 'AUTH_EXPIRED') {
            throw err;
          }
          // 非鉴权失败时自动回退公开推荐新歌，不阻塞主页加载
        }
      }

      try {
        const body = await this.callApi('personalized_newsong', { limit: 20, noCookie: true });
        const list = Array.isArray(body.result) ? body.result : [];
        return {
          tracks: list.map((item: Record<string, any>) => mapNeteaseNewSong(item)).filter((t) => Boolean(t.id)),
          personalized: false
        };
      } catch {
        return { tracks: [], personalized: false };
      }
    };

    const fetchRecommendPlaylists = async (): Promise<UnifiedPlaylist[]> => {
      const seen = new Set<string>();
      const merged: UnifiedPlaylist[] = [];
      const appendUnique = (items: UnifiedPlaylist[]) => {
        for (const pl of items) {
          if (!pl.id || seen.has(pl.id)) continue;
          seen.add(pl.id);
          merged.push(pl);
        }
      };

      if (hasLogin) {
        try {
          const body = await this.callApi('recommend_resource');
          const list = Array.isArray(body.recommend) ? body.recommend : [];
          appendUnique(list.map((item: Record<string, any>) => mapNeteaseDiscoverPlaylist(item)));
        } catch (err) {
          if (err instanceof ProviderError && err.code === 'AUTH_EXPIRED') {
            throw err;
          }
          // 忽略非鉴权错误并走公开推荐歌单补齐
        }
      }

      if (merged.length < 12) {
        try {
          const body = await this.callApi('personalized', { limit: 12, noCookie: true });
          const list = Array.isArray(body.result) ? body.result : [];
          appendUnique(list.map((item: Record<string, any>) => mapNeteaseDiscoverPlaylist(item)));
        } catch {
          // 忽略错误
        }
      }

      return merged.slice(0, 12);
    };

    const fetchCuratedPlaylists = async (): Promise<UnifiedPlaylist[]> => {
      try {
        const body = await this.callApi('top_playlist', { order: 'hot', limit: 12, noCookie: true });
        const list = Array.isArray(body.playlists) ? body.playlists : [];
        if (list.length > 0) {
          return list.map((item: Record<string, any>) => mapNeteaseDiscoverPlaylist(item));
        }
      } catch {
        // 尝试高品精选兜底
      }
      try {
        const body = await this.callApi('top_playlist_highquality', { limit: 12, noCookie: true });
        const list = Array.isArray(body.playlists) ? body.playlists : [];
        return list.map((item: Record<string, any>) => mapNeteaseDiscoverPlaylist(item));
      } catch {
        return [];
      }
    };

    const [daily, recommendPlaylists, curatedPlaylists] = await Promise.all([
      fetchDaily(),
      fetchRecommendPlaylists(),
      fetchCuratedPlaylists()
    ]);

    return {
      dailyTracks: daily.tracks,
      dailyIsPersonalized: daily.personalized,
      recommendPlaylists,
      curatedPlaylists,
      updatedAt: Date.now()
    };
  }

  async getArtistDetail(artistId: string): Promise<ArtistDetailData> {
    const revision = this.sessionRevision;
    const [detailSettled, topSongsSettled, albumsSettled] = await Promise.allSettled([
      this.callApi('artist_detail', { id: artistId }),
      this.callApi('artist_top_song', { id: artistId }),
      this.callApi('artist_album', { id: artistId, limit: 30 })
    ]);

    if (detailSettled.status === 'rejected') {
      const reason = detailSettled.reason;
      if (reason instanceof ProviderError && reason.code === 'AUTH_EXPIRED' && revision !== this.sessionRevision) {
        throw new ProviderError('AUTH_REQUIRED', '账号已切换，请重试', 'netease');
      }
      if (
        reason instanceof ProviderError &&
        (reason.code === 'AUTH_EXPIRED' || reason.code === 'RATE_LIMITED')
      ) {
        throw reason;
      }
    }

    let rawArtist: Record<string, any> | null =
      detailSettled.status === 'fulfilled' &&
      detailSettled.value?.data?.artist &&
      typeof detailSettled.value.data.artist === 'object'
        ? (detailSettled.value.data.artist as Record<string, any>)
        : null;

    let rawTopSongs: Record<string, any>[] =
      topSongsSettled.status === 'fulfilled' && Array.isArray(topSongsSettled.value?.songs)
        ? (topSongsSettled.value.songs as Record<string, any>[])
        : [];

    const rawAlbums: Record<string, any>[] =
      albumsSettled.status === 'fulfilled'
        ? Array.isArray(albumsSettled.value?.hotAlbums)
          ? (albumsSettled.value.hotAlbums as Record<string, any>[])
          : Array.isArray(albumsSettled.value?.albums)
            ? (albumsSettled.value.albums as Record<string, any>[])
            : []
        : [];

    if (!rawArtist) {
      const fallbackBody = await this.callApi('artists', { id: artistId });
      if (fallbackBody.artist && typeof fallbackBody.artist === 'object') {
        rawArtist = fallbackBody.artist as Record<string, any>;
      }
      if (rawTopSongs.length === 0 && Array.isArray(fallbackBody.hotSongs)) {
        rawTopSongs = fallbackBody.hotSongs as Record<string, any>[];
      }
    }

    if (!rawArtist) {
      throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应歌手信息', 'netease');
    }

    return {
      artist: mapNeteaseArtist(rawArtist),
      briefDesc: typeof rawArtist.briefDesc === 'string' ? rawArtist.briefDesc.trim() : '',
      hotTracks: rawTopSongs.map((s) => mapNeteaseTrack(s)).filter((t) => Boolean(t.id)),
      albums: rawAlbums.map((al) => mapNeteaseAlbum(al)).filter((al) => Boolean(al.id))
    };
  }

  async getAlbumDetail(albumId: string): Promise<AlbumDetailData> {
    const body = await this.callApi('album', { id: albumId });
    const rawAlbum =
      body.album && typeof body.album === 'object' ? (body.album as Record<string, any>) : null;
    if (!rawAlbum) {
      throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应专辑或专辑不可访问', 'netease');
    }

    const songs = Array.isArray(body.songs) ? (body.songs as Record<string, any>[]) : [];
    const privileges = Array.isArray(body.privileges) ? (body.privileges as Record<string, any>[]) : [];
    const privMap = new Map<string, Record<string, any>>();
    for (const p of privileges) {
      if (p && typeof p === 'object' && p.id != null) {
        privMap.set(String(p.id), p);
      }
    }

    const tracks = songs
      .map((s) =>
        mapNeteaseTrack({
          ...s,
          privilege: privMap.get(String(s?.id ?? '')) ?? s?.privilege
        })
      )
      .filter((t) => Boolean(t.id));

    return {
      album: mapNeteaseAlbum(rawAlbum),
      description: typeof rawAlbum.description === 'string' ? rawAlbum.description.trim() : '',
      tracks
    };
  }

  async getToplists(): Promise<ToplistItem[]> {
    let rawList: Record<string, any>[] = [];
    try {
      const body = await this.callApi('toplist_detail');
      if (Array.isArray(body.list)) {
        rawList = body.list as Record<string, any>[];
      }
    } catch (err) {
      if (err instanceof ProviderError && (err.code === 'AUTH_EXPIRED' || err.code === 'RATE_LIMITED')) {
        throw err;
      }
    }

    if (rawList.length === 0) {
      const fallbackBody = await this.callApi('toplist');
      rawList = Array.isArray(fallbackBody.list) ? (fallbackBody.list as Record<string, any>[]) : [];
    }

    return rawList
      .map((item): ToplistItem | null => {
        if (!item || typeof item !== 'object') return null;
        const playlist = mapNeteaseDiscoverPlaylist(item);
        if (!playlist.id) return null;
        const updateFrequency =
          typeof item.updateFrequency === 'string' && item.updateFrequency.trim()
            ? item.updateFrequency.trim()
            : undefined;
        const rawPreview = Array.isArray(item.tracks) ? (item.tracks as Record<string, any>[]) : [];
        const previewTracks = rawPreview
          .slice(0, 3)
          .map((t) => ({
            first: typeof t?.first === 'string' ? t.first.trim() : String(t?.first ?? '').trim(),
            second: typeof t?.second === 'string' ? t.second.trim() : String(t?.second ?? '').trim()
          }))
          .filter((t) => Boolean(t.first));

        return {
          playlist,
          ...(updateFrequency ? { updateFrequency } : {}),
          previewTracks
        };
      })
      .filter((x): x is ToplistItem => x !== null);
  }

  async getPersonalFm(): Promise<UnifiedTrack[]> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再使用私人 FM', 'netease');
    }
    const body = await this.callApi('personal_fm', { timestamp: Date.now() });
    const list = Array.isArray(body.data) ? (body.data as Record<string, any>[]) : [];
    return list.map((item) => mapNeteaseTrack(item)).filter((t) => Boolean(t.id));
  }

  async trashPersonalFm(trackId: string): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再操作私人 FM', 'netease');
    }
    const body = await this.callApi('fm_trash', { id: trackId });
    assertNeteaseWriteSuccess(body, {
      allowNestedBody: false,
      fallbackErrorMessage: '移出私人 FM 失败'
    });
    return true;
  }

  async getUserCloud(limit = 50, offset = 0): Promise<CloudTracksPage> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再查看音乐云盘', 'netease');
    }
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const safeOffset = Math.max(0, Math.floor(offset));
    const revision = this.sessionRevision;
    const body = await this.callApi('user_cloud', { limit: safeLimit, offset: safeOffset });
    const rawList = Array.isArray(body.data) ? (body.data as Record<string, any>[]) : [];

    const tracks = rawList
      .map((entry): UnifiedTrack | null => {
        if (!entry || typeof entry !== 'object') return null;
        const simple =
          entry.simpleSong && typeof entry.simpleSong === 'object'
            ? (entry.simpleSong as Record<string, any>)
            : {};
        const cloud = entry.privateCloud && typeof entry.privateCloud === 'object' ? entry.privateCloud : {};
        const asId = (value: unknown) =>
          typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
        const cloudSongId = asId(cloud.songId) || asId(cloud.id) || asId(entry.privateCloud) || asId(entry.songId);
        const id = asId(simple.id) || cloudSongId;
        if (!id) return null;

        const fallbackAr =
          Array.isArray(simple.ar) && simple.ar.length > 0
            ? simple.ar
            : Array.isArray(simple.artists) && simple.artists.length > 0
              ? simple.artists
              : typeof entry.artist === 'string' && entry.artist.trim()
                ? [{ name: entry.artist.trim() }]
                : [];

        const rawAl =
          simple.al && typeof simple.al === 'object'
            ? (simple.al as Record<string, any>)
            : simple.album && typeof simple.album === 'object'
              ? (simple.album as Record<string, any>)
              : {};
        const fallbackAlName =
          (typeof rawAl.name === 'string' && rawAl.name.trim()) ||
          (typeof entry.album === 'string' && entry.album.trim()) ||
          '';

        const songName =
          (typeof simple.name === 'string' && simple.name.trim()) ||
          (typeof entry.songName === 'string' && entry.songName.trim()) ||
          (typeof entry.fileName === 'string' && entry.fileName.trim()) ||
          '未知云盘歌曲';

        const track = mapNeteaseTrack({
          ...simple,
          id,
          pc: {
            sn: cloud.sn ?? cloud.songName ?? simple.pc?.sn,
            ar: cloud.ar ?? cloud.artist ?? simple.pc?.ar,
            alb: cloud.alb ?? cloud.album ?? simple.pc?.alb
          },
          name: songName,
          ar: fallbackAr,
          al: {
            ...rawAl,
            name: fallbackAlName
          },
          privilege: simple.privilege ?? entry.privilege
        });
        if (cloudSongId && cloudSongId !== id) track.cloudSongId = cloudSongId;
        if (revision === this.sessionRevision) {
          this.cloudIdMap.delete(id);
          if (cloudSongId && cloudSongId !== id) this.cloudIdMap.set(id, cloudSongId);
          if (this.cloudIdMap.size > 2000) {
            const oldest = this.cloudIdMap.keys().next().value;
            if (oldest !== undefined) this.cloudIdMap.delete(oldest);
          }
        }
        return track;
      })
      .filter((t): t is UnifiedTrack => t !== null && Boolean(t.id));

    const toNonNegInt = (val: unknown): number => {
      const n = Number(val);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    };

    const count = toNonNegInt(body.count);
    const sizeBytes = toNonNegInt(body.size);
    const maxSizeBytes = toNonNegInt(body.maxSize);
    const nextOffset = safeOffset + rawList.length;
    const hasMore = typeof body.hasMore === 'boolean' ? body.hasMore : nextOffset < count;

    return {
      tracks,
      nextOffset,
      count,
      sizeBytes,
      maxSizeBytes,
      hasMore
    };
  }

  async getRecentPlayed(limit = 100): Promise<RecentTrackEntry[]> {
    if (!hasNeteaseMusicU(this.cookie())) {
      throw new ProviderError('AUTH_REQUIRED', '请先登录网易云账号后再查看最近播放', 'netease');
    }
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const body = await this.callApi('record_recent_song', { limit: safeLimit });
    const rawList = Array.isArray(body.data?.list) ? (body.data.list as Record<string, any>[]) : [];

    return rawList
      .map((entry): RecentTrackEntry | null => {
        if (!entry || typeof entry !== 'object') return null;
        const songData =
          entry.data && typeof entry.data === 'object' ? (entry.data as Record<string, any>) : null;
        if (!songData) return null;
        const track = mapNeteaseTrack(songData);
        if (!track.id) return null;
        const rawTime = Number(entry.playTime ?? 0);
        const playedAt = Number.isFinite(rawTime) && rawTime > 0 ? Math.floor(rawTime) : 0;
        return { track, playedAt };
      })
      .filter((item): item is RecentTrackEntry => item !== null);
  }

  async scrobbleTrack(trackId: string, sourceId: string, timeSec: number): Promise<boolean> {
    if (!hasNeteaseMusicU(this.cookie())) {
      return false;
    }
    const safeTime = Math.max(1, Math.floor(Number.isFinite(timeSec) ? timeSec : 1));
    try {
      await this.callApi('scrobble', {
        id: trackId,
        sourceid: sourceId || '0',
        time: safeTime
      });
      return true;
    } catch {
      return false;
    }
  }
}
