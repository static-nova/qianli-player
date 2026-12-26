import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  encodeAnonymousId,
  encryptWeapi,
  setNeteaseApiFetch,
  personalized,
  lyric,
  login_qr_create,
  playlist_tracks,
  scrobble,
  song_url,
  playlist_subscribe,
  user_account,
  song_detail
} from '@main/providers/netease/netease-api';
import { encodeQrMatrix, renderQrSvgDataUrl } from '@main/providers/netease/qr-svg';

const ORIGINAL_FETCH = globalThis.fetch;

afterEach(() => {
  setNeteaseApiFetch(ORIGINAL_FETCH);
  vi.restoreAllMocks();
});

describe('qr-svg pure TypeScript QR encoder', () => {
  it('encodes finder patterns cleanly and outputs valid SVG data URL', () => {
    const payload = 'https://music.163.com/login?codekey=12345678-1234-1234-1234-123456789abc';
    const { size, modules } = encodeQrMatrix(payload);
    expect(size).toBe(33); // Version 4 handles 72 bytes
    expect(modules.length).toBe(size * size);
    // Top-left finder corner (0,0) = 1, (1,1) = 0, center (3,3) = 1
    expect(modules[0]).toBe(1);
    expect(modules[size + 1]).toBe(0);
    expect(modules[3 * size + 3]).toBe(1);
    // Dark module at (8, size - 8)
    expect(modules[(size - 8) * size + 8]).toBe(1);

    const url = renderQrSvgDataUrl(payload);
    expect(url.startsWith('data:image/svg+xml;base64,')).toBe(true);
    const svg = Buffer.from(url.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
    expect(svg).toContain('<svg');
    expect(svg).toContain('viewBox="0 0 39 39"');
    expect(svg).toContain('</svg>');
  });

  it('rejects payloads exceeding Version 6 byte capacity', () => {
    expect(() => encodeQrMatrix('x'.repeat(135))).toThrow(RangeError);
  });
});

describe('netease-api zero-dependency client', () => {
  it('encryptWeapi returns randomized base64 params and 256-hex RSA encSecKey', () => {
    const a = encryptWeapi({ limit: 10 });
    const b = encryptWeapi({ limit: 10 });
    expect(a.params.length).toBeGreaterThan(20);
    expect(a.encSecKey).toMatch(/^[0-9a-f]{256}$/);
    expect(a.encSecKey).not.toBe(b.encSecKey);
  });

  it('encodeAnonymousId produces deterministic valid base64 payload', () => {
    const encoded = encodeAnonymousId('DEVICE123456');
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    expect(decoded.startsWith('DEVICE123456 ')).toBe(true);
    expect(encoded).toBe(encodeAnonymousId('DEVICE123456'));
  });

  it('dispatches weapi and eapi requests with proper headers and parses cookies', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ code: 200, result: [{ id: 1 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'MUSIC_A=abc; Domain=.163.com; Path=/' }
      });
    }) as unknown as typeof fetch;
    setNeteaseApiFetch(mockFetch);

    const r1 = await personalized({ limit: 3 });
    expect(r1.status).toBe(200);
    expect(r1.body.result).toEqual([{ id: 1 }]);
    expect(r1.cookie[0]).toContain('MUSIC_A=abc');
    expect(r1.cookie[0]).not.toMatch(/Domain=/i);
    expect(calls[0].url).toBe('https://music.163.com/weapi/personalized/playlist');

    await user_account({ cookie: 'MUSIC_U=token; __csrf=xyz' });
    expect(calls[1].url).toBe('https://music.163.com/weapi/nuser/account/get');

    await song_detail({ ids: '101, 202' });
    expect(calls[2].url).toBe('https://music.163.com/weapi/v3/song/detail');

    await playlist_subscribe({ t: 1, id: '99' });
    expect(calls[3].url).toBe('https://music.163.com/weapi/playlist/subscribe');

    await lyric({ id: '186016' });
    expect(calls[4].url).toBe('https://interfacepc.music.163.com/eapi/song/lyric');
  });

  it('retries playlist_tracks with duplicated trackIds on code 512 and sorts song_url by requested id order', async () => {
    let attempts = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('manipulate/tracks')) {
        attempts++;
        if (attempts === 1) {
          return new Response(JSON.stringify({ code: 512 }), { status: 200 });
        }
        return new Response(JSON.stringify({ code: 200 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ code: 200, data: [{ id: 2, url: 'b' }, { id: 1, url: 'a' }] }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    setNeteaseApiFetch(mockFetch);

    const ptRes = await playlist_tracks({ op: 'add', pid: '12', tracks: '100' });
    expect(attempts).toBe(2);
    expect(ptRes.body.code).toBe(200);

    const suRes = await song_url({ id: '1,2', br: 320000 });
    expect(suRes.body.data.map((x: { id: number }) => x.id)).toEqual([1, 2]);
  });

  it('sends parallel startplay and play requests for scrobble', async () => {
    const urls: string[] = [];
    setNeteaseApiFetch(vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ code: 200 }), { status: 200 });
    }) as unknown as typeof fetch);

    const res = await scrobble({ id: '123', sourceid: '456', time: 120, cookie: 'MUSIC_U=abc' });
    expect(res.body.code).toBe(200);
    expect(urls).toEqual([
      'https://clientlog.music.163.com/eapi/feedback/weblog',
      'https://clientlog.music.163.com/eapi/feedback/weblog'
    ]);
  });

  it('propagates 429/403 risk errors and handles malformed non-JSON responses safely', async () => {
    setNeteaseApiFetch(vi.fn(async () => new Response('rate limited', { status: 429 })) as unknown as typeof fetch);
    await expect(personalized({ limit: 1 })).rejects.toMatchObject({ status: 429 });

    setNeteaseApiFetch(vi.fn(async () => new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch);
    const badJson = await personalized({ limit: 1 });
    expect(badJson.body.msg).toContain('<html>oops</html>');
  });

  it('generates QR code image via login_qr_create with zero external deps', async () => {
    const res = await login_qr_create({ key: 'abc-123', qrimg: true });
    expect(res.body.code).toBe(200);
    expect(res.body.data.qrurl).toBe('https://music.163.com/login?codekey=abc-123');
    expect(res.body.data.qrimg.startsWith('data:image/svg+xml;base64,')).toBe(true);
  });
});
