import { randomUUID } from 'node:crypto';
import { ProviderError } from '@main/providers/provider.interface';
import type { CredentialStore, CredentialWriteResult, ProviderCredentialPayload as Payload } from '@main/storage/credential-store';
import type { AuthStatus, QrLoginPollResult, QrLoginSession } from '@shared/types';
import { QQClient, cookieValue, hash33, invalidResponse, invalidSession, musicKey } from './qq-client';
import { count, httpsImage, record, text, type QQData } from './qq-mapper';

type Store = Pick<CredentialStore, 'getCredentialPayload' | 'setCredentialPayload' | 'clearCookie'> &
  Partial<Pick<CredentialStore, 'getPersistenceInfo' | 'hasPendingClear'>>;
type Qr = { key: string; variant: 'qq' | 'wx'; identifier: string; stage?: '扫码确认' | '授权响应' | '回跳校验' | '状态校验' | '授权码' | 'QQ 授权' | '音乐登录' | '账号校验'; poll?: Promise<QrLoginPollResult> };
const qqRef = 'https://xui.ptlogin2.qq.com/';
const wxApp = 'wx48db31d50e334801';
const callback = 'https://y.qq.com/portal/wx_redirect.html';
const loginError = () => new ProviderError('AUTH_REQUIRED', 'QQ 音乐凭据无效，请重新扫码或导入 Cookie', 'qq');
const expired = (err: unknown) => err instanceof ProviderError && err.code === 'AUTH_EXPIRED';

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

function sanitizeQQCookie(raw: string): string {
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

function normalizedCookie(id: string, key: string, wx: boolean): string {
  if (!/^[1-9]\d{0,19}$/.test(id) || !/^[\x21-\x7e]{1,4096}$/.test(key) || /[;,]/.test(key)) throw loginError();
  return `uin=${id}; qqmusic_uin=${id}; qm_keyst=${key}; qqmusic_key=${key}; tmeLoginType=${wx ? 1 : 2}`;
}

function loginPayload(data: QQData, variant: 'qq' | 'wx', old?: Payload): Payload {
  const accountId = String(data.str_musicid || data.musicid || old?.accountId || '');
  const key = text(data.musickey) || text(data.qm_keyst);
  if (!key || (old && old.accountId !== accountId)) throw invalidSession();
  const ttl = count(data.key_expires_in ?? data.expired_in ?? data.expires_in);
  const extra = { ...old?.extra };
  const nickname = text(data.nickname ?? data.nick ?? data.nickName);
  const avatar = httpsImage(data.headpic ?? data.avatar ?? data.avatarUrl);
  if (nickname) extra.nickname = nickname.slice(0, 128);
  if (avatar) extra.avatar = avatar;
  for (const name of ['encryptUin', 'encrypt_uin', 'openid', 'refresh_key', 'unionid', 'expired_at']) {
    if (data[name]) extra[name] = String(data[name]);
  }
  return {
    v: 1, accountId, loginType: variant, cookie: normalizedCookie(accountId, key, variant === 'wx'),
    refreshToken: text(data.refresh_token) || old?.refreshToken,
    accessToken: text(data.access_token) || old?.accessToken, extra,
    expiresAt: ttl ? Date.now() + ttl * 1000 : undefined
  };
}

function metadata(result?: CredentialWriteResult): Partial<AuthStatus> {
  return result ? {
    persistence: result.persistence, persistenceReason: result.reason, logoutMarkerWritten: result.logoutMarkerWritten
  } : {};
}

function responseCookies(response: Response): string {
  return response.headers.getSetCookie().map(entry => entry.split(';')[0]).join('; ');
}

export class QQAuth {
  protected readonly client: QQClient;
  private sessionRevision = 0;
  private attempt = 0;
  private qr?: Qr;
  private refreshing?: Promise<Payload>;
  private lastRefreshSuccessAt = -Infinity;
  private lastRefreshFailureAt = -Infinity;
  private refreshError?: ProviderError;
  private last: AuthStatus = { provider: 'qq', loggedIn: false };

  constructor(private readonly store: Store, fetchImpl?: typeof fetch) {
    this.client = new QQClient(fetchImpl);
  }

  getSessionRevision(): number {
    return this.sessionRevision;
  }

  cancelPendingLogin(key?: string): boolean {
    if (key !== undefined && key !== this.qr?.key) return false;
    this.attempt++;
    this.qr = undefined;
    return true;
  }

  private clear(isExpired: boolean): AuthStatus {
    this.refreshing = undefined;
    this.lastRefreshSuccessAt = this.lastRefreshFailureAt = -Infinity;
    this.refreshError = undefined;
    const result = this.store.clearCookie('qq');
    this.last = {
      provider: 'qq', loggedIn: false, expired: isExpired, sessionRevision: ++this.sessionRevision,
      pendingDiskClear: this.store.hasPendingClear?.('qq'), ...metadata(result)
    };
    return this.last;
  }

  async logout(): Promise<AuthStatus> {
    this.cancelPendingLogin();
    return this.clear(false);
  }

  private async verify(payload: Payload): Promise<AuthStatus> {
    const data = await this.client.rpc('music.UserInfo.userInfoServer', 'GetLoginUserInfo', {}, payload);
    const profile = record(data.userInfo ?? data.userinfo ?? data.user_info ?? data.profile ?? data);
    const accountId = payload.accountId;
    const id = profile.str_musicid || profile.musicid || profile.uin;
    if (id != null && String(id) !== accountId) throw invalidSession();
    const nickname = text(profile.nick ?? profile.nickname ?? profile.nickName);
    const issuedByLogin = payload.loginType === 'qq' || payload.loginType === 'wx';
    if (!accountId || (!id && !(issuedByLogin && data.code === 0))) throw invalidResponse();
    let vipLabel: string | undefined;
    try {
      const header = await this.client.rpc('music.UnifiedHomepage.UnifiedHomepageSrv', 'GetHomepageHeader',
        { uin: accountId }, payload);
      const user = record(header.UserInfo ?? header.userInfo ?? header);
      const encryptUin = text(user.EncryptedUin ?? header.EncryptedUin ?? user.encryptUin);
      if (encryptUin) payload.extra = { ...payload.extra, encryptUin };
      const vip = record(header.VipInfo ?? user.VipInfo);
      const icons = header.VipIconList ?? user.VipIconList ?? header.VipIcons ?? user.VipIcons ??
        header.vipIcons ?? vip.VipIconList ?? vip.IconList ?? header.IconList ?? user.IconList ??
        header.VipList ?? user.VipList ?? user.vipIcons ?? header.IconInfo ?? user.IconInfo;
      if (Array.isArray(icons)) {
        for (const icon of icons) {
          const item = record(icon);
          const label = JSON.stringify(icon);
          if (Number(item.IsGray ?? item.isGray ?? item.is_gray) > 0 ||
              /bookvip|听书|有声|\/audio\/|gr[ae]y(?:[._/-]|")/i.test(label)) continue;
          if (/超级会员|svip|super/i.test(label)) vipLabel = '超级会员';
          else if (/绿钻|green|musicvip|luxury|lvzuan|qqmusic_vip/i.test(label)) vipLabel ??= '绿钻 VIP';
        }
      }
    } catch { /* 首页资料缺失不影响登录 */ }
    return {
      provider: 'qq', loggedIn: true, accountId, vipLabel, nickname: nickname || payload.extra?.nickname || accountId,
      avatarUrl: httpsImage(profile.headpic ?? profile.avatar ?? profile.avatarUrl) || payload.extra?.avatar
    };
  }

  private async verifyManual(payload: Payload, attempt: number): Promise<AuthStatus> {
    let status: AuthStatus;
    try {
      status = await this.verify(payload);
    } catch (err) {
      if (attempt !== this.attempt) {
        return { provider: 'qq', loggedIn: false, superseded: true, sessionRevision: this.sessionRevision };
      }
      if (expired(err)) throw loginError();
      throw err;
    }
    return this.commit(payload, status, attempt);
  }

  private commit(payload: Payload, status: AuthStatus, attempt: number): AuthStatus {
    if (attempt !== this.attempt) {
      return { provider: 'qq', loggedIn: false, superseded: true, sessionRevision: this.sessionRevision };
    }
    this.cancelPendingLogin();
    this.refreshing = undefined;
    this.lastRefreshSuccessAt = this.lastRefreshFailureAt = -Infinity;
    this.refreshError = undefined;
    const write = this.store.setCredentialPayload('qq', payload);
    this.last = { ...status, sessionRevision: ++this.sessionRevision, ...metadata(write) };
    return this.last;
  }

  async setManualCookie(cookie: string): Promise<AuthStatus> {
    const cleaned = sanitizeQQCookie(cookie);
    const accountId = (
      cookieValue(cleaned, 'qqmusic_uin') ||
      cookieValue(cleaned, 'uin') ||
      cookieValue(cleaned, 'p_uin') ||
      cookieValue(cleaned, 'wxuin')
    ).replace(/^o?0*/, '');
    const key = musicKey(cleaned);
    const pick = (...keys: string[]) => keys.map(k => cookieValue(cleaned, k)).find(Boolean);
    const extra: Record<string, string> = {};
    for (const [key, value] of Object.entries({
      refresh_key: pick('refresh_key'), openid: pick('wxopenid', 'psrf_qqopenid', 'openid'),
      unionid: pick('wxunionid', 'psrf_qqunionid', 'unionid'), encrypt_uin: pick('encrypt_uin', 'euin'),
      psrf_musickey_createtime: pick('psrf_musickey_createtime')
    })) if (value) extra[key] = value;
    const wx = !!pick('wxuin') || cookieValue(cleaned, 'tmeLoginType') === '1' || key.startsWith('W_X');
    const normalized = normalizedCookie(accountId, key, wx);
    this.cancelPendingLogin();
    return this.verifyManual({ v: 1, loginType: 'cookie', accountId, cookie: normalized, extra,
      refreshToken: pick('psrf_qqrefresh_token', 'refresh_token') }, this.attempt);
  }

  private checkRevision(revision: number): void {
    if (revision !== this.sessionRevision) throw new ProviderError('AUTH_REQUIRED', 'QQ 音乐账号已切换，请重试', 'qq');
  }

  private async renew(old: Payload, revision: number): Promise<Payload> {
    const wx = old.loginType === 'wx' || cookieValue(old.cookie ?? '', 'tmeLoginType') === '1';
    const { openid, refresh_key, unionid, expired_at } = old.extra ?? {};
    const data = await this.client.rpc('music.login.LoginServer', 'Login', {
      loginMode: wx ? 1 : 2, strAppid: wx ? wxApp : '716027609', openid,
      refresh_key: refresh_key || old.refreshToken, refresh_token: old.refreshToken, musickey: musicKey(old.cookie),
      ...(wx ? { str_musicid: old.accountId, unionid } : {
        musicid: Number(old.accountId), access_token: old.accessToken, expired_in: Number(expired_at || 0)
      })
    }, old);
    this.checkRevision(revision);
    const next = loginPayload(data, wx ? 'wx' : 'qq', old);
    this.store.setCredentialPayload('qq', next);
    return next;
  }

  private refresh(payload: Payload, revision: number): Promise<Payload> {
    this.checkRevision(revision);
    const latest = this.store.getCredentialPayload('qq');
    if (latest && latest.cookie !== payload.cookie) return Promise.resolve(latest);
    if (latest && Date.now() - this.lastRefreshSuccessAt < 60000) return Promise.resolve(latest);
    if (this.refreshError && Date.now() - this.lastRefreshFailureAt < 180000) throw this.refreshError;
    if (!this.refreshing) {
      this.refreshing = this.renew(payload, revision).then(next => {
        this.checkRevision(revision);
        this.lastRefreshSuccessAt = Date.now();
        this.refreshError = undefined;
        return next;
      }, err => {
        this.checkRevision(revision);
        this.lastRefreshFailureAt = Date.now();
        this.refreshError = err instanceof ProviderError ? err : invalidResponse();
        throw this.refreshError;
      }).finally(() => {
        if (this.sessionRevision === revision) this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }

  // Bind every operation and its single retry to the original account. Network failures
  // leave the vault intact, including when the failing request was the refresh itself.
  protected async withSession<T>(operation: (auth?: Payload) => Promise<T>): Promise<T> {
    const revision = this.sessionRevision;
    let auth = this.store.getCredentialPayload('qq');
    const canRefresh = Boolean(auth?.refreshToken || auth?.extra?.refresh_key);
    let retrying = false;
    const soon = canRefresh && auth?.expiresAt && auth.expiresAt < Date.now() + 60000;
    try {
      if (auth && soon) auth = await this.refresh(auth, revision);
      this.checkRevision(revision);
      let value: T;
      try {
        value = await operation(auth);
      } catch (err) {
        if (!expired(err) || !auth) throw err;
        const renewed = canRefresh && !soon ? await this.refresh(auth, revision) : auth;
        retrying = true;
        this.checkRevision(revision);
        value = await operation(renewed);
      }
      this.checkRevision(revision);
      return value;
    } catch (err) {
      this.checkRevision(revision);
      if (retrying && expired(err) && auth) this.clear(true);
      throw err;
    }
  }

  async getAuthStatus(): Promise<AuthStatus> {
    const revision = this.sessionRevision;
    const saved = this.store.getCredentialPayload('qq');
    if (!saved?.cookie) {
      if (this.last.loggedIn) {
        this.last = { provider: 'qq', loggedIn: false, sessionRevision: revision };
      }
      return this.last;
    }
    try {
      const status = await this.withSession(async auth => {
        const previous = auth?.extra?.encryptUin;
        const verified = await this.verify(auth!);
        if (auth && auth.extra?.encryptUin !== previous && revision === this.sessionRevision) {
          const latest = this.store.getCredentialPayload('qq');
          if (latest && latest.cookie === auth.cookie) {
            this.store.setCredentialPayload('qq', {
              ...latest, extra: { ...latest.extra, encryptUin: auth.extra!.encryptUin }
            });
          }
        }
        return verified;
      });
      if (revision === this.sessionRevision) {
        this.last = { ...status, sessionRevision: revision, ...metadata(this.store.getPersistenceInfo?.('qq')) };
      }
      return this.last;
    } catch {
      if (revision !== this.sessionRevision) return this.last;
      // 明确失效已由 withSession 清除。单独的资料请求失败不影响已签发的扫码会话。
      const rawExpiredAt = Number(saved.extra?.expired_at);
      const expiredAtMs =
        Number.isFinite(rawExpiredAt) && rawExpiredAt > 0
          ? (rawExpiredAt > 1e12 ? rawExpiredAt : rawExpiredAt * 1000)
          : 0;
      const until = saved.expiresAt ?? expiredAtMs;
      if ((saved.loginType === 'qq' || saved.loginType === 'wx') && saved.accountId &&
          (until > Date.now() || (!until && saved.extra?.openid))) {
        return {
          provider: 'qq', loggedIn: true, offline: true, accountId: saved.accountId,
          nickname: saved.extra?.nickname || saved.accountId, avatarUrl: saved.extra?.avatar,
          sessionRevision: revision, ...metadata(this.store.getPersistenceInfo?.('qq'))
        };
      }
      return { provider: 'qq', loggedIn: false, offline: true, sessionRevision: revision };
    }
  }

  async startQrLogin(variant = 'qq'): Promise<QrLoginSession> {
    this.cancelPendingLogin();
    const attempt = this.attempt;
    let identifier: string;
    let image: Response;
    if (variant === 'qq') {
      const query = new URLSearchParams({
        appid: '716027609', t: String(Math.random()), e: '2', l: 'M', s: '3', d: '72', v: '4', daid: '383', pt_3rd_aid: '100497308'
      });
      image = await this.client.request('https://ssl.ptlogin2.qq.com/ptqrshow?' + query, { headers: { Referer: qqRef } });
      identifier = cookieValue(responseCookies(image), 'qrsig');
    } else if (variant === 'wx') {
      const query = new URLSearchParams({
        appid: wxApp, redirect_uri: callback + '?login_type=2&surl=https://y.qq.com/',
        response_type: 'code', scope: 'snsapi_login', state: randomUUID()
      });
      const page = await this.client.request('https://open.weixin.qq.com/connect/qrconnect?' + query);
      identifier = (await page.text()).match(/(?:uuid=|\/connect\/qrcode\/)([\w-]{1,128})/)?.[1] ?? '';
      if (!identifier || attempt !== this.attempt) throw loginError();
      image = await this.client.request('https://open.weixin.qq.com/connect/qrcode/' + identifier, {
        headers: { Referer: 'https://open.weixin.qq.com/connect/qrconnect' }
      });
    } else throw loginError();
    const bytes = Buffer.from(await image.arrayBuffer());
    if (!identifier || !bytes.length || bytes.length > 1024 * 1024 || attempt !== this.attempt) throw loginError();
    const key = randomUUID();
    this.qr = { key, variant, identifier };
    return { key, qrImageDataUrl: 'data:image/' + (variant === 'qq' ? 'png' : 'jpeg') + ';base64,' + bytes.toString('base64') };
  }

  private async authorizeQQ(redirect: string, qr: Qr): Promise<string> {
    if (!URL.canParse(redirect)) throw loginError();
    const url = new URL(redirect);
    if (url.origin !== 'https://ssl.ptlogin2.graph.qq.com' || url.pathname !== '/check_sig' ||
        url.username || url.password || !url.searchParams.get('ptsigx')) throw loginError();
    // 固定回跳地址，避免服务端缺省参数导致进入网页跳转模式。
    url.searchParams.set('s_url', 'https://graph.qq.com/oauth2.0/login_jump');
    url.searchParams.set('ptredirect', '100');
    url.searchParams.set('service', 'ptqrlogin');
    const check = await this.client.request(url.href, { headers: { Referer: qqRef } }, true);
    const cookie = responseCookies(check);
    const skey = cookieValue(cookie, 'p_skey');
    if (!skey || qr !== this.qr) throw loginError();
    qr.stage = 'QQ 授权';
    const state = randomUUID();
    const response = await this.client.request('https://graph.qq.com/oauth2.0/authorize', {
      method: 'POST', headers: { Cookie: cookie, Origin: 'https://graph.qq.com', Referer: 'https://graph.qq.com/' },
      body: new URLSearchParams({
        response_type: 'code', client_id: '100497308', redirect_uri: callback + '?login_type=1&surl=https://y.qq.com/',
        scope: 'get_user_info', openapi: '1010', state, switch: '', update_auth: '1', from_ptlogin: '1', src: '1',
        g_tk: String(hash33(skey)), auth_time: String(Date.now()), ui: randomUUID()
      })
    }, true);
    qr.stage = '授权响应';
    const location = response.headers.get('location');
    if (!location || !URL.canParse(location)) throw loginError();
    const result = new URL(location);
    qr.stage = '回跳校验';
    if (result.origin + result.pathname !== callback || result.username || result.password) throw loginError();
    qr.stage = '状态校验';
    if (result.searchParams.get('state') !== state) throw loginError();
    qr.stage = '授权码';
    return result.searchParams.get('code') ?? '';
  }

  private async poll(qr: Qr, attempt: number): Promise<QrLoginPollResult> {
    const wx = qr.variant === 'wx';
    const query = wx ? new URLSearchParams({ uuid: qr.identifier, _: String(Date.now()) }) : new URLSearchParams({
      u1: 'https://graph.qq.com/oauth2.0/login_jump', ptqrtoken: String(hash33(qr.identifier, 0)),
      ptredirect: '0', h: '1', t: '1', g: '1', from_ui: '1', ptlang: '2052', action: '0-0-' + Date.now(),
      js_ver: '20102616', js_type: '1', pt_uistyle: '40', has_onekey: '1', aid: '716027609', daid: '383', pt_3rd_aid: '100497308'
    });
    const endpoint = wx ? 'https://lp.open.weixin.qq.com/connect/l/qrconnect?' : 'https://ssl.ptlogin2.qq.com/ptqrlogin?';
    const response = await this.client.request(endpoint + query, {
      headers: wx ? { Referer: 'https://open.weixin.qq.com/' } : { Referer: qqRef, Cookie: 'qrsig=' + qr.identifier }
    });
    const body = await response.text();
    if (qr !== this.qr) return { status: 'cancelled' };
    const event = wx ? body.match(/wx_errcode\s*=\s*(\d+)/)?.[1] : body.match(/ptuiCB\(\s*['"](\d+)/)?.[1];
    switch (Number(event)) {
      case 66: case 408: return { status: 'waiting' };
      case 67: case 404: return { status: 'scanned' };
      case 65: case 402: this.cancelPendingLogin(); return { status: 'expired' };
      case 68: case 403: this.cancelPendingLogin(); return { status: 'cancelled' };
      case 0: case 405: break;
      default: throw loginError();
    }
    qr.stage = '扫码确认';
    const code = wx ? body.match(/wx_code\s*=\s*['"]([^'"]+)/)?.[1]
      : await this.authorizeQQ(body.match(/['"](https:\/\/[^'"]+)/)?.[1] ?? '', qr);
    if (!code || code.length > 1024 || qr !== this.qr) throw loginError();
    qr.stage = '音乐登录';
    const data = wx
      ? await this.client.rpc('music.login.LoginServer', 'Login', { code, strAppid: wxApp }, undefined, { tmeLoginType: 1 })
      : await this.client.rpc('QQConnectLogin.LoginServer', 'QQLogin', { code }, undefined, { tmeLoginType: 2 });
    if (qr !== this.qr) return { status: 'cancelled' };
    const payload = loginPayload(data, qr.variant);
    // 授权码已由音乐登录服务兑换。资料字段可选，不再用额外的资料请求决定扫码是否成功。
    const authStatus = this.commit(payload, {
      provider: 'qq', loggedIn: true, accountId: payload.accountId,
      nickname: payload.extra?.nickname || payload.accountId, avatarUrl: payload.extra?.avatar
    }, attempt);
    return authStatus.superseded ? { status: 'cancelled' } : { status: 'confirmed', authStatus };
  }

  async pollQrLogin(key: string): Promise<QrLoginPollResult> {
    const qr = this.qr;
    if (!qr || qr.key !== key) return { status: 'cancelled' };
    qr.poll ??= this.poll(qr, this.attempt).catch((err): QrLoginPollResult => {
      if (qr !== this.qr) return { status: 'cancelled' };
      // 手机已确认时，授权码只可兑换一次。失败后要求重扫，不能再轮询同一张码。
      if (qr.stage) {
        this.cancelPendingLogin(key);
        const reason = expired(err) ? '登录已失效'
          : err instanceof ProviderError && err.code === 'RATE_LIMITED' ? '请求过于频繁，请稍后再试'
          : err instanceof ProviderError && err.code === 'NETWORK_ERROR' ? '服务未返回有效结果'
          : '未取得有效授权';
        throw new ProviderError('AUTH_REQUIRED', '手机已确认，' + qr.stage + '失败：' + reason + '，请刷新二维码重试', 'qq');
      }
      if (expired(err)) throw loginError();
      throw err;
    }).finally(() => { qr.poll = undefined; });
    return qr.poll;
  }
}
