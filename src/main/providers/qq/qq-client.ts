import { randomBytes, randomInt } from 'node:crypto';
import type { ProviderCredentialPayload } from '@main/storage/credential-store';
import { ProviderError } from '@main/providers/provider.interface';
import { record, type QQData } from './qq-mapper';

export const QQ_REFERER = 'https://y.qq.com/';
export const invalidSession = () => new ProviderError('AUTH_EXPIRED', 'QQ 音乐登录已失效，请重新登录', 'qq');
export const invalidResponse = () => new ProviderError('NETWORK_ERROR', 'QQ 音乐服务响应异常，请稍后重试', 'qq');

export function cookieValue(cookie: string, key: string): string {
  for (const entry of cookie.split(';')) {
    const part = entry.trim();
    if (part.startsWith(key + '=')) return part.slice(key.length + 1);
  }
  return '';
}

export function musicKey(cookie = ''): string {
  return cookieValue(cookie, 'qm_keyst') || cookieValue(cookie, 'qqmusic_key');
}

export function hash33(value: string, seed = 5381): number {
  let n = seed;
  for (let i = 0; i < value.length; i++) n = (n * 33 + value.charCodeAt(i)) & 0x7fffffff;
  return n;
}

export class GuestRestriction extends ProviderError {
  constructor() { super('AUTH_REQUIRED', '请登录 QQ 音乐查看完整内容', 'qq'); }
}

class WebRestriction extends ProviderError {}

function checkCode(code: unknown, authenticated: boolean): void {
  if (code == null || Number(code) === 0) return;
  if (!authenticated && [2001, 104403].includes(Number(code))) throw new GuestRestriction();
  if (authenticated && Number(code) === 104403) throw new WebRestriction('NETWORK_ERROR', 'QQ 音乐接口暂不可用', 'qq');
  if (authenticated && [1000, 104400, 104401, 401].includes(Number(code))) throw invalidSession();
  if ([104604, 429].includes(Number(code))) throw new ProviderError('RATE_LIMITED', 'QQ 音乐请求过于频繁', 'qq');
  throw invalidResponse();
}

export class QQClient {
  readonly guid = String(randomInt(1000000000, 10000000000));
  private readonly desktopGuid = randomBytes(16).toString('hex').toUpperCase();

  vkeyGuid(auth?: ProviderCredentialPayload): string {
    return musicKey(auth?.cookie) ? this.desktopGuid : this.guid;
  }

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async request(url: string, init: RequestInit = {}, allowRedirect = false): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has('User-Agent')) headers.set('User-Agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    if (!headers.has('Referer')) headers.set('Referer', QQ_REFERER);
    if (!headers.has('Origin')) headers.set('Origin', 'https://y.qq.com');
    let result: Response;
    try {
      result = await this.fetchImpl(url, {
        ...init, headers, credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(15000)
      });
    } catch {
      throw invalidResponse();
    }
    if (!result.ok && !(allowRedirect && result.status >= 300 && result.status < 400)) {
      checkCode(result.status, headers.has('Cookie'));
    }
    return result;
  }

  private async json(response: Response, authenticated: boolean): Promise<QQData> {
    const raw = await response.json().catch(() => { throw invalidResponse(); });
    const data = record(raw);
    checkCode(data.code, authenticated);
    return data;
  }

  async rpc(module: string, method: string, param: QQData, auth?: ProviderCredentialPayload,
            overrides: QQData = {}): Promise<QQData> {
    const uin = auth?.accountId ?? '0';
    const key = musicKey(auth?.cookie);
    const loginType = auth?.loginType === 'wx' || cookieValue(auth?.cookie ?? '', 'tmeLoginType') === '1' ? 1 : 2;
    const desktop = method.endsWith('Desktop') || method.endsWith('PC') || (method === 'UrlGetVkey' && !!key);
    const platform = desktop
      ? { ct: '19', cv: '2276', _channelid: '20', guid: this.desktopGuid, tmeLoginType: loginType }
      : { ct: 11, cv: 13020508, v: 13020508, uid: this.guid, tmeLoginType: String(loginType) };
    const openid = auth?.extra?.openid || cookieValue(auth?.cookie ?? '', 'wxopenid');
    return this.sendRpc(module, method, param, {
      ...platform, tmeAppID: 'qqmusic', format: 'json', inCharset: 'utf-8', outCharset: 'utf-8',
      uin, qq: uin, authst: key, g_tk: hash33(key),
      ...(loginType === 1 && openid ? { openid } : {}), ...overrides
    }, auth);
  }

  webRpc(module: string, method: string, param: QQData): Promise<QQData> {
    return this.sendRpc(module, method, param, {
      ct: 24, cv: 0, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8'
    });
  }

  async webRpcFallback(module: string, method: string, param: QQData, auth?: ProviderCredentialPayload) {
    try {
      return await this.rpc(module, method, param, auth);
    } catch (err) {
      if (!(err instanceof WebRestriction)) throw err;
      return this.webRpc(module, method, param);
    }
  }

  async probe(url: string): Promise<boolean> {
    try {
      const response = await this.fetchImpl(url, {
        method: 'HEAD', headers: { Referer: QQ_REFERER }, redirect: 'manual', signal: AbortSignal.timeout(4000)
      });
      return ![403, 404, 410].includes(response.status);
    } catch {
      return true;
    }
  }

  private async sendRpc(module: string, method: string, param: QQData, comm: QQData, auth?: ProviderCredentialPayload) {
    const key = musicKey(auth?.cookie);
    const response = await this.request('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(auth?.cookie ? { Cookie: auth.cookie } : {}) },
      body: JSON.stringify({ comm, req_0: { module, method, param } })
    });
    const raw = await this.json(response, !!key);
    const result = record(raw.req_0);
    checkCode(result.code, !!key);
    if (!result.data || typeof result.data !== 'object') throw invalidResponse();
    const data = record(result.data);
    checkCode(data.code, !!key);
    return data;
  }

  async cgi(path: string, params: Record<string, string>, auth?: ProviderCredentialPayload): Promise<QQData> {
    const query = new URLSearchParams({
      format: 'json', inCharset: 'utf-8', outCharset: 'utf-8',
      g_tk: String(hash33(musicKey(auth?.cookie))), loginUin: auth?.accountId ?? '0', ...params
    });
    const response = await this.request('https://c.y.qq.com/' + path + '?' + query, {
      headers: auth?.cookie ? { Cookie: auth.cookie } : {}
    });
    return this.json(response, !!auth);
  }
}
