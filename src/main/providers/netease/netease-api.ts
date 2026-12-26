import { createCipheriv, createHash, publicEncrypt, constants, randomBytes, randomInt } from 'node:crypto';
import { encryptEapi } from './netease-eapi';
import { renderQrSvgDataUrl } from './qr-svg';

/**
 * 零依赖轻量网易云 API 客户端，完全基于 node:crypto + fetch 替代 @neteasecloudmusicapienhanced/api
 * （消除 462 个同步加载模块、Express、Axios、node-forge、crypto-js 与 ~91MB 启动 RSS 开销）。
 */

export interface NcmApiResponse {
  status: number;
  body: Record<string, any>;
  cookie: string[];
  headers?: Headers;
}

type CryptoMode = 'weapi' | 'eapi' | 'api';
type NcmParams = Record<string, any>;

const WEAPI_PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud', 'utf8');
const WEAPI_IV = Buffer.from('0102030405060708', 'utf8');
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ID_XOR_KEY = '3go8&$8*3*3h0k(2)2';
const RSA_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ3',
  '7BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvakl',
  'V8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44o',
  'ncaTWz7OBGLbCiK45wIDAQAB',
  '-----END PUBLIC KEY-----'
].join('\n');

const DOMAIN = 'https://music.163.com';
const API_DOMAIN = 'https://interface.music.163.com';
const EAPI_DOMAIN = 'https://interfacepc.music.163.com';
const CLIENT_LOG_DOMAIN = 'https://clientlog.music.163.com';

const UA_WEAPI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0';
const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.1.29.205117';
const UA_ANDROID =
  'NeteaseMusic/9.5.61.260802021928(9005061);Dalvik/2.1.0 (Linux; U; Android 12; HBN-AL00 Build/cd737a2.0)';

const SPECIAL_STATUS_CODES = new Set([201, 302, 400, 502, 800, 801, 802, 803]);
const DEFAULT_TIMEOUT_MS = 10_000;

let sharedFetchImpl: typeof fetch = globalThis.fetch;
let runtimeDeviceId = randomBytes(26).toString('hex').toUpperCase();
const WNMCID = (() => {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  let s = '';
  for (let i = 0; i < 6; i++) s += letters[randomInt(0, letters.length)];
  return `${s}.${Date.now()}.01.0`;
})();

/** 允许 provider 注入统一弹性 fetch 实现（支持超时、退避与代理策略）。 */
export function setNeteaseApiFetch(fetchImpl: typeof fetch): void {
  sharedFetchImpl = fetchImpl;
}

function aesCbcBase64(plaintext: Buffer, key: Buffer): string {
  const cipher = createCipheriv('aes-128-cbc', key, WEAPI_IV);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]).toString('base64');
}

export function encryptWeapi(payload: Record<string, unknown>): { params: string; encSecKey: string } {
  const text = Buffer.from(JSON.stringify(payload), 'utf8');
  let secret = '';
  for (let i = 0; i < 16; i++) {
    secret += BASE62[randomInt(0, BASE62.length)];
  }
  const secretBuf = Buffer.from(secret, 'utf8');
  const firstPass = aesCbcBase64(text, WEAPI_PRESET_KEY);
  const params = aesCbcBase64(Buffer.from(firstPass, 'utf8'), secretBuf);

  const reversed = Buffer.from(secret.split('').reverse().join(''), 'utf8');
  const padded = Buffer.alloc(128, 0);
  reversed.copy(padded, 128 - reversed.length);
  const encSecKey = publicEncrypt(
    { key: RSA_PUBLIC_KEY, padding: constants.RSA_NO_PADDING },
    padded
  ).toString('hex');

  return { params, encSecKey };
}

export function encodeAnonymousId(deviceId: string): string {
  const xored = Buffer.alloc(deviceId.length);
  for (let i = 0; i < deviceId.length; i++) {
    xored[i] = deviceId.charCodeAt(i) ^ ID_XOR_KEY.charCodeAt(i % ID_XOR_KEY.length);
  }
  const digest = createHash('md5').update(xored).digest('base64');
  return Buffer.from(`${deviceId} ${digest}`, 'utf8').toString('base64');
}

function parseCookieString(raw: unknown): Record<string, string> {
  if (!raw) return {};
  if (typeof raw === 'object') {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v !== undefined && v !== null) out[k] = String(v);
    }
    return out;
  }
  if (typeof raw !== 'string') return {};
  const obj: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      obj[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
  }
  return obj;
}

function serializeCookies(obj: Record<string, string>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  return parts.join('; ');
}

function extractSetCookies(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const rawList = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];
  if (rawList.length > 0) {
    return rawList.map((c) => c.replace(/\s*Domain=[^;]*;?/gi, '').trim()).filter(Boolean);
  }
  const combined = headers.get('set-cookie');
  if (!combined) return [];
  return combined
    .split(/,(?=\s*[^;=,\s]+=[^;,]+)/)
    .map((c) => c.replace(/\s*Domain=[^;]*;?/gi, '').trim())
    .filter(Boolean);
}

function buildCookieObject(query: NcmParams): Record<string, string> {
  const raw = parseCookieString(query.cookie);
  const os = raw.os || 'pc';
  const appver = os === 'android' ? '9.5.61.260802021928' : os === 'osx' ? '3.1.10.5100' : '3.1.17.204416';
  const nuid = raw._ntes_nuid || randomBytes(16).toString('hex');
  return {
    ...raw,
    __remember_me: 'true',
    _ntes_nuid: nuid,
    _ntes_nnid: raw._ntes_nnid || `${nuid},${Date.now()}`,
    WNMCID: raw.WNMCID || WNMCID,
    WEVNSM: raw.WEVNSM || '1.0.0',
    os,
    appver: raw.appver || appver,
    osver: raw.osver || 'Microsoft-Windows-10-Professional-build-19045-64bit',
    channel: raw.channel || 'netease',
    deviceId: raw.deviceId || runtimeDeviceId
  };
}

interface RequestOptions {
  crypto?: CryptoMode;
  domain?: string;
  cookie?: unknown;
  timeout?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

async function ncmRequest(
  apiPath: string,
  data: Record<string, unknown>,
  opts: RequestOptions
): Promise<NcmApiResponse> {
  const mode: CryptoMode = opts.crypto ?? 'eapi';
  const cookieObj = buildCookieObject({ cookie: opts.cookie });
  const csrf = cookieObj.__csrf || '';
  const ua = mode === 'weapi' ? UA_WEAPI : cookieObj.os === 'android' ? UA_ANDROID : UA_PC;
  const timeoutMs = typeof opts.timeout === 'number' && Number.isFinite(opts.timeout) && opts.timeout > 0
    ? opts.timeout
    : DEFAULT_TIMEOUT_MS;
  const signal = opts.signal
    ? AbortSignal.any([AbortSignal.timeout(timeoutMs), opts.signal])
    : AbortSignal.timeout(timeoutMs);

  let url: string;
  let bodyParams: Record<string, string>;
  let referer = DOMAIN;
  let cookieHeader = serializeCookies(cookieObj);

  if (mode === 'weapi') {
    const domain = opts.domain || DOMAIN;
    url = domain + apiPath.replace(/^\/api\//, '/weapi/');
    const encrypted = encryptWeapi({ ...data, csrf_token: csrf });
    bodyParams = encrypted;
  } else if (mode === 'eapi') {
    const domain = opts.domain || EAPI_DOMAIN;
    url = domain + apiPath.replace(/^\/api\//, '/eapi/');
    const header: Record<string, string> = {
      osver: cookieObj.osver,
      deviceId: cookieObj.deviceId,
      os: cookieObj.os,
      appver: cookieObj.appver,
      versioncode: cookieObj.versioncode || '140',
      mobilename: cookieObj.mobilename || '',
      buildver: cookieObj.buildver || String(Math.floor(Date.now() / 1000)),
      resolution: cookieObj.resolution || '1920x1080',
      __csrf: csrf,
      channel: cookieObj.channel,
      requestId: `${Date.now()}_${randomInt(1000, 10000)}`
    };
    if (cookieObj.MUSIC_U) header.MUSIC_U = cookieObj.MUSIC_U;
    if (cookieObj.MUSIC_A) header.MUSIC_A = cookieObj.MUSIC_A;
    if (cookieObj.NMTID) header.NMTID = cookieObj.NMTID;
    cookieHeader = serializeCookies(header);
    const params = encryptEapi(apiPath, { ...data, header });
    bodyParams = { params };
    referer = 'https://music.163.com/';
  } else {
    const domain = opts.domain || API_DOMAIN;
    url = domain + apiPath;
    bodyParams = Object.fromEntries(
      Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
    );
  }

  const fetchFn = opts.fetchImpl ?? sharedFetchImpl;
  const response = await fetchFn(url, {
    method: 'POST',
    redirect: 'manual',
    signal,
    headers: {
      'User-Agent': ua,
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: referer,
      ...(cookieHeader ? { Cookie: cookieHeader } : {})
    },
    body: new URLSearchParams(bodyParams)
  });

  const setCookies = extractSetCookies(response.headers);
  let body: Record<string, any> = {};
  const text = await response.text();
  if (text) {
    try {
      body = JSON.parse(text) as Record<string, any>;
    } catch {
      body = { code: response.status, msg: text.slice(0, 200) };
    }
  }

  let status = typeof body?.code === 'number' ? body.code : response.status;
  if (SPECIAL_STATUS_CODES.has(status)) status = 200;
  if (!response.ok && (response.status === 403 || response.status === 429)) {
    throw { status: response.status, body, cookie: setCookies, headers: response.headers };
  }
  if (status === 200) {
    return { status: 200, body, cookie: setCookies, headers: response.headers };
  }
  return {
    status: response.status >= 400 ? response.status : 200,
    body,
    cookie: setCookies,
    headers: response.headers
  };
}

function makeOpts(query: NcmParams, defaultCrypto: CryptoMode = 'eapi'): RequestOptions {
  const crypto = (query.crypto === 'weapi' || query.crypto === 'eapi' || query.crypto === 'api'
    ? query.crypto
    : defaultCrypto) as CryptoMode;
  return {
    crypto,
    cookie: query.noCookie ? '' : query.cookie,
    timeout: query.timeout,
    signal: query.signal,
    fetchImpl: query.fetchImpl
  };
}

// ── 全部 43 个按需网易云接口（与原 @neteasecloudmusicapienhanced/api 签名完全一致） ──

export const album = (q: NcmParams) =>
  ncmRequest(`/api/v1/album/${q.id}`, {}, makeOpts(q, 'weapi'));

export const artist_album = (q: NcmParams) =>
  ncmRequest(
    `/api/artist/albums/${q.id}`,
    { limit: q.limit || 30, offset: q.offset || 0, total: true },
    makeOpts(q, 'weapi')
  );

export const artist_detail = (q: NcmParams) =>
  ncmRequest('/api/artist/head/info/get', { id: q.id }, makeOpts(q));

export const artist_top_song = (q: NcmParams) =>
  ncmRequest('/api/artist/top/song', { id: q.id }, makeOpts(q, 'weapi'));

export const artists = (q: NcmParams) =>
  ncmRequest(`/api/v1/artist/${q.id}`, {}, makeOpts(q, 'weapi'));

export const cloudsearch = (q: NcmParams) =>
  ncmRequest(
    '/api/cloudsearch/pc',
    { s: q.keywords, type: q.type || 1, limit: q.limit || 30, offset: q.offset || 0, total: true },
    makeOpts(q)
  );

export const fm_trash = (q: NcmParams) =>
  ncmRequest('/api/radio/trash/add', { songId: q.id, alg: 'RT', time: q.time || 25 }, makeOpts(q, 'weapi'));

export const like = (q: NcmParams) => {
  const isLike = q.like == 'false' || q.like === false ? false : true;
  return ncmRequest('/api/radio/like', { alg: 'itembased', trackId: q.id, like: isLike, time: '3' }, makeOpts(q, 'weapi'));
};

export const likelist = (q: NcmParams) =>
  ncmRequest('/api/song/like/get', { uid: q.uid }, makeOpts(q));

export const login_qr_key = async (q: NcmParams): Promise<NcmApiResponse> => {
  const res = await ncmRequest('/api/login/qrcode/unikey', { type: 3 }, makeOpts(q));
  return { status: 200, body: { data: res.body, code: 200 }, cookie: res.cookie, headers: res.headers };
};

export const login_qr_create = async (q: NcmParams): Promise<NcmApiResponse> => {
  const url = `https://music.163.com/login?codekey=${q.key}`;
  return {
    status: 200,
    body: {
      code: 200,
      data: {
        qrurl: url,
        qrimg: q.qrimg ? renderQrSvgDataUrl(url) : ''
      }
    },
    cookie: []
  };
};

export const login_qr_check = async (q: NcmParams): Promise<NcmApiResponse> => {
  try {
    const res = await ncmRequest('/api/login/qrcode/client/login', { key: q.key, type: 3 }, makeOpts(q));
    return {
      status: 200,
      body: { ...res.body, cookie: res.cookie.join(';') },
      cookie: res.cookie,
      headers: res.headers
    };
  } catch {
    return { status: 200, body: {}, cookie: [] };
  }
};

export const lyric = (q: NcmParams) =>
  ncmRequest('/api/song/lyric', { id: q.id, tv: -1, lv: -1, rv: -1, kv: -1, _nmclfl: 1 }, makeOpts(q));

export const lyric_new = (q: NcmParams) =>
  ncmRequest(
    '/api/song/lyric/v1',
    { id: q.id, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 },
    makeOpts(q)
  );

export const personal_fm = (q: NcmParams) =>
  ncmRequest('/api/v1/radio/get', {}, makeOpts(q, 'weapi'));

export const personalized = (q: NcmParams) =>
  ncmRequest('/api/personalized/playlist', { limit: q.limit || 30, total: true, n: 1000 }, makeOpts(q, 'weapi'));

export const personalized_newsong = (q: NcmParams) =>
  ncmRequest('/api/personalized/newsong', { type: 'recommend', limit: q.limit || 10, areaId: q.areaId || 0 }, makeOpts(q, 'weapi'));

export const playlist_create = (q: NcmParams) =>
  ncmRequest(
    '/api/playlist/create',
    { name: q.name, privacy: q.privacy || '0', type: q.type || 'NORMAL' },
    makeOpts(q, 'weapi')
  );

export const playlist_delete = (q: NcmParams) =>
  ncmRequest('/api/playlist/remove', { ids: `[${q.id}]` }, makeOpts(q, 'weapi'));

export const playlist_detail = (q: NcmParams) =>
  ncmRequest('/api/v6/playlist/detail', { id: q.id, n: 100000, s: q.s || 8 }, makeOpts(q));

export const playlist_name_update = (q: NcmParams) =>
  ncmRequest('/api/playlist/update/name', { id: q.id, name: q.name }, makeOpts(q));

export const playlist_subscribe = (q: NcmParams) => {
  const action = q.t == 1 ? 'subscribe' : 'unsubscribe';
  return ncmRequest(`/api/playlist/${action}`, { id: q.id }, makeOpts(q, 'weapi'));
};

export const playlist_tracks = async (q: NcmParams): Promise<NcmApiResponse> => {
  const tracks = String(q.tracks).split(',').filter(Boolean);
  const opts = makeOpts(q);
  try {
    const res = await ncmRequest(
      '/api/playlist/manipulate/tracks',
      { op: q.op, pid: q.pid, trackIds: JSON.stringify(tracks), imme: 'true' },
      opts
    );
    if (res.body?.code === 512) {
      return ncmRequest(
        '/api/playlist/manipulate/tracks',
        { op: q.op, pid: q.pid, trackIds: JSON.stringify([...tracks, ...tracks]), imme: 'true' },
        opts
      );
    }
    return { status: 200, body: { ...res }, cookie: res.cookie, headers: res.headers };
  } catch (err) {
    const errorBody = (err as { body?: Record<string, any> })?.body;
    if (errorBody?.code === 512) {
      return ncmRequest(
        '/api/playlist/manipulate/tracks',
        { op: q.op, pid: q.pid, trackIds: JSON.stringify([...tracks, ...tracks]), imme: 'true' },
        opts
      );
    }
    throw err;
  }
};

export const recommend_resource = (q: NcmParams) =>
  ncmRequest('/api/v1/discovery/recommend/resource', {}, makeOpts(q, 'weapi'));

export const recommend_songs = (q: NcmParams) =>
  ncmRequest('/api/v3/discovery/recommend/songs', q.afresh !== undefined ? { afresh: q.afresh } : {}, makeOpts(q, 'weapi'));

export const record_recent_song = (q: NcmParams) =>
  ncmRequest('/api/play-record/song/list', { limit: q.limit || 100 }, makeOpts(q, 'weapi'));

export const register_anonimous = async (q: NcmParams): Promise<NcmApiResponse> => {
  runtimeDeviceId = randomBytes(26).toString('hex').toUpperCase();
  const res = await ncmRequest(
    '/api/register/anonimous',
    { username: encodeAnonymousId(runtimeDeviceId) },
    makeOpts({ ...q, noCookie: true }, 'weapi')
  );
  if (res.body?.code === 200) {
    return {
      status: 200,
      body: { ...res.body, cookie: res.cookie.join(';') },
      cookie: res.cookie,
      headers: res.headers
    };
  }
  return res;
};

export const scrobble = async (q: NcmParams): Promise<NcmApiResponse> => {
  const cookieObj = parseCookieString(q.cookie);
  cookieObj.os = 'osx';
  const opts: RequestOptions = {
    ...makeOpts({ ...q, cookie: cookieObj }, 'eapi'),
    domain: CLIENT_LOG_DOMAIN
  };
  const startplayData = {
    logs: JSON.stringify([
      {
        action: 'startplay',
        json: { id: q.id, type: 'song', mainsite: '1', mainsiteWeb: '1', content: `id=${q.sourceid}` }
      }
    ])
  };
  const playData = {
    logs: JSON.stringify([
      {
        action: 'play',
        json: {
          download: 0,
          end: 'playend',
          id: q.id,
          sourceId: q.sourceid,
          time: q.time,
          type: 'song',
          wifi: 0,
          source: 'list',
          mainsite: '1',
          mainsiteWeb: '1',
          content: `id=${q.sourceid}`
        }
      }
    ])
  };
  const [res1, res2] = await Promise.all([
    ncmRequest('/api/feedback/weblog', startplayData, opts),
    ncmRequest('/api/feedback/weblog', playData, opts)
  ]);
  return {
    status: 200,
    body: { code: 200, data: 'success', details: { startplay: res1.body, play: res2.body } },
    cookie: [...res1.cookie, ...res2.cookie]
  };
};

export const search_hot = (q: NcmParams) =>
  ncmRequest('/api/search/hot', { type: 1111 }, makeOpts(q));

export const search_hot_detail = (q: NcmParams) =>
  ncmRequest('/api/hotsearchlist/get', {}, makeOpts(q, 'weapi'));

export const search_suggest = (q: NcmParams) => {
  const type = q.type === 'mobile' ? 'keyword' : 'web';
  return ncmRequest(`/api/search/suggest/${type}`, { s: q.keywords || '' }, makeOpts(q, 'weapi'));
};

export const song_detail = (q: NcmParams) => {
  const ids = String(q.ids ?? '').split(/\s*,\s*/).filter(Boolean);
  return ncmRequest('/api/v3/song/detail', { c: `[${ids.map((id) => `{"id":${id}}`).join(',')}]` }, makeOpts(q, 'weapi'));
};

export const song_url = async (q: NcmParams): Promise<NcmApiResponse> => {
  const ids = String(q.id).split(',');
  const res = await ncmRequest(
    '/api/song/enhance/player/url',
    { ids: JSON.stringify(ids), br: parseInt(String(q.br || 999000), 10) },
    makeOpts(q)
  );
  const rawList = Array.isArray(res.body?.data) ? [...res.body.data] : [];
  rawList.sort((a, b) => ids.indexOf(String(a.id)) - ids.indexOf(String(b.id)));
  return { status: 200, body: { code: 200, data: rawList }, cookie: res.cookie, headers: res.headers };
};

export const song_url_v1 = (q: NcmParams) => {
  const data: Record<string, unknown> = {
    ids: `[${q.id}]`,
    level: q.level,
    encodeType: q.level === 'vivid' ? 'mp3' : 'flac'
  };
  if (q.level === 'sky') data.immerseType = q.immerseType || 'c51';
  const opts = makeOpts(q, 'weapi');
  if (q.level === 'vivid') {
    const cookieObj = parseCookieString(opts.cookie);
    cookieObj.os = 'android';
    cookieObj.appver = '9.5.61';
    opts.cookie = cookieObj;
  }
  return ncmRequest('/api/song/enhance/player/url/v1', data, opts);
};

export const top_playlist = async (q: NcmParams): Promise<NcmApiResponse> => {
  const res = await ncmRequest(
    '/api/playlist/list',
    { cat: q.cat || '全部', order: q.order || 'hot', limit: q.limit || 50, offset: q.offset || 0, total: true },
    makeOpts(q, 'weapi')
  );
  const bodyText = JSON.stringify(res.body);
  return {
    ...res,
    body: bodyText.includes('avatarImgId_str')
      ? JSON.parse(bodyText.replace(/avatarImgId_str/g, 'avatarImgIdStr'))
      : res.body
  };
};

export const top_playlist_highquality = (q: NcmParams) =>
  ncmRequest(
    '/api/playlist/highquality/list',
    { cat: q.cat || '全部', limit: q.limit || 50, lasttime: q.before || 0, total: true },
    makeOpts(q, 'weapi')
  );

export const toplist = (q: NcmParams) =>
  ncmRequest('/api/toplist', {}, makeOpts(q));

export const toplist_detail = (q: NcmParams) =>
  ncmRequest('/api/toplist/detail', {}, makeOpts(q, 'weapi'));

export const user_account = (q: NcmParams) =>
  ncmRequest('/api/nuser/account/get', {}, makeOpts(q, 'weapi'));

export const user_cloud = (q: NcmParams) =>
  ncmRequest('/api/v1/cloud/get', { limit: q.limit || 30, offset: q.offset || 0 }, makeOpts(q, 'weapi'));

export const user_playlist = (q: NcmParams) =>
  ncmRequest(
    '/api/user/playlist',
    { uid: q.uid, limit: q.limit || 30, offset: q.offset || 0, includeVideo: true },
    makeOpts(q, 'weapi')
  );

export const vip_info = (q: NcmParams) =>
  ncmRequest('/api/music-vip-membership/front/vip/info', { userId: q.uid || '' }, makeOpts(q, 'weapi'));

export const vip_info_v2 = (q: NcmParams) =>
  ncmRequest('/api/music-vip-membership/client/vip/info', { userId: q.uid || '' }, makeOpts(q, 'weapi'));
