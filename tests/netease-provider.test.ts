import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CredentialStore } from '@main/storage/credential-store';
import { ProviderError } from '@main/providers/provider.interface';

const ncmMocks = vi.hoisted(() => ({
  user_account: vi.fn(),
  login_qr_check: vi.fn(),
  song_detail: vi.fn(),
  playlist_detail: vi.fn(),
  song_url_v1: vi.fn(),
  song_url: vi.fn()
}));

vi.mock('@neteasecloudmusicapienhanced/api', () => ncmMocks);

import { NeteaseProvider } from '@main/providers/netease/netease-provider';

function createCredentialStore(initialCookie = 'MUSIC_U=mock'): CredentialStore {
  let cookie = initialCookie;
  return {
    getCookie: () => cookie,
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
    vi.clearAllMocks();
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
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('将短链请求的超时或网络异常包装为 NETWORK_ERROR，并在正常响应时解析歌曲', async () => {
      const provider = new NeteaseProvider(createCredentialStore());

      globalThis.fetch = vi.fn().mockRejectedValue(new DOMException('The operation was aborted', 'TimeoutError')) as unknown as typeof fetch;
      await expect(provider.resolveShare('shortlink', 'https://163cn.tv/abc123')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'NETWORK_ERROR',
        provider: 'netease'
      });

      const fetchOk = vi.fn().mockResolvedValue({
        url: 'https://y.music.163.com/m/song?userid=999&id=186016'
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
              dt: 269000,
              privilege: { st: 0 }
            }
          ]
        }
      });

      const result = await provider.resolveShare('shortlink', 'https://163cn.tv/abc123');
      expect(fetchOk).toHaveBeenCalledWith(
        'https://163cn.tv/abc123',
        expect.objectContaining({
          redirect: 'follow',
          signal: expect.any(AbortSignal)
        })
      );
      expect(ncmMocks.song_detail).toHaveBeenCalledWith(expect.objectContaining({ ids: '186016' }));
      expect(result.track?.uid).toBe('netease:186016');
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
        url: 'https://m7.music.126.net/demo.mp3',
        headers: { Referer: 'https://music.163.com/' },
        isPreviewOnly: true,
        previewStartMs: 0,
        previewEndMs: 30_000,
        bitrate: 128000
      });
    });

    it('当 song_url_v1 抛出 xeapi 或风控错误时自动回退到 song_url 获取可播流', async () => {
      const provider = new NeteaseProvider(createCredentialStore('MUSIC_U=abc; Max-Age=2147483647; Path=/; __csrf=xyz; HTTPOnly'));
      ncmMocks.song_url_v1.mockRejectedValue(new Error('xeapi public key is missing'));
      ncmMocks.song_url.mockResolvedValueOnce({
        status: 200,
        body: {
          code: 200,
          data: [
            {
              url: 'http://m802.music.126.net/fallback.mp3',
              br: 320000,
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
          cookie: 'MUSIC_U=abc; __csrf=xyz'
        })
      );
      expect(stream).toEqual({
        url: 'https://m802.music.126.net/fallback.mp3',
        headers: { Referer: 'https://music.163.com/' },
        isPreviewOnly: false,
        previewStartMs: undefined,
        previewEndMs: undefined,
        bitrate: 320000
      });
    });

    it('将非 Error 对象的 -460 风控拒绝正确映射为 RATE_LIMITED 并携带真实消息', async () => {
      const provider = new NeteaseProvider(createCredentialStore());
      ncmMocks.song_url_v1.mockRejectedValue({
        status: 400,
        body: { code: -460, message: '检测到您的网络环境存在风险，请稍后再试' }
      });
      ncmMocks.song_url.mockRejectedValue({
        status: 400,
        body: { code: -460, message: '检测到您的网络环境存在风险，请稍后再试' }
      });

      await expect(provider.resolveRawStream('347230')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'RATE_LIMITED',
        provider: 'netease',
        message: expect.stringContaining('检测到您的网络环境存在风险')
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

      ncmMocks.user_account.mockRejectedValueOnce(new Error('socket hang up'));
      const netErrStatus = await provider.getAuthStatus();
      expect(netErrStatus).toEqual({ provider: 'netease', loggedIn: false });

      ncmMocks.user_account.mockResolvedValueOnce({ status: 200, body: { code: 301 } });
      const expiredStatus = await provider.getAuthStatus();
      expect(expiredStatus).toEqual({ provider: 'netease', loggedIn: false, expired: true });
    });
  });
});
