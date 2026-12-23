import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine, audioEngine } from '@renderer/audio/audio-engine';
import {
  MANUAL_TRANSITION_MS,
  PRE_DUCK_HIGH_SHELF_DB,
  PRE_DUCK_TARGET_GAIN,
  buildTransitionCurves,
  computeCrossfadeGains,
  computeRmsDb,
  computeTransitionFrame,
  evaluateTailQuietTrigger,
  extractVocalBounds,
  getManualTransitionMs,
  getPreloadLeadMs,
  isMetadataLyricLine,
  planAutoTransition
} from '@renderer/audio/smart-transition';
import { clearLyricsCache, usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { DEFAULT_APP_SETTINGS } from '@shared/settings';
import type { QianliAPI } from '@shared/ipc-channels';
import type { LyricLine, UnifiedTrack } from '@shared/types';

const makeTrack = (uid: string, durationMs = 200_000): UnifiedTrack => ({
  uid,
  id: uid.split(':')[1],
  provider: 'netease',
  title: `Track ${uid}`,
  artists: ['Artist'],
  album: 'Album',
  coverUrl: '',
  durationMs,
  playable: true
});

function createDualDeckMockAudioClass() {
  const instances: Array<{
    src: string;
    preload: string;
    crossOrigin: string | null;
    paused: boolean;
    ended: boolean;
    currentTime: number;
    duration: number;
    playbackRate: number;
    volume: number;
    error: { code: number } | null;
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
    crossOrigin: string | null = null;
    paused = true;
    ended = false;
    currentTime = 0;
    duration = 200;
    playbackRate = 1;
    volume = 1;
    error: { code: number } | null = null;
    listeners: Record<string, Array<() => unknown>> = {};
    play = vi.fn(async () => {
      this.paused = false;
      this.ended = false;
      await this.trigger('play');
      await this.trigger('playing');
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

function createMockAPI(overrides: Partial<QianliAPI> = {}): QianliAPI {
  return {
    minimizeWindow: vi.fn(async () => {}),
    toggleMaximizeWindow: vi.fn(async () => {}),
    closeWindow: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
    applySystemSettings: vi.fn(async () => ({
      ok: true,
      data: { effectiveTheme: 'dark' as const, launchAtLogin: false }
    })),
    getAllAuthStatus: vi.fn(async () => ({
      ok: true,
      data: { netease: { provider: 'netease' as const, loggedIn: false }, qq: { provider: 'qq' as const, loggedIn: false } }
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
      data: {
        streamUrl: `http://127.0.0.1:9999/stream/${id}`,
        isPreviewOnly: false,
        expiresAt: Date.now() + 120_000
      }
    })),
    getTrackLyrics: vi.fn(async () => ({ ok: true, data: [] })),
    loadState: vi.fn(async () => ({ ok: true, data: null })),
    saveState: vi.fn(async () => ({ ok: true })),
    onMediaAction: vi.fn(() => () => {}),
    onAuthUpdated: vi.fn(() => () => {}),
    onSystemThemeUpdated: vi.fn(() => () => {}),
    ...overrides
  };
}

describe('smart-transition pure planner & equal-power curve', () => {
  it('等响度 S 曲线满足起止边界精确且全程总功率恒定 (out^2 + in^2 = 1)', () => {
    expect(computeCrossfadeGains(0)).toEqual({ outGain: 1, inGain: 0 });
    expect(computeCrossfadeGains(1)).toEqual({ outGain: 0, inGain: 1 });
    expect(computeCrossfadeGains(-0.5)).toEqual({ outGain: 1, inGain: 0 });
    expect(computeCrossfadeGains(1.5)).toEqual({ outGain: 0, inGain: 1 });

    for (const p of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const { outGain, inGain } = computeCrossfadeGains(p);
      expect(outGain * outGain + inGain * inGain).toBeCloseTo(1, 6);
    }

    const mid = computeCrossfadeGains(0.5);
    expect(mid.outGain).toBeCloseTo(Math.SQRT1_2, 5);
    expect(mid.inGain).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it('过滤制作信息歌词并结合尾奏/前奏长度动态调整过渡时长', () => {
    expect(isMetadataLyricLine('作词 : 加木')).toBe(true);
    expect(isMetadataLyricLine('编曲：WEI')).toBe(true);
    expect(isMetadataLyricLine('纯音乐，请欣赏')).toBe(true);
    expect(isMetadataLyricLine('你到底在为谁等待')).toBe(false);

    const longOutroLyrics: LyricLine[] = [
      { timeMs: 1_000, text: '作词：张三' },
      { timeMs: 12_000, text: '第一句人声' },
      { timeMs: 185_000, text: '最后一句人声' }
    ];
    const longIntroLyrics: LyricLine[] = [
      { timeMs: 500, text: '作曲：李四' },
      { timeMs: 14_000, text: '下一首第一句人声' }
    ];
    expect(extractVocalBounds(longOutroLyrics, 200_000)).toEqual({
      firstVocalMs: 12_000,
      lastVocalMs: 185_000
    });

    const lushPlan = planAutoTransition({
      currentDurationMs: 200_000,
      nextDurationMs: 210_000,
      currentLyrics: longOutroLyrics,
      nextLyrics: longIntroLyrics
    });
    expect(lushPlan.enabled).toBe(true);
    expect(lushPlan.crossfadeMs).toBeGreaterThanOrEqual(6_500);

    // 紧贴结尾唱完 + 下一首开口即唱：应主动缩短交叉窗避免人声盖唱
    const tightPlan = planAutoTransition({
      currentDurationMs: 200_000,
      nextDurationMs: 200_000,
      currentLyrics: [{ timeMs: 197_500, text: '唱到最后' }],
      nextLyrics: [{ timeMs: 1_200, text: '立刻开口' }]
    });
    expect(tightPlan.enabled).toBe(true);
    expect(tightPlan.crossfadeMs).toBeLessThanOrEqual(3_200);

    // 单曲循环或过短间奏曲目不触发自动交叉过渡
    expect(planAutoTransition({ currentDurationMs: 200_000, nextDurationMs: 200_000, isSameTrack: true }).enabled).toBe(false);
    expect(planAutoTransition({ currentDurationMs: 15_000, nextDurationMs: 200_000 }).enabled).toBe(false);

    // 指定固定过渡时长时按设定秒数混音，并自动扩展预载提前量与对短曲目安全钳制
    const fixed8s = planAutoTransition({
      currentDurationMs: 200_000,
      nextDurationMs: 200_000,
      preferredDurationSec: 8
    });
    expect(fixed8s.enabled).toBe(true);
    expect(fixed8s.crossfadeMs).toBe(8_000);
    expect(getPreloadLeadMs(12)).toBe(18_000);
    expect(getPreloadLeadMs(0)).toBe(14_000);
    expect(getManualTransitionMs(0)).toBe(MANUAL_TRANSITION_MS);
    expect(getManualTransitionMs(12)).toBeGreaterThan(getManualTransitionMs(3));

    const shortClamped = planAutoTransition({
      currentDurationMs: 30_000,
      nextDurationMs: 30_000,
      preferredDurationSec: 12
    });
    expect(shortClamped.enabled).toBe(true);
    expect(shortClamped.crossfadeMs).toBe(8_400);
  });

  it('C2 起止斜率趋零、非对称音乐曲线含低频避让且支持预压低平滑衔接', () => {
    // 起止边缘极温和（无生硬线性斜率）
    const edgeStart = computeCrossfadeGains(0.02);
    const edgeEnd = computeCrossfadeGains(0.98);
    expect(edgeStart.inGain).toBeLessThan(0.01);
    expect(edgeEnd.outGain).toBeLessThan(0.01);

    // auto 模式中段新曲提前绽放（避免自然尾奏凹陷），并施加低频避让与高频柔和退场
    const autoMid = computeTransitionFrame(0.5, 'auto');
    expect(autoMid.inGain).toBeGreaterThan(autoMid.outGain);
    expect(autoMid.outGain * autoMid.outGain + autoMid.inGain * autoMid.inGain).toBeGreaterThan(1);
    expect(autoMid.outLowShelfDb).toBeLessThan(-2);
    expect(autoMid.outHighShelfDb).toBeLessThan(-1);
    expect(autoMid.inLowShelfDb).toBeLessThan(0);

    // buildTransitionCurves 从预压低起始态无缝衔接并在终点归位
    const curves = buildTransitionCurves('manual', 65, PRE_DUCK_TARGET_GAIN, PRE_DUCK_HIGH_SHELF_DB);
    expect(curves.outGain[0]).toBeCloseTo(PRE_DUCK_TARGET_GAIN, 5);
    expect(curves.outGain[64]).toBe(0);
    expect(curves.inGain[0]).toBe(0);
    expect(curves.inGain[64]).toBe(1);
    expect(curves.outHighShelfDb[0]).toBeCloseTo(PRE_DUCK_HIGH_SHELF_DB, 5);
    expect(curves.inLowShelfDb[64]).toBe(0);
  });

  it('实时 RMS 响度计算与尾奏渐弱/静音提前切入判定准确', () => {
    expect(computeRmsDb(new Float32Array(256))).toBe(-100);
    expect(computeRmsDb(new Float32Array(256).fill(0.5))).toBeCloseTo(-6.02, 1);

    const lyrics: LyricLine[] = [{ timeMs: 182_000, text: '最后一句人声' }];

    // 人声仍在演唱且响度正常 -> 不提前切入
    const loud = evaluateTailQuietTrigger({
      remainingMs: 10_000,
      currentTimeMs: 190_000,
      durationMs: 200_000,
      smoothedRmsDb: -14,
      quietStreakMs: 0,
      silenceStreakMs: 0,
      currentLyrics: lyrics,
      planCrossfadeMs: 5_200
    });
    expect(loud.shouldTriggerEarly).toBe(false);

    // 人声结束后器乐尾奏持续渐弱 -> 提前触发 tail-fade
    const quietOutro = evaluateTailQuietTrigger({
      remainingMs: 9_000,
      currentTimeMs: 191_000,
      durationMs: 200_000,
      smoothedRmsDb: -40,
      quietStreakMs: 600,
      silenceStreakMs: 0,
      currentLyrics: lyrics,
      planCrossfadeMs: 5_200
    });
    expect(quietOutro.shouldTriggerEarly).toBe(true);
    expect(quietOutro.mode).toBe('tail-fade');

    // 锁定固定 8s 时长时，普通轻声尾奏不抢跑，仅数字静音空拍提前衔接
    const fixedQuiet = evaluateTailQuietTrigger({
      remainingMs: 10_000,
      currentTimeMs: 190_000,
      durationMs: 200_000,
      smoothedRmsDb: -40,
      quietStreakMs: 700,
      silenceStreakMs: 0,
      preferredDurationSec: 8,
      planCrossfadeMs: 8_000
    });
    expect(fixedQuiet.shouldTriggerEarly).toBe(false);

    const fixedSilence = evaluateTailQuietTrigger({
      remainingMs: 10_000,
      currentTimeMs: 190_000,
      durationMs: 200_000,
      smoothedRmsDb: -56,
      quietStreakMs: 450,
      silenceStreakMs: 420,
      preferredDurationSec: 8,
      planCrossfadeMs: 8_000
    });
    expect(fixedSilence.shouldTriggerEarly).toBe(true);
    expect(fixedSilence.mode).toBe('tail-fade');
  });
});

describe('AudioEngine dual-deck crossfade', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([false, true])('等待换歌时静音不能被旧音轨定时器覆盖，淡出=%s', async (fade) => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createDualDeckMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);
    const engine = new AudioEngine();
    engine.init({ onTimeUpdate: vi.fn(), onEnded: vi.fn(), onPlayingChange: vi.fn(),
      onStreamExpiredRecovery: async () => null, onFatalError: vi.fn(), onNext: vi.fn(), onPrev: vi.fn() });
    engine.setSmartTransitionEnabled(true);
    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    expect(engine.holdForCrossfade()).toBe(true);
    if (fade) engine.stopOutgoing(300);
    engine.setVolume(0);
    vi.advanceTimersByTime(80);
    expect(instances[0].volume).toBe(0);
    if (!fade) {
      vi.advanceTimersByTime(500);
      engine.setVolume(0.5);
      expect(instances[0].volume).toBeGreaterThan(0);
      expect(instances[0].volume).toBeLessThan(0.5);
    }
  });

  it('淡出暂停时自然结束不会跳歌', async () => {
    const { MockAudio, instances } = createDualDeckMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);
    const engine = new AudioEngine();
    const onEnded = vi.fn();
    engine.init({ onTimeUpdate: vi.fn(), onEnded, onPlayingChange: vi.fn(),
      onStreamExpiredRecovery: async () => null, onFatalError: vi.fn(), onNext: vi.fn(), onPrev: vi.fn() });
    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    engine.setFadeEnabled(true);
    engine.pause();
    await instances[0].trigger('pause');
    await instances[0].trigger('ended');
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('暂停淡出期间调节音量仍会真正暂停，恢复后使用新音量', async () => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createDualDeckMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);
    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: vi.fn(), onEnded: vi.fn(), onPlayingChange: vi.fn(),
      onStreamExpiredRecovery: async () => null, onFatalError: vi.fn(), onNext: vi.fn(), onPrev: vi.fn()
    });
    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    engine.setFadeEnabled(true);
    engine.pause();
    vi.advanceTimersByTime(60);
    engine.setVolume(0.25);
    vi.advanceTimersByTime(300);
    expect(instances[0].paused).toBe(true);
    expect(instances[0].volume).toBeCloseTo(0.25);
  });

  it('双音轨交叉混音平滑过渡，支持预载复用、过渡期动态调音与旧音轨事件隔离', async () => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createDualDeckMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    const onEnded = vi.fn();
    const onTransition = vi.fn();
    const engine = new AudioEngine();
    engine.init({
      onTimeUpdate: () => {},
      onEnded,
      onPlayingChange: () => {},
      onTransitionStateChange: onTransition,
      onStreamExpiredRecovery: async () => null,
      onFatalError: () => {},
      onNext: () => {},
      onPrev: () => {}
    });
    engine.setVolume(0.8);
    engine.setSmartTransitionEnabled(true);

    const t1 = makeTrack('netease:1');
    const t2 = makeTrack('netease:2');
    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', t1);
    const deckA = instances[0];
    expect(deckA.volume).toBeCloseTo(0.8, 5);

    // 预载下一首到副音轨
    engine.preloadUrl('http://127.0.0.1:9999/stream/2');
    expect(instances).toHaveLength(2);
    const deckB = instances[1];
    expect(deckB.src).toBe('http://127.0.0.1:9999/stream/2');
    expect(deckB.paused).toBe(true);

    // 开始 1000ms 智能交叉过渡（复用已预载的 deckB）
    await engine.crossfadeTo('http://127.0.0.1:9999/stream/2', t2, {
      durationMs: 1_000,
      usePreloaded: true
    });
    expect(onTransition).toHaveBeenLastCalledWith(true);
    expect(deckB.paused).toBe(false);

    // 过渡中段：旧音轨降音，新音轨升音，且旧音轨触发 ended 不会误报给外层
    await vi.advanceTimersByTimeAsync(500);
    expect(deckA.volume).toBeCloseTo(0.8 * Math.SQRT1_2, 1);
    expect(deckB.volume).toBeCloseTo(0.8 * Math.SQRT1_2, 1);
    await deckA.trigger('ended');
    expect(onEnded).not.toHaveBeenCalled();

    // 过渡期调整全局音量：双轨按比例同步缩放，不打断过渡
    engine.setVolume(0.4);
    expect(deckB.volume).toBeLessThanOrEqual(0.4);
    expect(deckA.volume).toBeLessThanOrEqual(0.4);

    // 过渡结束：新音轨到达 0.4，旧音轨被暂停并回收
    await vi.advanceTimersByTimeAsync(600);
    expect(deckB.volume).toBeCloseTo(0.4, 5);
    expect(deckA.paused).toBe(true);
    expect(deckA.removeAttribute).toHaveBeenCalledWith('src');
    expect(onTransition).toHaveBeenLastCalledWith(false);
  });

  it('关闭智能过渡开关会立即结束当前交叉过渡并清理预载', async () => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createDualDeckMockAudioClass();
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
    engine.setVolume(0.7);
    engine.setSmartTransitionEnabled(true);

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    await engine.crossfadeTo('http://127.0.0.1:9999/stream/2', makeTrack('netease:2'), {
      durationMs: 4_000
    });
    await vi.advanceTimersByTimeAsync(400);

    // 用户中途在设置里关闭智能过渡
    engine.setSmartTransitionEnabled(false);
    expect(instances[0].paused).toBe(true);
    expect(instances[1].volume).toBeCloseTo(0.7, 5);
  });

  it('旧音轨剩余时长短于过渡窗口或提前结束时，新音轨保持平滑升音绝不瞬跳至满音量', async () => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createDualDeckMockAudioClass();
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
    engine.setVolume(0.8);
    engine.setSmartTransitionEnabled(true);

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    const deckA = instances[0];
    // 模拟旧音轨仅剩 0.9s，但触发了 3s 过渡
    deckA.duration = 200;
    deckA.currentTime = 199.1;

    await engine.crossfadeTo('http://127.0.0.1:9999/stream/2', makeTrack('netease:2'), {
      durationMs: 3_000,
      mode: 'auto'
    });
    const deckB = instances[1];

    // 900ms 时旧音轨已平滑归零并回收，但新音轨仍在丝滑升音途中（未瞬跳至 0.8）
    await vi.advanceTimersByTimeAsync(900);
    expect(deckA.paused).toBe(true);
    expect(deckB.volume).toBeGreaterThan(0.1);
    expect(deckB.volume).toBeLessThan(0.75);

    // 过渡窗结束后新音轨丝滑抵达目标音量 0.8
    await vi.advanceTimersByTimeAsync(1_600);
    expect(deckB.volume).toBeCloseTo(0.8, 4);
  });

  it('Web Audio 模式下通过 AudioParam 曲线调度双轨增益与均衡、主音量独立调节且连切不硬断旧音轨', async () => {
    vi.useFakeTimers();
    const { MockAudio, instances } = createDualDeckMockAudioClass();
    vi.stubGlobal('Audio', MockAudio);

    function createMockParam(initial: number) {
      return {
        value: initial,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(function (this: { value: number }, v: number) {
          this.value = v;
        }),
        setTargetAtTime: vi.fn(function (this: { value: number }, v: number) {
          this.value = v;
        }),
        linearRampToValueAtTime: vi.fn(function (this: { value: number }, v: number) {
          this.value = v;
        }),
        setValueCurveAtTime: vi.fn()
      };
    }

    const createdGains: Array<{ gain: ReturnType<typeof createMockParam>; connect: ReturnType<typeof vi.fn> }> = [];
    const createdFilters: Array<{
      type: string;
      frequency: { value: number };
      gain: ReturnType<typeof createMockParam>;
      connect: ReturnType<typeof vi.fn>;
    }> = [];
    let createdCompressorCount = 0;

    class MockAudioContext {
      state = 'running';
      currentTime = 1.0;
      destination = {};
      resume = vi.fn(async () => {
        this.state = 'running';
      });
      createGain = vi.fn(() => {
        const node = { gain: createMockParam(1), connect: vi.fn() };
        createdGains.push(node);
        return node;
      });
      createBiquadFilter = vi.fn(() => {
        const node = {
          type: 'lowshelf',
          frequency: { value: 150 },
          Q: { value: 1 },
          gain: createMockParam(0),
          connect: vi.fn()
        };
        createdFilters.push(node);
        return node;
      });
      createDynamicsCompressor = vi.fn(() => {
        createdCompressorCount += 1;
        return {
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 1 },
          attack: { value: 0 },
          release: { value: 0 },
          connect: vi.fn()
        };
      });
      createAnalyser = vi.fn(() => ({
        fftSize: 1024,
        smoothingTimeConstant: 0.4,
        getFloatTimeDomainData: vi.fn((arr: Float32Array) => arr.fill(0.1))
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
    engine.setVolume(0.75);
    engine.setSmartTransitionEnabled(true);

    await engine.loadAndPlay('http://127.0.0.1:9999/stream/1', makeTrack('netease:1'));
    expect(instances[0].crossOrigin).toBe('anonymous');
    expect(createdCompressorCount).toBe(1);

    // 第一次手动切歌 holdForCrossfade：立即触发预压低曲线
    expect(engine.holdForCrossfade()).toBe(true);
    const deckAGain = createdGains[3]; // [0]=mixBus, [1]=loudnessGain, [2]=masterGain, [3]=deckA gain
    const masterGain = createdGains[2];
    expect(deckAGain.gain.setValueCurveAtTime).toHaveBeenCalled();

    // 在新曲尚未加载完成时快速二次切歌：仍保持旧音轨继续发声不硬切
    expect(engine.holdForCrossfade()).toBe(true);
    expect(instances[0].paused).toBe(false);

    // 新曲到达执行手动交叉混音：双轨 gain 与 lowShelf/highShelf 均通过音频线程曲线调度
    await engine.crossfadeTo('http://127.0.0.1:9999/stream/3', makeTrack('netease:3'), {
      durationMs: 1_000,
      mode: 'manual'
    });
    const deckBGain = createdGains[4];
    expect(deckBGain.gain.setValueCurveAtTime).toHaveBeenCalled();
    expect(createdFilters.some((f) => f.gain.setValueCurveAtTime.mock.calls.length > 0)).toBe(true);

    // 过渡中调音量只平滑更新 masterGain，不取消双轨交叉曲线
    const deckBScheduleCalls = deckBGain.gain.cancelScheduledValues.mock.calls.length;
    engine.setVolume(0.5);
    expect(masterGain.gain.setTargetAtTime).toHaveBeenCalledWith(0.5, expect.any(Number), 0.015);
    expect(deckBGain.gain.cancelScheduledValues).toHaveBeenCalledTimes(deckBScheduleCalls);

    // 过渡结束后回收旧音轨
    await vi.advanceTimersByTimeAsync(1_100);
    expect(instances[0].paused).toBe(true);
  });
});

describe('player-store smart transition integration', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearLyricsCache();
    audioEngine.clearSource();
    audioEngine.setFadeEnabled(false);
    audioEngine.setSmartTransitionEnabled(false);
    usePlayerStore.setState({
      queue: [],
      currentIndex: -1,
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
      resolvedQuality: null,
      currentBitrate: null,
      isPreviewOnly: false,
      previewStartMs: 0,
      previewEndMs: 0,
      lyrics: [],
      lyricsStatus: 'idle',
      lyricsTrackUid: null,
      consecutiveFailures: 0
    });
    useUiStore.setState({ theme: 'dark', settings: { ...DEFAULT_APP_SETTINGS }, toast: null });
  });

  it('开启智能过渡时自然播放临近尾声自动预载并在切入点触发 crossfadeTo；关闭时不预载也不交叉过渡', async () => {
    const t1 = makeTrack('netease:1001', 200_000);
    const t2 = makeTrack('netease:1002', 200_000);
    const mockApi = createMockAPI();
    vi.stubGlobal('window', { qianliAPI: mockApi });

    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const prepareSpy = vi.spyOn(audioEngine, 'prepareLoad').mockImplementation(() => {});
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {
      capturedCallbacks?.onPlayingChange(true);
    });
    const preloadSpy = vi.spyOn(audioEngine, 'preloadUrl').mockImplementation(() => {});
    const clearPreloadSpy = vi.spyOn(audioEngine, 'clearPreload').mockImplementation(() => {});
    const crossfadeSpy = vi.spyOn(audioEngine, 'crossfadeTo').mockImplementation(async () => {});
    const holdSpy = vi.spyOn(audioEngine, 'holdForCrossfade').mockReturnValue(true);

    try {
      await usePlayerStore.getState().init();
      useUiStore.getState().updateSettings({ smartTransition: true });

      // 首次从空闲态起播：走常规 loadAndPlay（暂不触发手动 crossfade）
      holdSpy.mockReturnValueOnce(false);
      await usePlayerStore.getState().playTrack(t1, [t1, t2]);
      expect(usePlayerStore.getState().currentIndex).toBe(0);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      // 播放到剩余 10s：触发后台预载下一首
      capturedCallbacks!.onTimeUpdate(190_000, 200_000);
      await vi.waitFor(() => {
        expect(preloadSpy).toHaveBeenCalledWith('http://127.0.0.1:9999/stream/1002');
      });

      // 播放到剩余 3s：进入过渡窗口，自动无缝切换至 t2 并调用 crossfadeTo
      capturedCallbacks!.onTimeUpdate(197_000, 200_000);
      await vi.waitFor(() => {
        expect(crossfadeSpy).toHaveBeenCalledWith(
          'http://127.0.0.1:9999/stream/1002',
          t2,
          expect.objectContaining({ usePreloaded: true })
        );
      });
      expect(usePlayerStore.getState().currentIndex).toBe(1);

      // 设定固定 8s 过渡时长：提前预载并在剩余 8s 内按 8000ms 触发交叉过渡
      crossfadeSpy.mockClear();
      preloadSpy.mockClear();
      useUiStore.getState().updateSettings({ smartTransitionDuration: 8 });
      capturedCallbacks!.onTimeUpdate(187_000, 200_000);
      await vi.waitFor(() => {
        expect(preloadSpy).toHaveBeenCalledWith('http://127.0.0.1:9999/stream/1001');
      });
      capturedCallbacks!.onTimeUpdate(192_500, 200_000);
      await vi.waitFor(() => {
        expect(crossfadeSpy).toHaveBeenCalledWith(
          'http://127.0.0.1:9999/stream/1001',
          t1,
          expect.objectContaining({ durationMs: 8_000, usePreloaded: true })
        );
      });

      // 手动点击上一首（使用 8s 档位对应的手动平滑切歌时长与 manual 模式）
      crossfadeSpy.mockClear();
      holdSpy.mockReturnValueOnce(true);
      await usePlayerStore.getState().prevTrack();
      expect(crossfadeSpy).toHaveBeenCalledWith(
        'http://127.0.0.1:9999/stream/1002',
        t2,
        expect.objectContaining({ durationMs: getManualTransitionMs(8), mode: 'manual' })
      );

      // 实时尾奏静音监测触发早切：预载就绪后由 onTailMonitor 触发 tail-fade 过渡
      crossfadeSpy.mockClear();
      preloadSpy.mockClear();
      useUiStore.getState().updateSettings({ smartTransitionDuration: 0 });
      capturedCallbacks!.onTimeUpdate(188_000, 200_000);
      await vi.waitFor(() => {
        expect(preloadSpy).toHaveBeenCalledWith('http://127.0.0.1:9999/stream/1001');
      });
      const isReadySpy = vi.spyOn(audioEngine, 'isPreloadReady').mockReturnValue(true);
      try {
        capturedCallbacks!.onTailMonitor?.({
          currentTimeMs: 191_000,
          durationMs: 200_000,
          remainingMs: 9_000,
          smoothedRmsDb: -54,
          quietStreakMs: 420,
          silenceStreakMs: 360
        });
        await vi.waitFor(() => {
          expect(crossfadeSpy).toHaveBeenCalledWith(
            'http://127.0.0.1:9999/stream/1001',
            t1,
            expect.objectContaining({ mode: 'tail-fade', usePreloaded: true })
          );
        });
      } finally {
        isReadySpy.mockRestore();
      }

      // 关闭智能过渡开关后：清理预载，手动切歌和临近结尾均不再触发 crossfadeTo
      crossfadeSpy.mockClear();
      preloadSpy.mockClear();
      useUiStore.getState().updateSettings({ smartTransition: false });
      expect(clearPreloadSpy).toHaveBeenCalled();

      await usePlayerStore.getState().nextTrack();
      expect(crossfadeSpy).not.toHaveBeenCalled();
      expect(prepareSpy).toHaveBeenCalled();

      capturedCallbacks!.onTimeUpdate(197_000, 200_000);
      expect(preloadSpy).not.toHaveBeenCalled();
      expect(crossfadeSpy).not.toHaveBeenCalled();
    } finally {
      initSpy.mockRestore();
      prepareSpy.mockRestore();
      loadSpy.mockRestore();
      preloadSpy.mockRestore();
      clearPreloadSpy.mockRestore();
      crossfadeSpy.mockRestore();
      holdSpy.mockRestore();
    }
  });

  it('手动切歌时歌词慢响应不阻塞音频流起播与平滑过渡', async () => {
    const t1 = makeTrack('netease:2001', 200_000);
    const t2 = makeTrack('netease:2002', 200_000);
    let resolveLyrics!: (res: { ok: true; data: LyricLine[] }) => void;
    const slowLyrics = new Promise<{ ok: true; data: LyricLine[] }>((resolve) => {
      resolveLyrics = resolve;
    });
    const mockApi = createMockAPI({
      getTrackLyrics: vi.fn((_p, id) => (id === '2002' ? slowLyrics : Promise.resolve({ ok: true, data: [] })))
    });
    vi.stubGlobal('window', { qianliAPI: mockApi });

    let capturedCallbacks: Parameters<typeof audioEngine.init>[0] | null = null;
    const initSpy = vi.spyOn(audioEngine, 'init').mockImplementation((cbs) => {
      capturedCallbacks = cbs;
    });
    const loadSpy = vi.spyOn(audioEngine, 'loadAndPlay').mockImplementation(async () => {
      capturedCallbacks?.onPlayingChange(true);
    });
    const holdSpy = vi.spyOn(audioEngine, 'holdForCrossfade').mockReturnValue(true);
    const crossfadeSpy = vi.spyOn(audioEngine, 'crossfadeTo').mockImplementation(async () => {});

    try {
      await usePlayerStore.getState().init();
      useUiStore.getState().updateSettings({ smartTransition: true });
      holdSpy.mockReturnValueOnce(false);
      await usePlayerStore.getState().playTrack(t1, [t1, t2]);

      // 歌词仍在等待时，智能过渡已开始预载音频。
      const preload = vi.spyOn(audioEngine, 'preloadUrl').mockImplementation(() => {});
      try {
        capturedCallbacks!.onTimeUpdate(190_000, 200_000);
        await vi.waitFor(() => expect(preload).toHaveBeenCalledWith('http://127.0.0.1:9999/stream/2002'));
      } finally {
        preload.mockRestore();
      }

      // 手动切歌至 t2：即使 t2 歌词尚未返回，音频过渡已立刻执行且歌词状态为 loading
      await usePlayerStore.getState().nextTrack();
      expect(crossfadeSpy).toHaveBeenCalledWith(
        'http://127.0.0.1:9999/stream/2002',
        t2,
        expect.objectContaining({ mode: 'manual' })
      );
      expect(usePlayerStore.getState().lyrics).toEqual([]);
      expect(usePlayerStore.getState().lyricsStatus).toBe('loading');
      expect(usePlayerStore.getState().lyricsTrackUid).toBe(t2.uid);

      // 随后歌词返回自动回填并转为 ready
      resolveLyrics({ ok: true, data: [{ timeMs: 1000, text: '异步回填歌词' }] });
      await vi.waitFor(() => {
        expect(usePlayerStore.getState().lyricsStatus).toBe('ready');
        expect(usePlayerStore.getState().lyrics).toMatchObject([{ timeMs: 1000, text: '异步回填歌词' }]);
        expect(usePlayerStore.getState().lyrics[0].words?.map(w => w.text).join('')).toBe('异步回填歌词');
      });
    } finally {
      initSpy.mockRestore();
      loadSpy.mockRestore();
      holdSpy.mockRestore();
      crossfadeSpy.mockRestore();
    }
  });
});
