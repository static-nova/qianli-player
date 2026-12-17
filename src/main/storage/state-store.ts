import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { parseAudioQuality } from '@shared/audio-quality';
import { sanitizeAppSettings } from '@shared/settings';
import type { PersistedPlayerState, PlayMode, ProviderId, ThemeMode, UnifiedTrack } from '@shared/types';

const VALID_THEMES = new Set<ThemeMode>(['dark', 'light']);
const VALID_PLAY_MODES = new Set<PlayMode>(['list', 'shuffle', 'repeat-one']);
const MAX_QUEUE_LENGTH = 200;
const MAX_STATE_BYTES = 512 * 1024;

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
      if (queue.length >= MAX_QUEUE_LENGTH) break;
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

  return {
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
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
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

    const payload = JSON.stringify(sanitized, null, 2);
    if (Buffer.byteLength(payload, 'utf-8') > MAX_STATE_BYTES) {
      console.warn('[qianli] Persisted player state exceeds max byte budget; skipping save.');
      return false;
    }

    const dir = path.dirname(this.filePath);
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmpPath, payload, 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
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
