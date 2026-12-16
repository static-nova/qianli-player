import type { UnifiedTrack } from '@shared/types';

export interface AudioEngineCallbacks {
  onTimeUpdate(currentMs: number, durationMs: number): void;
  onEnded(): void;
  onPlayingChange(isPlaying: boolean): void;
  onStreamExpiredRecovery(resumeAtSec: number): Promise<string | null>;
  onFatalError(message: string): void;
  onNext(): void;
  onPrev(): void;
}

export class AudioEngine {
  private audio: HTMLAudioElement | null = null;
  private callbacks: AudioEngineCallbacks | null = null;
  private recoveredCurrentSrc = false;
  private srcSeq = 0;

  init(callbacks: AudioEngineCallbacks): void {
    this.callbacks = callbacks;
    if (this.audio || typeof Audio === 'undefined') return;
    const el = new Audio();
    el.preload = 'auto';

    el.addEventListener('timeupdate', () => {
      const durMs = Number.isFinite(el.duration) ? el.duration * 1000 : 0;
      this.callbacks?.onTimeUpdate(el.currentTime * 1000, durMs);
    });
    el.addEventListener('play', () => this.callbacks?.onPlayingChange(true));
    el.addEventListener('pause', () => this.callbacks?.onPlayingChange(false));
    el.addEventListener('ended', () => this.callbacks?.onEnded());
    el.addEventListener('error', async () => {
      if (!el.src) return;
      const errSeq = this.srcSeq;
      if (!this.recoveredCurrentSrc && this.callbacks) {
        this.recoveredCurrentSrc = true;
        const resumeSec = el.currentTime || 0;
        let freshUrl: string | null = null;
        try {
          freshUrl = await this.callbacks.onStreamExpiredRecovery(resumeSec);
        } catch {
          freshUrl = null;
        }
        // 切歌后忽略旧曲目在途恢复结果
        if (errSeq !== this.srcSeq) return;
        if (freshUrl) {
          el.src = freshUrl;
          el.currentTime = resumeSec;
          await el.play().catch(() => {});
          return;
        }
      }
      if (errSeq !== this.srcSeq) return;
      this.callbacks?.onFatalError('音频流加载失败');
    });

    this.audio = el;
    this.bindMediaSession();
  }

  prepareLoad(): void {
    this.srcSeq++;
    this.recoveredCurrentSrc = false;
    this.audio?.pause();
  }

  async loadAndPlay(url: string, track: UnifiedTrack): Promise<void> {
    if (!this.audio) return;
    this.srcSeq++;
    this.recoveredCurrentSrc = false;
    this.audio.src = url;
    this.updateMediaSessionMetadata(track);
    await this.audio.play();
  }

  togglePlay(): void {
    if (!this.audio) return;
    if (this.audio.paused) {
      void this.audio.play().catch(() => {});
    } else {
      this.audio.pause();
    }
  }

  pause(): void {
    this.audio?.pause();
  }

  seek(timeMs: number): void {
    if (!this.audio) return;
    this.audio.currentTime = Math.max(0, timeMs / 1000);
  }

  setVolume(volume: number): void {
    if (!this.audio) return;
    this.audio.volume = Math.min(1, Math.max(0, volume));
  }

  private bindMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    navigator.mediaSession.setActionHandler('play', () => {
      void this.audio?.play().catch(() => {});
    });
    navigator.mediaSession.setActionHandler('pause', () => this.audio?.pause());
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
