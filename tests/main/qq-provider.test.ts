import { expect, it, vi } from 'vitest';
import type { ProviderCredentialPayload } from '@main/storage/credential-store';
import { QQProvider } from '@main/providers/qq/qq-provider';

import { QQClient } from '@main/providers/qq/qq-client';

it('探测收到 429 后同域名的下一首也需等待', async () => {
  const transport = vi.fn<typeof fetch>(async () => new Response(null, { status: 429 }));
  const client = new QQClient(transport);
  for (const song of ['a', 'b']) {
    await expect(client.probe('https://audio.example/' + song, new AbortController().signal)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  }
  expect(transport).toHaveBeenCalledOnce();
});

it('已取消的请求不访问网络', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  await expect(new QQClient(transport).request('https://example.com', { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  expect(transport).not.toHaveBeenCalled();
});

it('同账号同接口遵守 Retry-After，冷却结束恢复', async () => {
  vi.useFakeTimers();
  try {
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(rpc({ ok: true }));
    const client = new QQClient(transport);
    const run = () => client.rpc('test', 'read', {}, session);
    await expect(run()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    vi.advanceTimersByTime(1999);
    await expect(run()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(transport).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    await expect(run()).resolves.toEqual({ ok: true });
  } finally { vi.useRealTimers(); }
});

const session = {
  v: 1, cookie: 'uin=12345; qm_keyst=original', accountId: '12345', loginType: 'qq', refreshToken: 'secret'
} as const;
const login = { musicid: 12345, musickey: 'renewed', expired_in: 3600, refresh_token: 'new-token' };
const profile = { uin: '12345', nick: '甲', headpic: 'http://y.gtimg.cn/avatar' };
const track = { mid: 'SongId', title: '夜', file: { media_mid: 'FileId' }, id: 123 };

function rpc(data: unknown, code = 0): Response {
  return Response.json({ code: 0, req_0: { code, data } });
}

function fixture(incoming?: ProviderCredentialPayload) {
  let saved = incoming;
  const fetchImpl = vi.fn<typeof fetch>();
  const provider = new QQProvider({
    getCredentialPayload: () => saved,
    setCredentialPayload(id, value) {
      expect(id).toBe('qq');
      saved = value;
      return { persistence: 'memory-only', reason: 'encryption-unavailable' };
    },
    clearCookie(id) {
      expect(id).toBe('qq');
      saved = undefined;
      return { persistence: 'persisted' };
    }
  }, fetchImpl);
  const body = (index: number) => JSON.parse(String(fetchImpl.mock.calls[index][1]?.body));
  return { provider, fetchImpl, body, saved: () => saved };
}

it('validates a manual cookie remotely, strips unrelated keys, and only commits a matching account', async () => {
  const { provider, fetchImpl, saved } = fixture();
  await expect(provider.setManualCookie('uin=1; other=invalid')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  fetchImpl.mockResolvedValueOnce(rpc({ uin: '99999' })).mockResolvedValueOnce(rpc(profile));
  await expect(provider.setManualCookie(session.cookie)).rejects.toMatchObject({ provider: 'qq' });
  expect(saved()).toBeUndefined();
  const status = await provider.setManualCookie(session.cookie + '; unrelated=private');
  expect(status).toMatchObject({ loggedIn: true, accountId: '12345', nickname: '甲', provider: 'qq',
    avatarUrl: 'https://y.gtimg.cn/avatar', persistence: 'memory-only', sessionRevision: 1 });
  expect(JSON.stringify(status)).not.toContain('original');
  expect(saved()).toMatchObject({ accountId: '12345', loginType: 'cookie', v: 1 });
  expect(saved()?.cookie).not.toContain('private');
  const init = fetchImpl.mock.calls[1][1]!;
  const headers = new Headers(init.headers);
  expect(headers.get('Cookie')).toContain('qm_keyst=original');
  expect(headers.get('Referer')).toBe('https://y.qq.com/');
  expect(headers.get('Origin')).toBe('https://y.qq.com');
  expect(init.redirect).toBe('manual');
  expect(init.signal).toBeInstanceOf(AbortSignal);
});

it('keeps the session on network errors and never returns remote error text containing credentials', async () => {
  const { provider, fetchImpl, saved } = fixture(session);
  fetchImpl.mockRejectedValue(new Error('secret'));
  await expect(provider.getAuthStatus()).resolves.toMatchObject({ offline: true, loggedIn: false });
  await expect(provider.searchTracks('夜')).rejects.toMatchObject({ code: 'NETWORK_ERROR',
    provider: 'qq', message: expect.not.stringContaining('secret') });
  expect(saved()).toEqual(session);
});

it('shares a near-expiry refresh across authenticated requests, rotating the structured payload', async () => {
  const { provider, fetchImpl, body, saved } = fixture({ ...session, expiresAt: Date.now() + 100 });
  fetchImpl.mockResolvedValueOnce(rpc(login)).mockImplementation(async () => rpc(profile));
  const all = await Promise.all([provider.getAuthStatus(), provider.getAuthStatus()]);
  expect(all.map(a => a.loggedIn)).toEqual([true, true]);
  expect(body(0).req_0).toMatchObject({ method: 'Login', param: { loginMode: 2, refresh_token: 'secret' } });
  expect(fetchImpl.mock.calls.map((_, i) => body(i).req_0.method).sort()).toEqual(
    ['GetHomepageHeader', 'GetHomepageHeader', 'GetLoginUserInfo', 'GetLoginUserInfo', 'Login']);
  expect(saved()?.cookie).toContain('qm_keyst=renewed');
  expect(saved()?.refreshToken).toBe('new-token');
  expect(saved()?.expiresAt).toBeGreaterThan(Date.now());
});

it.each([1000, 104401])('明确失效 %i 后不续期、不重放', async code => {
  const { provider, fetchImpl, saved } = fixture(session);
  fetchImpl.mockImplementation(async () => rpc({}, code));
  await expect(provider.searchTracks('夜')).rejects.toMatchObject({ code: 'AUTH_EXPIRED', provider: 'qq' });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(saved()).toBeUndefined();
});

it('does not resurrect a session when a pending refresh resolves after logout', async () => {
  const { provider, fetchImpl, saved } = fixture({ ...session, expiresAt: 1 });
  let release!: (response: Response) => void;
  fetchImpl.mockReturnValueOnce(new Promise<Response>(done => { release = done; }));
  const pending = provider.getAuthStatus();
  await provider.logout();
  release(rpc(login));
  expect((await pending).loggedIn).toBe(false);
  expect(saved()).toBeUndefined();
});

it('exchanges QQ confirmation through the expected hosts and returns an opaque key instead of qrsig', async () => {
  const { provider, fetchImpl, saved } = fixture();
  fetchImpl.mockResolvedValueOnce(new Response('qr', { headers: { 'set-cookie': 'qrsig=private; HttpOnly' } }))
    .mockResolvedValueOnce(new Response("ptuiCB('66','0','','0','等待')"))
    .mockResolvedValueOnce(new Response("ptuiCB('67','0','','0','确认')"))
    .mockResolvedValueOnce(new Response("ptuiCB('0','0','https://ssl.ptlogin2.graph.qq.com/check_sig?uin=12345&ptsigx=signature','0','成功')"))
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { 'set-cookie': 'p_skey=check; HttpOnly' } }))
    .mockImplementationOnce(async (_, init) => {
      const state = new URLSearchParams(String(init?.body)).get('state');
      return new Response(null, { status: 302, headers: { location: 'https://y.qq.com/portal/wx_redirect.html?code=ok&state=' + state } });
    })
    .mockResolvedValueOnce(rpc(login)).mockResolvedValueOnce(rpc(profile));
  const qr = await provider.startQrLogin('qq');
  expect(JSON.stringify(qr)).not.toContain('private');
  await expect(provider.pollQrLogin(qr.key)).resolves.toEqual({ status: 'waiting' });
  await expect(provider.pollQrLogin(qr.key)).resolves.toEqual({ status: 'scanned' });
  const result = await provider.pollQrLogin(qr.key);
  expect(result).toMatchObject({ status: 'confirmed', authStatus: { provider: 'qq', loggedIn: true } });
  expect(JSON.stringify(result)).not.toContain('renewed');
  const form = new URLSearchParams(String(fetchImpl.mock.calls[5][1]?.body));
  expect(form.get('scope')).toBe('get_user_info');
  expect(form.get('openapi')).toBe('1010');
  expect(saved()?.loginType).toBe('qq');
  await expect(provider.pollQrLogin(qr.key)).resolves.toEqual({ status: 'cancelled' });
});

it('handles WeChat scanning, superseded attempts and cancellation while confirmation is in flight', async () => {
  const { provider, fetchImpl, saved } = fixture();
  for (let n = 0; n < 2; n++) {
    fetchImpl.mockResolvedValueOnce(new Response('<img src="/connect/qrcode/uuid123">'))
      .mockResolvedValueOnce(new Response('qr'))
      .mockResolvedValueOnce(new Response("window.wx_errcode=405;window.wx_code='wxcode';"))
      .mockResolvedValueOnce(rpc(login)).mockResolvedValueOnce(rpc(profile));
  }
  const old = await provider.startQrLogin('wx');
  expect(old.key).not.toContain('uuid123');
  const pending = provider.pollQrLogin(old.key);
  expect(provider.cancelPendingLogin(old.key)).toBe(true);
  await expect(pending).resolves.toEqual({ status: 'cancelled' });
  expect(saved()).toBeUndefined();
  fetchImpl.mockReset().mockResolvedValueOnce(new Response('uuid=uuidXYZ"'))
    .mockResolvedValueOnce(new Response('qr'))
    .mockResolvedValueOnce(new Response("window.wx_errcode=405;window.wx_code='wxcode';"))
    .mockResolvedValueOnce(rpc(login)).mockResolvedValueOnce(rpc(profile));
  const qr = await provider.startQrLogin('wx');
  expect(provider.cancelPendingLogin(old.key)).toBe(false);
  await expect(provider.pollQrLogin(qr.key)).resolves.toMatchObject({ status: 'confirmed' });
  expect(saved()).toMatchObject({ loginType: 'wx', refreshToken: 'new-token' });
});

it.each([
  ['artist', 1, 'singer', 'artists', { singerMID: 'A', singerName: '甲' }, 'A'],
  ['album', 2, 'album', 'albums', { albumMID: 'B', albumName: '风' }, 'B'],
  ['playlist', 3, 'songlist', 'playlists', { dissid: 87, dissname: '歌单' }, '87']
] as const)('paginates %s search using raw offsets even for malformed records', async (type, code, field, out, item, id) => {
  const { provider, fetchImpl, body } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ body: { [field]: { list: [{}, item] } }, meta: { sum: 7 } }));
  const result = await provider.searchComposite('夜', type, 2, 2);
  expect(body(0).req_0.param).toMatchObject({ search_type: code, page_num: 2, num_per_page: 2 });
  expect(result).toMatchObject({ total: 7, nextOffset: 4, hasMore: true });
  expect(result[out]).toMatchObject([{ provider: 'qq', id }]);
});

it('resolves hot keywords and suggestions without requiring a session', async () => {
  const { provider, fetchImpl } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ vec_hotkey: [{ query: '夜' }, { query: '' }] }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { singer: { itemlist: [{ mid: 'A', name: '甲' }] } } }));
  expect(await provider.getHotSearches()).toMatchObject([{ searchWord: '夜' }]);
  expect(await provider.getSearchSuggestions('甲')).toMatchObject({ artists: [{ name: '甲', id: 'A' }] });
});

it('reads created, liked and subscribed playlists and combines every page of liked song MIDs', async () => {
  const { provider, fetchImpl, body } = fixture(session);
  const playlists = { v_playlist: [{ tid: '89', dirId: 201, dirName: '喜欢' }, { tid: 90, dirId: 1 }] };
  fetchImpl.mockResolvedValueOnce(rpc(playlists))
    .mockResolvedValueOnce(rpc({ v_list: [{ tid: '95', dirName: '收藏' }] }))
    .mockResolvedValueOnce(rpc(playlists))
    .mockResolvedValueOnce(rpc({ songlist: [track], total_song_num: 2, hasmore: 1 }))
    .mockResolvedValueOnce(rpc({ songlist: [{ mid: 'other' }], total_song_num: 2, hasmore: 0 }));
  expect(await provider.getUserPlaylists()).toMatchObject([
    { id: '89', isLiked: true }, { id: '90', isMine: true }, { id: '95', isMine: false }
  ]);
  expect(await provider.getLikedTrackIds()).toEqual(['SongId', 'other']);
  expect(body(4).req_0.param).toMatchObject({ disstid: 89, song_begin: 1 });
  await provider.logout();
  await expect(provider.getLikedTrackIds()).rejects.toMatchObject({ provider: 'qq', code: 'AUTH_REQUIRED' });
});

it('opens a QQ toplist through the playlist contract without colliding with a numeric playlist', async () => {
  const { provider, fetchImpl, body } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ group: [{ toplist: [{
    topId: 26, period: '2026-11-01', title: '热歌', song: [{ title: '夜', singerName: '甲' }]
  }] }] })).mockResolvedValueOnce(rpc({ songInfoList: [track], data: { totalNum: 100 } }));
  const [top] = await provider.getToplists();
  expect(top.previewTracks).toEqual([{ first: '夜', second: '甲' }]);
  expect(top.playlist.id).toBe('top26');
  let total = 0;
  expect(await provider.getPlaylistTracks(top.playlist.id, 10, 10, n => { total = n; }))
    .toMatchObject([{ id: 'SongId' }]);
  expect(total).toBe(100);
  expect(body(1).req_0.param).toMatchObject({ topId: 26, offset: 10, period: '2026-11-01' });
});

it('resolves artist and album detail with linked songs and albums', async () => {
  const { provider, fetchImpl } = fixture();
  const album = { albumMid: 'AB', albumName: '夜' };
  fetchImpl.mockResolvedValueOnce(rpc({ singer_list: [{ basic_info: { name: '甲' }, ex_info: { desc: '歌手简介' } }] }))
    .mockResolvedValueOnce(rpc({ songList: [{ songInfo: track }] }))
    .mockResolvedValueOnce(rpc({ albumList: [album] }))
    .mockResolvedValueOnce(rpc({ basicInfo: { ...album, desc: '专辑简介' } }))
    .mockResolvedValueOnce(rpc({ songList: [{ songInfo: track }] }));
  expect(await provider.getArtistDetail('A')).toMatchObject({ artist: { id: 'A', name: '甲' },
    briefDesc: '歌手简介', hotTracks: [{ id: 'SongId' }], albums: [{ id: 'AB' }] });
  expect(await provider.getAlbumDetail('AB')).toMatchObject({ album: { id: 'AB', name: '夜' },
    description: '专辑简介', tracks: [{ id: 'SongId' }] });
});

it('only expands QQ short links on allowlisted hosts, never forwarding account cookies', async () => {
  const { provider, fetchImpl } = fixture(session);
  const short = 'https://c6.y.qq.com/base/fcgi-bin/u?__=abc';
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
  fetchImpl.mockResolvedValueOnce(redirect('https://evil.example/song'))
    .mockResolvedValueOnce(redirect('https://y.qq.com/n/ryqq/songDetail/SongId'))
    .mockResolvedValueOnce(rpc({ track_info: track }))
    .mockResolvedValueOnce(rpc({ dirinfo: { tid: '88', title: '歌单' }, total_song_num: 10 }));
  await expect(provider.resolveShare('shortlink', 'https://evil.example/')).rejects.toMatchObject({ code: 'INVALID_SHARE_URL' });
  await expect(provider.resolveShare('shortlink', short)).rejects.toMatchObject({ code: 'INVALID_SHARE_URL' });
  await expect(provider.resolveShare('shortlink', short)).resolves.toMatchObject({ track: { id: 'SongId' } });
  expect(new Headers(fetchImpl.mock.calls[1][1]?.headers).has('Cookie')).toBe(false);
  await expect(provider.resolveShare('playlist', '88')).resolves.toMatchObject({ playlist: { id: '88', trackCount: 10 } });
});

it('续期、元数据、音质和探测合计最多请求 16 次', async () => {
  const { provider, fetchImpl } = fixture({ ...session, expiresAt: Date.now() + 100 });
  fetchImpl.mockResolvedValueOnce(rpc(login)).mockResolvedValueOnce(rpc({ track_info: track }))
    .mockImplementation(async (_, init) => init?.method === 'HEAD' ? new Response(null, { status: 404 })
      : rpc({ midurlinfo: [{ purl: 'RS01FileId.flac?k=1' }] }));
  await expect(provider.resolveRawStream(track.mid, 'hires')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  expect(fetchImpl).toHaveBeenCalledTimes(16);
});

it('切歌取消后不再请求其他音质', async () => {
  const { provider, fetchImpl } = fixture();
  const controller = new AbortController();
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track })).mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  await expect(provider.resolveRawStream('SongId', 'hires', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('falls back through clear formats using the file MID and filters encrypted or unsafe streams', async () => {
  const { provider, fetchImpl, body } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track }));
  for (const purl of ['RS01FileId.mflac?x', 'F000FileId.mgg', 'https://evil.example/track.mp3', 'M500FileId.mp3?vkey=ok']) {
    fetchImpl.mockResolvedValueOnce(rpc({ sip: ['http://isure.stream.qqmusic.qq.com/'], midurlinfo: [{ purl }] }));
  }
  expect(await provider.resolveRawStream('SongId', 'hires')).toMatchObject({
    url: 'https://isure.stream.qqmusic.qq.com/M500FileId.mp3?vkey=ok',
    quality: 'higher', format: 'mp3', ttlMs: 600000, headers: { Referer: 'https://y.qq.com/' }, isPreviewOnly: false
  });
  expect([1, 2, 3, 4].map(i => body(i).req_0.param.filename[0])).toEqual([
    'RS01FileIdFileId.flac', 'F000FileIdFileId.flac', 'M800FileIdFileId.mp3', 'M500FileIdFileId.mp3'
  ]);
  expect(body(1).req_0.param.songmid).toEqual(['SongId']);
});

it.each([
  { sizes: { size_hires: 0, size_flac: 0, size_320mp3: 8_000_000 }, filename: 'M800FileIdFileId.mp3' },
  { sizes: { size_hires: 0, size_flac: 0, size_320mp3: 0, size_128mp3: 0, size_96aac: 0 }, filename: 'C400FileIdFileId.m4a' },
  { sizes: { size_hires: null, size_flac: 0 }, filename: 'RS01FileIdFileId.flac' }
])('requests $filename first based on explicit zero sizes, retaining a last resort', async ({ sizes, filename }) => {
  const { provider, fetchImpl, body } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: { ...track, file: { ...track.file, ...sizes } } }))
    .mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: filename }] }));
  await provider.resolveRawStream('SongId', 'hires');
  expect(body(1).req_0.param.filename).toEqual([filename]);
  expect(fetchImpl).toHaveBeenCalledTimes(filename.startsWith('RS01') ? 3 : 2);
});

it('treats official trial URLs as previews and rejects an unavailable track', async () => {
  const { provider, fetchImpl } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track }))
    .mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'C400FileId.m4a', is_try: 1 }] }))
    .mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'bad.bin' }] }));
  expect(await provider.resolveRawStream('SongId', 'standard')).toMatchObject({ quality: 'standard', isPreviewOnly: true });
  await expect(provider.resolveRawStream('SongId', 'standard')).rejects.toMatchObject({ provider: 'qq', code: 'UNAVAILABLE_TRACK' });
});

it('reads clear QRC and falls back to timed LRC with translation', async () => {
  const { provider, fetchImpl } = fixture();
  const encoded = (s: string) => Buffer.from(s).toString('base64');
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track }))
    .mockResolvedValueOnce(rpc({ qrc: encoded('[1000,500]夜(1000,500)') }))
    .mockResolvedValueOnce(rpc({ lyric: encoded('[00:01.00]夜'), trans: encoded('[00:01.00]night') }));
  expect(await provider.getLyrics('SongId')).toMatchObject([{ text: '夜', words: [{ startMs: 1000, text: '夜' }] }]);
  expect(await provider.getLyrics('SongId')).toMatchObject([{ text: '夜', translation: 'night' }]);
});

it('uses the public smart box on guest search denial, keeping song details and bounded paging', async () => {
  const { provider, fetchImpl } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({}, 2001))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { song: { itemlist: [{ mid: 'SongId', name: '夜' }] } } }))
    .mockResolvedValueOnce(rpc({ tracks: [{ ...track, interval: 180 }] }));
  expect(await provider.searchComposite('夜', 'song')).toMatchObject({
    total: 1, hasMore: false, tracks: [{ id: 'SongId', durationMs: 180000 }]
  });
});

it('retains public singer songs and album metadata if guest detail endpoints require login', async () => {
  const { provider, fetchImpl } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({}, 104403))
    .mockResolvedValueOnce(rpc({ songList: [{ songInfo: { ...track, singer: [{ mid: 'A', name: '甲' }] } }] }))
    .mockResolvedValueOnce(rpc({}, 104403))
    .mockResolvedValueOnce(rpc({ basicInfo: { albumName: '专辑' } }))
    .mockResolvedValueOnce(rpc({}, 104403));
  expect(await provider.getArtistDetail('A')).toMatchObject({ artist: { name: '甲' }, hotTracks: [{ id: 'SongId' }] });
  expect(await provider.getAlbumDetail('B')).toMatchObject({ album: { name: '专辑' }, tracks: [] });
});

it('never forwards QQ credentials or follows an unexpected redirect during QR confirmation', async () => {
  const { provider, fetchImpl, saved } = fixture(session);
  fetchImpl.mockResolvedValueOnce(new Response('qr', { headers: { 'set-cookie': 'qrsig=private; HttpOnly' } }))
    .mockResolvedValueOnce(new Response("ptuiCB('0','0','https://evil.example/check_sig?ptsigx=sig','0','成功')"));
  const qr = await provider.startQrLogin();
  await expect(provider.pollQrLogin(qr.key)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(fetchImpl.mock.calls).toHaveLength(2);
  expect(saved()).toBe(session);
});

it('拒绝只返回昵称而无账号证明的 Cookie', async () => {
  const {provider,fetchImpl,saved} = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({nick:'游客'}));
  await expect(provider.setManualCookie(session.cookie)).rejects.toMatchObject({provider:'qq'});
  expect(saved()).toBeUndefined();
});

it('QQ 登录支持 profile 内的字符串音乐账号且拒绝错号', async () => {
  const {provider,fetchImpl,saved} = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({profile:{str_musicid:'999',uin:'12345'}}))
    .mockResolvedValueOnce(rpc({profile:{musicid:0,str_musicid:'12345',nickname:'甲'}}));
  await expect(provider.setManualCookie(session.cookie)).rejects.toMatchObject({provider:'qq'});
  expect(saved()).toBeUndefined();
  expect(await provider.setManualCookie(session.cookie)).toMatchObject({loggedIn:true,nickname:'甲'});
});

it('手机确认后一次性授权失败，结束该会话且不重放确认请求', async () => {
  const {provider,fetchImpl,saved} = fixture();
  fetchImpl.mockResolvedValueOnce(new Response('qr',{headers:{'set-cookie':'qrsig=test; HttpOnly'}}))
    .mockResolvedValueOnce(new Response("ptuiCB('0','0','https://ssl.ptlogin2.graph.qq.com/check_sig?uin=12345&ptsigx=ok','0','成功')"))
    .mockResolvedValueOnce(new Response(null,{status:302}));
  const qr=await provider.startQrLogin();
  await expect(provider.pollQrLogin(qr.key)).rejects.toMatchObject({code:'AUTH_REQUIRED'});
  expect(await provider.pollQrLogin(qr.key)).toEqual({status:'cancelled'});
  expect(saved()).toBeUndefined();
});

it('扫码兑换已经签发账号与密钥时不依赖资料请求，重启后允许认证成功但缺少资料字段', async () => {
  const {provider,fetchImpl,saved} = fixture();
  fetchImpl.mockResolvedValueOnce(new Response('uuid=xyz"'))
    .mockResolvedValueOnce(new Response('qr'))
    .mockResolvedValueOnce(new Response("window.wx_errcode=405;window.wx_code='code';"))
    .mockResolvedValueOnce(rpc({...login,nickname:'测试用户'}));
  const qr = await provider.startQrLogin('wx');
  expect(await provider.pollQrLogin(qr.key)).toMatchObject({
    status:'confirmed',authStatus:{accountId:'12345',nickname:'测试用户',loggedIn:true}
  });
  expect(fetchImpl.mock.calls).toHaveLength(4);
  const restored = fixture(saved());
  restored.fetchImpl.mockResolvedValueOnce(rpc({code:0}));
  expect(await restored.provider.getAuthStatus()).toMatchObject({accountId:'12345',loggedIn:true});
});

it('扫码兑换缺少有效音乐密钥时不保存', async () => {
  const {provider,fetchImpl,saved} = fixture();
  fetchImpl.mockResolvedValueOnce(new Response('uuid=xyz"'))
    .mockResolvedValueOnce(new Response('qr'))
    .mockResolvedValueOnce(new Response("window.wx_errcode=405;window.wx_code='code';"))
    .mockResolvedValueOnce(rpc({musicid:12345}));
  const qr = await provider.startQrLogin('wx');
  await expect(provider.pollQrLogin(qr.key)).rejects.toMatchObject({code:'AUTH_REQUIRED'});
  expect(saved()).toBeUndefined();
});

it('收藏接口报错不丢弃自建歌单，旧版账号支持网页版读取', async () => {
  const {provider,fetchImpl} = fixture(session);
  fetchImpl.mockResolvedValueOnce(rpc({v_playlist:[{tid:91,dirName:'自建'}]}))
    .mockResolvedValueOnce(rpc({},104403)).mockRejectedValueOnce(new Error('offline'));
  expect(await provider.getUserPlaylists()).toMatchObject([{id:'91',isMine:true}]);
});

it('主接口不可用时分别读取网页歌单，兼容喜欢目录与收藏列表', async () => {
  const {provider,fetchImpl} = fixture(session);
  fetchImpl.mockResolvedValueOnce(rpc({},104403))
    .mockResolvedValueOnce(Response.json({code:0,data:{disslist:[{tid:91,dirid:201,dissname:'我喜欢'}]}}))
    .mockResolvedValueOnce(rpc({},104403))
    .mockResolvedValueOnce(Response.json({code:0,data:{cdlist:[{dissid:33,dissname:'收藏'}]}}));
  expect(await provider.getUserPlaylists()).toMatchObject([{id:'91',isLiked:true},{id:'33',isMine:false}]);
});

it('扫码凭据已签发且未过期时资料接口暂时不可用仍保留离线账号', async () => {
  const {provider,fetchImpl}=fixture({...session,expiresAt:Date.now()+3600000});
  fetchImpl.mockResolvedValueOnce(rpc({},104403));
  expect(await provider.getAuthStatus()).toMatchObject({loggedIn:true,offline:true});
});

it('resolveRawStream avoids false preview on full VIP stream, reports L400 as standard preview, falls back per-level errors, and matches vkey guid', async () => {
  const { provider, fetchImpl, body } = fixture(session);
  const vipHintTrack = { ...track, pay: { pay_play: 1 }, action: { try: 1 } };

  // 1) VIP 元数据提示 try=1，但返回完整 F000 无损流且无 is_try 标记 -> 非试听，且 param.guid === comm.guid
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: vipHintTrack }))
    .mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'F000FileId.flac?vkey=ok' }] }));
  const vipStream = await provider.resolveRawStream('SongId', 'lossless');
  expect(vipStream).toMatchObject({ quality: 'lossless', format: 'flac', isPreviewOnly: false });
  expect(body(1).req_0.param.guid).toBe(body(1).comm.guid);

  // 2) 显式 is_try=0 覆盖元数据提示

  fetchImpl.mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'C400FileId.m4a?vkey=ok', is_try: 0 }] }));
  expect(await provider.resolveRawStream('SongId', 'standard')).toMatchObject({ quality: 'standard', isPreviewOnly: false });

  // 3) 无显式 is_try 标记的 C400 + pay_play=1/try=1 -> 视为试听

  fetchImpl.mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'C400FileId.m4a?vkey=ok' }] }));
  expect(await provider.resolveRawStream('SongId', 'standard')).toMatchObject({ quality: 'standard', isPreviewOnly: true });

  // 4) 请求 hires 返回 L400 试听 -> 报告 standard / 96000 / isPreviewOnly: true

  fetchImpl.mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'L400FileId.m4a?vkey=ok' }] }));
  expect(await provider.resolveRawStream('SongId', 'hires')).toMatchObject({
    quality: 'standard', bitrate: 96000, isPreviewOnly: true
  });

  // 5) 单档位 NETWORK_ERROR 自动降级到下一档位

  fetchImpl.mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'M800FileId.mp3?vkey=ok' }] }));
  expect(await provider.resolveRawStream('SongId', 'lossless')).toMatchObject({ quality: 'exhigh', isPreviewOnly: false });

  // 6) RATE_LIMITED 立即上抛，不吞错继续请求低档位

  fetchImpl.mockResolvedValueOnce(rpc({}, 429));
  await expect(provider.resolveRawStream('SongId', 'lossless')).rejects.toMatchObject({ code: 'RATE_LIMITED', provider: 'qq' });
});

it('setManualCookie accepts Cookie prefix/CRLF/p_uin, preserves QR on malformed input, and returns superseded without loggedIn true', async () => {
  const { provider, fetchImpl } = fixture();
  fetchImpl.mockResolvedValueOnce(new Response('qr', { headers: { 'set-cookie': 'qrsig=keep; HttpOnly' } }));
  const qr = await provider.startQrLogin('qq');
  await expect(provider.setManualCookie('uin=1; bad=1')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(provider.cancelPendingLogin(qr.key)).toBe(true);

  fetchImpl.mockResolvedValueOnce(rpc(profile));
  const okStatus = await provider.setManualCookie('Cookie: p_uin=o0012345;\r\nqm_keyst=original; Path=/; HttpOnly');
  expect(okStatus).toMatchObject({ loggedIn: true, accountId: '12345', provider: 'qq' });

  let releaseVerify!: (res: Response) => void;
  fetchImpl.mockReturnValueOnce(new Promise<Response>(done => { releaseVerify = done; }));
  const pendingManual = provider.setManualCookie('uin=12345; qm_keyst=original');
  await provider.logout();
  releaseVerify(rpc(profile));
  expect(await pendingManual).toMatchObject({ provider: 'qq', loggedIn: false, superseded: true });
});

it('getAuthStatus clears stale loggedIn when vault disappears and handles ms expired_at with persistence metadata', async () => {
  let saved: ProviderCredentialPayload | undefined = {
    v: 1, cookie: 'uin=12345; qm_keyst=orig', accountId: '12345', loginType: 'qq',
    extra: { expired_at: String(Date.now() + 60_000) }
  };
  const fetchImpl = vi.fn<typeof fetch>();
  const provider = new QQProvider({
    getCredentialPayload: () => saved,
    setCredentialPayload: (_id, val) => { saved = val; return { persistence: 'memory-only', reason: 'encryption-unavailable' }; },
    clearCookie: () => { saved = undefined; return { persistence: 'persisted' }; },
    getPersistenceInfo: () => ({ persistence: 'memory-only', reason: 'encryption-unavailable' })
  }, fetchImpl);

  fetchImpl.mockResolvedValueOnce(rpc(profile));
  expect(await provider.getAuthStatus()).toMatchObject({ loggedIn: true });
  saved = undefined;
  expect(await provider.getAuthStatus()).toMatchObject({ loggedIn: false, provider: 'qq' });

  saved = {
    v: 1, cookie: 'uin=12345; qm_keyst=orig', accountId: '12345', loginType: 'qq',
    extra: { expired_at: String(Date.now() + 60_000) }
  };
  fetchImpl.mockRejectedValueOnce(new Error('offline'));
  expect(await provider.getAuthStatus()).toMatchObject({
    loggedIn: true, offline: true, persistence: 'memory-only'
  });
});

it('falls back to public lyrics cgi on GuestRestriction, short-circuits blank search, and reports empty playlist total and nextOffset', async () => {
  const { provider, fetchImpl } = fixture();
  const encoded = (s: string) => Buffer.from(s).toString('base64');

  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track }))
    .mockResolvedValueOnce(rpc({}, 2001))
    .mockResolvedValueOnce(Response.json({ code: 0, lyric: encoded('[00:01.00]公开歌词'), trans: encoded('[00:01.00]public') }));
  expect(await provider.getLyrics('SongId')).toEqual([{ timeMs: 1000, text: '公开歌词', translation: 'public' }]);

  const callsBeforeBlank = fetchImpl.mock.calls.length;
  expect(await provider.searchComposite('   ', 'song', 0, -5)).toMatchObject({
    tracks: [], total: 0, hasMore: false, nextOffset: 0
  });
  expect(fetchImpl.mock.calls).toHaveLength(callsBeforeBlank);

  fetchImpl.mockResolvedValueOnce(rpc({ songlist: [], total_song_num: 0 }));
  let reported: [number, number | undefined] | undefined;
  expect(await provider.getPlaylistTracks('88', 200, 0, (total, nextOffset) => { reported = [total, nextOffset]; })).toEqual([]);
  expect(reported).toEqual([0, 0]);
});
it('keeps manual WX metadata separate and ignores inactive and audiobook badges', async () => {
  const { provider, fetchImpl, saved, body } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc(profile)).mockResolvedValueOnce(rpc({
    UserInfo: { EncryptedUin: 'enc' }, VipIconList: ['bookvip/svip', '/audio/svip', 'svip_gray.png', 'green.png']
  }));
  const result = await provider.setManualCookie(session.cookie +
    '; wxuin=12345; wxopenid=open; wxunionid=union; refresh_key=r; psrf_qqrefresh_token=t; euin=e; psrf_musickey_createtime=10; other=x');
  expect(result.vipLabel).toBe('绿钻 VIP');
  expect(body(0).comm.openid).toBe('open');
  expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get('User-Agent')).toContain('Chrome/');
  expect(saved()).toMatchObject({
    cookie: 'uin=12345; qqmusic_uin=12345; qm_keyst=original; qqmusic_key=original; tmeLoginType=1',
    refreshToken: 't', extra: { refresh_key: 'r', openid: 'open', unionid: 'union',
      encrypt_uin: 'e', encryptUin: 'enc', psrf_musickey_createtime: '10' }
  });
});

it('renews WX using only refresh_key and cools down after a failed exchange', async () => {
  const { provider, fetchImpl, saved, body } = fixture({ ...session, loginType: 'wx', refreshToken: undefined,
    extra: { refresh_key: 'r', openid: 'open', unionid: 'union' }, expiresAt: 1 });
  fetchImpl.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(rpc(login))
    .mockImplementation(async () => rpc(profile));
  await provider.getAuthStatus();
  await provider.getAuthStatus();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(saved()?.extra?.refresh_key).toBe('r');
  expect(body(0)).toMatchObject({ comm: { openid: 'open' }, req_0: { param: {
    loginMode: 1, strAppid: 'wx48db31d50e334801', str_musicid: '12345', refresh_key: 'r', unionid: 'union'
  } } });
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 181000);
  try {
    expect((await provider.getAuthStatus()).loggedIn).toBe(true);
    expect(saved()?.refreshToken).toBe('new-token');
  } finally { now.mockRestore(); }
});

it('retries artist albums, album songs and lyrics without login on 104403 and parses roma', async () => {
  const { provider, fetchImpl, body } = fixture(session);
  const encoded = (text: string) => Buffer.from('[00:01.00]' + text).toString('base64');
  fetchImpl.mockImplementation(async (_, init) => {
    const { req_0, comm } = JSON.parse(String(init?.body));
    switch (req_0.method) {
      case 'GetSingerDetail': return rpc({ singer_list: [{ basic_info: { name: 'A' } }] });
      case 'GetAlbumList': return comm.ct === 24 ? rpc({ albumList: [{ mid: 'A' }] }) : rpc({}, 104403);
      case 'GetAlbumSongList': return comm.ct === 24 ? rpc({ songList: [track] }) : rpc({}, 104403);
      case 'get_song_detail_yqq': return rpc({ track_info: track });
      case 'GetPlayLyricInfo': return comm.ct === 24 ? rpc({ lyric: encoded('夜'), roma: encoded('ye') }) : rpc({}, 104403);
      default: return rpc({});
    }
  });
  expect((await provider.getArtistDetail('Singer')).albums[0].id).toBe('A');
  expect((await provider.getAlbumDetail('A')).tracks[0].id).toBe(track.mid);
  expect(await provider.getLyrics(track.mid)).toMatchObject([{ romanization: 'ye' }]);
  const retries = fetchImpl.mock.calls.map((_, i) => body(i)).filter(b => b.comm.ct === 24);
  expect(retries.map(b => b.req_0.method)).toEqual(['GetAlbumList', 'GetAlbumSongList', 'GetPlayLyricInfo']);
  expect(retries[2].req_0.param).toMatchObject({ songID: 123, roma: 1 });
  for (const [, init] of fetchImpl.mock.calls) {
    if (JSON.parse(String(init?.body)).comm.ct === 24) expect(new Headers(init?.headers).has('cookie')).toBe(false);
  }
});

it('deduplicates playlist rows and caches file metadata for stream requests until expiry', async () => {
  const { provider, fetchImpl, body } = fixture({ ...session, extra: { encryptUin: 'enc' } });
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  try {
    fetchImpl.mockResolvedValueOnce(rpc({ songlist: [track, track] })).mockImplementation(async (_, init) =>
      JSON.parse(String(init?.body)).req_0.method === 'get_song_detail_yqq' ? rpc({ track_info: track }) :
        rpc({ midurlinfo: [{ purl: 'C400FileId.m4a' }] }));
    expect(await provider.getPlaylistTracks('1')).toHaveLength(1);
    expect(body(0).req_0.param.enc_host_uin).toBe('enc');
    await provider.resolveRawStream(track.mid, 'standard');
    await provider.resolveRawStream(track.mid, 'standard');
    expect(body(1).req_0.param.filename).toEqual(['C400FileIdFileId.m4a']);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    now.mockReturnValue(Date.now() + 1800001);
    await provider.resolveRawStream(track.mid, 'standard');
    expect(body(3).req_0.method).toBe('get_song_detail_yqq');
  } finally { now.mockRestore(); }
});

it('stops all vkey retries on -1314', async () => {
  const { provider, fetchImpl } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track })).mockResolvedValueOnce(rpc({ midurlinfo: [{ result: -1314 }] }));
  await expect(provider.resolveRawStream(track.mid, 'hires')).rejects.toMatchObject({
    code: 'UNAVAILABLE_TRACK', message: expect.stringContaining('版权')
  });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('exhausts UrlGetVkey before Android filename, automatic and Web CgiGetVkey', async () => {
  const { provider, fetchImpl, body } = fixture(session);
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track })).mockResolvedValueOnce(rpc({}))
    .mockResolvedValueOnce(rpc({})).mockResolvedValueOnce(rpc({}))
    .mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'C400FileId.m4a' }] }));
  expect((await provider.resolveRawStream(track.mid, 'standard')).quality).toBe('standard');
  expect(body(1).req_0.method).toBe('UrlGetVkey');
  expect(body(2).req_0).toMatchObject({ method: 'CgiGetVkey', param: { filename: ['C400FileId.m4a'] } });
  expect(body(3).req_0.param.filename).toBeUndefined();
  expect(body(4).comm.ct).toBe(24);
  expect(body(4).req_0.param.loginflag).toBe(0);
});

it.each([403, 404, 410, 500, 0])('probes RS01 before serving it (status %i)', async status => {
  const { provider, fetchImpl, body } = fixture();
  fetchImpl.mockResolvedValueOnce(rpc({ track_info: track }))
    .mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'RS01FileId.flac?k=1' }] }));
  if (status) fetchImpl.mockResolvedValueOnce(new Response(null, { status }));
  else fetchImpl.mockRejectedValueOnce(new Error('timeout'));
  fetchImpl.mockResolvedValueOnce(rpc({ midurlinfo: [{ purl: 'F000FileId.flac?k=1' }] }));
  const stream = await provider.resolveRawStream(track.mid, 'hires');
  expect(fetchImpl.mock.calls[2][1]?.method).toBe('HEAD');
  expect(new Headers(fetchImpl.mock.calls[2][1]?.headers).get('Referer')).toBe('https://y.qq.com/');
  const downgrade = [403, 404, 410].includes(status);
  if (downgrade) expect(body(3).req_0.param.filename).toEqual(['F000FileIdFileId.flac']);
  expect(stream.quality).toBe(downgrade ? 'lossless' : 'hires');
  expect(stream.fallbackUrls).toContain(stream.url.replace('isure.', 'ws.'));
  expect(stream.fallbackUrls).toContain(stream.url.replace('https:', 'http:'));
});

it('getHomeDiscover loads personalized daily tracks when logged in, maps object covers, dedupes rows, and rotates curated offset', async () => {
  const { provider, fetchImpl, body } = fixture(session);
  const feedItem = (id: number, cover: Record<string, string>) => ({
    Playlist: { basic: { tid: id, title: `歌单${id}`, cover, song_cnt: 12 } }
  });
  const curatedFroms: number[] = [];
  let dailyCall = 0;
  fetchImpl.mockImplementation(async (_url, init) => {
    const req = JSON.parse(String(init?.body)).req_0;
    if (req.method === 'uniform_get_Dissinfo') {
      dailyCall++;
      return dailyCall === 1
        ? rpc({ songlist: [{ mid: 'DailyA', title: '日推A' }, { mid: 'DailyA', title: '重复A' }] })
        : rpc({ songlist: [] });
    }
    if (req.method === 'get_new_song_info') {
      return rpc({ songlist: [{ mid: 'NewSong', title: '新歌' }] });
    }
    if (req.method === 'GetRecommendFeed') {
      if (req.param.From === 0) {
        return rpc({ List: dailyCall <= 1 ? [feedItem(101, { big_url: 'http://p.qpic.cn/big.jpg' })] : [] });
      }
      curatedFroms.push(req.param.From);
      return rpc({
        List: dailyCall <= 1
          ? [feedItem(101, { default_url: 'http://p.qpic.cn/dup.jpg' }), feedItem(202, { default_url: 'http://p.qpic.cn/def.jpg' })]
          : []
      });
    }
    return rpc({});
  });

  const first = await provider.getHomeDiscover();
  expect(first.dailyIsPersonalized).toBe(true);
  expect(first.dailyTracks.map(t => t.id)).toEqual(['DailyA']);
  expect(first.recommendPlaylists).toEqual([
    expect.objectContaining({ id: '101', coverUrl: 'https://p.qpic.cn/big.jpg' })
  ]);
  expect(first.curatedPlaylists).toEqual([
    expect.objectContaining({ id: '202', coverUrl: 'https://p.qpic.cn/def.jpg' })
  ]);
  expect(body(0).req_0).toMatchObject({ module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo', param: { dirid: 202 } });
  expect(curatedFroms[0]).toBe(12);

  const second = await provider.getHomeDiscover();
  expect(second.dailyIsPersonalized).toBe(false);
  expect(second.dailyTracks.map(t => t.id)).toEqual(['NewSong']);
  expect(curatedFroms[1]).toBe(24);
});

it('getHomeDiscover falls back from new song to toplist 26 when anonymous', async () => {
  const { provider, fetchImpl, body } = fixture();
  fetchImpl
    .mockRejectedValueOnce(new Error('down'))
    .mockResolvedValueOnce(rpc({ List: [] }))
    .mockResolvedValueOnce(rpc({ List: [] }))
    .mockResolvedValueOnce(rpc({ songInfoList: [{ mid: 'TopSong', title: '热歌' }] }));

  const data = await provider.getHomeDiscover();
  expect(data.dailyIsPersonalized).toBe(false);
  expect(data.dailyTracks.map(t => t.id)).toEqual(['TopSong']);
  expect(body(3).req_0).toMatchObject({ module: 'musicToplist.ToplistInfoServer', method: 'GetDetail', param: { topId: 26 } });
});

it('getPersonalFm rotates radar pages, retries page 1 on empty, filters dismissed IDs, enforces 200 cap, and resets on logout', async () => {
  const { provider, fetchImpl, body } = fixture(session);
  fetchImpl.mockResolvedValueOnce(rpc({ VecSongs: [{ Track: { mid: 'Radar1', title: '雷达1' } }, { Track: { mid: 'Radar2', title: '雷达2' } }] }));
  const batch1 = await provider.getPersonalFm();
  expect(batch1.map(t => t.id)).toEqual(['Radar1', 'Radar2']);
  expect(body(0).req_0).toMatchObject({ module: 'music.recommend.TrackRelationServer', method: 'GetRadarSong', param: { Page: 1 } });

  await provider.trashPersonalFm('Radar1');
  fetchImpl
    .mockResolvedValueOnce(rpc({ VecSongs: [] }))
    .mockResolvedValueOnce(rpc({ VecSongs: [{ Track: { mid: 'Radar1', title: '雷达1' } }, { Track: { mid: 'Radar3', title: '雷达3' } }] }));
  const batch2 = await provider.getPersonalFm();
  expect(body(1).req_0.param.Page).toBe(2);
  expect(body(2).req_0.param.Page).toBe(1);
  expect(batch2.map(t => t.id)).toEqual(['Radar3']);

  for (let i = 0; i < 200; i++) {
    await provider.trashPersonalFm(`Evict${i}`);
  }
  fetchImpl.mockResolvedValueOnce(rpc({ VecSongs: [{ Track: { mid: 'Radar1', title: '雷达1' } }, { Track: { mid: 'Evict199', title: '保留屏蔽' } }] }));
  const batch3 = await provider.getPersonalFm();
  expect(batch3.map(t => t.id)).toEqual(['Radar1']);

  await provider.logout();
  fetchImpl.mockResolvedValueOnce(rpc({ VecSongs: [{ Track: { mid: 'Evict199', title: '恢复推荐' } }] }));
  const afterLogout = await provider.getPersonalFm();
  expect(body(4).req_0.param.Page).toBe(1);
  expect(afterLogout.map(t => t.id)).toEqual(['Evict199']);
});

it('游客专辑缺失曲目时只补充同一专辑的公开搜索结果', async()=>{
 const {provider,fetchImpl}=fixture();
 fetchImpl.mockResolvedValueOnce(rpc({basicInfo:{albumName:'夜'}})).mockResolvedValueOnce(rpc({},104403))
 .mockResolvedValueOnce(rpc({body:{song:{list:[{...track,album:{mid:'AB'}},{...track,mid:'Other',album:{mid:'XX'}}]}}}));
 expect((await provider.getAlbumDetail('AB')).tracks.map(t=>t.id)).toEqual(['SongId']);
});
