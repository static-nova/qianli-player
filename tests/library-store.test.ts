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
  ToplistItem,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import { extractAmbientColors } from '@renderer/audio/cover-palette';
import { useAuthStore } from '@renderer/stores/auth-store';
import { filterPlaylistTracks, PLAYLIST_PAGE_SIZE, useLibraryStore } from '@renderer/stores/library-store';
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
      data: { netease: { provider: 'netease' as const, loggedIn: false } }
    })),
    startNeteaseQrLogin: vi.fn(async () => ({ ok: false })),
    pollNeteaseQrLogin: vi.fn(async () => ({ ok: false })),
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
    saveState: vi.fn(async () => {}),
    saveStateSync: vi.fn(() => {}),
    onMediaAction: vi.fn(() => () => {}),
    onAuthUpdated: vi.fn(() => () => {}),
    ...overrides
  } as QianliAPI;
}

describe('library-store', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useLibraryStore.setState({
      playlists: { netease: [] },
      likedIds: { netease: [] },
      likingTrackUid: null,
      collectingTrackUid: null,
      activePlaylist: null,
      activeTracks: [],
      activePlaylistHasMore: false,
      loadingPlaylists: { netease: false },
      loadingTracks: false,
      loadingMoreTracks: false,
      homeDiscover: null,
      loadingHome: false,
      activeArtist: null,
      loadingArtist: false,
      activeAlbum: null,
      loadingAlbum: false,
      toplists: [],
      loadingToplists: false,
      fmTracks: [],
      loadingFm: false,
      cloudTracks: [],
      cloudMeta: { count: 0, sizeBytes: 0, maxSizeBytes: 0, hasMore: false },
      loadingCloud: false,
      loadingMoreCloud: false,
      recentTracks: [],
      loadingRecent: false,
      searchKeyword: '',
      searchType: 'song',
      searchResults: [],
      searchPlaylists: [],
      searchAlbums: [],
      searchArtists: [],
      searchTotal: 0,
      searchHasMore: false,
      loadingMoreSearch: false,
      searchHistory: [],
      hotSearches: [],
      loadingHotSearches: false,
      searchSuggest: null,
      searching: false,
      resolvedShare: null
    });
    useAuthStore.setState({
      statuses: { netease: { provider: 'netease', loggedIn: false } },
      loading: false
    });
    useUiStore.setState({
      activeView: 'home',
      authModalProvider: null,
      toast: null
    });
    usePlayerStore.setState({
      queue: [],
      currentIndex: -1,
      isFmQueue: false,
      isPlaying: false,
      isLoadingStream: false,
      hasLoadedCurrentTrack: false
    });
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
      playlists: { netease: [pl] },
      likedIds: { netease: ['101'] },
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
    expect(playTrackSpy).toHaveBeenCalledWith(fastTracks[0], fastTracks);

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

  it('支持大型歌单分页加载并去重追加曲目', async () => {
    const page1 = Array.from({ length: PLAYLIST_PAGE_SIZE }, (_, i) => makeTrack(String(i + 1)));
    const page2 = [
      makeTrack(String(PLAYLIST_PAGE_SIZE)), // 重复项应被去重
      makeTrack(String(PLAYLIST_PAGE_SIZE + 1)),
      makeTrack(String(PLAYLIST_PAGE_SIZE + 2))
    ];

    const getPlaylistTracks = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: page1 })
      .mockResolvedValueOnce({ ok: true, data: page2 });
    vi.stubGlobal('window', { qianliAPI: createMockApi({ getPlaylistTracks }) });

    const bigPl = makePlaylist('888', { trackCount: PLAYLIST_PAGE_SIZE + 2 });
    await useLibraryStore.getState().selectPlaylist(bigPl);

    expect(getPlaylistTracks).toHaveBeenNthCalledWith(1, 'netease', '888', PLAYLIST_PAGE_SIZE, 0);
    expect(useLibraryStore.getState().activeTracks).toHaveLength(PLAYLIST_PAGE_SIZE);
    expect(useLibraryStore.getState().activePlaylistHasMore).toBe(true);

    await useLibraryStore.getState().loadMorePlaylistTracks();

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
    useLibraryStore.setState({ playlists: { netease: [staleLiked] } });
    useAuthStore.setState({
      statuses: { netease: { provider: 'netease', loggedIn: false } }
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
    expect(useLibraryStore.getState().activeTracks).toHaveLength(PLAYLIST_PAGE_SIZE);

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
    expect(searchComposite).toHaveBeenNthCalledWith(2, '周杰伦', 'song', 30, 2);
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
    expect(useLibraryStore.getState().hotSearches).toEqual(hotItems);

    const slowTask = useLibraryStore.getState().fetchSearchSuggestions('周');
    const fastTask = useLibraryStore.getState().fetchSearchSuggestions('周杰伦');
    await fastTask;
    expect(useLibraryStore.getState().searchSuggest).toEqual(fastSuggest);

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
    useAuthStore.setState({ statuses: { netease: { provider: 'netease', loggedIn: true } } });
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
      playlists: { netease: [likedPl, myPl] },
      activePlaylist: myPl,
      activeTracks: [makeTrack('101')]
    });
    useUiStore.setState({ activeView: 'playlist' });

    // 新建歌单并刷新列表
    const created = await useLibraryStore.getState().createPlaylist('新建歌单', true);
    expect(created).toEqual(createdPl);
    expect(createPlaylistApi).toHaveBeenCalledWith('新建歌单', true);
    expect(getPlaylists).toHaveBeenCalledWith('netease');
    expect(useLibraryStore.getState().playlists.netease.map((p) => p.id)).toEqual(['1', '2', '3']);

    // 禁止重命名与删除「我喜欢的音乐」
    expect(await useLibraryStore.getState().renamePlaylist('1', '试图改名')).toBe(false);
    expect(await useLibraryStore.getState().deletePlaylist('1')).toBe(false);
    expect(renamePlaylistApi).not.toHaveBeenCalled();
    expect(deletePlaylistApi).not.toHaveBeenCalled();

    // 重命名当前歌单，同步更新 playlists 与 activePlaylist.name
    expect(await useLibraryStore.getState().renamePlaylist('2', '全新歌单名')).toBe(true);
    expect(renamePlaylistApi).toHaveBeenCalledWith('2', '全新歌单名');
    expect(useLibraryStore.getState().activePlaylist?.name).toBe('全新歌单名');
    expect(useLibraryStore.getState().playlists.netease.find((p) => p.id === '2')?.name).toBe('全新歌单名');

    // 删除当前正在查看的歌单，从 playlists 移除并清空 activePlaylist/activeTracks，跳回 home
    expect(await useLibraryStore.getState().deletePlaylist('2')).toBe(true);
    expect(deletePlaylistApi).toHaveBeenCalledWith('2');
    expect(useLibraryStore.getState().playlists.netease.some((p) => p.id === '2')).toBe(false);
    expect(useLibraryStore.getState().activePlaylist).toBeNull();
    expect(useLibraryStore.getState().activeTracks).toEqual([]);
    expect(useUiStore.getState().activeView).toBe('home');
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
      playlists: { netease: [myPl] },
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
    expect(subscribeApi).toHaveBeenCalledWith('99', true);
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
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('在已取消 signal 或空 URL 时返回标准 #rrggbb 兜底色', async () => {
    const ac = new AbortController();
    ac.abort();
    const res1 = await extractAmbientColors('https://p1.music.126.net/a.jpg?param=400y400', ac.signal);
    const res2 = await extractAmbientColors('');
    expect(res1).toEqual(['#fb7185', '#6366f1']);
    expect(res2).toEqual(['#fb7185', '#6366f1']);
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
