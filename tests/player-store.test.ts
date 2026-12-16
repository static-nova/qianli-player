import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeNextIndex, createInitialQueueState, enqueueTrack, recordPlaybackFailure } from '@renderer/stores/queue-logic';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { AudioEngine, audioEngine } from '@renderer/audio/audio-engine';
import type { QianliAPI } from '@shared/ipc-channels';
import type { PersistedPlayerState, UnifiedTrack } from '@shared/types';

const makeTrack = (uid: string, provider: 'netease' | 'qishui'): UnifiedTrack => ({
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

function createMockAudioClass() {
  const instances: Array<{
    src: string;
    preload: string;
    paused: boolean;
    currentTime: number;
    duration: number;
    volume: number;
    listeners: Record<string, Array<() => unknown>>;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    trigger(event: string): Promise<void>;
  }> = [];

  class MockAudio {
    src = '';
    preload = '';
    paused = true;
    currentTime = 0;
    duration = 180;
    volume = 1;
    listeners: Record<string, Array<() => unknown>> = {};
    play = vi.fn(async () => {
      this.paused = false;
    });
    pause = vi.fn(() => {
      this.paused = true;
    });

    constructor() {
      instances.push(this);
    }

    addEventListener(event: string, cb: () => unknown) {
      this.listeners[event] ??= [];
      this.listeners[event].push(cb);
    }

    async trigger(event: string) {
      for (const cb of this.listeners[event] ?? []) {
        await cb();
      }
    }
  }

  return { MockAudio, instances };
}

function createMockQianliAPI(overrides: Partial<QianliAPI> = {}): QianliAPI {
  return {
    minimizeWindow: vi.fn(async () => {}),
    toggleMaximizeWindow: vi.fn(async () => {}),
    closeWindow: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    getAllAuthStatus: vi.fn(async () => ({
      ok: true,
      data: {
        netease: { provider: 'netease' as const, loggedIn: false },
        qishui: { provider: 'qishui' as const, loggedIn: false }
      }
    })),
    startNeteaseQrLogin: vi.fn(async () => ({ ok: false })),
    pollNeteaseQrLogin: vi.fn(async () => ({ ok: false })),
    openQishuiLoginWindow: vi.fn(async () => ({ ok: false })),
    setManualCookie: vi.fn(async () => ({ ok: false })),
    logout: vi.fn(async () => ({ ok: false })),
    getPlaylists: vi.fn(async () => ({ ok: true, data: [] })),
    getPlaylistTracks: vi.fn(async () => ({ ok: true, data: [] })),
    searchTracks: vi.fn(async () => ({ ok: true, data: [] })),
    resolveShareUrl: vi.fn(async () => ({ ok: false })),
    getTrackStream: vi.fn(async (_provider, id) => ({
      ok: true,
      data: { streamUrl: `http://127.0.0.1:9999/stream/${id}`, isPreviewOnly: false, expiresAt: Date.now() + 60_000 }
    })),
    getTrackLyrics: vi.fn(async () => ({ ok: true, data: [] })),
    loadState: vi.fn(async () => ({ ok: true, data: null })),
    saveState: vi.fn(async () => {}),
    onMediaAction: vi.fn(() => () => {}),
    onAuthUpdated: vi.fn(() => () => {}),
    ...overrides
  };
}

describe('queue-logic', () => {
  it('支持网易云与汽水曲目去重混排入队', () => {
    const t1 = makeTrack('netease:1', 'netease');
    const t2 = makeTrack('qishui:2', 'qishui');
    let q = createInitialQueueState().queue;
    q = enqueueTrack(q, t1);
    q = enqueueTrack(q, t2);
    q = enqueueTrack(q, t1);
    expect(q.map((t) => t.uid)).toEqual(['netease:1', 'qishui:2']);
  });

  it('按 list / repeat-one / shuffle 模式计算下一首索引', () => {
    expect(computeNextIndex(2, 3, 'list', 1)).toBe(0);
    expect(computeNextIndex(0, 3, 'list', -1)).toBe(2);
    expect(computeNextIndex(1, 3, 'repeat-one', 1)).toBe(1);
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

  it('连续播放失败达 3 次触发熔断', () => {
    expect(recordPlaybackFailure(0)).toEqual({ nextCount: 1, shouldTripCircuit: false });
    expect(recordPlaybackFailure(1)).toEqual({ nextCount: 2, shouldTripCircuit: false });
    expect(recordPlaybackFailure(2)).toEqual({ nextCount: 3, shouldTripCircuit: true });
  });
});

describe('player-store & audio-engine', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    usePlayerStore.setState({
      queue: [],
      currentIndex: -1,
      isPlaying: false,
      isLoadingStream: false,
      hasLoadedCurrentTrack: false,
      currentTimeMs: 0,
      durationMs: 0,
      volume: 0.72,
      playMode: 'list',
      isPreviewOnly: false,
      lyrics: [],
      consecutiveFailures: 0
    });
    useUiStore.setState({ theme: 'dark', toast: null });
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

  it('init 后切换主题会自动防抖持久化最新 theme', async () => {
    vi.useFakeTimers();
    const mockApi = createMockQianliAPI();
    vi.stubGlobal('window', { qianliAPI: mockApi });

    await usePlayerStore.getState().init();
    useUiStore.getState().setTheme('light');

    await vi.advanceTimersByTimeAsync(550);
    expect(mockApi.saveState).toHaveBeenCalledWith(
      expect.objectContaining({ theme: 'light' })
    );
  });

  it('音频流恢复在途切歌时忽略旧曲目的过期恢复结果', async () => {
    const { MockAudio, instances } = createMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    let resolveRecovery!: (val: string | null) => void;
    const recoveryPromise = new Promise<string | null>((resolve) => {
      resolveRecovery = resolve;
    });
    const onFatalError = vi.fn();

    // 重新构造一个独立实例（通过调用 init 前后行为验证单例 srcSeq 防护）
    const t1 = makeTrack('netease:1', 'netease');
    const t2 = makeTrack('qishui:2', 'qishui');

    // 使用独立 AudioEngine 实例验证 srcSeq 防护，避免影响单例引用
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

  it('getTrackStream 成功但 <audio> 连续失败 3 次时触发熔断并停止跳歌', async () => {
    const tracks = [
      makeTrack('netease:1', 'netease'),
      makeTrack('netease:2', 'netease'),
      makeTrack('qishui:3', 'qishui'),
      makeTrack('qishui:4', 'qishui')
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

      // 实际进入播放状态（onPlayingChange(true)）后清零失败计数
      capturedCallbacks!.onPlayingChange(true);
      expect(usePlayerStore.getState().consecutiveFailures).toBe(0);
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      volumeSpy.mockRestore();
      loadAndPlaySpy.mockRestore();
    }
  });

  it('isLoadingStream 为 true 时 togglePlay 提前返回，且恢复队列越界 currentIndex 会安全钳制', async () => {
    const t1 = makeTrack('netease:10', 'netease');
    const t2 = makeTrack('qishui:20', 'qishui');
    const mockApi = createMockQianliAPI({
      loadState: vi.fn(async () => ({
        ok: true,
        data: {
          queue: [t1, t2],
          currentIndex: 99,
          playMode: 'list' as const,
          volume: 0.72,
          theme: 'dark' as const
        }
      }))
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    await usePlayerStore.getState().init();
    expect(usePlayerStore.getState().currentIndex).toBe(1);

    const toggleSpy = vi.spyOn(audioEngine, 'togglePlay').mockImplementation(() => {});
    try {
      usePlayerStore.setState({ isLoadingStream: true, hasLoadedCurrentTrack: true });
      usePlayerStore.getState().togglePlay();
      expect(toggleSpy).not.toHaveBeenCalled();
    } finally {
      toggleSpy.mockRestore();
    }
  });
});
