import { create } from 'zustand';
import type { LyricLine, PlayMode, UnifiedTrack } from '@shared/types';
import { audioEngine } from '@renderer/audio/audio-engine';
import { extractAmbientColors } from '@renderer/audio/cover-palette';
import { computeNextIndex, enqueueTrack, recordPlaybackFailure } from './queue-logic';
import { useUiStore } from './ui-store';

interface PlayerStore {
  queue: UnifiedTrack[];
  currentIndex: number;
  isPlaying: boolean;
  isLoadingStream: boolean;
  hasLoadedCurrentTrack: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  playMode: PlayMode;
  isPreviewOnly: boolean;
  lyrics: LyricLine[];
  consecutiveFailures: number;

  init(): Promise<void>;
  playTrack(track: UnifiedTrack, replaceQueue?: UnifiedTrack[]): Promise<void>;
  playIndex(index: number): Promise<void>;
  addToQueue(track: UnifiedTrack): void;
  removeFromQueue(uid: string): void;
  clearQueue(): void;
  togglePlay(): void;
  nextTrack(): Promise<void>;
  prevTrack(): Promise<void>;
  seek(timeMs: number): void;
  setVolume(volume: number): void;
  cyclePlayMode(): void;
  persistCurrentState(): void;
}

let requestSeq = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let unsubTheme: (() => void) | null = null;

function schedulePersist(state: PlayerStore) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (typeof window === 'undefined') return;
    void window.qianliAPI?.saveState({
      queue: state.queue.slice(0, 200),
      currentIndex: state.currentIndex,
      playMode: state.playMode,
      volume: state.volume,
      theme: useUiStore.getState().theme
    });
  }, 500);
}

export const usePlayerStore = create<PlayerStore>((set, get) => ({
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
  consecutiveFailures: 0,

  async init() {
    async function handleTrackFailure(reason: string) {
      const { nextCount, shouldTripCircuit } = recordPlaybackFailure(get().consecutiveFailures);
      set({ consecutiveFailures: nextCount, isLoadingStream: false, isPlaying: false, hasLoadedCurrentTrack: false });
      if (shouldTripCircuit || get().queue.length <= 1) {
        useUiStore.getState().showToast(`${reason}（连续失败已暂停）`);
        return;
      }
      useUiStore.getState().showToast(`${reason}，自动切换下一首`);
      await get().nextTrack();
    }

    audioEngine.init({
      onTimeUpdate: (currentTimeMs, durMs) => {
        set((s) => ({
          currentTimeMs,
          durationMs: durMs > 0 ? durMs : s.durationMs
        }));
      },
      onEnded: () => {
        void get().nextTrack();
      },
      onPlayingChange: (isPlaying) =>
        set((s) => ({
          isPlaying,
          ...(isPlaying ? { consecutiveFailures: 0 } : {})
        })),
      onStreamExpiredRecovery: async () => {
        const expectedSeq = requestSeq;
        const current = get().queue[get().currentIndex];
        if (!current) return null;
        const res = await window.qianliAPI.getTrackStream(current.provider, current.id);
        if (expectedSeq !== requestSeq) return null;
        return res.ok && res.data ? res.data.streamUrl : null;
      },
      onFatalError: (msg) => {
        void handleTrackFailure(msg);
      },
      onNext: () => void get().nextTrack(),
      onPrev: () => void get().prevTrack()
    });

    const loaded = await window.qianliAPI.loadState();
    if (loaded.ok && loaded.data) {
      const saved = loaded.data;
      useUiStore.getState().setTheme(saved.theme ?? 'dark');
      const savedQueue = Array.isArray(saved.queue) ? saved.queue : [];
      const rawIndex =
        typeof saved.currentIndex === 'number' && Number.isFinite(saved.currentIndex)
          ? saved.currentIndex
          : -1;
      const restoredIndex =
        savedQueue.length === 0
          ? -1
          : rawIndex >= 0
            ? Math.min(Math.max(0, rawIndex), savedQueue.length - 1)
            : -1;
      set({
        queue: savedQueue,
        currentIndex: restoredIndex,
        playMode: saved.playMode ?? 'list',
        volume: typeof saved.volume === 'number' ? saved.volume : 0.72,
        hasLoadedCurrentTrack: false
      });
      audioEngine.setVolume(typeof saved.volume === 'number' ? saved.volume : 0.72);
    } else {
      audioEngine.setVolume(get().volume);
    }

    // 主题变更后同步防抖持久化，保持 ui-store 与 player-store 解耦
    unsubTheme?.();
    unsubTheme = useUiStore.subscribe((state, prevState) => {
      if (state.theme !== prevState.theme) {
        schedulePersist(get());
      }
    });
  },

  async playTrack(track, replaceQueue) {
    let nextQueue = replaceQueue ? [...replaceQueue] : enqueueTrack(get().queue, track);
    let idx = nextQueue.findIndex((t) => t.uid === track.uid);
    if (idx < 0) {
      nextQueue = [track, ...nextQueue];
      idx = 0;
    }
    set({ queue: nextQueue, consecutiveFailures: 0 });
    await get().playIndex(idx);
  },

  async playIndex(index) {
    const queue = get().queue;
    const track = queue[index];
    if (!track) return;

    const mySeq = ++requestSeq;
    audioEngine.prepareLoad();
    set({
      currentIndex: index,
      currentTimeMs: 0,
      durationMs: track.durationMs,
      isLoadingStream: true,
      hasLoadedCurrentTrack: false,
      isPreviewOnly: Boolean(track.isPreviewOnly),
      lyrics: []
    });
    schedulePersist(get());

    void extractAmbientColors(track.coverUrl, track.provider).then((colors) => {
      if (mySeq === requestSeq) useUiStore.getState().setAmbientColors(colors);
    });

    const [streamRes, lyricsRes] = await Promise.all([
      window.qianliAPI.getTrackStream(track.provider, track.id),
      window.qianliAPI.getTrackLyrics(track.provider, track.id)
    ]);

    if (mySeq !== requestSeq) return;

    if (lyricsRes.ok && lyricsRes.data) {
      set({ lyrics: lyricsRes.data });
    }

    if (!streamRes.ok || !streamRes.data) {
      const { nextCount, shouldTripCircuit } = recordPlaybackFailure(get().consecutiveFailures);
      set({
        consecutiveFailures: nextCount,
        isLoadingStream: false,
        isPlaying: false,
        hasLoadedCurrentTrack: false
      });
      const errMsg = streamRes.error?.message ?? '暂无可用音源';
      if (shouldTripCircuit || get().queue.length <= 1) {
        useUiStore.getState().showToast(`${track.title}：${errMsg}`);
        return;
      }
      useUiStore.getState().showToast(`${track.title} 不可播，自动跳下一首`);
      await get().nextTrack();
      return;
    }

    set({
      isPreviewOnly: streamRes.data.isPreviewOnly,
      isLoadingStream: false,
      hasLoadedCurrentTrack: true
    });

    try {
      await audioEngine.loadAndPlay(streamRes.data.streamUrl, track);
    } catch (err) {
      if (mySeq !== requestSeq) return;
      set({ isPlaying: false });
      if (err instanceof Error && err.name === 'NotAllowedError') {
        useUiStore.getState().showToast('自动播放受限，请点击播放继续');
      }
    }
  },

  addToQueue(track) {
    const next = enqueueTrack(get().queue, track);
    set({ queue: next });
    schedulePersist(get());
    useUiStore.getState().showToast(`已加入队列 · ${track.title}`);
  },

  removeFromQueue(uid) {
    const { queue, currentIndex } = get();
    const idx = queue.findIndex((t) => t.uid === uid);
    if (idx < 0) return;
    const nextQueue = queue.filter((t) => t.uid !== uid);
    let nextIdx = currentIndex;
    const removingCurrent = idx === currentIndex;
    if (idx < currentIndex) {
      nextIdx = currentIndex - 1;
    } else if (removingCurrent) {
      requestSeq++;
      audioEngine.prepareLoad();
      nextIdx = Math.min(currentIndex, nextQueue.length - 1);
    }
    set({
      queue: nextQueue,
      currentIndex: nextIdx,
      ...(removingCurrent
        ? {
            isPlaying: false,
            isLoadingStream: false,
            hasLoadedCurrentTrack: false,
            currentTimeMs: 0,
            lyrics: [],
            ...(nextQueue.length === 0 ? { durationMs: 0 } : {})
          }
        : nextQueue.length === 0
          ? { isPlaying: false }
          : {})
    });
    schedulePersist(get());
  },

  clearQueue() {
    requestSeq++;
    audioEngine.prepareLoad();
    set({
      queue: [],
      currentIndex: -1,
      isPlaying: false,
      isLoadingStream: false,
      hasLoadedCurrentTrack: false,
      lyrics: [],
      currentTimeMs: 0,
      durationMs: 0
    });
    schedulePersist(get());
  },

  togglePlay() {
    const { queue, currentIndex, hasLoadedCurrentTrack, isLoadingStream } = get();
    if (queue.length === 0 || isLoadingStream) return;
    if (currentIndex < 0) {
      void get().playIndex(0);
      return;
    }
    // 仅在队列刚恢复、尚未向 <audio> 加载音源时触发首次拉流，避免 0s 处暂停后误重新加载
    if (!hasLoadedCurrentTrack) {
      void get().playIndex(currentIndex);
      return;
    }
    audioEngine.togglePlay();
  },

  async nextTrack() {
    const { queue, currentIndex, playMode } = get();
    const nextIdx = computeNextIndex(currentIndex, queue.length, playMode, 1);
    if (nextIdx >= 0) await get().playIndex(nextIdx);
  },

  async prevTrack() {
    const { queue, currentIndex, playMode } = get();
    const prevIdx = computeNextIndex(currentIndex, queue.length, playMode, -1);
    if (prevIdx >= 0) await get().playIndex(prevIdx);
  },

  seek(timeMs) {
    audioEngine.seek(timeMs);
    set({ currentTimeMs: timeMs });
  },

  setVolume(volume) {
    const v = Math.min(1, Math.max(0, volume));
    audioEngine.setVolume(v);
    set({ volume: v });
    schedulePersist(get());
  },

  cyclePlayMode() {
    const order: PlayMode[] = ['list', 'shuffle', 'repeat-one'];
    const labels: Record<PlayMode, string> = { list: '列表顺序循环', shuffle: '双平台随机混排', 'repeat-one': '单曲循环' };
    const next = order[(order.indexOf(get().playMode) + 1) % order.length];
    set({ playMode: next });
    schedulePersist(get());
    useUiStore.getState().showToast(`播放模式：${labels[next]}`);
  },

  persistCurrentState() {
    schedulePersist(get());
  }
}));
