import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { parseAudioQuality } from '@shared/audio-quality';
import { sanitizeAppSettings } from '@shared/settings';
import type { PersistedPlayerState, PlayMode, ProviderId, ThemeMode, UnifiedTrack } from '@shared/types';

const VALID_THEMES = new Set<ThemeMode>(['dark', 'light']);
const VALID_PLAY_MODES = new Set<PlayMode>(['list', 'shuffle', 'repeat-one']);
import { MAX_PLAYER_STATE_BYTES as MAX_STATE_BYTES } from '@shared/types';
import { createHash } from 'node:crypto';

export function sanitizeThemeMode(raw: unknown): ThemeMode {
  return typeof raw === 'string' && VALID_THEMES.has(raw as ThemeMode) ? (raw as ThemeMode) : 'dark';
}

export function sanitizePlayMode(raw: unknown): PlayMode {
  return typeof raw === 'string' && VALID_PLAY_MODES.has(raw as PlayMode) ? (raw as PlayMode) : 'list';
}

export function sanitizeVolume(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0.72;
  return Math.min(1, Math.max(0, raw));
}

function sanitizeTrack(raw: unknown): UnifiedTrack | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.provider !== 'netease' && obj.provider !== 'local') return null;
  const provider: ProviderId = obj.provider;

  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id || id.length > 64) return null;

  const uid = typeof obj.uid === 'string' && obj.uid.trim() ? obj.uid.trim().slice(0, 96) : `${provider}:${id}`;
  const title = typeof obj.title === 'string' ? obj.title.slice(0, 300) : '未知歌曲';
  const album = typeof obj.album === 'string' ? obj.album.slice(0, 300) : '';
  const artists = Array.isArray(obj.artists)
    ? obj.artists
        .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
        .slice(0, 30)
        .map((a) => a.slice(0, 120))
    : [];
  const artistIds = Array.isArray(obj.artistIds)
    ? obj.artistIds
        .filter((aid): aid is string => {
          if (typeof aid !== 'string') return false;
          const trimmed = aid.trim();
          return trimmed.length > 0 && trimmed.length <= 64;
        })
        .slice(0, 30)
        .map((aid) => aid.trim())
    : undefined;
  const albumId =
    typeof obj.albumId === 'string' &&
    obj.albumId.trim().length > 0 &&
    obj.albumId.trim().length <= 64
      ? obj.albumId.trim()
      : undefined;

  let coverUrl = '';
  if (typeof obj.coverUrl === 'string' && obj.coverUrl.length <= 2048) {
    const trimmed = obj.coverUrl.trim();
    if (!trimmed || /^https?:\/\//i.test(trimmed)) {
      coverUrl = trimmed;
    }
  }

  const durationMs =
    typeof obj.durationMs === 'number' && Number.isFinite(obj.durationMs) && obj.durationMs >= 0
      ? Math.floor(obj.durationMs)
      : 0;
  const playable = typeof obj.playable === 'boolean' ? obj.playable : true;
  const isPreviewOnly = typeof obj.isPreviewOnly === 'boolean' ? obj.isPreviewOnly : undefined;

  return {
    uid,
    id,
    provider,
    title,
    artists,
    ...(artistIds && artistIds.length > 0 ? { artistIds } : {}),
    album,
    ...(albumId ? { albumId } : {}),
    coverUrl,
    durationMs,
    playable,
    ...(isPreviewOnly !== undefined ? { isPreviewOnly } : {})
  };
}

/** 校验并清洗持久化状态，防止非法字段触发启动崩溃或无界写盘。 */
export function sanitizePersistedState(raw: unknown): PersistedPlayerState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const queue: UnifiedTrack[] = [];
  if (Array.isArray(obj.queue)) {
    for (const item of obj.queue) {
      const track = sanitizeTrack(item);
      if (track) queue.push(track);
    }
  }

  let currentIndex = -1;
  if (
    queue.length > 0 &&
    typeof obj.currentIndex === 'number' &&
    Number.isInteger(obj.currentIndex) &&
    obj.currentIndex >= 0
  ) {
    currentIndex = Math.min(obj.currentIndex, queue.length - 1);
  }

  const theme = sanitizeThemeMode(obj.theme);
  const audioQuality = parseAudioQuality(obj.audioQuality);
  const resumeTimeMs =
    typeof obj.resumeTimeMs === 'number' && Number.isFinite(obj.resumeTimeMs) && obj.resumeTimeMs >= 0
      ? Math.min(86_400_000, Math.floor(obj.resumeTimeMs))
      : undefined;
  const settings =
    obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
      ? sanitizeAppSettings(obj.settings, theme)
      : undefined;

  const order = obj.shuffleOrder;
  const validOrder = Array.isArray(order) && order.length === queue.length &&
    order.every(i => Number.isInteger(i) && i >= 0 && i < queue.length) && new Set(order).size === queue.length;
  return {
    ...(validOrder ? { shuffleOrder: order } : {}),
    queue,
    currentIndex,
    playMode: sanitizePlayMode(obj.playMode),
    volume: sanitizeVolume(obj.volume),
    theme,
    ...(audioQuality ? { audioQuality } : {}),
    ...(resumeTimeMs !== undefined ? { resumeTimeMs } : {}),
    ...(settings ? { settings } : {})
  };
}

/** 播放器队列与偏好设置的本地 JSON 持久化存储（原子写入 + 损坏备份）。 */
export class StateStore {
  private readonly filePath: string;
  private queueHash = '';
  private slot = 0;

  private queuePath(slot: number) {
    return path.join(path.dirname(this.filePath), 'playback-queue-' + slot + '.json');
  }

  constructor(baseDir?: string) {
    const dir = baseDir ?? app.getPath('userData');
    this.filePath = path.join(dir, 'player-state.json');
  }

  private backupCorruptFile(): void {
    try {
      fs.renameSync(this.filePath, `${this.filePath}.corrupt`);
    } catch {
      // 忽略备份失败
    }
  }

  load(): PersistedPlayerState | null {
    if (!fs.existsSync(this.filePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      if (parsed?.queueSlot === 0 || parsed?.queueSlot === 1) {
        this.slot = parsed.queueSlot;
        try {
          const contents = fs.readFileSync(this.queuePath(this.slot), 'utf8');
          const digest = createHash('sha256').update(contents).digest('hex');
          if (digest !== parsed.queueHash) throw new Error('播放队列校验失败');
          const snapshot = JSON.parse(contents);
          parsed.queue = snapshot.queue;
          parsed.shuffleOrder = snapshot.shuffleOrder;
          this.queueHash = digest;
        } catch (error) {
          console.warn('[qianli] 无法恢复队列，保留播放器偏好', error);
          parsed.currentIndex = -1;
          this.queueHash = '';
        }
      }
      const sanitized = sanitizePersistedState(parsed);
      if (!sanitized) {
        this.backupCorruptFile();
        return null;
      }
      return sanitized;
    } catch (err) {
      console.warn('[qianli] Corrupted player-state.json detected; backing up to .corrupt:', err);
      this.backupCorruptFile();
      return null;
    }
  }

  save(state: PersistedPlayerState): boolean {
    const sanitized = sanitizePersistedState(state);
    if (!sanitized) return false;

    const {queue, shuffleOrder, ...preferences} = sanitized;
    const separate = queue.length > 200;
    const contents = separate ? JSON.stringify({queue, shuffleOrder}) : '';
    const digest = separate ? createHash('sha256').update(contents).digest('hex') : '';
    const changed = separate && digest !== this.queueHash;
    const slot = changed ? 1 - this.slot : this.slot;
    const payload = JSON.stringify(separate ? { ...preferences, queueSlot: slot, queueHash: digest } : sanitized);
    if (Buffer.byteLength(payload) + Buffer.byteLength(contents) > MAX_STATE_BYTES) {
      console.warn('[qianli] Persisted player state exceeds max byte budget; skipping save.');
      return false;
    }

    const dir = path.dirname(this.filePath);
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 先写备用槽，状态文件原子切换后才启用新队列。
      if (changed) fs.writeFileSync(this.queuePath(slot), contents, 'utf8');
      fs.writeFileSync(tmpPath, payload, 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
      this.queueHash = digest;
      this.slot = slot;
      for (const index of [0, 1]) {
        if (separate && index === slot) continue;
        const old = this.queuePath(index);
        try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch { /* 下次保存时重试 */ }
      }
      return true;
    } catch (err) {
      console.error('[qianli] Failed to save player state:', err);
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // 忽略临时文件清理异常
      }
      return false;
    }
  }
}
