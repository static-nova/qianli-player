import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QianliAPI } from '@shared/ipc-channels';
import type {
  AppResult,
  HotSearchItem,
  SearchPageResult,
  SearchSuggestResult,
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
