import { create } from 'zustand';
import {
  getAudioQualityMeta,
  getNextCompatibleFallbackQuality,
  parseAudioQuality
} from '@shared/audio-quality';
import { DEFAULT_APP_SETTINGS, sanitizeAppSettings } from '@shared/settings';
import type {
  AudioQuality,
  LyricLine,
  PersistedPlayerState,
  PlayMode,
  ProviderId,
  UnifiedTrack
} from '@shared/types';
import { audioEngine, type TailMonitorSnapshot } from '@renderer/audio/audio-engine';
import { extractAmbientColors } from '@renderer/audio/cover-palette';
import {
  MIN_TRACK_DURATION_FOR_AUTO_MS,
  evaluateTailQuietTrigger,
  getManualTransitionMs,
  getPreloadLeadMs,
  planAutoTransition,
  type TransitionMode
} from '@renderer/audio/smart-transition';
import type { StreamResolution } from '@shared/types';
import {
  buildShuffledOrder,
  computeNextIndex,
  enqueueTrack,
  insertTrackNext,
  recordPlaybackFailure,
  reorderQueue,
  slicePersistedQueue,
  type NextIndexReason
} from './queue-logic';
import { useAuthStore } from './auth-store';
import { useLibraryStore } from './library-store';
import { useUiStore } from './ui-store';

interface PlayerStore {
  queue: UnifiedTrack[];
  currentIndex: number;
  isFmQueue: boolean;
  isPlaying: boolean;
  isLoadingStream: boolean;
  isTransitioning: boolean;
  hasLoadedCurrentTrack: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  lastNonZeroVolume: number;
  playMode: PlayMode;
  audioQuality: AudioQuality;
  resolvedQuality: AudioQuality | null;
  currentBitrate: number | null;
  isPreviewOnly: boolean;
  previewStartMs: number;
  previewEndMs: number;
  lyrics: LyricLine[];
  lyricOffsetMs: number;
  consecutiveFailures: number;
  shuffleOrder: number[];
  playHistory: string[];
  sleepTimerEndAt: number | null;
  sleepTimerDurationMin: number | null;

  init(): Promise<void>;
  playTrack(
    track: UnifiedTrack,
    replaceQueue?: UnifiedTrack[],
    options?: { isFmQueue?: boolean; skipFmReplenish?: boolean }
  ): Promise<void>;
  playIndex(index: number): Promise<void>;
  addToQueue(track: UnifiedTrack): void;
  appendFmTracks(tracks: UnifiedTrack[]): number;
  setFmQueueMode(active: boolean): void;
  playNextInQueue(track: UnifiedTrack): void;
  reorderQueueItem(fromIndex: number, toIndex: number): void;
  removeFromQueue(uid: string, options?: { preserveFmQueue?: boolean }): void;
  clearQueue(provider?: ProviderId): void;
  togglePlay(): void;
  nextTrack(): Promise<void>;
  prevTrack(): Promise<void>;
  seek(timeMs: number): void;
  adjustLyricOffset(deltaMs: number): void;
  resetLyricOffset(): void;
  setVolume(volume: number): void;
  setAudioQuality(quality: AudioQuality): Promise<void>;
  cyclePlayMode(): void;
  setSleepTimer(minutes: number | null): void;
  flushPersist(): void;
}

const DEFAULT_VOLUME = 0.72;
const MAX_PLAY_HISTORY = 100;
const MIN_LYRIC_OFFSET_MS = -5000;
const MAX_LYRIC_OFFSET_MS = 5000;

interface PreloadedNextTrack {
  forSeq: number;
  forTrackUid: string;
  targetIndex: number;
  track: UnifiedTrack;
  quality: AudioQuality;
  stream: StreamResolution;
  lyrics: LyricLine[];
  nextShuffleOrder?: number[];
}

function isValidShuffleOrder(order: number[], length: number): boolean {
  if (order.length !== length) return false;
  const seen = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const v = order[i];
    if (!Number.isInteger(v) || v < 0 || v >= length || seen[v] === 1) {
      return false;
    }
    seen[v] = 1;
  }
  return true;
}

function pushPlayHistory(history: string[], uid: string | null | undefined): string[] {
  if (!uid) return history;
  if (history[history.length - 1] === uid) return history;
  const next = [...history, uid];
  return next.length > MAX_PLAY_HISTORY ? next.slice(next.length - MAX_PLAY_HISTORY) : next;
}

function remapShuffleOrder(
  prevQueue: UnifiedTrack[],
  prevOrder: number[],
  nextQueue: UnifiedTrack[],
  nextCurrentIndex: number
): number[] {
  if (nextQueue.length === 0) return [];
  if (nextQueue.length === 1) return [0];
  if (!isValidShuffleOrder(prevOrder, prevQueue.length)) {
    return buildShuffledOrder(nextQueue.length, nextCurrentIndex);
  }
  const uidToNextIdx = new Map<string, number>();
  for (let i = 0; i < nextQueue.length; i++) {
    uidToNextIdx.set(nextQueue[i].uid, i);
  }
  const seen = new Set<number>();
  const remapped: number[] = [];
  for (const oldIdx of prevOrder) {
    const uid = prevQueue[oldIdx]?.uid;
    if (!uid) continue;
    const newIdx = uidToNextIdx.get(uid);
    if (newIdx !== undefined && !seen.has(newIdx)) {
      seen.add(newIdx);
      remapped.push(newIdx);
    }
  }
  for (let i = 0; i < nextQueue.length; i++) {
    if (!seen.has(i)) {
      seen.add(i);
      remapped.push(i);
    }
  }
  return remapped;
}

function resolveForwardIndex(
  state: Pick<PlayerStore, 'queue' | 'currentIndex' | 'playMode' | 'shuffleOrder'>,
  reason: NextIndexReason
): { nextIndex: number; nextShuffleOrder: number[] } {
  const { queue, currentIndex, playMode, shuffleOrder } = state;
  if (queue.length === 0) {
    return { nextIndex: -1, nextShuffleOrder: [] };
  }
  if (playMode !== 'shuffle') {
    return {
      nextIndex: computeNextIndex(currentIndex, queue.length, playMode, 1, Math.random, reason),
      nextShuffleOrder: shuffleOrder
    };
  }
  if (queue.length === 1) {
    return { nextIndex: 0, nextShuffleOrder: [0] };
  }

  const order = isValidShuffleOrder(shuffleOrder, queue.length)
    ? shuffleOrder
    : buildShuffledOrder(queue.length, currentIndex);

  if (currentIndex < 0 || currentIndex >= queue.length) {
    return { nextIndex: order[0], nextShuffleOrder: order };
  }
  const pos = order.indexOf(currentIndex);
  if (pos >= 0 && pos < order.length - 1) {
    return { nextIndex: order[pos + 1], nextShuffleOrder: order };
  }

  // 当前洗牌轮次播完后重新洗牌，并避免新一轮首曲与刚结束的曲目连续重复
  const freshOrder = buildShuffledOrder(queue.length, -1);
  if (freshOrder.length > 1 && freshOrder[0] === currentIndex) {
    const swapIdx = freshOrder.length - 1;
    [freshOrder[0], freshOrder[swapIdx]] = [freshOrder[swapIdx], freshOrder[0]];
  }
  return { nextIndex: freshOrder[0], nextShuffleOrder: freshOrder };
}

let requestSeq = 0;
let activeStreamQuality: AudioQuality | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let unsubTheme: (() => void) | null = null;
let ambientAbortController: AbortController | null = null;
let pendingRestoreSeekMs = 0;
let lastProgressPersistAt = 0;
let preloadedNext: PreloadedNextTrack | null = null;
let preloadInFlightKey: string | null = null;
let preloadGeneration = 0;
let autoTransitionTriggeredForSeq = -1;
let loadedTrackUid: string | null = null;
let recordedRecentForSeq = -1;
let scrobbledForSeq = -1;
let scrobbleTrackSeq = -1;
let scrobbleAccumulatedMs = 0;
let scrobbleLastTimeMs: number | null = null;
let sleepTimerHandle: ReturnType<typeof setTimeout> | null = null;

function clearSleepTimerHandle() {
  if (sleepTimerHandle) {
    clearTimeout(sleepTimerHandle);
    sleepTimerHandle = null;
  }
}

function syncAudioEngineSettings(settings: typeof DEFAULT_APP_SETTINGS) {
  audioEngine.setFadeEnabled(settings.audioFade);
  audioEngine.setSmartTransitionEnabled(settings.smartTransition);
  audioEngine.setEq(settings.eqEnabled, settings.eqBands);
  audioEngine.setLoudnessNormalization(settings.loudnessNormalization);
  audioEngine.setPlaybackRate(settings.playbackRate);
  void audioEngine.setOutputDevice(settings.audioOutputDeviceId);
}

function resetScrobbleCounter(seq: number) {
  scrobbleTrackSeq = seq;
  scrobbleAccumulatedMs = 0;
  scrobbleLastTimeMs = null;
}

function reportScrobbleOnce(seq: number, track: UnifiedTrack | null | undefined, timeSec: number) {
  if (!track || !track.id || track.provider !== 'netease' || scrobbledForSeq === seq) return;
  if (typeof window === 'undefined' || !window.qianliAPI?.scrobbleTrack) return;
  scrobbledForSeq = seq;
  const activePlaylistId = useLibraryStore.getState().activePlaylist?.id;
  const sourceId =
    activePlaylistId && /^\d{1,24}$/.test(activePlaylistId)
      ? activePlaylistId
      : track.albumId && /^\d{1,24}$/.test(track.albumId)
        ? track.albumId
        : '0';
  const safeTime = Math.max(1, Math.floor(Number.isFinite(timeSec) ? timeSec : 1));
  void window.qianliAPI.scrobbleTrack(track.id, sourceId, safeTime).catch(() => {});
}

function invalidatePreload() {
  preloadGeneration++;
  preloadedNext = null;
  preloadInFlightKey = null;
  audioEngine.clearPreload();
}

function getRemainingInQueueRound(
  state: Pick<PlayerStore, 'queue' | 'currentIndex' | 'playMode' | 'shuffleOrder'>
): number {
  if (state.queue.length === 0 || state.currentIndex < 0) return 0;
  if (state.playMode === 'shuffle' && isValidShuffleOrder(state.shuffleOrder, state.queue.length)) {
    const pos = state.shuffleOrder.indexOf(state.currentIndex);
    if (pos >= 0) {
      return state.shuffleOrder.length - 1 - pos;
    }
  }
  return Math.max(0, state.queue.length - 1 - state.currentIndex);
}

function isAtEndOfQueueRound(
  state: Pick<PlayerStore, 'queue' | 'currentIndex' | 'playMode' | 'shuffleOrder'>
): boolean {
  return state.queue.length > 0 && state.currentIndex >= 0 && getRemainingInQueueRound(state) === 0;
}

function buildPersistedState(): PersistedPlayerState {
  const state = usePlayerStore.getState();
  const ui = useUiStore.getState();
  const sliced = slicePersistedQueue(state.queue, state.currentIndex);
  const effectiveTimeMs = state.currentTimeMs > 0 ? state.currentTimeMs : pendingRestoreSeekMs;
  const resumeTimeMs =
    ui.settings.rememberProgress && state.currentIndex >= 0 && effectiveTimeMs > 0
      ? Math.floor(effectiveTimeMs)
      : undefined;

  return {
    queue: sliced.queue,
    currentIndex: sliced.currentIndex,
    playMode: state.playMode,
    volume: state.volume,
    theme: ui.theme,
    audioQuality: state.audioQuality,
    ...(resumeTimeMs !== undefined ? { resumeTimeMs } : {}),
    settings: ui.settings
  };
}

function schedulePersist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (typeof window === 'undefined') return;
    void window.qianliAPI?.saveState(buildPersistedState());
  }, 500);
}

function abortAmbientExtraction() {
  if (ambientAbortController) {
    ambientAbortController.abort();
    ambientAbortController = null;
  }
}

export const usePlayerStore = create<PlayerStore>((set, get) => {
  function maybeReplenishFmQueue() {
    const state = get();
    if (!state.isFmQueue || state.queue.length === 0 || state.currentIndex < 0) return;
    if (useAuthStore.getState().statuses.netease.expired) return;
    if (getRemainingInQueueRound(state) <= 2) {
      void useLibraryStore.getState().fetchPersonalFm(true);
    }
  }

  async function advanceAfterEnded(): Promise<void> {
    let curState = get();
    if (
      curState.isFmQueue &&
      curState.playMode !== 'repeat-one' &&
      isAtEndOfQueueRound(curState) &&
      !useAuthStore.getState().statuses.netease.expired
    ) {
      const capturedSeq = requestSeq;
      await useLibraryStore.getState().fetchPersonalFm(true);
      if (capturedSeq !== requestSeq) return;
      curState = get();
    }
    const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(curState, 'ended');
    if (nextIdx >= 0) {
      await playIndexInternal(nextIdx, {
        resetFailures: true,
        disableTransition: true,
        nextShuffleOrder
      });
    }
  }

  function startAmbientExtraction(coverUrl: string, mySeq: number) {
    abortAmbientExtraction();
    const colorController = new AbortController();
    ambientAbortController = colorController;
    const extractFn = extractAmbientColors as (
      coverUrl: string,
      signal?: AbortSignal
    ) => Promise<[string, string]>;
    void extractFn(coverUrl, colorController.signal)
      .then((colors) => {
        if (mySeq === requestSeq && !colorController.signal.aborted) {
          useUiStore.getState().setAmbientColors(colors);
        }
      })
      .catch(() => {});
  }

  async function executePreloadedAutoTransition(
    preloaded: PreloadedNextTrack,
    crossfadeMs: number,
    mode: TransitionMode = 'auto'
  ): Promise<void> {
    const prevState = get();
    const outgoingTrack =
      prevState.currentIndex >= 0 ? prevState.queue[prevState.currentIndex] : null;
    if (outgoingTrack && scrobbledForSeq !== requestSeq) {
      reportScrobbleOnce(
        requestSeq,
        outgoingTrack,
        Math.max(1, Math.floor((prevState.currentTimeMs || outgoingTrack.durationMs) / 1000))
      );
    }
    const mySeq = ++requestSeq;
    resetScrobbleCounter(mySeq);
    pendingRestoreSeekMs = 0;
    loadedTrackUid = preloaded.track.uid;
    const isPreviewOnly = Boolean(preloaded.stream.isPreviewOnly);
    const previewStartMs = isPreviewOnly ? (preloaded.stream.previewStartMs ?? 0) : 0;
    const previewEndMs = isPreviewOnly ? (preloaded.stream.previewEndMs ?? 0) : 0;
    activeStreamQuality = preloaded.stream.quality ?? preloaded.quality;
    const outgoingUid = outgoingTrack?.uid ?? null;
    const nextHistory =
      outgoingUid && outgoingUid !== preloaded.track.uid
        ? pushPlayHistory(prevState.playHistory, outgoingUid)
        : prevState.playHistory;

    set({
      currentIndex: preloaded.targetIndex,
      currentTimeMs: 0,
      durationMs: preloaded.track.durationMs,
      isLoadingStream: false,
      hasLoadedCurrentTrack: true,
      resolvedQuality: preloaded.stream.quality ?? null,
      currentBitrate: preloaded.stream.bitrate ?? null,
      isPreviewOnly,
      previewStartMs,
      previewEndMs,
      lyrics: preloaded.lyrics,
      lyricOffsetMs: 0,
      consecutiveFailures: 0,
      playHistory: nextHistory,
      ...(preloaded.nextShuffleOrder ? { shuffleOrder: preloaded.nextShuffleOrder } : {})
    });
    schedulePersist();
    startAmbientExtraction(preloaded.track.coverUrl, mySeq);
    maybeReplenishFmQueue();

    if (isPreviewOnly) {
      useUiStore.getState().showToast('当前曲目仅支持 30 秒试听');
    }

    try {
      await audioEngine.crossfadeTo(preloaded.stream.streamUrl, preloaded.track, {
        durationMs: crossfadeMs,
        usePreloaded: true,
        mode
      });
    } catch (err) {
      if (mySeq !== requestSeq) return;
      set({ isPlaying: false, isTransitioning: false });
      if (err instanceof Error && err.name === 'NotAllowedError') {
        useUiStore.getState().showToast('自动播放受限，请点击播放继续');
      }
    }
  }

  function maybeHandleSmartAutoTransition(
    currentTimeMs: number,
    durMs: number,
    tailSnapshot?: TailMonitorSnapshot
  ) {
    const uiSettings = useUiStore.getState().settings;
    if (!uiSettings.smartTransition) return;
    const state = get();
    if (!state.isPlaying || !state.hasLoadedCurrentTrack || state.isLoadingStream) return;
    if (autoTransitionTriggeredForSeq === requestSeq) return;
    if (!Number.isFinite(durMs) || durMs < MIN_TRACK_DURATION_FOR_AUTO_MS) return;

    const currentTrack = state.queue[state.currentIndex];
    if (!currentTrack) return;

    const preferredDurationSec = uiSettings.smartTransitionDuration;
    const preloadLeadMs = getPreloadLeadMs(preferredDurationSec);
    const remainingMs = durMs - currentTimeMs;
    if (!Number.isFinite(remainingMs) || remainingMs <= 0 || remainingMs > preloadLeadMs) {
      return;
    }

    const now = Date.now();
    if (
      preloadedNext &&
      preloadedNext.forSeq === requestSeq &&
      preloadedNext.forTrackUid === currentTrack.uid &&
      preloadedNext.quality === state.audioQuality &&
      state.queue[preloadedNext.targetIndex]?.uid === preloadedNext.track.uid &&
      preloadedNext.stream.expiresAt > now + 5_000
    ) {
      const plan = planAutoTransition({
        currentDurationMs: durMs,
        nextDurationMs: preloadedNext.track.durationMs,
        currentLyrics: state.lyrics,
        nextLyrics: preloadedNext.lyrics,
        currentIsPreview: state.isPreviewOnly,
        nextIsPreview: preloadedNext.stream.isPreviewOnly,
        isSameTrack: preloadedNext.targetIndex === state.currentIndex,
        preferredDurationSec
      });
      if (!plan.enabled) return;

      if (remainingMs <= plan.triggerRemainingMs && remainingMs > 200) {
        autoTransitionTriggeredForSeq = requestSeq;
        const target = preloadedNext;
        preloadedNext = null;
        preloadInFlightKey = null;
        void executePreloadedAutoTransition(target, plan.crossfadeMs, 'auto');
        return;
      }

      // 实时尾奏响度检测：曲目已自然渐弱或进入尾段静音空拍时提前衔接，避免冷场断层
      if (tailSnapshot && tailSnapshot.smoothedRmsDb !== null) {
        const tailDecision = evaluateTailQuietTrigger({
          remainingMs,
          currentTimeMs,
          durationMs: durMs,
          smoothedRmsDb: tailSnapshot.smoothedRmsDb,
          quietStreakMs: tailSnapshot.quietStreakMs,
          silenceStreakMs: tailSnapshot.silenceStreakMs,
          currentLyrics: state.lyrics,
          preferredDurationSec,
          planCrossfadeMs: plan.crossfadeMs
        });
        if (
          tailDecision.shouldTriggerEarly &&
          (audioEngine.isPreloadReady(preloadedNext.stream.streamUrl) || remainingMs <= 3_500)
        ) {
          autoTransitionTriggeredForSeq = requestSeq;
          const target = preloadedNext;
          preloadedNext = null;
          preloadInFlightKey = null;
          void executePreloadedAutoTransition(target, tailDecision.crossfadeMs, tailDecision.mode);
        }
      }
      return;
    }

    const capturedSeq = requestSeq;
    const capturedQuality = state.audioQuality;
    const inFlightKey = `${capturedSeq}:${capturedQuality}`;
    if (preloadInFlightKey === inFlightKey) return;

    const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(state, 'ended');
    if (
      state.playMode === 'shuffle' &&
      !isValidShuffleOrder(state.shuffleOrder, state.queue.length) &&
      nextShuffleOrder.length === state.queue.length
    ) {
      set({ shuffleOrder: nextShuffleOrder });
    }
    if (nextIdx < 0 || nextIdx === state.currentIndex) return;
    const nextTrack = state.queue[nextIdx];
    if (!nextTrack) return;

    const capturedShuffleOrder =
      state.playMode === 'shuffle' && nextShuffleOrder !== state.shuffleOrder
        ? nextShuffleOrder
        : undefined;
    const capturedPreloadGen = preloadGeneration;
    preloadInFlightKey = inFlightKey;

    void Promise.all([
      window.qianliAPI.getTrackStream(nextTrack.provider, nextTrack.id, capturedQuality),
      window.qianliAPI
        .getTrackLyrics(nextTrack.provider, nextTrack.id)
        .catch(() => ({ ok: false as const, data: undefined }))
    ])
      .then(([streamRes, lyricsRes]) => {
        if (capturedSeq !== requestSeq || capturedPreloadGen !== preloadGeneration) return;
        if (!useUiStore.getState().settings.smartTransition) return;
        if (!streamRes.ok || !streamRes.data) return;
        if (streamRes.data.isPreviewOnly && useUiStore.getState().settings.skipPreviewTracks) {
          return;
        }
        const latestState = get();
        if (latestState.queue[nextIdx]?.uid !== nextTrack.uid) return;
        if (latestState.audioQuality !== capturedQuality) return;

        preloadedNext = {
          forSeq: capturedSeq,
          forTrackUid: currentTrack.uid,
          targetIndex: nextIdx,
          track: nextTrack,
          quality: capturedQuality,
          stream: streamRes.data,
          lyrics: lyricsRes.ok && lyricsRes.data ? lyricsRes.data : [],
          nextShuffleOrder: capturedShuffleOrder
        };
        audioEngine.preloadUrl(streamRes.data.streamUrl);
      })
      .catch(() => {});
  }

  async function playIndexInternal(
    index: number,
    options: {
      resetFailures: boolean;
      startTimeMs?: number;
      skippedPreviews?: number;
      disableTransition?: boolean;
      recordHistory?: boolean;
      fromTrackUid?: string | null;
      nextShuffleOrder?: number[];
      skipFmReplenish?: boolean;
    }
  ): Promise<void> {
    const prevState = get();
    const queue = prevState.queue;
    const track = queue[index];
    if (!track) return;

    const outgoingUid =
      options.fromTrackUid !== undefined
        ? options.fromTrackUid
        : prevState.currentIndex >= 0
          ? (queue[prevState.currentIndex]?.uid ?? null)
          : null;
    const nextHistory =
      options.recordHistory !== false && outgoingUid && outgoingUid !== track.uid
        ? pushPlayHistory(prevState.playHistory, outgoingUid)
        : prevState.playHistory;

    const requestedQuality = prevState.audioQuality;
    const cachedPreload =
      preloadedNext &&
      preloadedNext.targetIndex === index &&
      preloadedNext.track.uid === track.uid &&
      preloadedNext.quality === requestedQuality &&
      preloadedNext.stream.expiresAt > Date.now() + 5_000
        ? preloadedNext
        : null;

    preloadedNext = null;
    preloadInFlightKey = null;

    const mySeq = ++requestSeq;
    resetScrobbleCounter(mySeq);
    pendingRestoreSeekMs = 0;

    const isSameTrackSwitch = loadedTrackUid !== null && loadedTrackUid === track.uid;
    const wantCrossfade =
      useUiStore.getState().settings.smartTransition &&
      !options.disableTransition &&
      !isSameTrackSwitch &&
      !(options.startTimeMs && options.startTimeMs > 0);
    const heldForCrossfade = wantCrossfade
      ? audioEngine.holdForCrossfade(cachedPreload?.stream.streamUrl)
      : false;
    if (!heldForCrossfade) {
      audioEngine.prepareLoad();
    }
    loadedTrackUid = track.uid;

    set({
      currentIndex: index,
      currentTimeMs: options.startTimeMs && options.startTimeMs > 0 ? options.startTimeMs : 0,
      durationMs: track.durationMs,
      isLoadingStream: !cachedPreload,
      hasLoadedCurrentTrack: false,
      resolvedQuality: null,
      currentBitrate: null,
      isPreviewOnly: Boolean(track.isPreviewOnly),
      previewStartMs: 0,
      previewEndMs: 0,
      lyrics: cachedPreload ? cachedPreload.lyrics : [],
      lyricOffsetMs: 0,
      playHistory: nextHistory,
      ...(options.nextShuffleOrder ? { shuffleOrder: options.nextShuffleOrder } : {}),
      ...(options.resetFailures ? { consecutiveFailures: 0 } : {})
    });
    schedulePersist();
    startAmbientExtraction(track.coverUrl, mySeq);
    if (!options.skipFmReplenish) {
      maybeReplenishFmQueue();
    }

    activeStreamQuality = requestedQuality;

    let streamRes: Awaited<ReturnType<typeof window.qianliAPI.getTrackStream>>;
    if (cachedPreload) {
      streamRes = { ok: true, data: cachedPreload.stream };
    } else {
      // 歌词异步并发加载，绝不阻塞音频流首帧起播与切歌过渡衔接
      void window.qianliAPI
        .getTrackLyrics(track.provider, track.id)
        .then((lyricsRes) => {
          if (mySeq === requestSeq && lyricsRes.ok && lyricsRes.data) {
            set({ lyrics: lyricsRes.data });
          }
        })
        .catch(() => {});

      try {
        streamRes = await window.qianliAPI.getTrackStream(track.provider, track.id, requestedQuality);
      } catch {
        if (mySeq !== requestSeq) return;
        streamRes = { ok: false, error: { code: 'NETWORK_ERROR', message: '获取音源请求失败' } };
      }
    }

    if (mySeq !== requestSeq) return;

    if (!streamRes.ok || !streamRes.data) {
      if (heldForCrossfade) {
        audioEngine.stopOutgoing(200);
      }
      const errCode = streamRes.error?.code;
      const errMsg = streamRes.error?.message ?? '暂无可用音源';

      // 登录失效或风控限流时立即停止，不自动跳歌放大风控
      if (errCode === 'AUTH_EXPIRED' || errCode === 'RATE_LIMITED') {
        set({
          isLoadingStream: false,
          isPlaying: false,
          isTransitioning: false,
          hasLoadedCurrentTrack: false
        });
        useUiStore.getState().showToast(
          errCode === 'AUTH_EXPIRED'
            ? errMsg || '网易云登录状态已失效，请重新登录'
            : errMsg || '网易云接口触发风控或限流，请稍后再试'
        );
        return;
      }

      const { nextCount, shouldTripCircuit } = recordPlaybackFailure(get().consecutiveFailures);
      set({
        consecutiveFailures: nextCount,
        isLoadingStream: false,
        isPlaying: false,
        isTransitioning: false,
        hasLoadedCurrentTrack: false
      });

      const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(get(), 'error');
      if (shouldTripCircuit || get().queue.length <= 1 || nextIdx < 0) {
        useUiStore.getState().showToast(`${track.title}：${errMsg}`);
        return;
      }
      useUiStore.getState().showToast(`${track.title} 不可播，自动跳下一首`);
      await playIndexInternal(nextIdx, {
        resetFailures: false,
        disableTransition: true,
        recordHistory: false,
        nextShuffleOrder
      });
      return;
    }

    const isPreviewOnly = Boolean(streamRes.data.isPreviewOnly);
    const previewStartMs = isPreviewOnly ? (streamRes.data.previewStartMs ?? 0) : 0;
    const previewEndMs = isPreviewOnly ? (streamRes.data.previewEndMs ?? 0) : 0;

    if (isPreviewOnly && useUiStore.getState().settings.skipPreviewTracks) {
      const skipped = (options.skippedPreviews ?? 0) + 1;
      const maxSkips = Math.min(get().queue.length, 10);
      const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(get(), 'error');
      if (get().queue.length <= 1 || nextIdx < 0 || skipped >= maxSkips) {
        if (heldForCrossfade) {
          audioEngine.stopOutgoing(200);
        }
        set({
          isLoadingStream: false,
          isPlaying: false,
          isTransitioning: false,
          hasLoadedCurrentTrack: false,
          isPreviewOnly: true,
          previewStartMs,
          previewEndMs
        });
        useUiStore.getState().showToast('队列中无可播放的完整曲目，已暂停');
        return;
      }
      useUiStore.getState().showToast(`已自动跳过试听曲目 · ${track.title}`);
      await playIndexInternal(nextIdx, {
        resetFailures: false,
        skippedPreviews: skipped,
        disableTransition: true,
        recordHistory: false,
        nextShuffleOrder
      });
      return;
    }

    activeStreamQuality = streamRes.data.quality ?? requestedQuality;
    set({
      isPreviewOnly,
      previewStartMs,
      previewEndMs,
      resolvedQuality: streamRes.data.quality ?? null,
      currentBitrate: streamRes.data.bitrate ?? null,
      isLoadingStream: false,
      hasLoadedCurrentTrack: true
    });

    if (isPreviewOnly) {
      useUiStore.getState().showToast('当前曲目仅支持 30 秒试听');
    }

    try {
      if (heldForCrossfade) {
        const manualMs = getManualTransitionMs(useUiStore.getState().settings.smartTransitionDuration);
        await audioEngine.crossfadeTo(streamRes.data.streamUrl, track, {
          durationMs: manualMs,
          usePreloaded: Boolean(cachedPreload),
          mode: 'manual'
        });
      } else {
        await audioEngine.loadAndPlay(
          streamRes.data.streamUrl,
          track,
          options.startTimeMs && options.startTimeMs > 0
            ? { startTimeMs: options.startTimeMs }
            : undefined
        );
      }
    } catch (err) {
      if (mySeq !== requestSeq) return;
      set({ isPlaying: false, isTransitioning: false });
      if (err instanceof Error && err.name === 'NotAllowedError') {
        useUiStore.getState().showToast('自动播放受限，请点击播放继续');
      }
    }
  }

  async function handleTrackFailure(reason: string): Promise<void> {
    const { nextCount, shouldTripCircuit } = recordPlaybackFailure(get().consecutiveFailures);
    set({
      consecutiveFailures: nextCount,
      isLoadingStream: false,
      isPlaying: false,
      hasLoadedCurrentTrack: false
    });
    const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(get(), 'error');
    if (shouldTripCircuit || get().queue.length <= 1 || nextIdx < 0) {
      const suffix = nextIdx < 0 && get().playMode === 'repeat-one' ? '（单曲循环已暂停）' : '（连续失败已暂停）';
      useUiStore.getState().showToast(`${reason}${suffix}`);
      return;
    }
    useUiStore.getState().showToast(`${reason}，自动切换下一首`);
    await playIndexInternal(nextIdx, {
      resetFailures: false,
      disableTransition: true,
      recordHistory: false,
      nextShuffleOrder
    });
  }

  return {
    queue: [],
    currentIndex: -1,
    isFmQueue: false,
    isPlaying: false,
    isLoadingStream: false,
    isTransitioning: false,
    hasLoadedCurrentTrack: false,
    currentTimeMs: 0,
    durationMs: 0,
    volume: DEFAULT_VOLUME,
    lastNonZeroVolume: DEFAULT_VOLUME,
    playMode: 'list',
    audioQuality: 'exhigh',
    resolvedQuality: null,
    currentBitrate: null,
    isPreviewOnly: false,
    previewStartMs: 0,
    previewEndMs: 0,
    lyrics: [],
    lyricOffsetMs: 0,
    consecutiveFailures: 0,
    shuffleOrder: [],
    playHistory: [],
    sleepTimerEndAt: null,
    sleepTimerDurationMin: null,

    async init() {
      audioEngine.init({
        onTimeUpdate: (currentTimeMs, durMs) => {
          set((s) => ({
            currentTimeMs,
            durationMs: durMs > 0 ? durMs : s.durationMs
          }));
          if (get().isPlaying && scrobbleTrackSeq === requestSeq && scrobbledForSeq !== requestSeq) {
            if (scrobbleLastTimeMs !== null) {
              const delta = currentTimeMs - scrobbleLastTimeMs;
              if (delta > 0 && delta <= 2500) {
                scrobbleAccumulatedMs += delta;
              }
            }
            scrobbleLastTimeMs = currentTimeMs;
            if (scrobbleAccumulatedMs >= 30_000) {
              const cur = get().queue[get().currentIndex];
              reportScrobbleOnce(requestSeq, cur, Math.floor(scrobbleAccumulatedMs / 1000));
            }
          }
          if (useUiStore.getState().settings.rememberProgress) {
            const now = Date.now();
            if (now - lastProgressPersistAt >= 15_000) {
              lastProgressPersistAt = now;
              schedulePersist();
            }
          }
          maybeHandleSmartAutoTransition(currentTimeMs, durMs);
        },
        onTailMonitor: (snapshot) => {
          maybeHandleSmartAutoTransition(snapshot.currentTimeMs, snapshot.durationMs, snapshot);
        },
        onEnded: () => {
          const curState = get();
          const curTrack = curState.currentIndex >= 0 ? curState.queue[curState.currentIndex] : null;
          if (curTrack && scrobbledForSeq !== requestSeq) {
            reportScrobbleOnce(
              requestSeq,
              curTrack,
              Math.max(1, Math.floor((curState.currentTimeMs || curTrack.durationMs) / 1000))
            );
          }
          void advanceAfterEnded();
        },
        onPlayingChange: (isPlaying) => {
          set({ isPlaying });
          if (!isPlaying) {
            scrobbleLastTimeMs = null;
          }
          if (!isPlaying && useUiStore.getState().settings.rememberProgress) {
            schedulePersist();
          }
        },
        onPlaybackStarted: () => {
          set({ consecutiveFailures: 0 });
          const curState = get();
          const curTrack = curState.currentIndex >= 0 ? curState.queue[curState.currentIndex] : null;
          if (curTrack && recordedRecentForSeq !== requestSeq) {
            recordedRecentForSeq = requestSeq;
            useLibraryStore.getState().recordLocalRecent(curTrack);
          }
        },
        onTransitionStateChange: (isTransitioning) => {
          set({ isTransitioning });
        },
        onPlayRequest: () => {
          if (!get().isPlaying) {
            get().togglePlay();
          }
        },
        onPauseRequest: () => {
          audioEngine.pause();
        },
        onStreamExpiredRecovery: async (resumeAtSec, ctx) => {
          const expectedSeq = requestSeq;
          const current = get().queue[get().currentIndex];
          if (!current) return null;

          const attempt = ctx?.attempt ?? 1;
          const isDecodeOrUnsupported = Boolean(ctx?.isDecodeOrUnsupported);
          const currentQuality = activeStreamQuality ?? get().resolvedQuality ?? get().audioQuality;
          let targetQuality: AudioQuality = currentQuality;
          let downgraded = false;

          if (current.provider === 'netease') {
            const fallbackQuality = getNextCompatibleFallbackQuality(currentQuality);
            // 首帧解码/格式不支持或二次以上失败时自动降级音质，避免重复拉取不可播编码导致直接跳歌
            if ((isDecodeOrUnsupported && resumeAtSec <= 0) || attempt >= 2) {
              if (fallbackQuality) {
                targetQuality = fallbackQuality;
                downgraded = true;
              } else if (attempt >= 2) {
                return null;
              }
            }
          } else if (attempt >= 2) {
            return null;
          }

          const res = await window.qianliAPI.getTrackStream(current.provider, current.id, targetQuality);
          if (expectedSeq !== requestSeq) return null;
          if (!res.ok || !res.data) return null;

          const nextResolvedQuality = res.data.quality ?? targetQuality;
          const isPreviewOnly = Boolean(res.data.isPreviewOnly);
          activeStreamQuality = nextResolvedQuality;
          set({
            isPreviewOnly,
            previewStartMs: isPreviewOnly ? (res.data.previewStartMs ?? 0) : 0,
            previewEndMs: isPreviewOnly ? (res.data.previewEndMs ?? 0) : 0,
            resolvedQuality: res.data.quality ?? null,
            currentBitrate: res.data.bitrate ?? null
          });
          if (downgraded) {
            const fallbackMeta = getAudioQualityMeta(nextResolvedQuality);
            useUiStore.getState().showToast(`当前曲目已自动兼容为 ${fallbackMeta.label}`);
          }
          return res.data.streamUrl;
        },
        onFatalError: (msg) => {
          void handleTrackFailure(msg);
        },
        onNext: () => void get().nextTrack(),
        onPrev: () => void get().prevTrack()
      });

      let shouldAutoPlay = false;
      let autoPlayIndex = -1;
      let autoPlayStartMs = 0;

      try {
        const loaded = await window.qianliAPI.loadState();
        if (loaded.ok && loaded.data) {
          const saved = loaded.data;
          const fallbackTheme = saved.theme ?? 'dark';
          const restoredSettings = sanitizeAppSettings(saved.settings, fallbackTheme);
          useUiStore.getState().hydrateSettings(restoredSettings, fallbackTheme);
          syncAudioEngineSettings(restoredSettings);

          const savedQueue = Array.isArray(saved.queue)
            ? saved.queue.filter((t) => t && (t.provider === 'netease' || t.provider === 'local'))
            : [];
          const rawIndex =
            typeof saved.currentIndex === 'number' && Number.isFinite(saved.currentIndex)
              ? saved.currentIndex
              : -1;
          const restoredIndex =
            savedQueue.length === 0
              ? -1
              : rawIndex >= 0
                ? Math.min(Math.max(0, Math.floor(rawIndex)), savedQueue.length - 1)
                : -1;
          const restoredVolume =
            typeof saved.volume === 'number' && Number.isFinite(saved.volume)
              ? Math.min(1, Math.max(0, saved.volume))
              : DEFAULT_VOLUME;

          const restoredTrack = restoredIndex >= 0 ? savedQueue[restoredIndex] : null;
          let restoredTimeMs = 0;
          if (
            restoredSettings.rememberProgress &&
            restoredTrack &&
            typeof saved.resumeTimeMs === 'number' &&
            Number.isFinite(saved.resumeTimeMs) &&
            saved.resumeTimeMs > 0
          ) {
            const maxSeek =
              restoredTrack.durationMs > 1500
                ? restoredTrack.durationMs - 1000
                : restoredTrack.durationMs;
            restoredTimeMs =
              maxSeek > 0 ? Math.min(Math.floor(saved.resumeTimeMs), maxSeek) : Math.floor(saved.resumeTimeMs);
          }
          pendingRestoreSeekMs = restoredTimeMs;

          const restoredPlayMode: PlayMode = saved.playMode ?? 'list';
          set({
            queue: savedQueue,
            currentIndex: restoredIndex,
            playMode: restoredPlayMode,
            shuffleOrder:
              restoredPlayMode === 'shuffle'
                ? buildShuffledOrder(savedQueue.length, restoredIndex)
                : [],
            playHistory: [],
            audioQuality: parseAudioQuality(saved.audioQuality) ?? 'exhigh',
            volume: restoredVolume,
            lastNonZeroVolume: restoredVolume > 0 ? restoredVolume : DEFAULT_VOLUME,
            currentTimeMs: restoredTimeMs,
            durationMs: restoredTrack?.durationMs ?? 0,
            hasLoadedCurrentTrack: false,
            previewStartMs: 0,
            previewEndMs: 0,
            lyricOffsetMs: 0
          });
          audioEngine.setVolume(restoredVolume);

          if (restoredSettings.autoPlayOnStartup && restoredIndex >= 0) {
            shouldAutoPlay = true;
            autoPlayIndex = restoredIndex;
            autoPlayStartMs = restoredTimeMs;
          }
        } else {
          syncAudioEngineSettings(DEFAULT_APP_SETTINGS);
          audioEngine.setVolume(get().volume);
        }
      } catch {
        syncAudioEngineSettings(DEFAULT_APP_SETTINGS);
        audioEngine.setVolume(get().volume);
      }

      // 主题与设置变更后同步淡入淡出、智能过渡、音效工具及防抖持久化，保持 ui-store 与 player-store 解耦
      unsubTheme?.();
      unsubTheme = useUiStore.subscribe((state, prevState) => {
        if (state.settings.audioFade !== prevState.settings.audioFade) {
          audioEngine.setFadeEnabled(state.settings.audioFade);
        }
        if (state.settings.smartTransition !== prevState.settings.smartTransition) {
          audioEngine.setSmartTransitionEnabled(state.settings.smartTransition);
          if (!state.settings.smartTransition) {
            invalidatePreload();
            set({ isTransitioning: false });
          }
        }
        if (
          state.settings.eqEnabled !== prevState.settings.eqEnabled ||
          state.settings.eqBands !== prevState.settings.eqBands
        ) {
          audioEngine.setEq(state.settings.eqEnabled, state.settings.eqBands);
        }
        if (state.settings.loudnessNormalization !== prevState.settings.loudnessNormalization) {
          audioEngine.setLoudnessNormalization(state.settings.loudnessNormalization);
        }
        if (state.settings.playbackRate !== prevState.settings.playbackRate) {
          audioEngine.setPlaybackRate(state.settings.playbackRate);
        }
        if (state.settings.audioOutputDeviceId !== prevState.settings.audioOutputDeviceId) {
          void audioEngine.setOutputDevice(state.settings.audioOutputDeviceId);
        }
        if (state.settings.audioCacheMaxMb !== prevState.settings.audioCacheMaxMb) {
          if (typeof window !== 'undefined') {
            void window.qianliAPI?.setAudioCacheMaxMb?.(state.settings.audioCacheMaxMb);
          }
        }
        if (state.theme !== prevState.theme || state.settings !== prevState.settings) {
          schedulePersist();
        }
      });

      if (shouldAutoPlay && autoPlayIndex >= 0) {
        void playIndexInternal(autoPlayIndex, {
          resetFailures: true,
          startTimeMs: autoPlayStartMs,
          recordHistory: false
        });
      }
    },

    async playTrack(track, replaceQueue, options) {
      const prevState = get();
      const prevTrackUid =
        prevState.currentIndex >= 0 ? (prevState.queue[prevState.currentIndex]?.uid ?? null) : null;
      const nextIsFmQueue =
        options?.isFmQueue !== undefined
          ? options.isFmQueue
          : Boolean(
              replaceQueue &&
                replaceQueue.length > 0 &&
                replaceQueue === useLibraryStore.getState().fmTracks
            );
      let nextQueue = replaceQueue ? [...replaceQueue] : enqueueTrack(prevState.queue, track);
      let idx = nextQueue.findIndex((t) => t.uid === track.uid);
      if (idx < 0) {
        nextQueue = [track, ...nextQueue];
        idx = 0;
      }
      invalidatePreload();
      const nextShuffleOrder =
        prevState.playMode === 'shuffle' ? buildShuffledOrder(nextQueue.length, idx) : [];
      set({
        queue: nextQueue,
        isFmQueue: nextIsFmQueue,
        consecutiveFailures: 0,
        shuffleOrder: nextShuffleOrder
      });
      await playIndexInternal(idx, {
        resetFailures: true,
        fromTrackUid: prevTrackUid,
        skipFmReplenish: options?.skipFmReplenish
      });
    },

    async playIndex(index) {
      await playIndexInternal(index, { resetFailures: true });
    },

    addToQueue(track) {
      const { queue, currentIndex, playMode, shuffleOrder } = get();
      const next = enqueueTrack(queue, track);
      const nextShuffleOrder =
        playMode === 'shuffle' && next.length !== queue.length
          ? remapShuffleOrder(queue, shuffleOrder, next, currentIndex)
          : shuffleOrder;
      set({
        queue: next,
        ...(playMode === 'shuffle' ? { shuffleOrder: nextShuffleOrder } : {})
      });
      schedulePersist();
      useUiStore.getState().showToast(`已加入队列 · ${track.title}`);
    },

    appendFmTracks(tracks) {
      if (!Array.isArray(tracks) || tracks.length === 0) return 0;
      const state = get();
      if (!state.isFmQueue) return 0;

      const existingUids = new Set(state.queue.map((t) => t.uid));
      const toAdd: UnifiedTrack[] = [];
      for (const track of tracks) {
        if (track?.uid && !existingUids.has(track.uid)) {
          existingUids.add(track.uid);
          toAdd.push(track);
        }
      }
      if (toAdd.length === 0) return 0;

      const nextQueue = [...state.queue, ...toAdd];
      const nextShuffleOrder =
        state.playMode === 'shuffle'
          ? remapShuffleOrder(state.queue, state.shuffleOrder, nextQueue, state.currentIndex)
          : state.shuffleOrder;

      // 若此前因队列到达末尾导致预载回绕到队首或新一轮洗牌，需使旧预载失效以无缝衔接续拉新曲
      if (preloadedNext || preloadInFlightKey) {
        const prevForward = resolveForwardIndex(state, 'ended');
        const nextForward = resolveForwardIndex(
          {
            queue: nextQueue,
            currentIndex: state.currentIndex,
            playMode: state.playMode,
            shuffleOrder: nextShuffleOrder
          },
          'ended'
        );
        if (
          preloadedNext?.nextShuffleOrder !== undefined ||
          nextForward.nextIndex !== prevForward.nextIndex ||
          (preloadedNext && nextQueue[preloadedNext.targetIndex]?.uid !== preloadedNext.track.uid)
        ) {
          invalidatePreload();
        }
      }

      set({
        queue: nextQueue,
        ...(state.playMode === 'shuffle' ? { shuffleOrder: nextShuffleOrder } : {})
      });
      schedulePersist();
      return toAdd.length;
    },

    setFmQueueMode(active) {
      if (get().isFmQueue !== active) {
        set({ isFmQueue: active });
      }
    },

    playNextInQueue(track) {
      const { queue, currentIndex, playMode, shuffleOrder } = get();
      const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
      const isSameAsCurrent = Boolean(currentTrack && currentTrack.uid === track.uid);
      const next = insertTrackNext(queue, currentIndex, track);
      invalidatePreload();

      let nextShuffleOrder = shuffleOrder;
      if (playMode === 'shuffle') {
        nextShuffleOrder = remapShuffleOrder(queue, shuffleOrder, next.queue, next.currentIndex);
        const insertedIdx = next.queue.findIndex((t) => t.uid === track.uid);
        if (next.currentIndex >= 0 && insertedIdx >= 0 && insertedIdx !== next.currentIndex) {
          nextShuffleOrder = nextShuffleOrder.filter((i) => i !== insertedIdx);
          const curPos = nextShuffleOrder.indexOf(next.currentIndex);
          if (curPos >= 0) {
            nextShuffleOrder.splice(curPos + 1, 0, insertedIdx);
          } else {
            nextShuffleOrder.unshift(insertedIdx);
          }
        }
      }

      set({
        queue: next.queue,
        currentIndex: next.currentIndex,
        ...(playMode === 'shuffle' ? { shuffleOrder: nextShuffleOrder } : {})
      });
      schedulePersist();
      useUiStore
        .getState()
        .showToast(isSameAsCurrent ? `当前正在播放 · ${track.title}` : `已设为下一首播放 · ${track.title}`);
    },

    reorderQueueItem(fromIndex, toIndex) {
      const { queue, currentIndex, playMode, shuffleOrder } = get();
      const next = reorderQueue(queue, currentIndex, fromIndex, toIndex);
      if (next.queue === queue && next.currentIndex === currentIndex) return;
      invalidatePreload();
      const nextShuffleOrder =
        playMode === 'shuffle'
          ? remapShuffleOrder(queue, shuffleOrder, next.queue, next.currentIndex)
          : shuffleOrder;
      set({
        queue: next.queue,
        currentIndex: next.currentIndex,
        ...(playMode === 'shuffle' ? { shuffleOrder: nextShuffleOrder } : {})
      });
      schedulePersist();
    },

    removeFromQueue(uid, options) {
      const { queue, currentIndex, isFmQueue, playMode, shuffleOrder, playHistory } = get();
      const idx = queue.findIndex((t) => t.uid === uid);
      if (idx < 0) return;
      invalidatePreload();
      const nextQueue = queue.filter((t) => t.uid !== uid);
      let nextIdx = currentIndex;
      const removingCurrent = idx === currentIndex;
      if (idx < currentIndex) {
        nextIdx = currentIndex - 1;
      } else if (removingCurrent) {
        requestSeq++;
        loadedTrackUid = null;
        abortAmbientExtraction();
        audioEngine.clearSource();
        nextIdx = Math.min(currentIndex, nextQueue.length - 1);
      }
      const nextTrack = nextIdx >= 0 ? nextQueue[nextIdx] : null;
      const nextShuffleOrder =
        playMode === 'shuffle'
          ? remapShuffleOrder(queue, shuffleOrder, nextQueue, nextIdx)
          : [];
      const nextHistory = playHistory.filter((itemUid) => itemUid !== uid);
      set({
        queue: nextQueue,
        currentIndex: nextIdx,
        isFmQueue: nextQueue.length === 0 && !options?.preserveFmQueue ? false : isFmQueue,
        shuffleOrder: nextShuffleOrder,
        playHistory: nextHistory,
        ...(removingCurrent
          ? {
              isPlaying: false,
              isLoadingStream: false,
              isTransitioning: false,
              hasLoadedCurrentTrack: false,
              currentTimeMs: 0,
              durationMs: nextTrack?.durationMs ?? 0,
              resolvedQuality: null,
              currentBitrate: null,
              isPreviewOnly: Boolean(nextTrack?.isPreviewOnly),
              previewStartMs: 0,
              previewEndMs: 0,
              lyrics: [],
              lyricOffsetMs: 0
            }
          : nextQueue.length === 0
            ? { isPlaying: false }
            : {})
      });
      schedulePersist();
    },

    clearQueue(provider) {
      if (!provider) {
        requestSeq++;
        loadedTrackUid = null;
        invalidatePreload();
        abortAmbientExtraction();
        audioEngine.clearSource();
        set({
          queue: [],
          currentIndex: -1,
          isFmQueue: false,
          shuffleOrder: [],
          playHistory: [],
          isPlaying: false,
          isLoadingStream: false,
          isTransitioning: false,
          hasLoadedCurrentTrack: false,
          resolvedQuality: null,
          currentBitrate: null,
          isPreviewOnly: false,
          previewStartMs: 0,
          previewEndMs: 0,
          lyrics: [],
          lyricOffsetMs: 0,
          currentTimeMs: 0,
          durationMs: 0
        });
        schedulePersist();
        return;
      }

      const { queue, currentIndex, playMode, shuffleOrder, playHistory } = get();
      const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
      const nextQueue = queue.filter((t) => t.provider !== provider);
      if (nextQueue.length === queue.length) return;

      const clearedCurrent = currentTrack?.provider === provider;
      invalidatePreload();
      if (clearedCurrent) {
        requestSeq++;
        loadedTrackUid = null;
        abortAmbientExtraction();
        audioEngine.clearSource();
      }
      const nextIdx = clearedCurrent
        ? -1
        : currentTrack
          ? nextQueue.findIndex((t) => t.uid === currentTrack.uid)
          : -1;
      const survivingUids = new Set(nextQueue.map((t) => t.uid));
      const nextShuffleOrder =
        playMode === 'shuffle'
          ? remapShuffleOrder(queue, shuffleOrder, nextQueue, nextIdx)
          : [];
      const nextHistory = playHistory.filter((itemUid) => survivingUids.has(itemUid));

      set({
        queue: nextQueue,
        currentIndex: nextIdx,
        ...(clearedCurrent || nextQueue.length === 0 ? { isFmQueue: false } : {}),
        shuffleOrder: nextShuffleOrder,
        playHistory: nextHistory,
        ...(clearedCurrent
          ? {
              isPlaying: false,
              isLoadingStream: false,
              isTransitioning: false,
              hasLoadedCurrentTrack: false,
              resolvedQuality: null,
              currentBitrate: null,
              isPreviewOnly: false,
              previewStartMs: 0,
              previewEndMs: 0,
              lyrics: [],
              lyricOffsetMs: 0,
              currentTimeMs: 0,
              durationMs: 0
            }
          : {})
      });
      schedulePersist();
    },

    togglePlay() {
      const { queue, currentIndex, hasLoadedCurrentTrack, isLoadingStream } = get();
      if (queue.length === 0 || isLoadingStream) return;
      if (currentIndex < 0) {
        void playIndexInternal(0, { resetFailures: true });
        return;
      }
      // 仅在队列刚恢复、尚未向 <audio> 加载音源时触发首次拉流，避免 0s 处暂停后误重新加载
      if (!hasLoadedCurrentTrack) {
        const startMs = pendingRestoreSeekMs;
        pendingRestoreSeekMs = 0;
        void playIndexInternal(currentIndex, {
          resetFailures: true,
          startTimeMs: startMs,
          recordHistory: false
        });
        return;
      }
      audioEngine.togglePlay();
    },

    async nextTrack() {
      let curState = get();
      if (
        curState.isFmQueue &&
        isAtEndOfQueueRound(curState) &&
        !useAuthStore.getState().statuses.netease.expired
      ) {
        const capturedSeq = requestSeq;
        await useLibraryStore.getState().fetchPersonalFm(true);
        if (capturedSeq !== requestSeq) return;
        curState = get();
      }
      const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(curState, 'manual');
      if (nextIdx >= 0) {
        await playIndexInternal(nextIdx, { resetFailures: true, nextShuffleOrder });
      }
    },

    async prevTrack() {
      const { queue, currentIndex, playMode, shuffleOrder, playHistory } = get();
      if (queue.length === 0) {
        if (playHistory.length > 0) set({ playHistory: [] });
        return;
      }

      const currentUid = currentIndex >= 0 ? queue[currentIndex]?.uid : undefined;
      const remainingHistory = [...playHistory];
      let historyTargetIdx = -1;

      while (remainingHistory.length > 0) {
        const uid = remainingHistory.pop()!;
        if (uid === currentUid) continue;
        const foundIdx = queue.findIndex((t) => t.uid === uid);
        if (foundIdx >= 0) {
          historyTargetIdx = foundIdx;
          break;
        }
      }

      if (historyTargetIdx >= 0) {
        set({ playHistory: remainingHistory });
        await playIndexInternal(historyTargetIdx, { resetFailures: true, recordHistory: false });
        return;
      }

      if (remainingHistory.length !== playHistory.length) {
        set({ playHistory: remainingHistory });
      }

      if (playMode === 'shuffle') {
        if (queue.length === 1) {
          await playIndexInternal(0, { resetFailures: true, recordHistory: false });
          return;
        }
        const order = isValidShuffleOrder(shuffleOrder, queue.length)
          ? shuffleOrder
          : buildShuffledOrder(queue.length, currentIndex);
        if (order !== shuffleOrder) {
          set({ shuffleOrder: order });
        }
        const pos = currentIndex >= 0 ? order.indexOf(currentIndex) : -1;
        const prevIdx =
          pos >= 0 ? order[(pos - 1 + order.length) % order.length] : order[order.length - 1];
        await playIndexInternal(prevIdx, { resetFailures: true, recordHistory: false });
        return;
      }

      const prevIdx = computeNextIndex(currentIndex, queue.length, playMode, -1, Math.random, 'manual');
      if (prevIdx >= 0) {
        await playIndexInternal(prevIdx, { resetFailures: true, recordHistory: false });
      }
    },

    seek(timeMs) {
      if (!Number.isFinite(timeMs)) return;
      const clamped = Math.max(0, timeMs);
      if (!get().hasLoadedCurrentTrack) {
        if (get().currentIndex >= 0) {
          pendingRestoreSeekMs = clamped;
          set({ currentTimeMs: clamped });
          if (useUiStore.getState().settings.rememberProgress) {
            schedulePersist();
          }
        }
        return;
      }
      audioEngine.seek(clamped);
      set({ currentTimeMs: clamped });
      if (useUiStore.getState().settings.rememberProgress) {
        schedulePersist();
      }
    },

    adjustLyricOffset(deltaMs) {
      if (!Number.isFinite(deltaMs) || deltaMs === 0) return;
      set((s) => {
        const next = Math.min(
          MAX_LYRIC_OFFSET_MS,
          Math.max(MIN_LYRIC_OFFSET_MS, Math.round(s.lyricOffsetMs + deltaMs))
        );
        if (next === s.lyricOffsetMs) return s;
        return { lyricOffsetMs: next };
      });
    },

    resetLyricOffset() {
      if (get().lyricOffsetMs !== 0) {
        set({ lyricOffsetMs: 0 });
      }
    },

    setVolume(volume) {
      if (!Number.isFinite(volume)) return;
      const v = Math.min(1, Math.max(0, volume));
      audioEngine.setVolume(v);
      set((s) => ({
        volume: v,
        lastNonZeroVolume: v > 0 ? v : s.lastNonZeroVolume
      }));
      schedulePersist();
    },

    async setAudioQuality(quality) {
      const meta = getAudioQualityMeta(quality);
      const prevQuality = get().audioQuality;
      if (prevQuality === quality) return;
      invalidatePreload();
      set({ audioQuality: quality });
      schedulePersist();

      const { queue, currentIndex, hasLoadedCurrentTrack } = get();
      const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
      if (!currentTrack || !hasLoadedCurrentTrack || currentTrack.provider !== 'netease') {
        useUiStore
          .getState()
          .showToast(
            currentTrack?.provider === 'local'
              ? `默认在线音质已设为 ${meta.label}（本地曲目按原文件播放）`
              : `默认音质已设为 ${meta.label}`
          );
        return;
      }

      const mySeq = ++requestSeq;
      set({ isLoadingStream: true });

      let streamRes: Awaited<ReturnType<typeof window.qianliAPI.getTrackStream>>;
      try {
        streamRes = await window.qianliAPI.getTrackStream(currentTrack.provider, currentTrack.id, quality);
      } catch {
        streamRes = { ok: false, error: { code: 'NETWORK_ERROR', message: '切换音质失败，保持当前音源' } };
      }
      if (mySeq !== requestSeq) return;

      if (!streamRes.ok || !streamRes.data) {
        set({ audioQuality: prevQuality, isLoadingStream: false });
        schedulePersist();
        useUiStore.getState().showToast(streamRes.error?.message ?? '切换音质失败，保持当前音源');
        return;
      }

      const actualQuality = streamRes.data.quality ?? null;
      const isPreviewOnly = Boolean(streamRes.data.isPreviewOnly);
      activeStreamQuality = actualQuality ?? quality;
      const { currentTimeMs: latestTimeMs, isPlaying: latestIsPlaying } = get();
      set({
        isLoadingStream: false,
        isPreviewOnly,
        previewStartMs: isPreviewOnly ? (streamRes.data.previewStartMs ?? 0) : 0,
        previewEndMs: isPreviewOnly ? (streamRes.data.previewEndMs ?? 0) : 0,
        resolvedQuality: actualQuality,
        currentBitrate: streamRes.data.bitrate ?? null
      });

      try {
        await audioEngine.loadAndPlay(streamRes.data.streamUrl, currentTrack, {
          startTimeMs: latestTimeMs,
          autoPlay: latestIsPlaying
        });
        if (mySeq !== requestSeq) return;
        const brLabel = streamRes.data.bitrate ? ` · ${Math.round(streamRes.data.bitrate / 1000)}k` : '';
        const actualMeta = actualQuality ? getAudioQualityMeta(actualQuality) : null;
        const fallbackNote =
          actualMeta && actualQuality !== quality
            ? quality === 'vivid'
              ? `（桌面端已自动兼容 ${actualMeta.label}${brLabel}）`
              : `（当前曲目最高 ${actualMeta.label}${brLabel}）`
            : brLabel
              ? `（${brLabel.slice(3)}）`
              : '';
        useUiStore.getState().showToast(`音质已切换至 ${meta.label}${fallbackNote}`);
      } catch {
        if (mySeq !== requestSeq) return;
        set({ isPlaying: false });
      }
    },

    cyclePlayMode() {
      const order: PlayMode[] = ['list', 'shuffle', 'repeat-one'];
      const labels: Record<PlayMode, string> = { list: '列表顺序循环', shuffle: '随机播放', 'repeat-one': '单曲循环' };
      const { playMode, queue, currentIndex } = get();
      const next = order[(order.indexOf(playMode) + 1) % order.length];
      invalidatePreload();
      set({
        playMode: next,
        shuffleOrder: next === 'shuffle' ? buildShuffledOrder(queue.length, currentIndex) : []
      });
      schedulePersist();
      useUiStore.getState().showToast(`播放模式：${labels[next]}`);
    },

    setSleepTimer(minutes) {
      clearSleepTimerHandle();
      if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) {
        const hadTimer = get().sleepTimerEndAt !== null || get().sleepTimerDurationMin !== null;
        if (hadTimer) {
          set({ sleepTimerEndAt: null, sleepTimerDurationMin: null });
          useUiStore.getState().showToast('已关闭睡眠定时');
        }
        return;
      }

      const clampedMinutes = Math.min(480, Math.max(1, Math.round(minutes)));
      const durationMs = clampedMinutes * 60_000;
      const endAt = Date.now() + durationMs;
      set({ sleepTimerEndAt: endAt, sleepTimerDurationMin: clampedMinutes });
      useUiStore.getState().showToast(`睡眠定时已开启 · ${clampedMinutes} 分钟后暂停`);

      sleepTimerHandle = setTimeout(() => {
        sleepTimerHandle = null;
        set({ sleepTimerEndAt: null, sleepTimerDurationMin: null, isPlaying: false });
        audioEngine.pause();
        useUiStore.getState().showToast('睡眠定时已到，已暂停播放');
      }, durationMs);
    },

    flushPersist() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (typeof window === 'undefined' || !window.qianliAPI) return;
      const payload = buildPersistedState();
      const apiWithSync = window.qianliAPI as typeof window.qianliAPI & {
        saveStateSync?: (state: PersistedPlayerState) => void;
      };
      if (typeof apiWithSync.saveStateSync === 'function') {
        apiWithSync.saveStateSync(payload);
      } else {
        void window.qianliAPI.saveState(payload);
      }
    }
  };
});
