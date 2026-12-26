import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptEapi } from '@main/providers/netease/netease-eapi';
import type { CredentialStore, ProviderCredentialPayload } from '@main/storage/credential-store';
import { ProviderError } from '@main/providers/provider.interface';

const ncmMocks = vi.hoisted(() => ({
  user_account: vi.fn(),
  vip_info: vi.fn(),
  vip_info_v2: vi.fn(),
  login_qr_key: vi.fn(),
  login_qr_create: vi.fn(),
  login_qr_check: vi.fn(),
  register_anonimous: vi.fn(),
  song_detail: vi.fn(),
  playlist_detail: vi.fn(),
  song_url_v1: vi.fn(),
  song_url: vi.fn(),
  likelist: vi.fn(),
  like: vi.fn(),
  playlist_tracks: vi.fn(),
  user_playlist: vi.fn(),
  playlist_create: vi.fn(),
  playlist_name_update: vi.fn(),
  playlist_delete: vi.fn(),
  playlist_subscribe: vi.fn(),
  recommend_songs: vi.fn(),
  recommend_resource: vi.fn(),
  personalized: vi.fn(),
  personalized_newsong: vi.fn(),
  top_playlist: vi.fn(),
  top_playlist_highquality: vi.fn(),
  cloudsearch: vi.fn(),
  search_suggest: vi.fn(),
  search_hot_detail: vi.fn(),
  search_hot: vi.fn(),
  artist_detail: vi.fn(),
  artists: vi.fn(),
  artist_top_song: vi.fn(),
  artist_album: vi.fn(),
  album: vi.fn(),
  toplist_detail: vi.fn(),
  toplist: vi.fn(),
  personal_fm: vi.fn(),
  fm_trash: vi.fn(),
  user_cloud: vi.fn(),
  record_recent_song: vi.fn(),
  scrobble: vi.fn(),
  lyric: vi.fn(),
  lyric_new: vi.fn(),
  setNeteaseApiFetch: vi.fn()
}));

vi.mock('@main/providers/netease/netease-api', () => ncmMocks);

import { NeteaseProvider, resolveNeteaseVipLabel, sanitizeNeteaseCookie } from '@main/providers/netease/netease-provider';
import { ProviderRegistry } from '@main/providers/registry';

function createCredentialStore(initialCookie = 'MUSIC_U=mock'): CredentialStore {
  let cookie = initialCookie;
  let payload: ProviderCredentialPayload | undefined;
  return {
    getCookie: () => cookie,
    getCredentialPayload: () => payload,
    setCredentialPayload: (_provider: string, value: ProviderCredentialPayload) => {
      payload = value;
      cookie = value.cookie ?? '';
      return { persistence: 'persisted' };
    },
    setCookie: (_provider: string, nextCookie: string) => {
      cookie = nextCookie;
    },
    clearCookie: () => {
      cookie = '';
    }
  } as unknown as CredentialStore;
}

describe('NeteaseProvider', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetAllMocks();
    ncmMocks.register_anonimous.mockResolvedValue({ status: 200, body: { cookie: '' } });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('resolveShare shortlink hardening', () => {
    it('拒绝非白名单域名或非法协议的短链并抛出 INVALID_SHARE_URL', async () => {
      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy as unknown as typeof fetch;
      const provider = new NeteaseProvider(createCredentialStore());

      await expect(provider.resolveShare('shortlink', 'https://evil.example.com/song?id=1')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'INVALID_SHARE_URL',
        provider: 'netease'
      });
      await expect(provider.resolveShare('shortlink', 'file:///etc/passwd')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'INVALID_SHARE_URL',
        provider: 'netease'
      });
      await expect(provider.resolveShare('shortlink', 'not-a-valid-url')).rejects.toBeInstanceOf(ProviderError);
      await expect(provider.resolveShare('shortlink', 'https://163cn.tv:8443/abc123')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'INVALID_SHARE_URL',
        provider: 'netease'
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('逐跳 manual 重定向校验防 SSRF、自动升级 http 短链并取消响应体流', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      const cancelSpy = vi.fn().mockResolvedValue(undefined);

      // 拦截恶意中间跳转（未发出第二跳请求即拒绝）
      const ssrfFetch = vi.fn().mockResolvedValueOnce({
        status: 302,
        headers: new Headers({ location: 'http://127.0.0.1:9999/secret' }),
        body: { cancel: cancelSpy }
      });
      globalThis.fetch = ssrfFetch as unknown as typeof fetch;
      await expect(provider.resolveShare('shortlink', 'http://163cn.tv/evil')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'INVALID_SHARE_URL',
        provider: 'netease'
      });
      expect(ssrfFetch).toHaveBeenCalledTimes(1);
      expect(ssrfFetch).toHaveBeenCalledWith(
        'https://163cn.tv/evil',
        expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) })
      );
      expect(cancelSpy).toHaveBeenCalledTimes(1);

      // 超过 5 跳重定向直接拒绝
      const loopFetch = vi.fn().mockResolvedValue({
        status: 302,
        headers: new Headers({ location: 'https://163cn.tv/loop' }),
        body: { cancel: vi.fn().mockResolvedValue(undefined) }
      });
      globalThis.fetch = loopFetch as unknown as typeof fetch;
      await expect(provider.resolveShare('shortlink', 'https://163cn.tv/loop')).rejects.toMatchObject({
        code: 'INVALID_SHARE_URL'
      });
      expect(loopFetch).toHaveBeenCalledTimes(5);
    });

    it('将短链请求的超时或网络异常包装为 NETWORK_ERROR，并在正常响应时解析歌曲并合并 privileges', async () => {
      const provider = new NeteaseProvider(createCredentialStore());

      globalThis.fetch = vi.fn().mockRejectedValue(new DOMException('The operation was aborted', 'TimeoutError')) as unknown as typeof fetch;
      await expect(provider.resolveShare('shortlink', 'https://163cn.tv/abc123')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'NETWORK_ERROR',
        provider: 'netease'
      });

      const cancelOk = vi.fn().mockResolvedValue(undefined);
      const fetchOk = vi.fn().mockResolvedValue({
        status: 302,
        headers: new Headers({ location: 'https://y.music.163.com/m/song?userid=999&id=186016' }),
        body: { cancel: cancelOk }
      });
      globalThis.fetch = fetchOk as unknown as typeof fetch;
      ncmMocks.song_detail.mockResolvedValue({
        status: 200,
        body: {
          songs: [
            {
              id: 186016,
              name: '晴天',
              ar: [{ name: '周杰伦' }],
              al: { name: '叶惠美', picUrl: 'http://p1.music.126.net/cover.jpg' },
              dt: 269000
            }
          ],
          privileges: [{ id: 186016, st: -200 }]
        }
      });

      const result = await provider.resolveShare('shortlink', 'https://163cn.tv/abc123');
      expect(fetchOk).toHaveBeenCalledWith(
        'https://163cn.tv/abc123',
        expect.objectContaining({
          redirect: 'manual',
          signal: expect.any(AbortSignal)
        })
      );
      expect(cancelOk).toHaveBeenCalledTimes(1);
      expect(ncmMocks.song_detail).toHaveBeenCalledWith(expect.objectContaining({ ids: '186016', timeout: 12_000 }));
      expect(result.track?.uid).toBe('netease:186016');
      expect(result.track?.playable).toBe(false);

      // 分享歌单映射为 isMine: false（避免将他人未收藏歌单误判为自建）
      ncmMocks.playlist_detail.mockResolvedValueOnce({
        status: 200,
        body: {
          playlist: { id: 24381616, name: '他人分享歌单', subscribed: false, trackCount: 20 }
        }
      });
      const sharedPl = await provider.resolveShare('playlist', '24381616');
      expect(sharedPl.playlist?.isMine).toBe(false);
      expect(sharedPl.playlist?.isLiked).toBe(false);
    });
  });

  describe('resolveRawStream', () => {
    it('在 exhigh 无可用链接时回退 standard，并保留 start=0 试听区间', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1
        .mockResolvedValueOnce({ status: 200, body: { data: [{ url: null }] } })
        .mockResolvedValueOnce({
          status: 200,
          body: {
            data: [
              {
                url: 'http://m7.music.126.net/demo.mp3',
                br: 128000,
                freeTrialInfo: { start: 0, end: 30 }
              }
            ]
          }
        });

      const stream = await provider.resolveRawStream('186016');
      expect(ncmMocks.song_url_v1).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ id: '186016', level: 'exhigh', crypto: 'weapi' })
      );
      expect(ncmMocks.song_url_v1).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ id: '186016', level: 'standard', crypto: 'weapi' })
      );
      expect(stream).toEqual({
        url: 'http://m7.music.126.net/demo.mp3',
        headers: { Referer: 'https://music.163.com/' },
        isPreviewOnly: true,
        previewStartMs: 0,
        previewEndMs: 30_000,
        bitrate: 128000
      });
    });

    it('当 song_url_v1 抛出 xeapi 或网络错误时自动回退到 song_url 并保留上游 http 协议且过滤内网目标', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=abc; Max-Age=2147483647; Path=/; __csrf=xyz; HTTPOnly'));
      ncmMocks.song_url_v1.mockRejectedValue(new Error('xeapi public key is missing'));
      ncmMocks.song_url
        .mockResolvedValueOnce({
          status: 200,
          body: { code: 200, data: [{ url: 'http://127.0.0.1/evil.mp3', br: 320000 }] }
        })
        .mockResolvedValueOnce({
          status: 200,
          body: {
            code: 200,
            data: [
              {
                url: 'http://123.125.1.1/m802.music.126.net/fallback.mp3',
                br: 128000,
                freeTrialInfo: null
              }
            ]
          }
        });

      const stream = await provider.resolveRawStream('347230');
      expect(ncmMocks.song_url).toHaveBeenCalledWith(
        expect.objectContaining({
          id: '347230',
          br: 320000,
          cookie: 'MUSIC_U=abc; __csrf=xyz',
          timeout: 12_000
        })
      );
      expect(stream).toEqual({
        url: 'http://123.125.1.1/m802.music.126.net/fallback.mp3',
        headers: { Referer: 'https://music.163.com/' },
        isPreviewOnly: false,
        previewStartMs: undefined,
        previewEndMs: undefined,
        bitrate: 128000
      });
    });

    it('将 -460 / -462 / 403 / axios 429 映射为 RATE_LIMITED 并立即熔断，不再轰炸后续降级档位', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1.mockRejectedValueOnce({
        status: 400,
        body: { code: -460, message: '检测到您的网络环境存在风险，请稍后再试' }
      });

      await expect(provider.resolveRawStream('347230', 'jymaster')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'RATE_LIMITED',
        provider: 'netease',
        message: expect.stringContaining('检测到您的网络环境存在风险')
      });
      expect(ncmMocks.song_url_v1).toHaveBeenCalledTimes(1);
      expect(ncmMocks.song_url).not.toHaveBeenCalled();

      await expect(provider.resolveRawStream('2')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      expect(ncmMocks.song_url_v1).toHaveBeenCalledOnce();
      // 各种上游响应使用独立会话，避免被上一场景的冷却拦截。
      ncmMocks.song_url_v1.mockRejectedValueOnce({
        status: 502,
        body: { code: 502, msg: 'Request failed with status code 429' }
      });
      await expect(new NeteaseProvider(createCredentialStore()).resolveRawStream('347230')).rejects.toMatchObject({ code: 'RATE_LIMITED' });

      ncmMocks.song_url_v1.mockResolvedValueOnce({ status: 200, body: { code: -462, message: '需要安全验证' } });
      await expect(new NeteaseProvider(createCredentialStore()).resolveRawStream('347230')).rejects.toMatchObject({ code: 'RATE_LIMITED' });

      expect(ncmMocks.song_url_v1).toHaveBeenCalledTimes(3);
    });

    it('经典接口缺失 data 时返回 UNAVAILABLE_TRACK', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1.mockResolvedValue({ status: 200, body: { data: [{ url: null }] } });
      ncmMocks.song_url.mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'sort')"));
      await expect(provider.resolveRawStream('347230', 'standard')).rejects.toMatchObject({
        code: 'UNAVAILABLE_TRACK'
      });
    });
  });

  describe('callApi & getAuthStatus minor behaviors', () => {
    it('noCookie=true 时不注入 cookie，且瞬态网络错误不标记 expired=true', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=secret'));

      ncmMocks.login_qr_check.mockResolvedValueOnce({ status: 200, body: { code: 801 } });
      const pollRes = await provider.pollQrLogin('qr-key');
      expect(pollRes).toEqual({ status: 'waiting' });
      const passedParams = ncmMocks.login_qr_check.mock.calls[0][0] as Record<string, unknown>;
      expect(passedParams).not.toHaveProperty('cookie');

      ncmMocks.user_account.mockRejectedValueOnce(new Error('socket hang up')).mockRejectedValueOnce(new Error('offline'));
      const netErrStatus = await provider.getAuthStatus();
      expect(netErrStatus).toEqual({ provider: 'netease', loggedIn: false, offline: true });

      ncmMocks.user_account.mockResolvedValueOnce({ status: 200, body: { code: 301 } });
      const expiredStatus = await provider.getAuthStatus();
      expect(expiredStatus).toEqual({ provider: 'netease', loggedIn: false, expired: true });
    });

    it('setManualCookie 先校验再持久化、清洗 Cookie: 前缀/CRLF，且 startQrLogin/pollQrLogin 严格防御异常', async () => {
      const store = createCredentialStore('MUSIC_U=healthy_token');
      const provider = new NeteaseProvider(store);

      expect(sanitizeNeteaseCookie('Cookie: MUSIC_U=abc\r\n__csrf=xyz; Path=/; HttpOnly')).toBe(
        'MUSIC_U=abc; __csrf=xyz'
      );

      // 先建立健康会话并缓存 cachedUid
      ncmMocks.user_account.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, profile: { userId: 7, nickname: '原健康用户' } }
      });
      expect((await provider.getAuthStatus()).loggedIn).toBe(true);

      // 缺少 MUSIC_U 直接拒绝，不覆盖既有凭证
      await expect(provider.setManualCookie('__csrf=only')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      expect(store.getCookie('netease')).toBe('MUSIC_U=healthy_token');

      // 校验失败时抛 AUTH_REQUIRED（避免误触发全局 AUTH_EXPIRED 强退）并保留原健康凭证与 cachedUid
      ncmMocks.user_account.mockResolvedValueOnce({ status: 200, body: { code: 301 } });
      await expect(provider.setManualCookie('Cookie: MUSIC_U=bad_token')).rejects.toMatchObject({
        code: 'AUTH_REQUIRED'
      });
      expect(store.getCookie('netease')).toBe('MUSIC_U=healthy_token');

      ncmMocks.likelist.mockResolvedValueOnce({ status: 200, body: { code: 200, ids: [101] } });
      expect(await provider.getLikedTrackIds()).toEqual(['101']);
      expect(ncmMocks.likelist).toHaveBeenCalledWith(expect.objectContaining({ uid: 7 }));

      // 校验成功后覆盖持久化
      ncmMocks.user_account.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, profile: { userId: 42, nickname: '新用户' } }
      });
      const okStatus = await provider.setManualCookie('Cookie: MUSIC_U=new_ok\n__csrf=c1');
      expect(okStatus.loggedIn).toBe(true);
      expect(store.getCookie('netease')).toBe('MUSIC_U=new_ok; __csrf=c1');

      // startQrLogin 携带 noCookie 不发送旧凭证
      ncmMocks.login_qr_key.mockResolvedValueOnce({ status: 200, body: { data: { unikey: 'k1' } } });
      ncmMocks.login_qr_create.mockResolvedValueOnce({ status: 200, body: { data: { qrimg: 'data:image/png;base64,x' } } });
      await provider.startQrLogin();
      expect(ncmMocks.login_qr_key.mock.calls[0][0]).not.toHaveProperty('cookie');
      expect(ncmMocks.login_qr_create.mock.calls[0][0]).not.toHaveProperty('cookie');

      // pollQrLogin 捕获上游 ReferenceError 并映射为 NETWORK_ERROR，且 803 无有效 MUSIC_U 时抛 AUTH_REQUIRED
      ncmMocks.login_qr_check.mockRejectedValueOnce(new ReferenceError('result is not defined'));
      await expect(provider.pollQrLogin('k1')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });

      ncmMocks.login_qr_check.mockResolvedValueOnce({ status: 200, body: { code: 803, cookie: '__csrf=no_music_u' } });
      await expect(provider.pollQrLogin('k1')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    });

    it('Item 01: propagates credential persistence failure on logout and manual login', async () => {
      const fakeStore = {
        getCookie: () => 'MUSIC_U=saved',
        setCredentialPayload: vi.fn(() => ({ persistence: 'failed', reason: 'disk-error' })),
        clearCookie: vi.fn(() => ({ persistence: 'failed', reason: 'disk-error', logoutMarkerWritten: false }))
      } as unknown as CredentialStore;
      const provider = new NeteaseProvider(fakeStore);
      const logoutStatus = await provider.logout();
      expect(logoutStatus).toMatchObject({
        provider: 'netease',
        loggedIn: false,
        persistence: 'failed',
        persistenceReason: 'disk-error',
        pendingDiskClear: true,
        logoutMarkerWritten: false
      });

      ncmMocks.user_account.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, profile: { userId: 12, nickname: '内存用户' } }
      });
      const loginStatus = await provider.setManualCookie('MUSIC_U=new_mem');
      expect(loginStatus).toMatchObject({
        provider: 'netease',
        loggedIn: true,
        persistence: 'failed',
        persistenceReason: 'disk-error'
      });
    });

    it('Item 02: prevents stale QR poll, manual login, QR refresh, and delayed vip_info from overriding latest auth state', async () => {
      const store = createCredentialStore('');
      const provider = new NeteaseProvider(store);

      // A2: 旧扫码轮询晚于手动登录完成，绝不能覆盖新账号
      let resolveQr!: (v: unknown) => void;
      ncmMocks.login_qr_check.mockImplementationOnce(
        () => new Promise((resolve) => { resolveQr = resolve; })
      );
      ncmMocks.user_account.mockImplementation(async (params: { cookie?: string }) => ({
        status: 200,
        body: {
          code: 200,
          profile: {
            userId: params.cookie?.includes('second') ? 2 : 1,
            nickname: params.cookie?.includes('second') ? '账号2' : '账号1'
          }
        }
      }));
      const pendingQr = provider.pollQrLogin('old-qr');
      const manualRes = await provider.setManualCookie('MUSIC_U=second');
      expect(manualRes.accountId).toBe('2');
      resolveQr({ status: 200, body: { code: 803, cookie: 'MUSIC_U=first' } });
      const qrRes = await pendingQr;
      expect(qrRes.status).toBe('cancelled');
      expect(store.getCookie('netease')).toBe('MUSIC_U=second');

      // A3: 手动登录晚于退出完成，绝不能撤销退出
      let resolveVerify!: (v: unknown) => void;
      ncmMocks.user_account.mockImplementationOnce(
        () => new Promise((resolve) => { resolveVerify = resolve; })
      );
      const pendingManual = provider.setManualCookie('MUSIC_U=pending');
      await provider.logout();
      resolveVerify({ status: 200, body: { code: 200, profile: { userId: 9, nickname: '幽灵账号' } } });
      const lateManual = await pendingManual;
      expect(lateManual.loggedIn).toBe(false);
      expect(lateManual.superseded).toBe(true);
      expect(store.getCookie('netease')).toBe('');

      // 刷新二维码后，旧 key 立即失效
      ncmMocks.login_qr_key
        .mockResolvedValueOnce({ status: 200, body: { data: { unikey: 'qr-v1' } } })
        .mockResolvedValueOnce({ status: 200, body: { data: { unikey: 'qr-v2' } } });
      ncmMocks.login_qr_create
        .mockResolvedValueOnce({ status: 200, body: { data: { qrimg: 'data:image/png;base64,1' } } })
        .mockResolvedValueOnce({ status: 200, body: { data: { qrimg: 'data:image/png;base64,2' } } });
      await provider.startQrLogin();
      await provider.startQrLogin();
      expect(await provider.pollQrLogin('qr-v1')).toEqual({ status: 'cancelled' });
      expect(ncmMocks.login_qr_check).toHaveBeenCalledTimes(1);

      // getAuthStatus 在 vip_info 等待期间被 logout，不得返回旧账号
      ncmMocks.vip_info.mockClear();
      store.setCookie('netease', 'MUSIC_U=vip_user');
      let resolveVip!: (v: unknown) => void;
      ncmMocks.user_account.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, profile: { userId: 88, nickname: 'VIP用户' } }
      });
      ncmMocks.vip_info.mockImplementationOnce(
        () => new Promise((resolve) => { resolveVip = resolve; })
      );
      const statusPromise = provider.getAuthStatus();
      await vi.waitFor(() => expect(ncmMocks.vip_info).toHaveBeenCalledTimes(1));
      await provider.logout();
      resolveVip({ status: 200, body: { data: { associator: { expireTime: Date.now() + 86_400_000 } } } });
      const statusAfterLogout = await statusPromise;
      expect(statusAfterLogout.loggedIn).toBe(false);
      expect(store.getCookie('netease')).toBe('');
    });

    it('删除前的详情迟到，不会覆盖新一轮分页的 ID 快照', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=valid'));
      const detail = (ids: number[]) => ({ body: { playlist: { trackIds: ids.map(id => ({ id })) } } });
      let release!: () => void;
      ncmMocks.playlist_detail.mockReturnValueOnce(new Promise(resolve => {
        release = () => resolve(detail([1, 2, 3]));
      })).mockResolvedValueOnce(detail([2, 3]));
      ncmMocks.song_detail.mockResolvedValue({ body: { songs: [] } });
      ncmMocks.playlist_tracks.mockResolvedValueOnce({ body: { code: 200 } });
      const oldPage = provider.getPlaylistTracks('10', 1, 0);
      await provider.removeTrackFromPlaylist('10', '1');
      await provider.getPlaylistTracks('10', 1, 0);
      release();
      await oldPage;
      await provider.getPlaylistTracks('10', 1, 1);
      expect(ncmMocks.song_detail).toHaveBeenLastCalledWith(expect.objectContaining({ ids: '3' }));
    });

    it('同一轮分页复用歌单 ID，重新打开时刷新', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.playlist_detail.mockResolvedValue({ body: { playlist: { trackIds: [{ id: 11 }, { id: 12 }] } } });
      ncmMocks.song_detail.mockResolvedValue({ body: { songs: [] } });
      await provider.getPlaylistTracks('10', 1, 0);
      await provider.getPlaylistTracks('10', 1, 1);
      expect(ncmMocks.playlist_detail).toHaveBeenCalledTimes(1);
      expect(ncmMocks.song_detail).toHaveBeenLastCalledWith(expect.objectContaining({ ids: '12' }));
      await provider.getPlaylistTracks('10', 1, 0);
      expect(ncmMocks.playlist_detail).toHaveBeenCalledTimes(2);
    });

    it('识别 playlist_tracks 双层包装的 301、支持游客匿名 MUSIC_A、空歌单安全与 ProviderRegistry 非法 ID 防护', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=tok'));
      ncmMocks.playlist_tracks.mockResolvedValueOnce({
        status: 200,
        body: { status: 200, body: { code: 301 } }
      });
      await expect(provider.addTrackToPlaylist('10', '20')).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });

      // 空歌单不触发 song_detail
      ncmMocks.playlist_detail.mockResolvedValueOnce({
        status: 200,
        body: { playlist: { id: 10, trackIds: [] } }
      });
      expect(await provider.getPlaylistTracks('10')).toEqual([]);
      expect(ncmMocks.song_detail).not.toHaveBeenCalled();

      // 游客模式懒加载 register_anonimous 并注入 MUSIC_A
      const guestProvider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.register_anonimous.mockResolvedValueOnce({
        status: 200,
        body: { cookie: 'MUSIC_A=anon_guest_token; Path=/' }
      });
      ncmMocks.song_detail.mockResolvedValueOnce({
        status: 200,
        body: { songs: [{ id: 1, name: '歌', ar: [], al: {}, dt: 1000 }] }
      });
      await guestProvider.resolveShare('track', '1');
      expect(ncmMocks.song_detail).toHaveBeenCalledWith(
        expect.objectContaining({ cookie: 'MUSIC_A=anon_guest_token' })
      );

      // ProviderRegistry 使用 Map 防护非法平台 ID 与原型属性
      const registry = new ProviderRegistry(provider);
      expect(() => registry.get('qishui' as unknown as 'netease')).toThrow(ProviderError);
      expect(() => registry.get('constructor' as unknown as 'netease')).toThrow(ProviderError);
    });
  });

  describe('quality, like, and playlist collection', () => {
    it('按指定 lossless 音质优先请求并在不可用时逐级回退', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1
        .mockResolvedValueOnce({ status: 200, body: { data: [{ url: null }] } })
        .mockResolvedValueOnce({
          status: 200,
          body: { data: [{ url: 'https://m8.music.126.net/hq.mp3', br: 320000 }] }
        });

      const stream = await provider.resolveRawStream('999', 'lossless');
      expect(ncmMocks.song_url_v1).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ id: '999', level: 'lossless', crypto: 'weapi' })
      );
      expect(ncmMocks.song_url_v1).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ id: '999', level: 'exhigh', crypto: 'weapi' })
      );
      expect(stream.bitrate).toBe(320000);
    });

    it('支持超清母带 jymaster 与沉浸环绕声 sky（携带 immerseType）并透传实际返回 level', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1
        .mockResolvedValueOnce({ status: 200, body: { data: [{ url: null }] } })
        .mockResolvedValueOnce({
          status: 200,
          body: { data: [{ url: 'https://m8.music.126.net/hires.flac', br: 1750000, level: 'hires' }] }
        });

      const masterStream = await provider.resolveRawStream('888', 'jymaster');
      expect(ncmMocks.song_url_v1).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ id: '888', level: 'jymaster', crypto: 'weapi' })
      );
      expect(ncmMocks.song_url_v1).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ id: '888', level: 'hires', crypto: 'weapi' })
      );
      expect(masterStream.quality).toBe('hires');

      ncmMocks.song_url_v1.mockResolvedValueOnce({
        status: 200,
        body: { data: [{ url: 'https://m8.music.126.net/sky.flac', br: 999000, level: 'sky' }] }
      });
      const skyStream = await provider.resolveRawStream('888', 'sky');
      expect(ncmMocks.song_url_v1).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ id: '888', level: 'sky', immerseType: 'c51', crypto: 'weapi' })
      );
      expect(skyStream.quality).toBe('sky');
    });

    it('toggleLikeTrack 正确以字符串布尔传参并支持收藏歌曲到歌单', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=token'));
      ncmMocks.like.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      ncmMocks.like.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { body: { code: 200 } } });

      expect(await provider.toggleLikeTrack('123', true)).toBe(true);
      expect(ncmMocks.like).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ id: '123', like: 'true' })
      );
      expect(await provider.toggleLikeTrack('123', false)).toBe(false);
      expect(ncmMocks.like).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ id: '123', like: 'false' })
      );

      expect(await provider.addTrackToPlaylist('pl-1', '123')).toBe(true);
      expect(ncmMocks.playlist_tracks).toHaveBeenCalledWith(
        expect.objectContaining({ op: 'add', pid: 'pl-1', tracks: '123' })
      );
    });

    it('vivid 档位跳过浏览器无法解码的 av3a/vivid 流并回退至可播高品音源', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1.mockResolvedValueOnce({
        status: 200,
        body: {
          data: [
            {
              url: 'https://m8.music.126.net/jyeffect.flac',
              type: 'flac',
              encodeType: 'flac',
              br: 1411000,
              level: 'jyeffect'
            }
          ]
        }
      });

      const stream = await provider.resolveRawStream('411921901', 'vivid');
      expect(ncmMocks.song_url_v1).toHaveBeenCalledTimes(1);
      expect(ncmMocks.song_url_v1).toHaveBeenCalledWith(
        expect.objectContaining({ id: '411921901', level: 'jyeffect', crypto: 'weapi' })
      );
      expect(stream.quality).toBe('jyeffect');
      expect(stream.url).toBe('https://m8.music.126.net/jyeffect.flac');
    });

    it('过滤返回中不受 Chromium 支持的编码格式（av3a / ec-3 / ac3 / alac）并自动降级', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1
        .mockResolvedValueOnce({
          status: 200,
          body: {
            data: [
              {
                url: 'https://m8.music.126.net/spatial.mp4',
                type: 'mp4',
                encodeType: 'av3a',
                br: 1200000,
                level: 'sky'
              }
            ]
          }
        })
        .mockResolvedValueOnce({
          status: 200,
          body: {
            data: [
              {
                url: 'https://m8.music.126.net/dolby.m4a',
                type: 'm4a',
                encodeType: 'ec-3',
                br: 768000,
                level: 'jyeffect'
              }
            ]
          }
        })
        .mockResolvedValueOnce({
          status: 200,
          body: {
            data: [
              {
                url: 'https://m8.music.126.net/sq.flac',
                type: 'flac',
                encodeType: 'flac',
                br: 921000,
                level: 'lossless'
              }
            ]
          }
        });

      const stream = await provider.resolveRawStream('411921901', 'sky');
      expect(stream.quality).toBe('lossless');
      expect(stream.url).toBe('https://m8.music.126.net/sq.flac');
    });
  });

  describe('getHomeDiscover', () => {
    it('已登录时优先拉取网易云每日推荐歌曲与推荐歌单并去重补齐', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=token'));
      ncmMocks.recommend_songs.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          data: {
            dailySongs: [
              {
                id: 101,
                name: '日推歌曲一',
                ar: [{ name: '歌手A' }],
                al: { name: '专辑A', picUrl: 'http://p1.music.126.net/a.jpg' },
                dt: 210000
              }
            ]
          }
        }
      });
      ncmMocks.recommend_resource.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          recommend: [
            { id: 1001, name: '专属推荐歌单', picUrl: 'http://p1.music.126.net/p1.jpg', playcount: 120000 }
          ]
        }
      });
      ncmMocks.personalized.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: [
            { id: 1001, name: '专属推荐歌单(重复)', picUrl: 'http://p1.music.126.net/p1.jpg', playCount: 120000 },
            { id: 1002, name: '公开推荐歌单', picUrl: 'http://p1.music.126.net/p2.jpg', playCount: 88000 }
          ]
        }
      });
      ncmMocks.top_playlist.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          playlists: [
            { id: 2001, name: '精选好歌单', coverImgUrl: 'http://p1.music.126.net/c1.jpg', playCount: 540000 }
          ]
        }
      });

      const discover = await provider.getHomeDiscover();
      expect(discover.dailyIsPersonalized).toBe(true);
      expect(discover.dailyTracks).toHaveLength(1);
      expect(discover.dailyTracks[0].uid).toBe('netease:101');
      expect(discover.recommendPlaylists.map((p) => p.id)).toEqual(['1001', '1002']);
      expect(discover.curatedPlaylists.map((p) => p.id)).toEqual(['2001']);
    });

    it('未登录时自动走公开新歌推荐、推荐歌单与精选歌单兜底', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.personalized_newsong.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: [
            {
              id: 301,
              name: '新歌一',
              picUrl: 'http://p1.music.126.net/n1.jpg',
              song: { id: 301, name: '新歌一', artists: [{ name: '歌手B' }], album: { name: '新专' }, duration: 190000 }
            }
          ]
        }
      });
      ncmMocks.personalized.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, result: [{ id: 401, name: '游客推荐', picUrl: 'http://p1.music.126.net/g1.jpg' }] }
      });
      ncmMocks.top_playlist.mockRejectedValueOnce(new Error('network error'));
      ncmMocks.top_playlist_highquality.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, playlists: [{ id: 501, name: '精品兜底歌单', coverImgUrl: 'http://p1.music.126.net/h1.jpg' }] }
      });

      const discover = await provider.getHomeDiscover();
      expect(ncmMocks.recommend_songs).not.toHaveBeenCalled();
      expect(discover.dailyIsPersonalized).toBe(false);
      expect(discover.dailyTracks[0].uid).toBe('netease:301');
      expect(discover.recommendPlaylists[0].id).toBe('401');
      expect(discover.curatedPlaylists[0].id).toBe('501');
    });

    it('已登录态下 recommend_songs 返回 301 时上抛 AUTH_EXPIRED 而非静默吞掉', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=expired_tok'));
      ncmMocks.recommend_songs.mockResolvedValueOnce({ status: 200, body: { code: 301 } });
      ncmMocks.recommend_resource.mockResolvedValueOnce({ status: 200, body: { code: 200, recommend: [] } });
      ncmMocks.personalized.mockResolvedValueOnce({ status: 200, body: { code: 200, result: [] } });
      ncmMocks.top_playlist.mockResolvedValueOnce({ status: 200, body: { code: 200, playlists: [] } });

      await expect(provider.getHomeDiscover()).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'AUTH_EXPIRED',
        provider: 'netease'
      });
    });


    it('退出后迟到的 301 不再触发账号过期通知', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.user_playlist.mockResolvedValueOnce({ status: 200, body: { code: 301 } });
      ncmMocks.user_account.mockResolvedValueOnce({ status: 200, body: { code: 200, profile: { userId: 123 } } });
      await provider.getAuthStatus();
      const pending = provider.getUserPlaylists();
      await provider.logout();
      await expect(pending).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    });

    it('失效后的首页重试使用公开推荐', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.recommend_songs.mockResolvedValueOnce({ status: 200, body: { code: 301 } });
      await expect(provider.getHomeDiscover()).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      await expect(provider.getHomeDiscover()).resolves.toMatchObject({ dailyIsPersonalized: false });
      expect(ncmMocks.recommend_songs).toHaveBeenCalledTimes(1);
      ncmMocks.recommend_songs.mockReset();
    });

    it('通过 vip_info 准确识别黑胶 SVIP，过期或无 redplus 时回退 VIP', async () => {
      const now = 2_000_000_000_000;
      expect(
        resolveNeteaseVipLabel(
          { vipType: 11 },
          { userId: 1 },
          { data: { redplus: { vipCode: 220, expireTime: now + 86_400_000 }, associator: { vipCode: 100, expireTime: now + 86_400_000 } } },
          now
        )
      ).toBe('SVIP');

      expect(
        resolveNeteaseVipLabel(
          { vipType: 11 },
          { userId: 1 },
          { data: { redplus: { vipCode: 0, expireTime: now - 1000 }, associator: { vipCode: 100, expireTime: now + 86_400_000 } } },
          now
        )
      ).toBe('VIP');

      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=svip_tok'));
      ncmMocks.user_account.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, account: { vipType: 11 }, profile: { userId: 9527, nickname: 'bu_luu' } }
      });
      ncmMocks.vip_info.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, data: { redplus: { vipCode: 220, expireTime: Date.now() + 86_400_000 } } }
      });

      const status = await provider.getAuthStatus();
      expect(status).toMatchObject({
        provider: 'netease',
        loggedIn: true,
        nickname: 'bu_luu',
        vipLabel: 'SVIP'
      });
    });
  });

  describe('searchComposite, getSearchSuggestions, and getHotSearches', () => {
    it('searchComposite 支持单曲/歌单/专辑/歌手 4 分类映射并精确计算 total 与 hasMore', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));

      // 单曲 type=1，还有下一页
      ncmMocks.cloudsearch.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: {
            songCount: 45,
            songs: [
              {
                id: 186016,
                name: '晴天',
                ar: [{ id: 6452, name: '周杰伦' }],
                al: { id: 18907, name: '叶惠美', picUrl: 'http://p1.music.126.net/a.jpg' },
                dt: 269000
              }
            ]
          }
        }
      });
      const songPage = await provider.searchComposite('周杰伦', 'song', 30, 0);
      expect(ncmMocks.cloudsearch).toHaveBeenLastCalledWith(
        expect.objectContaining({ keywords: '周杰伦', type: 1, limit: 30, offset: 0 })
      );
      expect(songPage.type).toBe('song');
      expect(songPage.tracks).toHaveLength(1);
      expect(songPage.tracks[0].artistIds).toEqual(['6452']);
      expect(songPage.tracks[0].albumId).toBe('18907');
      expect(songPage.total).toBe(45);
      expect(songPage.hasMore).toBe(true);

      // 歌单 type=1000，最后一页 hasMore=false
      ncmMocks.cloudsearch.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: {
            playlistCount: 31,
            playlists: [
              {
                id: 5001,
                name: '周杰伦精选集',
                coverImgUrl: 'http://p1.music.126.net/pl.jpg',
                trackCount: 50,
                playCount: 99000
              }
            ]
          }
        }
      });
      const plPage = await provider.searchComposite('周杰伦', 'playlist', 30, 30);
      expect(ncmMocks.cloudsearch).toHaveBeenLastCalledWith(
        expect.objectContaining({ keywords: '周杰伦', type: 1000, limit: 30, offset: 30 })
      );
      expect(plPage.playlists).toHaveLength(1);
      expect(plPage.playlists[0].isLiked).toBe(false);
      expect(plPage.total).toBe(31);
      expect(plPage.hasMore).toBe(false);

      // 专辑 type=10
      ncmMocks.cloudsearch.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: {
            albumCount: 2,
            albums: [
              {
                id: 18907,
                name: '叶惠美',
                artist: { id: 6452, name: '周杰伦' },
                picUrl: 'http://p1.music.126.net/al.jpg',
                publishTime: 1059580800000,
                size: 11
              }
            ]
          }
        }
      });
      const albumPage = await provider.searchComposite('叶惠美', 'album', 1, 0);
      expect(ncmMocks.cloudsearch).toHaveBeenLastCalledWith(
        expect.objectContaining({ keywords: '叶惠美', type: 10, limit: 1, offset: 0 })
      );
      expect(albumPage.albums[0]).toMatchObject({ id: '18907', name: '叶惠美', artistId: '6452' });
      expect(albumPage.hasMore).toBe(true);

      // 歌手 type=100，空列表时即便 total > 0 也应返回 hasMore=false
      ncmMocks.cloudsearch.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: {
            artistCount: 5,
            artists: []
          }
        }
      });
      const emptyArtistPage = await provider.searchComposite('周杰伦', 'artist', 30, 0);
      expect(ncmMocks.cloudsearch).toHaveBeenLastCalledWith(
        expect.objectContaining({ keywords: '周杰伦', type: 100, limit: 30, offset: 0 })
      );
      expect(emptyArtistPage.artists).toEqual([]);
      expect(emptyArtistPage.hasMore).toBe(false);

      // 空白关键词直接返回空结果，不发起请求
      const callCountBefore = ncmMocks.cloudsearch.mock.calls.length;
      const blankRes = await provider.searchComposite('   ', 'song', 30, 0);
      expect(ncmMocks.cloudsearch).toHaveBeenCalledTimes(callCountBefore);
      expect(blankRes).toEqual({
        type: 'song',
        tracks: [],
        playlists: [],
        albums: [],
        artists: [],
        total: 0,
        hasMore: false
      });
    });

    it('getSearchSuggestions 提取多分类建议并去重汇总 keywords', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.search_suggest.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: {
            songs: [{ id: 186016, name: '晴天', artists: [{ name: '周杰伦' }] }],
            artists: [{ id: 6452, name: '周杰伦' }],
            albums: [{ id: 18907, name: '叶惠美', artist: { name: '周杰伦' } }],
            playlists: [{ id: 5001, name: '周杰伦精选' }]
          }
        }
      });

      const suggest = await provider.getSearchSuggestions('周杰伦');
      expect(ncmMocks.search_suggest).toHaveBeenCalledWith(expect.objectContaining({ keywords: '周杰伦' }));
      expect(suggest.songs).toEqual([{ id: '186016', name: '晴天', artist: '周杰伦' }]);
      expect(suggest.artists).toEqual([{ id: '6452', name: '周杰伦' }]);
      expect(suggest.albums).toEqual([{ id: '18907', name: '叶惠美', artist: '周杰伦' }]);
      expect(suggest.playlists).toEqual([{ id: '5001', name: '周杰伦精选' }]);
      expect(suggest.keywords).toEqual(['周杰伦', '晴天', '叶惠美', '周杰伦精选']);
    });

    it('getHotSearches 优先调用 search_hot_detail，失败时自动兜底 search_hot', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.search_hot_detail.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          data: [
            { searchWord: '周杰伦', score: 987654, content: '青春回忆', iconType: 1 },
            { searchWord: '晴天', score: 654321, content: '', iconType: 0 }
          ]
        }
      });

      const hotDetail = await provider.getHotSearches();
      expect(hotDetail).toEqual([
        { searchWord: '周杰伦', score: 987654, content: '青春回忆', iconType: 1 },
        { searchWord: '晴天', score: 654321, iconType: 0 }
      ]);

      ncmMocks.search_hot_detail.mockRejectedValueOnce(new Error('detail unavailable'));
      ncmMocks.search_hot.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          result: {
            hots: [
              { first: '稻香', second: 50000, iconType: 1 },
              { first: '七里香', second: 40000 }
            ]
          }
        }
      });

      const fallbackHot = await provider.getHotSearches();
      expect(ncmMocks.search_hot).toHaveBeenCalledTimes(1);
      expect(fallbackHot).toEqual([
        { searchWord: '稻香', score: 50000, iconType: 1 },
        { searchWord: '七里香', score: 40000 }
      ]);
    });
  });

  describe('artist, album, toplist, personal FM, cloud, recent & scrobble', () => {
    it('歌手详情的 301 等待专辑时切换账号，聚合结果不会令新账号过期', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=old'));
      let finish!: () => void;
      ncmMocks.artist_detail.mockResolvedValueOnce({ body: { code: 301 } });
      ncmMocks.artist_top_song.mockResolvedValueOnce({ body: { songs: [] } });
      ncmMocks.artist_album.mockReturnValueOnce(new Promise(resolve => {
        finish = () => resolve({ body: { hotAlbums: [] } });
      }));
      const pending = provider.getArtistDetail('6452');
      await Promise.resolve();
      ncmMocks.user_account.mockResolvedValueOnce({ body: { profile: { userId: 42 } } });
      await provider.setManualCookie('MUSIC_U=new');
      finish();
      await expect(pending).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    });

    it('getArtistDetail 并行请求详情/热门50首/专辑并在 artist_detail 失败时兜底 artists', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.artist_detail.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          data: {
            artist: {
              id: 6452,
              name: '周杰伦',
              cover: 'http://p1.music.126.net/jay.jpg',
              briefDesc: '华语流行歌手',
              albumSize: 15,
              musicSize: 200
            }
          }
        }
      });
      ncmMocks.artist_top_song.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          songs: [{ id: 186016, name: '晴天', ar: [{ id: 6452, name: '周杰伦' }], al: { id: 18907, name: '叶惠美' }, dt: 269000 }]
        }
      });
      ncmMocks.artist_album.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          hotAlbums: [{ id: 18907, name: '叶惠美', artist: { id: 6452, name: '周杰伦' }, picUrl: 'http://p1.music.126.net/al.jpg' }]
        }
      });

      const detail = await provider.getArtistDetail('6452');
      expect(detail.artist.name).toBe('周杰伦');
      expect(detail.artist.avatarUrl).toBe('https://p1.music.126.net/jay.jpg?param=400y400');
      expect(detail.briefDesc).toBe('华语流行歌手');
      expect(detail.hotTracks).toHaveLength(1);
      expect(detail.albums).toHaveLength(1);
      expect(ncmMocks.artist_album).toHaveBeenCalledWith(expect.objectContaining({ id: '6452', limit: 30 }));

      // 兜底 artists
      ncmMocks.artist_detail.mockRejectedValueOnce(new Error('detail fail'));
      ncmMocks.artist_top_song.mockResolvedValueOnce({ status: 200, body: { code: 200, songs: [] } });
      ncmMocks.artist_album.mockResolvedValueOnce({ status: 200, body: { code: 200, hotAlbums: [] } });
      ncmMocks.artists.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          artist: { id: 6452, name: '周杰伦', picUrl: 'http://p1.music.126.net/jay2.jpg', briefDesc: '兜底简介' },
          hotSongs: [{ id: 100, name: '稻香', ar: [{ id: 6452, name: '周杰伦' }], al: { id: 10, name: '魔杰座' }, dt: 220000 }]
        }
      });

      const fallbackDetail = await provider.getArtistDetail('6452');
      expect(fallbackDetail.briefDesc).toBe('兜底简介');
      expect(fallbackDetail.hotTracks.map((t) => t.id)).toEqual(['100']);
    });

    it('getAlbumDetail 映射专辑元信息、简介与曲目，专辑不存在时抛 UNAVAILABLE_TRACK', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.album.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          album: {
            id: 18907,
            name: '叶惠美',
            description: '2003年经典专辑',
            artist: { id: 6452, name: '周杰伦' },
            picUrl: 'http://p1.music.126.net/al.jpg',
            publishTime: 1059580800000,
            size: 11
          },
          songs: [
            { id: 186016, name: '晴天', ar: [{ id: 6452, name: '周杰伦' }], al: { id: 18907, name: '叶惠美' }, dt: 269000 }
          ]
        }
      });

      const albumDetail = await provider.getAlbumDetail('18907');
      expect(albumDetail.album.name).toBe('叶惠美');
      expect(albumDetail.description).toBe('2003年经典专辑');
      expect(albumDetail.tracks).toHaveLength(1);

      ncmMocks.album.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      await expect(provider.getAlbumDetail('999')).rejects.toMatchObject({ code: 'UNAVAILABLE_TRACK' });
    });

    it('getToplists 优先调用 toplist_detail 并提取前 3 首预览，失败时降级 toplist', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.toplist_detail.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          list: [
            {
              id: 19723756,
              name: '飙升榜',
              coverImgUrl: 'http://p1.music.126.net/top1.jpg',
              updateFrequency: '每天更新',
              tracks: [
                { first: '歌1', second: '歌手1' },
                { first: '歌2', second: '歌手2' },
                { first: '歌3', second: '歌手3' },
                { first: '歌4', second: '歌手4' }
              ]
            }
          ]
        }
      });

      const toplists = await provider.getToplists();
      expect(toplists).toHaveLength(1);
      expect(toplists[0].updateFrequency).toBe('每天更新');
      expect(toplists[0].previewTracks).toHaveLength(3);
      expect(toplists[0].playlist.isMine).toBe(false);

      ncmMocks.toplist_detail.mockRejectedValueOnce(new Error('detail fail'));
      ncmMocks.toplist.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          list: [{ id: 3778678, name: '热歌榜', coverImgUrl: 'http://p1.music.126.net/top2.jpg' }]
        }
      });

      const fallback = await provider.getToplists();
      expect(fallback[0].playlist.name).toBe('热歌榜');
      expect(fallback[0].previewTracks).toEqual([]);
    });

    it('云盘偏移和剩余页数使用原始记录数，过滤无效歌曲不截断下一页', async () => {
      ncmMocks.user_cloud.mockResolvedValueOnce({ body: { data: [null, {}], count: 5 } });
      const provider = new NeteaseProvider(createCredentialStore());
      await expect(provider.getUserCloud(2, 2)).resolves.toMatchObject({
        nextOffset: 4, tracks: [], hasMore: true
      });
    });

    it('getPersonalFm / trashPersonalFm / getUserCloud / getRecentPlayed 校验登录态并映射数据', async () => {
      const guest = new NeteaseProvider(createCredentialStore(''));
      await expect(guest.getPersonalFm()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      await expect(guest.trashPersonalFm('1')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      await expect(guest.getUserCloud()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      await expect(guest.getRecentPlayed()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      expect(await guest.scrobbleTrack('1', '0', 30)).toBe(false);
      expect(ncmMocks.scrobble).not.toHaveBeenCalled();

      const authed = new NeteaseProvider(createCredentialStore('MUSIC_U=tok'));
      ncmMocks.personal_fm.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          data: [{ id: 501, name: '漫游歌', artists: [{ id: 1, name: '歌手' }], album: { id: 2, name: '专辑' }, duration: 180000 }]
        }
      });
      const fm = await authed.getPersonalFm();
      expect(fm).toHaveLength(1);
      expect(fm[0].id).toBe('501');

      ncmMocks.fm_trash.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      expect(await authed.trashPersonalFm('501')).toBe(true);
      expect(ncmMocks.fm_trash).toHaveBeenCalledWith(expect.objectContaining({ id: '501' }));

      ncmMocks.user_cloud.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          count: 100,
          size: 1024,
          maxSize: 1048576,
          hasMore: true,
          data: [
            {
              songId: 801,
              songName: '云盘兜底名',
              artist: '云盘歌手',
              album: '云盘专辑',
              simpleSong: { id: 801, dt: 200000 }
            }
          ]
        }
      });
      const cloud = await authed.getUserCloud(50, 0);
      expect(cloud.count).toBe(100);
      expect(cloud.sizeBytes).toBe(1024);
      expect(cloud.maxSizeBytes).toBe(1048576);
      expect(cloud.hasMore).toBe(true);
      expect(cloud.tracks[0]).toMatchObject({
        id: '801',
        title: '云盘兜底名',
        artists: ['云盘歌手'],
        album: '云盘专辑'
      });

      ncmMocks.record_recent_song.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          data: {
            list: [
              {
                playTime: 1700000000000,
                data: { id: 901, name: '最近播放', ar: [{ id: 1, name: '歌手' }], al: { id: 2, name: '专辑' }, dt: 210000 }
              }
            ]
          }
        }
      });
      const recent = await authed.getRecentPlayed(100);
      expect(recent).toHaveLength(1);
      expect(recent[0].playedAt).toBe(1700000000000);
      expect(recent[0].track.id).toBe('901');

      ncmMocks.scrobble.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      expect(await authed.scrobbleTrack('901', '123', 45.7)).toBe(true);
      expect(ncmMocks.scrobble).toHaveBeenCalledWith(
        expect.objectContaining({ id: '901', sourceid: '123', time: 45 })
      );

      ncmMocks.scrobble.mockRejectedValueOnce(new Error('network error'));
      expect(await authed.scrobbleTrack('901', '', 10)).toBe(false);
    });
  });

  describe('getLyrics', () => {
    it('优先调用 lyric_new 解析 yrc 逐字歌词并优先配对 ytlrc/yromalrc', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=tok'));
      ncmMocks.lyric_new.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          yrc: { lyric: '[1000,1500](1000,500,0)晴(1500,1000,0)天' },
          ytlrc: { lyric: '[00:01.00]Sunny Day' },
          tlyric: { lyric: '[00:01.00]Legacy Translation' },
          yromalrc: { lyric: '[00:01.00]qing tian' }
        }
      });

      const lines = await provider.getLyrics('186016');
      expect(ncmMocks.lyric_new).toHaveBeenCalledWith(expect.objectContaining({ id: '186016' }));
      expect(ncmMocks.lyric).not.toHaveBeenCalled();
      expect(lines).toEqual([
        {
          timeMs: 1000,
          endMs: 2500,
          text: '晴天',
          words: [
            { startMs: 1000, durationMs: 500, text: '晴' },
            { startMs: 1500, durationMs: 1000, text: '天' }
          ],
          translation: 'Sunny Day',
          romanization: 'qing tian'
        }
      ]);
    });

    it('lyric_new 抛非鉴权异常或返回空歌词时自动回退经典 lyric 接口', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=tok'));

      ncmMocks.lyric_new.mockRejectedValueOnce(new Error('network timeout'));
      ncmMocks.lyric.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          lrc: { lyric: '[00:03.00]回退歌词' },
          tlyric: { lyric: '[00:03.00]Fallback' }
        }
      });
      const fromErr = await provider.getLyrics('101');
      expect(ncmMocks.lyric).toHaveBeenCalledWith(expect.objectContaining({ id: '101' }));
      expect(fromErr).toEqual([{ timeMs: 3000, text: '回退歌词', translation: 'Fallback' }]);

      ncmMocks.lyric_new.mockResolvedValueOnce({ status: 200, body: { code: 200, yrc: { lyric: '' }, lrc: { lyric: '' } } });
      ncmMocks.lyric.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, lrc: { lyric: '[00:04.00]空结果回退' } }
      });
      const fromEmpty = await provider.getLyrics('102');
      expect(fromEmpty).toEqual([{ timeMs: 4000, text: '空结果回退' }]);
    });

    it.each(['', 'MUSIC_U=old'])('切换账号后旧歌词请求的 301 不会注销新账号 (%s)', async (cookie) => {
      const provider = new NeteaseProvider(createCredentialStore(cookie));
      let finish!: () => void;
      ncmMocks.lyric_new.mockReturnValueOnce(new Promise((resolve) => {
        finish = () => resolve({ body: { code: 301 } });
      }));
      const pending = provider.getLyrics('888');
      ncmMocks.user_account.mockResolvedValueOnce({ body: { profile: { userId: 42 } } });
      await provider.setManualCookie('MUSIC_U=new');
      finish();
      await expect(pending).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      expect(ncmMocks.lyric).not.toHaveBeenCalled();
    });

    it('lyric_new 返回 AUTH_EXPIRED 或 RATE_LIMITED 时直接上抛，不吞掉也不回退 lyric', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=expired'));

      ncmMocks.lyric_new.mockResolvedValueOnce({ status: 200, body: { code: 301 } });
      await expect(provider.getLyrics('201')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'AUTH_EXPIRED',
        provider: 'netease'
      });
      expect(ncmMocks.lyric).not.toHaveBeenCalled();

      ncmMocks.lyric_new.mockResolvedValueOnce({ status: 200, body: { code: -460, message: '风控拦截' } });
      await expect(provider.getLyrics('202')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'RATE_LIMITED',
        provider: 'netease'
      });
      expect(ncmMocks.lyric).not.toHaveBeenCalled();
    });

    it('支持歌词 LRU 缓存命中、并发请求去重、nolyric 短路及未登录跳过匿名握手', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));

      // 并发请求同一首曲目仅发起一次上游调用，且未登录时跳过 register_anonimous
      let resolveSlow!: (v: unknown) => void;
      ncmMocks.lyric_new.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSlow = resolve;
        })
      );
      const p1 = provider.getLyrics('301');
      const p2 = provider.getLyrics('301');
      resolveSlow({
        status: 200,
        body: { code: 200, lrc: { lyric: '[00:01.00]缓存歌词' } }
      });
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual([{ timeMs: 1000, text: '缓存歌词' }]);
      expect(r2).toEqual(r1);
      expect(ncmMocks.lyric_new).toHaveBeenCalledTimes(1);
      expect(ncmMocks.register_anonimous).not.toHaveBeenCalled();

      // 再次请求命中缓存，不再请求上游
      const r3 = await provider.getLyrics('301');
      expect(r3).toEqual(r1);
      expect(ncmMocks.lyric_new).toHaveBeenCalledTimes(1);

      // lyric_new 明确返回 nolyric=true 时立即短路，不发起第二次 lyric 回退请求
      ncmMocks.lyric_new.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, nolyric: true, lrc: { lyric: '' } }
      });
      const inst = await provider.getLyrics('302');
      expect(inst).toEqual([]);
      expect(ncmMocks.lyric).not.toHaveBeenCalled();
    });
  });

  describe('Task 8: 歌单全量分页与完整 CRUD', () => {
    it('getUserPlaylists 循环分页拉取 >100 歌单、按 uid 去重保序且仅首条标记 isLiked', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=tok'));
      ncmMocks.user_account.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, profile: { userId: 7788, nickname: 'Tester' } }
      });

      const page1 = Array.from({ length: 100 }, (_, i) => ({
        id: 1000 + i,
        name: `歌单 ${i}`,
        subscribed: i >= 50,
        trackCount: i + 1
      }));
      // 第 2 页包含 1 条与第 1 页重复的 id=1099，外加 19 条新歌单
      const page2 = [
        { id: 1099, name: '歌单 99 重复', subscribed: true, trackCount: 100 },
        ...Array.from({ length: 19 }, (_, i) => ({
          id: 2000 + i,
          name: `二页歌单 ${i}`,
          subscribed: true,
          trackCount: i + 1
        }))
      ];

      ncmMocks.user_playlist
        .mockResolvedValueOnce({ status: 200, body: { code: 200, more: true, playlist: page1 } })
        .mockResolvedValueOnce({ status: 200, body: { code: 200, more: false, playlist: page2 } });

      const playlists = await provider.getUserPlaylists();
      expect(ncmMocks.user_playlist).toHaveBeenCalledTimes(2);
      expect(ncmMocks.user_playlist).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ uid: 7788, limit: 100, offset: 0 })
      );
      expect(ncmMocks.user_playlist).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ uid: 7788, limit: 100, offset: 100 })
      );

      expect(playlists).toHaveLength(119);
      expect(playlists[0].id).toBe('1000');
      expect(playlists[0].isLiked).toBe(true);
      expect(playlists[1].isLiked).toBe(false);
      // 第 2 页首条不因页内索引为 0 被误标 isLiked
      expect(playlists[100].id).toBe('2000');
      expect(playlists[100].isLiked).toBe(false);
      // 重复条目保留先出现版本
      expect(playlists[99].name).toBe('歌单 99');
    });

    it('getUserPlaylists 最多拉取 20 页防止 more=true 死循环', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=tok'));
      ncmMocks.user_account.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, profile: { userId: 7789, nickname: 'HeavyUser' } }
      });

      ncmMocks.user_playlist.mockImplementation(async (params: Record<string, unknown>) => {
        const offset = Number(params.offset ?? 0);
        return {
          status: 200,
          body: {
            code: 200,
            more: true,
            playlist: Array.from({ length: 100 }, (_, i) => ({
              id: offset + i + 1,
              name: `PL ${offset + i + 1}`,
              subscribed: true,
              trackCount: 1
            }))
          }
        };
      });

      const playlists = await provider.getUserPlaylists();
      expect(ncmMocks.user_playlist).toHaveBeenCalledTimes(20);
      expect(playlists).toHaveLength(2000);
    });

    it('歌单 CRUD 与收藏操作在未登录时全部抛出 AUTH_REQUIRED', async () => {
      const guest = new NeteaseProvider(createCredentialStore(''));
      await expect(guest.createPlaylist('新建')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'AUTH_REQUIRED'
      });
      await expect(guest.renamePlaylist('100', '新名')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'AUTH_REQUIRED'
      });
      await expect(guest.deletePlaylist('100')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'AUTH_REQUIRED'
      });
      await expect(guest.removeTrackFromPlaylist('100', '200')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'AUTH_REQUIRED'
      });
      await expect(guest.toggleSubscribePlaylist('100', true)).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'AUTH_REQUIRED'
      });
    });

    it('createPlaylist / renamePlaylist / deletePlaylist / removeTrackFromPlaylist / toggleSubscribePlaylist 校验参数与返回码', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=tok'));

      // createPlaylist (普通 + 隐私)
      ncmMocks.playlist_create.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          id: 55001,
          playlist: { id: 55001, name: '私密歌单', coverImgUrl: 'http://p1.music.126.net/a.jpg', trackCount: 0 }
        }
      });
      const createdPrivate = await provider.createPlaylist('私密歌单', true);
      expect(ncmMocks.playlist_create).toHaveBeenCalledWith(
        expect.objectContaining({ name: '私密歌单', privacy: '10' })
      );
      expect(createdPrivate).toMatchObject({
        uid: 'netease:55001',
        id: '55001',
        name: '私密歌单',
        isMine: true,
        isLiked: false
      });

      ncmMocks.playlist_create.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, id: 55002, playlist: { id: 55002, name: '公开歌单', trackCount: 0 } }
      });
      await provider.createPlaylist('公开歌单', false);
      const secondCallArg = ncmMocks.playlist_create.mock.calls[1][0] as Record<string, unknown>;
      expect(secondCallArg.name).toBe('公开歌单');
      expect(secondCallArg.privacy).toBeUndefined();

      // renamePlaylist
      ncmMocks.playlist_name_update.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      expect(await provider.renamePlaylist('55001', '改名后')).toBe(true);
      expect(ncmMocks.playlist_name_update).toHaveBeenCalledWith(
        expect.objectContaining({ id: '55001', name: '改名后' })
      );
      ncmMocks.playlist_name_update.mockResolvedValueOnce({ status: 200, body: { code: 400, message: '名称非法' } });
      await expect(provider.renamePlaylist('55001', '坏名')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'UNKNOWN_ERROR'
      });

      // deletePlaylist
      ncmMocks.playlist_delete.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      expect(await provider.deletePlaylist('55001')).toBe(true);
      expect(ncmMocks.playlist_delete).toHaveBeenCalledWith(expect.objectContaining({ id: '55001' }));

      // removeTrackFromPlaylist 嵌套 body.body.code 校验
      ncmMocks.playlist_tracks.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, body: { code: 200 } }
      });
      expect(await provider.removeTrackFromPlaylist('55001', '186016')).toBe(true);
      expect(ncmMocks.playlist_tracks).toHaveBeenCalledWith(
        expect.objectContaining({ op: 'del', pid: '55001', tracks: '186016' })
      );

      ncmMocks.playlist_tracks.mockResolvedValueOnce({
        status: 200,
        body: { code: 200, body: { code: 500, message: '无权移出' } }
      });
      await expect(provider.removeTrackFromPlaylist('55001', '186016')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'UNKNOWN_ERROR',
        message: '无权移出'
      });

      // toggleSubscribePlaylist (t: 1 收藏 / t: 2 取消收藏)
      ncmMocks.playlist_subscribe.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      expect(await provider.toggleSubscribePlaylist('88001', true)).toBe(true);
      expect(ncmMocks.playlist_subscribe).toHaveBeenCalledWith(
        expect.objectContaining({ t: 1, id: '88001' })
      );

      ncmMocks.playlist_subscribe.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
      expect(await provider.toggleSubscribePlaylist('88001', false)).toBe(true);
      expect(ncmMocks.playlist_subscribe).toHaveBeenCalledWith(
        expect.objectContaining({ t: 2, id: '88001' })
      );
    });

    it('Item 07: requires explicit business code 200 on all 6 write ops and rejects empty/message/conflicting responses', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=ok'));
      const flatOps = [
        { api: ncmMocks.like, run: () => provider.toggleLikeTrack('1001', true) },
        { api: ncmMocks.playlist_name_update, run: () => provider.renamePlaylist('55001', '新名') },
        { api: ncmMocks.playlist_delete, run: () => provider.deletePlaylist('55001') },
        { api: ncmMocks.playlist_subscribe, run: () => provider.toggleSubscribePlaylist('55001', true) }
      ];
      for (const { api, run } of flatOps) {
        api.mockResolvedValueOnce({ status: 200, body: {} });
        await expect(run()).rejects.toMatchObject({ code: 'WRITE_UNCONFIRMED' });

        api.mockResolvedValueOnce({ status: 200, body: { message: 'not applied' } });
        await expect(run()).rejects.toMatchObject({ code: 'WRITE_UNCONFIRMED' });

        api.mockResolvedValueOnce({ status: 200, body: { code: 200, body: { code: 500, message: 'conflict' } } });
        await expect(run()).rejects.toMatchObject({ code: 'UNKNOWN_ERROR' });

        api.mockResolvedValueOnce({ status: 200, body: { code: 500, message: 'failed' } });
        await expect(run()).rejects.toMatchObject({ code: 'UNKNOWN_ERROR' });

        api.mockResolvedValueOnce({ status: 200, body: { code: 200 } });
        expect(await run()).toBe(true);
      }

      const nestedOps = [
        () => provider.addTrackToPlaylist('55001', '1001'),
        () => provider.removeTrackFromPlaylist('55001', '1001')
      ];
      for (const run of nestedOps) {
        ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: {} });
        await expect(run()).rejects.toMatchObject({ code: 'WRITE_UNCONFIRMED' });

        ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { message: 'not applied' } });
        await expect(run()).rejects.toMatchObject({ code: 'WRITE_UNCONFIRMED' });

        // 外层 200 但内层缺少 code，绝不能回退外层 200
        ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { code: 200, body: { message: 'missing' } } });
        await expect(run()).rejects.toMatchObject({ code: 'WRITE_UNCONFIRMED' });

        // 内外层冲突：外层 500 内层 200
        ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { code: 500, body: { code: 200 } } });
        await expect(run()).rejects.toMatchObject({ code: 'WRITE_UNCONFIRMED' });

        ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { code: 200, body: { code: 400, message: 'bad' } } });
        await expect(run()).rejects.toMatchObject({ code: 'UNKNOWN_ERROR' });

        ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { code: 200, body: { code: 200 } } });
        expect(await run()).toBe(true);
      }
    });

    it('Item 09: distinguishes duplicate track 502 from transport/rate-limit/unknown 502 in playlist_tracks', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=ok'));

      ncmMocks.playlist_tracks.mockResolvedValueOnce({
        status: 200,
        body: { code: 502, message: '歌单内歌曲重复' }
      });
      await expect(provider.addTrackToPlaylist('55001', '1')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });

      ncmMocks.playlist_tracks.mockResolvedValueOnce({
        status: 200,
        body: { code: 502, msg: 'Network Error' }
      });
      await expect(provider.addTrackToPlaylist('55001', '2')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });

      ncmMocks.playlist_tracks.mockResolvedValueOnce({
        status: 200,
        body: { code: 502, msg: 'Request failed with status code 429' }
      });
      await expect(provider.addTrackToPlaylist('55001', '3')).rejects.toMatchObject({ code: 'RATE_LIMITED' });

      ncmMocks.playlist_tracks.mockResolvedValueOnce({
        status: 200,
        body: { code: 502, message: '服务器繁忙' }
      });
      await expect(provider.addTrackToPlaylist('55001', '4')).rejects.toMatchObject({ code: 'UNKNOWN_ERROR' });

      // 无 msg 的空 502 不得误判为重复
      ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { code: 502 } });
      await expect(provider.addTrackToPlaylist('55001', '5')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });

      // removeTrackFromPlaylist 也不得吞掉包装 502 网络错误
      ncmMocks.playlist_tracks.mockResolvedValueOnce({ status: 200, body: { code: 502, msg: 'socket hang up' } });
      await expect(provider.removeTrackFromPlaylist('55001', '6')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    });

    it('Item 19: searchComposite returns raw nextOffset across all 4 non-blank search types', async () => {
      const provider = new NeteaseProvider(createCredentialStore(''));
      ncmMocks.cloudsearch
        .mockResolvedValueOnce({ status: 200, body: { result: { songCount: 61, songs: [{ id: 1, name: 's1', ar: [{ name: 'a' }] }, { id: 2, name: 's2', ar: [{ name: 'a' }] }] } } })
        .mockResolvedValueOnce({ status: 200, body: { result: { playlistCount: 10, playlists: [{ id: 1, name: 'p1', creator: {} }] } } })
        .mockResolvedValueOnce({ status: 200, body: { result: { albumCount: 10, albums: [{ id: 1, name: 'al1', artist: { name: 'a' } }] } } })
        .mockResolvedValueOnce({ status: 200, body: { result: { artistCount: 10, artists: [{ id: 1, name: 'ar1' }] } } });

      expect((await provider.searchComposite('k', 'song', 2, 30)).nextOffset).toBe(32);
      expect((await provider.searchComposite('k', 'playlist', 1, 10)).nextOffset).toBe(11);
      expect((await provider.searchComposite('k', 'album', 1, 5)).nextOffset).toBe(6);
      expect((await provider.searchComposite('k', 'artist', 1, 8)).nextOffset).toBe(9);
    });
  });
});

describe('网易云 PC 取链和离线会话', () => {
  beforeEach(() => vi.resetAllMocks());

  it('使用固定 eapi 测试向量', () => {
    expect(encryptEapi('/api/test', {})).toBe(
      '4DC723619A991588865191FD2F319BAD89A665F3FF2B75B10678911D4E9910E4690E5F68E0095E53773148F1312770C2786A0951D5B32887C8AE362CEF057841F3A83A42DA35956C149F335E924490D4'
    );
  });

  it('取流遇到 429 后切歌仍遵守服务端冷却时间', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '3' } }))
        .mockResolvedValueOnce(Response.json({ data: [{ url: 'https://m7.music.126.net/a.mp3' }] }));
      const provider = new NeteaseProvider(createCredentialStore(), { fetchImpl, enablePcEapi: true });
      await expect(provider.resolveRawStream('1')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      vi.advanceTimersByTime(2999);
      await expect(provider.resolveRawStream('2')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      expect(fetchImpl).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(1);
      await expect(provider.resolveRawStream('2')).resolves.toHaveProperty('url');
    } finally { vi.useRealTimers(); }
  });

  it('匿名注册限流后不重发注册也不继续取流', async () => {
    ncmMocks.register_anonimous.mockRejectedValue({ status: 429 });
    const provider = new NeteaseProvider(createCredentialStore(''));
    for (const id of ['1', '2']) await expect(provider.resolveRawStream(id)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(ncmMocks.register_anonimous).toHaveBeenCalledOnce();
    expect(ncmMocks.song_url_v1).not.toHaveBeenCalled();
  });

  it('SDK 返回限流时读取响应头，到期前禁止取流', async () => {
    vi.useFakeTimers();
    try {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1.mockResolvedValueOnce({ status: 429, headers: { 'retry-after': '2' } })
        .mockResolvedValueOnce({ status: 200, body: { data: [{ url: 'https://m7.music.126.net/a.mp3' }] } });
      await expect(provider.resolveRawStream('1')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      vi.advanceTimersByTime(1999);
      await expect(provider.resolveRawStream('2')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      expect(ncmMocks.song_url_v1).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(1);
      await expect(provider.resolveRawStream('2')).resolves.toHaveProperty('url');
    } finally { vi.useRealTimers(); }
  });

  it('取流超时后不再尝试其他音质或经典接口', async () => {
    vi.useFakeTimers();
    try {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(30001);
        return { body: { data: [] } };
      });
      await expect(provider.resolveRawStream('1', 'lossless')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
      expect(ncmMocks.song_url_v1).toHaveBeenCalledOnce();
      expect(ncmMocks.song_url).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('仅注入传输函数不启用 PC 取流', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = new NeteaseProvider(createCredentialStore(), { fetchImpl });
    ncmMocks.song_url_v1.mockResolvedValueOnce({ body: { data: [{ url: 'https://m7.music.126.net/a.mp3' }] } });
    await provider.resolveRawStream('1');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('优先 PC，异常或缺链接时依次使用 weapi 和经典接口', async () => {
    const url = 'https://m7.music.126.net/test.flac';
    const body = { code: 200, data: [{ url }] };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(body))
      .mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(Response.json({ data: [] }));
    const provider = new NeteaseProvider(createCredentialStore(), { fetchImpl, enablePcEapi: true });
    expect((await provider.resolveRawStream('1', 'sky')).url).toBe(url);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://interfacepc.music.163.com/eapi/song/enhance/player/url/v1');
    expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get('cookie')).toContain('os=pc');
    expect(ncmMocks.song_url_v1).not.toHaveBeenCalled();
    ncmMocks.song_url_v1.mockResolvedValueOnce({ body }).mockResolvedValue({ body: { data: [] } });
    expect((await provider.resolveRawStream('1')).url).toBe(url);
    expect(ncmMocks.song_url).not.toHaveBeenCalled();
    ncmMocks.song_url.mockResolvedValueOnce({ body });
    expect((await provider.resolveRawStream('1')).url).toBe(url);
    expect(ncmMocks.song_url).toHaveBeenCalledOnce();
  });

  it.each([8821, 462, -462])('扫码和 PC 风控 %i 不重试、不透传响应文案', async code => {
    const body = { code, message: 'sensitive' };
    const provider = new NeteaseProvider(createCredentialStore(), { enablePcEapi: true, fetchImpl: async () => Response.json(body) });
    ncmMocks.login_qr_check.mockResolvedValueOnce({ body });
    await expect(provider.pollQrLogin('k')).rejects.toMatchObject({ code: 'RATE_LIMITED', message: '触发安全验证，建议改用 Cookie 登录' });
    await expect(provider.resolveRawStream('1')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(ncmMocks.song_url_v1).not.toHaveBeenCalled();
  });

  it('接受纯 MUSIC_U 并在重启断网重试后恢复资料', async () => {
    const store = createCredentialStore('');
    ncmMocks.user_account.mockResolvedValueOnce({ body: { profile: { userId: 42, nickname: '甲' } } })
      .mockRejectedValue(new Error('offline'));
    await new NeteaseProvider(store).setManualCookie(' 1234567890abcdef ');
    expect(store.getCredentialPayload('netease')).toMatchObject({
      cookie: 'MUSIC_U=1234567890abcdef', accountId: '42', extra: { nickname: '甲', deviceId: expect.any(String) }
    });
    expect(await new NeteaseProvider(store).getAuthStatus()).toMatchObject({
      loggedIn: true, offline: true, nickname: '甲', accountId: '42'
    });
    expect(ncmMocks.user_account).toHaveBeenCalledTimes(3);
  });
});

describe('网易云云盘与歌单', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ncmMocks.user_cloud.mockResolvedValueOnce({ body: { data: [
      { simpleSong: { id: '11' }, privateCloud: { songId: '9007199254740993', songName: '录音', artist: '甲', album: '自制' } },
      { simpleSong: { id: 22 }, songId: '33' }
    ] } });
  });

  it('保留嵌套云盘字符串 ID，云盘无链接时回退主 ID', async () => {
    const provider = new NeteaseProvider(createCredentialStore(), { enablePcEapi: false });
    const { tracks } = await provider.getUserCloud();
    expect(tracks[0]).toMatchObject({
      id: '11', cloudSongId: '9007199254740993', title: '录音', artists: ['甲'], album: '自制'
    });
    const url = 'https://m7.music.126.net/main.mp3';
    ncmMocks.song_url_v1.mockImplementation(({ id }) => ({ body: { data: [{ url: id === '11' ? url : null }] } }));
    ncmMocks.song_url.mockResolvedValue({ body: { data: [] } });
    await expect(provider.resolveRawStream('11', 'standard')).resolves.toMatchObject({ url });
    expect(ncmMocks.song_url_v1.mock.calls.map(([p]) => p.id)).toEqual(['9007199254740993', '11']);
  });

  it('主 ID 无歌词才补查云盘，登出后停止补查', async () => {
    const provider = new NeteaseProvider(createCredentialStore(), { enablePcEapi: false });
    await provider.getUserCloud();
    ncmMocks.lyric_new.mockResolvedValueOnce({ body: { nolyric: true } })
      .mockResolvedValueOnce({ body: { lrc: { lyric: '[00:01.00]云盘歌词' } } });
    expect((await provider.getLyrics('22'))[0]?.text).toBe('云盘歌词');
    expect(ncmMocks.lyric_new.mock.calls.map(([p]) => p.id)).toEqual(['22', '33']);
    await provider.logout();
    expect(await provider.getLyrics('22')).toEqual([]);
  });

  it('分页复用歌单内歌曲，仅补查缺项并按 trackIds 保序', async () => {
    const provider = new NeteaseProvider(createCredentialStore(), { enablePcEapi: false });
    ncmMocks.playlist_detail.mockResolvedValueOnce({ body: { playlist: {
      trackIds: [1, 2, 3, 4].map(id => ({ id })),
      tracks: [{ id: 4, name: '末曲' }, { id: 2, pc: { sn: '录音' } }]
    }, privileges: [{ id: 2, st: -1 }] } });
    ncmMocks.song_detail.mockResolvedValueOnce({ body: { songs: [{ id: 3 }, { id: 1 }] } });
    const page = await provider.getPlaylistTracks('88', 3);
    expect(page.map(t => t.id)).toEqual(['1', '2', '3']);
    expect(page[1]).toMatchObject({ title: '录音', playable: false });
    expect((await provider.getPlaylistTracks('88', 1, 3))[0].title).toBe('末曲');
    expect(ncmMocks.song_detail.mock.calls.map(([p]) => p.ids)).toEqual(['1,3']);
  });
});
