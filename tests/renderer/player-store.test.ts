import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildShuffledOrder,
  computeNextIndex,
  createInitialQueueState,
  enqueueTrack,
  filterQueueByProvider,
  insertTrackNext,
  recordPlaybackFailure,
  reorderQueue,
  resolveActiveQueueProvider
} from '@renderer/stores/queue-logic';
import { useLibraryStore } from '@renderer/stores/library-store';
import { clearLyricsCache, usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { AudioEngine, audioEngine } from '@renderer/audio/audio-engine';
import {
  EQ_BAND_FREQUENCIES,
  EQ_PRESETS,
  sanitizeEqBands,
  sanitizeEqPreset,
  sanitizePlaybackRate
} from '@shared/audio-eq';
import { DEFAULT_APP_SETTINGS } from '@shared/settings';
import type { QianliAPI } from '@shared/ipc-channels';
import type { AppResult, PersistedPlayerState, ProviderId, StreamResolution, UnifiedTrack } from '@shared/types';

const makeTrack = (uid: string, provider: ProviderId = 'netease'): UnifiedTrack => ({
  uid,
  id: uid.split(':')[1],
  provider,
  title: `Track ${uid}`,
  artists: ['Artist'],
  album: 'Album',
  coverUrl: '',
  durationMs: 180_000,
  playable: true
});

function createMockAudioClass(options: { emitPlayOnPlay?: boolean; readyState?: number } = {}) {
  const instances: Array<{
    src: string;
    preload: string;
    paused: boolean;
    currentTime: number;
    duration: number;
    playbackRate: number;
    volume: number;
    readyState?: number;
    error: { code: number; message?: string } | null;
    listeners: Record<string, Array<() => unknown>>;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    load: ReturnType<typeof vi.fn>;
    removeAttribute: ReturnType<typeof vi.fn>;
    trigger(event: string): Promise<void>;
  }> = [];

  class MockAudio {
    src = '';
    preload = '';
    paused = true;
    currentTime = 0;
    duration = 180;
    playbackRate = 1;
    volume = 1;
    readyState: number | undefined = options.readyState;
    error: { code: number; message?: string } | null = null;
    listeners: Record<string, Array<() => unknown>> = {};
    play = vi.fn(async () => {
      this.paused = false;
      if (options.emitPlayOnPlay) {
        await this.trigger('play');
      }
    });
    pause = vi.fn(() => {
      this.paused = true;
    });
    load = vi.fn(() => {});
    removeAttribute = vi.fn((attr: string) => {
      if (attr === 'src') this.src = '';
    });

    constructor() {
      instances.push(this);
    }

    addEventListener(event: string, cb: () => unknown) {
      this.listeners[event] ??= [];
      this.listeners[event].push(cb);
    }

    removeEventListener(event: string, cb: () => unknown) {
      if (!this.listeners[event]) return;
      this.listeners[event] = this.listeners[event].filter((fn) => fn !== cb);
    }

    async trigger(event: string) {
      for (const cb of [...(this.listeners[event] ?? [])]) {
        await cb();
      }
    }
  }

  return { MockAudio, instances };
}

type MockQianliAPI = QianliAPI & { saveStateSync?: ReturnType<typeof vi.fn> };

function createMockQianliAPI(overrides: Partial<MockQianliAPI> = {}): MockQianliAPI {
  return {
    minimizeWindow: vi.fn(async () => {}),
    toggleMaximizeWindow: vi.fn(async () => {}),
    closeWindow: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    applySystemSettings: vi.fn(async (payload) => ({
      ok: true,
      data: {
        effectiveTheme: payload.themePreference === 'light' ? ('light' as const) : ('dark' as const),
        launchAtLogin: payload.launchAtLogin
      }
    })),
    getAllAuthStatus: vi.fn(async () => ({
      ok: true,
      data: {
        netease: { provider: 'netease' as const, loggedIn: false }, qq: { provider: 'qq' as const, loggedIn: false }
      }
    })),
    startQrLogin: vi.fn(async () => ({ ok: false })),
    pollQrLogin: vi.fn(async () => ({ ok: false })),
    cancelQrLogin: vi.fn(async () => ({ ok: true, data: true })),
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
        updatedAt: 0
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
    getTrackStream: vi.fn(async (_provider, id) => ({
      ok: true,
      data: { streamUrl: `http://127.0.0.1:9999/stream/${id}`, isPreviewOnly: false, expiresAt: Date.now() + 60_000 }
    })),
    getTrackLyrics: vi.fn(async () => ({ ok: true, data: [] })),
    loadState: vi.fn(async () => ({ ok: true, data: null })),
    saveState: vi.fn(async () => ({ ok: true })),
    saveStateSync: vi.fn(() => true),
    onMediaAction: vi.fn(() => () => {}),
    onAuthUpdated: vi.fn(() => () => {}),
    onSystemThemeUpdated: vi.fn(() => () => {}),
    ...overrides
  };
}

describe('queue-logic', () => {
  it('支持曲目去重入队', () => {
    const t1 = makeTrack('netease:1', 'netease');
    const t2 = makeTrack('netease:2', 'netease');
    let q = createInitialQueueState().queue;
    q = enqueueTrack(q, t1);
    q = enqueueTrack(q, t2);
    q = enqueueTrack(q, t1);
    expect(q.map((t) => t.uid)).toEqual(['netease:1', 'netease:2']);
  });

  it('按 list / repeat-one / shuffle 及 reason 区分计算下一首索引', () => {
    expect(computeNextIndex(2, 3, 'list', 1)).toBe(0);
    expect(computeNextIndex(0, 3, 'list', -1)).toBe(2);
    // repeat-one: 自然播完循环当前曲目，手动切歌步进，出错停止 (-1)
    expect(computeNextIndex(1, 3, 'repeat-one', 1, Math.random, 'ended')).toBe(1);
    expect(computeNextIndex(1, 3, 'repeat-one', 1, Math.random, 'manual')).toBe(2);
    expect(computeNextIndex(0, 3, 'repeat-one', -1, Math.random, 'manual')).toBe(2);
    expect(computeNextIndex(1, 3, 'repeat-one', 1, Math.random, 'error')).toBe(-1);

    const nextShuffle = computeNextIndex(1, 4, 'shuffle', 1, () => 0.9);
    expect(nextShuffle).not.toBe(1);
    expect(nextShuffle).toBeGreaterThanOrEqual(0);
    expect(nextShuffle).toBeLessThan(4);
  });

  it('处理空队列、单曲队列与随机撞车回退边界', () => {
    expect(computeNextIndex(0, 0, 'list', 1)).toBe(-1);
    expect(computeNextIndex(0, 1, 'shuffle', 1)).toBe(0);
    expect(computeNextIndex(-1, 3, 'repeat-one', 1)).toBe(0);
    expect(computeNextIndex(1, 4, 'shuffle', 1, () => 0.25)).toBe(2);
  });

  it('启动恢复完整随机顺序，最后一首播完不再循环', async () => {
    const queue = Array.from({length:301}, (_,i) => makeTrack('netease:' + i));
    const shuffleOrder = queue.map((_,i) => 300-i);
    vi.stubGlobal('window', {qianliAPI: createMockQianliAPI({loadState:async () => ({ok:true, data:{
      queue, shuffleOrder, currentIndex:0, playMode:'shuffle', theme:'dark', volume:0.6
    }})})});
    const init = vi.spyOn(audioEngine, 'init');
    await usePlayerStore.getState().init();
    expect(usePlayerStore.getState().shuffleOrder).toEqual(shuffleOrder);
    usePlayerStore.getState().setSleepTimer('queue');
    init.mock.calls.at(-1)![0].onEnded();
    expect(usePlayerStore.getState().sleepBoundary).toBeNull();
    expect(usePlayerStore.getState().currentIndex).toBe(0);
    init.mockRestore();
    vi.unstubAllGlobals();
  });

  it('定时渐弱可取消，恢复原音量，仅明确选择退出时退出', () => {
    vi.useFakeTimers();
    const quitAfterSleep = vi.fn();
    const volume = vi.spyOn(audioEngine, 'setVolume');
    vi.stubGlobal('window', {qianliAPI:createMockQianliAPI({quitAfterSleep})});
    try {
      const player = usePlayerStore.getState();
      player.setVolume(0.8);
      player.setSleepTimer(1);
      vi.advanceTimersByTime(52500);
      expect(volume.mock.calls.at(-1)?.[0]).toBeCloseTo(0.32);
      player.setSleepTimer(null);
      expect(volume.mock.calls.at(-1)?.[0]).toBeCloseTo(0.64);
      vi.advanceTimersByTime(10000);
      expect(quitAfterSleep).not.toHaveBeenCalled();
      player.setSleepTimer(1,true,false);
      vi.advanceTimersByTime(60000);
      expect(quitAfterSleep).toHaveBeenCalledOnce();
    } finally {
      volume.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('手动恢复保存队列和切换前的队列均保持暂停', () => {
    const t = makeTrack('netease:123');
    const old = makeTrack('netease:321');
    usePlayerStore.setState({ queue:[old], currentIndex:0, currentTimeMs:1000 });
    usePlayerStore.getState().restoreQueue({queue:[t], currentIndex:0, currentTimeMs:2000, shuffleOrder:[0], playMode:'shuffle'});
    expect(usePlayerStore.getState().currentTimeMs).toBe(2000);
    expect(usePlayerStore.getState().isPlaying).toBe(false);
    usePlayerStore.getState().restoreQueue(usePlayerStore.getState().previousQueue!);
    expect(usePlayerStore.getState().queue[0].uid).toBe(old.uid);
    usePlayerStore.getState().clearQueue();
  });

  it('播完本首触发一次暂停并取消自动切歌', async () => {
    vi.stubGlobal('window', { qianliAPI:createMockQianliAPI({}) });
    const init = vi.spyOn(audioEngine,'init');
    await usePlayerStore.getState().init();
    const callbacks = init.mock.calls.at(-1)![0];
    usePlayerStore.setState({queue:[makeTrack('netease:1'), makeTrack('netease:2')],currentIndex:0, isPlaying:true});
    usePlayerStore.getState().setSleepTimer('track');
    callbacks.onEnded();
    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(usePlayerStore.getState().sleepBoundary).toBeNull();
    expect(usePlayerStore.getState().isPlaying).toBe(false);
    init.mockRestore();
    vi.unstubAllGlobals();
  });

  it('连续播放失败达 3 次触发熔断', () => {
    expect(recordPlaybackFailure(0)).toEqual({ nextCount: 1, shouldTripCircuit: false });
    expect(recordPlaybackFailure(1)).toEqual({ nextCount: 2, shouldTripCircuit: false });
    expect(recordPlaybackFailure(2)).toEqual({ nextCount: 3, shouldTripCircuit: true });
  });

  it('按当前播放曲目、歌单与登录状态推导激活播放器并过滤队列', () => {
    const n1 = makeTrack('netease:1', 'netease');
    const n2 = makeTrack('netease:2', 'netease');
    const queue = [n1, n2];

    expect(
      resolveActiveQueueProvider({
        currentTrack: n1,
        activePlaylistProvider: null,
        activeView: 'playlist',
        searchFilter: 'all',
        loggedInProviders: ['netease'],
        queue
      })
    ).toBe('netease');

    expect(
      resolveActiveQueueProvider({
        currentTrack: null,
        activePlaylistProvider: 'netease',
        activeView: 'playlist',
        searchFilter: 'all',
        loggedInProviders: ['netease'],
        queue
      })
    ).toBe('netease');

    expect(
      resolveActiveQueueProvider({
        currentTrack: null,
        activePlaylistProvider: null,
        activeView: 'playlist',
        searchFilter: 'all',
        loggedInProviders: [],
        queue: []
      })
    ).toBeNull();

    expect(filterQueueByProvider(queue, 'netease')).toEqual([
      { track: n1, queueIndex: 0 },
      { track: n2, queueIndex: 1 }
    ]);

    // 混合队列（网易云 + 本地）返回 null 以便无缝展示全部曲目，不隐藏在线或本地曲目
    const l1 = makeTrack('local:abcdef0123456789abcdef01', 'local');
    const mixedQueue = [n1, l1, n2];
    const mixedProvider = resolveActiveQueueProvider({
      currentTrack: l1,
      activePlaylistProvider: null,
      activeView: 'local',
      searchFilter: 'all',
      loggedInProviders: ['netease'],
      queue: mixedQueue
    });
    expect(mixedProvider).toBeNull();
    expect(filterQueueByProvider(mixedQueue, mixedProvider)).toEqual([
      { track: n1, queueIndex: 0 },
      { track: l1, queueIndex: 1 },
      { track: n2, queueIndex: 2 }
    ]);
  });

  it('buildShuffledOrder 将有效锚点固定首位并无重复覆盖 0..length-1', () => {
    expect(buildShuffledOrder(0, 0)).toEqual([]);
    expect(buildShuffledOrder(1, 0)).toEqual([0]);

    const order = buildShuffledOrder(6, 3, () => 0.42);
    expect(order).toHaveLength(6);
    expect(order[0]).toBe(3);
    expect([...order].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);

    const unanchored = buildShuffledOrder(5, -1, () => 0.3);
    expect(unanchored).toHaveLength(5);
    expect([...unanchored].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  it('insertTrackNext 正确处理空队列、新曲目、已有曲目在当前前/后移位与当前曲目本身', () => {
    const t0 = makeTrack('netease:0');
    const t1 = makeTrack('netease:1');
    const t2 = makeTrack('netease:2');
    const t3 = makeTrack('netease:3');
    const t4 = makeTrack('netease:4');

    // 空队列插入 index 0
    const fromEmpty = insertTrackNext([], -1, t0);
    expect(fromEmpty.queue.map((t) => t.uid)).toEqual(['netease:0']);
    expect(fromEmpty.currentIndex).toBe(-1);

    // 新曲目插入 currentIndex + 1
    const insertedNew = insertTrackNext([t0, t1, t2], 0, t3);
    expect(insertedNew.queue.map((t) => t.uid)).toEqual(['netease:0', 'netease:3', 'netease:1', 'netease:2']);
    expect(insertedNew.currentIndex).toBe(0);

    // 已有曲目在当前之后：移到 currentIndex + 1，currentIndex 保持指向原曲目
    const movedFromAfter = insertTrackNext([t0, t1, t2, t3], 0, t3);
    expect(movedFromAfter.queue.map((t) => t.uid)).toEqual(['netease:0', 'netease:3', 'netease:1', 'netease:2']);
    expect(movedFromAfter.currentIndex).toBe(0);
    expect(movedFromAfter.queue[movedFromAfter.currentIndex].uid).toBe('netease:0');

    // 已有曲目在当前之前：移到 currentIndex + 1，currentIndex 同步前移保持指向原曲目
    const movedFromBefore = insertTrackNext([t0, t1, t2, t3], 2, t0);
    expect(movedFromBefore.queue.map((t) => t.uid)).toEqual(['netease:1', 'netease:2', 'netease:0', 'netease:3']);
    expect(movedFromBefore.currentIndex).toBe(1);
    expect(movedFromBefore.queue[movedFromBefore.currentIndex].uid).toBe('netease:2');

    // 若就是当前曲目本身则保持不变
    const sameTrack = insertTrackNext([t0, t1, t2], 1, t1);
    expect(sameTrack.queue.map((t) => t.uid)).toEqual(['netease:0', 'netease:1', 'netease:2']);
    expect(sameTrack.currentIndex).toBe(1);

    // 未选中曲目（currentIndex = -1）时插入队列首位
    const noCurrent = insertTrackNext([t0, t1], -1, t4);
    expect(noCurrent.queue.map((t) => t.uid)).toEqual(['netease:4', 'netease:0', 'netease:1']);
    expect(noCurrent.currentIndex).toBe(-1);
  });

  it('reorderQueue 移动曲目并精确维护 currentIndex（拖到当前前/后与拖当前曲目本身）', () => {
    const tracks = [0, 1, 2, 3, 4].map((i) => makeTrack(`netease:${i}`));

    // 将当前曲目之后的元素拖到当前之前
    const afterToBefore = reorderQueue(tracks, 2, 4, 1);
    expect(afterToBefore.queue.map((t) => t.uid)).toEqual([
      'netease:0',
      'netease:4',
      'netease:1',
      'netease:2',
      'netease:3'
    ]);
    expect(afterToBefore.currentIndex).toBe(3);
    expect(afterToBefore.queue[afterToBefore.currentIndex].uid).toBe('netease:2');

    // 将当前曲目之前的元素拖到当前之后
    const beforeToAfter = reorderQueue(tracks, 2, 0, 3);
    expect(beforeToAfter.queue.map((t) => t.uid)).toEqual([
      'netease:1',
      'netease:2',
      'netease:3',
      'netease:0',
      'netease:4'
    ]);
    expect(beforeToAfter.currentIndex).toBe(1);
    expect(beforeToAfter.queue[beforeToAfter.currentIndex].uid).toBe('netease:2');

    // 拖动当前曲目本身
    const moveCurrent = reorderQueue(tracks, 2, 2, 4);
    expect(moveCurrent.queue.map((t) => t.uid)).toEqual([
      'netease:0',
      'netease:1',
      'netease:3',
      'netease:4',
      'netease:2'
    ]);
    expect(moveCurrent.currentIndex).toBe(4);
    expect(moveCurrent.queue[moveCurrent.currentIndex].uid).toBe('netease:2');

    // 越界参数安全返回原状态
    const outOfBounds = reorderQueue(tracks, 2, -1, 10);
    expect(outOfBounds.queue).toBe(tracks);
    expect(outOfBounds.currentIndex).toBe(2);
  });
});

describe('player-store & audio-engine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearLyricsCache();
    usePlayerStore.setState({
      queue: [],
      currentIndex: -1,
      isFmQueue: false,
      fmQueueProvider: null,
      isPlaying: false,
      isLoadingStream: false,
      isTransitioning: false,
      hasLoadedCurrentTrack: false,
      currentTimeMs: 0,
      durationMs: 0,
      volume: 0.72,
      lastNonZeroVolume: 0.72,
      playMode: 'list',
      audioQuality: 'exhigh',
      audioQualityByProvider: { netease: 'exhigh', qq: 'exhigh' },
      resolvedQuality: null,
      currentBitrate: null,
      isPreviewOnly: false,
      previewStartMs: 0,
      previewEndMs: 0,
      lyrics: [],
      lyricsStatus: 'idle',
      lyricsTrackUid: null,
      consecutiveFailures: 0,
      shuffleOrder: [],
      playHistory: [],
      sleepTimerEndAt: null,
      sleepTimerDurationMin: null
    });
    audioEngine.setFadeEnabled(false);
    audioEngine.setSmartTransitionEnabled(false);
    useUiStore.setState({ theme: 'dark', activeProvider: 'netease', hasExplicitActiveProvider: false, settings: { ...DEFAULT_APP_SETTINGS }, toast: null });
    useLibraryStore.getState().clearPrivateLibrary('netease');
    useLibraryStore.getState().clearPrivateLibrary('qq');
  });


  it('切换同一首歌的音质不丢弃在途歌词', async () => {
    let finish!: () => void;
    const api = createMockQianliAPI({
      getTrackLyrics: () => new Promise(resolve => {
        finish = () => resolve({ ok: true, data: [{ timeMs: 0, text: '首句' }] });
      })
    });
    vi.stubGlobal('window', { qianliAPI: api });
    const player = usePlayerStore.getState();
    await player.playTrack(makeTrack('netease:781', 'netease'));
    await player.setAudioQuality('standard');
    finish();
    await vi.waitFor(() => expect(usePlayerStore.getState().lyricsStatus).toBe('ready'), { timeout: 150 });
  });

  it('删除待恢复曲目不把进度写给下一首', () => {
    const api = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: api });
    const queue = ['11','12'].map(id => makeTrack('netease:' + id, 'netease'));
    usePlayerStore.setState({ queue, currentIndex: 0 });
    const player = usePlayerStore.getState();
    player.seek(69000);
    player.removeFromQueue(queue[0].uid);
    player.flushPersist();
    expect(api.saveStateSync).toHaveBeenCalledWith(expect.not.objectContaining({ resumeTimeMs: 69000 }));
  });

  it('睡眠到期后迟到的音源不能起播', async () => {
    vi.useFakeTimers();
    const api = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: api });
    const player = usePlayerStore.getState();
    const spy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    try {
      player.setSleepTimer(1);
      const pending = player.playTrack(makeTrack('netease:782', 'netease'));
      vi.advanceTimersByTime(60000);
      await pending;
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  it('恢复网易云、QQ 和本地混合队列，按原顺序切换来源', async () => {
    const queue = [makeTrack('netease:101'), makeTrack('qq:ABC001','qq'), makeTrack('local:0123456789abcdef01234567','local')];
    const saved: PersistedPlayerState = { queue, currentIndex: 0, playMode: 'list', volume: 0.5, theme: 'dark' };
    const api = createMockQianliAPI({loadState: vi.fn(async () => ({ok:true, data:saved}))});
    vi.stubGlobal('window', {qianliAPI:api});
    const player = usePlayerStore.getState();
    await player.init();
    expect(usePlayerStore.getState().queue.map(t => t.uid)).toEqual(queue.map(t => t.uid));
    await player.nextTrack();
    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(vi.mocked(api.getTrackStream).mock.calls.some(([provider,id]) => provider === 'qq' && id === 'ABC001')).toBe(true);
    await player.nextTrack();
    expect(usePlayerStore.getState().currentIndex).toBe(2);
    expect(api.scrobbleTrack).not.toHaveBeenCalled();
  });

  it('区分恢复队列首次播放与 0s 处暂停恢复，不重复拉流', async () => {
    const t1 = makeTrack('netease:101', 'netease');
    const saved: PersistedPlayerState = {
      queue: [t1],
      currentIndex: 0,
      playMode: 'list',
      volume: 0.5,
      theme: 'dark'
    };
    const mockApi = createMockQianliAPI({
      loadState: vi.fn(async () => ({ ok: true, data: saved }))
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const toggleSpy = vi.spyOn(audioEngine, 'togglePlay').mockImplementation(() => {});

    await usePlayerStore.getState().init();
    expect(usePlayerStore.getState().hasLoadedCurrentTrack).toBe(false);
    expect(usePlayerStore.getState().lastNonZeroVolume).toBe(0.5);

    // 首次点击播放：尚未加载到 <audio>，应触发拉流
    usePlayerStore.getState().togglePlay();
    await vi.waitFor(() => {
      expect(mockApi.getTrackStream).toHaveBeenCalledTimes(1);
      expect(usePlayerStore.getState().hasLoadedCurrentTrack).toBe(true);
    });

    // 0s 处暂停后再次 togglePlay：直接切换播放，不重新拉流
    usePlayerStore.setState({ isPlaying: false, currentTimeMs: 0 });
    usePlayerStore.getState().togglePlay();
    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(mockApi.getTrackStream).toHaveBeenCalledTimes(1);
    toggleSpy.mockRestore();
  });

  it.each([
    ['qq', -1, false, true],
    ['netease', 5_000, false, true],
    ['qq', 60_000, false, false],
    ['netease', -1, true, false],
    ['local', -1, false, false]
  ] as const)('暂停续播 %s 剩余 %i ms，缓存 %s，重拉 %s', async (provider, ttl, fromCache, refresh) => {
    const track = makeTrack(provider + ':123', provider);
    const getTrackStream = vi.fn().mockResolvedValue({
      ok: true, data: { streamUrl: 'fresh', isPreviewOnly: false, expiresAt: Date.now() + 60_000 }
    }).mockResolvedValueOnce({
      ok: true, data: { streamUrl: 'first', isPreviewOnly: false, expiresAt: Date.now() + ttl, fromCache }
    });
    vi.stubGlobal('window', { qianliAPI: createMockQianliAPI({ getTrackStream }) });
    const load = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    const toggle = vi.spyOn(audioEngine, 'togglePlay').mockImplementation(() => {});
    const player = usePlayerStore.getState();
    await player.init();
    await player.playTrack(track, [track]);
    usePlayerStore.setState({ isPlaying: false, currentTimeMs: 42_000 });
    player.togglePlay();
    if (refresh) {
      await vi.waitFor(() => expect(load).toHaveBeenLastCalledWith('fresh', track, { startTimeMs: 42_000 }));
      expect(toggle).not.toHaveBeenCalled();
    } else {
      expect(toggle).toHaveBeenCalledTimes(1);
    }
    expect(getTrackStream).toHaveBeenCalledTimes(refresh ? 2 : 1);
  });

  it('同步保存失败应告知用户', async () => {
    const api = createMockQianliAPI();
    api.saveStateSync = vi.fn(() => false);
    vi.stubGlobal('window', { qianliAPI: api });
    await usePlayerStore.getState().init();
    usePlayerStore.getState().flushPersist();
    expect(useUiStore.getState().toast?.message).toContain('保存播放器状态失败');
  });

  it('init 后切换主题会自动防抖持久化，flushPersist 立即调用 saveStateSync 并取消防抖', async () => {
    vi.useFakeTimers();
    const mockApi = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: mockApi });

    await usePlayerStore.getState().init();
    useUiStore.getState().setTheme('light');

    // 未到 500ms 前调用 flushPersist，应立即同步落盘且不再触发异步 saveState
    usePlayerStore.getState().flushPersist();
    expect(mockApi.saveStateSync).toHaveBeenCalledWith(
      expect.objectContaining({ theme: 'light' })
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(mockApi.saveState).not.toHaveBeenCalled();
  });

  it('【P0-4 回归】<audio> play 事件在 error 前触发时不重置 consecutiveFailures，仅 playing 清零', async () => {
    const tracks = [
      makeTrack('netease:1', 'netease'),
      makeTrack('netease:2', 'netease'),
      makeTrack('netease:3', 'netease'),
      makeTrack('netease:4', 'netease')
    ];
    const mockApi = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: mockApi });

    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const volumeSpy = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    const loadAndPlaySpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {
      // 模拟真实 Chromium：el.play() 立即触发 play 事件（onPlayingChange(true)），随后流加载失败触发 onFatalError
      capturedCallbacks?.onPlayingChange(true);
      capturedCallbacks?.onFatalError('音频流加载失败');
    });

    try {
      await usePlayerStore.getState().init();
      await usePlayerStore.getState().playTrack(tracks[0], tracks);

      await vi.waitFor(() => {
        expect(usePlayerStore.getState().consecutiveFailures).toBe(3);
      });

      // 第 3 次失败后熔断停止，不会继续请求第 4 首曲目
      expect(mockApi.getTrackStream).toHaveBeenCalledTimes(3);
      expect(usePlayerStore.getState().currentIndex).toBe(2);
      expect(useUiStore.getState().toast?.message).toContain('连续失败已暂停');

      // 仅真正进入 playing（onPlaybackStarted）后清零失败计数
      capturedCallbacks!.onPlayingChange(true);
      expect(usePlayerStore.getState().consecutiveFailures).toBe(3);
      capturedCallbacks!.onPlaybackStarted?.();
      expect(usePlayerStore.getState().consecutiveFailures).toBe(0);
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      volumeSpy.mockRestore();
      loadAndPlaySpy.mockRestore();
    }
  });

  it('getTrackStream 返回 AUTH_EXPIRED 或 RATE_LIMITED 时立即停止，不自动跳歌', async () => {
    const tracks = [makeTrack('netease:1'), makeTrack('netease:2')];
    const getTrackStream = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'AUTH_EXPIRED', message: '登录态已失效' }
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'RATE_LIMITED', message: '触发风控限流' }
      });
    const mockApi = createMockQianliAPI({ getTrackStream });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});

    try {
      await usePlayerStore.getState().playTrack(tracks[0], tracks);
      expect(getTrackStream).toHaveBeenCalledTimes(1);
      expect(usePlayerStore.getState().currentIndex).toBe(0);
      expect(usePlayerStore.getState().isPlaying).toBe(false);
      expect(useUiStore.getState().toast?.message).toContain('登录态已失效');

      await usePlayerStore.getState().playIndex(1);
      expect(getTrackStream).toHaveBeenCalledTimes(2);
      expect(usePlayerStore.getState().currentIndex).toBe(1);
      expect(useUiStore.getState().toast?.message).toContain('风控限流');
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it('VIP 试听曲目保存 previewStartMs/previewEndMs 并在清空时重置，且弹出试听提示', async () => {
    const t1 = makeTrack('netease:55');
    const mockApi = createMockQianliAPI({
      getTrackStream: vi.fn(async () => ({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/55',
          isPreviewOnly: true,
          previewStartMs: 45_000,
          previewEndMs: 75_000,
          expiresAt: Date.now() + 60_000
        }
      }))
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const clearSpy = vi.spyOn(audioEngine, 'clearSource').mockImplementation(() => {});

    try {
      await usePlayerStore.getState().playTrack(t1, [t1]);
      expect(usePlayerStore.getState().isPreviewOnly).toBe(true);
      expect(usePlayerStore.getState().previewStartMs).toBe(45_000);
      expect(usePlayerStore.getState().previewEndMs).toBe(75_000);
      expect(useUiStore.getState().toast?.message).toContain('30 秒试听');

      usePlayerStore.getState().clearQueue();
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(usePlayerStore.getState().previewStartMs).toBe(0);
      expect(usePlayerStore.getState().previewEndMs).toBe(0);
      expect(usePlayerStore.getState().isPreviewOnly).toBe(false);
    } finally {
      loadSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  it('AudioEngine 真实 DOM readyState >= 1 时切换 src 仍等待 loadedmetadata 并钳制 seek 位置，多轮恢复保留进度', async () => {
    const { MockAudio, instances } = createMockAudioClass({ readyState: 4 });
    vi.stubGlobal('Audio', MockAudio);

    const onRecovery = vi
      .fn()
      .mockResolvedValueOnce('http://127.0.0.1:9999/stream/1-retry1')
      .mockResolvedValueOnce('http://127.0.0.1:9999/stream/1-retry2');

    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: () => {},
      onEnded: () => {},
      onPlayingChange: () => {},
      onStreamExpiredRecovery: onRecovery,
      onFatalError: () => {},
      onNext: () => {},
      onPrev: () => {}
    });

    // 加载并携带 startTimeMs = 90s（模拟切音质），即使 readyState === 4 也不应立即覆盖 currentTime，须等 loadedmetadata
    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'), {
      startTimeMs: 90_000
    });
    const audioEl = instances[0];
    expect(audioEl.currentTime).toBe(0);

    // 触发 loadedmetadata 后应用并钳制到 duration - 0.5
    audioEl.duration = 30;
    await audioEl.trigger('loadedmetadata');
    expect(audioEl.currentTime).toBe(29.5);

    // 模拟播放到 20s 触发第 1 轮错误恢复
    audioEl.currentTime = 20;
    audioEl.error = { code: 2 };
    await audioEl.trigger('error');
    expect(onRecovery).toHaveBeenNthCalledWith(1, 20, expect.objectContaining({ attempt: 1 }));

    // 模拟新流尚未 loadedmetadata，currentTime 归 0 后即再次报错：第 2 轮仍保留 20s 进度
    audioEl.currentTime = 0;
    audioEl.error = { code: 2 };
    await audioEl.trigger('error');
    expect(onRecovery).toHaveBeenNthCalledWith(2, 20, expect.objectContaining({ attempt: 2 }));
  });

  it('prepareLoad/clearSource 彻底卸载 src 并阻断旧流事件，SMTC play 经由 onPlayRequest 回调', async () => {
    const { MockAudio, instances } = createMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    const handlers: Record<string, (() => void) | null> = {};
    const mockMediaSession = {
      metadata: null as unknown,
      playbackState: 'none',
      setActionHandler: vi.fn((action: string, handler: (() => void) | null) => {
        handlers[action] = handler;
      }),
      setPositionState: vi.fn()
    };
    vi.stubGlobal('navigator', { mediaSession: mockMediaSession });

    const onTimeUpdate = vi.fn();
    const onPlayRequest = vi.fn();
    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate,
      onEnded: () => {},
      onPlayingChange: () => {},
      onStreamExpiredRecovery: async () => null,
      onFatalError: () => {},
      onPlayRequest,
      onNext: () => {},
      onPrev: () => {}
    });

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    const audioEl = instances[0];
    engine.clearSource();

    expect(audioEl.removeAttribute).toHaveBeenCalledWith('src');
    expect(audioEl.load).toHaveBeenCalled();
    expect(mockMediaSession.metadata).toBeNull();
    expect(mockMediaSession.playbackState).toBe('none');

    // 清空后遗留事件不会触发回调
    await audioEl.trigger('timeupdate');
    expect(onTimeUpdate).not.toHaveBeenCalled();

    // SMTC play 经由回调而非直接播放幽灵音频
    handlers.play?.();
    expect(onPlayRequest).toHaveBeenCalledTimes(1);
    expect(audioEl.play).toHaveBeenCalledTimes(1);
  });

  it('音频流恢复在途切歌时忽略旧曲目的过期恢复结果', async () => {
    const { MockAudio, instances } = createMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    let resolveRecovery!: (val: string | null) => void;
    const recoveryPromise = new Promise<string | null>((resolve) => {
      resolveRecovery = resolve;
    });
    const onFatalError = vi.fn();

    const t1 = makeTrack('netease:1', 'netease');
    const t2 = makeTrack('netease:2', 'netease');

    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: () => {},
      onEnded: () => {},
      onPlayingChange: () => {},
      onStreamExpiredRecovery: () => recoveryPromise,
      onFatalError,
      onNext: () => {},
      onPrev: () => {}
    });

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', t1);
    const audioEl = instances[0];
    const errTask = audioEl.trigger('error');

    // 在 recoveryPromise 尚未返回时切歌到 t2
    await engine.loadAndPlay('http://127.0.0.1:9999/stream/2', t2);
    resolveRecovery('http://127.0.0.1:9999/stream/1-fresh');
    await errTask;

    expect(audioEl.src).toBe('http://127.0.0.1:9999/stream/2');
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('repeat-one 模式下手动 nextTrack 正常切到下一首，且失败时停止不死循环重试', async () => {
    const tracks = [makeTrack('netease:1'), makeTrack('netease:2')];
    const getTrackStream = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: { streamUrl: 'http://127.0.0.1:9999/stream/2', isPreviewOnly: false, expiresAt: Date.now() + 60_000 }
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'UNAVAILABLE_TRACK', message: '无版权' }
      });
    const mockApi = createMockQianliAPI({ getTrackStream });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});

    try {
      usePlayerStore.setState({
        queue: tracks,
        currentIndex: 0,
        playMode: 'repeat-one'
      });

      await usePlayerStore.getState().nextTrack();
      expect(usePlayerStore.getState().currentIndex).toBe(1);

      // repeat-one 下目标曲目失败仅尝试 1 次即停，不反复重拉同一首
      await usePlayerStore.getState().playIndex(0);
      expect(getTrackStream).toHaveBeenCalledTimes(2);
      expect(usePlayerStore.getState().currentIndex).toBe(0);
    } finally {
      loadSpy.mockRestore();
      prepareSpy.mockRestore();
    }
  });

  it('setAudioQuality 切换音质时读取最新进度与播放态，失败时回滚 audioQuality', async () => {
    const t1 = makeTrack('netease:777', 'netease');
    let resolveStream!: (val: Awaited<ReturnType<QianliAPI['getTrackStream']>>) => void;
    const streamPromise = new Promise<Awaited<ReturnType<QianliAPI['getTrackStream']>>>((resolve) => {
      resolveStream = resolve;
    });
    const getTrackStream = vi
      .fn()
      .mockReturnValueOnce(streamPromise)
      .mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK_ERROR', message: '网络失败' } });

    const mockApi = createMockQianliAPI({ getTrackStream });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});

    try {
      usePlayerStore.setState({
        queue: [t1],
        currentIndex: 0,
        hasLoadedCurrentTrack: true,
        isPlaying: true,
        currentTimeMs: 42_000,
        audioQuality: 'exhigh'
      });

      const switchTask = usePlayerStore.getState().setAudioQuality('lossless');
      // 模拟在异步拉流期间歌曲前进了 3 秒且用户暂停
      const pause = vi.spyOn(audioEngine, 'togglePlay').mockImplementation(() => usePlayerStore.setState({ isPlaying: false }));
      usePlayerStore.setState({ currentTimeMs: 45_000 });
      usePlayerStore.getState().togglePlay();
      pause.mockRestore();
      resolveStream({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/777?q=lossless',
          isPreviewOnly: false,
          quality: 'lossless',
          bitrate: 921000,
          expiresAt: Date.now() + 60_000
        }
      });
      await switchTask;

      expect(loadSpy).toHaveBeenCalledWith(
        'http://127.0.0.1:9999/stream/777?q=lossless',
        t1,
        { startTimeMs: 45_000, autoPlay: false }
      );
      expect(usePlayerStore.getState().audioQuality).toBe('lossless');

      // 再次切换 hires 失败时回滚至 lossless
      await usePlayerStore.getState().setAudioQuality('hires');
      expect(usePlayerStore.getState().audioQuality).toBe('lossless');
    } finally {
      loadSpy.mockRestore();
    }
  });

  it('音量百分比按平方曲线转换为输出增益，恢复进度与手动调节一致', async () => {
    const api = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: api });
    vi.mocked(api.loadState).mockResolvedValueOnce({
      ok: true, data: { volume: 0.5, queue: [], currentIndex: -1, playMode: 'list', theme: 'dark' }
    });
    const gain = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    try {
      await usePlayerStore.getState().init();
      expect(usePlayerStore.getState().volume).toBe(0.5);
      expect(gain).toHaveBeenLastCalledWith(0.25);
      for (const [percent, amplitude] of [[1, 1], [0.75, 0.5625], [0.5, 0.25], [0.25, 0.0625], [0, 0]]) {
        usePlayerStore.getState().setVolume(percent);
        expect(gain).toHaveBeenLastCalledWith(amplitude);
        expect(usePlayerStore.getState().volume).toBe(percent);
      }
    } finally {
      gain.mockRestore();
    }
  });

  it('setVolume/seek 忽略非有限值并维护共享 lastNonZeroVolume', () => {
    const volSpy = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    const seekSpy = vi.spyOn(audioEngine, 'seek').mockImplementation(() => {});
    try {
      usePlayerStore.setState({ hasLoadedCurrentTrack: true });
      usePlayerStore.getState().setVolume(0.35);
      expect(usePlayerStore.getState().volume).toBe(0.35);
      expect(usePlayerStore.getState().lastNonZeroVolume).toBe(0.35);

      usePlayerStore.getState().setVolume(0);
      expect(usePlayerStore.getState().volume).toBe(0);
      expect(usePlayerStore.getState().lastNonZeroVolume).toBe(0.35);

      usePlayerStore.getState().setVolume(Number.NaN);
      usePlayerStore.getState().setVolume(Number.POSITIVE_INFINITY);
      expect(usePlayerStore.getState().volume).toBe(0);

      usePlayerStore.getState().seek(Number.NaN);
      expect(seekSpy).not.toHaveBeenCalled();
    } finally {
      volSpy.mockRestore();
      seekSpy.mockRestore();
    }
  });

  it('isLoadingStream 为 true 时 togglePlay 提前返回，且恢复队列过滤旧平台曲目、钳制 currentIndex 与非法 volume', async () => {
    const t1 = makeTrack('netease:10', 'netease');
    const t2 = makeTrack('netease:20', 'netease');
    const legacyRemoved = { ...makeTrack('netease:99', 'netease'), uid: 'qishui:99', provider: 'qishui' } as unknown as UnifiedTrack;
    const mockApi = createMockQianliAPI({
      loadState: vi.fn(async () => ({
        ok: true,
        data: {
          queue: [t1, legacyRemoved, t2],
          currentIndex: 99,
          playMode: 'list' as const,
          volume: Number.NaN,
          theme: 'dark' as const
        }
      }))
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    await usePlayerStore.getState().init();
    expect(usePlayerStore.getState().queue.map((t) => t.uid)).toEqual(['netease:10', 'netease:20']);
    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(usePlayerStore.getState().volume).toBe(0.72);

    const toggleSpy = vi.spyOn(audioEngine, 'togglePlay').mockImplementation(() => {});
    try {
      usePlayerStore.setState({ isLoadingStream: true, hasLoadedCurrentTrack: true });
      usePlayerStore.getState().togglePlay();
      expect(toggleSpy).not.toHaveBeenCalled();
    } finally {
      toggleSpy.mockRestore();
    }
  });

  it('clearQueue 清空队列并重置全部播放与元数据状态', () => {
    const n1 = makeTrack('netease:1', 'netease');
    const n2 = makeTrack('netease:2', 'netease');
    const clearSpy = vi.spyOn(audioEngine, 'clearSource').mockImplementation(() => {});

    try {
      usePlayerStore.setState({
        queue: [n1, n2],
        currentIndex: 0,
        isPlaying: true,
        hasLoadedCurrentTrack: true,
        durationMs: 180_000,
        resolvedQuality: 'lossless',
        currentBitrate: 921000,
        isPreviewOnly: true,
        previewStartMs: 30_000,
        previewEndMs: 60_000
      });
      usePlayerStore.getState().clearQueue('netease');
      expect(usePlayerStore.getState().queue).toEqual([]);
      expect(usePlayerStore.getState().currentIndex).toBe(-1);
      expect(usePlayerStore.getState().isPlaying).toBe(false);
      expect(usePlayerStore.getState().durationMs).toBe(0);
      expect(usePlayerStore.getState().resolvedQuality).toBeNull();
      expect(usePlayerStore.getState().currentBitrate).toBeNull();
      expect(usePlayerStore.getState().isPreviewOnly).toBe(false);
      expect(usePlayerStore.getState().previewStartMs).toBe(0);
      expect(clearSpy).toHaveBeenCalledTimes(1);
    } finally {
      clearSpy.mockRestore();
    }
  });

  it('手动换源成功后不接受旧音源的恢复结果和试听标记', async () => {
    const getTrackStream = vi.fn();
    vi.stubGlobal('window', { qianliAPI: createMockQianliAPI({ getTrackStream }) });
    const init = vi.spyOn(audioEngine, 'init').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    await usePlayerStore.getState().init();
    usePlayerStore.setState({
      queue: [makeTrack('netease:42')], currentIndex: 0, hasLoadedCurrentTrack: true,
      audioQuality: 'exhigh', isPlaying: true
    });
    let finish!: () => void;
    getTrackStream.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ ok: true, data: { streamUrl: 'old', quality: 'exhigh',
        bitrate: 320000, isPreviewOnly: true, previewStartMs: 5000 } });
    })).mockResolvedValueOnce({ ok: true, data: { streamUrl: 'new', quality: 'lossless', bitrate: 921000 } });
    const pending = init.mock.calls[0][0].onStreamExpiredRecovery(60);
    await usePlayerStore.getState().setAudioQuality('lossless');
    finish();
    await expect(pending).resolves.toBeNull();
    expect(usePlayerStore.getState()).toMatchObject({
      resolvedQuality: 'lossless', currentBitrate: 921000, isPreviewOnly: false, previewStartMs: 0
    });
  });

  it('<audio> 触发解码/格式不支持错误时自动降级音质重试，不直接跳歌', async () => {
    const t1 = makeTrack('netease:411921901', 'netease');
    const t2 = makeTrack('netease:411921902', 'netease');
    const getTrackStream = vi.fn(async (_provider, id, quality) => ({
      ok: true,
      data: {
        streamUrl: `http://127.0.0.1:9999/stream/${id}?q=${quality}`,
        isPreviewOnly: false,
        quality,
        bitrate: quality === 'sky' ? 1400000 : quality === 'lossless' ? 921000 : 320000,
        expiresAt: Date.now() + 60_000
      }
    }));
    const mockApi = createMockQianliAPI({ getTrackStream });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const volumeSpy = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});

    try {
      await usePlayerStore.getState().init();
      await usePlayerStore.getState().setAudioQuality('sky');
      await usePlayerStore.getState().playTrack(t1, [t1, t2]);

      expect(getTrackStream).toHaveBeenNthCalledWith(1, 'netease', '411921901', 'sky');

      // 模拟首帧 MEDIA_ERR_SRC_NOT_SUPPORTED (code=4)：应自动降级至 lossless 而不是重拉 sky
      const fallbackUrl1 = await capturedCallbacks!.onStreamExpiredRecovery(0, {
        resumeAtSec: 0,
        attempt: 1,
        errorCode: 4,
        isDecodeOrUnsupported: true
      });
      expect(fallbackUrl1).toBe('http://127.0.0.1:9999/stream/411921901?q=lossless');
      expect(usePlayerStore.getState().resolvedQuality).toBe('lossless');
      expect(usePlayerStore.getState().currentIndex).toBe(0);

      // 若 lossless 仍解码失败：继续降级至 exhigh
      const fallbackUrl2 = await capturedCallbacks!.onStreamExpiredRecovery(0, {
        resumeAtSec: 0,
        attempt: 2,
        errorCode: 3,
        isDecodeOrUnsupported: true
      });
      expect(fallbackUrl2).toBe('http://127.0.0.1:9999/stream/411921901?q=exhigh');
      expect(usePlayerStore.getState().resolvedQuality).toBe('exhigh');
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      volumeSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });

  it('AudioEngine 支持多轮自动降级恢复并忽略 MEDIA_ERR_ABORTED', async () => {
    const { MockAudio, instances } = createMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    const onRecovery = vi
      .fn()
      .mockResolvedValueOnce('http://127.0.0.1:9999/stream/1?q=lossless')
      .mockResolvedValueOnce('http://127.0.0.1:9999/stream/1?q=exhigh');
    const onFatalError = vi.fn();

    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: () => {},
      onEnded: () => {},
      onPlayingChange: () => {},
      onStreamExpiredRecovery: onRecovery,
      onFatalError,
      onNext: () => {},
      onPrev: () => {}
    });

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1?q=sky', makeTrack('netease:1', 'netease'));
    const audioEl = instances[0];

    // MEDIA_ERR_ABORTED (code=1) 应直接忽略
    audioEl.error = { code: 1 };
    await audioEl.trigger('error');
    expect(onRecovery).not.toHaveBeenCalled();
    expect(onFatalError).not.toHaveBeenCalled();

    // 第 1 次 MEDIA_ERR_SRC_NOT_SUPPORTED (code=4) -> 触发第 1 轮恢复
    audioEl.error = { code: 4 };
    await audioEl.trigger('error');
    expect(onRecovery).toHaveBeenNthCalledWith(
      1,
      0,
      expect.objectContaining({ attempt: 1, errorCode: 4, isDecodeOrUnsupported: true })
    );
    expect(audioEl.src).toBe('http://127.0.0.1:9999/stream/1?q=lossless');

    // 第 2 次 MEDIA_ERR_DECODE (code=3) -> 触发第 2 轮降级恢复
    audioEl.error = { code: 3 };
    await audioEl.trigger('error');
    expect(onRecovery).toHaveBeenNthCalledWith(
      2,
      0,
      expect.objectContaining({ attempt: 2, errorCode: 3, isDecodeOrUnsupported: true })
    );
    expect(audioEl.src).toBe('http://127.0.0.1:9999/stream/1?q=exhigh');
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('AudioEngine 开启淡入淡出时平滑升降音量，支持暂停淡出中途恢复且 setVolume 立即打断渐变', async () => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createMockAudioClass({ emitPlayOnPlay: true });
    vi.stubGlobal('Audio', MockAudio);

    const onPlayingChange = vi.fn();
    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: () => {},
      onEnded: () => {},
      onPlayingChange,
      onStreamExpiredRecovery: async () => null,
      onFatalError: () => {},
      onNext: () => {},
      onPrev: () => {}
    });
    engine.setVolume(0.8);
    engine.setFadeEnabled(true);

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    const audioEl = instances[0];
    expect(audioEl.volume).toBe(0);

    await vi.advanceTimersByTimeAsync(300);
    expect(audioEl.volume).toBeCloseTo(0.8, 5);

    // 暂停淡出：立即通知 UI 暂停，100ms 后音量下降，中途再次 togglePlay 反向恢复至 0.8
    engine.pause();
    expect(onPlayingChange).toHaveBeenLastCalledWith(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(audioEl.volume).toBeLessThan(0.8);
    expect(audioEl.paused).toBe(false);

    engine.togglePlay();
    expect(onPlayingChange).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(260);
    expect(audioEl.volume).toBeCloseTo(0.8, 5);

    // 手动 setVolume 立即打断渐变
    engine.pause();
    engine.setVolume(0.4);
    expect(audioEl.volume).toBe(0.4);
  });

  it('skipPreviewTracks 开启时自动跳过 30 秒试听曲目，全试听队列达上限后安全熔断暂停', async () => {
    const t1 = makeTrack('netease:1');
    const t2 = makeTrack('netease:2');
    const getTrackStream = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/1',
          isPreviewOnly: true,
          previewStartMs: 0,
          previewEndMs: 30_000,
          expiresAt: Date.now() + 60_000
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/2',
          isPreviewOnly: false,
          expiresAt: Date.now() + 60_000
        }
      });

    const mockApi = createMockQianliAPI({ getTrackStream });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});

    try {
      useUiStore.getState().updateSettings({ skipPreviewTracks: true });
      await usePlayerStore.getState().playTrack(t1, [t1, t2]);
      expect(getTrackStream).toHaveBeenCalledTimes(2);
      expect(usePlayerStore.getState().currentIndex).toBe(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      // 全试听队列：跳过上限后安全停止，不死循环
      const previewOnlyApi = createMockQianliAPI({
        getTrackStream: vi.fn(async () => ({
          ok: true,
          data: {
            streamUrl: 'http://127.0.0.1:9999/stream/preview',
            isPreviewOnly: true,
            previewStartMs: 0,
            previewEndMs: 30_000,
            expiresAt: Date.now() + 60_000
          }
        }))
      });
      vi.stubGlobal('window', { qianliAPI: previewOnlyApi });
      await usePlayerStore.getState().playTrack(t1, [t1, t2]);
      expect(usePlayerStore.getState().isPlaying).toBe(false);
      expect(useUiStore.getState().toast?.message).toContain('无可播放的完整曲目');
    } finally {
      loadSpy.mockRestore();
      prepareSpy.mockRestore();
    }
  });

  it('rememberProgress 与 autoPlayOnStartup 恢复上次播放进度并在启动时自动续播', async () => {
    const t1 = makeTrack('netease:901');
    const saved: PersistedPlayerState = {
      queue: [t1],
      currentIndex: 0,
      playMode: 'list',
      volume: 0.65,
      theme: 'dark',
      resumeTimeMs: 42_500,
      settings: {
        ...DEFAULT_APP_SETTINGS,
        rememberProgress: true,
        autoPlayOnStartup: true
      }
    };

    const mockApi = createMockQianliAPI({
      loadState: vi.fn(async () => ({ ok: true, data: saved }))
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});

    try {
      await usePlayerStore.getState().init();
      await vi.waitFor(() => {
        expect(loadSpy).toHaveBeenCalledWith(
          'http://127.0.0.1:9999/stream/901',
          t1,
          { startTimeMs: 42_500 }
        );
      });
    } finally {
      loadSpy.mockRestore();
      prepareSpy.mockRestore();
    }
  });

  it('shuffle 模式一轮遍历整个队列不重复，连续 prevTrack 精确按历史回溯，删除历史曲目与切回顺序模式不越界不死循环', async () => {
    const tracks = [0, 1, 2, 3, 4].map((i) => makeTrack(`netease:${i}`));
    const mockApi = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});

    try {
      await usePlayerStore.getState().playTrack(tracks[0], tracks);
      usePlayerStore.getState().cyclePlayMode(); // list -> shuffle
      expect(usePlayerStore.getState().playMode).toBe('shuffle');
      expect(usePlayerStore.getState().shuffleOrder[0]).toBe(0);

      const visitedUids: string[] = [usePlayerStore.getState().queue[usePlayerStore.getState().currentIndex].uid];
      for (let step = 0; step < 4; step++) {
        await usePlayerStore.getState().nextTrack();
        const s = usePlayerStore.getState();
        visitedUids.push(s.queue[s.currentIndex].uid);
      }

      // 一轮完整遍历 5 首曲目无重复
      expect(visitedUids).toHaveLength(5);
      expect(new Set(visitedUids).size).toBe(5);

      // 一轮播完继续 nextTrack 触发新一轮洗牌，且新一轮首曲不与刚播完的曲目撞车
      const lastRound1Uid = visitedUids[4];
      await usePlayerStore.getState().nextTrack();
      const firstRound2Uid = usePlayerStore.getState().queue[usePlayerStore.getState().currentIndex].uid;
      expect(firstRound2Uid).not.toBe(lastRound1Uid);
      // 回到第 1 轮末曲以继续验证连续历史回溯
      await usePlayerStore.getState().prevTrack();
      expect(usePlayerStore.getState().queue[usePlayerStore.getState().currentIndex].uid).toBe(lastRound1Uid);

      // 连续 prevTrack 精确按已播历史逆序回溯
      await usePlayerStore.getState().prevTrack();
      expect(usePlayerStore.getState().queue[usePlayerStore.getState().currentIndex].uid).toBe(visitedUids[3]);

      // 删除历史栈顶曲目 visitedUids[2]，再次 prevTrack 自动跳过已删曲目回到 visitedUids[1]
      usePlayerStore.getState().removeFromQueue(visitedUids[2]);
      await usePlayerStore.getState().prevTrack();
      expect(usePlayerStore.getState().queue[usePlayerStore.getState().currentIndex].uid).toBe(visitedUids[1]);

      // 继续回溯到最初曲目，再按 prevTrack（历史已空）仍不越界不死循环
      await usePlayerStore.getState().prevTrack();
      expect(usePlayerStore.getState().queue[usePlayerStore.getState().currentIndex].uid).toBe(visitedUids[0]);
      await usePlayerStore.getState().prevTrack();
      const afterEmptyHistory = usePlayerStore.getState();
      expect(afterEmptyHistory.currentIndex).toBeGreaterThanOrEqual(0);
      expect(afterEmptyHistory.currentIndex).toBeLessThan(afterEmptyHistory.queue.length);

      // 切回 list 模式后继续 prevTrack 安全前移，不越界不死循环
      usePlayerStore.getState().cyclePlayMode(); // shuffle -> repeat-one
      usePlayerStore.getState().cyclePlayMode(); // repeat-one -> list
      expect(usePlayerStore.getState().playMode).toBe('list');
      await usePlayerStore.getState().prevTrack();
      const afterSwitchList = usePlayerStore.getState();
      expect(afterSwitchList.currentIndex).toBeGreaterThanOrEqual(0);
      expect(afterSwitchList.currentIndex).toBeLessThan(afterSwitchList.queue.length);
    } finally {
      loadSpy.mockRestore();
      prepareSpy.mockRestore();
    }
  });

  it('playNextInQueue 与 reorderQueueItem 正确插队、重排并同步 shuffleOrder 与预载失效', async () => {
    const tracks = [0, 1, 2, 3].map((i) => makeTrack(`netease:${i}`));
    const extra = makeTrack('netease:99');
    const mockApi = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const clearPreloadSpy = vi.spyOn(audioEngine, 'clearPreload').mockImplementation(() => {});

    try {
      // 空队列调用 playNextInQueue
      usePlayerStore.getState().playNextInQueue(tracks[0]);
      expect(usePlayerStore.getState().queue.map((t) => t.uid)).toEqual(['netease:0']);
      expect(clearPreloadSpy).toHaveBeenCalled();

      // 播放完整队列并切入 shuffle 模式
      await usePlayerStore.getState().playTrack(tracks[0], tracks);
      usePlayerStore.getState().cyclePlayMode(); // list -> shuffle

      // 插队一首新曲目，shuffle 下 nextTrack 应立即播放该插队曲目
      usePlayerStore.getState().playNextInQueue(extra);
      expect(usePlayerStore.getState().queue[1].uid).toBe('netease:99');
      expect(usePlayerStore.getState().currentIndex).toBe(0);
      await usePlayerStore.getState().nextTrack();
      expect(usePlayerStore.getState().queue[usePlayerStore.getState().currentIndex].uid).toBe('netease:99');

      // reorderQueueItem 拖动当前曲目（index 1 -> index 3），currentIndex 同步更新
      usePlayerStore.getState().reorderQueueItem(1, 3);
      expect(usePlayerStore.getState().currentIndex).toBe(3);
      expect(usePlayerStore.getState().queue[3].uid).toBe('netease:99');
      // shuffleOrder 仍为 0..queue.length-1 的合法排列
      expect([...usePlayerStore.getState().shuffleOrder].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
    } finally {
      loadSpy.mockRestore();
      prepareSpy.mockRestore();
      clearPreloadSpy.mockRestore();
    }
  });

  it('shuffle 轮次最后一首进入预载窗口时，连续 timeupdate 仅触发一次预载请求', async () => {
    const tracks = [0, 1, 2, 3].map((i) => makeTrack(`netease:${i}`));
    let resolvePreloadStream!: (
      val: Awaited<ReturnType<QianliAPI['getTrackStream']>>
    ) => void;
    const preloadStreamPromise = new Promise<
      Awaited<ReturnType<QianliAPI['getTrackStream']>>
    >((resolve) => {
      resolvePreloadStream = resolve;
    });

    const getTrackStream = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/0',
          isPreviewOnly: false,
          expiresAt: Date.now() + 60_000
        }
      })
      .mockImplementation(() => preloadStreamPromise);
    const getTrackLyrics = vi.fn(async () => ({ ok: true, data: [] }));
    const mockApi = createMockQianliAPI({ getTrackStream, getTrackLyrics });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const volumeSpy = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const preloadUrlSpy = vi.spyOn(audioEngine, 'preloadUrl').mockImplementation(() => {});
    // 每 3 个随机数分别确定性洗出首元素 1、2、3，验证修复前会绕过 inFlightKey 去重并发起多次请求
    const randomValues = [0.0, 0.0, 0.0, 0.99, 0.0, 0.99, 0.0, 0.99, 0.99];
    let randIdx = 0;
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      const val = randomValues[randIdx % randomValues.length];
      randIdx++;
      return val;
    });

    try {
      await usePlayerStore.getState().init();
      useUiStore.getState().updateSettings({ smartTransition: true, smartTransitionDuration: 5 });
      await usePlayerStore.getState().playTrack(tracks[0], tracks);
      // 模拟当前曲目（index 0）处于本轮洗牌最后一位且正在播放
      usePlayerStore.setState({
        playMode: 'shuffle',
        shuffleOrder: [1, 2, 3, 0],
        isPlaying: true,
        hasLoadedCurrentTrack: true
      });

      expect(getTrackStream).toHaveBeenCalledTimes(1);

      // 在预载窗口内连续触发多次 timeupdate，且首个预载请求尚未返回
      for (let tick = 0; tick < 5; tick++) {
        capturedCallbacks!.onTimeUpdate(168_000 + tick * 250, 180_000);
      }

      // 仅应发起 1 次预载流请求（总计 2 次：首曲 + 1 次预载）
      expect(getTrackStream).toHaveBeenCalledTimes(2);
      expect(getTrackLyrics).toHaveBeenCalledTimes(2);

      resolvePreloadStream({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/next',
          isPreviewOnly: false,
          expiresAt: Date.now() + 60_000
        }
      });
      await Promise.resolve();
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      volumeSpy.mockRestore();
      loadSpy.mockRestore();
      preloadUrlSpy.mockRestore();
      randomSpy.mockRestore();
    }
  });

  it('onPlaybackStarted 记录本地最近播放，累计播放 >= 30s 仅触发一次防重 scrobbleTrack', async () => {
    const scrobbleTrack = vi.fn(async () => ({ ok: true, data: true }));
    const mockApi = createMockQianliAPI({ scrobbleTrack });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    const track: UnifiedTrack = { ...makeTrack('netease:7001'), albumId: '8888' };
    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const volumeSpy = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});

    try {
      await usePlayerStore.getState().init();
      await usePlayerStore.getState().playTrack(track, [track]);
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });

      capturedCallbacks!.onPlaybackStarted?.();
      expect(useLibraryStore.getState().recentTracks[0]?.track.id).toBe('7001');

      // 模拟每秒 1000ms 正常推进至 31s（先跳越一个 >2500ms 的 seek 应被忽略，不计入有效播放秒数）
      capturedCallbacks!.onTimeUpdate(0, 200_000);
      capturedCallbacks!.onTimeUpdate(10_000, 200_000); // >2500ms 拖拽 seek 不计入
      expect(scrobbleTrack).not.toHaveBeenCalled();

      for (let sec = 11; sec <= 42; sec++) {
        capturedCallbacks!.onTimeUpdate(sec * 1000, 200_000);
      }

      expect(scrobbleTrack).toHaveBeenCalledTimes(1);
      expect(scrobbleTrack).toHaveBeenCalledWith('7001', '8888', 30, 'netease');

      // 同一播放序列后续时间更新与播完不再重复打卡
      capturedCallbacks!.onTimeUpdate(45_000, 200_000);
      capturedCallbacks!.onEnded();
      expect(scrobbleTrack).toHaveBeenCalledTimes(1);
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      volumeSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });

  it('私人 FM 播放离开 FmView 后仍自动续拉并去重追加到队列，不打断当前播放且自然播完衔接新曲', async () => {
    const t1 = makeTrack('netease:1');
    const t2 = makeTrack('netease:2');
    const t3 = makeTrack('netease:3');
    const t4 = makeTrack('netease:4');
    const t5 = makeTrack('netease:5');
    const other = makeTrack('netease:900');

    const getPersonalFm = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: [t1, t2, t3] })
      .mockResolvedValueOnce({ ok: true, data: [t3, t4, t5] })
      .mockResolvedValueOnce({ ok: true, data: [makeTrack('netease:6')] });
    const mockApi = createMockQianliAPI({ getPersonalFm });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const volumeSpy = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});

    try {
      await usePlayerStore.getState().init();
      await useLibraryStore.getState().fetchPersonalFm(false);
      const initialFm = useLibraryStore.getState().fmTracks;

      // 从 FM 开始播放（剩余 2 首 <= 2，自动在后台触发续拉且不中断当前播放）
      await usePlayerStore.getState().playTrack(initialFm[0], initialFm, { isFmQueue: true });
      usePlayerStore.setState({ isPlaying: true, currentTimeMs: 12_000 });

      await vi.waitFor(() => {
        expect(usePlayerStore.getState().queue.map((t) => t.uid)).toEqual([
          'netease:1',
          'netease:2',
          'netease:3',
          'netease:4',
          'netease:5'
        ]);
      });

      // 续拉追加不得重置当前索引、进度或重新拉取当前曲目音源
      expect(usePlayerStore.getState().isFmQueue).toBe(true);
      expect(usePlayerStore.getState().currentIndex).toBe(0);
      expect(usePlayerStore.getState().currentTimeMs).toBe(12_000);
      expect(usePlayerStore.getState().isPlaying).toBe(true);
      expect(mockApi.getTrackStream).toHaveBeenCalledTimes(1);

      // 切到原批次最后一首 t3 并自然播完（onEnded），应无缝衔接到续拉新曲 t4 而非回绕到 t1
      usePlayerStore.setState({ currentIndex: 2, isPlaying: true });
      capturedCallbacks!.onEnded();

      await vi.waitFor(() => {
        expect(usePlayerStore.getState().currentIndex).toBe(3);
        expect(usePlayerStore.getState().queue[3]?.uid).toBe('netease:4');
      });

      // 切回普通队列后退出 FM 上下文，后续 FM 续拉不得污染普通队列
      await usePlayerStore.getState().playTrack(other, [other]);
      expect(usePlayerStore.getState().isFmQueue).toBe(false);
      await useLibraryStore.getState().fetchPersonalFm(true);
      expect(usePlayerStore.getState().queue.map((t) => t.uid)).toEqual(['netease:900']);
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      volumeSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });

  it('FM 末曲已预载回绕队首后收到续拉新曲时，旧预载自动失效并重新预载新曲', async () => {
    const t1 = makeTrack('netease:1');
    const t2 = makeTrack('netease:2');
    const t3 = makeTrack('netease:3');

    const getTrackStream = vi.fn(async (_provider, id) => ({
      ok: true as const,
      data: {
        streamUrl: `http://127.0.0.1:9999/stream/${id}`,
        isPreviewOnly: false,
        expiresAt: Date.now() + 60_000
      }
    }));
    const mockApi = createMockQianliAPI({
      getTrackStream,
      getPersonalFm: vi.fn(async () => ({ ok: true as const, data: [] }))
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const volumeSpy = vi.spyOn(audioEngine, 'setVolume').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const preloadUrlSpy = vi.spyOn(audioEngine, 'preloadUrl').mockImplementation(() => {});
    const clearPreloadSpy = vi.spyOn(audioEngine, 'clearPreload').mockImplementation(() => {});

    try {
      await usePlayerStore.getState().init();
      useUiStore.getState().updateSettings({ smartTransition: true, smartTransitionDuration: 5 });
      await usePlayerStore.getState().playTrack(t2, [t1, t2], { isFmQueue: true });
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });

      // 队列末曲 t2 进入预载窗口，此时尚无新曲，先预载了回绕的 t1
      capturedCallbacks!.onTimeUpdate(169_000, 180_000);
      await vi.waitFor(() => {
        expect(preloadUrlSpy).toHaveBeenCalledWith('http://127.0.0.1:9999/stream/1');
      });

      clearPreloadSpy.mockClear();
      preloadUrlSpy.mockClear();

      // FM 续拉追加新曲 t3 后，旧的回绕预载应立即失效，下一次 timeupdate 改为预载 t3
      const added = usePlayerStore.getState().appendFmTracks([t2, t3]);
      expect(added).toBe(1);
      expect(clearPreloadSpy).toHaveBeenCalledTimes(1);
      expect(usePlayerStore.getState().queue.map((t) => t.uid)).toEqual([
        'netease:1',
        'netease:2',
        'netease:3'
      ]);

      capturedCallbacks!.onTimeUpdate(170_000, 180_000);
      await vi.waitFor(() => {
        expect(preloadUrlSpy).toHaveBeenCalledWith('http://127.0.0.1:9999/stream/3');
      });
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      volumeSpy.mockRestore();
      loadSpy.mockRestore();
      preloadUrlSpy.mockRestore();
      clearPreloadSpy.mockRestore();
    }
  });

  it('trashFmTrack 跳过正在播放的 FM 曲目时（含队中与队尾两种场景）均能平滑切到下一首新 FM 曲目', async () => {
    const t1 = makeTrack('netease:1');
    const t2 = makeTrack('netease:2');
    const t3 = makeTrack('netease:3');
    const t4 = makeTrack('netease:4');
    const t5 = makeTrack('netease:5');

    const getPersonalFm = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: [t1, t2] })
      .mockResolvedValueOnce({ ok: true, data: [t1, t3] }) // 含已跳过 t1，应被过滤
      .mockResolvedValueOnce({ ok: true, data: [t4, t5] });
    const trashPersonalFm = vi.fn(async () => ({ ok: true, data: true }));
    const mockApi = createMockQianliAPI({ getPersonalFm, trashPersonalFm });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});
    const clearSpy = vi.spyOn(audioEngine, 'clearSource').mockImplementation(() => {});

    try {
      await useLibraryStore.getState().fetchPersonalFm(false);
      // 先仅载入 2 首并跳过 t1（队中场景）
      usePlayerStore.setState({
        queue: [t1, t2],
        currentIndex: 0,
        isFmQueue: true,
        isPlaying: true,
        hasLoadedCurrentTrack: true
      });

      await useLibraryStore.getState().trashFmTrack('1');
      await vi.waitFor(() => {
        expect(usePlayerStore.getState().queue.map((t) => t.uid)).toEqual([
          'netease:2',
          'netease:3'
        ]);
      });
      // 立即平滑切到 t2，且过期响应里的 t1 不会被重新塞回队列
      expect(usePlayerStore.getState().currentIndex).toBe(0);
      expect(usePlayerStore.getState().queue[0]?.uid).toBe('netease:2');

      // 队尾场景：切到队列最后一首 t3 并跳过，应等待续拉新曲后自动切到新曲 t4 而非回绕到 t2
      usePlayerStore.setState({
        currentIndex: 1,
        isFmQueue: true,
        isPlaying: true,
        hasLoadedCurrentTrack: true
      });
      await useLibraryStore.getState().trashFmTrack('3');

      await vi.waitFor(() => {
        const s = usePlayerStore.getState();
        expect(s.isFmQueue).toBe(true);
        expect(s.queue.map((t) => t.uid)).toEqual(['netease:2', 'netease:4', 'netease:5']);
        expect(s.currentIndex).toBe(1);
        expect(s.queue[s.currentIndex]?.uid).toBe('netease:4');
      });
    } finally {
      prepareSpy.mockRestore();
      loadSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  it('audio-eq.ts 参数校验与钳制正确覆盖 10 段频率、6 档预设与倍速范围', () => {
    expect(EQ_BAND_FREQUENCIES).toEqual([31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);
    expect(EQ_PRESETS.map((p) => p.id)).toEqual(['flat', 'pop', 'rock', 'vocal', 'bass', 'classical']);
    for (const preset of EQ_PRESETS) {
      expect(preset.bands).toHaveLength(10);
    }

    expect(sanitizeEqBands(null)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(sanitizeEqBands([15.67, -20, 1.26, Number.NaN, 'x', -0])).toEqual([
      12, -12, 1.3, 0, 0, 0, 0, 0, 0, 0
    ]);
    expect(sanitizeEqPreset('rock')).toBe('rock');
    expect(sanitizeEqPreset('custom')).toBe('custom');
    expect(sanitizeEqPreset('unknown-preset')).toBe('flat');

    expect(sanitizePlaybackRate(1.25)).toBe(1.25);
    expect(sanitizePlaybackRate(0.1)).toBe(0.5);
    expect(sanitizePlaybackRate(5)).toBe(2);
    expect(sanitizePlaybackRate('fast')).toBe(1);
  });

  it('睡眠定时到点平滑暂停并提示，取消或重置定时器不泄漏', async () => {
    vi.useFakeTimers();
    const mockApi = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const pauseSpy = vi.spyOn(audioEngine, 'pause').mockImplementation(() => {});

    try {
      usePlayerStore.setState({ isPlaying: true, sleepTimerEndAt: null, sleepTimerDurationMin: null });

      // 设 15 分钟后取消：到达 15 分钟时不应触发暂停，且预设时长字段同步清理
      usePlayerStore.getState().setSleepTimer(15);
      expect(usePlayerStore.getState().sleepTimerEndAt).not.toBeNull();
      expect(usePlayerStore.getState().sleepTimerDurationMin).toBe(15);
      usePlayerStore.getState().setSleepTimer(null);
      expect(usePlayerStore.getState().sleepTimerEndAt).toBeNull();
      expect(usePlayerStore.getState().sleepTimerDurationMin).toBeNull();
      await vi.advanceTimersByTimeAsync(16 * 60_000);
      expect(pauseSpy).not.toHaveBeenCalled();

      // 重置为 15 分钟后再改为 30 分钟：中途倒计时到剩余 15 分钟时 sleepTimerDurationMin 仍保持 30，仅在第 30 分钟触发一次暂停
      usePlayerStore.getState().setSleepTimer(15);
      usePlayerStore.getState().setSleepTimer(30);
      expect(usePlayerStore.getState().sleepTimerDurationMin).toBe(30);
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(pauseSpy).not.toHaveBeenCalled();
      expect(usePlayerStore.getState().sleepTimerDurationMin).toBe(30);
      expect(usePlayerStore.getState().sleepTimerEndAt).not.toBeNull();

      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(pauseSpy).toHaveBeenCalledTimes(1);
      expect(usePlayerStore.getState().sleepTimerEndAt).toBeNull();
      expect(usePlayerStore.getState().sleepTimerDurationMin).toBeNull();
      expect(useUiStore.getState().toast?.message).toContain('睡眠定时');
    } finally {
      usePlayerStore.getState().setSleepTimer(null);
      pauseSpy.mockRestore();
    }
  });

  it('init() 与 ui-store.settings 变更自动同步 EQ、响度均衡、倍速、输出设备及磁盘缓存上限', async () => {
    const setAudioCacheMaxMb = vi.fn(async (maxMb: number) => ({
      ok: true,
      data: { bytes: 0, files: 0, maxBytes: maxMb * 1024 * 1024 }
    }));
    const saved: PersistedPlayerState = {
      queue: [],
      currentIndex: -1,
      playMode: 'list',
      volume: 0.7,
      theme: 'dark',
      settings: {
        ...DEFAULT_APP_SETTINGS,
        eqEnabled: true,
        eqPreset: 'bass',
        eqBands: [6, 5, 3.5, 1.5, 0, 0, 0, 0.5, 1, 1],
        loudnessNormalization: true,
        playbackRate: 1.25,
        audioOutputDeviceId: 'speaker-1',
        audioCacheMaxMb: 1024
      }
    };
    const mockApi = createMockQianliAPI({
      loadState: vi.fn(async () => ({ ok: true, data: saved })),
      setAudioCacheMaxMb
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    const eqSpy = vi.spyOn(audioEngine, 'setEq').mockImplementation(() => {});
    const loudSpy = vi.spyOn(audioEngine, 'setLoudnessNormalization').mockImplementation(() => {});
    const rateSpy = vi.spyOn(audioEngine, 'setPlaybackRate').mockImplementation(() => {});
    const devSpy = vi.spyOn(audioEngine, 'setOutputDevice').mockImplementation(async () => true);

    try {
      await usePlayerStore.getState().init();
      expect(eqSpy).toHaveBeenCalledWith(true, [6, 5, 3.5, 1.5, 0, 0, 0, 0.5, 1, 1]);
      expect(loudSpy).toHaveBeenCalledWith(true);
      expect(rateSpy).toHaveBeenCalledWith(1.25);
      expect(devSpy).toHaveBeenCalledWith('speaker-1');

      useUiStore.getState().updateSettings({
        eqEnabled: false,
        playbackRate: 1.5,
        loudnessNormalization: false,
        audioOutputDeviceId: 'headset-2',
        audioCacheMaxMb: 256
      });

      expect(eqSpy).toHaveBeenLastCalledWith(false, [6, 5, 3.5, 1.5, 0, 0, 0, 0.5, 1, 1]);
      expect(rateSpy).toHaveBeenLastCalledWith(1.5);
      expect(loudSpy).toHaveBeenLastCalledWith(false);
      expect(devSpy).toHaveBeenLastCalledWith('headset-2');
      expect(setAudioCacheMaxMb).toHaveBeenCalledWith(256);
    } finally {
      eqSpy.mockRestore();
      loudSpy.mockRestore();
      rateSpy.mockRestore();
      devSpy.mockRestore();
    }
  });

  it('AudioEngine 维持跨曲目 playbackRate 且 setOutputDevice 在不支持 setSinkId 时优雅返回 false', async () => {
    const { MockAudio, instances } = createMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: () => {},
      onEnded: () => {},
      onPlayingChange: () => {},
      onStreamExpiredRecovery: async () => null,
      onFatalError: () => {},
      onNext: () => {},
      onPrev: () => {}
    });

    engine.setPlaybackRate(1.5);
    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    expect(instances[0].playbackRate).toBe(1.5);

    // 越界倍速自动钳制
    engine.setPlaybackRate(3.5);
    expect(instances[0].playbackRate).toBe(2);

    // MockAudio 无 setSinkId，返回 false 且不抛错
    await expect(engine.setOutputDevice('device-xyz')).resolves.toBe(false);
  });

  it('AudioEngine EQ 开关归零，响度均衡忽略短时起伏、限速补偿并在关闭时复位', async () => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    const createdFilters: Array<{
      type: string;
      frequency: { value: number };
      Q: { value: number };
      gain: {
        value: number;
        cancelScheduledValues: ReturnType<typeof vi.fn>;
        setValueAtTime: ReturnType<typeof vi.fn>;
        setTargetAtTime: ReturnType<typeof vi.fn>;
      };
      connect: ReturnType<typeof vi.fn>;
    }> = [];
    const createdGains: Array<{
      gain: {
        value: number;
        cancelScheduledValues: ReturnType<typeof vi.fn>;
        setValueAtTime: ReturnType<typeof vi.fn>;
        setTargetAtTime: ReturnType<typeof vi.fn>;
      };
      connect: ReturnType<typeof vi.fn>;
    }> = [];

    let mockSampleAmplitude = 0.01; // -40 dBFS，远低于 -16 dBFS，期望触发上限 +4 dB（~1.585）
    const makeParam = (init: number) => ({
      value: init,
      cancelScheduledValues: vi.fn(),
      setValueAtTime: vi.fn(function (this: { value: number }, v: number) {
        this.value = v;
      }),
      setTargetAtTime: vi.fn(function (this: { value: number }, v: number) {
        this.value = v;
      })
    });

    class MockAudioContext {
      state: AudioContextState = 'running';
      currentTime = 0;
      destination = {};
      resume = vi.fn(async () => {});
      createGain = vi.fn(() => {
        const node = { gain: makeParam(1), connect: vi.fn() };
        createdGains.push(node);
        return node;
      });
      createBiquadFilter = vi.fn(() => {
        const node = {
          type: 'peaking',
          frequency: { value: 1000 },
          Q: { value: 1 },
          gain: makeParam(0),
          connect: vi.fn()
        };
        createdFilters.push(node);
        return node;
      });
      createAnalyser = vi.fn(() => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.4,
        getFloatTimeDomainData: vi.fn((arr: Float32Array) => arr.fill(mockSampleAmplitude)),
        connect: vi.fn()
      }));
      createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }));
    }

    vi.stubGlobal('AudioContext', MockAudioContext);

    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: () => {},
      onEnded: () => {},
      onPlayingChange: () => {},
      onStreamExpiredRecovery: async () => null,
      onFatalError: () => {},
      onNext: () => {},
      onPrev: () => {}
    });

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    await instances[0].trigger('playing');

    // 10 段 EQ 节点按 lowshelf / peaking(Q=1.4) / highshelf 建链
    const eqNodes = createdFilters.slice(0, 10);
    expect(eqNodes).toHaveLength(10);
    expect(eqNodes[0].type).toBe('lowshelf');
    expect(eqNodes[0].frequency.value).toBe(31);
    expect(eqNodes[1].type).toBe('peaking');
    expect(eqNodes[1].Q.value).toBe(1.4);
    expect(eqNodes[9].type).toBe('highshelf');
    expect(eqNodes[9].frequency.value).toBe(16000);

    engine.setEq(true, [6, 4, 2, 0, -1, -2, 1, 2, 3, 4]);
    expect(eqNodes.map((n) => n.gain.value)).toEqual([6, 4, 2, 0, -1, -2, 1, 2, 3, 4]);

    // 关闭 EQ 时全部增益归 0 dB
    engine.setEq(false, [6, 4, 2, 0, -1, -2, 1, 2, 3, 4]);
    expect(eqNodes.map((n) => n.gain.value)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    // 响度均衡：极轻音频钳制在上限 1.585（+4 dB），极响音频钳制在下限 0.501（-6 dB），关闭后平滑复位 1.0
    const loudnessGain = createdGains[1]; // [0]=mixBus, [1]=loudnessGain, [2]=masterGain
    engine.setLoudnessNormalization(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(loudnessGain.gain.value).toBe(1);
    await vi.advanceTimersByTimeAsync(24000);
    expect(loudnessGain.gain.value).toBeGreaterThanOrEqual(1.58);
    expect(loudnessGain.gain.value).toBeLessThanOrEqual(1.585);

    mockSampleAmplitude = 0.9; // ~-0.9 dBFS
    await vi.advanceTimersByTimeAsync(2000);
    expect(20 * Math.log10(loudnessGain.gain.value)).toBeGreaterThanOrEqual(3.49);
    await vi.advanceTimersByTimeAsync(42000);
    expect(loudnessGain.gain.value).toBeGreaterThanOrEqual(0.501);
    expect(loudnessGain.gain.value).toBeLessThan(0.6);

    const beforePause = loudnessGain.gain.value;
    engine.pause(true);
    await instances[0].trigger('pause');
    expect(loudnessGain.gain.value).toBe(beforePause);
    engine.setLoudnessNormalization(false);
    expect(loudnessGain.gain.value).toBe(1);
  });

  it('Task 9: 播放本地曲目不触发网易云打卡，切换在线音质不重拉本地流', async () => {
    const { MockAudio, instances } = createMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);
    const scrobbleTrack = vi.fn(async () => ({ ok: true as const, data: true }));
    const getTrackStream = vi.fn(async () => ({
      ok: true as const,
      data: {
        streamUrl: 'http://127.0.0.1:9999/stream/local1',
        isPreviewOnly: false,
        expiresAt: Date.now() + 60_000
      }
    }));
    const api = createMockQianliAPI({ scrobbleTrack, getTrackStream });
    vi.stubGlobal('window', { qianliAPI: api });

    await usePlayerStore.getState().init();
    const localTrack = makeTrack('local:0123456789abcdef01234567', 'local');
    await usePlayerStore.getState().playTrack(localTrack, [localTrack]);

    expect(getTrackStream).toHaveBeenCalledTimes(1);
    expect(getTrackStream).toHaveBeenCalledWith('local', '0123456789abcdef01234567', 'exhigh');

    // 模拟播放结束也不向网易云打卡
    const activeAudio = instances[0];
    await activeAudio.trigger('ended');
    expect(scrobbleTrack).not.toHaveBeenCalled();

    // 切换在线默认音质仅更新偏好，不对本地曲目重新请求音源
    getTrackStream.mockClear();
    await usePlayerStore.getState().setAudioQuality('lossless');
    expect(usePlayerStore.getState().audioQuality).toBe('lossless');
    expect(getTrackStream).not.toHaveBeenCalled();
  });

  it('切歌歌词加载期间保持 lyricsStatus=loading 不误报无歌词，后台预取使切换下一首 0ms 命中缓存', async () => {
    vi.useFakeTimers();
    const t1 = makeTrack('netease:501');
    const t2 = makeTrack('netease:502');
    const t3 = makeTrack('netease:503');

    let resolveT1Lyrics!: (res: { ok: true; data: Array<{ timeMs: number; text: string }> }) => void;
    const t1LyricsPromise = new Promise<{ ok: true; data: Array<{ timeMs: number; text: string }> }>((resolve) => {
      resolveT1Lyrics = resolve;
    });
    const getTrackLyrics = vi.fn((_provider, id: string) => {
      if (id === '501') return t1LyricsPromise;
      if (id === '502') return Promise.resolve({ ok: true, data: [{ timeMs: 1000, text: '第二首预取歌词' }] });
      if (id === '503') return Promise.resolve({ ok: true, data: [] });
      return Promise.resolve({ ok: false });
    });

    const mockApi = createMockQianliAPI({ getTrackLyrics });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});

    try {
      await usePlayerStore.getState().init();
      await usePlayerStore.getState().playTrack(t1, [t1, t2, t3]);

      // t1 歌词尚在请求中：状态应为 loading 且绑定 t1.uid，UI 据此绝不闪现「纯音乐，静享旋律」
      expect(usePlayerStore.getState().lyricsStatus).toBe('loading');
      expect(usePlayerStore.getState().lyricsTrackUid).toBe(t1.uid);
      expect(usePlayerStore.getState().lyrics).toEqual([]);

      // t1 歌词返回后进入 ready
      resolveT1Lyrics({ ok: true, data: [{ timeMs: 500, text: '第一首歌词' }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(usePlayerStore.getState().lyricsStatus).toBe('ready');
      expect(usePlayerStore.getState().lyrics).toEqual([{ timeMs: 500, text: '第一首歌词', endMs: expect.any(Number), words: expect.any(Array) }]);

      // 等待防抖预取触发（350ms）：后台自动预取相邻曲目 t2、t3 歌词
      await vi.advanceTimersByTimeAsync(400);
      expect(getTrackLyrics).toHaveBeenCalledWith('netease', '502');
      expect(getTrackLyrics).toHaveBeenCalledWith('netease', '503');
      const callsBeforeSwitch = getTrackLyrics.mock.calls.length;

      // 切到 t2：同步命中渲染层内存缓存，立即 ready 且零额外歌词请求
      await usePlayerStore.getState().nextTrack();
      expect(usePlayerStore.getState().lyricsStatus).toBe('ready');
      expect(usePlayerStore.getState().lyricsTrackUid).toBe(t2.uid);
      expect(usePlayerStore.getState().lyrics).toEqual([{ timeMs: 1000, text: '第二首预取歌词', endMs: expect.any(Number), words: expect.any(Array) }]);
      expect(getTrackLyrics).toHaveBeenCalledTimes(callsBeforeSwitch);

      // 切到 t3（确认无歌词的纯音乐）：同步命中空歌词缓存，直接确认 ready + []
      await usePlayerStore.getState().nextTrack();
      expect(usePlayerStore.getState().lyricsStatus).toBe('ready');
      expect(usePlayerStore.getState().lyricsTrackUid).toBe(t3.uid);
      expect(usePlayerStore.getState().lyrics).toEqual([]);
    } finally {
      prepareSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });

  it('歌词请求失败进入 error 状态而不误判纯音乐，ensureCurrentTrackLyrics 支持恢复曲目按需加载与失败重试', async () => {
    const t1 = makeTrack('netease:601');
    const getTrackLyrics = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK_ERROR', message: '超时' } })
      .mockResolvedValueOnce({ ok: true, data: [{ timeMs: 2000, text: '重试成功歌词' }] });

    const mockApi = createMockQianliAPI({ getTrackLyrics });
    vi.stubGlobal('window', { qianliAPI: mockApi });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {});

    try {
      await usePlayerStore.getState().init();
      await usePlayerStore.getState().playTrack(t1, [t1]);

      await vi.waitFor(() => {
        expect(usePlayerStore.getState().lyricsStatus).toBe('error');
      });
      expect(usePlayerStore.getState().lyricsTrackUid).toBe(t1.uid);
      expect(usePlayerStore.getState().lyrics).toEqual([]);

      // 点击重试后恢复成功
      usePlayerStore.getState().ensureCurrentTrackLyrics();
      expect(usePlayerStore.getState().lyricsStatus).toBe('loading');
      await vi.waitFor(() => {
        expect(usePlayerStore.getState().lyricsStatus).toBe('ready');
        expect(usePlayerStore.getState().lyrics).toEqual([{ timeMs: 2000, text: '重试成功歌词', endMs: expect.any(Number), words: expect.any(Array) }]);
      });
    } finally {
      prepareSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });

  it('Item 12: 缓存命中的曲目首帧解码失败时先绕过缓存重拉同音质一次，再失败才降级', async () => {
    const t1 = makeTrack('netease:55501', 'netease');
    const getTrackStream = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/poisoned',
          isPreviewOnly: false,
          quality: 'exhigh',
          fromCache: true,
          expiresAt: Date.now() + 60_000
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/fresh',
          isPreviewOnly: false,
          quality: 'exhigh',
          fromCache: false,
          expiresAt: Date.now() + 60_000
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          streamUrl: 'http://127.0.0.1:9999/stream/fallback-higher',
          isPreviewOnly: false,
          quality: 'higher',
          fromCache: false,
          expiresAt: Date.now() + 60_000
        }
      });
    vi.stubGlobal('window', { qianliAPI: createMockQianliAPI({ getTrackStream }) });
    let cbs: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((c) => { cbs = c; });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    try {
      await usePlayerStore.getState().init();
      usePlayerStore.setState({ audioQuality: 'exhigh' });
      await usePlayerStore.getState().playTrack(t1, [t1]);
      const retryUrl = await cbs!.onStreamExpiredRecovery(0, {
        resumeAtSec: 0,
        attempt: 1,
        errorCode: 3,
        isDecodeOrUnsupported: true
      });
      expect(retryUrl).toBe('http://127.0.0.1:9999/stream/fresh');
      expect(getTrackStream).toHaveBeenNthCalledWith(2, 'netease', '55501', 'exhigh', { bypassCache: true });

      const downgradedUrl = await cbs!.onStreamExpiredRecovery(0, {
        resumeAtSec: 0,
        attempt: 2,
        errorCode: 3,
        isDecodeOrUnsupported: true
      });
      expect(downgradedUrl).toBe('http://127.0.0.1:9999/stream/fallback-higher');
    } finally {
      initSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });

  it('Item 04: 暂停或睡眠到点后，延迟返回的初次取流与过期恢复均不得自动播放或切歌，主动播放仍可恢复', async () => {
    vi.useFakeTimers();
    try {
      const t1 = makeTrack('netease:1', 'netease');
      const t2 = makeTrack('netease:2', 'netease');
      let resolveStream!: (v: AppResult<StreamResolution>) => void;
      const getTrackStream = vi.fn(() => new Promise<AppResult<StreamResolution>>((resolve) => { resolveStream = resolve; }));
      const mockApi = createMockQianliAPI({ getTrackStream });
      vi.stubGlobal('window', { qianliAPI: mockApi });

      let callbacks: Parameters<typeof audioEngine.init>[0] | null = null;
      const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => { callbacks = cbs; });
      const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
      const pauseSpy = vi.spyOn(audioEngine, 'pause').mockImplementation(() => {});

      await usePlayerStore.getState().init();
      useUiStore.getState().updateSettings({ smartTransition: false, skipPreviewTracks: true });
      usePlayerStore.setState({ queue: [t1, t2], playMode: 'list', currentIndex: 0 });

      // B7: 初次取流等待期间媒体键暂停 -> 返回后不得播放
      const inFlight = usePlayerStore.getState().playIndex(1);
      callbacks!.onPauseRequest?.();
      resolveStream({ ok: true, data: { streamUrl: 'http://127.0.0.1/s2', isPreviewOnly: false, expiresAt: Date.now() + 60_000 } });
      await inFlight;
      expect(loadSpy).not.toHaveBeenCalled();
      expect(usePlayerStore.getState().isPlaying).toBe(false);

      // 主动恢复播放可正常加载
      getTrackStream.mockResolvedValueOnce({ ok: true, data: { streamUrl: 'http://127.0.0.1/s2-resume', isPreviewOnly: false, expiresAt: Date.now() + 60_000 } });
      usePlayerStore.getState().togglePlay();
      await vi.advanceTimersByTimeAsync(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      // B8: 过期恢复等待期间睡眠到点 -> 失败后不得切到下一首
      loadSpy.mockClear();
      usePlayerStore.setState({ queue: [t1, t2], playMode: 'list', currentIndex: 0, hasLoadedCurrentTrack: true, isPlaying: true });
      let resolveRecovery!: (v: AppResult<StreamResolution>) => void;
      getTrackStream.mockImplementationOnce(() => new Promise<AppResult<StreamResolution>>((resolve) => { resolveRecovery = resolve; }));
      usePlayerStore.getState().setSleepTimer(1);
      const recoveryPromise = callbacks!.onStreamExpiredRecovery(6, { resumeAtSec: 6, attempt: 1, errorCode: 2, isDecodeOrUnsupported: false });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(usePlayerStore.getState().isPlaying).toBe(false);
      resolveRecovery({ ok: false, error: { code: 'NETWORK_ERROR', message: 'fail' } });
      expect(await recoveryPromise).toBeNull();
      callbacks!.onFatalError('stream failure');
      await vi.advanceTimersByTimeAsync(1);
      expect(loadSpy).not.toHaveBeenCalled();

      // 用户手动播放可重新拉流从原位置恢复
      getTrackStream.mockResolvedValueOnce({ ok: true, data: { streamUrl: 'http://127.0.0.1/s1-fresh', isPreviewOnly: false, expiresAt: Date.now() + 60_000 } });
      usePlayerStore.getState().togglePlay();
      await vi.advanceTimersByTimeAsync(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy.mock.calls[0][2]).toEqual({ startTimeMs: 6000 });

      initSpy.mockRestore();
      loadSpy.mockRestore();
      pauseSpy.mockRestore();
    } finally {
      usePlayerStore.getState().setSleepTimer(null);
      vi.useRealTimers();
    }
  });

  it('Item 04 (E1): 真实 AudioEngine 恢复期间睡眠到期后，恢复失败不得触发切歌或重播', async () => {
    vi.useFakeTimers();
    try {
      const { MockAudio, instances } = createMockAudioClass();
      vi.stubGlobal('Audio', MockAudio);
      const engine = new AudioEngine();
      const t1 = makeTrack('netease:10', 'netease');
      const t2 = makeTrack('netease:20', 'netease');
      const loadOrig = audioEngine.loadAndPlay.bind(audioEngine);
      let resolveRecovery!: (v: AppResult<StreamResolution>) => void;
      const getTrackStream = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: { streamUrl: 'http://127.0.0.1/one', isPreviewOnly: false, expiresAt: Date.now() + 600_000 } })
        .mockImplementationOnce(() => new Promise<AppResult<StreamResolution>>((resolve) => { resolveRecovery = resolve; }))
        .mockResolvedValue({ ok: true, data: { streamUrl: 'http://127.0.0.1/two', isPreviewOnly: false, expiresAt: Date.now() + 600_000 } });
      vi.stubGlobal('window', { qianliAPI: createMockQianliAPI({ getTrackStream }) });
      const playedUrls: string[] = [];
      const deckSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async (url, track, opts) => {
        playedUrls.push(url);
        return loadOrig(url, track, opts);
      });
      // 确保使用新创建 MockAudio 的实例初始化单例 audioEngine
      (audioEngine as unknown as { audio: HTMLAudioElement | null }).audio = null;
      await usePlayerStore.getState().init();
      useUiStore.getState().updateSettings({ smartTransition: false, audioFade: false });
      usePlayerStore.setState({ queue: [t1, t2], playMode: 'list' });
      await usePlayerStore.getState().playIndex(0);
      expect(playedUrls).toEqual(['http://127.0.0.1/one']);

      usePlayerStore.getState().setSleepTimer(1, false, false);
      const deck = instances[0];
      expect(deck).toBeDefined();
      deck.currentTime = 59.5;
      deck.error = { code: 2 };
      const errDone = deck.trigger('error');
      await vi.advanceTimersByTimeAsync(60_100);
      expect(usePlayerStore.getState().isPlaying).toBe(false);
      resolveRecovery({ ok: false, error: { code: 'NETWORK_ERROR', message: 'offline' } });
      await errDone;
      await vi.advanceTimersByTimeAsync(10);
      expect(playedUrls).toEqual(['http://127.0.0.1/one']);
      expect(usePlayerStore.getState().isPlaying).toBe(false);
      deckSpy.mockRestore();
      void engine;
    } finally {
      usePlayerStore.getState().setSleepTimer(null);
      (audioEngine as unknown as { audio: HTMLAudioElement | null }).audio = null;
      vi.useRealTimers();
    }
  });

  it('Item 05: 列表与随机模式下末曲不可播、仅试听或解码失败时遵守睡眠边界且只退出一次', async () => {
    const t1 = makeTrack('netease:1', 'netease');
    const t2 = makeTrack('netease:2', 'netease');

    for (const mode of ['list', 'shuffle'] as const) {
      for (const scenario of ['unavailable', 'preview', 'decode'] as const) {
        const quitAfterSleep = vi.fn();
        const getTrackStream = vi.fn().mockImplementation(async (_p, id: string) => {
          if (id === '2' && scenario === 'unavailable') {
            return { ok: false, error: { code: 'UNAVAILABLE_TRACK', message: 'unavailable' } };
          }
          if (id === '2' && scenario === 'preview') {
            return { ok: true, data: { streamUrl: 'http://127.0.0.1/p2', isPreviewOnly: true, expiresAt: Date.now() + 60_000 } };
          }
          return { ok: true, data: { streamUrl: `http://127.0.0.1/s${id}`, isPreviewOnly: false, expiresAt: Date.now() + 60_000 } };
        });
        vi.stubGlobal('window', { qianliAPI: createMockQianliAPI({ getTrackStream, quitAfterSleep }) });
        let callbacks: Parameters<typeof audioEngine.init>[0] | null = null;
        const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => { callbacks = cbs; });
        const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);

        await usePlayerStore.getState().init();
        useUiStore.getState().updateSettings({ smartTransition: false, skipPreviewTracks: true });
        usePlayerStore.setState({
          queue: [t1, t2],
          playMode: mode,
          shuffleOrder: mode === 'shuffle' ? [0, 1] : [],
          currentIndex: 0,
          hasLoadedCurrentTrack: true,
          isPlaying: true,
          consecutiveFailures: 0
        });
        usePlayerStore.getState().setSleepTimer('queue', true);
        callbacks!.onPlayingChange(true);

        if (scenario === 'decode') {
          usePlayerStore.setState({ currentIndex: 1 });
          callbacks!.onFatalError('decode error');
        } else {
          callbacks!.onEnded();
        }
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 10));

        expect(getTrackStream.mock.calls.map((c) => c[1])).not.toContain('1');
        expect(loadSpy).not.toHaveBeenCalled();
        expect(quitAfterSleep).toHaveBeenCalledTimes(1);
        expect(usePlayerStore.getState().isPlaying).toBe(false);
        initSpy.mockRestore();
        loadSpy.mockRestore();
      }
    }
  });

  it('#15 init 按位置映射清洗无效曲目与重复项，避免旧进度落到错误歌曲', async () => {
    const a = makeTrack('netease:1');
    const b = makeTrack('netease:2');
    const bad = { ...makeTrack('netease:bad'), provider: 'other' as unknown as ProviderId };

    // 1) 无效项在当前歌曲之前
    vi.stubGlobal('window', {
      qianliAPI: createMockQianliAPI({
        loadState: vi.fn(async () => ({
          ok: true,
          data: {
            queue: [bad, a, b],
            currentIndex: 1,
            playMode: 'shuffle' as const,
            shuffleOrder: [2, 1, 0],
            volume: 0.7,
            theme: 'dark' as const,
            resumeTimeMs: 30_000
          }
        }))
      })
    });
    await usePlayerStore.getState().init();
    expect(usePlayerStore.getState().queue.map((t) => t.uid)).toEqual(['netease:1', 'netease:2']);
    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(usePlayerStore.getState().currentTimeMs).toBe(30_000);
    expect(usePlayerStore.getState().shuffleOrder).toEqual([1, 0]);

    // 2) 无效项恰好为当前项，且存在重复歌曲 -> 清空索引与进度
    vi.stubGlobal('window', {
      qianliAPI: createMockQianliAPI({
        loadState: vi.fn(async () => ({
          ok: true,
          data: {
            queue: [a, bad, a],
            currentIndex: 1,
            playMode: 'list' as const,
            volume: 0.7,
            theme: 'dark' as const,
            resumeTimeMs: 50_000
          }
        }))
      })
    });
    await usePlayerStore.getState().init();
    expect(usePlayerStore.getState().queue).toHaveLength(2);
    expect(usePlayerStore.getState().currentIndex).toBe(-1);
    expect(usePlayerStore.getState().currentTimeMs).toBe(0);
  });

  it('#13/#27 渲染层与主进程元信息协议联动：199/200/201/500 首完整保留，仅更新进度时不重传队列，needsFullQueue 自动回退全量', async () => {
    vi.useFakeTimers();
    let backendSnapshot: PersistedPlayerState | null = null;
    let backendVersion = -1;
    let forceNeedsFullOnce = false;

    const saveState = vi.fn(async (state: PersistedPlayerState, version?: number) => {
      backendSnapshot = state;
      backendVersion = version ?? backendVersion + 1;
      return { ok: true as const };
    });
    const saveStateSync = vi.fn((state: PersistedPlayerState, version?: number) => {
      backendSnapshot = state;
      backendVersion = version ?? backendVersion + 1;
      return true;
    });
    const saveStateMeta = vi.fn(async (meta: {
      queueVersion: number;
      currentIndex: number;
      playMode: PersistedPlayerState['playMode'];
      volume: number;
      theme: PersistedPlayerState['theme'];
      audioQuality?: PersistedPlayerState['audioQuality'];
      resumeTimeMs?: number;
      settings?: PersistedPlayerState['settings'];
    }) => {
      if (forceNeedsFullOnce || !backendSnapshot || meta.queueVersion !== backendVersion) {
        forceNeedsFullOnce = false;
        return { ok: true as const, data: { saved: false, needsFullQueue: true } };
      }
      backendSnapshot = {
        ...backendSnapshot,
        currentIndex: meta.currentIndex,
        playMode: meta.playMode,
        volume: meta.volume,
        theme: meta.theme,
        ...(meta.audioQuality ? { audioQuality: meta.audioQuality } : {}),
        ...(meta.resumeTimeMs !== undefined ? { resumeTimeMs: meta.resumeTimeMs } : {}),
        ...(meta.settings ? { settings: meta.settings } : {})
      };
      return { ok: true as const, data: { saved: true, queueVersion: meta.queueVersion } };
    });
    const saveStateMetaSync = vi.fn((meta: Parameters<typeof saveStateMeta>[0]) => {
      if (!backendSnapshot || meta.queueVersion !== backendVersion) {
        return { saved: false, needsFullQueue: true };
      }
      backendSnapshot = {
        ...backendSnapshot,
        currentIndex: meta.currentIndex,
        playMode: meta.playMode,
        volume: meta.volume,
        theme: meta.theme,
        ...(meta.resumeTimeMs !== undefined ? { resumeTimeMs: meta.resumeTimeMs } : {})
      };
      return { saved: true, queueVersion: meta.queueVersion };
    });

    const api = createMockQianliAPI({
      loadState: vi.fn(async () => ({ ok: true as const, data: backendSnapshot })),
      saveState,
      saveStateSync,
      saveStateMeta,
      saveStateMetaSync
    });
    vi.stubGlobal('window', { qianliAPI: api });

    await usePlayerStore.getState().init();
    const queue = Array.from({ length: 201 }, (_, i) =>
      makeTrack(i === 5 || i === 150 ? 'netease:dup' : `netease:${i}`)
    );
    usePlayerStore.setState({ queue, currentIndex: 150, playMode: 'list', currentTimeMs: 12_000, hasLoadedCurrentTrack: true });

    // 首次保存：全量发送一次
    expect(await usePlayerStore.getState().persistNow()).toBe(true);
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(saveStateMeta).toHaveBeenCalledTimes(0);

    // 仅更新进度：走元数据通道，不再发送全量队列
    usePlayerStore.setState({ currentTimeMs: 27_000 });
    expect(await usePlayerStore.getState().persistNow()).toBe(true);
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(saveStateMeta).toHaveBeenCalledTimes(1);
    expect('queue' in saveStateMeta.mock.calls[0][0]).toBe(false);

    // 服务端要求补全量时自动回退
    forceNeedsFullOnce = true;
    usePlayerStore.setState({ currentTimeMs: 35_000 });
    expect(await usePlayerStore.getState().persistNow()).toBe(true);
    expect(saveState).toHaveBeenCalledTimes(2);

    // 增删与切换随机模式均递增 queueVersion 并触发一次全量
    usePlayerStore.getState().addToQueue(makeTrack('netease:extra'));
    await vi.advanceTimersByTimeAsync(600);
    expect(saveState).toHaveBeenCalledTimes(3);

    usePlayerStore.getState().removeFromQueue('netease:extra');
    await vi.advanceTimersByTimeAsync(600);
    expect(saveState).toHaveBeenCalledTimes(4);

    usePlayerStore.getState().cyclePlayMode(); // -> shuffle
    await vi.advanceTimersByTimeAsync(600);
    expect(saveState).toHaveBeenCalledTimes(5);

    // 退出同步保存仅改进度仍走 saveStateMetaSync
    usePlayerStore.setState({ currentTimeMs: 48_000 });
    expect(usePlayerStore.getState().flushPersist()).toBe(true);
    expect(saveStateMetaSync).toHaveBeenCalledTimes(1);
    expect(saveStateSync).toHaveBeenCalledTimes(0);

    // 模拟重启恢复，核对数量、重复项位置、索引、恢复时间与随机顺序
    const snapshotAfterExit = backendSnapshot!;
    expect(snapshotAfterExit.queue).toHaveLength(201);
    expect(snapshotAfterExit.queue[5].uid).toBe('netease:dup');
    expect(snapshotAfterExit.queue[150].uid).toBe('netease:dup');
    expect(snapshotAfterExit.currentIndex).toBe(150);
    expect(snapshotAfterExit.resumeTimeMs).toBe(48_000);
    expect(snapshotAfterExit.playMode).toBe('shuffle');
    expect(snapshotAfterExit.shuffleOrder).toHaveLength(201);

    await usePlayerStore.getState().init();
    expect(usePlayerStore.getState().queue).toHaveLength(201);
    expect(usePlayerStore.getState().currentIndex).toBe(150);
    expect(usePlayerStore.getState().currentTimeMs).toBe(48_000);
    expect(usePlayerStore.getState().shuffleOrder).toEqual(snapshotAfterExit.shuffleOrder);
  });

  it('#16 加载期间快进/回退到 0 只消费一次并传递最新位置，切歌清除旧 pendingLoadSeek，已加载后不回退旧 pendingRestoreSeekMs', async () => {
    const t1 = makeTrack('netease:161');
    const t2 = makeTrack('netease:162');
    let resolve1!: (res: AppResult<StreamResolution>) => void;
    let resolve2!: (res: AppResult<StreamResolution>) => void;
    let resolve3!: (res: AppResult<StreamResolution>) => void;
    const getTrackStream = vi
      .fn()
      .mockImplementationOnce(() => new Promise<AppResult<StreamResolution>>((r) => { resolve1 = r; }))
      .mockImplementationOnce(() => new Promise<AppResult<StreamResolution>>((r) => { resolve2 = r; }))
      .mockImplementationOnce(() => new Promise<AppResult<StreamResolution>>((r) => { resolve3 = r; }))
      .mockResolvedValue({
        ok: true,
        data: { streamUrl: 'http://127.0.0.1/stream/162', isPreviewOnly: false, expiresAt: Date.now() + 60_000 }
      });

    const api = createMockQianliAPI({ getTrackStream });
    vi.stubGlobal('window', { qianliAPI: api });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    const stopOutSpy = vi.spyOn(audioEngine, 'stopOutgoing').mockImplementation(() => {});
    const holdSpy = vi.spyOn(audioEngine, 'holdForCrossfade').mockReturnValue(true);

    try {
      await usePlayerStore.getState().init();
      useUiStore.getState().updateSettings({ smartTransition: true });

      // 1) 加载期间先快进 42s -> heldForCrossfade 应放弃交叉淡化并按 42s 调用 loadAndPlay
      const p1 = usePlayerStore.getState().playTrack(t1, [t1, t2]);
      usePlayerStore.getState().seek(42_000);
      resolve1({ ok: true, data: { streamUrl: 'http://127.0.0.1/161', isPreviewOnly: false, expiresAt: Date.now() + 60_000 } });
      await p1;
      expect(stopOutSpy).toHaveBeenCalled();
      expect(loadSpy).toHaveBeenLastCalledWith('http://127.0.0.1/161', t1, { startTimeMs: 42_000 });
      expect(usePlayerStore.getState().currentTimeMs).toBe(42_000);

      // 已加载后 currentTimeMs 回到 0，flushPersist 不得回退旧恢复进度
      usePlayerStore.setState({ currentTimeMs: 0, hasLoadedCurrentTrack: true });
      usePlayerStore.getState().flushPersist();
      expect(api.saveStateSync).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ resumeTimeMs: 42_000 })
      );

      // 2) 加载期间先快进 42s 再显式回退到 0 -> 应按 0 起播（不传 startTimeMs）
      holdSpy.mockReturnValue(false);
      loadSpy.mockClear();
      const p2 = usePlayerStore.getState().playIndex(1);
      usePlayerStore.getState().seek(42_000);
      usePlayerStore.getState().seek(0);
      resolve2({ ok: true, data: { streamUrl: 'http://127.0.0.1/162', isPreviewOnly: false, expiresAt: Date.now() + 60_000 } });
      await p2;
      expect(loadSpy).toHaveBeenLastCalledWith('http://127.0.0.1/162', t2, undefined);
      expect(usePlayerStore.getState().currentTimeMs).toBe(0);

      // 3) 加载 t1 时快进 88s，但随即切回 t2 -> t2 不得继承 88s
      loadSpy.mockClear();
      const p3 = usePlayerStore.getState().playIndex(0);
      usePlayerStore.getState().seek(88_000);
      const p4 = usePlayerStore.getState().playIndex(1);
      // 只有 3 次 mockImplementationOnce，第 4 次走默认 mock 立即返回
      resolve3({ ok: true, data: { streamUrl: 'http://127.0.0.1/161-stale', isPreviewOnly: false, expiresAt: Date.now() + 60_000 } });
      await Promise.all([p3, p4]);
      expect(loadSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenLastCalledWith(expect.stringContaining('/stream/162'), t2, undefined);
    } finally {
      loadSpy.mockRestore();
      stopOutSpy.mockRestore();
      holdSpy.mockRestore();
    }
  });

  it('#17 仅按有效累计收听时长打卡（忽略拖拽与暂停），支持短歌阈值并在起播时锁定来源歌单 ID', async () => {
    const scrobbleTrack = vi.fn(async () => ({ ok: true as const, data: true }));
    const api = createMockQianliAPI({ scrobbleTrack });
    vi.stubGlobal('window', { qianliAPI: api });

    let callbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => { callbacks = cbs; });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    const crossfadeSpy = vi.spyOn(audioEngine, 'crossfadeTo').mockResolvedValue(undefined);

    try {
      await usePlayerStore.getState().init();
      const longTrack: UnifiedTrack = { ...makeTrack('netease:171'), durationMs: 180_000, albumId: '222' };
      const shortTrack: UnifiedTrack = { ...makeTrack('netease:172'), durationMs: 20_000, albumId: '333' };

      // 1) 180s 歌直接拖到 179s 后结束 -> 不得打卡
      await usePlayerStore.getState().playTrack(longTrack, [longTrack], { sourceId: '12345' });
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });
      callbacks!.onTimeUpdate(0, 180_000);
      usePlayerStore.getState().seek(179_000);
      callbacks!.onTimeUpdate(179_000, 180_000);
      callbacks!.onEnded();
      expect(scrobbleTrack).not.toHaveBeenCalled();

      // 2) 短歌 20s 实际播放 12s 后结束，中途浏览其他歌单 -> 按起播快照 12345 上报一次 12s
      await usePlayerStore.getState().playTrack(shortTrack, [shortTrack], { sourceId: '12345' });
      useLibraryStore.setState({
        activePlaylist: {
          uid: 'netease:99999',
          id: '99999',
          provider: 'netease',
          name: 'Other',
          description: '',
          coverUrl: '',
          trackCount: 1
        }
      });
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });
      callbacks!.onTimeUpdate(0, 20_000);
      for (let s = 1; s <= 12; s++) {
        callbacks!.onTimeUpdate(s * 1000, 20_000);
      }
      // 模拟暂停后时间跳跃不得累计
      callbacks!.onPlayingChange(false);
      callbacks!.onTimeUpdate(14_000, 20_000);
      callbacks!.onPlayingChange(true);
      callbacks!.onEnded();
      expect(scrobbleTrack).toHaveBeenCalledTimes(1);
      expect(scrobbleTrack).toHaveBeenCalledWith('172', '12345', 12, 'netease');

      // 3) 短歌 20s 直接拖到 19s 后结束 -> 不得打卡
      scrobbleTrack.mockClear();
      await usePlayerStore.getState().playTrack(shortTrack, [shortTrack], { sourceId: '12345' });
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });
      callbacks!.onTimeUpdate(0, 20_000);
      usePlayerStore.getState().seek(19_000);
      callbacks!.onTimeUpdate(19_000, 20_000);
      callbacks!.onEnded();
      expect(scrobbleTrack).not.toHaveBeenCalled();

      // 4) 交叉淡化退出同样只读取累计时长（dragged to near-end 不打卡）
      scrobbleTrack.mockClear();
      useUiStore.getState().updateSettings({ smartTransition: true, smartTransitionDuration: 5 });
      const nextFull: UnifiedTrack = { ...makeTrack('netease:173'), durationMs: 180_000 };
      await usePlayerStore.getState().playTrack(longTrack, [longTrack, nextFull], { sourceId: '12345' });
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });
      callbacks!.onTimeUpdate(170_000, 180_000); // 触发预载
      await Promise.resolve();
      await Promise.resolve();
      callbacks!.onTimeUpdate(178_000, 180_000); // 触发自动过渡
      await Promise.resolve();
      expect(scrobbleTrack).not.toHaveBeenCalled();
    } finally {
      initSpy.mockRestore();
      loadSpy.mockRestore();
      crossfadeSpy.mockRestore();
    }
  });

  it('#18 试听跳过策略覆盖初播/预载/自动恢复/手动换音质，恢复为试听时清源并遵守睡眠边界', async () => {
    const t1 = makeTrack('netease:181');
    const t2 = makeTrack('netease:182');
    const quitAfterSleep = vi.fn(async () => {});
    const getTrackStream = vi.fn();
    const api = createMockQianliAPI({ getTrackStream, quitAfterSleep });
    vi.stubGlobal('window', { qianliAPI: api });

    let callbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => { callbacks = cbs; });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    const clearSpy = vi.spyOn(audioEngine, 'clearSource').mockImplementation(() => {});
    const preloadSpy = vi.spyOn(audioEngine, 'preloadUrl').mockImplementation(() => {});

    try {
      await usePlayerStore.getState().init();

      // 1) skipPreviewTracks=true：初次取流返回试听 -> 自动跳过到 t2 完整版
      useUiStore.getState().updateSettings({ skipPreviewTracks: true, smartTransition: true });
      getTrackStream
        .mockResolvedValueOnce({ ok: true, data: { streamUrl: 'http://127.0.0.1/p1', isPreviewOnly: true, expiresAt: Date.now() + 60_000 } })
        .mockResolvedValueOnce({ ok: true, data: { streamUrl: 'http://127.0.0.1/f2', isPreviewOnly: false, quality: 'exhigh', expiresAt: Date.now() + 60_000 } });
      await usePlayerStore.getState().playTrack(t1, [t1, t2]);
      expect(usePlayerStore.getState().currentIndex).toBe(1);
      expect(loadSpy).toHaveBeenLastCalledWith('http://127.0.0.1/f2', t2, undefined);

      // 2) 预载返回试听 -> 不预载试听地址
      getTrackStream.mockResolvedValueOnce({
        ok: true,
        data: { streamUrl: 'http://127.0.0.1/p-next', isPreviewOnly: true, expiresAt: Date.now() + 60_000 }
      });
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });
      callbacks!.onTimeUpdate(170_000, 180_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(preloadSpy).not.toHaveBeenCalled();

      // 3) 手动换音质：当前为完整音源，目标音质仅试听 -> 保留当前完整音源与音质设置并提示
      loadSpy.mockClear();
      getTrackStream.mockResolvedValueOnce({
        ok: true,
        data: { streamUrl: 'http://127.0.0.1/hires-preview', isPreviewOnly: true, quality: 'hires', expiresAt: Date.now() + 60_000 }
      });
      await usePlayerStore.getState().setAudioQuality('hires');
      expect(loadSpy).not.toHaveBeenCalled();
      expect(usePlayerStore.getState().audioQuality).toBe('exhigh');
      expect(usePlayerStore.getState().isPreviewOnly).toBe(false);
      expect(useUiStore.getState().toast?.message).toBe('该音质仅支持试听，已保留当前完整音源');

      // 4) 自动恢复返回试听且当前是末曲 + sleepBoundary='queue' -> 先 clearSource 再 finishSleep，不绕回队首
      useUiStore.getState().updateSettings({ smartTransition: false, skipPreviewTracks: true });
      usePlayerStore.setState({
        queue: [t1, t2],
        currentIndex: 1,
        isPlaying: true,
        hasLoadedCurrentTrack: true,
        isPreviewOnly: false
      });
      usePlayerStore.getState().setSleepTimer('queue', true);
      callbacks!.onPlayingChange(true);
      clearSpy.mockClear();
      getTrackStream.mockClear();
      getTrackStream.mockResolvedValueOnce({
        ok: true,
        data: { streamUrl: 'http://127.0.0.1/recovered-preview', isPreviewOnly: true, expiresAt: Date.now() + 60_000 }
      });
      const recoveredUrl = await callbacks!.onStreamExpiredRecovery(30, {
        resumeAtSec: 30,
        attempt: 1,
        errorCode: 2,
        isDecodeOrUnsupported: false
      });
      expect(recoveredUrl).toBeNull();
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(quitAfterSleep).toHaveBeenCalledTimes(1);
      expect(usePlayerStore.getState().currentIndex).toBe(1);
      expect(getTrackStream.mock.calls.map((c) => c[1])).toEqual(['182']);

      // 5) skipPreviewTracks=false 时，恢复返回试听仍可使用
      useUiStore.getState().updateSettings({ skipPreviewTracks: false });
      usePlayerStore.setState({ isPlaying: true, hasLoadedCurrentTrack: true });
      callbacks!.onPlayingChange(true);
      getTrackStream.mockResolvedValueOnce({
        ok: true,
        data: { streamUrl: 'http://127.0.0.1/ok-preview', isPreviewOnly: true, expiresAt: Date.now() + 60_000 }
      });
      const allowedUrl = await callbacks!.onStreamExpiredRecovery(10, {
        resumeAtSec: 10,
        attempt: 1,
        errorCode: 2,
        isDecodeOrUnsupported: false
      });
      expect(allowedUrl).toBe('http://127.0.0.1/ok-preview');
    } finally {
      initSpy.mockRestore();
      loadSpy.mockRestore();
      clearSpy.mockRestore();
      preloadSpy.mockRestore();
    }
  });

  it('#24 无效睡眠模式选择（FM 选播完队列、未选曲选边界、非法分钟数）不得取消原有倒计时', () => {
    vi.useFakeTimers();
    const api = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: api });
    const t1 = makeTrack('netease:241');

    // 1) FM 中开启 5 分钟定时（渐弱 + 退出）
    usePlayerStore.setState({ queue: [t1], currentIndex: 0, isFmQueue: true });
    usePlayerStore.getState().setSleepTimer(5, true, true);
    const originalEndAt = usePlayerStore.getState().sleepTimerEndAt;
    expect(originalEndAt).not.toBeNull();

    // 选择不可用的 'queue' -> 提示且保留原倒计时/渐弱/退出
    usePlayerStore.getState().setSleepTimer('queue', false, false);
    expect(usePlayerStore.getState().sleepTimerEndAt).toBe(originalEndAt);
    expect(usePlayerStore.getState().sleepQuit).toBe(true);
    expect(usePlayerStore.getState().sleepFade).toBe(true);
    expect(usePlayerStore.getState().sleepBoundary).toBeNull();

    // 传非法负数 / NaN -> 保留原倒计时
    usePlayerStore.getState().setSleepTimer(-5, false, false);
    usePlayerStore.getState().setSleepTimer(Number.NaN, false, false);
    expect(usePlayerStore.getState().sleepTimerEndAt).toBe(originalEndAt);
    expect(usePlayerStore.getState().sleepQuit).toBe(true);

    // 2) 未选曲状态选择 'track' / 'queue' -> 保留原倒计时
    usePlayerStore.setState({ currentIndex: -1, isFmQueue: false });
    usePlayerStore.getState().setSleepTimer('track', false, false);
    usePlayerStore.getState().setSleepTimer('queue', false, false);
    expect(usePlayerStore.getState().sleepTimerEndAt).toBe(originalEndAt);
    expect(usePlayerStore.getState().sleepFade).toBe(true);

    // 3) 显式传 null 才取消
    usePlayerStore.getState().setSleepTimer(null);
    expect(usePlayerStore.getState().sleepTimerEndAt).toBeNull();
    expect(usePlayerStore.getState().sleepBoundary).toBeNull();
  });

  it.each(['audioQualities', 'audioQualityByProvider'] as const)('恢复 %s 后切换分区仍保留两平台音质', async key => {
    const prefs = { netease: 'jymaster', qq: 'higher' } as const;
    vi.stubGlobal('window', { qianliAPI: createMockQianliAPI({
      loadState: async () => ({ ok: true, data: {
        queue: [], currentIndex: -1, volume: 0.5, theme: 'dark', playMode: 'list',
        settings: { ...DEFAULT_APP_SETTINGS, activeProvider: 'qq' },
        audioQuality: 'exhigh', [key]: prefs
      } })
    }) });
    vi.spyOn(audioEngine, 'init').mockImplementation(() => {});
    const player = usePlayerStore.getState();
    await player.init();
    expect(usePlayerStore.getState().audioQuality).toBe('higher');
    expect(player.getPreferredQuality('netease')).toBe('jymaster');
    useUiStore.getState().setActiveProvider('netease');
    player.syncActiveProviderQuality('netease');
    expect(usePlayerStore.getState().audioQuality).toBe('jymaster');
    expect(player.getPreferredQuality('qq')).toBe('higher');
    expect(usePlayerStore.getState().audioQualityByProvider).toEqual(prefs);
  });

  it('从旧快照迁移并在换平台取链时使用各自偏好', async () => {
    const queue = [makeTrack('netease:1'), makeTrack('qq:ABC123', 'qq')];
    const getTrackStream = vi.fn(async () => ({
      ok: true as const, data: { streamUrl: 'http://127.0.0.1:9999/stream/test', isPreviewOnly: false,
        expiresAt: Date.now() + 60000 }
    }));
    vi.stubGlobal('window', { qianliAPI: createMockQianliAPI({
      getTrackStream, loadState: async () => ({ ok: true, data: {
        queue, currentIndex: 0, volume: 0.5, theme: 'dark', playMode: 'list', audioQuality: 'lossless'
      } })
    }) });
    vi.spyOn(audioEngine, 'init').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const player = usePlayerStore.getState();
    await player.init();
    expect(usePlayerStore.getState().audioQualityByProvider).toEqual({ netease: 'lossless', qq: 'lossless' });
    await player.setAudioQuality('jymaster');
    await player.playTrack(queue[1], queue);
    expect(getTrackStream).toHaveBeenLastCalledWith('qq', queue[1].id, 'lossless');
    await player.setAudioQuality('higher');
    await player.playTrack(queue[0], queue);
    expect(getTrackStream).toHaveBeenLastCalledWith('netease', queue[0].id, 'jymaster');
    expect(usePlayerStore.getState().audioQualityByProvider).toEqual({ netease: 'jymaster', qq: 'higher' });
  });

  it('QQ 曲目切换至网易云专属音质时提示平台自动兼容文案，非当前播放平台改音质不打断播放', async () => {
    const t = makeTrack('qq:ABC123', 'qq');
    const getTrackStream = vi.fn(async () => ({
      ok: true as const,
      data: { streamUrl: 'http://127.0.0.1:9999/stream/qq', isPreviewOnly: false, quality: 'hires' as const, bitrate: 2304000, expiresAt: Date.now() + 60_000 }
    }));
    const api = createMockQianliAPI({ getTrackStream });
    vi.stubGlobal('window', { qianliAPI: api });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);
    useUiStore.setState({ activeProvider: 'netease' });
    usePlayerStore.setState({
      queue: [t],
      currentIndex: 0,
      hasLoadedCurrentTrack: true,
      isPlaying: false,
      audioQuality: 'exhigh',
      audioQualityByProvider: { netease: 'exhigh', qq: 'exhigh' }
    });

    // 非当前曲目所属平台改音质：不重拉、不打断
    await usePlayerStore.getState().setAudioQuality('vivid', 'netease');
    expect(getTrackStream).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().audioQualityByProvider.netease).toBe('vivid');
    expect(usePlayerStore.getState().audioQualityByProvider.qq).toBe('exhigh');
    expect(useUiStore.getState().toast?.message).toContain('下次播放该平台曲目时生效');

    // 显式指定 QQ 平台：钳制至 hires 热切并提示自动兼容，不影响网易云音质
    await usePlayerStore.getState().setAudioQuality('vivid', 'qq');
    expect(getTrackStream).toHaveBeenCalledWith('qq', t.id, 'hires');
    expect(usePlayerStore.getState().audioQualityByProvider.qq).toBe('hires');
    expect(usePlayerStore.getState().audioQualityByProvider.netease).toBe('vivid');
    expect(useUiStore.getState().toast?.message).toContain('QQ已自动兼容');
    loadSpy.mockRestore();
  });

  it('按平台隔离播放音质、fmQueueProvider 自动续拉与睡眠提示，以及 v3 设置备份回滚兼容', async () => {
    const neteaseTrack = makeTrack('netease:10', 'netease');
    const qqTrack = makeTrack('qq:Q10', 'qq');
    const getTrackStream = vi.fn(async (provider: string, id: string) => ({
      ok: true as const,
      data: { streamUrl: `http://127.0.0.1:9999/${provider}/${id}`, isPreviewOnly: false, quality: 'lossless' as const, bitrate: 1411000, expiresAt: Date.now() + 60_000 }
    }));
    const getPersonalFm = vi.fn(async () => ({ ok: true as const, data: [qqTrack] }));
    const api = createMockQianliAPI({ getTrackStream, getPersonalFm });
    vi.stubGlobal('window', { qianliAPI: api });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockResolvedValue(undefined);

    usePlayerStore.setState({ audioQualityByProvider: { netease: 'standard', qq: 'hires' }, audioQuality: 'standard' });
    await usePlayerStore.getState().playTrack(qqTrack, [neteaseTrack, qqTrack], { isFmQueue: true });
    expect(getTrackStream).toHaveBeenCalledWith('qq', qqTrack.id, 'hires');
    expect(usePlayerStore.getState().fmQueueProvider).toBe('qq');
    usePlayerStore.getState().setSleepTimer('queue');
    expect(useUiStore.getState().toast?.message).toContain('私人雷达没有固定终点');

    await usePlayerStore.getState().playIndex(0);
    expect(getTrackStream).toHaveBeenCalledWith('netease', neteaseTrack.id, 'standard');
    loadSpy.mockRestore();

    const { createBackup, parseBackup, restoreBackup } = await import('@renderer/stores/settings-backup');
    useUiStore.setState({ activeProvider: 'qq' });
    usePlayerStore.setState({ audioQualityByProvider: { netease: 'jymaster', qq: 'lossless' }, audioQuality: 'lossless' });
    const v3 = createBackup('qq:user:1');
    expect(v3.version).toBe(3);
    expect(v3.activeProvider).toBe('qq');
    expect(v3.qualities).toEqual({ netease: 'jymaster', qq: 'lossless' });

    const parsedV2 = parseBackup(JSON.stringify({ type: 'qianli-preferences', version: 2, settings: DEFAULT_APP_SETTINGS, quality: 'jymaster', sidebars: [] }));
    expect(parsedV2.qualities).toEqual({ netease: 'jymaster', qq: 'hires' });

    vi.stubGlobal('window', {
      qianliAPI: { ...api, saveStateSync: () => false, saveStateMeta: async () => ({ ok: false }) },
      dispatchEvent: vi.fn()
    });
    vi.stubGlobal('qianliAPI', { ...api, saveStateSync: () => false, saveStateMeta: async () => ({ ok: false }) });
    useUiStore.setState({ activeProvider: 'netease' });
    usePlayerStore.setState({ audioQualityByProvider: { netease: 'standard', qq: 'standard' }, audioQuality: 'standard' });
    const failedRestore = await restoreBackup(parseBackup(JSON.stringify(v3)), 'qq:user:1');
    expect(failedRestore.rolledBack).toBe(true);
    expect(useUiStore.getState().activeProvider).toBe('netease');
    expect(usePlayerStore.getState().audioQualityByProvider).toEqual({ netease: 'standard', qq: 'standard' });
  });
});
