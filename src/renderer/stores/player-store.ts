import { getProviderDescriptor, isProviderId, isOnlineProviderId, hasProviderCapability, ONLINE_PROVIDERS } from '@shared/providers';
import { create } from 'zustand';
import { preparePlaybackLyrics } from '@shared/lyrics';
import {
  clampQualityForProvider,
  getAudioQualityMeta,
  getNextCompatibleFallbackQuality,
  getProviderQualityMeta,
  resolveQualityPreferences,
  sanitizeProviderQualities
} from '@shared/audio-quality';
import { DEFAULT_APP_SETTINGS, sanitizeAppSettings } from '@shared/settings';
import type {
  AudioQuality,
  LyricLine,
  OnlineProviderId,
  PersistedPlayerMetaState,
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
  type NextIndexReason
} from './queue-logic';
import { useAuthStore } from './auth-store';
import { useLibraryStore } from './library-store';
import { useUiStore } from './ui-store';

export type LyricsLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

import { restoredLocalCoverUrl } from '@shared/local-cover';

export interface QueueSnapshot {
  queue: UnifiedTrack[];
  currentIndex: number;
  currentTimeMs: number;
  playMode: PlayMode;
  shuffleOrder: number[];
}

export function queueSnapshot({queue, currentIndex, currentTimeMs, playMode, shuffleOrder}: QueueSnapshot): QueueSnapshot {
  return {queue, currentIndex, currentTimeMs, playMode, shuffleOrder};
}

interface PlayerStore {
  previousQueue: QueueSnapshot | null;
  restoreQueue(snapshot: QueueSnapshot): void;
  queue: UnifiedTrack[];
  currentIndex: number;
  isFmQueue: boolean;
  fmQueueProvider: OnlineProviderId | null;
  isPlaying: boolean;
  isLoadingStream: boolean;
  isTransitioning: boolean;
  hasLoadedCurrentTrack: boolean;
  missingLocalUid?: string;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  lastNonZeroVolume: number;
  playMode: PlayMode;
  audioQuality: AudioQuality;
  audioQualityByProvider: Record<OnlineProviderId, AudioQuality>;
  resolvedQuality: AudioQuality | null;
  currentBitrate: number | null;
  isPreviewOnly: boolean;
  previewStartMs: number;
  previewEndMs: number;
  lyrics: LyricLine[];
  lyricsStatus: LyricsLoadStatus;
  lyricsTrackUid: string | null;
  consecutiveFailures: number;
  shuffleOrder: number[];
  playHistory: string[];
  sleepTimerEndAt: number | null;
  sleepTimerDurationMin: number | null;

  init(): Promise<void>;
  playTrack(
    track: UnifiedTrack,
    replaceQueue?: UnifiedTrack[],
    options?: { isFmQueue?: boolean; skipFmReplenish?: boolean; sourceId?: string }
  ): Promise<void>;
  playIndex(index: number): Promise<void>;
  ensureCurrentTrackLyrics(): void;
  addToQueue(track: UnifiedTrack): void;
  appendFmTracks(tracks: UnifiedTrack[]): number;
  appendQueuePage(tracks: UnifiedTrack[]): number;
  setFmQueueMode(active: boolean, provider?: OnlineProviderId): void;
  getPreferredQuality(provider?: ProviderId): AudioQuality;
  syncActiveProviderQuality(provider: OnlineProviderId): void;
  playNextInQueue(track: UnifiedTrack): void;
  reorderQueueItem(fromIndex: number, toIndex: number): void;
  removeFromQueue(uid: string, options?: { preserveFmQueue?: boolean }): void;
  clearQueue(provider?: ProviderId): void;
  togglePlay(): void;
  nextTrack(): Promise<void>;
  prevTrack(): Promise<void>;
  seek(timeMs: number): void;
  setVolume(volume: number): void;
  setAudioQuality(quality: AudioQuality, provider?: OnlineProviderId): Promise<void>;
  cyclePlayMode(): void;
  sleepBoundary: 'track' | 'queue' | null;
  sleepQuit: boolean;
  sleepFade: boolean;
  setSleepTimer(minutes: number | 'track' | 'queue' | null, quit?: boolean, fade?: boolean): void;
  flushPersist(): boolean;
  persistNow(): Promise<boolean>;
  cancelScheduledPersist(): void;
}

const DEFAULT_VOLUME = 0.72;
const MAX_PLAY_HISTORY = 100;
const LYRICS_CACHE_MAX = 200;
const LYRICS_CACHE_TTL_MS = 30 * 60_000;
const LYRICS_EMPTY_TTL_MS = 5 * 60_000;
const LOCAL_LYRICS_CACHE_TTL_MS = 30_000;
const LYRICS_PREFETCH_DELAY_MS = 350;

interface PreloadedNextTrack {
  forSeq: number;
  forTrackUid: string;
  targetIndex: number;
  track: UnifiedTrack;
  quality: AudioQuality;
  stream: StreamResolution;
  lyrics: LyricLine[];
  lyricsResolved: boolean;
  nextShuffleOrder?: number[];
}

interface LyricsCacheEntry {
  lines: LyricLine[];
  expiresAt: number;
}

type LyricsFetchResult = { ok: boolean; data?: LyricLine[] };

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
let selectionSeq = 0;
let qualityRequestSeq = 0;
let committedSourceRevision = 0;

let sleepRevision = 0;
let pauseRevision = 0;
let playbackIntent: 'playing' | 'paused' = 'paused';

// 睡眠到期也取消等待曲库数据的播放操作，同时保留当前曲目的歌词和听歌计时。
export function capturePlayback() {
  const track = requestSeq;
  const sleep = sleepRevision;
  const pause = pauseRevision;
  return () => track === requestSeq && sleep === sleepRevision && pause === pauseRevision;
}
let activeStreamQuality: AudioQuality | null = null;
let activeStreamFromCache = false;
let activeStreamExpiresAt = 0;

function setActiveStream(stream?: StreamResolution) {
  activeStreamFromCache = Boolean(stream?.fromCache);
  activeStreamExpiresAt = stream?.expiresAt ?? 0;
}

let cacheBypassRetriedForSource = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let unsubTheme: (() => void) | null = null;
let ambientAbortController: AbortController | null = null;
let pendingRestoreSeekMs = 0;
let pendingLoadSeek: { seq: number; timeMs: number } | null = null;
let lastProgressPersistAt = 0;
let preloadedNext: PreloadedNextTrack | null = null;
let preloadInFlightKey: string | null = null;
let preloadGeneration = 0;
let autoTransitionTriggeredForSeq = -1;
let loadedTrackUid: string | null = null;
let recordedRecentForSeq = -1;
let activeQueueSourceId: string | null = null;
let scrobbleSourceId = '0';
let scrobbledForSeq = -1;
let scrobbleTrackSeq = -1;
let scrobbleAccumulatedMs = 0;
let scrobbleLastTimeMs: number | null = null;
let sleepGain = 1;
let sleepFadeTimer: ReturnType<typeof setInterval> | null = null;
let sleepTimerHandle: ReturnType<typeof setTimeout> | null = null;
let lyricsPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
const lyricsCache = new Map<string, LyricsCacheEntry>();
const lyricsInFlight = new Map<string, Promise<LyricsFetchResult>>();

function clearLyricsPrefetchTimer() {
  if (lyricsPrefetchTimer) {
    clearTimeout(lyricsPrefetchTimer);
    lyricsPrefetchTimer = null;
  }
}

function getCachedLyrics(uid: string): LyricLine[] | null {
  const entry = lyricsCache.get(uid);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    lyricsCache.delete(uid);
    return null;
  }
  lyricsCache.delete(uid);
  lyricsCache.set(uid, entry);
  return entry.lines;
}

function setCachedLyrics(track: Pick<UnifiedTrack, 'uid' | 'provider'>, lines: LyricLine[]): void {
  const ttl =
    track.provider === 'local'
      ? LOCAL_LYRICS_CACHE_TTL_MS
      : lines.length > 0
        ? LYRICS_CACHE_TTL_MS
        : LYRICS_EMPTY_TTL_MS;
  if (lyricsCache.has(track.uid)) {
    lyricsCache.delete(track.uid);
  } else if (lyricsCache.size >= LYRICS_CACHE_MAX) {
    const oldestKey = lyricsCache.keys().next().value;
    if (oldestKey !== undefined) lyricsCache.delete(oldestKey);
  }
  lyricsCache.set(track.uid, { lines, expiresAt: Date.now() + ttl });
}

function fetchTrackLyricsCached(
  track: Pick<UnifiedTrack, 'uid' | 'provider' | 'id' | 'durationMs'>
): Promise<LyricsFetchResult> {
  const cached = getCachedLyrics(track.uid);
  if (cached !== null) {
    return Promise.resolve({ ok: true, data: cached });
  }
  const existing = lyricsInFlight.get(track.uid);
  if (existing) return existing;

  if (typeof window === 'undefined' || !window.qianliAPI?.getTrackLyrics) {
    return Promise.resolve({ ok: false });
  }

  const task: Promise<LyricsFetchResult> = Promise.resolve(
    window.qianliAPI.getTrackLyrics(track.provider, track.id)
  )
    .then((res) => {
      if (res.ok && Array.isArray(res.data)) {
        const data = preparePlaybackLyrics(res.data, track.durationMs);
        if (lyricsInFlight.get(track.uid) === task) setCachedLyrics(track, data);
        return { ok: true, data };
      }
      return { ok: false };
    })
    .catch(() => ({ ok: false }))
    .finally(() => {
      if (lyricsInFlight.get(track.uid) === task) {
        lyricsInFlight.delete(track.uid);
      }
    });

  lyricsInFlight.set(track.uid, task);
  return task;
}

/** 清理渲染层歌词内存缓存与待执行的相邻歌词预取定时器。 */
export function clearLyricsCache(): void {
  clearLyricsPrefetchTimer();
  lyricsCache.clear();
  lyricsInFlight.clear();
}

function clearSleepTimerHandle() {
  if (sleepFadeTimer) clearInterval(sleepFadeTimer);
  sleepFadeTimer = null;
  sleepGain = 1;
  if (sleepTimerHandle) {
    clearTimeout(sleepTimerHandle);
    sleepTimerHandle = null;
  }
}

// 界面和持久化使用滑块比例，音频引擎只接收线性增益。
function applyVolume(position: number): void {
  audioEngine.setVolume(position * position * sleepGain);
}

async function applyOutput(id: string) {
  const applied = await audioEngine.setOutputDevice(id);
  const ui = useUiStore.getState();
  if (applied || !id || ui.settings.audioOutputDeviceId !== id) return;
  ui.updateSettings({ audioOutputDeviceId: '' });
  ui.showToast('所选设备不可用，已切回系统默认输出');
}

function refreshOutput() {
  const id = useUiStore.getState().settings.audioOutputDeviceId;
  if (id) void applyOutput(id);
}

let mediaDeviceListenerBound = false;

function syncMediaDeviceListener(enabled: boolean): void {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) return;
  if (enabled && !mediaDeviceListenerBound) {
    navigator.mediaDevices.addEventListener?.('devicechange', refreshOutput);
    mediaDeviceListenerBound = true;
  } else if (!enabled && mediaDeviceListenerBound) {
    navigator.mediaDevices.removeEventListener?.('devicechange', refreshOutput);
    mediaDeviceListenerBound = false;
  }
}

function syncAudioEngineSettings(settings: typeof DEFAULT_APP_SETTINGS) {
  audioEngine.setFadeEnabled(settings.audioFade);
  audioEngine.setSmartTransitionEnabled(settings.smartTransition);
  audioEngine.setEq(settings.eqEnabled, settings.eqBands);
  audioEngine.setLoudnessNormalization(settings.loudnessNormalization);
  audioEngine.setPlaybackRate(settings.playbackRate);
  if (settings.audioOutputDeviceId) {
    void applyOutput(settings.audioOutputDeviceId);
    syncMediaDeviceListener(true);
  } else {
    syncMediaDeviceListener(false);
    void audioEngine.setOutputDevice('');
  }
}

function normalizeNumericSourceId(id?: string | null): string | null {
  return id && /^\d{1,24}$/.test(id) ? id : null;
}

function getScrobbleThresholdMs(track: Pick<UnifiedTrack, 'durationMs'>): number {
  return track.durationMs > 0 && track.durationMs < 30_000
    ? Math.max(1_000, Math.floor(track.durationMs * 0.5))
    : 30_000;
}

function shouldSkipPreviewStream(
  stream: Pick<StreamResolution, 'isPreviewOnly'> | null | undefined
): boolean {
  return Boolean(stream?.isPreviewOnly) && useUiStore.getState().settings.skipPreviewTracks;
}

function resetScrobbleCounter(
  seq: number,
  track?: UnifiedTrack | null,
  explicitSourceId?: string | null
) {
  scrobbleTrackSeq = seq;
  scrobbleAccumulatedMs = 0;
  scrobbleLastTimeMs = null;
  scrobbleSourceId =
    normalizeNumericSourceId(explicitSourceId) ??
    activeQueueSourceId ??
    normalizeNumericSourceId(track?.albumId) ??
    '0';
}

function reportScrobbleOnce(seq: number, track: UnifiedTrack | null | undefined, timeSec: number) {
  if (!track || !track.id || !isOnlineProviderId(track.provider) || !hasProviderCapability(track.provider, 'discover.scrobble') || scrobbledForSeq === seq) return;
  if (typeof window === 'undefined' || !window.qianliAPI?.scrobbleTrack) return;
  scrobbledForSeq = seq;
  const safeTime = Math.min(86_400, Math.max(1, Math.floor(Number.isFinite(timeSec) ? timeSec : 1)));
  void window.qianliAPI.scrobbleTrack(track.id, scrobbleSourceId, safeTime, track.provider).catch(() => {});
}

function finalizeScrobbleOnTrackExit(seq: number, track: UnifiedTrack | null | undefined) {
  if (!track || scrobbleTrackSeq !== seq || scrobbledForSeq === seq) return;
  if (scrobbleAccumulatedMs >= getScrobbleThresholdMs(track)) {
    reportScrobbleOnce(seq, track, Math.floor(scrobbleAccumulatedMs / 1000));
  }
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

let hasSyncedQueueRef = false;
let trackedQueueRef: UnifiedTrack[] | null = null;
let trackedShuffleRef: number[] | null = null;
let queueVersion = 0;
let ackedQueueVersion = -1;

function resetQueueTracking() {
  hasSyncedQueueRef = false;
  trackedQueueRef = null;
  trackedShuffleRef = null;
  queueVersion = 0;
  ackedQueueVersion = -1;
}

function syncQueueVersionFromState(
  state: Pick<PlayerStore, 'queue' | 'shuffleOrder' | 'playMode'>
): { version: number; queueDirty: boolean } {
  const shuffleRef = state.playMode === 'shuffle' ? state.shuffleOrder : null;
  if (!hasSyncedQueueRef) {
    hasSyncedQueueRef = true;
    trackedQueueRef = state.queue;
    trackedShuffleRef = shuffleRef;
    queueVersion = 0;
    ackedQueueVersion = -1;
  } else if (state.queue !== trackedQueueRef || shuffleRef !== trackedShuffleRef) {
    trackedQueueRef = state.queue;
    trackedShuffleRef = shuffleRef;
    queueVersion += 1;
  }
  return { version: queueVersion, queueDirty: ackedQueueVersion !== queueVersion };
}

function consumePendingLoadSeek(seq: number): number | undefined {
  const pending = pendingLoadSeek;
  pendingLoadSeek = null;
  return pending && pending.seq === seq ? pending.timeMs : undefined;
}

function getEffectivePersistedTimeMs(
  state: Pick<PlayerStore, 'hasLoadedCurrentTrack' | 'isLoadingStream' | 'currentTimeMs'>
): number {
  if (state.hasLoadedCurrentTrack) return state.currentTimeMs;
  if (state.isLoadingStream && pendingLoadSeek && pendingLoadSeek.seq === requestSeq) {
    return pendingLoadSeek.timeMs;
  }
  return state.currentTimeMs > 0 ? state.currentTimeMs : pendingRestoreSeekMs;
}

function buildPersistedMetaState(version: number): PersistedPlayerMetaState {
  const state = usePlayerStore.getState();
  const ui = useUiStore.getState();

  const effectiveTimeMs = getEffectivePersistedTimeMs(state);
  const resumeTimeMs =
    ui.settings.rememberProgress && state.currentIndex >= 0 && effectiveTimeMs > 0
      ? Math.floor(effectiveTimeMs)
      : undefined;

  return {
    queueVersion: version,
    currentIndex: state.currentIndex,
    playMode: state.playMode,
    volume: state.volume,
    theme: ui.theme,
    audioQuality: state.audioQuality,
    audioQualityByProvider: state.audioQualityByProvider,
    audioQualities: state.audioQualityByProvider,
    ...(resumeTimeMs !== undefined ? { resumeTimeMs } : {}),
    settings: ui.settings
  };
}

function buildPersistedState(): PersistedPlayerState {
  const state = usePlayerStore.getState();
  const ui = useUiStore.getState();

  const effectiveTimeMs = getEffectivePersistedTimeMs(state);
  const resumeTimeMs =
    ui.settings.rememberProgress && state.currentIndex >= 0 && effectiveTimeMs > 0
      ? Math.floor(effectiveTimeMs)
      : undefined;

  return {
    queue: state.queue,
    currentIndex: state.currentIndex,
    ...(state.playMode === 'shuffle' ? { shuffleOrder: state.shuffleOrder } : {}),
    playMode: state.playMode,
    volume: state.volume,
    theme: ui.theme,
    audioQuality: state.audioQuality,
    audioQualityByProvider: state.audioQualityByProvider,
    audioQualities: state.audioQualityByProvider,
    ...(resumeTimeMs !== undefined ? { resumeTimeMs } : {}),
    settings: ui.settings
  };
}

function reportSaveFailure() {
  useUiStore.getState().showToast('保存播放器状态失败，请检查磁盘空间和目录权限');
}

async function persistCurrentStateAsync(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.qianliAPI) return false;
  const { version, queueDirty } = syncQueueVersionFromState(usePlayerStore.getState());
  const hasMetaApi = typeof window.qianliAPI.saveStateMeta === 'function';

  if (!queueDirty && hasMetaApi) {
    try {
      const metaRes = await window.qianliAPI.saveStateMeta!(buildPersistedMetaState(version));
      if (!metaRes?.ok) {
        reportSaveFailure();
        return false;
      }
      if (metaRes.data?.saved) return true;
      if (!metaRes.data?.needsFullQueue) {
        reportSaveFailure();
        return false;
      }
    } catch {
      reportSaveFailure();
      return false;
    }
  }

  if (typeof window.qianliAPI.saveState === 'function') {
    const payload = buildPersistedState();
    try {
      const result = hasMetaApi
        ? await window.qianliAPI.saveState(payload, version)
        : await window.qianliAPI.saveState(payload);
      if (!result?.ok) {
        reportSaveFailure();
        return false;
      }
      if (version > ackedQueueVersion) ackedQueueVersion = version;
      return true;
    } catch {
      reportSaveFailure();
      return false;
    }
  }
  return false;
}

function schedulePersist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (typeof window === 'undefined') return;
    if (window.qianliAPI) void persistCurrentStateAsync();
  }, 500);
}

function abortAmbientExtraction() {
  if (ambientAbortController) {
    ambientAbortController.abort();
    ambientAbortController = null;
  }
}

export const usePlayerStore = create<PlayerStore>((set, get) => {
  function collectAdjacentPrefetchTracks(): UnifiedTrack[] {
    const state = get();
    const { queue, currentIndex, playMode, shuffleOrder, playHistory } = state;
    if (queue.length <= 1 || currentIndex < 0) return [];

    const currentUid = queue[currentIndex]?.uid;
    const picked: UnifiedTrack[] = [];
    const seen = new Set<string>(currentUid ? [currentUid] : []);
    const addCandidate = (idx: number) => {
      if (idx < 0 || idx >= queue.length) return;
      const track = queue[idx];
      if (!track || seen.has(track.uid)) return;
      seen.add(track.uid);
      picked.push(track);
    };

    // 预取后续最多 2 首（顺序 / 随机 / 单曲循环手动下一首均适用）
    let cursor = currentIndex;
    let workingOrder = shuffleOrder;
    for (let step = 0; step < 2; step++) {
      if (playMode === 'shuffle' && !isValidShuffleOrder(workingOrder, queue.length)) {
        break;
      }
      const forward = resolveForwardIndex(
        { queue, currentIndex: cursor, playMode, shuffleOrder: workingOrder },
        'manual'
      );
      if (forward.nextIndex < 0 || forward.nextIndex === cursor) break;
      addCandidate(forward.nextIndex);
      cursor = forward.nextIndex;
      workingOrder = forward.nextShuffleOrder;
    }

    // 预取 1 首上一曲（优先历史栈顶，其次队列前一位）
    let prevAdded = false;
    for (let i = playHistory.length - 1; i >= 0; i--) {
      const uid = playHistory[i];
      if (uid === currentUid) continue;
      const foundIdx = queue.findIndex((t) => t.uid === uid);
      if (foundIdx >= 0) {
        addCandidate(foundIdx);
        prevAdded = true;
        break;
      }
    }
    if (!prevAdded) {
      if (playMode === 'shuffle' && isValidShuffleOrder(shuffleOrder, queue.length)) {
        const pos = shuffleOrder.indexOf(currentIndex);
        if (pos >= 0) {
          addCandidate(shuffleOrder[(pos - 1 + shuffleOrder.length) % shuffleOrder.length]);
        }
      } else {
        const prevIdx = computeNextIndex(currentIndex, queue.length, playMode, -1, Math.random, 'manual');
        addCandidate(prevIdx);
      }
    }

    return picked;
  }

  function scheduleLyricsPrefetch() {
    clearLyricsPrefetchTimer();
    const capturedSeq = requestSeq;
    lyricsPrefetchTimer = setTimeout(() => {
      lyricsPrefetchTimer = null;
      if (capturedSeq !== requestSeq) return;
      const candidates = collectAdjacentPrefetchTracks();
      for (const candidate of candidates) {
        if (getCachedLyrics(candidate.uid) !== null || lyricsInFlight.has(candidate.uid)) {
          continue;
        }
        void fetchTrackLyricsCached(candidate);
      }
    }, LYRICS_PREFETCH_DELAY_MS);
  }

  function loadLyricsForActiveTrack(track: UnifiedTrack, expectedSeq: number) {
    const cached = getCachedLyrics(track.uid);
    if (cached !== null) {
      if (expectedSeq === requestSeq) {
        set({
          lyrics: cached,
          lyricsStatus: 'ready',
          lyricsTrackUid: track.uid
        });
      }
      return;
    }

    void fetchTrackLyricsCached(track).then((lyricsRes) => {
      if (expectedSeq !== requestSeq) return;
      if (lyricsRes.ok && Array.isArray(lyricsRes.data)) {
        set({
          lyrics: lyricsRes.data,
          lyricsStatus: 'ready',
          lyricsTrackUid: track.uid
        });
      } else {
        set({
          lyrics: [],
          lyricsStatus: 'error',
          lyricsTrackUid: track.uid
        });
      }
    });
  }

  function resolveProviderQuality(state: PlayerStore, provider: OnlineProviderId): AudioQuality {
    return clampQualityForProvider(provider, state.audioQualityByProvider[provider]);
  }

  function resolveFmQueueProvider(state: PlayerStore): OnlineProviderId {
    if (state.fmQueueProvider) return state.fmQueueProvider;
    const current = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (current && isOnlineProviderId(current.provider)) return current.provider;
    return 'netease';
  }

  function maybeReplenishFmQueue() {
    const state = get();
    if (!state.isFmQueue || state.queue.length === 0 || state.currentIndex < 0) return;
    const fmProvider = resolveFmQueueProvider(state);
    if (useAuthStore.getState().statuses[fmProvider]?.expired) return;
    if (getRemainingInQueueRound(state) <= 2) {
      void useLibraryStore.getState().fetchPersonalFm(true, fmProvider);
    }
  }

  function stopAtBoundary() {
    const state = get();
    return state.sleepBoundary === 'track' || (state.sleepBoundary === 'queue' && isAtEndOfQueueRound(state));
  }

  function finishSleep() {
    const state = get();
    clearSleepTimerHandle();
    playbackIntent = 'paused';
    pauseRevision++;
    sleepRevision++;
    qualityRequestSeq++;
    invalidatePreload();
    if (state.isLoadingStream && pendingLoadSeek && pendingLoadSeek.seq === requestSeq) {
      pendingRestoreSeekMs = state.sleepBoundary ? 0 : pendingLoadSeek.timeMs;
      pendingLoadSeek = null;
    } else if (state.sleepBoundary) {
      pendingRestoreSeekMs = 0;
      pendingLoadSeek = null;
    }
    if (state.isLoadingStream && !state.hasLoadedCurrentTrack) requestSeq++;
    audioEngine.pause(true);
    if (state.sleepBoundary) audioEngine.seek(0);
    set({
      sleepTimerEndAt: null, sleepTimerDurationMin: null, sleepBoundary: null, sleepQuit: false,
      isLoadingStream: false, isPlaying: false, isTransitioning: false,
      ...(state.sleepBoundary ? { currentTimeMs: 0 } : {}),
      ...(!state.hasLoadedCurrentTrack && state.lyricsStatus === 'loading' ? { lyricsStatus: 'idle' as const } : {})
    });
    applyVolume(state.volume);
    useUiStore.getState().showToast('睡眠定时已到，已暂停播放');
    if (state.sleepQuit) {
      get().flushPersist();
      void window.qianliAPI?.quitAfterSleep?.();
    }
  }

  /**
   * 统一自动推进入口：自然结束、取流失败、跳过试听与解码失败均在选下一首/重洗前检查睡眠边界。
   */
  async function advanceAutomatically(
    trigger: 'ended' | 'error' | 'preview-skip',
    opts?: {
      trackTitle?: string;
      errMsg?: string;
      reason?: string;
      skippedPreviews?: number;
      previewStartMs?: number;
      previewEndMs?: number;
      heldForCrossfade?: boolean;
    }
  ): Promise<void> {
    if (trigger !== 'ended') setActiveStream();
    if (playbackIntent !== 'playing') {
      if (opts?.heldForCrossfade) audioEngine.stopOutgoing(0);
      set({ isLoadingStream: false, isPlaying: false, isTransitioning: false, hasLoadedCurrentTrack: false });
      return;
    }
    if (stopAtBoundary()) {
      if (opts?.heldForCrossfade) audioEngine.stopOutgoing(0);
      finishSleep();
      return;
    }

    if (trigger === 'ended') {
      let curState = get();
      const fmProvider = resolveFmQueueProvider(curState);
      if (
        curState.isFmQueue &&
        curState.playMode !== 'repeat-one' &&
        isAtEndOfQueueRound(curState) &&
        !useAuthStore.getState().statuses[fmProvider]?.expired
      ) {
        const current = capturePlayback();
        await useLibraryStore.getState().fetchPersonalFm(true, fmProvider);
        if (!current() || !get().isFmQueue || playbackIntent !== 'playing') return;
        curState = get();
      }
      const forward =
        curState.sleepBoundary === 'queue' && curState.playMode === 'repeat-one'
          ? { ...curState, playMode: 'list' as const }
          : curState;
      const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(forward, 'ended');
      if (nextIdx >= 0) {
        await playIndexInternal(nextIdx, {
          resetFailures: true,
          disableTransition: true,
          nextShuffleOrder
        });
      }
      return;
    }

    if (trigger === 'preview-skip') {
      const skipped = (opts?.skippedPreviews ?? 0) + 1;
      const maxSkips = Math.min(get().queue.length, 10);
      const { nextIndex: nextIdx, nextShuffleOrder } = resolveForwardIndex(get(), 'error');
      if (get().queue.length <= 1 || nextIdx < 0 || skipped >= maxSkips) {
        if (opts?.heldForCrossfade) audioEngine.stopOutgoing(200);
        playbackIntent = 'paused';
        set({
          isLoadingStream: false,
          isPlaying: false,
          isTransitioning: false,
          hasLoadedCurrentTrack: false,
          isPreviewOnly: true,
          previewStartMs: opts?.previewStartMs ?? 0,
          previewEndMs: opts?.previewEndMs ?? 0
        });
        useUiStore.getState().showToast('队列中无可播放的完整曲目，已暂停');
        return;
      }
      useUiStore.getState().showToast(`已自动跳过试听曲目 · ${opts?.trackTitle ?? ''}`);
      await playIndexInternal(nextIdx, {
        resetFailures: false,
        skippedPreviews: skipped,
        disableTransition: true,
        recordHistory: false,
        nextShuffleOrder
      });
      return;
    }

    if (opts?.heldForCrossfade) audioEngine.stopOutgoing(200);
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
      playbackIntent = 'paused';
      if (opts?.reason) {
        const suffix = nextIdx < 0 && get().playMode === 'repeat-one' ? '（单曲循环已暂停）' : '（连续失败已暂停）';
        useUiStore.getState().showToast(`${opts.reason}${suffix}`);
      } else {
        useUiStore.getState().showToast(`${opts?.trackTitle ?? '当前曲目'}：${opts?.errMsg ?? '暂无可用音源'}`);
      }
      return;
    }
    useUiStore.getState().showToast(
      opts?.reason ? `${opts.reason}，自动切换下一首` : `${opts?.trackTitle ?? '当前曲目'} 不可播，自动跳下一首`
    );
    await playIndexInternal(nextIdx, {
      resetFailures: false,
      disableTransition: true,
      recordHistory: false,
      nextShuffleOrder
    });
  }

  async function advanceAfterEnded(): Promise<void> {
    await advanceAutomatically('ended');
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
    finalizeScrobbleOnTrackExit(requestSeq, outgoingTrack);
    const mySeq = ++requestSeq;
    resetScrobbleCounter(mySeq, preloaded.track);
    pendingRestoreSeekMs = 0;
    pendingLoadSeek = null;
    loadedTrackUid = preloaded.track.uid;
    const isPreviewOnly = Boolean(preloaded.stream.isPreviewOnly);
    const previewStartMs = isPreviewOnly ? (preloaded.stream.previewStartMs ?? 0) : 0;
    const previewEndMs = isPreviewOnly ? (preloaded.stream.previewEndMs ?? 0) : 0;
    activeStreamQuality = preloaded.stream.quality ?? preloaded.quality;
    setActiveStream(preloaded.stream);
    cacheBypassRetriedForSource = false;
    const outgoingUid = outgoingTrack?.uid ?? null;
    const nextHistory =
      outgoingUid && outgoingUid !== preloaded.track.uid
        ? pushPlayHistory(prevState.playHistory, outgoingUid)
        : prevState.playHistory;

    const preloadedLyrics = preloaded.lyricsResolved
      ? preloaded.lyrics
      : getCachedLyrics(preloaded.track.uid);
    const hasResolvedLyrics = preloadedLyrics !== null;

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
      lyrics: hasResolvedLyrics ? preloadedLyrics : [],
      lyricsStatus: hasResolvedLyrics ? 'ready' : 'loading',
      lyricsTrackUid: preloaded.track.uid,
      consecutiveFailures: 0,
      playHistory: nextHistory,
      ...(preloaded.nextShuffleOrder ? { shuffleOrder: preloaded.nextShuffleOrder } : {})
    });
    if (!hasResolvedLyrics) {
      loadLyricsForActiveTrack(preloaded.track, mySeq);
    }
    scheduleLyricsPrefetch();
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
    if (!uiSettings.smartTransition || stopAtBoundary() ||
        (get().sleepBoundary === 'queue' && get().playMode === 'repeat-one')) return;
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
      preloadedNext.quality ===
        (isOnlineProviderId(preloadedNext.track.provider)
          ? resolveProviderQuality(state, preloadedNext.track.provider)
          : state.audioQuality) &&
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
    // 随机轮次末尾先锁定本次预加载，再抽取下一首。
    const inFlightKey = String(capturedSeq);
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

    const capturedQuality = isOnlineProviderId(nextTrack.provider)
      ? resolveProviderQuality(state, nextTrack.provider)
      : state.audioQuality;


    const capturedShuffleOrder =
      state.playMode === 'shuffle' && nextShuffleOrder !== state.shuffleOrder
        ? nextShuffleOrder
        : undefined;
    const capturedPreloadGen = preloadGeneration;
    preloadInFlightKey = inFlightKey;

    void fetchTrackLyricsCached(nextTrack);
    void window.qianliAPI.getTrackStream(nextTrack.provider, nextTrack.id, capturedQuality, { preload: true })
      .then((streamRes) => {
        if (capturedSeq !== requestSeq || capturedPreloadGen !== preloadGeneration) return;
        if (!useUiStore.getState().settings.smartTransition) return;
        if (!streamRes.ok || !streamRes.data) return;
        if (shouldSkipPreviewStream(streamRes.data)) {
          return;
        }
        const latestState = get();
        if (latestState.queue[nextIdx]?.uid !== nextTrack.uid) return;
        const latestQuality = isOnlineProviderId(nextTrack.provider)
          ? resolveProviderQuality(latestState, nextTrack.provider)
          : latestState.audioQuality;
        if (latestQuality !== capturedQuality) return;

        const cachedLyrics = getCachedLyrics(nextTrack.uid);
        preloadedNext = {
          forSeq: capturedSeq,
          forTrackUid: currentTrack.uid,
          targetIndex: nextIdx,
          track: nextTrack,
          quality: capturedQuality,
          stream: streamRes.data,
          lyrics: cachedLyrics ?? [],
          lyricsResolved: cachedLyrics !== null,
          nextShuffleOrder: capturedShuffleOrder
        };
        audioEngine.preloadUrl(streamRes.data.streamUrl);
      })
      .catch(() => {});
  }

  async function checkLocalFile(track: UnifiedTrack, selection: number) {
    const revision = requestSeq;
    const paused = pauseRevision;
    const stream = await window.qianliAPI.getTrackStream('local', track.id, get().audioQuality).catch(() => null);
    if (selection !== selectionSeq || revision !== requestSeq || paused !== pauseRevision) return;
    if (!stream?.ok || !stream.data) {
      set({ missingLocalUid: track.uid });
      useUiStore.getState().showToast('文件无法打开，请在本地音乐中重新扫描');
      return;
    }
    if (get().missingLocalUid === track.uid) set({ missingLocalUid: undefined });
    return stream;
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
      sourceId?: string;
      checkedStream?: Awaited<ReturnType<typeof window.qianliAPI.getTrackStream>>;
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

    const requestedQuality = isOnlineProviderId(track.provider)
      ? resolveProviderQuality(prevState, track.provider)
      : prevState.audioQuality;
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
    playbackIntent = 'playing';
    const capturedPause = pauseRevision;
    const capturedSleep = sleepRevision;
    const isPlaybackAllowed = () =>
      mySeq === requestSeq &&
      playbackIntent === 'playing' &&
      capturedPause === pauseRevision &&
      capturedSleep === sleepRevision;
    resetScrobbleCounter(mySeq, track, options.sourceId);
    pendingRestoreSeekMs = 0;
    pendingLoadSeek = null;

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
    setActiveStream();
    loadedTrackUid = track.uid;

    const immediateLyrics =
      cachedPreload && cachedPreload.lyricsResolved
        ? cachedPreload.lyrics
        : getCachedLyrics(track.uid);
    const hasImmediateLyrics = immediateLyrics !== null;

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
      lyrics: hasImmediateLyrics ? immediateLyrics : [],
      lyricsStatus: hasImmediateLyrics ? 'ready' : 'loading',
      lyricsTrackUid: track.uid,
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

    // 未命中内存缓存时立即并发拉取歌词（复用在途预取请求，绝不阻塞音频流首帧起播）
    if (!hasImmediateLyrics) {
      loadLyricsForActiveTrack(track, mySeq);
    }
    scheduleLyricsPrefetch();

    let streamRes: Awaited<ReturnType<typeof window.qianliAPI.getTrackStream>>;
    if (options.checkedStream) {
      streamRes = options.checkedStream;
    } else if (cachedPreload) {
      streamRes = { ok: true, data: cachedPreload.stream };
    } else {
      try {
        streamRes = await window.qianliAPI.getTrackStream(track.provider, track.id, requestedQuality);
      } catch {
        if (mySeq !== requestSeq) return;
        streamRes = { ok: false, error: { code: 'NETWORK_ERROR', message: '获取音源请求失败' } };
      }
    }

    if (mySeq !== requestSeq) return;
    if (!isPlaybackAllowed()) {
      pendingLoadSeek = null;
      if (heldForCrossfade) audioEngine.stopOutgoing(0);
      set({ isLoadingStream: false, isPlaying: false, isTransitioning: false, hasLoadedCurrentTrack: false });
      return;
    }

    if (!streamRes.ok || !streamRes.data) {
      pendingLoadSeek = null;
      if (heldForCrossfade) {
        audioEngine.stopOutgoing(200);
      }
      const errCode = streamRes.error?.code;
      const errMsg = streamRes.error?.message ?? '暂无可用音源';

      // 登录失效或风控限流时立即停止，不自动跳歌放大风控
      if (errCode === 'AUTH_EXPIRED' || errCode === 'RATE_LIMITED') {
        playbackIntent = 'paused';
        set({
          isLoadingStream: false,
          isPlaying: false,
          isTransitioning: false,
          hasLoadedCurrentTrack: false
        });
        useUiStore.getState().showToast(
          errCode === 'AUTH_EXPIRED'
            ? errMsg || '音乐平台登录状态已失效，请重新登录'
            : errMsg || '音乐平台接口触发风控或限流，请稍后再试'
        );
        return;
      }

      await advanceAutomatically('error', { trackTitle: track.title, errMsg, heldForCrossfade });
      return;
    }

    const isPreviewOnly = Boolean(streamRes.data.isPreviewOnly);
    const previewStartMs = isPreviewOnly ? (streamRes.data.previewStartMs ?? 0) : 0;
    const previewEndMs = isPreviewOnly ? (streamRes.data.previewEndMs ?? 0) : 0;

    if (shouldSkipPreviewStream(streamRes.data)) {
      pendingLoadSeek = null;
      await advanceAutomatically('preview-skip', {
        trackTitle: track.title,
        skippedPreviews: options.skippedPreviews,
        previewStartMs,
        previewEndMs,
        heldForCrossfade
      });
      return;
    }

    const userSeekDuringLoad = consumePendingLoadSeek(mySeq);
    const effectiveStartTimeMs =
      userSeekDuringLoad !== undefined
        ? userSeekDuringLoad
        : options.startTimeMs && options.startTimeMs > 0
          ? options.startTimeMs
          : undefined;

    activeStreamQuality = streamRes.data.quality ?? requestedQuality;
    setActiveStream(streamRes.data);
    cacheBypassRetriedForSource = false;
    set({
      isPreviewOnly,
      previewStartMs,
      previewEndMs,
      resolvedQuality: streamRes.data.quality ?? null,
      currentBitrate: streamRes.data.bitrate ?? null,
      isLoadingStream: false,
      hasLoadedCurrentTrack: true,
      ...(userSeekDuringLoad !== undefined ? { currentTimeMs: userSeekDuringLoad } : {})
    });

    if (isPreviewOnly) {
      useUiStore.getState().showToast('当前曲目仅支持 30 秒试听');
    }

    try {
      if (heldForCrossfade && effectiveStartTimeMs !== undefined) {
        audioEngine.stopOutgoing(0);
        await audioEngine.loadAndPlay(
          streamRes.data.streamUrl,
          track,
          effectiveStartTimeMs > 0 ? { startTimeMs: effectiveStartTimeMs } : undefined
        );
      } else if (heldForCrossfade) {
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
          effectiveStartTimeMs !== undefined && effectiveStartTimeMs > 0
            ? { startTimeMs: effectiveStartTimeMs }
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
    if (playbackIntent !== 'playing') {
      set({ isLoadingStream: false, isPlaying: false, isTransitioning: false, hasLoadedCurrentTrack: false });
      return;
    }
    await advanceAutomatically('error', { reason });
  }

  return {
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
    volume: DEFAULT_VOLUME,
    lastNonZeroVolume: DEFAULT_VOLUME,
    playMode: 'list',
    audioQuality: 'exhigh',
    audioQualityByProvider: resolveQualityPreferences(undefined),
    getPreferredQuality(provider) {
      return resolveProviderQuality(get(), provider === 'qq' ? 'qq' : 'netease');
    },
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
    sleepTimerDurationMin: null,
    sleepBoundary: null,
    sleepQuit: false,
    sleepFade: true,

    async init() {
      clearLyricsCache();
      pendingLoadSeek = null;
      activeQueueSourceId = null;
      audioEngine.init({
        onTimeUpdate: (currentTimeMs, durMs) => {
          const state = get();
          const current = state.queue[state.currentIndex];
          if (current?.provider === 'local' && current.uid === loadedTrackUid && !current.durationMs && durMs > 0 && Number.isFinite(durMs)) {
            const fill = (track: UnifiedTrack) => track.uid === current.uid ? { ...track, durationMs: durMs } : track;
            set({queue: state.queue.map(fill)});
            useLibraryStore.setState(s => ({localTracks: s.localTracks.map(fill)}));
          }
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
          finalizeScrobbleOnTrackExit(requestSeq, curTrack);
          if (stopAtBoundary()) finishSleep();
          else void advanceAfterEnded();
        },
        onPlayingChange: (isPlaying) => {
          if (isPlaying) playbackIntent = 'playing';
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
          playbackIntent = 'paused';
          pauseRevision++;
          if (get().isLoadingStream && pendingLoadSeek && pendingLoadSeek.seq === requestSeq) {
            pendingRestoreSeekMs = pendingLoadSeek.timeMs;
            pendingLoadSeek = null;
          }
          audioEngine.pause();
          if (get().isLoadingStream) {
            set({ isLoadingStream: false, isPlaying: false, isTransitioning: false });
          }
        },
        onStreamExpiredRecovery: async (resumeAtSec, ctx) => {
          const expectedSeq = requestSeq;
          const expectedSource = committedSourceRevision;
          const expectedPause = pauseRevision;
          const expectedSleep = sleepRevision;
          const resumeMs = Number.isFinite(resumeAtSec) && resumeAtSec > 0 ? Math.round(resumeAtSec * 1000) : 0;
          if (playbackIntent !== 'playing' && !get().isPlaying) {
            setActiveStream();
            pendingRestoreSeekMs = resumeMs;
            set({ hasLoadedCurrentTrack: false, isPlaying: false, isLoadingStream: false });
            return null;
          }
          playbackIntent = 'playing';
          const current = get().queue[get().currentIndex];
          if (!current) return null;

          const attempt = ctx?.attempt ?? 1;
          const isDecodeOrUnsupported = Boolean(ctx?.isDecodeOrUnsupported);
          const currentQuality =
            activeStreamQuality ??
            get().resolvedQuality ??
            (isOnlineProviderId(current.provider)
              ? resolveProviderQuality(get(), current.provider)
              : get().audioQuality);
          let targetQuality: AudioQuality = currentQuality;
          let downgraded = false;
          let bypassCache = false;

          if (isOnlineProviderId(current.provider)) {
            if (isDecodeOrUnsupported && activeStreamFromCache && !cacheBypassRetriedForSource) {
              // 缓存命中却解码失败时，优先失效并绕过缓存重拉同音质一次，避免误降级或永久命中坏文件
              cacheBypassRetriedForSource = true;
              bypassCache = true;
            } else {
              const fallbackQuality = getNextCompatibleFallbackQuality(current.provider, currentQuality);
              // 首帧解码/格式不支持或二次以上失败时自动降级音质，避免重复拉取不可播编码导致直接跳歌
              if ((isDecodeOrUnsupported && resumeAtSec <= 0) || attempt >= 2) {
                if (fallbackQuality) {
                  targetQuality = fallbackQuality;
                  downgraded = true;
                } else if (attempt >= 2) {
                  return null;
                }
              }
            }
          } else if (attempt >= 2) {
            return null;
          }

          const res = bypassCache
            ? await window.qianliAPI.getTrackStream(current.provider, current.id, targetQuality, { bypassCache: true })
            : await window.qianliAPI.getTrackStream(current.provider, current.id, targetQuality);
          if (expectedSeq !== requestSeq || expectedSource !== committedSourceRevision) return null;
          if (
            playbackIntent !== 'playing' ||
            expectedPause !== pauseRevision ||
            expectedSleep !== sleepRevision
          ) {
            if (resumeMs > 0) {
              pendingRestoreSeekMs = resumeMs;
            }
            setActiveStream();
            set({ hasLoadedCurrentTrack: false, isPlaying: false, isLoadingStream: false });
            return null;
          }
          if (!res.ok || !res.data) return null;

          if (shouldSkipPreviewStream(res.data)) {
            setActiveStream();
            audioEngine.clearSource();
            await advanceAutomatically('preview-skip', {
              trackTitle: current.title,
              previewStartMs: res.data.previewStartMs ?? 0,
              previewEndMs: res.data.previewEndMs ?? 0
            });
            return null;
          }

          const nextResolvedQuality = res.data.quality ?? targetQuality;
          const isPreviewOnly = Boolean(res.data.isPreviewOnly);
          activeStreamQuality = nextResolvedQuality;
          setActiveStream(res.data);
          set({
            isPreviewOnly,
            previewStartMs: isPreviewOnly ? (res.data.previewStartMs ?? 0) : 0,
            previewEndMs: isPreviewOnly ? (res.data.previewEndMs ?? 0) : 0,
            resolvedQuality: res.data.quality ?? null,
            currentBitrate: res.data.bitrate ?? null
          });
          if (downgraded) {
            const fallbackMeta = getAudioQualityMeta(nextResolvedQuality, current.provider);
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
          const explicitActiveProvider = isOnlineProviderId(
            (saved.settings as Partial<typeof saved.settings> | undefined)?.activeProvider
          );
          const restoredSettings = sanitizeAppSettings(saved.settings, fallbackTheme);
          useUiStore.getState().hydrateSettings(restoredSettings, fallbackTheme, explicitActiveProvider);
          syncAudioEngineSettings(restoredSettings);

          const rawSavedQueue = Array.isArray(saved.queue) ? saved.queue : [];
          const savedQueue: UnifiedTrack[] = [];
          const oldToNew: number[] = new Array(rawSavedQueue.length);
          let droppedAny = false;
          for (let i = 0; i < rawSavedQueue.length; i++) {
            const track = rawSavedQueue[i];
            if (track && isProviderId(track.provider)) {
              oldToNew[i] = savedQueue.length;
              savedQueue.push(track);
            } else {
              oldToNew[i] = -1;
              droppedAny = true;
            }
          }

          const rawIndex =
            typeof saved.currentIndex === 'number' && Number.isInteger(saved.currentIndex)
              ? saved.currentIndex
              : -1;
          let restoredIndex = -1;
          let currentDroppedOrClamped = false;
          if (rawIndex >= 0) {
            if (savedQueue.length === 0) {
              restoredIndex = -1;
              currentDroppedOrClamped = true;
            } else if (rawIndex < oldToNew.length) {
              const mapped = oldToNew[rawIndex];
              if (mapped >= 0) {
                restoredIndex = mapped;
              } else {
                restoredIndex = -1;
                currentDroppedOrClamped = true;
              }
            } else {
              restoredIndex = savedQueue.length - 1;
              currentDroppedOrClamped = true;
            }
          }
          const restoredVolume =
            typeof saved.volume === 'number' && Number.isFinite(saved.volume)
              ? Math.min(1, Math.max(0, saved.volume))
              : DEFAULT_VOLUME;

          const restoredTrack = restoredIndex >= 0 ? savedQueue[restoredIndex] : null;
          let restoredTimeMs = 0;
          if (
            !currentDroppedOrClamped &&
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
          let restoredShuffleOrder: number[] = [];
          let shuffleRegenerated = false;
          if (restoredPlayMode === 'shuffle') {
            if (savedQueue.length === 0) {
              restoredShuffleOrder = [];
            } else if (
              Array.isArray(saved.shuffleOrder) &&
              saved.shuffleOrder.length === rawSavedQueue.length &&
              isValidShuffleOrder(saved.shuffleOrder, rawSavedQueue.length)
            ) {
              const mappedOrder: number[] = [];
              for (const oldIdx of saved.shuffleOrder) {
                const newIdx = oldToNew[oldIdx];
                if (newIdx >= 0) mappedOrder.push(newIdx);
              }
              if (mappedOrder.length === savedQueue.length) {
                restoredShuffleOrder = mappedOrder;
              } else {
                restoredShuffleOrder = buildShuffledOrder(savedQueue.length, restoredIndex);
                shuffleRegenerated = true;
              }
            } else {
              restoredShuffleOrder = buildShuffledOrder(savedQueue.length, restoredIndex);
              shuffleRegenerated = true;
            }
          }

          const restoredQualities = resolveQualityPreferences({
            ...sanitizeProviderQualities(saved.audioQualities),
            ...sanitizeProviderQualities(saved.audioQualityByProvider)
          }, saved.audioQuality);
          const activeQuality = restoredQualities[restoredSettings.activeProvider];

          set({
            queue: savedQueue,
            currentIndex: restoredIndex,
            playMode: restoredPlayMode,
            shuffleOrder: restoredShuffleOrder,
            playHistory: [],
            audioQuality: activeQuality,
            audioQualityByProvider: restoredQualities,
            volume: restoredVolume,
            lastNonZeroVolume: restoredVolume > 0 ? restoredVolume : DEFAULT_VOLUME,
            currentTimeMs: restoredTimeMs,
            durationMs: restoredTrack?.durationMs ?? 0,
            hasLoadedCurrentTrack: false,
            previewStartMs: 0,
            previewEndMs: 0
          });
          const postInit = get();
          hasSyncedQueueRef = true;
          trackedQueueRef = postInit.queue;
          trackedShuffleRef = postInit.playMode === 'shuffle' ? postInit.shuffleOrder : null;
          queueVersion = 0;
          ackedQueueVersion = droppedAny || currentDroppedOrClamped || shuffleRegenerated ? -1 : 0;
          applyVolume(restoredVolume);

          if (restoredSettings.autoPlayOnStartup && restoredIndex >= 0) {
            shouldAutoPlay = true;
            autoPlayIndex = restoredIndex;
            autoPlayStartMs = restoredTimeMs;
          }
        } else {
          resetQueueTracking();
          syncAudioEngineSettings(DEFAULT_APP_SETTINGS);
          applyVolume(get().volume);
        }
      } catch {
        resetQueueTracking();
        syncAudioEngineSettings(DEFAULT_APP_SETTINGS);
        applyVolume(get().volume);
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
          void applyOutput(state.settings.audioOutputDeviceId);
        }
        if (state.settings.audioCacheMaxMb !== prevState.settings.audioCacheMaxMb) {
          if (typeof window !== 'undefined') {
            void window.qianliAPI?.setAudioCacheMaxMb?.(state.settings.audioCacheMaxMb)
              .then((res) => {
                if (!res.ok) useUiStore.getState().showToast('调整缓存上限失败');
              })
              .catch(() => useUiStore.getState().showToast('调整缓存上限失败'));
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

    previousQueue: null,
    restoreQueue(snapshot) {
      if (!snapshot?.queue?.length) return;
      const queue = snapshot.queue.map(track => track.provider === 'local' && track.coverUrl
        ? { ...track, coverUrl: restoredLocalCoverUrl(track.id, window.qianliAPI?.localCoverPort) } : track);
      const currentIndex = Math.max(0, Math.min(queue.length - 1, snapshot.currentIndex));
      const durationMs = queue[currentIndex].durationMs;
      const time = Math.max(0, Math.min(snapshot.currentTimeMs, durationMs || snapshot.currentTimeMs));
      get().clearQueue();
      pendingRestoreSeekMs = time;
      pendingLoadSeek = null;
      activeQueueSourceId = null;
      set({
        queue, currentIndex, durationMs, playMode: snapshot.playMode,
        shuffleOrder: snapshot.playMode === 'shuffle' && !isValidShuffleOrder(snapshot.shuffleOrder, queue.length)
          ? buildShuffledOrder(queue.length, currentIndex) : snapshot.shuffleOrder,
        currentTimeMs: time, isPlaying: false, hasLoadedCurrentTrack: false, isFmQueue: false, fmQueueProvider: null
      });
      schedulePersist();
      useUiStore.getState().showToast('已恢复队列 · ' + queue.length + ' 首');
    },

    async playTrack(track, replaceQueue, options) {
      const selection = ++selectionSeq;
      let checkedStream;
      if (track.provider === 'local') {
        checkedStream = await checkLocalFile(track, selection);
        if (!checkedStream || selection !== selectionSeq) return;
      }
      const prevState = get();
      if (options?.isFmQueue && prevState.sleepBoundary === 'queue') get().setSleepTimer(null);
      const prevTrackUid =
        prevState.currentIndex >= 0 ? (prevState.queue[prevState.currentIndex]?.uid ?? null) : null;
      const libraryState = useLibraryStore.getState();
      const nextIsFmQueue =
        options?.isFmQueue !== undefined
          ? options.isFmQueue
          : Boolean(
              replaceQueue &&
                replaceQueue.length > 0 &&
                (replaceQueue === libraryState.fmTracks ||
                  ONLINE_PROVIDERS.some((p) => replaceQueue === libraryState.fmTracksByProvider?.[p]))
            );
      const nextFmQueueProvider: OnlineProviderId | null = nextIsFmQueue
        ? isOnlineProviderId(track.provider)
          ? track.provider
          : (libraryState.fmProvider ?? 'netease')
        : null;
      let nextQueue = replaceQueue ? [...replaceQueue] : enqueueTrack(prevState.queue, track);
      if (replaceQueue) {
        activeQueueSourceId = normalizeNumericSourceId(options?.sourceId);
      }
      let idx = nextQueue.findIndex((t) => t.uid === track.uid);
      if (idx < 0) {
        nextQueue = [track, ...nextQueue];
        idx = 0;
      }
      invalidatePreload();
      const nextShuffleOrder =
        prevState.playMode === 'shuffle' ? buildShuffledOrder(nextQueue.length, idx) : [];
      set({
        ...(replaceQueue && prevState.queue.length && (prevState.queue.length !== nextQueue.length ||
          prevState.queue.some((t, i) => t.uid !== nextQueue[i]?.uid)) ? {previousQueue: queueSnapshot(prevState)} : {}),
        queue: nextQueue,
        isFmQueue: nextIsFmQueue,
        fmQueueProvider: nextFmQueueProvider,
        consecutiveFailures: 0,
        shuffleOrder: nextShuffleOrder
      });
      await playIndexInternal(idx, {
        checkedStream, resetFailures: true,
        fromTrackUid: prevTrackUid,
        skipFmReplenish: options?.skipFmReplenish,
        sourceId: options?.sourceId
      });
    },

    async playIndex(index) {
      const track = get().queue[index];
      const selection = ++selectionSeq;
      if (track?.provider === 'local') {
        const checkedStream = await checkLocalFile(track, selection);
        if (!checkedStream || selection !== selectionSeq || get().queue[index]?.uid !== track.uid) return;
        await playIndexInternal(index, { resetFailures: true, checkedStream });
        return;
      }
      await playIndexInternal(index, { resetFailures: true });
    },

    ensureCurrentTrackLyrics() {
      const { queue, currentIndex, lyricsStatus, lyricsTrackUid } = get();
      const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
      if (!currentTrack) return;

      const isMatched = lyricsTrackUid === currentTrack.uid;
      if (isMatched && (lyricsStatus === 'loading' || lyricsStatus === 'ready')) {
        return;
      }

      const cached = getCachedLyrics(currentTrack.uid);
      if (cached !== null) {
        set({
          lyrics: cached,
          lyricsStatus: 'ready',
          lyricsTrackUid: currentTrack.uid
        });
        return;
      }

      const expectedSeq = requestSeq;
      set({
        lyrics: [],
        lyricsStatus: 'loading',
        lyricsTrackUid: currentTrack.uid
      });
      loadLyricsForActiveTrack(currentTrack, expectedSeq);
    },

    addToQueue(track) {
      const { queue, currentIndex, playMode, shuffleOrder } = get();
      const existing = queue.findIndex(item => item.uid === track.uid);
      if (existing >= 0) {
        useUiStore.getState().showToast(`已在队列第 ${existing + 1} 首 · ${track.title}`);
        return;
      }
      const next = enqueueTrack(queue, track);
      if (next.length !== queue.length) invalidatePreload();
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
      return get().isFmQueue ? get().appendQueuePage(tracks) : 0;
    },

    appendQueuePage(tracks) {
      if (!Array.isArray(tracks) || tracks.length === 0) return 0;
      const state = get();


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

    setFmQueueMode(active, provider) {
      if (!active) {
        if (provider && get().fmQueueProvider && get().fmQueueProvider !== provider) {
          return;
        }
        if (get().isFmQueue || get().fmQueueProvider !== null) {
          set({ isFmQueue: false, fmQueueProvider: null });
        }
        return;
      }
      const nextProvider = provider ?? get().fmQueueProvider ?? useUiStore.getState().activeProvider;
      if (!get().isFmQueue || get().fmQueueProvider !== nextProvider) {
        set({ isFmQueue: true, fmQueueProvider: nextProvider });
      }
    },

    syncActiveProviderQuality(provider) {
      set((s) => {
        const nextQuality = clampQualityForProvider(provider, s.audioQualityByProvider[provider]);
        return {
          audioQuality: nextQuality,
          audioQualityByProvider:
            s.audioQualityByProvider[provider] === nextQuality
              ? s.audioQualityByProvider
              : { ...s.audioQualityByProvider, [provider]: nextQuality }
        };
      });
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
      if (next.currentIndex >= 0) {
        scheduleLyricsPrefetch();
      }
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
      if (next.currentIndex >= 0) {
        scheduleLyricsPrefetch();
      }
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
        pendingRestoreSeekMs = 0;
        pendingLoadSeek = null;
        loadedTrackUid = null;
        abortAmbientExtraction();
        setActiveStream();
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
        ...(nextQueue.length === 0 && !options?.preserveFmQueue ? { fmQueueProvider: null } : {}),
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
              lyricsStatus: 'idle',
              lyricsTrackUid: null
            }
          : nextQueue.length === 0
            ? { isPlaying: false }
            : {})
      });
      schedulePersist();
    },

    clearQueue(provider) {
      if (provider && !get().queue.some(track => track.provider === provider)) return;
      if (get().queue.length) set({ previousQueue: queueSnapshot(get()) });
      if (get().sleepBoundary) get().setSleepTimer(null);
      if (!provider) {
        requestSeq++;
        pendingRestoreSeekMs = 0;
        pendingLoadSeek = null;
        activeQueueSourceId = null;
        loadedTrackUid = null;
        clearLyricsPrefetchTimer();
        invalidatePreload();
        abortAmbientExtraction();
        setActiveStream();
        audioEngine.clearSource();
        set({
          queue: [],
          currentIndex: -1,
          isFmQueue: false,
          fmQueueProvider: null,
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
          lyricsStatus: 'idle',
          lyricsTrackUid: null,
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
      clearLyricsPrefetchTimer();
      invalidatePreload();
      if (clearedCurrent) {
        requestSeq++;
        pendingRestoreSeekMs = 0;
        pendingLoadSeek = null;
        loadedTrackUid = null;
        abortAmbientExtraction();
        setActiveStream();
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
        ...(clearedCurrent || nextQueue.length === 0 ? { isFmQueue: false, fmQueueProvider: null } : {}),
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
              lyricsStatus: 'idle',
              lyricsTrackUid: null,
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
      const currentTrack = queue[currentIndex];
      if (get().isPlaying) {
        playbackIntent = 'paused';
        pauseRevision++;
      } else if (
        currentTrack && isOnlineProviderId(currentTrack.provider) && !activeStreamFromCache &&
        activeStreamExpiresAt > 0 && activeStreamExpiresAt <= Date.now() + 5_000
      ) {
        void playIndexInternal(currentIndex, {
          resetFailures: true,
          startTimeMs: get().currentTimeMs,
          recordHistory: false
        });
        return;
      } else {
        playbackIntent = 'playing';
      }
      audioEngine.togglePlay();
    },

    async nextTrack() {
      let curState = get();
      const fmProvider = resolveFmQueueProvider(curState);
      if (
        curState.isFmQueue &&
        isAtEndOfQueueRound(curState) &&
        !useAuthStore.getState().statuses[fmProvider]?.expired
      ) {
        const current = capturePlayback();
        await useLibraryStore.getState().fetchPersonalFm(true, fmProvider);
        if (!current() || !get().isFmQueue) return;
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
      scrobbleLastTimeMs = null;
      const clamped = Math.max(0, timeMs);
      if (!get().hasLoadedCurrentTrack) {
        if (get().currentIndex >= 0) {
          if (get().isLoadingStream) {
            pendingLoadSeek = { seq: requestSeq, timeMs: clamped };
          } else {
            pendingRestoreSeekMs = clamped;
          }
          set({ currentTimeMs: clamped });
          if (useUiStore.getState().settings.rememberProgress) {
            schedulePersist();
          }
        }
        return;
      }
      pendingRestoreSeekMs = 0;
      audioEngine.seek(clamped);
      set({ currentTimeMs: clamped });
      if (useUiStore.getState().settings.rememberProgress) {
        schedulePersist();
      }
    },

    setVolume(volume) {
      if (!Number.isFinite(volume)) return;
      const v = Math.min(1, Math.max(0, volume));
      applyVolume(v);
      set((s) => ({
        volume: v,
        lastNonZeroVolume: v > 0 ? v : s.lastNonZeroVolume
      }));
      schedulePersist();
    },

    async setAudioQuality(quality, provider) {
      const playingProvider = get().queue[get().currentIndex]?.provider;
      const targetProvider = provider ?? (isOnlineProviderId(playingProvider) ? playingProvider : 'netease');
      const clampedQuality = clampQualityForProvider(targetProvider, quality);
      const meta = getProviderQualityMeta(targetProvider, clampedQuality);
      const prevQuality = resolveProviderQuality(get(), targetProvider);
      const { queue, currentIndex, hasLoadedCurrentTrack } = get();
      const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
      const matchesCurrentTrack = Boolean(
        currentTrack && hasLoadedCurrentTrack && isOnlineProviderId(currentTrack.provider) && currentTrack.provider === targetProvider
      );

      if (prevQuality === clampedQuality && get().audioQualityByProvider[targetProvider] === clampedQuality) {
        if (matchesCurrentTrack) qualityRequestSeq++;
        return;
      }
      invalidatePreload();

      const applyQualityState = () => {
        set((s) => ({
          audioQualityByProvider: { ...s.audioQualityByProvider, [targetProvider]: clampedQuality },
          ...(targetProvider === useUiStore.getState().activeProvider ? { audioQuality: clampedQuality } : {})
        }));
      };

      if (!matchesCurrentTrack || !currentTrack) {
        applyQualityState();
        schedulePersist();
        const providerDescriptor = getProviderDescriptor(targetProvider);
        useUiStore
          .getState()
          .showToast(
            currentTrack?.provider === 'local'
              ? `${providerDescriptor.name}默认音质已设为 ${meta.label}（本地曲目按原文件播放）`
              : currentTrack && isOnlineProviderId(currentTrack.provider) && currentTrack.provider !== targetProvider
                ? `${providerDescriptor.name}默认音质已设为 ${meta.label}（下次播放该平台曲目时生效）`
                : `默认音质已设为 ${meta.label}`
          );
        return;
      }

      const mySeq = requestSeq;
      const qualitySeq = ++qualityRequestSeq;
      // 换源期间沿用当前音源的播放控制，首次加载才锁定播放键。

      let streamRes: Awaited<ReturnType<typeof window.qianliAPI.getTrackStream>>;
      try {
        streamRes = await window.qianliAPI.getTrackStream(currentTrack.provider, currentTrack.id, clampedQuality);
      } catch {
        streamRes = { ok: false, error: { code: 'NETWORK_ERROR', message: '切换音质失败，保持当前音源' } };
      }
      if (mySeq !== requestSeq || qualitySeq !== qualityRequestSeq) return;

      if (!streamRes.ok || !streamRes.data) {
        useUiStore.getState().showToast(streamRes.error?.message ?? '切换音质失败，保持当前音源');
        return;
      }

      const actualQuality = streamRes.data.quality ?? null;
      const isPreviewOnly = Boolean(streamRes.data.isPreviewOnly);
      if (isPreviewOnly && !get().isPreviewOnly && get().hasLoadedCurrentTrack) {
        useUiStore.getState().showToast('该音质仅支持试听，已保留当前完整音源');
        return;
      }
      // 只有真正换源才废弃旧恢复任务，音质请求失败时原音源仍可恢复。
      committedSourceRevision++;
      activeStreamQuality = actualQuality ?? clampedQuality;
      setActiveStream(streamRes.data);
      cacheBypassRetriedForSource = false;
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
        if (mySeq !== requestSeq || qualitySeq !== qualityRequestSeq) return;
        applyQualityState();
        schedulePersist();
        const brLabel = streamRes.data.bitrate ? ` · ${Math.round(streamRes.data.bitrate / 1000)}k` : '';
        const actualMeta = actualQuality ? getProviderQualityMeta(targetProvider, actualQuality) : null;
        const providerDescriptor = getProviderDescriptor(targetProvider);
        const providerSupported = providerDescriptor.capabilities.playback.qualities.includes(quality);
        const fallbackNote =
          !providerSupported && actualMeta
            ? `（${providerDescriptor.shortName}已自动兼容 ${actualMeta.label}${brLabel}）`
            : actualMeta && actualQuality !== clampedQuality
              ? clampedQuality === 'vivid'
                ? `（桌面端已自动兼容 ${actualMeta.label}${brLabel}）`
                : `（当前曲目最高 ${actualMeta.label}${brLabel}）`
              : brLabel
                ? `（${brLabel.slice(3)}）`
                : '';
        useUiStore.getState().showToast(`音质已切换至 ${meta.label}${fallbackNote}`);
      } catch {
        if (mySeq !== requestSeq || qualitySeq !== qualityRequestSeq) return;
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
      if (currentIndex >= 0) {
        scheduleLyricsPrefetch();
      }
      schedulePersist();
      useUiStore.getState().showToast(`播放模式：${labels[next]}`);
    },

    setSleepTimer(minutes, quit = false, fade = true) {
      const ui = useUiStore.getState();
      if (minutes === 'track' || minutes === 'queue') {
        if (get().currentIndex < 0) {
          ui.showToast('请先选择要播放的歌曲');
          return;
        }
        if (minutes === 'queue' && get().isFmQueue) {
          ui.showToast(get().fmQueueProvider === 'qq' ? '私人雷达没有固定终点，请选择播完本首' : '私人 FM 没有固定终点，请选择播完本首');
          return;
        }
      } else if (minutes !== null) {
        if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
          return;
        }
      }

      clearSleepTimerHandle();
      applyVolume(get().volume);
      const wasActive = Boolean(get().sleepBoundary || get().sleepTimerEndAt);
      set({
        sleepBoundary: null,
        sleepQuit: quit,
        sleepFade: fade,
        sleepTimerEndAt: null,
        sleepTimerDurationMin: null
      });
      const action = quit ? '退出浅璃' : '暂停播放';
      if (minutes === 'track' || minutes === 'queue') {
        set({ sleepBoundary: minutes });
        invalidatePreload();
        ui.showToast((minutes === 'track' ? '本首结束后' : '队列结束后') + action);
        return;
      }
      if (minutes === null) {
        if (wasActive) ui.showToast('已关闭睡眠定时');
        return;
      }
      const durationMs = Math.max(1000, Math.min(86400000, Math.round(minutes * 60000)));
      const endAt = Date.now() + durationMs;
      set({ sleepTimerEndAt: endAt, sleepTimerDurationMin: durationMs / 60000 });
      ui.showToast('睡眠定时已开启 · ' + Math.ceil(durationMs / 60000) + ' 分钟后' + action);
      if (fade) {
        sleepFadeTimer = setInterval(() => {
          const gain = Math.max(0, Math.min(1, (endAt - Date.now()) / 15000));
          if (sleepGain !== gain) {
            sleepGain = gain;
            applyVolume(get().volume);
          }
        }, 500);
      }
      sleepTimerHandle = setTimeout(finishSleep, durationMs);
    },

    flushPersist() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (typeof window === 'undefined' || !window.qianliAPI) return false;
      if (!window.qianliAPI.saveStateSync && !window.qianliAPI.saveStateMetaSync) {
        void persistCurrentStateAsync();
        return true;
      }

      const { version, queueDirty } = syncQueueVersionFromState(usePlayerStore.getState());
      const hasMetaSync = typeof window.qianliAPI.saveStateMetaSync === 'function';

      if (!queueDirty && hasMetaSync) {
        try {
          const metaRes = window.qianliAPI.saveStateMetaSync!(buildPersistedMetaState(version));
          if (metaRes?.saved) return true;
          if (!metaRes?.needsFullQueue) {
            reportSaveFailure();
            return false;
          }
        } catch {
          reportSaveFailure();
          return false;
        }
      }

      if (!window.qianliAPI.saveStateSync) {
        void persistCurrentStateAsync();
        return true;
      }

      const payload = buildPersistedState();
      try {
        const ok = hasMetaSync
          ? Boolean(window.qianliAPI.saveStateSync(payload, version))
          : Boolean(window.qianliAPI.saveStateSync(payload));
        if (!ok) reportSaveFailure();
        else if (version > ackedQueueVersion) ackedQueueVersion = version;
        return ok;
      } catch {
        reportSaveFailure();
        return false;
      }
    },

    async persistNow() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (typeof window === 'undefined' || !window.qianliAPI) return false;
      if (typeof window.qianliAPI.saveState === 'function') {
        return persistCurrentStateAsync();
      }
      if (
        typeof window.qianliAPI.saveStateSync === 'function' ||
        typeof window.qianliAPI.saveStateMetaSync === 'function'
      ) {
        return get().flushPersist();
      }
      return false;
    },

    cancelScheduledPersist() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
    }
  };
});
