import { EQ_BAND_FREQUENCIES, sanitizeEqBands, sanitizePlaybackRate } from '@shared/audio-eq';
import type { UnifiedTrack } from '@shared/types';
import {
  PRE_DUCK_DURATION_MS,
  PRE_DUCK_HIGH_SHELF_DB,
  PRE_DUCK_TARGET_GAIN,
  TAIL_QUIET_RMS_DB,
  TAIL_SILENCE_RMS_DB,
  TRANSITION_CURVE_POINTS,
  buildRampCurve,
  buildTransitionCurves,
  computeRmsDb,
  computeTransitionFrame,
  type TransitionMode
} from './smart-transition';

export interface AudioRecoveryContext {
  resumeAtSec: number;
  attempt: number;
  errorCode: number | null;
  isDecodeOrUnsupported: boolean;
}

export interface TailMonitorSnapshot {
  currentTimeMs: number;
  durationMs: number;
  remainingMs: number;
  smoothedRmsDb: number | null;
  quietStreakMs: number;
  silenceStreakMs: number;
}

export interface AudioEngineCallbacks {
  onTimeUpdate(currentMs: number, durationMs: number): void;
  onTailMonitor?(snapshot: TailMonitorSnapshot): void;
  onEnded(): void;
  onPlayingChange(isPlaying: boolean): void;
  onPlaybackStarted?(): void;
  onTransitionStateChange?(isTransitioning: boolean): void;
  onStreamExpiredRecovery(resumeAtSec: number, context?: AudioRecoveryContext): Promise<string | null>;
  onFatalError(message: string): void;
  onPlayRequest?(): void;
  onPauseRequest?(): void;
  onNext(): void;
  onPrev(): void;
}

interface DeckAudioNodes {
  source: MediaElementAudioSourceNode;
  lowShelf: BiquadFilterNode;
  highShelf: BiquadFilterNode;
  gain: GainNode;
  analyser: AnalyserNode | null;
}

interface DeckRampTracker {
  startAtMs: number;
  durationMs: number;
  fromGain: number;
  toGain: number;
  fromHighShelfDb: number;
  toHighShelfDb: number;
}

const MAX_RECOVERY_ATTEMPTS = 3;
const POSITION_SYNC_INTERVAL_MS = 1000;
const FADE_TICK_MS = 16;
const TAIL_MONITOR_INTERVAL_MS = 80;
const TAIL_MONITOR_WINDOW_MS = 22_000;
const INCOMING_READY_TIMEOUT_MS = 900;
const CURVE_START_LEAD_SEC = 0.005;
const LOUDNESS_SAMPLE_INTERVAL_MS = 250;
const LOUDNESS_WARMUP_SAMPLES = 8000 / LOUDNESS_SAMPLE_INTERVAL_MS;
const LOUDNESS_STEP_DB = 0.25 * LOUDNESS_SAMPLE_INTERVAL_MS / 1000;
const LOUDNESS_TARGET_DBFS = -16;
const LOUDNESS_MIN_GAIN_DB = -6;
const LOUDNESS_MAX_GAIN_DB = 4;
const LOUDNESS_MIN_LINEAR_GAIN = 0.501;
const LOUDNESS_MAX_LINEAR_GAIN = 1.585;
const LOUDNESS_SILENCE_GATE_DB = -55;

type SinkCapableElement = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

type SinkCapableAudioContext = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function getAudioContextCtor(): typeof AudioContext | null {
  const g = globalThis as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

export class AudioEngine {
  private audio: HTMLAudioElement | null = null;
  private spareAudio: HTMLAudioElement | null = null;
  private outgoingAudio: HTMLAudioElement | null = null;
  private preloadedUrl: string | null = null;
  private callbacks: AudioEngineCallbacks | null = null;
  private recoveryAttempts = 0;
  private srcSeq = 0;
  private hasActiveSource = false;
  private pendingResumeSec: number | null = null;
  private userPausedDuringRecovery = false;
  private playIntentSeq = 0;
  private pendingLoadedMetadataCleanup: (() => void) | null = null;
  private lastPositionSyncAt = 0;
  private targetVolume = 1;
  private fallbackOutgoingGain = 1;
  private fadeEnabled = false;
  private fadeTimer: ReturnType<typeof setInterval> | null = null;
  private fadeCompleteTimer: ReturnType<typeof setTimeout> | null = null;
  private idleSuspendTimer: ReturnType<typeof setTimeout> | null = null;
  private isFadingOut = false;

  // Web Audio API 采样级双音轨混音图（音频线程执行，免受 JS 卡顿与后台节流影响）
  private audioCtx: AudioContext | null = null;
  private mixBus: GainNode | null = null;
  private eqNodes: BiquadFilterNode[] = [];
  private loudnessGain: GainNode | null = null;
  private loudnessAnalyser: AnalyserNode | null = null;
  private masterGain: GainNode | null = null;
  private deckNodes = new WeakMap<HTMLAudioElement, DeckAudioNodes>();
  private deckRampTrackers = new WeakMap<HTMLAudioElement, DeckRampTracker>();
  private webAudioFailed = false;

  // 10 段均衡器、响度均衡、倍速与输出设备状态
  private eqEnabled = false;
  private eqBands: number[] = new Array<number>(EQ_BAND_FREQUENCIES.length).fill(0);
  private loudnessNormEnabled = false;
  private loudnessTimer: ReturnType<typeof setInterval> | null = null;
  private loudnessTimeDomainBuf: Float32Array<ArrayBuffer> | null = null;
  private loudnessPowerSum = 0;
  private loudnessSamples = 0;
  private loudnessCorrectionDb = 0;
  private playbackRate = 1;
  private outputDeviceId = '';

  // 智能过渡（双音轨采样级混音 + 低频避让 + 实时尾奏监测）状态
  private smartTransitionEnabled = false;
  private isCrossfading = false;
  private crossfadeTimer: ReturnType<typeof setInterval> | null = null;
  private outgoingFadeTimer: ReturnType<typeof setInterval> | null = null;
  private outgoingCleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private crossfadeCompleteTimer: ReturnType<typeof setTimeout> | null = null;
  private preDuckTimer: ReturnType<typeof setInterval> | null = null;
  private crossfadeStartAt = 0;
  private crossfadeOutgoingDurationMs = 0;
  private crossfadeIncomingDurationMs = 0;
  private crossfadeOutgoingBaseGain = 1;
  private crossfadeMode: TransitionMode = 'equal-power';

  // 实时尾奏响度与高精度切入点监测（仅在曲目最后 ~22s 运行）
  private tailMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private tailTimeDomainBuf: Float32Array<ArrayBuffer> | null = null;
  private deckHasAudibleSignal = false;
  private tailSmoothedRmsDb: number | null = null;
  private tailQuietStreakMs = 0;
  private tailSilenceStreakMs = 0;
  private tailLastSampleAt = 0;

  private hasWebAudioSupport(): boolean {
    return !this.webAudioFailed && getAudioContextCtor() !== null;
  }

  private ensureAudioGraph(): boolean {
    if (!this.hasWebAudioSupport()) return false;
    if (!this.audioCtx) {
      const Ctor = getAudioContextCtor();
      if (!Ctor) return false;
      try {
        const ctx = new Ctor();
        const mixBus = ctx.createGain();
        mixBus.gain.value = 1;

        const eqNodes: BiquadFilterNode[] = [];
        if (typeof ctx.createBiquadFilter === 'function') {
          try {
            for (let i = 0; i < EQ_BAND_FREQUENCIES.length; i++) {
              const filter = ctx.createBiquadFilter();
              if (i === 0) {
                filter.type = 'lowshelf';
              } else if (i === EQ_BAND_FREQUENCIES.length - 1) {
                filter.type = 'highshelf';
              } else {
                filter.type = 'peaking';
                if (filter.Q) {
                  filter.Q.value = 1.4;
                }
              }
              filter.frequency.value = EQ_BAND_FREQUENCIES[i];
              filter.gain.value = this.eqEnabled ? (this.eqBands[i] ?? 0) : 0;
              eqNodes.push(filter);
            }
          } catch {
            eqNodes.length = 0;
          }
        }

        const loudnessGain = ctx.createGain();
        loudnessGain.gain.value = 1;

        let loudnessAnalyser: AnalyserNode | null = null;
        if (typeof ctx.createAnalyser === 'function') {
          try {
            loudnessAnalyser = ctx.createAnalyser();
            loudnessAnalyser.fftSize = 1024;
            loudnessAnalyser.smoothingTimeConstant = 0.4;
          } catch {
            loudnessAnalyser = null;
          }
        }

        const masterGain = ctx.createGain();
        masterGain.gain.value = this.targetVolume;

        let compressor: DynamicsCompressorNode | null = null;
        if (typeof ctx.createDynamicsCompressor === 'function') {
          try {
            compressor = ctx.createDynamicsCompressor();
            compressor.threshold.value = -4;
            compressor.knee.value = 18;
            compressor.ratio.value = 2.5;
            compressor.attack.value = 0.015;
            compressor.release.value = 0.18;
          } catch {
            compressor = null;
          }
        }

        // 管线：mixBus → eqNodes[0..9] → loudnessGain → compressor → masterGain → destination
        let cursor: AudioNode = mixBus;
        for (const eq of eqNodes) {
          cursor.connect(eq);
          cursor = eq;
        }
        // 在 loudnessGain 之前采样总线 RMS，前馈计算补偿增益，避免反馈震荡且不受主音量滑块影响
        if (loudnessAnalyser) {
          cursor.connect(loudnessAnalyser);
        }
        cursor.connect(loudnessGain);
        if (compressor) {
          loudnessGain.connect(compressor);
          compressor.connect(masterGain);
        } else {
          loudnessGain.connect(masterGain);
        }
        masterGain.connect(ctx.destination);

        this.audioCtx = ctx;
        this.mixBus = mixBus;
        this.eqNodes = eqNodes;
        this.loudnessGain = loudnessGain;
        this.loudnessAnalyser = loudnessAnalyser;
        this.masterGain = masterGain;

        if (this.outputDeviceId) {
          const sinkCtx = ctx as SinkCapableAudioContext;
          if (typeof sinkCtx.setSinkId === 'function') {
            void sinkCtx.setSinkId(this.outputDeviceId).catch(() => {});
          }
        }
      } catch {
        this.webAudioFailed = true;
        return false;
      }
    }

    if (this.audio) this.attachDeckToGraph(this.audio);
    if (this.spareAudio) this.attachDeckToGraph(this.spareAudio);
    if (this.outgoingAudio) this.attachDeckToGraph(this.outgoingAudio);
    return true;
  }

  private attachDeckToGraph(el: HTMLAudioElement): DeckAudioNodes | null {
    if (!this.audioCtx || !this.mixBus || this.webAudioFailed) return null;
    const existing = this.deckNodes.get(el);
    if (existing) return existing;

    try {
      const ctx = this.audioCtx;
      const source = ctx.createMediaElementSource(el);

      const lowShelf = ctx.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = 150;
      lowShelf.gain.value = 0;

      const highShelf = ctx.createBiquadFilter();
      highShelf.type = 'highshelf';
      highShelf.frequency.value = 3200;
      highShelf.gain.value = 0;

      const gain = ctx.createGain();
      gain.gain.value = 1;

      let analyser: AnalyserNode | null = null;
      if (typeof ctx.createAnalyser === 'function') {
        try {
          analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          analyser.smoothingTimeConstant = 0.4;
        } catch {
          analyser = null;
        }
      }

      source.connect(lowShelf);
      lowShelf.connect(highShelf);
      highShelf.connect(gain);
      gain.connect(this.mixBus);
      // 推子前（pre-fader）挂载分析器：确保尾奏响度检测不受主音量滑块影响
      if (analyser) {
        highShelf.connect(analyser);
      }

      // 接入 Web Audio 后由 GainNode 统一控音，保持元素本身满幅避免双重缩放
      el.volume = 1;

      const nodes: DeckAudioNodes = { source, lowShelf, highShelf, gain, analyser };
      this.deckNodes.set(el, nodes);
      return nodes;
    } catch {
      this.webAudioFailed = true;
      return null;
    }
  }

  private clearIdleSuspendTimer(): void {
    if (this.idleSuspendTimer) {
      clearTimeout(this.idleSuspendTimer);
      this.idleSuspendTimer = null;
    }
  }

  private scheduleIdleSuspend(): void {
    this.clearIdleSuspendTimer();
    if (!this.audioCtx || this.audioCtx.state !== 'running') return;
    this.idleSuspendTimer = setTimeout(() => {
      this.idleSuspendTimer = null;
      if (this.audioCtx && this.audioCtx.state === 'running' && !this.isCrossfading && !this.isActivelyPlaying()) {
        void this.audioCtx.suspend?.().catch(() => {});
      }
    }, 5000);
  }

  /** 释放全部定时器与分析缓冲区，避免长时间运行或热更新时资源残留。 */
  dispose(): void {
    this.clearIdleSuspendTimer();
    this.stopTailMonitor();
    this.stopLoudnessMonitor(false);
    this.cancelFade(false);
    this.stopAndRecycleOutgoing();
    this.tailTimeDomainBuf = null;
    this.loudnessTimeDomainBuf = null;
    if (this.audioCtx && this.audioCtx.state === 'running') {
      void this.audioCtx.suspend?.().catch(() => {});
    }
  }

  private async ensureAudioContextRunning(): Promise<void> {
    this.clearIdleSuspendTimer();
    if (!this.audioCtx || this.audioCtx.state !== 'suspended') return;
    try {
      await Promise.race([
        this.audioCtx.resume().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 60))
      ]);
    } catch {
      // 忽略自动播放策略导致的恢复异常
    }
  }

  private setParamImmediate(param: AudioParam, value: number): void {
    if (!this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(value, now);
    } catch {
      param.value = value;
    }
  }

  private scheduleParamCurve(
    param: AudioParam,
    curve: Float32Array,
    durationSec: number
  ): void {
    if (!this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    const safeDur = Math.max(0.02, durationSec);
    const startAt = now + CURVE_START_LEAD_SEC;
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(curve[0], now);
      if (typeof param.setValueCurveAtTime === 'function') {
        param.setValueCurveAtTime(curve, startAt, safeDur);
      } else {
        param.linearRampToValueAtTime(curve[curve.length - 1], startAt + safeDur);
      }
    } catch {
      try {
        param.cancelScheduledValues(now);
        param.setValueAtTime(curve[0], now);
        param.linearRampToValueAtTime(curve[curve.length - 1], startAt + safeDur);
      } catch {
        param.value = curve[curve.length - 1];
      }
    }
  }

  private setDeckNeutral(el: HTMLAudioElement, normalizedGain: number): void {
    const clamped = clampUnit(normalizedGain);
    this.deckRampTrackers.delete(el);
    const nodes = this.deckNodes.get(el);
    if (nodes && this.audioCtx && !this.webAudioFailed) {
      el.volume = 1;
      this.setParamImmediate(nodes.gain.gain, clamped);
      this.setParamImmediate(nodes.lowShelf.gain, 0);
      this.setParamImmediate(nodes.highShelf.gain, 0);
      return;
    }
    el.volume = clampUnit(this.targetVolume * clamped);
  }

  private sampleDeckState(el: HTMLAudioElement): { gain: number; highShelfDb: number } {
    const tracker = this.deckRampTrackers.get(el);
    if (tracker) {
      const elapsed = Date.now() - tracker.startAtMs;
      const p = tracker.durationMs > 0 ? clampUnit(elapsed / tracker.durationMs) : 1;
      const eased = 0.5 - 0.5 * Math.cos(p * Math.PI);
      return {
        gain: clampUnit(tracker.fromGain + (tracker.toGain - tracker.fromGain) * eased),
        highShelfDb: tracker.fromHighShelfDb + (tracker.toHighShelfDb - tracker.fromHighShelfDb) * eased
      };
    }

    const nodes = this.deckNodes.get(el);
    if (nodes && this.audioCtx && !this.webAudioFailed) {
      return {
        gain: clampUnit(nodes.gain.gain.value),
        highShelfDb: Number.isFinite(nodes.highShelf.gain.value) ? nodes.highShelf.gain.value : 0
      };
    }

    const gain = this.targetVolume > 0.001 ? clampUnit(el.volume / this.targetVolume) : 0;
    return { gain, highShelfDb: 0 };
  }

  private resetTailTelemetry(): void {
    this.deckHasAudibleSignal = false;
    this.tailSmoothedRmsDb = null;
    this.tailQuietStreakMs = 0;
    this.tailSilenceStreakMs = 0;
    this.tailLastSampleAt = 0;
  }

  private stopTailMonitor(): void {
    if (this.tailMonitorTimer) {
      clearInterval(this.tailMonitorTimer);
      this.tailMonitorTimer = null;
    }
    this.tailLastSampleAt = 0;
  }

  private maybeStartTailMonitor(currentMs: number, durationMs: number): void {
    if (!this.smartTransitionEnabled || this.isCrossfading || !this.isActivelyPlaying()) {
      this.stopTailMonitor();
      return;
    }
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const remainingMs = durationMs - currentMs;
    if (remainingMs > TAIL_MONITOR_WINDOW_MS || remainingMs <= 0) {
      if (this.tailMonitorTimer) {
        this.stopTailMonitor();
        this.tailQuietStreakMs = 0;
        this.tailSilenceStreakMs = 0;
      }
      return;
    }
    if (this.tailMonitorTimer) return;

    this.tailLastSampleAt = Date.now();
    this.tailMonitorTimer = setInterval(() => {
      this.pollTailMonitor();
    }, TAIL_MONITOR_INTERVAL_MS);
  }

  private pollTailMonitor(): void {
    if (!this.smartTransitionEnabled || this.isCrossfading || !this.audio || !this.isActivelyPlaying()) {
      this.stopTailMonitor();
      return;
    }
    const el = this.audio;
    const durSec = el.duration;
    const curSec = el.currentTime;
    if (!Number.isFinite(durSec) || durSec <= 0 || !Number.isFinite(curSec) || curSec < 0) {
      return;
    }
    const durationMs = durSec * 1000;
    const currentTimeMs = curSec * 1000;
    const remainingMs = durationMs - currentTimeMs;
    if (remainingMs > TAIL_MONITOR_WINDOW_MS + 1_000 || remainingMs <= 0) {
      this.stopTailMonitor();
      return;
    }

    const now = Date.now();
    const dtMs = this.tailLastSampleAt > 0 ? Math.min(250, Math.max(0, now - this.tailLastSampleAt)) : TAIL_MONITOR_INTERVAL_MS;
    this.tailLastSampleAt = now;

    const nodes = this.deckNodes.get(el);
    if (nodes?.analyser && typeof nodes.analyser.getFloatTimeDomainData === 'function') {
      const fftSize = nodes.analyser.fftSize || 1024;
      if (!this.tailTimeDomainBuf || this.tailTimeDomainBuf.length !== fftSize) {
        this.tailTimeDomainBuf = new Float32Array(fftSize);
      }
      nodes.analyser.getFloatTimeDomainData(this.tailTimeDomainBuf);
      const instantDb = computeRmsDb(this.tailTimeDomainBuf);

      // 仅在确认当前音轨已输出有效音频后才启用静音累计，防止异常零信号误触发提前切歌
      if (instantDb > -72) {
        this.deckHasAudibleSignal = true;
      }
      if (this.deckHasAudibleSignal) {
        this.tailSmoothedRmsDb =
          this.tailSmoothedRmsDb === null
            ? instantDb
            : 0.35 * instantDb + 0.65 * this.tailSmoothedRmsDb;

        if (this.tailSmoothedRmsDb <= TAIL_SILENCE_RMS_DB) {
          this.tailSilenceStreakMs += dtMs;
          this.tailQuietStreakMs += dtMs;
        } else if (this.tailSmoothedRmsDb <= TAIL_QUIET_RMS_DB) {
          this.tailSilenceStreakMs = 0;
          this.tailQuietStreakMs += dtMs;
        } else {
          this.tailSilenceStreakMs = 0;
          this.tailQuietStreakMs = 0;
        }
      }
    }

    this.callbacks?.onTailMonitor?.({
      currentTimeMs,
      durationMs,
      remainingMs,
      smoothedRmsDb: this.deckHasAudibleSignal ? this.tailSmoothedRmsDb : null,
      quietStreakMs: this.deckHasAudibleSignal ? this.tailQuietStreakMs : 0,
      silenceStreakMs: this.deckHasAudibleSignal ? this.tailSilenceStreakMs : 0
    });
  }

  private applySmoothParam(param: AudioParam, value: number, timeConstantSec: number): void {
    if (!this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    try {
      param.cancelScheduledValues(now);
      if (typeof param.setTargetAtTime === 'function' && this.audioCtx.state === 'running') {
        param.setTargetAtTime(value, now, timeConstantSec);
      } else {
        param.setValueAtTime(value, now);
      }
    } catch {
      param.value = value;
    }
  }

  private applyDeckPlaybackRate(el: HTMLAudioElement | null): void {
    if (!el) return;
    try {
      el.playbackRate = this.playbackRate;
      if ('defaultPlaybackRate' in el) {
        el.defaultPlaybackRate = this.playbackRate;
      }
    } catch {
      // 忽略不支持倍速的环境
    }
  }

  private stopLoudnessMonitor(resetGain = true): void {
    if (this.loudnessTimer) {
      clearInterval(this.loudnessTimer);
      this.loudnessTimer = null;
    }
    // 暂停时保留本曲的测量值和增益，恢复播放时继续累计。
    if (!resetGain) return;
    this.loudnessPowerSum = 0;
    this.loudnessSamples = 0;
    this.loudnessCorrectionDb = 0;
    if (resetGain && this.loudnessGain && this.audioCtx && !this.webAudioFailed) {
      this.applySmoothParam(this.loudnessGain.gain, 1, 0.08);
    }
  }

  private startLoudnessMonitor(): void {
    if (!this.loudnessNormEnabled || !this.isActivelyPlaying()) return;
    if (this.loudnessTimer) return;
    this.loudnessTimer = setInterval(() => {
      this.pollLoudnessNormalization();
    }, LOUDNESS_SAMPLE_INTERVAL_MS);
  }

  private pollLoudnessNormalization(): void {
    if (
      !this.loudnessNormEnabled ||
      !this.isActivelyPlaying() ||
      !this.loudnessGain ||
      !this.audioCtx ||
      this.webAudioFailed
    ) {
      this.stopLoudnessMonitor(true);
      return;
    }

    if (this.isCrossfading || this.outgoingAudio || this.isFadingOut) return;
    const activeDeckAnalyser = this.audio ? (this.deckNodes.get(this.audio)?.analyser ?? null) : null;
    const analyser = this.loudnessAnalyser ?? activeDeckAnalyser;
    if (!analyser || typeof analyser.getFloatTimeDomainData !== 'function') return;

    const fftSize = analyser.fftSize || 1024;
    if (!this.loudnessTimeDomainBuf || this.loudnessTimeDomainBuf.length !== fftSize) {
      this.loudnessTimeDomainBuf = new Float32Array(fftSize);
    }
    analyser.getFloatTimeDomainData(this.loudnessTimeDomainBuf);
    const instantDb = computeRmsDb(this.loudnessTimeDomainBuf);

    // 静默门限：忽略片头/空拍极低电平，防止把底噪拉高至 +4 dB
    if (!Number.isFinite(instantDb) || instantDb <= LOUDNESS_SILENCE_GATE_DB) {
      return;
    }

    // 累计线性功率，避免短时弱音和鼓点反复推高、压低整曲音量。
    this.loudnessPowerSum += 10 ** (instantDb / 10);
    if (++this.loudnessSamples < LOUDNESS_WARMUP_SAMPLES) return;
    const trackDb = 10 * Math.log10(this.loudnessPowerSum / this.loudnessSamples);
    const desiredDb = Math.min(
      LOUDNESS_MAX_GAIN_DB,
      Math.max(LOUDNESS_MIN_GAIN_DB, LOUDNESS_TARGET_DBFS - trackDb)
    );
    const difference = desiredDb - this.loudnessCorrectionDb;
    if (Math.abs(difference) < LOUDNESS_STEP_DB) return;
    this.loudnessCorrectionDb += Math.sign(difference) * LOUDNESS_STEP_DB;
    const linearGain = Math.min(
      LOUDNESS_MAX_LINEAR_GAIN,
      Math.max(LOUDNESS_MIN_LINEAR_GAIN, Math.pow(10, this.loudnessCorrectionDb / 20))
    );
    this.applySmoothParam(this.loudnessGain.gain, linearGain, 0.25);
  }

  setEq(enabled: boolean, bandsDb: readonly number[]): void {
    this.eqEnabled = Boolean(enabled);
    this.eqBands = sanitizeEqBands(bandsDb);
    if (!this.audioCtx || this.webAudioFailed || this.eqNodes.length === 0) return;

    for (let i = 0; i < this.eqNodes.length; i++) {
      const targetDb = this.eqEnabled ? (this.eqBands[i] ?? 0) : 0;
      this.applySmoothParam(this.eqNodes[i].gain, targetDb, 0.02);
    }
  }

  setLoudnessNormalization(enabled: boolean): void {
    this.loudnessNormEnabled = Boolean(enabled);
    if (!this.loudnessNormEnabled) {
      this.stopLoudnessMonitor(true);
      return;
    }
    if (this.isActivelyPlaying()) {
      this.startLoudnessMonitor();
    }
  }

  setPlaybackRate(rate: number): void {
    const clean = sanitizePlaybackRate(rate);
    this.playbackRate = clean;
    this.applyDeckPlaybackRate(this.audio);
    this.applyDeckPlaybackRate(this.spareAudio);
    this.applyDeckPlaybackRate(this.outgoingAudio);
    this.syncMediaSessionPosition(true);
  }

  async setOutputDevice(deviceId: string): Promise<boolean> {
    const cleanId = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (cleanId && this.audio && !this.audioCtx) this.ensureAudioGraph();
    this.outputDeviceId = cleanId;
    let applied = false;
    const viaContext = !!this.audioCtx && !!this.audio && this.deckNodes.has(this.audio) && !this.webAudioFailed;

    const decks: Array<HTMLAudioElement | null> = [this.audio, this.spareAudio, this.outgoingAudio];
    for (const deck of decks) {
      if (this.outputDeviceId !== cleanId) return false;
      const sinkDeck = deck as SinkCapableElement | null;
      if (sinkDeck && typeof sinkDeck.setSinkId === 'function') {
        try {
          await sinkDeck.setSinkId(cleanId);
          if (deck === this.audio && !viaContext) applied = true;
        } catch {
          // 忽略单个音轨设备切换失败
        }
      }
    }

    if (this.outputDeviceId !== cleanId) return false;
    const sinkCtx = this.audioCtx as SinkCapableAudioContext | null;
    if (sinkCtx && typeof sinkCtx.setSinkId === 'function') {
      try {
        await sinkCtx.setSinkId(cleanId);
        if (viaContext) applied = true;
      } catch {
        // 忽略 AudioContext setSinkId 不支持或设备不存在
      }
    }

    return applied;
  }

  setFadeEnabled(enabled: boolean): void {
    this.fadeEnabled = enabled;
    if (!enabled && this.isFadingOut) this.pause(true);
    if (!enabled) {
      this.cancelFade(true);
    }
  }

  setSmartTransitionEnabled(enabled: boolean): void {
    this.smartTransitionEnabled = enabled;
    if (!enabled) {
      this.stopTailMonitor();
      this.clearPreload();
      if (this.isCrossfading || this.outgoingAudio) {
        this.stopAndRecycleOutgoing();
        if (this.audio && !this.fadeTimer && !this.fadeCompleteTimer) {
          this.setDeckNeutral(this.audio, 1);
        }
      }
    }
  }

  isSmartTransitionEnabled(): boolean {
    return this.smartTransitionEnabled;
  }

  isActivelyPlaying(): boolean {
    return Boolean(this.audio && this.hasActiveSource && !this.audio.paused && !this.isFadingOut);
  }

  private cancelFade(restoreVolume = false): void {
    if (this.fadeTimer) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }
    if (this.fadeCompleteTimer) {
      clearTimeout(this.fadeCompleteTimer);
      this.fadeCompleteTimer = null;
    }
    this.isFadingOut = false;
    if (restoreVolume && this.audio && !this.isCrossfading) {
      this.setDeckNeutral(this.audio, 1);
    }
  }

  private clearCrossfadeTimers(): void {
    if (this.crossfadeTimer) {
      clearInterval(this.crossfadeTimer);
      this.crossfadeTimer = null;
    }
    if (this.outgoingFadeTimer) {
      clearInterval(this.outgoingFadeTimer);
      this.outgoingFadeTimer = null;
    }
    if (this.outgoingCleanupTimer) {
      clearTimeout(this.outgoingCleanupTimer);
      this.outgoingCleanupTimer = null;
    }
    if (this.crossfadeCompleteTimer) {
      clearTimeout(this.crossfadeCompleteTimer);
      this.crossfadeCompleteTimer = null;
    }
    if (this.preDuckTimer) {
      clearInterval(this.preDuckTimer);
      this.preDuckTimer = null;
    }
  }

  private releaseElement(el: HTMLAudioElement, resetGain = 0): void {
    this.deckRampTrackers.delete(el);
    el.pause();
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute('src');
    } else {
      el.src = '';
    }
    if (typeof el.load === 'function') {
      el.load();
    }
    this.setDeckNeutral(el, resetGain);
  }

  /** 仅回收已结束/淡出完毕的旧音轨，绝不打断仍在平滑升音中的新音轨。 */
  private releaseOutgoingOnly(): void {
    if (this.outgoingFadeTimer) {
      clearInterval(this.outgoingFadeTimer);
      this.outgoingFadeTimer = null;
    }
    if (this.outgoingCleanupTimer) {
      clearTimeout(this.outgoingCleanupTimer);
      this.outgoingCleanupTimer = null;
    }
    if (this.preDuckTimer) {
      clearInterval(this.preDuckTimer);
      this.preDuckTimer = null;
    }
    const old = this.outgoingAudio;
    this.outgoingAudio = null;
    this.fallbackOutgoingGain = 1;
    if (old) {
      this.releaseElement(old);
      if (!this.spareAudio && old !== this.audio) {
        this.spareAudio = old;
      }
    }
  }

  private stopAndRecycleOutgoing(): void {
    this.clearCrossfadeTimers();
    this.releaseOutgoingOnly();
    if (this.isCrossfading) {
      this.isCrossfading = false;
      this.callbacks?.onTransitionStateChange?.(false);
    }
  }

  private startVolumeRamp(
    fromNormalized: number,
    toNormalized: number,
    durationMs: number,
    onComplete?: () => void
  ): void {
    this.cancelFade(false);
    if (!this.audio) {
      onComplete?.();
      return;
    }
    const targetEl = this.audio;
    const fromClamped = clampUnit(fromNormalized);
    const toClamped = clampUnit(toNormalized);

    const nodes = this.deckNodes.get(targetEl);
    if (nodes && this.audioCtx && !this.webAudioFailed) {
      const curve = buildRampCurve(fromClamped, toClamped, 49);
      this.scheduleParamCurve(nodes.gain.gain, curve, durationMs / 1000);
      this.deckRampTrackers.set(targetEl, {
        startAtMs: Date.now(),
        durationMs,
        fromGain: fromClamped,
        toGain: toClamped,
        fromHighShelfDb: 0,
        toHighShelfDb: 0
      });
      this.fadeCompleteTimer = setTimeout(() => {
        this.fadeCompleteTimer = null;
        if (this.audio !== targetEl) return;
        this.setDeckNeutral(targetEl, toClamped);
        onComplete?.();
      }, durationMs + 15);
      return;
    }

    const fromVol = clampUnit(fromClamped * this.targetVolume);
    const toVol = clampUnit(toClamped * this.targetVolume);
    const totalSteps = Math.max(1, Math.round(durationMs / FADE_TICK_MS));
    let step = 0;
    targetEl.volume = fromVol;

    this.fadeTimer = setInterval(() => {
      step += 1;
      if (!this.audio || this.audio !== targetEl) {
        this.cancelFade(false);
        return;
      }
      if (step >= totalSteps) {
        if (this.fadeTimer) {
          clearInterval(this.fadeTimer);
          this.fadeTimer = null;
        }
        targetEl.volume = toVol;
        onComplete?.();
        return;
      }
      const p = step / totalSteps;
      const eased = 0.5 - 0.5 * Math.cos(p * Math.PI);
      targetEl.volume = clampUnit(fromVol + (toVol - fromVol) * eased);
    }, FADE_TICK_MS);
  }

  private startPreDuckOutgoing(outgoing: HTMLAudioElement): void {
    if (this.preDuckTimer) {
      clearInterval(this.preDuckTimer);
      this.preDuckTimer = null;
    }
    if (outgoing.paused) return;

    const current = this.sampleDeckState(outgoing);
    const targetGain = Math.min(current.gain, PRE_DUCK_TARGET_GAIN);
    const nodes = this.deckNodes.get(outgoing);

    if (nodes && this.audioCtx && !this.webAudioFailed) {
      const gainCurve = buildRampCurve(current.gain, targetGain, 33);
      const highShelfCurve = buildRampCurve(current.highShelfDb, PRE_DUCK_HIGH_SHELF_DB, 33);
      this.scheduleParamCurve(nodes.gain.gain, gainCurve, PRE_DUCK_DURATION_MS / 1000);
      this.scheduleParamCurve(nodes.highShelf.gain, highShelfCurve, PRE_DUCK_DURATION_MS / 1000);
      this.deckRampTrackers.set(outgoing, {
        startAtMs: Date.now(),
        durationMs: PRE_DUCK_DURATION_MS,
        fromGain: current.gain,
        toGain: targetGain,
        fromHighShelfDb: current.highShelfDb,
        toHighShelfDb: PRE_DUCK_HIGH_SHELF_DB
      });
      return;
    }

    // 只记录过渡比例，每帧都使用最新主音量，以免覆盖静音或调音。
    this.fallbackOutgoingGain = current.gain;
    if (current.gain <= targetGain + 0.005) return;
    const totalSteps = Math.max(1, Math.round(PRE_DUCK_DURATION_MS / FADE_TICK_MS));
    let step = 0;
    this.preDuckTimer = setInterval(() => {
      step += 1;
      if (this.outgoingAudio !== outgoing || outgoing.paused) {
        if (this.preDuckTimer) {
          clearInterval(this.preDuckTimer);
          this.preDuckTimer = null;
        }
        return;
      }
      if (step >= totalSteps) {
        if (this.preDuckTimer) {
          clearInterval(this.preDuckTimer);
          this.preDuckTimer = null;
        }
        this.fallbackOutgoingGain = targetGain;
        outgoing.volume = clampUnit(this.targetVolume * targetGain);
        return;
      }
      const eased = 0.5 - 0.5 * Math.cos((step / totalSteps) * Math.PI);
      this.fallbackOutgoingGain = current.gain + (targetGain - current.gain) * eased;
      outgoing.volume = clampUnit(this.targetVolume * this.fallbackOutgoingGain);
    }, FADE_TICK_MS);
  }

  private waitForIncomingReady(el: HTMLAudioElement, expectedSeq: number): Promise<void> {
    // 非真实 DOM Mock 未定义 readyState，或缓冲已达到 HAVE_CURRENT_DATA 时立即放行
    if (typeof el.readyState !== 'number' || el.readyState >= 2) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        el.removeEventListener('playing', onReady);
        el.removeEventListener('canplay', onReady);
        el.removeEventListener('error', onReady);
        resolve();
      };
      const onReady = () => done();
      const timer = setTimeout(() => {
        if (expectedSeq !== this.srcSeq) {
          done();
          return;
        }
        done();
      }, INCOMING_READY_TIMEOUT_MS);
      el.addEventListener('playing', onReady);
      el.addEventListener('canplay', onReady);
      el.addEventListener('error', onReady);
    });
  }

  private createDeck(): HTMLAudioElement {
    const el = new Audio();
    el.preload = 'auto';
    if (this.hasWebAudioSupport()) {
      el.crossOrigin = 'anonymous';
    }
    this.applyDeckPlaybackRate(el);
    if (this.outputDeviceId) {
      const sinkDeck = el as SinkCapableElement;
      if (typeof sinkDeck.setSinkId === 'function') {
        void sinkDeck.setSinkId(this.outputDeviceId).catch(() => {});
      }
    }

    el.addEventListener('timeupdate', () => {
      if (el !== this.audio || !this.hasActiveSource) return;
      const durMs = Number.isFinite(el.duration) ? el.duration * 1000 : 0;
      const curMs = Number.isFinite(el.currentTime) ? el.currentTime * 1000 : 0;
      this.callbacks?.onTimeUpdate(curMs, durMs);
      this.syncMediaSessionPosition(false);
      this.maybeStartTailMonitor(curMs, durMs);
    });
    el.addEventListener('play', () => {
      if (el !== this.audio || !this.hasActiveSource) return;
      this.setMediaSessionPlaybackState('playing');
      this.callbacks?.onPlayingChange(true);
    });
    el.addEventListener('playing', () => {
      if (el !== this.audio || !this.hasActiveSource) return;
      this.recoveryAttempts = 0;
      this.pendingResumeSec = null;
      this.userPausedDuringRecovery = false;
      this.applyDeckPlaybackRate(el);
      if (this.loudnessNormEnabled) {
        this.startLoudnessMonitor();
      }
      this.setMediaSessionPlaybackState('playing');
      this.syncMediaSessionPosition(true);
      this.callbacks?.onPlaybackStarted?.();
    });
    el.addEventListener('pause', () => {
      if (el !== this.audio || !this.hasActiveSource) return;
      this.isFadingOut = false;
      this.stopTailMonitor();
      this.stopLoudnessMonitor(false);
      this.setMediaSessionPlaybackState('paused');
      this.syncMediaSessionPosition(true);
      this.callbacks?.onPlayingChange(false);
    });
    el.addEventListener('ended', () => {
      // 旧音轨在过渡期间提前结束：仅回收旧音轨，绝不打断或突变新音轨音量
      if (el === this.outgoingAudio) {
        this.releaseOutgoingOnly();
        return;
      }
      if (el !== this.audio || !this.hasActiveSource) return;
      this.stopTailMonitor();
      this.stopLoudnessMonitor(true);
      if (!this.userPausedDuringRecovery) this.callbacks?.onEnded();
    });
    el.addEventListener('error', async () => {
      if (el !== this.audio || !this.hasActiveSource || !el.src) return;
      const errorCode = typeof el.error?.code === 'number' ? el.error.code : null;
      // MEDIA_ERR_ABORTED (1) 属于主动中断/切歌取消，不应视为致命播放错误
      if (errorCode === 1) return;

      const errSeq = this.srcSeq;
      if (this.pendingResumeSec === null) {
        this.pendingResumeSec =
          Number.isFinite(el.currentTime) && el.currentTime > 0 ? el.currentTime : 0;
      }
      const pausedBeforeRecovery = Boolean(el.paused);

      if (this.recoveryAttempts < MAX_RECOVERY_ATTEMPTS && this.callbacks) {
        if (pausedBeforeRecovery || this.userPausedDuringRecovery) {
          this.hasActiveSource = false;
          this.pendingResumeSec = null;
          this.setMediaSessionPlaybackState('paused');
          return;
        }
        this.recoveryAttempts += 1;
        const attempt = this.recoveryAttempts;
        const resumeSec = this.pendingResumeSec;
        const isDecodeOrUnsupported = errorCode === 3 || errorCode === 4;
        let freshUrl: string | null = null;
        try {
          freshUrl = await this.callbacks.onStreamExpiredRecovery(resumeSec, {
            resumeAtSec: resumeSec,
            attempt,
            errorCode,
            isDecodeOrUnsupported
          });
        } catch {
          freshUrl = null;
        }
        // 切歌、清空或恢复期间收到暂停/睡眠，放弃播放且不触发致命错误跳歌
        if (errSeq !== this.srcSeq || !this.hasActiveSource || el !== this.audio) return;
        if (this.userPausedDuringRecovery || pausedBeforeRecovery) {
          this.hasActiveSource = false;
          this.pendingResumeSec = null;
          this.setMediaSessionPlaybackState('paused');
          return;
        }
        if (freshUrl) {
          el.src = freshUrl;
          this.applyDeckPlaybackRate(el);
          this.applyStartPosition(el, resumeSec, errSeq);
          try {
            await el.play();
          } catch {
            if (errSeq === this.srcSeq && this.hasActiveSource && el === this.audio) {
              this.setMediaSessionPlaybackState('paused');
              this.callbacks?.onPlayingChange(false);
            }
          }
          return;
        }
      }
      if (errSeq !== this.srcSeq || !this.hasActiveSource || el !== this.audio) return;
      if (this.userPausedDuringRecovery || pausedBeforeRecovery) {
        this.hasActiveSource = false;
        this.pendingResumeSec = null;
        this.setMediaSessionPlaybackState('paused');
        return;
      }
      this.pendingResumeSec = null;
      this.setMediaSessionPlaybackState('paused');
      this.callbacks?.onFatalError('音频流加载失败');
    });

    return el;
  }

  init(callbacks: AudioEngineCallbacks): void {
    this.callbacks = callbacks;
    if (this.audio || typeof Audio === 'undefined') return;
    this.audio = this.createDeck();
    this.bindMediaSession();
  }

  private clearPendingMetadataListener(): void {
    if (this.pendingLoadedMetadataCleanup) {
      this.pendingLoadedMetadataCleanup();
      this.pendingLoadedMetadataCleanup = null;
    }
  }

  private applyStartPosition(el: HTMLAudioElement, startSec: number, expectedSeq: number): void {
    this.clearPendingMetadataListener();
    if (!Number.isFinite(startSec) || startSec <= 0) return;

    const applyClampedSeek = () => {
      try {
        const dur = el.duration;
        const target =
          Number.isFinite(dur) && dur > 0
            ? Math.min(Math.max(0, startSec), Math.max(0, dur - 0.5))
            : Math.max(0, startSec);
        el.currentTime = target;
      } catch {
        // 忽略元数据阶段 seek 异常
      }
    };

    // 非真实 DOM 单测 Mock 未定义 readyState 时直接应用；真实 DOM 切换 src 后必须等待 loadedmetadata，避免读取旧曲目 readyState
    if (typeof el.readyState !== 'number') {
      applyClampedSeek();
      return;
    }

    const onLoadedMetadata = () => {
      this.clearPendingMetadataListener();
      if (expectedSeq !== this.srcSeq || !this.hasActiveSource || el !== this.audio) return;
      applyClampedSeek();
    };
    el.addEventListener('loadedmetadata', onLoadedMetadata);
    this.pendingLoadedMetadataCleanup = () => {
      el.removeEventListener('loadedmetadata', onLoadedMetadata);
    };
  }

  /** 在空闲副音轨上预缓冲下一首曲目，使自然切歌实现零卡顿无缝混音。 */
  preloadUrl(url: string): void {
    if (!url || typeof Audio === 'undefined') return;
    if (this.preloadedUrl === url && this.spareAudio) return;
    if (!this.spareAudio) {
      this.spareAudio = this.createDeck();
    }
    this.spareAudio.pause();
    this.setDeckNeutral(this.spareAudio, 0);
    this.spareAudio.preload = 'auto';
    this.spareAudio.src = url;
    if (typeof this.spareAudio.load === 'function') {
      this.spareAudio.load();
    }
    this.preloadedUrl = url;
  }

  /** 检查预载副音轨是否已具备可即时开播的解码缓冲。 */
  isPreloadReady(url: string): boolean {
    if (!url || this.preloadedUrl !== url || !this.spareAudio) return false;
    if (typeof this.spareAudio.readyState !== 'number') return true;
    return this.spareAudio.readyState >= 2;
  }

  clearPreload(): void {
    this.preloadedUrl = null;
    if (this.spareAudio) {
      this.releaseElement(this.spareAudio);
    }
  }

  /**
   * 手动切歌前将当前正在播放的主音轨降级为淡出音轨并立即柔和预压低（pre-duck），
   * 等待新曲目流地址就绪后无缝衔接交叉混音；支持快速连续切歌不硬断旧音轨。
   */
  holdForCrossfade(preservePreloadUrl?: string): boolean {
    if (!this.audio || typeof Audio === 'undefined') {
      return false;
    }

    // 快速连续切歌保护：上一首仍在淡出等待新流时直接沿用该 outgoingAudio，不硬切静音
    if (!this.isActivelyPlaying()) {
      if (this.outgoingAudio && !this.outgoingAudio.paused && !this.hasActiveSource) {
        this.srcSeq++;
        this.recoveryAttempts = 0;
        this.pendingResumeSec = null;
        this.userPausedDuringRecovery = false;
        this.clearPendingMetadataListener();
        const keepCurrentPreload = Boolean(
          preservePreloadUrl && this.preloadedUrl === preservePreloadUrl && this.audio.src === preservePreloadUrl
        );
        if (!keepCurrentPreload) {
          this.preloadedUrl = null;
          this.releaseElement(this.audio);
        }
        return true;
      }
      return false;
    }

    this.ensureAudioGraph();
    this.stopTailMonitor();
    this.stopLoudnessMonitor(true);
    this.resetTailTelemetry();
    this.cancelFade(false);
    this.stopAndRecycleOutgoing();

    this.srcSeq++;
    this.recoveryAttempts = 0;
    this.pendingResumeSec = null;
    this.userPausedDuringRecovery = false;
    this.hasActiveSource = false;
    this.clearPendingMetadataListener();

    this.outgoingAudio = this.audio;
    const reusePreloaded = Boolean(
      preservePreloadUrl && this.spareAudio && this.preloadedUrl === preservePreloadUrl
    );
    const nextDeck = this.spareAudio ?? this.createDeck();
    this.spareAudio = null;
    if (!reusePreloaded) {
      this.preloadedUrl = null;
      this.releaseElement(nextDeck);
    }
    this.audio = nextDeck;

    // 立即柔和预压低旧音轨，提供即时听觉切歌反馈，避免等待网络期间突兀全音量驻留
    this.startPreDuckOutgoing(this.outgoingAudio);
    return true;
  }

  /** 在新曲目获取失败或取消切歌时，优雅淡出或立即释放保持中的旧音轨。 */
  stopOutgoing(fadeMs = 0): void {
    const outgoing = this.outgoingAudio;
    if (!outgoing) return;
    const current = this.sampleDeckState(outgoing);
    if (fadeMs <= 0 || outgoing.paused || current.gain <= 0.01) {
      this.stopAndRecycleOutgoing();
      return;
    }
    this.clearCrossfadeTimers();

    const nodes = this.deckNodes.get(outgoing);
    if (nodes && this.audioCtx && !this.webAudioFailed) {
      const curve = buildRampCurve(current.gain, 0, 33);
      this.scheduleParamCurve(nodes.gain.gain, curve, fadeMs / 1000);
      this.outgoingCleanupTimer = setTimeout(() => {
        this.outgoingCleanupTimer = null;
        if (this.outgoingAudio === outgoing) {
          this.stopAndRecycleOutgoing();
        }
      }, fadeMs + 20);
      return;
    }

    const totalSteps = Math.max(1, Math.round(fadeMs / FADE_TICK_MS));
    let step = 0;
    this.outgoingFadeTimer = setInterval(() => {
      step += 1;
      if (this.outgoingAudio !== outgoing) {
        this.clearCrossfadeTimers();
        return;
      }
      if (step >= totalSteps || outgoing.paused) {
        this.stopAndRecycleOutgoing();
        return;
      }
      const ratio = 0.5 + 0.5 * Math.cos((step / totalSteps) * Math.PI);
      this.fallbackOutgoingGain = current.gain * ratio;
      outgoing.volume = clampUnit(this.targetVolume * this.fallbackOutgoingGain);
    }, FADE_TICK_MS);
  }

  prepareLoad(): void {
    this.srcSeq++;
    this.recoveryAttempts = 0;
    this.pendingResumeSec = null;
    this.userPausedDuringRecovery = false;
    this.hasActiveSource = false;
    this.stopTailMonitor();
    this.stopLoudnessMonitor(true);
    this.resetTailTelemetry();
    this.cancelFade(true);
    this.stopAndRecycleOutgoing();
    this.clearPreload();
    this.clearPendingMetadataListener();
    if (!this.audio) return;
    this.releaseElement(this.audio, 1);
  }

  clearSource(): void {
    this.prepareLoad();
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      navigator.mediaSession.metadata = null;
      this.setMediaSessionPlaybackState('none');
      try {
        navigator.mediaSession.setPositionState?.();
      } catch {
        // 忽略不支持重置进度的环境
      }
    }
  }

  async loadAndPlay(
    url: string,
    track: UnifiedTrack,
    options?: { startTimeMs?: number; autoPlay?: boolean }
  ): Promise<void> {
    if (!this.audio) return;
    const mySeq = ++this.srcSeq;
    const myIntent = ++this.playIntentSeq;
    this.recoveryAttempts = 0;
    this.pendingResumeSec = null;
    this.userPausedDuringRecovery = false;
    this.stopTailMonitor();
    this.stopLoudnessMonitor(true);
    this.resetTailTelemetry();
    this.clearPendingMetadataListener();
    this.cancelFade(false);
    this.stopAndRecycleOutgoing();
    this.clearPreload();
    this.hasActiveSource = true;

    this.ensureAudioGraph();
    this.audio.src = url;
    this.applyDeckPlaybackRate(this.audio);
    if (options?.startTimeMs && Number.isFinite(options.startTimeMs) && options.startTimeMs > 0) {
      this.applyStartPosition(this.audio, options.startTimeMs / 1000, mySeq);
    }
    this.updateMediaSessionMetadata(track);

    if (options?.autoPlay !== false) {
      await this.ensureAudioContextRunning();
      if (
        mySeq !== this.srcSeq ||
        !this.hasActiveSource ||
        !this.audio ||
        myIntent !== this.playIntentSeq ||
        this.userPausedDuringRecovery
      ) {
        return;
      }

      const useFadeIn = this.fadeEnabled && this.targetVolume > 0.01;
      this.setDeckNeutral(this.audio, useFadeIn ? 0 : 1);
      try {
        await this.audio.play();
      } catch (err) {
        this.cancelFade(true);
        throw err;
      }
      if (myIntent !== this.playIntentSeq || this.userPausedDuringRecovery) {
        this.cancelFade(true);
        this.audio?.pause();
        return;
      }
      if (useFadeIn && mySeq === this.srcSeq && this.hasActiveSource) {
        this.startVolumeRamp(0, 1, 260);
      }
    } else {
      this.setDeckNeutral(this.audio, 1);
      this.setMediaSessionPlaybackState('paused');
    }
  }

  /**
   * 双音轨采样级平滑交叉过渡至目标曲目（支持 Apple Music 风格非对称增益曲线、低频避让与柔膝母线限幅）。
   * 若当前无正在发声的旧音轨，自动降级为常规 loadAndPlay。
   */
  async crossfadeTo(
    url: string,
    track: UnifiedTrack,
    options?: {
      durationMs?: number;
      startTimeMs?: number;
      usePreloaded?: boolean;
      mode?: TransitionMode;
    }
  ): Promise<void> {
    if (!this.audio || typeof Audio === 'undefined') return;

    const mode: TransitionMode = options?.mode ?? 'equal-power';

    // 情况 A：手动切歌已通过 holdForCrossfade 保留了 outgoingAudio
    // 情况 B：自然连播切歌，直接将当前活跃音轨降级为 outgoingAudio，副音轨晋升为新主音轨
    if (!this.outgoingAudio) {
      if (!this.isActivelyPlaying()) {
        await this.loadAndPlay(url, track, { startTimeMs: options?.startTimeMs });
        return;
      }
      this.cancelFade(false);
      this.outgoingAudio = this.audio;
      const nextDeck = this.spareAudio ?? this.createDeck();
      this.spareAudio = null;
      this.audio = nextDeck;
    } else if (this.outgoingAudio.paused) {
      this.stopAndRecycleOutgoing();
      await this.loadAndPlay(url, track, { startTimeMs: options?.startTimeMs });
      return;
    }

    const outgoing = this.outgoingAudio;
    const incoming = this.audio;
    const mySeq = ++this.srcSeq;
    const myIntent = ++this.playIntentSeq;
    this.recoveryAttempts = 0;
    this.pendingResumeSec = null;
    this.userPausedDuringRecovery = false;
    this.stopTailMonitor();
    this.stopLoudnessMonitor(true);
    this.resetTailTelemetry();
    this.clearPendingMetadataListener();
    this.cancelFade(false);
    this.hasActiveSource = true;

    const useWebAudio = this.ensureAudioGraph();
    const alreadyBuffered = Boolean(
      options?.usePreloaded && this.preloadedUrl === url && incoming.src === url
    );
    this.preloadedUrl = null;
    if (!alreadyBuffered) {
      incoming.src = url;
    }
    this.applyDeckPlaybackRate(incoming);
    if (options?.startTimeMs && Number.isFinite(options.startTimeMs) && options.startTimeMs > 0) {
      this.applyStartPosition(incoming, options.startTimeMs / 1000, mySeq);
    }
    this.updateMediaSessionMetadata(track);

    // 预先将新音轨静音并预置起始低频避让，确保开播首帧零爆音
    const initialFrame = computeTransitionFrame(0, mode);
    this.setDeckNeutral(incoming, 0);
    const incomingNodes = this.deckNodes.get(incoming);
    if (useWebAudio && incomingNodes && this.audioCtx) {
      this.setParamImmediate(incomingNodes.lowShelf.gain, initialFrame.inLowShelfDb);
      this.setParamImmediate(incomingNodes.highShelf.gain, 0);
    }

    await this.ensureAudioContextRunning();
    if (
      mySeq !== this.srcSeq ||
      !this.hasActiveSource ||
      incoming !== this.audio ||
      myIntent !== this.playIntentSeq ||
      this.userPausedDuringRecovery
    ) {
      return;
    }

    try {
      await incoming.play();
    } catch (err) {
      if (mySeq === this.srcSeq) {
        this.stopAndRecycleOutgoing();
        this.setDeckNeutral(incoming, 1);
      }
      throw err;
    }

    if (myIntent !== this.playIntentSeq || this.userPausedDuringRecovery) {
      incoming.pause();
      this.stopAndRecycleOutgoing();
      this.setDeckNeutral(incoming, 1);
      return;
    }

    // 真实 DOM 环境下短暂等待新音轨解码首帧就绪后再启动过渡时钟，避免缓冲吃掉交叉窗口
    await this.waitForIncomingReady(incoming, mySeq);

    if (
      mySeq !== this.srcSeq ||
      !this.hasActiveSource ||
      incoming !== this.audio ||
      myIntent !== this.playIntentSeq ||
      this.userPausedDuringRecovery
    ) {
      if (myIntent !== this.playIntentSeq || this.userPausedDuringRecovery) {
        incoming.pause();
      }
      return;
    }

    const requestedDurationMs = Math.max(200, Math.round(options?.durationMs ?? 1200));
    if (this.targetVolume <= 0.001 || !this.outgoingAudio || this.outgoingAudio.paused) {
      this.setDeckNeutral(incoming, 1);
      this.stopAndRecycleOutgoing();
      return;
    }

    // 采样旧音轨此刻精确状态（兼容预压低中途衔接），再清理旧定时器
    const outgoingState = this.sampleDeckState(outgoing);
    this.clearCrossfadeTimers();

    // 按旧音轨真实剩余时长钳制淡出窗口，确保在 EOF 前至少 100ms 丝滑归零，杜绝结尾截断或新曲跳音
    let outgoingDurationMs = requestedDurationMs;
    if (
      Number.isFinite(outgoing.duration) &&
      outgoing.duration > 0 &&
      Number.isFinite(outgoing.currentTime) &&
      outgoing.currentTime > 0
    ) {
      const remainingMs = Math.max(0, (outgoing.duration - outgoing.currentTime) * 1000);
      if (remainingMs > 0 && remainingMs < requestedDurationMs + 100) {
        outgoingDurationMs = Math.max(220, Math.floor(remainingMs - 100));
      }
    }
    const incomingDurationMs =
      outgoingDurationMs < requestedDurationMs
        ? Math.max(outgoingDurationMs, Math.round(requestedDurationMs * 0.72))
        : requestedDurationMs;

    this.crossfadeOutgoingBaseGain = outgoingState.gain;
    this.crossfadeStartAt = Date.now();
    this.crossfadeOutgoingDurationMs = outgoingDurationMs;
    this.crossfadeIncomingDurationMs = incomingDurationMs;
    this.crossfadeMode = mode;
    this.isCrossfading = true;
    this.callbacks?.onTransitionStateChange?.(true);

    const outgoingNodes = this.deckNodes.get(outgoing);
    if (useWebAudio && this.audioCtx && outgoingNodes && incomingNodes) {
      const outCurves = buildTransitionCurves(
        mode,
        TRANSITION_CURVE_POINTS,
        outgoingState.gain,
        outgoingState.highShelfDb
      );
      const inCurves =
        incomingDurationMs === outgoingDurationMs
          ? outCurves
          : buildTransitionCurves(mode, TRANSITION_CURVE_POINTS, 1, 0);

      const outSec = outgoingDurationMs / 1000;
      const inSec = incomingDurationMs / 1000;

      this.scheduleParamCurve(outgoingNodes.gain.gain, outCurves.outGain, outSec);
      this.scheduleParamCurve(outgoingNodes.lowShelf.gain, outCurves.outLowShelfDb, outSec);
      this.scheduleParamCurve(outgoingNodes.highShelf.gain, outCurves.outHighShelfDb, outSec);

      this.scheduleParamCurve(incomingNodes.gain.gain, inCurves.inGain, inSec);
      this.scheduleParamCurve(incomingNodes.lowShelf.gain, inCurves.inLowShelfDb, inSec);
      this.setParamImmediate(incomingNodes.highShelf.gain, 0);

      this.deckRampTrackers.set(outgoing, {
        startAtMs: this.crossfadeStartAt,
        durationMs: outgoingDurationMs,
        fromGain: outgoingState.gain,
        toGain: 0,
        fromHighShelfDb: outgoingState.highShelfDb,
        toHighShelfDb: outCurves.outHighShelfDb[outCurves.outHighShelfDb.length - 1]
      });
      this.deckRampTrackers.set(incoming, {
        startAtMs: this.crossfadeStartAt,
        durationMs: incomingDurationMs,
        fromGain: 0,
        toGain: 1,
        fromHighShelfDb: 0,
        toHighShelfDb: 0
      });

      this.outgoingCleanupTimer = setTimeout(() => {
        this.outgoingCleanupTimer = null;
        if (mySeq !== this.srcSeq || this.outgoingAudio !== outgoing) return;
        this.releaseOutgoingOnly();
      }, outgoingDurationMs + 35);

      const totalMs = Math.max(outgoingDurationMs, incomingDurationMs);
      this.crossfadeCompleteTimer = setTimeout(() => {
        this.crossfadeCompleteTimer = null;
        if (mySeq !== this.srcSeq || !this.hasActiveSource || this.audio !== incoming) return;
        this.setDeckNeutral(incoming, 1);
        this.stopAndRecycleOutgoing();
      }, totalMs + 45);
      return;
    }

    // 兜底模式（无 AudioContext 环境，如 Node 单测）：保持高精度曲线并防止旧轨提前结束导致新轨跳音
    this.crossfadeTimer = setInterval(() => {
      if (mySeq !== this.srcSeq || !this.hasActiveSource || this.audio !== incoming) {
        this.clearCrossfadeTimers();
        return;
      }
      const elapsed = Date.now() - this.crossfadeStartAt;
      const outProgress = clampUnit(
        this.crossfadeOutgoingDurationMs > 0 ? elapsed / this.crossfadeOutgoingDurationMs : 1
      );
      const inProgress = clampUnit(
        this.crossfadeIncomingDurationMs > 0 ? elapsed / this.crossfadeIncomingDurationMs : 1
      );

      const outFrame = computeTransitionFrame(outProgress, mode);
      const inFrame = computeTransitionFrame(inProgress, mode);

      if (this.outgoingAudio === outgoing) {
        if (outProgress >= 1 || outgoing.ended || outgoing.paused) {
          this.releaseOutgoingOnly();
        } else {
          outgoing.volume = clampUnit(
            this.targetVolume * this.crossfadeOutgoingBaseGain * outFrame.outGain
          );
        }
      }

      incoming.volume = clampUnit(this.targetVolume * inFrame.inGain);

      if (inProgress >= 1 && !this.outgoingAudio) {
        incoming.volume = this.targetVolume;
        this.stopAndRecycleOutgoing();
      }
    }, FADE_TICK_MS);
  }

  togglePlay(): void {
    if (!this.audio || !this.hasActiveSource) return;
    if (this.audio.paused || this.isFadingOut) {
      this.userPausedDuringRecovery = false;
      this.ensureAudioGraph();
      void this.ensureAudioContextRunning();

      if (!this.audio.paused && this.isFadingOut) {
        const currentGain = this.sampleDeckState(this.audio).gain;
        this.setMediaSessionPlaybackState('playing');
        this.callbacks?.onPlayingChange(true);
        this.startVolumeRamp(currentGain, 1, 220);
        return;
      }
      if (this.fadeEnabled && this.targetVolume > 0.01) {
        this.setDeckNeutral(this.audio, 0);
        void this.audio
          .play()
          .then(() => {
            if (this.hasActiveSource && this.audio && !this.audio.paused) {
              this.startVolumeRamp(0, 1, 260);
            }
          })
          .catch(() => {
            this.cancelFade(true);
          });
      } else {
        this.setDeckNeutral(this.audio, 1);
        void this.audio.play().catch(() => {});
      }
    } else {
      this.pause();
    }
  }

  pause(immediate = false): void {
    this.playIntentSeq++;
    this.userPausedDuringRecovery = true;
    this.stopTailMonitor();
    this.stopLoudnessMonitor(false);
    this.stopAndRecycleOutgoing();
    if (!immediate && this.fadeEnabled && this.audio && !this.audio.paused) {
      const currentGain = this.sampleDeckState(this.audio).gain;
      if (currentGain * this.targetVolume > 0.01) {
        if (this.isFadingOut) return;
        this.setMediaSessionPlaybackState('paused');
        this.syncMediaSessionPosition(true);
        this.callbacks?.onPlayingChange(false);
        this.startVolumeRamp(currentGain, 0, 200, () => {
          this.isFadingOut = false;
          this.audio?.pause();
          if (this.audio) {
            this.setDeckNeutral(this.audio, 1);
          }
          this.scheduleIdleSuspend();
        });
        // startVolumeRamp 内部会先调用 cancelFade 清空状态，因此必须在之后标记淡出中
        this.isFadingOut = true;
        return;
      }
    }
    this.cancelFade(true);
    this.audio?.pause();
    this.scheduleIdleSuspend();
  }

  seek(timeMs: number): void {
    if (!this.audio || !this.hasActiveSource || !Number.isFinite(timeMs)) return;
    if (this.isCrossfading) {
      this.stopAndRecycleOutgoing();
      this.setDeckNeutral(this.audio, 1);
    }
    this.tailQuietStreakMs = 0;
    this.tailSilenceStreakMs = 0;
    const rawSec = Math.max(0, timeMs / 1000);
    const dur = this.audio.duration;
    this.audio.currentTime =
      Number.isFinite(dur) && dur > 0 ? Math.min(rawSec, dur) : rawSec;
    this.syncMediaSessionPosition(true);
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    const clamped = clampUnit(volume);
    this.targetVolume = clamped;
    // 淡出完成回调负责真正暂停，调音前先兑现暂停请求。
    if (this.isFadingOut) this.pause(true);

    // Web Audio 模式：通过独立 masterGain 平滑调音，绝不打断正在运行的双轨交叉曲线
    if (this.masterGain && this.audioCtx && !this.webAudioFailed) {
      const now = this.audioCtx.currentTime;
      try {
        this.masterGain.gain.cancelScheduledValues(now);
        if (typeof this.masterGain.gain.setTargetAtTime === 'function' && this.audioCtx.state === 'running') {
          this.masterGain.gain.setTargetAtTime(clamped, now, 0.015);
        } else {
          this.masterGain.gain.setValueAtTime(clamped, now);
        }
      } catch {
        this.masterGain.gain.value = clamped;
      }
      return;
    }

    if (this.isCrossfading && this.audio) {
      const elapsed = Date.now() - this.crossfadeStartAt;
      const outProgress = clampUnit(
        this.crossfadeOutgoingDurationMs > 0 ? elapsed / this.crossfadeOutgoingDurationMs : 1
      );
      const inProgress = clampUnit(
        this.crossfadeIncomingDurationMs > 0 ? elapsed / this.crossfadeIncomingDurationMs : 1
      );
      const outFrame = computeTransitionFrame(outProgress, this.crossfadeMode);
      const inFrame = computeTransitionFrame(inProgress, this.crossfadeMode);
      if (this.outgoingAudio) {
        this.outgoingAudio.volume = clampUnit(
          clamped * this.crossfadeOutgoingBaseGain * outFrame.outGain
        );
      }
      this.audio.volume = clampUnit(clamped * inFrame.inGain);
      return;
    }
    this.cancelFade(false);
    if (this.audio) {
      // 切歌等待解码期间，新音轨须保持静音直到交叉淡入开始。
      this.audio.volume = this.outgoingAudio ? 0 : clamped;
    }
    if (this.outgoingAudio) {
      this.outgoingAudio.volume = clampUnit(clamped * this.fallbackOutgoingGain);
    }
  }

  private setMediaSessionPlaybackState(state: MediaSessionPlaybackState): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // 忽略只读或不支持环境
    }
  }

  private syncMediaSessionPosition(force: boolean): void {
    if (
      !this.audio ||
      !this.hasActiveSource ||
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }
    const now = Date.now();
    if (!force && now - this.lastPositionSyncAt < POSITION_SYNC_INTERVAL_MS) return;

    const duration = this.audio.duration;
    const position = this.audio.currentTime;
    const playbackRate =
      Number.isFinite(this.audio.playbackRate) && this.audio.playbackRate > 0
        ? this.audio.playbackRate
        : 1;
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position) || position < 0) {
      return;
    }

    this.lastPositionSyncAt = now;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate,
        position: Math.min(position, duration)
      });
    } catch {
      // 忽略边界时长/位置引发的 TypeError
    }
  }

  private bindMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    navigator.mediaSession.setActionHandler('play', () => {
      if (this.callbacks?.onPlayRequest) {
        this.callbacks.onPlayRequest();
      } else if (this.hasActiveSource) {
        this.userPausedDuringRecovery = false;
        void this.audio?.play().catch(() => {});
      }
    });
    navigator.mediaSession.setActionHandler('pause', () => {
      if (this.callbacks?.onPauseRequest) {
        this.callbacks.onPauseRequest();
      } else {
        this.pause();
      }
    });
    navigator.mediaSession.setActionHandler('nexttrack', () => this.callbacks?.onNext());
    navigator.mediaSession.setActionHandler('previoustrack', () => this.callbacks?.onPrev());
  }

  private updateMediaSessionMetadata(track: UnifiedTrack): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') {
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artists.join(' / '),
      album: track.album,
      artwork: track.coverUrl ? [{ src: track.coverUrl, sizes: '400x400', type: 'image/jpeg' }] : []
    });
  }
}

export const audioEngine = new AudioEngine();
