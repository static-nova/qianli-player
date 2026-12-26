import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QianliAPI } from '@shared/ipc-channels';
import type {
  AlbumDetailData,
  AppResult,
  ArtistDetailData,
  CloudTracksPage,
  HotSearchItem,
  RecentTrackEntry,
  SearchPageResult,
  SearchSuggestResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import { extractAmbientColors } from '@renderer/audio/cover-palette';
import { useAuthStore } from '@renderer/stores/auth-store';
import { playPagedTrack, filterPlaylistTracks, PLAYLIST_PAGE_SIZE, useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

function makeTrack(id: string): UnifiedTrack {
  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    title: `Song ${id}`,
    artists: ['Artist'],
    album: 'Album',
    coverUrl: '',
    durationMs: 200_000,
    playable: true
  };
}

function makePlaylist(id: string, overrides: Partial<UnifiedPlaylist> = {}): UnifiedPlaylist {
  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    name: `Playlist ${id}`,
    description: '',
    coverUrl: '',
    trackCount: 10,
    ...overrides
  };
}

function createMockApi(overrides: Partial<QianliAPI> = {}): QianliAPI {
  return {
    minimizeWindow: vi.fn(async () => {}),
    toggleMaximizeWindow: vi.fn(async () => {}),
    closeWindow: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    getAllAuthStatus: vi.fn(async () => ({
      ok: true,
      data: { ...useAuthStore.getInitialState().statuses, netease: { provider: 'netease' as const, loggedIn: false } }
    })),
    startQrLogin: vi.fn(async () => ({ ok: false })),
    cancelQrLogin: vi.fn(async () => ({ ok: true, data: true })),
    pollQrLogin: vi.fn(async () => ({ ok: false })),
    setManualCookie: vi.fn(async () => ({ ok: false })),
    logout: vi.fn(async () => ({ ok: false })),
    getPlaylists: vi.fn(async () => ({ ok: true, data: [] })),
    getPlaylistTracks: vi.fn(async () => ({ ok: true, data: [] })),
    getLikedTrackIds: vi.fn(async () => ({ ok: true, data: [] })),
    toggleLikeTrack: vi.fn(async (_p, _id, liked) => ({ ok: true, data: liked })),
    addTrackToPlaylist: vi.fn(async () => ({ ok: true, data: true })),
    getHomeDiscover: vi.fn(async () => ({
      ok: true,
      data: {
        dailyTracks: [],
        dailyIsPersonalized: false,
        recommendPlaylists: [],
        curatedPlaylists: [],
        updatedAt: Date.now()
      }
    })),
    searchTracks: vi.fn(async () => ({ ok: true, data: [] })),
    searchComposite: vi.fn(async (_kw, type) => ({
      ok: true,
      data: { type, tracks: [], playlists: [], albums: [], artists: [], total: 0, hasMore: false }
    })),
    getSearchSuggestions: vi.fn(async () => ({
      ok: true,
      data: { keywords: [], songs: [], artists: [], albums: [], playlists: [] }
    })),
    getHotSearches: vi.fn(async () => ({ ok: true, data: [] })),
    getArtistDetail: vi.fn(async () => ({ ok: false })),
    getAlbumDetail: vi.fn(async () => ({ ok: false })),
    getToplists: vi.fn(async () => ({ ok: true, data: [] })),
    getPersonalFm: vi.fn(async () => ({ ok: true, data: [] })),
    trashPersonalFm: vi.fn(async () => ({ ok: true, data: true })),
    getUserCloud: vi.fn(async () => ({
      ok: true,
      data: { tracks: [], count: 0, sizeBytes: 0, maxSizeBytes: 0, hasMore: false }
    })),
    getRecentPlayed: vi.fn(async () => ({ ok: true, data: [] })),
    scrobbleTrack: vi.fn(async () => ({ ok: true, data: true })),
    resolveShareUrl: vi.fn(async () => ({ ok: false })),
    getTrackStream: vi.fn(async () => ({ ok: false })),
    getTrackLyrics: vi.fn(async () => ({ ok: true, data: [] })),
    loadState: vi.fn(async () => ({ ok: true, data: null })),
    saveState: vi.fn(async () => ({ ok: true })),
    saveStateSync: vi.fn(() => true),
    onMediaAction: vi.fn(() => () => {}),
    onAuthUpdated: vi.fn(() => () => {}),
    ...overrides
  } as QianliAPI;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useLibraryStore.setState(useLibraryStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useUiStore.setState(useUiStore.getInitialState(), true);
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
});

describe('library-store', () => {


  it('两平台并发刷新不互相覆盖，退出单个平台保留另一平台的列表和导航', async () => {
    const a = makePlaylist('7', { isLiked: true });
    const b = makePlaylist('7', { provider: 'qq', uid: 'qq:7', isLiked: true });
    const api = createMockApi({
      getPlaylists: async provider => ({ ok: true, data: [provider === 'qq' ? b : a] }),
      getLikedTrackIds: async provider => ({ ok: true, data: [provider === 'qq' ? '9' : '8'] })
    });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    await Promise.all([lib.fetchPlaylists('netease'), lib.fetchPlaylists('qq'),
      lib.fetchLikedIds('netease'), lib.fetchLikedIds('qq')]);
    expect(useLibraryStore.getState()).toMatchObject({
      playlists: { netease: [a], qq: [b] }, likedIds: { netease: ['8'], qq: ['9'] },
      loadingPlaylists: { netease: false, qq: false }
    });
    await lib.selectPlaylist(b);
    await lib.selectPlaylist(a);
    lib.clearPrivateLibrary('qq');
    expect(useLibraryStore.getState()).toMatchObject({
      playlists: { netease: [a], qq: [] }, likedIds: { netease: ['8'], qq: [] }, activePlaylist: a
    });
    expect(useUiStore.getState().navHistory.filter(e => e.view === 'playlist').map(e => e.key)).toEqual([a.uid]);
  });

  it('QQ 退出不会取消网易云在途红心写入，也不影响已缓存的网易云歌单后退', async () => {
    const api = createMockApi();
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    const ui = useUiStore.getState();
    const pending = lib.toggleLikeTrack(makeTrack('123'));
    lib.clearPrivateLibrary('qq');
    expect(await pending).toBe(true);
    expect(useLibraryStore.getState().likingTrackUid).toBeNull();
    await lib.selectPlaylist(makePlaylist('53'));
    ui.setActiveView('home');
    lib.clearPrivateLibrary('qq');
    ui.goBack();
    expect(useLibraryStore.getState().activePlaylist?.uid).toBe('netease:53');
    expect(api.getPlaylistTracks).toHaveBeenCalledTimes(1);
  });

  it('不向 QQ 只读曲库写入，不把 QQ 曲目加入同 ID 的网易云歌单', async () => {
    const write = vi.fn();
    const api = createMockApi({
      createPlaylist: write, deletePlaylist: write, renamePlaylist: write,
      removeTrackFromPlaylist: write, toggleSubscribePlaylist: write,
      toggleLikeTrack: write, addTrackToPlaylist: write
    });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    const track: UnifiedTrack = { ...makeTrack('9'), provider: 'qq', uid: 'qq:9' };
    const list = makePlaylist('5', { provider: 'qq', uid: 'qq:5', isMine: true });
    const target = makePlaylist('5', { isMine: true });
    expect(await lib.addTrackToPlaylist(target, track)).toBe(false);
    expect(await lib.removeTrackFromPlaylist(target, track)).toBe(false);
    expect(await lib.addTrackToPlaylist(list, track)).toBe(false);
    expect(await lib.toggleLikeTrack(track)).toBe(false);
    expect(await lib.createPlaylist('test', false, 'qq')).toBeNull();
    expect(await lib.renamePlaylist('5', 'test', 'qq')).toBe(false);
    expect(await lib.deletePlaylist('5', 'qq')).toBe(false);
    expect(await lib.toggleSubscribePlaylist(list, true)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('同 ID 歌手和专辑支持跨平台后退和前进，复用对应平台的详情', async () => {
    const api = createMockApi({
      getAlbumDetail: async (id, provider = 'netease') => ({ ok: true, data: {
        album: { id, uid: provider + ':' + id, provider, name: provider, artist: 'A', coverUrl: '' },
        tracks: [], description: ''
      } }),
      getArtistDetail: async (id, provider = 'netease') => ({ ok: true, data: {
        artist: { id, uid: provider + ':' + id, provider, name: provider, avatarUrl: '' },
        hotTracks: [], albums: [], briefDesc: ''
      } })
    });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    const ui = useUiStore.getState();
    await lib.openArtist('555', 'netease');
    await lib.openArtist('555', 'qq');
    await lib.openAlbum('555', 'netease');
    await lib.openAlbum('555', 'qq');
    expect(useUiStore.getState().navHistory.slice(-4).map(entry => entry.key))
      .toEqual(['netease:555', 'qq:555', 'netease:555', 'qq:555']);
    ui.goBack();
    expect(useLibraryStore.getState().activeAlbum?.album.name).toBe('netease');
    ui.goBack();
    expect(useLibraryStore.getState().activeArtist?.artist.name).toBe('qq');
    ui.goBack();
    expect(useLibraryStore.getState().activeArtist?.artist.name).toBe('netease');
    ui.goForward();
    expect(useLibraryStore.getState().activeArtist?.artist.name).toBe('qq');
  });

  it('聚合搜索保留成功平台和失败提示，切换单平台恢复分页、热搜与联想来源', async () => {
    const song = makeTrack('7');
    const api = createMockApi({
      searchTracks: vi.fn(async () => ({ ok: true, data: [song], failedProviders: ['qq' as const] }))
    });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    await lib.setSearchFilter('all');
    await lib.executeSearch('song');
    expect(api.searchTracks).toHaveBeenCalledWith('song', 'all', 30);
    expect(useLibraryStore.getState()).toMatchObject({
      searchFilter: 'all', searchResults: [song], searchFailedProviders: ['qq'], searchHasMore: false
    });
    await lib.setSearchFilter('qq');
    expect(useLibraryStore.getState().searchFailedProviders).toEqual([]);
    expect(api.searchComposite).toHaveBeenCalledWith('song', 'song', 30, 0, 'qq');
    await lib.fetchHotSearches();
    await lib.fetchSearchSuggestions('song');
    expect(api.getHotSearches).toHaveBeenCalledWith('qq');
    expect(api.getSearchSuggestions).toHaveBeenCalledWith('song', 'qq');
  });

  it('切换榜单时清空旧数据，迟到响应不能覆盖后选来源', async () => {
    const charts = [makePlaylist('1'), makePlaylist('1', { provider: 'qq', uid: 'qq:1' })];
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const api = createMockApi({
      getToplists: async provider => {
        if (provider === 'qq') await pending;
        return { ok: true, data: [{ playlist: charts[provider === 'qq' ? 1 : 0], previewTracks: [] }] };
      }
    });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    await lib.fetchToplists(true, 'netease');
    lib.syncActiveProvider('qq');
    const slow = lib.fetchToplists(false, 'qq');
    expect(useLibraryStore.getState().toplists).toEqual([]);
    lib.syncActiveProvider('netease');
    await lib.fetchToplists(false, 'netease');
    finish();
    await slow;
    expect(useLibraryStore.getState().toplists[0].playlist.uid).toBe('netease:1');
    expect(useLibraryStore.getState().toplistsByProvider.qq[0].playlist.uid).toBe('qq:1');
  });

  it('详情使用带来源的导航键，避免覆盖同 ID 的歌单、专辑和歌手', async () => {
    vi.stubGlobal('window', { qianliAPI: createMockApi() });
    const lib = useLibraryStore.getState();
    await lib.selectPlaylist(makePlaylist('5'));
    await lib.openArtist('5');
    await lib.openAlbum('5');
    expect(useUiStore.getState().navHistory.slice(-3).map(entry => entry.key))
      .toEqual(['netease:5', 'netease:5', 'netease:5']);
  });

  it('拒绝向他人歌单写入或删除曲目', async () => {
    const api = createMockApi({ removeTrackFromPlaylist: vi.fn(async () => ({ ok: true, data: true })) });
    vi.stubGlobal('window', { qianliAPI: api });
    const list = makePlaylist('5', { isMine: false });
    const lib = useLibraryStore.getState();
    expect(await lib.addTrackToPlaylist(list, makeTrack('5'))).toBe(false);
    expect(await lib.removeTrackFromPlaylist(list, makeTrack('5'))).toBe(false);
    expect(api.addTrackToPlaylist).not.toHaveBeenCalled();
    expect(api.removeTrackFromPlaylist).not.toHaveBeenCalled();
  });

  it('联网刷新与 IPC 过期事件只清理一次私有曲库，离线时予以保留', async () => {
    const auth = useAuthStore.getState();
    const expired = { provider: 'netease' as const, loggedIn: false, expired: true };
    let offline = true;
    vi.stubGlobal('window', { qianliAPI: createMockApi({
      getAllAuthStatus: async () => ({ ok: true, data: {
        ...useAuthStore.getInitialState().statuses,
        netease: offline ? { provider: 'netease', loggedIn: false, offline: true } : expired
      } })
    }) });
    auth.updateStatus({ provider: 'netease', loggedIn: true });
    useLibraryStore.setState({ activePlaylist: makePlaylist('1'), activeTracks: [makeTrack('1')],
      cloudTracks: [makeTrack('2')] });
    const epoch = useLibraryStore.getState().accountEpoch;
    await auth.refreshAll();
    expect(useLibraryStore.getState().cloudTracks).toHaveLength(1);
    offline = false;
    await auth.refreshAll();
    expect(useLibraryStore.getState()).toMatchObject({ activePlaylist: null, activeTracks: [], cloudTracks: [] });
    auth.updateStatus(expired);
    expect(useLibraryStore.getState().accountEpoch).toBe(epoch + 1);
  });

  it('云盘整页重复或过滤无效项时按原始偏移取到末页', async () => {
    const first = Array.from({ length: 50 }, (_, i) => makeTrack(String(i)));
    const offsets: number[] = [];
    vi.stubGlobal('window', { qianliAPI: createMockApi({
      getUserCloud: async (_n, offset = 0) => {
        offsets.push(offset);
        return { ok: true, data: {
          tracks: offset < 100 ? first : offset === 100 ? [] : [makeTrack('last')],
          nextOffset: offset < 150 ? offset + 50 : 151, count: 151,
          sizeBytes: 0, maxSizeBytes: 0, hasMore: offset < 150
        } };
      }
    }) });
    await useLibraryStore.getState().fetchUserCloud();
    await useLibraryStore.getState().loadAllCloudTracks();
    expect(offsets).toEqual([0, 50, 100, 150]);
    expect(useLibraryStore.getState().cloudTracks.map(t => t.id)).toEqual([...first.map(t => t.id), 'last']);
    expect(useLibraryStore.getState().cloudMeta.hasMore).toBe(false);
  });

  it('云盘空页无进展时停止自动翻页并保留重试入口', async () => {
    vi.stubGlobal('window', { qianliAPI: createMockApi({
      getUserCloud: async (_n, offset = 0) => ({ ok: true, data: {
        tracks: offset ? [] : [makeTrack('1')], count: 3, sizeBytes: 0, maxSizeBytes: 0, hasMore: true
      } })
    }) });
    await useLibraryStore.getState().fetchUserCloud();
    await useLibraryStore.getState().loadAllCloudTracks();
    expect(useLibraryStore.getState().cloudMeta.hasMore).toBe(true);
    expect(useUiStore.getState().toast?.message).toContain('重试');
  });

  it('按来源读取发现页和榜单，并复用同一来源的缓存', async () => {
    const api = createMockApi({ getToplists: vi.fn(async () => ({
      ok: true, data: [{ playlist: makePlaylist('55'), previewTracks: [] }]
    })) });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    await lib.fetchHomeDiscover();
    await lib.fetchHomeDiscover();
    await lib.fetchToplists();
    await lib.fetchToplists();
    expect(api.getHomeDiscover).toHaveBeenCalledWith('netease');
    expect(api.getHomeDiscover).toHaveBeenCalledTimes(1);
    expect(api.getToplists).toHaveBeenCalledWith('netease');
    expect(api.getToplists).toHaveBeenCalledTimes(1);
  });

  it('首页换一批在接口连续返回相同内容时轮换首屏，保留完整列表', async () => {
    const tracks = Array.from({ length: 9 }, (_, i) => makeTrack(String(i)));
    const lists = Array.from({ length: 12 }, (_, i) => makePlaylist(String(i)));
    const data = {
      dailyTracks: tracks, dailyIsPersonalized: true,
      recommendPlaylists: lists, curatedPlaylists: lists, updatedAt: Date.now()
    };
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getHomeDiscover: async () => ({ ok: true, data }) }) });
    useLibraryStore.setState({ homeDiscover: data });
    useUiStore.setState({ sidebarCollapsed: false });
    const lib = useLibraryStore.getState();
    for (const start of [3, 6, 0]) {
      const pending = lib.fetchHomeDiscover('next');
      expect(useLibraryStore.getState().homePreview?.dailyTracks[0]).toEqual(tracks[start]);
      await pending;
      const batch = useLibraryStore.getState().homePreview!;
      expect(batch.dailyTracks[0]).toEqual(tracks[start]);
      expect(batch.dailyTracks).toHaveLength(9);
      expect(useLibraryStore.getState().homeDiscover?.dailyTracks).toEqual(tracks);
      if (start === 3) {
        expect(batch.recommendPlaylists.slice(0, 5)).toEqual(lists.slice(5, 10));
        expect(batch.curatedPlaylists.slice(0, 5)).toEqual(lists.slice(5, 10));
      }
    }
  });

  it('首页换一批优先展示新曲目，未返回的歌单分区仍可用', async () => {
    const data = {
      dailyTracks: [makeTrack('1'), makeTrack('2')], dailyIsPersonalized: false,
      recommendPlaylists: [makePlaylist('10')], curatedPlaylists: [], updatedAt: Date.now()
    };
    useLibraryStore.setState({ homeDiscover: data });
    const updated = { ...data, dailyTracks: [...data.dailyTracks, makeTrack('3')], recommendPlaylists: [] };
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getHomeDiscover: async () => ({ ok: true, data: updated }) }) });
    await useLibraryStore.getState().fetchHomeDiscover('next');
    const batch = useLibraryStore.getState().homePreview!;
    expect(batch.dailyTracks[0].id).toBe('3');
    expect(batch.recommendPlaylists).toEqual(data.recommendPlaylists);
  });

  it('换一批没有可替换内容时保留原推荐并提示', async () => {
    const data = {
      dailyTracks: [makeTrack('1')], dailyIsPersonalized: true,
      recommendPlaylists: [], curatedPlaylists: [], updatedAt: Date.now()
    };
    vi.stubGlobal('window', { qianliAPI: createMockApi() });
    useLibraryStore.setState({ homeDiscover: data });
    await useLibraryStore.getState().fetchHomeDiscover('next');
    expect(useLibraryStore.getState().homeDiscover?.dailyTracks).toEqual(data.dailyTracks);
    expect(useUiStore.getState().toast?.message).toContain('暂无更多推荐');
  });

  it('私人 FM 手动换一批遇到相同歌曲时切换展示曲目', async () => {
    const tracks = [makeTrack('1'), makeTrack('2'), makeTrack('3')];
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPersonalFm: async () => ({ ok: true, data: tracks }) }) });
    useLibraryStore.setState({ fmTracks: tracks });
    await useLibraryStore.getState().fetchPersonalFm(false);
    expect(useLibraryStore.getState().fmTracks[0].id).toBe('2');
  });

  it('账号清理后旧的取消喜欢请求不能回滚', async () => {
    const api = createMockApi({ toggleLikeTrack: async () => ({ ok: false }) });
    vi.stubGlobal('window', { qianliAPI: api });
    useLibraryStore.setState({ likedIds: { ...useLibraryStore.getInitialState().likedIds, netease: ['1'] } });
    const lib = useLibraryStore.getState();
    const pending = lib.toggleLikeTrack(makeTrack('1'));
    lib.clearPrivateLibrary();
    await pending;
    expect(useLibraryStore.getState().likedIds.netease).toEqual([]);
  });

  it('全量加载等待当前分页请求并继续追加', async () => {
    const api = createMockApi({ getPlaylistTracks: async (_, __, limit, offset = 0) => ({
      ok: true, data: Array.from({ length: Math.min(limit!, 430 - offset) }, (_, i) => makeTrack(String(i + offset)))
    }) });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    await lib.selectPlaylist(makePlaylist('1', { trackCount: 430 }));
    await Promise.all([lib.loadMorePlaylistTracks(), lib.loadAllActivePlaylistTracks()]);
    expect(useLibraryStore.getState().activeTracks).toHaveLength(430);
  });

  it('clearPrivateLibrary 清空私密歌单与红心状态，并丢弃退出前在途的过期响应', async () => {
    let resolvePlaylists!: (v: AppResult<UnifiedPlaylist[]>) => void;
    let resolveLiked!: (v: AppResult<string[]>) => void;

    const mockApi = createMockApi({
      getPlaylists: vi.fn(
        () =>
          new Promise<AppResult<UnifiedPlaylist[]>>((resolve) => {
            resolvePlaylists = resolve;
          })
      ),
      getLikedTrackIds: vi.fn(
        () =>
          new Promise<AppResult<string[]>>((resolve) => {
            resolveLiked = resolve;
          })
      )
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    const pl = makePlaylist('99', { isLiked: true });
    useLibraryStore.setState({
      playlists: { ...useLibraryStore.getInitialState().playlists, netease: [pl] },
      likedIds: { ...useLibraryStore.getInitialState().likedIds, netease: ['101'] },
      activePlaylist: pl,
      activeTracks: [makeTrack('101')],
      activePlaylistHasMore: true
    });

    const p1 = useLibraryStore.getState().fetchPlaylists('netease');
    const p2 = useLibraryStore.getState().fetchLikedIds('netease');

    // 模拟退出登录触发清理
    useLibraryStore.getState().clearPrivateLibrary('netease');
    expect(useLibraryStore.getState().playlists.netease).toEqual([]);
    expect(useLibraryStore.getState().likedIds.netease).toEqual([]);
    expect(useLibraryStore.getState().activePlaylist).toBeNull();
    expect(useLibraryStore.getState().activeTracks).toEqual([]);
    expect(useLibraryStore.getState().activePlaylistHasMore).toBe(false);

    // 退出前的慢请求晚到时必须被丢弃，不能回写私密状态
    resolvePlaylists({ ok: true, data: [pl] });
    resolveLiked({ ok: true, data: ['101'] });
    await Promise.all([p1, p2]);

    expect(useLibraryStore.getState().playlists.netease).toEqual([]);
    expect(useLibraryStore.getState().likedIds.netease).toEqual([]);
  });

  it('同类歌单间后退和前进恢复对应内容，退出后清理旧歌单历史', async () => {
    vi.stubGlobal('window', { qianliAPI: createMockApi() });
    const lib = useLibraryStore.getState();
    const ui = useUiStore.getState();
    ui.setActiveView('home');
    await lib.selectPlaylist(makePlaylist('11'));
    await lib.selectPlaylist(makePlaylist('22'));
    ui.goBack();
    expect(useLibraryStore.getState().activePlaylist?.id).toBe('11');
    ui.goForward();
    expect(useLibraryStore.getState().activePlaylist?.id).toBe('22');
    lib.clearPrivateLibrary();
    ui.goBack();
    ui.goForward();
    expect(useLibraryStore.getState().activePlaylist).toBeNull();
  });

  it('睡眠计时结束后旧的歌单请求不能起播', async () => {
    vi.useFakeTimers();
    try {
      const api = createMockApi({ getPlaylistTracks: async () => ({ ok: true, data: [makeTrack('5')] }) });
      vi.stubGlobal('window', { qianliAPI: api });
      const play = vi.spyOn(usePlayerStore.getState(), 'playTrack').mockResolvedValue(undefined);
      usePlayerStore.getState().setSleepTimer(1);
      const pending = useLibraryStore.getState().playPlaylistDirect(makePlaylist('5'));
      vi.advanceTimersByTime(60000);
      await pending;
      expect(play).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('点歌时保留已载入曲目并自动补全后续页', async () => {
    const tracks = Array.from({ length: 201 }, (_, i) => makeTrack(String(i)));
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks: async (_, __, limit, offset = 0) => {
      if (offset) await wait;
      return { ok:true, data: tracks.slice(offset, offset + limit!) };
    } }) });
    const lib = useLibraryStore.getState();
    await lib.selectPlaylist(makePlaylist('8', { trackCount: 201 }));
    const list = useLibraryStore.getState().activeTracks;
    vi.spyOn(usePlayerStore.getState(), 'playTrack').mockImplementation(async (_, queue) => {
      usePlayerStore.setState({ queue: queue ?? [], currentIndex: 199 });
    });
    playPagedTrack(list[199], list);
    expect(usePlayerStore.getState().queue).toHaveLength(200);
    finish();
    await lib.loadAllActivePlaylistTracks();
    expect(usePlayerStore.getState().queue).toHaveLength(201);
  });

  it('歌单列表数量过期时采用详情分页总数', async () => {
    const tracks = Array.from({ length: 201 }, (_, i) => makeTrack(String(i)));
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks: async (_, __, limit, offset = 0) => ({
      ok: true, total: tracks.length, data: tracks.slice(offset, offset + limit!)
    }) }) });
    const lib = useLibraryStore.getState();
    await lib.selectPlaylist(makePlaylist('8', { trackCount: 200 }));
    await lib.loadAllActivePlaylistTracks();
    expect(useLibraryStore.getState().activeTracks).toHaveLength(201);
  });

  it('直接播放长歌单时包含后续分页', async () => {
    const tracks = Array.from({ length: 230 }, (_, i) => makeTrack(String(i)));
    const api = createMockApi({ getPlaylistTracks: async (_, __, limit, offset = 0) => ({
      ok: true, data: tracks.slice(offset, offset + limit!)
    }) });
    vi.stubGlobal('window', { qianliAPI: api });
    const play = vi.spyOn(usePlayerStore.getState(), 'playTrack').mockResolvedValue(undefined);
    await useLibraryStore.getState().playPlaylistDirect(makePlaylist('8', { trackCount: 230 }));
    expect(play.mock.calls[0][1]).toHaveLength(230);
  });

  it('playPlaylistDirect 使用序号门控，慢响应歌单不会劫持后点击歌单的播放', async () => {
    let resolveSlow!: (v: AppResult<UnifiedTrack[]>) => void;
    const plSlow = makePlaylist('1');
    const plFast = makePlaylist('2');
    const slowTracks = [makeTrack('10')];
    const fastTracks = [makeTrack('20')];

    const mockApi = createMockApi({
      getPlaylistTracks: vi.fn((_p, id) => {
        if (id === '1') {
          return new Promise<AppResult<UnifiedTrack[]>>((resolve) => {
            resolveSlow = resolve;
          });
        }
        return Promise.resolve<AppResult<UnifiedTrack[]>>({ ok: true, data: fastTracks });
      })
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    const playTrackSpy = vi
      .spyOn(usePlayerStore.getState(), 'playTrack')
      .mockResolvedValue(undefined);

    const slowTask = useLibraryStore.getState().playPlaylistDirect(plSlow);
    const fastTask = useLibraryStore.getState().playPlaylistDirect(plFast);
    await fastTask;

    expect(playTrackSpy).toHaveBeenCalledTimes(1);
    expect(playTrackSpy).toHaveBeenCalledWith(fastTracks[0], fastTracks, { sourceId: '2' });

    resolveSlow({ ok: true, data: slowTracks });
    await slowTask;

    expect(playTrackSpy).toHaveBeenCalledTimes(1);
  });

  it('toggleLikeTrack 并发红心时单曲失败仅回滚该曲目，不抹除另一首曲目的乐观更新', async () => {
    let resolveA!: (v: AppResult<boolean>) => void;
    let resolveB!: (v: AppResult<boolean>) => void;

    const trackA = makeTrack('100');
    const trackB = makeTrack('200');

    const mockApi = createMockApi({
      toggleLikeTrack: vi.fn((_p, id) => {
        if (id === '100') {
          return new Promise<AppResult<boolean>>((resolve) => {
            resolveA = resolve;
          });
        }
        return new Promise<AppResult<boolean>>((resolve) => {
          resolveB = resolve;
        });
      })
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    const taskA = useLibraryStore.getState().toggleLikeTrack(trackA);
    const taskB = useLibraryStore.getState().toggleLikeTrack(trackB);

    expect(useLibraryStore.getState().likedIds.netease).toEqual(['100', '200']);
    expect(useLibraryStore.getState().likingTrackUid).toBe(trackB.uid);

    // Track A 失败回滚：仅移除 100，保留 200 且不误清空 Track B 的 likingTrackUid
    resolveA({ ok: false, error: { code: 'NETWORK_ERROR', message: '网络异常' } });
    expect(await taskA).toBe(false);
    expect(useLibraryStore.getState().likedIds.netease).toEqual(['200']);
    expect(useLibraryStore.getState().likingTrackUid).toBe(trackB.uid);

    resolveB({ ok: true, data: true });
    expect(await taskB).toBe(true);
    expect(useLibraryStore.getState().likedIds.netease).toEqual(['200']);
    expect(useLibraryStore.getState().likingTrackUid).toBeNull();
  });

  it('executeSearch 解析分享链接失败时提示错误并提前返回，不再把 URL 当关键词搜索', async () => {
    const searchTracks = vi.fn(async () => ({ ok: true as const, data: [makeTrack('1')] }));
    const resolveShareUrl = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'INVALID_SHARE_URL' as const, message: '不支持的分享链接' }
    }));
    vi.stubGlobal('window', {
      qianliAPI: createMockApi({ searchTracks, resolveShareUrl })
    });

    await useLibraryStore.getState().executeSearch('https://example.com/bad-link');

    expect(resolveShareUrl).toHaveBeenCalledTimes(1);
    expect(searchTracks).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().searchResults).toEqual([]);
    expect(useUiStore.getState().toast?.message).toBe('不支持的分享链接');
  });

  it('中间页全重复或为空时仍加载后续歌曲', async () => {
    const getPlaylistTracks = vi.fn(async (_p, _id, _limit, offset) => ({
      ok: true as const, data: offset === 400 ? [] : [makeTrack(offset === 600 ? '2' : '1')]
    }));
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks }) });
    await useLibraryStore.getState().selectPlaylist(makePlaylist('888', { trackCount: 601 }));
    await useLibraryStore.getState().loadAllActivePlaylistTracks();
    expect(useLibraryStore.getState().activeTracks.map(t => t.id)).toEqual(['1', '2']);
    expect(getPlaylistTracks).toHaveBeenCalledTimes(4);
  });

  it('直接播放也跨过无新增曲目的中间页', async () => {
    const api = createMockApi({ getPlaylistTracks: async (_, __, ___, offset) => ({
      ok: true, data: [makeTrack(offset === 400 ? '2' : '1')]
    }) });
    vi.stubGlobal('window', { qianliAPI: api });
    const play = vi.spyOn(usePlayerStore.getState(), 'playTrack').mockResolvedValue(undefined);
    await useLibraryStore.getState().playPlaylistDirect(makePlaylist('888', { trackCount: 401 }));
    expect(play.mock.calls[0][1]?.map(t => t.id)).toEqual(['1', '2']);
  });

  it('支持大型歌单分页加载并去重追加曲目', async () => {
    const page1 = Array.from({ length: PLAYLIST_PAGE_SIZE }, (_, i) => makeTrack(String(i + 1)));
    const page2 = [
      makeTrack(String(PLAYLIST_PAGE_SIZE)), // 重复项应被去重
      makeTrack(String(PLAYLIST_PAGE_SIZE + 1)),
      makeTrack(String(PLAYLIST_PAGE_SIZE + 2))
    ];

    let finishPage!: () => void;
    const getPlaylistTracks = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: page1 })
      .mockImplementationOnce(() => new Promise((resolve) => {
        finishPage = () => resolve({ ok: true, data: page2 });
      }));
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks }) });

    const bigPl = makePlaylist('888', { trackCount: PLAYLIST_PAGE_SIZE + 2 });
    await useLibraryStore.getState().selectPlaylist(bigPl);

    expect(getPlaylistTracks).toHaveBeenNthCalledWith(1, 'netease', '888', PLAYLIST_PAGE_SIZE, 0);
    expect(useLibraryStore.getState().activeTracks).toHaveLength(PLAYLIST_PAGE_SIZE);
    expect(useLibraryStore.getState().loadingMoreTracks).toBe(true);
    finishPage();
    await useLibraryStore.getState().loadAllActivePlaylistTracks();
    expect(getPlaylistTracks).toHaveBeenCalledTimes(2);

    expect(getPlaylistTracks).toHaveBeenNthCalledWith(
      2,
      'netease',
      '888',
      PLAYLIST_PAGE_SIZE,
      PLAYLIST_PAGE_SIZE
    );
    expect(useLibraryStore.getState().activeTracks).toHaveLength(PLAYLIST_PAGE_SIZE + 2);
    expect(useLibraryStore.getState().activePlaylistHasMore).toBe(false);
  });

  it('openLikedPlaylist 在未登录时拦截并弹出登录框，不直接打开残留缓存歌单', async () => {
    const staleLiked = makePlaylist('777', { isLiked: true });
    useLibraryStore.setState({ playlists: { ...useLibraryStore.getInitialState().playlists, netease: [staleLiked] } });
    useAuthStore.setState({
      statuses: { ...useAuthStore.getInitialState().statuses, netease: { provider: 'netease', loggedIn: false } }
    });

    await useLibraryStore.getState().openLikedPlaylist();

    expect(useUiStore.getState().authModalProvider).toBe('netease');
    expect(useLibraryStore.getState().activePlaylist).toBeNull();
  });

  it('filterPlaylistTracks 支持歌名、歌手、专辑及多词组合检索，loadAllActivePlaylistTracks 自动补齐分页', async () => {
    const tracks: UnifiedTrack[] = [
      { ...makeTrack('1'), title: '两难', artists: ['加木'], album: '两难' },
      { ...makeTrack('2'), title: 'Beautiful World (Da Capo)', artists: ['宇多田ヒカル'], album: 'One Last Kiss' },
      { ...makeTrack('3'), title: 'Deep Green', artists: ['Christian Kuria'], album: 'Borderline' }
    ];

    expect(filterPlaylistTracks(tracks, '')).toHaveLength(3);
    expect(filterPlaylistTracks(tracks, '加木').map((t) => t.id)).toEqual(['1']);
    expect(filterPlaylistTracks(tracks, 'one last kiss').map((t) => t.id)).toEqual(['2']);
    expect(filterPlaylistTracks(tracks, 'christian borderline').map((t) => t.id)).toEqual(['3']);
    expect(filterPlaylistTracks(tracks, '不存在的词')).toEqual([]);

    const page1 = Array.from({ length: PLAYLIST_PAGE_SIZE }, (_, i) => makeTrack(String(i + 1)));
    const page2 = Array.from({ length: PLAYLIST_PAGE_SIZE }, (_, i) =>
      makeTrack(String(PLAYLIST_PAGE_SIZE + i + 1))
    );
    const page3 = [makeTrack(String(PLAYLIST_PAGE_SIZE * 2 + 1))];

    const getPlaylistTracks = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: page1 })
      .mockResolvedValueOnce({ ok: true, data: page2 })
      .mockResolvedValueOnce({ ok: true, data: page3 });
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks }) });

    const likedPl = makePlaylist('520', { isLiked: true, trackCount: PLAYLIST_PAGE_SIZE * 2 + 1 });
    await useLibraryStore.getState().selectPlaylist(likedPl);
    await useLibraryStore.getState().loadAllActivePlaylistTracks();
    expect(getPlaylistTracks).toHaveBeenCalledTimes(3);
    expect(useLibraryStore.getState().activeTracks).toHaveLength(PLAYLIST_PAGE_SIZE * 2 + 1);
    expect(useLibraryStore.getState().activePlaylistHasMore).toBe(false);
  });

  it('搜索历史支持去重前置、上限 12 条持久化以及单条删除与清空', async () => {
    const storageMap = new Map<string, string>();
    const mockLocalStorage = {
      getItem: vi.fn((k: string) => storageMap.get(k) ?? null),
      setItem: vi.fn((k: string, v: string) => {
        storageMap.set(k, v);
      }),
      removeItem: vi.fn((k: string) => {
        storageMap.delete(k);
      })
    };
    const searchComposite = vi.fn(async (_kw, type) => ({
      ok: true as const,
      data: { type, tracks: [], playlists: [], albums: [], artists: [], total: 0, hasMore: false }
    }));
    vi.stubGlobal('localStorage', mockLocalStorage);
    vi.stubGlobal('window', { qianliAPI: createMockApi({ searchComposite }) });

    for (let i = 1; i <= 13; i++) {
      await useLibraryStore.getState().executeSearch(`关键词${i}`);
    }
    expect(useLibraryStore.getState().searchHistory).toHaveLength(12);
    expect(useLibraryStore.getState().searchHistory[0]).toBe('关键词13');
    expect(useLibraryStore.getState().searchHistory).not.toContain('关键词1');

    // 重复搜索旧词时去重并前置
    await useLibraryStore.getState().executeSearch('关键词5');
    expect(useLibraryStore.getState().searchHistory).toHaveLength(12);
    expect(useLibraryStore.getState().searchHistory[0]).toBe('关键词5');
    expect(useLibraryStore.getState().searchHistory.filter((w) => w === '关键词5')).toHaveLength(1);

    // 单条删除与清空
    useLibraryStore.getState().removeSearchHistoryItem('关键词5');
    expect(useLibraryStore.getState().searchHistory).not.toContain('关键词5');
    useLibraryStore.getState().clearSearchHistory();
    expect(useLibraryStore.getState().searchHistory).toEqual([]);
  });

  it('全部来源聚合单曲，返回搜索页时恢复原来的来源和结果', async () => {
    const api = createMockApi({ searchTracks: vi.fn(async () => ({ ok: true, data: [makeTrack('4')] })) });
    vi.stubGlobal('window', { qianliAPI: api });
    const lib = useLibraryStore.getState();
    const ui = useUiStore.getState();
    ui.setActiveView('search');
    useLibraryStore.setState({ searchFilter: 'all' });
    await lib.executeSearch('A');
    expect(api.searchTracks).toHaveBeenCalledWith('A', 'all', 30);
    expect(useLibraryStore.getState().searchResults.map(track => track.id)).toEqual(['4']);
    ui.setActiveView('home');
    useLibraryStore.setState({ searchFilter: 'netease' });
    ui.goBack();
    expect(useLibraryStore.getState().searchFilter).toBe('all');
  });

  it('支持多分类搜索、loadMoreSearchResults 去重分页及 seq 竞态防护', async () => {
    let resolvePage2!: (v: AppResult<SearchPageResult>) => void;
    const album1: UnifiedAlbum = {
      uid: 'netease:a1',
      id: 'a1',
      provider: 'netease',
      name: '叶惠美',
      artist: '周杰伦',
      artistId: '6452',
      coverUrl: ''
    };
    const artist1: UnifiedArtist = {
      uid: 'netease:ar1',
      id: 'ar1',
      provider: 'netease',
      name: '周杰伦',
      avatarUrl: ''
    };

    const searchComposite = vi
      .fn()
      // 1. 首次单曲搜索
      .mockResolvedValueOnce({
        ok: true,
        data: {
          type: 'song',
          tracks: [makeTrack('1'), makeTrack('2')],
          playlists: [],
          albums: [],
          artists: [],
          total: 4,
          hasMore: true
        }
      })
      // 2. 加载更多单曲（含重复项 '2'）
      .mockResolvedValueOnce({
        ok: true,
        data: {
          type: 'song',
          tracks: [makeTrack('2'), makeTrack('3'), makeTrack('4')],
          playlists: [],
          albums: [],
          artists: [],
          total: 4,
          hasMore: false
        }
      })
      // 3. 切到专辑分类
      .mockResolvedValueOnce({
        ok: true,
        data: {
          type: 'album',
          tracks: [],
          playlists: [],
          albums: [album1],
          artists: [],
          total: 2,
          hasMore: true
        }
      })
      // 4. 专辑加载更多（挂起模拟慢响应）
      .mockImplementationOnce(
        () =>
          new Promise<AppResult<SearchPageResult>>((resolve) => {
            resolvePage2 = resolve;
          })
      )
      // 5. 慢分页未返回时切到歌手分类
      .mockResolvedValueOnce({
        ok: true,
        data: {
          type: 'artist',
          tracks: [],
          playlists: [],
          albums: [],
          artists: [artist1],
          total: 1,
          hasMore: false
        }
      });

    vi.stubGlobal('window', { qianliAPI: createMockApi({ searchComposite }) });

    await useLibraryStore.getState().executeSearch('周杰伦');
    expect(useLibraryStore.getState().searchResults.map((t) => t.id)).toEqual(['1', '2']);
    expect(useLibraryStore.getState().searchHasMore).toBe(true);

    await useLibraryStore.getState().loadMoreSearchResults();
    expect(searchComposite).toHaveBeenNthCalledWith(2, '周杰伦', 'song', 30, 2, 'netease');
    expect(useLibraryStore.getState().searchResults.map((t) => t.id)).toEqual(['1', '2', '3', '4']);
    expect(useLibraryStore.getState().searchHasMore).toBe(false);

    // 切换分类自动重搜
    useLibraryStore.getState().setSearchType('album');
    await vi.waitFor(() => {
      expect(useLibraryStore.getState().searchAlbums).toEqual([album1]);
    });

    // 发起慢分页请求，然后立刻切到 artist 分类
    const staleMore = useLibraryStore.getState().loadMoreSearchResults();
    useLibraryStore.getState().setSearchType('artist');
    await vi.waitFor(() => {
      expect(useLibraryStore.getState().searchArtists).toEqual([artist1]);
    });

    // 慢分页晚到后必须被 seq 丢弃，不能污染当前状态
    resolvePage2({
      ok: true,
      data: {
        type: 'album',
        tracks: [],
        playlists: [],
        albums: [{ ...album1, uid: 'netease:a2', id: 'a2', name: '范特西' }],
        artists: [],
        total: 2,
        hasMore: false
      }
    });
    await staleMore;
    expect(useLibraryStore.getState().searchType).toBe('artist');
    expect(useLibraryStore.getState().searchAlbums).toEqual([]);
    expect(useLibraryStore.getState().searchArtists).toEqual([artist1]);
  });

  it('fetchHotSearches 与 fetchSearchSuggestions 具备 seq 防竞态覆盖', async () => {
    let resolveSlowSuggest!: (v: AppResult<SearchSuggestResult>) => void;
    const hotItems: HotSearchItem[] = [{ searchWord: '晴天', score: 88888, content: '经典' }];
    const fastSuggest: SearchSuggestResult = {
      keywords: ['周杰伦'],
      songs: [],
      artists: [{ id: '6452', name: '周杰伦' }],
      albums: [],
      playlists: []
    };
    const slowSuggest: SearchSuggestResult = {
      keywords: ['旧联想'],
      songs: [],
      artists: [],
      albums: [],
      playlists: []
    };

    const getHotSearches = vi.fn(async () => ({ ok: true as const, data: hotItems }));
    const getSearchSuggestions = vi.fn((kw: string) => {
      if (kw === '周') {
        return new Promise<AppResult<SearchSuggestResult>>((resolve) => {
          resolveSlowSuggest = resolve;
        });
      }
      return Promise.resolve<AppResult<SearchSuggestResult>>({ ok: true, data: fastSuggest });
    });

    vi.stubGlobal('window', {
      qianliAPI: createMockApi({ getHotSearches, getSearchSuggestions })
    });

    await useLibraryStore.getState().fetchHotSearches();
    expect(getHotSearches).toHaveBeenCalledWith('netease');
    expect(useLibraryStore.getState().hotSearches).toEqual(hotItems);

    const slowTask = useLibraryStore.getState().fetchSearchSuggestions('周');
    const fastTask = useLibraryStore.getState().fetchSearchSuggestions('周杰伦');
    await fastTask;
    expect(useLibraryStore.getState().searchSuggest).toEqual(fastSuggest);

    expect(getSearchSuggestions).toHaveBeenLastCalledWith('周杰伦', 'netease');
    resolveSlowSuggest({ ok: true, data: slowSuggest });
    await slowTask;
    expect(useLibraryStore.getState().searchSuggest).toEqual(fastSuggest);
  });

  it('openArtist 与 openAlbum 具备 seq 竞态保护，防止慢响应覆盖后打开的页面', async () => {
    let resolveSlowArtist!: (v: AppResult<ArtistDetailData>) => void;
    let resolveSlowAlbum!: (v: AppResult<AlbumDetailData>) => void;

    const fastArtist: ArtistDetailData = {
      artist: { uid: 'netease:2', id: '2', provider: 'netease', name: '快歌手', avatarUrl: '' },
      briefDesc: '快简介',
      hotTracks: [makeTrack('20')],
      albums: []
    };
    const slowArtist: ArtistDetailData = {
      artist: { uid: 'netease:1', id: '1', provider: 'netease', name: '慢歌手', avatarUrl: '' },
      briefDesc: '慢简介',
      hotTracks: [makeTrack('10')],
      albums: []
    };

    const fastAlbum: AlbumDetailData = {
      album: { uid: 'netease:22', id: '22', provider: 'netease', name: '快专辑', artist: '歌手', coverUrl: '' },
      description: '快专辑简介',
      tracks: [makeTrack('220')]
    };
    const slowAlbum: AlbumDetailData = {
      album: { uid: 'netease:11', id: '11', provider: 'netease', name: '慢专辑', artist: '歌手', coverUrl: '' },
      description: '慢专辑简介',
      tracks: [makeTrack('110')]
    };

    const getArtistDetail = vi.fn((id: string) => {
      if (id === '1') {
        return new Promise<AppResult<ArtistDetailData>>((resolve) => {
          resolveSlowArtist = resolve;
        });
      }
      return Promise.resolve<AppResult<ArtistDetailData>>({ ok: true, data: fastArtist });
    });

    const getAlbumDetail = vi.fn((id: string) => {
      if (id === '11') {
        return new Promise<AppResult<AlbumDetailData>>((resolve) => {
          resolveSlowAlbum = resolve;
        });
      }
      return Promise.resolve<AppResult<AlbumDetailData>>({ ok: true, data: fastAlbum });
    });

    vi.stubGlobal('window', { qianliAPI: createMockApi({ getArtistDetail, getAlbumDetail }) });

    const pSlowA = useLibraryStore.getState().openArtist('1');
    expect(useUiStore.getState().activeView).toBe('artist');
    const pFastA = useLibraryStore.getState().openArtist('2');
    await pFastA;
    expect(useLibraryStore.getState().activeArtist?.artist.id).toBe('2');

    resolveSlowArtist({ ok: true, data: slowArtist });
    await pSlowA;
    expect(useLibraryStore.getState().activeArtist?.artist.id).toBe('2');

    const pSlowAl = useLibraryStore.getState().openAlbum('11');
    expect(useUiStore.getState().activeView).toBe('album');
    const pFastAl = useLibraryStore.getState().openAlbum('22');
    await pFastAl;
    expect(useLibraryStore.getState().activeAlbum?.album.id).toBe('22');

    resolveSlowAlbum({ ok: true, data: slowAlbum });
    await pSlowAl;
    expect(useLibraryStore.getState().activeAlbum?.album.id).toBe('22');
  });

  it('最近播放重建本地封面地址，不复用旧端口或改写在线封面', async () => {
    const id = '1234567890abcdef12345678';
    const local = { ...makeTrack(id), uid: 'local:' + id, provider: 'local',
      coverUrl: 'http://127.0.0.1:10200/cover/' + 'a'.repeat(32) };
    const online = { ...makeTrack('1'), coverUrl: 'https://example.com/cover.jpg' };
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([
      { track: local, playedAt: 2 }, { track: online, playedAt: 1 }
    ]) });
    vi.stubGlobal('window', { qianliAPI: { ...createMockApi(), localCoverPort: 30200 } });
    await useLibraryStore.getState().fetchRecentPlayed();
    expect(useLibraryStore.getState().recentTracks.map(entry => entry.track.coverUrl)).toEqual([
      'http://127.0.0.1:30200/cover/' + id, online.coverUrl
    ]);
  });

  it('recordLocalRecent 去重上限 100 条并在已登录时与云端 recent 合并按时间倒序', async () => {
    const storageMap = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((k: string) => storageMap.get(k) ?? null),
      setItem: vi.fn((k: string, v: string) => {
        storageMap.set(k, v);
      }),
      removeItem: vi.fn((k: string) => {
        storageMap.delete(k);
      })
    });

    for (let i = 1; i <= 105; i++) {
      useLibraryStore.getState().recordLocalRecent(makeTrack(String(i)));
    }
    expect(useLibraryStore.getState().recentTracks).toHaveLength(100);
    expect(useLibraryStore.getState().recentTracks[0].track.id).toBe('105');

    // 重复播放旧曲目时去重前置
    useLibraryStore.getState().recordLocalRecent(makeTrack('50'));
    expect(useLibraryStore.getState().recentTracks).toHaveLength(100);
    expect(useLibraryStore.getState().recentTracks[0].track.id).toBe('50');

    // 已登录时合并云端记录，相同 uid 保留较新时间戳并按倒序
    useAuthStore.setState({ statuses: { ...useAuthStore.getInitialState().statuses, netease: { provider: 'netease', loggedIn: true } } });
    const futureTs = Date.now() + 50_000;
    const cloudEntries: RecentTrackEntry[] = [
      { track: makeTrack('999'), playedAt: futureTs },
      { track: makeTrack('50'), playedAt: futureTs + 1000 }
    ];
    vi.stubGlobal('window', {
      qianliAPI: createMockApi({
        getRecentPlayed: vi.fn(async () => ({ ok: true, data: cloudEntries }))
      })
    });

    await useLibraryStore.getState().fetchRecentPlayed();
    expect(window.qianliAPI.getRecentPlayed).toHaveBeenCalledWith(100, 'netease');
    const recent = useLibraryStore.getState().recentTracks;
    expect(recent).toHaveLength(100);
    expect(recent[0]).toMatchObject({ track: expect.objectContaining({ id: '50' }), playedAt: futureTs + 1000 });
    expect(recent[1]).toMatchObject({ track: expect.objectContaining({ id: '999' }), playedAt: futureTs });
  });

  it('FM 续拉去重、trashFmTrack 自动触发续拉，以及 clearPrivateLibrary 清空云盘与 FM', async () => {
    const getPersonalFm = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: [makeTrack('1'), makeTrack('2'), makeTrack('3')] })
      .mockResolvedValueOnce({ ok: true, data: [makeTrack('3'), makeTrack('4'), makeTrack('5')] });
    const trashPersonalFm = vi.fn(async () => ({ ok: true, data: true }));
    const getUserCloud = vi.fn(async (): Promise<AppResult<CloudTracksPage>> => ({
      ok: true,
      data: { tracks: [makeTrack('801')], count: 1, sizeBytes: 100, maxSizeBytes: 1000, hasMore: false }
    }));

    vi.stubGlobal('window', {
      qianliAPI: createMockApi({ getPersonalFm, trashPersonalFm, getUserCloud })
    });

    await useLibraryStore.getState().fetchPersonalFm(false);
    expect(useLibraryStore.getState().fmTracks.map((t) => t.id)).toEqual(['1', '2', '3']);

    // 跳过第 1 首后仅剩 2 首，自动静默续拉并去重追加
    await useLibraryStore.getState().trashFmTrack('1');
    await vi.waitFor(() => {
      expect(useLibraryStore.getState().fmTracks.map((t) => t.id)).toEqual(['2', '3', '4', '5']);
    });

    await useLibraryStore.getState().fetchUserCloud(true);
    expect(useLibraryStore.getState().cloudTracks).toHaveLength(1);

    useLibraryStore.getState().clearPrivateLibrary('netease');
    expect(useLibraryStore.getState().fmTracks).toEqual([]);
    expect(useLibraryStore.getState().cloudTracks).toEqual([]);
    expect(useLibraryStore.getState().cloudMeta).toEqual({
      count: 0,
      sizeBytes: 0,
      maxSizeBytes: 0,
      hasMore: false
    });
  });

  it('Task 8: createPlaylist / renamePlaylist / deletePlaylist 同步状态、保护我喜欢歌单并处理当前视图跳转', async () => {
    const likedPl = makePlaylist('1', { name: '我喜欢的音乐', isLiked: true, isMine: true });
    const myPl = makePlaylist('2', { name: '旧歌单', isLiked: false, isMine: true });
    const createdPl = makePlaylist('3', { name: '新建歌单', isLiked: false, isMine: true, trackCount: 0 });

    const getPlaylists = vi.fn(async () => ({ ok: true as const, data: [likedPl, myPl, createdPl] }));
    const createPlaylistApi = vi.fn(async () => ({ ok: true as const, data: createdPl }));
    const renamePlaylistApi = vi.fn(async () => ({ ok: true as const, data: true }));
    const deletePlaylistApi = vi.fn(async () => ({ ok: true as const, data: true }));

    vi.stubGlobal('window', {
      qianliAPI: createMockApi({
        getPlaylists,
        createPlaylist: createPlaylistApi,
        renamePlaylist: renamePlaylistApi,
        deletePlaylist: deletePlaylistApi
      })
    });

    useLibraryStore.setState({
      playlists: { ...useLibraryStore.getInitialState().playlists, netease: [likedPl, myPl] },
      activePlaylist: myPl,
      activeTracks: [makeTrack('101')]
    });
    useUiStore.setState({ activeView: 'playlist' });

    // 新建歌单并刷新列表
    const created = await useLibraryStore.getState().createPlaylist('新建歌单', true);
    expect(created).toEqual(createdPl);
    expect(createPlaylistApi).toHaveBeenCalledWith('新建歌单', true, 'netease');
    expect(getPlaylists).toHaveBeenCalledWith('netease');
    expect(useLibraryStore.getState().playlists.netease.map((p) => p.id)).toEqual(['1', '2', '3']);

    // 禁止重命名与删除「我喜欢的音乐」
    expect(await useLibraryStore.getState().renamePlaylist('1', '试图改名')).toBe(false);
    expect(await useLibraryStore.getState().deletePlaylist('1')).toBe(false);
    expect(renamePlaylistApi).not.toHaveBeenCalled();
    expect(deletePlaylistApi).not.toHaveBeenCalled();

    // 重命名当前歌单，同步更新 playlists 与 activePlaylist.name
    expect(await useLibraryStore.getState().renamePlaylist('2', '全新歌单名')).toBe(true);
    expect(renamePlaylistApi).toHaveBeenCalledWith('2', '全新歌单名', 'netease');
    expect(useLibraryStore.getState().activePlaylist?.name).toBe('全新歌单名');
    expect(useLibraryStore.getState().playlists.netease.find((p) => p.id === '2')?.name).toBe('全新歌单名');

    // 删除当前正在查看的歌单，从 playlists 移除并清空 activePlaylist/activeTracks，跳回 home
    expect(await useLibraryStore.getState().deletePlaylist('2')).toBe(true);
    expect(deletePlaylistApi).toHaveBeenCalledWith('2', 'netease');
    expect(useLibraryStore.getState().playlists.netease.some((p) => p.id === '2')).toBe(false);
    expect(useLibraryStore.getState().activePlaylist).toBeNull();
    expect(useLibraryStore.getState().activeTracks).toEqual([]);
    expect(useUiStore.getState().activeView).toBe('home');
  });

  it.each([false, true])('满 200 首后新增歌曲能继续加载下一页，不抢回当前视图 (红心=%s)', async (isLiked) => {
    const pl = makePlaylist('21', { trackCount: 200, isLiked });
    const rows = Array.from({ length: 201 }, (_, i) => makeTrack(String(i + 1)));
    vi.stubGlobal('window', { qianliAPI: createMockApi({
      getPlaylistTracks: async (_p, _id, limit = 200, offset = 0) =>
        ({ ok: true, data: rows.slice(offset, offset + limit) })
    }) });
    useLibraryStore.setState({ activePlaylist: pl, activeTracks: rows.slice(0, 200) });
    useUiStore.getState().goHome();
    if (isLiked) await useLibraryStore.getState().toggleLikeTrack(rows[200]);
    else await useLibraryStore.getState().addTrackToPlaylist(pl, rows[200]);
    await useLibraryStore.getState().loadAllActivePlaylistTracks();
    expect(useLibraryStore.getState().activeTracks).toHaveLength(201);
    expect(useUiStore.getState().activeView).toBe('home');
  });

  it('分页完成后删除才失败，回滚时仍有快照的最后一首', async () => {
    const pl = makePlaylist('23', { trackCount: 601 });
    const rows = Array.from({ length: 601 }, (_, i) => makeTrack(String(i + 1)));
    let releasePage!: () => void;
    let failRemove!: () => void;
    vi.stubGlobal('window', { qianliAPI: createMockApi({
      getPlaylistTracks: async (_p, _id, limit = 200, offset = 0) => {
        if (offset === 200) await new Promise<void>((resolve) => { releasePage = resolve; });
        return { ok: true, data: rows.slice(offset, offset + limit) };
      },
      removeTrackFromPlaylist: () => new Promise((resolve) => {
        failRemove = () => resolve({ ok: false });
      })
    }) });
    const library = useLibraryStore.getState();
    await library.selectPlaylist(pl);
    const removal = library.removeTrackFromPlaylist(pl, rows[0]);
    releasePage();
    await library.loadAllActivePlaylistTracks();
    failRemove();
    expect(await removal).toBe(false);
    expect(useLibraryStore.getState().activeTracks.map(t => t.id)).toEqual(rows.map(t => t.id));
  });

  it('后台分页中移出第一首后按新歌单重新分页，忽略迟到的旧页', async () => {
    const pl = makePlaylist('23', { trackCount: 601 });
    const rows = Array.from({ length: 601 }, (_, i) => makeTrack(String(i + 1)));
    let release!: () => void;
    vi.stubGlobal('window', { qianliAPI: createMockApi({
      getPlaylistTracks: async (_p, _id, limit = 200, offset = 0) => {
        const data = rows.slice(offset, offset + limit);
        if (offset === 200 && rows.length === 601) {
          await new Promise<void>((resolve) => { release = resolve; });
        }
        return { ok: true, data };
      },
      removeTrackFromPlaylist: async () => {
        rows.shift();
        return { ok: true, data: true };
      }
    }) });
    const library = useLibraryStore.getState();
    await library.selectPlaylist(pl);
    await library.removeTrackFromPlaylist(pl, rows[0]);
    release();
    await library.loadAllActivePlaylistTracks();
    const { activeTracks, activePlaylistHasMore } = useLibraryStore.getState();
    expect(activeTracks).toHaveLength(600);
    expect(activeTracks.map(t => t.id)).toEqual(rows.map(t => t.id));
    expect(activePlaylistHasMore).toBe(false);
  });

  it('Task 8: removeTrackFromPlaylist 支持乐观移出、失败精确回滚及 toggleSubscribePlaylist 刷新列表', async () => {
    const myPl = makePlaylist('20', { name: '自建歌单', isMine: true, isLiked: false, trackCount: 3 });
    const otherPl = makePlaylist('99', { name: '他人精选', isMine: false, isLiked: false, trackCount: 15 });
    const t1 = makeTrack('11');
    const t2 = makeTrack('12');
    const t3 = makeTrack('13');

    let resolveRemove!: (val: AppResult<boolean>) => void;
    const removeApi = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AppResult<boolean>>((resolve) => {
            resolveRemove = resolve;
          })
      )
      .mockResolvedValueOnce({ ok: true, data: true });
    const subscribeApi = vi.fn(async () => ({ ok: true as const, data: true }));
    const getPlaylists = vi.fn(async () => ({ ok: true as const, data: [myPl, otherPl] }));

    vi.stubGlobal('window', {
      qianliAPI: createMockApi({
        removeTrackFromPlaylist: removeApi,
        toggleSubscribePlaylist: subscribeApi,
        getPlaylists
      })
    });

    useLibraryStore.setState({
      playlists: { ...useLibraryStore.getInitialState().playlists, netease: [myPl] },
      activePlaylist: myPl,
      activeTracks: [t1, t2, t3]
    });

    // 发起移出 t2：立即乐观移出
    const failPromise = useLibraryStore.getState().removeTrackFromPlaylist(myPl, t2);
    expect(useLibraryStore.getState().activeTracks.map((t) => t.id)).toEqual(['11', '13']);

    // 返回失败后精确回滚 t2 到原位
    resolveRemove({ ok: false, error: { code: 'UNKNOWN_ERROR', message: '移出失败' } });
    expect(await failPromise).toBe(false);
    expect(useLibraryStore.getState().activeTracks.map((t) => t.id)).toEqual(['11', '12', '13']);

    // 再次移出 t2 成功：保持移出并刷新歌单列表
    expect(await useLibraryStore.getState().removeTrackFromPlaylist(myPl, t2)).toBe(true);
    expect(useLibraryStore.getState().activeTracks.map((t) => t.id)).toEqual(['11', '13']);
    expect(getPlaylists).toHaveBeenCalledWith('netease');

    // 收藏他人歌单成功后刷新 playlists
    getPlaylists.mockClear();
    expect(await useLibraryStore.getState().toggleSubscribePlaylist(otherPl, true)).toBe(true);
    expect(subscribeApi).toHaveBeenCalledWith('99', true, 'netease');
    expect(getPlaylists).toHaveBeenCalledWith('netease');
    expect(useLibraryStore.getState().playlists.netease.some((p) => p.id === '99')).toBe(true);
  });

  it('Task 9: 本地曲库加载/添加/重扫/移除状态同步，且本地曲目绝不调用网易云红心或收藏 IPC', async () => {
    const localTrack = {
      uid: 'local:0123456789abcdef01234567',
      id: '0123456789abcdef01234567',
      provider: 'local' as const,
      title: '本地无损',
      artists: ['测试歌手'],
      album: '本地专辑',
      coverUrl: '',
      durationMs: 210_000,
      playable: true
    };
    const myPl = makePlaylist('20', { name: '自建歌单', isMine: true, isLiked: false });
    const toggleLikeTrackApi = vi.fn(async () => ({ ok: true as const, data: true }));
    const addTrackToPlaylistApi = vi.fn(async () => ({ ok: true as const, data: true }));
    const getLocalLibrary = vi.fn(async () => ({
      ok: true as const,
      data: { folders: ['D:\\Music'], tracks: [localTrack] }
    }));
    const pickLocalMusicFolder = vi.fn(async () => ({
      ok: true as const,
      data: { folders: ['D:\\Music', 'E:\\Lossless'], tracks: [localTrack] }
    }));
    const rescanLocalLibrary = vi.fn(async () => ({
      ok: true as const,
      data: { folders: ['D:\\Music', 'E:\\Lossless'], tracks: [localTrack] }
    }));
    const removeLocalFolder = vi.fn(async () => ({
      ok: true as const,
      data: { folders: ['D:\\Music'], tracks: [localTrack] }
    }));

    vi.stubGlobal('window', {
      qianliAPI: createMockApi({
        toggleLikeTrack: toggleLikeTrackApi,
        addTrackToPlaylist: addTrackToPlaylistApi,
        getLocalLibrary,
        pickLocalMusicFolder,
        rescanLocalLibrary,
        removeLocalFolder
      })
    });

    expect(await useLibraryStore.getState().toggleLikeTrack(localTrack)).toBe(false);
    expect(await useLibraryStore.getState().addTrackToPlaylist(myPl, localTrack)).toBe(false);
    expect(toggleLikeTrackApi).not.toHaveBeenCalled();
    expect(addTrackToPlaylistApi).not.toHaveBeenCalled();

    await useLibraryStore.getState().fetchLocalLibrary();
    expect(useLibraryStore.getState().localFolders).toEqual(['D:\\Music']);
    expect(useLibraryStore.getState().localTracks).toHaveLength(1);

    await useLibraryStore.getState().pickLocalMusicFolder();
    expect(useLibraryStore.getState().localFolders).toEqual(['D:\\Music', 'E:\\Lossless']);

    await useLibraryStore.getState().rescanLocalLibrary();
    expect(rescanLocalLibrary).toHaveBeenCalledTimes(1);

    await useLibraryStore.getState().removeLocalFolder('E:\\Lossless');
    expect(useLibraryStore.getState().localFolders).toEqual(['D:\\Music']);
  });
});

describe('extractAmbientColors', () => {


  it('在已取消 signal 或空 URL 时返回标准 #rrggbb 兜底色', async () => {
    const ac = new AbortController();
    ac.abort();
    const res1 = await extractAmbientColors('https://p1.music.126.net/a.jpg?param=400y400', ac.signal);
    const res2 = await extractAmbientColors('');
    expect(res1).toEqual(['#38bdf8', '#0284c7']);
    expect(res2).toEqual(['#38bdf8', '#0284c7']);
  });

  it('为网易云封面改写 param=120y120 避开非 CORS 缓存，并返回 #rrggbb 十六进制色值与清理 Image', async () => {
    let capturedSrc = '';
    interface MockImgRecord {
      onload: (() => void) | null;
      onerror: (() => void) | null;
      src: string;
    }
    const createdImages: MockImgRecord[] = [];

    class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        if (val) {
          capturedSrc = val;
          queueMicrotask(() => this.onload?.());
        }
      }
      constructor() {
        createdImages.push(this);
      }
    }

    // 构造 24x24 RGBA 像素：上半区红色 (240, 16, 32)，下半区蓝色 (16, 128, 255)
    const pixelCount = 24 * 24;
    const pixels = new Uint8ClampedArray(pixelCount * 4);
    for (let i = 0; i < pixelCount; i++) {
      const off = i * 4;
      if (i < pixelCount / 2) {
        pixels[off] = 240;
        pixels[off + 1] = 16;
        pixels[off + 2] = 32;
        pixels[off + 3] = 255;
      } else {
        pixels[off] = 16;
        pixels[off + 1] = 128;
        pixels[off + 2] = 255;
        pixels[off + 3] = 255;
      }
    }

    vi.stubGlobal('Image', MockImage);
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: () => {},
          getImageData: () => ({ data: pixels })
        })
      })
    });

    const colors = await extractAmbientColors('https://p1.music.126.net/cover.jpg?param=400y400');
    expect(capturedSrc).toBe('https://p1.music.126.net/cover.jpg?param=120y120');
    expect(colors).toEqual(['#f01020', '#1080ff']);
    const lastImage = createdImages[createdImages.length - 1];
    expect(lastImage?.onload).toBeNull();
    expect(lastImage?.onerror).toBeNull();
    expect(lastImage?.src).toBe('');
  });

});

describe('曲库写入、分页与平台隔离', () => {
  it('Item 07: WRITE_UNCONFIRMED 不确认本地变更且触发读取核对而不自动重发写请求', async () => {
    const pl = makePlaylist('55', { name: '待删除', isMine: true, isLiked: false });
    const deletePlaylist = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'WRITE_UNCONFIRMED' as const, message: '操作结果待确认，请刷新后查看' }
    }));
    const getPlaylists = vi.fn(async () => ({ ok: true as const, data: [pl] }));
    const toggleLikeTrack = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'WRITE_UNCONFIRMED' as const, message: '操作结果待确认，请刷新后查看' }
    }));
    const getLikedTrackIds = vi.fn(async () => ({ ok: true as const, data: [] }));
    vi.stubGlobal('window', {
      qianliAPI: createMockApi({ deletePlaylist, getPlaylists, toggleLikeTrack, getLikedTrackIds })
    });
    useLibraryStore.setState({ playlists: { ...useLibraryStore.getInitialState().playlists, netease: [pl] }, activePlaylist: pl, likedIds: { ...useLibraryStore.getInitialState().likedIds, netease: [] } });

    expect(await useLibraryStore.getState().deletePlaylist('55')).toBe(false);
    expect(deletePlaylist).toHaveBeenCalledTimes(1);
    expect(useLibraryStore.getState().playlists.netease.map((p) => p.id)).toEqual(['55']);
    expect(getPlaylists).toHaveBeenCalledTimes(1);

    expect(await useLibraryStore.getState().toggleLikeTrack(makeTrack('99'))).toBe(false);
    expect(toggleLikeTrack).toHaveBeenCalledTimes(1);
    expect(useLibraryStore.getState().likedIds.netease).toEqual([]);
    expect(getLikedTrackIds).toHaveBeenCalledTimes(1);
  });

  it('Item 08: 旧查询晚到不得撤销已确认的喜欢、删除与重命名', async () => {
    const pl = makePlaylist('77', { name: '旧名称', isMine: true, isLiked: false, trackCount: 1 });
    let resolveLiked!: (v: AppResult<string[]>) => void;
    let resolvePlaylists!: (v: AppResult<UnifiedPlaylist[]>) => void;
    let resolveTracks!: (v: AppResult<UnifiedTrack[]> & { total?: number }) => void;

    vi.stubGlobal('window', {
      qianliAPI: createMockApi({
        getLikedTrackIds: vi.fn(() => new Promise<AppResult<string[]>>((r) => { resolveLiked = r; })),
        getPlaylists: vi.fn(() => new Promise<AppResult<UnifiedPlaylist[]>>((r) => { resolvePlaylists = r; })),
        getPlaylistTracks: vi.fn(() => new Promise<AppResult<UnifiedTrack[]> & { total?: number }>((r) => { resolveTracks = r; })),
        toggleLikeTrack: vi.fn(async () => ({ ok: true as const, data: true })),
        deletePlaylist: vi.fn(async () => ({ ok: true as const, data: true })),
        renamePlaylist: vi.fn(async () => ({ ok: true as const, data: true }))
      })
    });

    // C1: 旧 fetchLikedIds 不得抹掉已确认喜欢
    useLibraryStore.setState({ likedIds: { ...useLibraryStore.getInitialState().likedIds, netease: [] } });
    const likedP = useLibraryStore.getState().fetchLikedIds('netease');
    expect(await useLibraryStore.getState().toggleLikeTrack(makeTrack('1'))).toBe(true);
    resolveLiked({ ok: true, data: [] });
    await likedP;
    expect(useLibraryStore.getState().likedIds.netease).toEqual(['1']);

    // C2: 旧 fetchPlaylists 不得让已删歌单重新出现在侧栏，且 loadingPlaylists 归位 false
    useLibraryStore.setState({ playlists: { ...useLibraryStore.getInitialState().playlists, netease: [pl] }, activePlaylist: null });
    const plP = useLibraryStore.getState().fetchPlaylists('netease');
    expect(await useLibraryStore.getState().deletePlaylist('77')).toBe(true);
    resolvePlaylists({ ok: true, data: [pl] });
    await plP;
    expect(useLibraryStore.getState().playlists.netease).toEqual([]);
    expect(useLibraryStore.getState().loadingPlaylists.netease).toBe(false);

    // C4: 旧 loadPlaylistTracks 不得让 activePlaylist 名称回退到旧名
    const pl2 = makePlaylist('88', { name: 'old', isMine: true, isLiked: false, trackCount: 1 });
    useLibraryStore.setState({ playlists: { ...useLibraryStore.getInitialState().playlists, netease: [pl2] }, activePlaylist: pl2 });
    const tracksP = useLibraryStore.getState().loadPlaylistTracks(pl2);
    expect(await useLibraryStore.getState().renamePlaylist('88', 'new')).toBe(true);
    resolveTracks({ ok: true, data: [makeTrack('1')], total: 1 });
    await tracksP;
    expect(useLibraryStore.getState().activePlaylist?.name).toBe('new');
    expect(useLibraryStore.getState().playlists.netease[0]?.name).toBe('new');
    expect(useLibraryStore.getState().loadingTracks).toBe(false);
  });

  it('Item 19: 搜索分页按原始偏移推进，整页重复后仍可拉取后续新结果且支持历史快照恢复偏移', async () => {
    const page1Tracks = Array.from({ length: 30 }, (_, i) => makeTrack(String(i)));
    const page3Tracks = [makeTrack('60')];
    const searchComposite = vi.fn(async (_kw: string, type: SearchPageResult['type'], _limit: number, offset: number) => {
      if (type === 'song') {
        if (offset === 0) return { ok: true as const, data: { type, tracks: page1Tracks, playlists: [], albums: [], artists: [], total: 61, hasMore: true, nextOffset: 30 } };
        if (offset === 30) return { ok: true as const, data: { type, tracks: page1Tracks, playlists: [], albums: [], artists: [], total: 61, hasMore: true, nextOffset: 60 } };
        return { ok: true as const, data: { type, tracks: page3Tracks, playlists: [], albums: [], artists: [], total: 61, hasMore: false, nextOffset: 61 } };
      }
      const makeItems = (n: number, start: number) =>
        Array.from({ length: n }, (_, i) => {
          const id = String(start + i);
          if (type === 'playlist') return makePlaylist(id);
          if (type === 'album') return { uid: 'netease:' + id, id, provider: 'netease' as const, name: 'al' + id, artist: 'a', coverUrl: '' };
          return { uid: 'netease:' + id, id, provider: 'netease' as const, name: 'ar' + id, avatarUrl: '' };
        });
      const items = offset === 0 ? makeItems(2, 0) : offset === 2 ? makeItems(2, 0) : makeItems(1, 4);
      return {
        ok: true as const,
        data: {
          type,
          tracks: [],
          playlists: type === 'playlist' ? (items as UnifiedPlaylist[]) : [],
          albums: type === 'album' ? (items as UnifiedAlbum[]) : [],
          artists: type === 'artist' ? (items as UnifiedArtist[]) : [],
          total: 5,
          hasMore: offset < 4,
          nextOffset: offset + items.length
        }
      };
    });
    vi.stubGlobal('window', { qianliAPI: createMockApi({ searchComposite }) });

    await useLibraryStore.getState().executeSearch('overlap', 'song');
    await useLibraryStore.getState().loadMoreSearchResults();
    expect(useLibraryStore.getState().searchHasMore).toBe(true);
    await useLibraryStore.getState().loadMoreSearchResults();
    expect(searchComposite.mock.calls.map((c) => c[3])).toEqual([0, 30, 60]);
    expect(useLibraryStore.getState().searchResults.some((t) => t.id === '60')).toBe(true);

    for (const type of ['playlist', 'album', 'artist'] as const) {
      searchComposite.mockClear();
      await useLibraryStore.getState().executeSearch('overlap-' + type, type);
      await useLibraryStore.getState().loadMoreSearchResults();
      await useLibraryStore.getState().loadMoreSearchResults();
      expect(searchComposite.mock.calls.map((c) => c[3])).toEqual([0, 2, 4]);
    }
  });

  it('Item 20: 切换账号后 fetchRecentPlayed 不混入旧账号云端记录，迟到响应不覆盖新账号', async () => {
    let resolveA!: (v: AppResult<RecentTrackEntry[]>) => void;
    let resolveB!: (v: AppResult<RecentTrackEntry[]>) => void;
    const getRecentPlayed = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => { resolveA = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveB = r; }));
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getRecentPlayed }) });

    useAuthStore.setState({ statuses: { ...useAuthStore.getInitialState().statuses, netease: { provider: 'netease', loggedIn: true, accountId: '1' } } });
    const reqA = useLibraryStore.getState().fetchRecentPlayed();

    useLibraryStore.getState().clearPrivateLibrary('netease');
    useAuthStore.setState({ statuses: { ...useAuthStore.getInitialState().statuses, netease: { provider: 'netease', loggedIn: true, accountId: '2' } } });
    const reqB = useLibraryStore.getState().fetchRecentPlayed();

    resolveB({ ok: true, data: [{ track: makeTrack('200'), playedAt: 2 }] });
    await reqB;
    resolveA({ ok: true, data: [{ track: makeTrack('100'), playedAt: 1 }] });
    await reqA;

    expect(useLibraryStore.getState().recentTracks.map((e) => e.track.id)).toEqual(['200']);
  });

  it('extractAmbientColors 为 QQ 封面域名生成独立 CORS 变体 URL', async () => {
    const captured: string[] = [];
    class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() { return this._src; }
      set src(val: string) {
        this._src = val;
        if (val) {
          captured.push(val);
          queueMicrotask(() => this.onerror?.());
        }
      }
    }
    vi.stubGlobal('Image', MockImage);
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => null }) });
    await extractAmbientColors('https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg');
    await extractAmbientColors('https://p.qpic.cn/music_cover/abc/300');
    expect(captured).toEqual([
      'https://y.gtimg.cn/music/photo_new/T002R150x150M000abc.jpg',
      'https://p.qpic.cn/music_cover/abc/300?cors=1'
    ]);
  });

  it('QQ 歌单服务端每页限幅 100 条并返回 nextOffset 时不跳过中间曲目，nextOffset 不前进时安全结束', async () => {
    const qqTracks = Array.from({ length: 250 }, (_, i) => ({
      ...makeTrack('M' + i), provider: 'qq' as const, uid: 'qq:M' + i
    }));
    const getPlaylistTracks = vi.fn(async (_p, _id, _limit, offset = 0) => {
      const slice = qqTracks.slice(offset, offset + 100);
      return { ok: true as const, total: 250, nextOffset: offset + slice.length, data: slice };
    });
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks }) });
    const pl = makePlaylist('99', { provider: 'qq', uid: 'qq:99', trackCount: 250 });
    await useLibraryStore.getState().selectPlaylist(pl);
    await useLibraryStore.getState().loadAllActivePlaylistTracks();
    expect(getPlaylistTracks.mock.calls.map(c => c[3])).toEqual([0, 100, 200]);
    expect(useLibraryStore.getState().activeTracks).toHaveLength(250);

    getPlaylistTracks.mockClear();
    const playSpy = vi.spyOn(usePlayerStore.getState(), 'playTrack').mockResolvedValue(undefined);
    await useLibraryStore.getState().playPlaylistDirect(pl);
    expect(getPlaylistTracks.mock.calls.map(c => c[3])).toEqual([0, 100, 200]);
    expect(playSpy.mock.calls[0][1]).toHaveLength(250);

    const stalled = vi.fn(async () => ({ ok: true as const, total: 250, nextOffset: 0, data: [] }));
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks: stalled }) });
    await useLibraryStore.getState().selectPlaylist(pl);
    expect(stalled).toHaveBeenCalledTimes(1);
    expect(useLibraryStore.getState().activePlaylistHasMore).toBe(false);
  });

  it('分桶隔离与 syncActiveProvider：QQ 私人雷达与 clearPrivateLibrary("qq") 不影响网易云', async () => {
    const getPersonalFm = vi.fn(async (provider = 'netease') => {
      const id = provider === 'qq' ? 'Q1' : 'N1';
      return { ok: true as const, data: [{ ...makeTrack(id), provider, uid: `${provider}:${id}` }] };
    });
    const trashPersonalFm = vi.fn(async () => ({ ok: true as const, data: true }));
    const getHomeDiscover = vi.fn(async (provider = 'netease') => {
      const id = provider === 'qq' ? 'QD' : 'ND';
      return {
        ok: true as const,
        data: {
          dailyTracks: [{ ...makeTrack(id), provider, uid: `${provider}:${id}` }],
          dailyIsPersonalized: true,
          recommendPlaylists: [],
          curatedPlaylists: [],
          updatedAt: Date.now()
        }
      };
    });
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPersonalFm, trashPersonalFm, getHomeDiscover }) });

    const lib = useLibraryStore.getState();
    await lib.fetchHomeDiscover(true, 'netease');
    await lib.fetchPersonalFm(false, 'netease');
    usePlayerStore.setState({ isFmQueue: true, fmQueueProvider: 'netease' });

    lib.syncActiveProvider('qq');
    expect(useLibraryStore.getState().searchFilter).toBe('qq');
    expect(useLibraryStore.getState().homeDiscover).toBeNull();
    expect(useLibraryStore.getState().fmTracks).toEqual([]);

    await lib.fetchHomeDiscover(true, 'qq');
    await lib.fetchPersonalFm(false, 'qq');
    expect(getPersonalFm).toHaveBeenCalledWith('qq');
    await lib.trashFmTrack('Q1', 'qq');
    expect(trashPersonalFm).toHaveBeenCalledWith('Q1', 'qq');

    useLibraryStore.getState().clearPrivateLibrary('qq');
    expect(useLibraryStore.getState().homeDiscoverByProvider.qq).toBeNull();
    expect(useLibraryStore.getState().fmTracksByProvider.qq).toEqual([]);
    expect(useLibraryStore.getState().homeDiscoverByProvider.netease?.dailyTracks[0].id).toBe('ND');
    expect(useLibraryStore.getState().fmTracksByProvider.netease[0].id).toBe('N1');
    expect(usePlayerStore.getState().isFmQueue).toBe(true);
    expect(usePlayerStore.getState().fmQueueProvider).toBe('netease');
  });

  it('switchActiveProvider 从云盘切至 QQ 时裁剪导航并同步音质与搜索来源', async () => {
    const { switchActiveProvider } = await import('@renderer/stores/provider-switch');
    vi.stubGlobal('window', { qianliAPI: createMockApi() });
    usePlayerStore.setState({ audioQualityByProvider: { netease: 'lossless', qq: 'hires' }, audioQuality: 'lossless' });
    useUiStore.setState({ activeProvider: 'netease', activeView: 'cloud', navHistory: [{ view: 'cloud' }], navIndex: 0 });
    const home = vi.fn(useLibraryStore.getState().fetchHomeDiscover);
    const charts = vi.fn(useLibraryStore.getState().fetchToplists);
    useLibraryStore.setState({ fetchHomeDiscover: home, fetchToplists: charts });
    switchActiveProvider('qq', { silent: true });
    expect(home).toHaveBeenCalledWith(false, 'qq');
    expect(charts).toHaveBeenCalledWith(false, 'qq');
    await Promise.all([home.mock.results[0].value, charts.mock.results[0].value]);
    expect(useLibraryStore.getState().homeDiscoverByProvider.qq).not.toBeNull();
    expect(useUiStore.getState().activeProvider).toBe('qq');
    expect(useUiStore.getState().activeView).toBe('home');
    expect(useLibraryStore.getState().searchFilter).toBe('qq');
    expect(usePlayerStore.getState().audioQuality).toBe('hires');
  });
});

it('聚合搜索优先本地精确匹配并交错显示双平台', async () => {
  const local = {...makeTrack('x'),provider:'local' as const,uid:'local:x',title:'夜航'};
  const qq = {...makeTrack('q'),provider:'qq' as const,uid:'qq:q'};
  const api = createMockApi({searchTracks:vi.fn().mockResolvedValue({ok:true,data:[makeTrack('1'),makeTrack('2'),qq]}),
    getLocalLibrary:vi.fn().mockResolvedValue({ok:true,data:{folders:[],tracks:[local]}})});
  vi.stubGlobal('window',{qianliAPI:api});
  await useLibraryStore.getState().executeSearch('夜航','song','all');
  expect(useLibraryStore.getState().searchResults.map(t=>t.provider)).toEqual(['local','netease','qq','netease']);
});
