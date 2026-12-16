import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CredentialStore } from '@main/storage/credential-store';
import type { NeteaseProvider } from '@main/providers/netease/netease-provider';
import { ProviderError } from '@main/providers/provider.interface';
import { QishuiProvider } from '@main/providers/qishui/qishui-provider';
import type { QishuiSessionManager } from '@main/providers/qishui/qishui-session';
import { ProviderRegistry } from '@main/providers/registry';
import type { UnifiedTrack } from '@shared/types';

function createCredentialStore(initialCookie = ''): CredentialStore {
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

function createMockSessionManager(cookieHeader = ''): QishuiSessionManager {
  return {
    getCookieHeader: vi.fn().mockResolvedValue(cookieHeader),
    hasAuthCookie: vi.fn().mockResolvedValue(Boolean(cookieHeader)),
    importCookieString: vi.fn().mockResolvedValue(undefined),
    clearSession: vi.fn().mockResolvedValue(undefined),
    openLoginWindow: vi.fn().mockResolvedValue(false),
    fetchJsonViaBridge: vi.fn().mockRejectedValue(new Error('bridge unavailable')),
    destroyBridge: vi.fn()
  } as unknown as QishuiSessionManager;
}

describe('QishuiProvider & ProviderRegistry', () => {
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
      const provider = new QishuiProvider(createCredentialStore(), createMockSessionManager());

      await expect(
        provider.resolveShare('shortlink', 'https://evil.example.com/track?track_id=1')
      ).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'INVALID_SHARE_URL',
        provider: 'qishui'
      });
      await expect(provider.resolveShare('shortlink', 'file:///etc/passwd')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'INVALID_SHARE_URL',
        provider: 'qishui'
      });
      await expect(provider.resolveShare('shortlink', 'not-a-valid-url')).rejects.toBeInstanceOf(ProviderError);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('拒绝重定向到不受信任域名的短链响应', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        url: 'https://evil.example.com/track?track_id=7291827361'
      }) as unknown as typeof fetch;

      const provider = new QishuiProvider(createCredentialStore(), createMockSessionManager());
      await expect(
        provider.resolveShare('shortlink', 'https://qishui.douyin.com/s/abc123')
      ).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'INVALID_SHARE_URL',
        provider: 'qishui'
      });
    });

    it('将短链请求的超时或网络异常包装为 NETWORK_ERROR，并在合法重定向后解析曲目', async () => {
      const provider = new QishuiProvider(createCredentialStore(), createMockSessionManager());

      globalThis.fetch = vi
        .fn()
        .mockRejectedValue(new DOMException('The operation was aborted', 'TimeoutError')) as unknown as typeof fetch;

      await expect(
        provider.resolveShare('shortlink', 'https://qishui.douyin.com/s/abc123')
      ).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'NETWORK_ERROR',
        provider: 'qishui'
      });

      const fetchOk = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          url: 'https://music.douyin.com/qishui/track?track_id=7291827361'
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            track: {
              id: '7291827361',
              name: '海风与合成器',
              artists: [{ name: '橘子海' }],
              album: { name: '浪潮上岸', url_cover: { urls: ['https://p3.douyinpic.com/c.jpg'] } },
              duration: 218000
            }
          })
        });
      globalThis.fetch = fetchOk as unknown as typeof fetch;

      const result = await provider.resolveShare('shortlink', 'https://qishui.douyin.com/s/abc123');
      expect(fetchOk).toHaveBeenNthCalledWith(
        1,
        'https://qishui.douyin.com/s/abc123',
        expect.objectContaining({
          redirect: 'follow',
          signal: expect.any(AbortSignal)
        })
      );
      expect(fetchOk).toHaveBeenNthCalledWith(
        2,
        'https://beta-luna.douyin.com/luna/h5/seo_track?track_id=7291827361&device_platform=web',
        expect.objectContaining({
          signal: expect.any(AbortSignal)
        })
      );
      expect(result.track?.uid).toBe('qishui:7291827361');
    });

    it('将 H5 seo_track 网络或超时异常包装为 NETWORK_ERROR', async () => {
      globalThis.fetch = vi
        .fn()
        .mockRejectedValue(new DOMException('The operation was aborted', 'TimeoutError')) as unknown as typeof fetch;

      const provider = new QishuiProvider(createCredentialStore(), createMockSessionManager());
      await expect(provider.resolveRawStream('7291827361')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'NETWORK_ERROR',
        provider: 'qishui'
      });
    });
  });

  describe('fetchLunaJson fallback & rate-limit handling', () => {
    it('HTTP 429 时直接抛出 RATE_LIMITED 且不触发签名桥回退', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429
      }) as unknown as typeof fetch;
      const sessionManager = createMockSessionManager();
      const provider = new QishuiProvider(createCredentialStore(), sessionManager);

      await expect(provider.searchTracks('海风')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'RATE_LIMITED',
        provider: 'qishui'
      });
      expect(sessionManager.fetchJsonViaBridge).not.toHaveBeenCalled();
    });

    it('直连失败时回退到 fetchJsonViaBridge，并在桥接也失败时抛出 NETWORK_ERROR', async () => {
      globalThis.fetch = vi
        .fn()
        .mockRejectedValue(new DOMException('The operation was aborted', 'TimeoutError')) as unknown as typeof fetch;

      const sessionManager = createMockSessionManager();
      vi.mocked(sessionManager.fetchJsonViaBridge).mockResolvedValueOnce({
        tracks: [{ id: '1001', name: '夜航船', artists: [{ name: '乐队' }], duration: 200000 }]
      });

      const provider = new QishuiProvider(createCredentialStore(), sessionManager);
      const tracks = await provider.searchTracks('夜航船');
      expect(sessionManager.fetchJsonViaBridge).toHaveBeenCalledTimes(1);
      expect(tracks.map((t) => t.uid)).toEqual(['qishui:1001']);

      vi.mocked(sessionManager.fetchJsonViaBridge).mockRejectedValueOnce(new Error('bridge failed'));
      await expect(provider.searchTracks('夜航船')).rejects.toMatchObject({
        name: 'ProviderError',
        code: 'NETWORK_ERROR',
        provider: 'qishui'
      });
    });
  });

  describe('ProviderRegistry.search', () => {
    const makeTrack = (provider: 'netease' | 'qishui', id: string): UnifiedTrack => ({
      uid: `${provider}:${id}`,
      id,
      provider,
      title: `Track ${id}`,
      artists: ['Tester'],
      album: 'Album',
      coverUrl: '',
      durationMs: 180_000,
      playable: true
    });

    it('在 scope=all 时交错混排双平台搜索结果', async () => {
      const netease = {
        searchTracks: vi.fn().mockResolvedValue([makeTrack('netease', '1'), makeTrack('netease', '2')])
      } as unknown as NeteaseProvider;
      const qishui = {
        searchTracks: vi.fn().mockResolvedValue([makeTrack('qishui', 'a'), makeTrack('qishui', 'b')])
      } as unknown as QishuiProvider;

      const registry = new ProviderRegistry(netease, qishui);
      const tracks = await registry.search('海风', 'all', 10);

      expect(tracks.map((t) => t.uid)).toEqual(['netease:1', 'qishui:a', 'netease:2', 'qishui:b']);
    });

    it('单源搜索失败时容错降级并返回另一平台结果', async () => {
      const netease = {
        searchTracks: vi.fn().mockResolvedValue([makeTrack('netease', '1')])
      } as unknown as NeteaseProvider;
      const qishui = {
        searchTracks: vi.fn().mockRejectedValue(new ProviderError('NETWORK_ERROR', 'timeout', 'qishui'))
      } as unknown as QishuiProvider;

      const registry = new ProviderRegistry(netease, qishui);
      const tracks = await registry.search('海风', 'all', 10);

      expect(tracks.map((t) => t.uid)).toEqual(['netease:1']);
    });
  });
});
