import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { app } from 'electron';
import { parseAudioQuality, sanitizeProviderQualities } from '@shared/audio-quality';
import { isProviderId } from '@shared/providers';
import { sanitizeAppSettings } from '@shared/settings';
import {
  MAX_PLAYER_STATE_BYTES as MAX_STATE_BYTES,
  type PersistedPlayerMetaState,
  type PersistedPlayerState,
  type PlayMode,
  type ProviderId,
  type StateSaveMetaResult,
  type ThemeMode,
  type UnifiedTrack
} from '@shared/types';

export const INLINE_QUEUE_MAX_TRACKS = 200;
const SIDECAR_PROBE_BYTES = 64;
const VALID_THEMES = new Set<ThemeMode>(['dark', 'light']);
const VALID_PLAY_MODES = new Set<PlayMode>(['list', 'shuffle', 'repeat-one']);

export interface SanitizedStateDetails {
  state: PersistedPlayerState;
  droppedTracks: boolean;
  currentDroppedOrClamped: boolean;
  shuffleChanged: boolean;
}

interface FileMetaProbe {
  byteLength: number;
  mtimeMs: number;
  ctimeMs: number;
  headBytes: Buffer;
  tailBytes: Buffer;
}

interface VerifiedQueueSnapshot {
  queue: UnifiedTrack[];
  shuffleOrder?: number[];
  separate: boolean;
  digest: string;
  slot: 0 | 1;
  queueVersion: number;
  sidecarMeta: FileMetaProbe | null;
  dirtyOnDisk: boolean;
}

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
  if (!isProviderId(obj.provider)) return null;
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

/** 校验并清洗持久化状态，并按旧位置到新位置映射同步维护索引、进度与随机顺序。 */
export function sanitizePersistedStateDetailed(raw: unknown): SanitizedStateDetails | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const rawQueue = Array.isArray(obj.queue) ? obj.queue : [];
  const queue: UnifiedTrack[] = [];
  const oldToNew: number[] = new Array(rawQueue.length);
  let droppedTracks = false;

  for (let i = 0; i < rawQueue.length; i++) {
    const track = sanitizeTrack(rawQueue[i]);
    if (track) {
      oldToNew[i] = queue.length;
      queue.push(track);
    } else {
      oldToNew[i] = -1;
      droppedTracks = true;
    }
  }

  let currentIndex = -1;
  let currentDroppedOrClamped = false;
  if (typeof obj.currentIndex === 'number' && Number.isInteger(obj.currentIndex) && obj.currentIndex >= 0) {
    if (queue.length === 0) {
      currentIndex = -1;
      currentDroppedOrClamped = true;
    } else if (obj.currentIndex < oldToNew.length) {
      const mapped = oldToNew[obj.currentIndex];
      if (mapped >= 0) {
        currentIndex = mapped;
      } else {
        currentIndex = -1;
        currentDroppedOrClamped = true;
      }
    } else {
      // 越界索引裁剪到末尾以兼容既有容错约束，但原位置不存在，不得保留旧进度
      currentIndex = queue.length - 1;
      currentDroppedOrClamped = true;
    }
  }

  const theme = sanitizeThemeMode(obj.theme);
  const audioQuality = parseAudioQuality(obj.audioQuality);
  const audioQualityByProvider = sanitizeProviderQualities(obj.audioQualityByProvider);
  const audioQualities = sanitizeProviderQualities(obj.audioQualities);
  const hasAudioQualities = Object.keys(audioQualities).length > 0;
  const resumeTimeMs =
    !currentDroppedOrClamped &&
    currentIndex >= 0 &&
    typeof obj.resumeTimeMs === 'number' &&
    Number.isFinite(obj.resumeTimeMs) &&
    obj.resumeTimeMs >= 0
      ? Math.min(86_400_000, Math.floor(obj.resumeTimeMs))
      : undefined;
  const settings =
    obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
      ? sanitizeAppSettings(obj.settings, theme)
      : undefined;

  let shuffleOrder: number[] | undefined;
  let shuffleChanged = false;
  const order = obj.shuffleOrder;
  if (Array.isArray(order)) {
    if (rawQueue.length === 0 && order.length === 0) {
      shuffleOrder = [];
    } else if (order.length === rawQueue.length && rawQueue.length > 0) {
      const seen = new Set<number>();
      let validRawPerm = true;
      for (const idx of order) {
        if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= rawQueue.length || seen.has(idx)) {
          validRawPerm = false;
          break;
        }
        seen.add(idx);
      }
      if (validRawPerm) {
        const mappedOrder: number[] = [];
        for (const oldIdx of order) {
          const newIdx = oldToNew[oldIdx];
          if (newIdx >= 0) mappedOrder.push(newIdx);
        }
        if (mappedOrder.length === queue.length) {
          shuffleOrder = mappedOrder;
          if (droppedTracks) shuffleChanged = true;
        } else {
          shuffleChanged = true;
        }
      } else {
        shuffleChanged = true;
      }
    } else {
      shuffleChanged = true;
    }
  }

  const state: PersistedPlayerState = {
    ...(shuffleOrder !== undefined ? { shuffleOrder } : {}),
    queue,
    currentIndex,
    playMode: sanitizePlayMode(obj.playMode),
    volume: sanitizeVolume(obj.volume),
    theme,
    ...(audioQuality ? { audioQuality } : {}),
    ...(Object.keys(audioQualityByProvider).length ? { audioQualityByProvider } : {}),
    ...(hasAudioQualities ? { audioQualities } : {}),
    ...(resumeTimeMs !== undefined ? { resumeTimeMs } : {}),
    ...(settings ? { settings } : {})
  };

  return { state, droppedTracks, currentDroppedOrClamped, shuffleChanged };
}

/** 校验并清洗持久化状态，防止非法字段触发启动崩溃或无界写盘。 */
export function sanitizePersistedState(raw: unknown): PersistedPlayerState | null {
  return sanitizePersistedStateDetailed(raw)?.state ?? null;
}

/** 轻量校验元数据状态（不遍历曲目队列）。 */
export function sanitizePersistedMetaState(raw: unknown): PersistedPlayerMetaState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.queueVersion !== 'number' ||
    !Number.isSafeInteger(obj.queueVersion) ||
    obj.queueVersion < 0
  ) {
    return null;
  }
  const currentIndex =
    typeof obj.currentIndex === 'number' && Number.isInteger(obj.currentIndex) && obj.currentIndex >= -1
      ? obj.currentIndex
      : -1;
  const theme = sanitizeThemeMode(obj.theme);
  const audioQuality = parseAudioQuality(obj.audioQuality);
  const audioQualityByProvider = sanitizeProviderQualities(obj.audioQualityByProvider);
  const audioQualities = sanitizeProviderQualities(obj.audioQualities);
  const hasAudioQualities = Object.keys(audioQualities).length > 0;
  const resumeTimeMs =
    currentIndex >= 0 &&
    typeof obj.resumeTimeMs === 'number' &&
    Number.isFinite(obj.resumeTimeMs) &&
    obj.resumeTimeMs >= 0
      ? Math.min(86_400_000, Math.floor(obj.resumeTimeMs))
      : undefined;
  const settings =
    obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
      ? sanitizeAppSettings(obj.settings, theme)
      : undefined;

  return {
    queueVersion: obj.queueVersion,
    currentIndex,
    playMode: sanitizePlayMode(obj.playMode),
    volume: sanitizeVolume(obj.volume),
    theme,
    ...(audioQuality ? { audioQuality } : {}),
    ...(Object.keys(audioQualityByProvider).length ? { audioQualityByProvider } : {}),
    ...(hasAudioQualities ? { audioQualities } : {}),
    ...(resumeTimeMs !== undefined ? { resumeTimeMs } : {}),
    ...(settings ? { settings } : {})
  };
}

function probeFileMetaSync(filePath: string): FileMetaProbe | null {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const probeLen = Math.min(SIDECAR_PROBE_BYTES, stat.size);
    const headBytes = Buffer.alloc(probeLen);
    const tailBytes = Buffer.alloc(probeLen);
    if (probeLen > 0) {
      fd = fs.openSync(filePath, 'r');
      const headRead = fs.readSync(fd, headBytes, 0, probeLen, 0);
      const tailOffset = Math.max(0, stat.size - probeLen);
      const tailRead = fs.readSync(fd, tailBytes, 0, probeLen, tailOffset);
      if (headRead !== probeLen || tailRead !== probeLen) return null;
    }
    return {
      byteLength: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      headBytes,
      tailBytes
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // 忽略关闭异常
      }
    }
  }
}

async function probeFileMetaAsync(filePath: string): Promise<FileMetaProbe | null> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) return null;
    const probeLen = Math.min(SIDECAR_PROBE_BYTES, stat.size);
    const headBytes = Buffer.alloc(probeLen);
    const tailBytes = Buffer.alloc(probeLen);
    if (probeLen > 0) {
      handle = await fs.promises.open(filePath, 'r');
      const headRes = await handle.read(headBytes, 0, probeLen, 0);
      const tailOffset = Math.max(0, stat.size - probeLen);
      const tailRes = await handle.read(tailBytes, 0, probeLen, tailOffset);
      if (headRes.bytesRead !== probeLen || tailRes.bytesRead !== probeLen) return null;
    }
    return {
      byteLength: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      headBytes,
      tailBytes
    };
  } catch {
    return null;
  } finally {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // 忽略关闭异常
      }
    }
  }
}

function sameFileMeta(actual: FileMetaProbe | null, expected: FileMetaProbe | null): boolean {
  if (!actual || !expected) return false;
  return (
    actual.byteLength === expected.byteLength &&
    actual.mtimeMs === expected.mtimeMs &&
    actual.ctimeMs === expected.ctimeMs &&
    actual.headBytes.equals(expected.headBytes) &&
    actual.tailBytes.equals(expected.tailBytes)
  );
}

function matchesExpectedContents(actual: FileMetaProbe | null, expectedBuffer: Buffer): boolean {
  if (!actual || actual.byteLength !== expectedBuffer.byteLength) return false;
  const probeLen = Math.min(SIDECAR_PROBE_BYTES, expectedBuffer.byteLength);
  if (probeLen === 0) return true;
  const expectedHead = expectedBuffer.subarray(0, probeLen);
  const expectedTail = expectedBuffer.subarray(expectedBuffer.byteLength - probeLen);
  return actual.headBytes.equals(expectedHead) && actual.tailBytes.equals(expectedTail);
}

function safeUnlinkSync(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // 下次保存时重试
  }
}

async function safeUnlinkAsync(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch {
    // 文件不存在或删除失败时忽略，下次保存时重试
  }
}

/** 播放器队列与偏好设置的本地 JSON 持久化存储（原子写入 + 分文件校验 + 异步排队与写代隔离）。 */
export class StateStore {
  private readonly filePath: string;
  private queueHash = '';
  private slot: 0 | 1 = 0;
  private verifiedSnapshot: VerifiedQueueSnapshot | null = null;
  private writeEpoch = 0;
  private tmpSeq = 0;
  private writeChain: Promise<unknown> = Promise.resolve();

  private queuePath(slot: 0 | 1): string {
    return path.join(path.dirname(this.filePath), `playback-queue-${slot}.json`);
  }

  private nextTmpPath(basePath: string): string {
    this.tmpSeq += 1;
    return `${basePath}.${process.pid}.${Date.now()}.${this.tmpSeq}.tmp`;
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

  private enqueueWrite<T>(task: (epoch: number) => Promise<T>): Promise<T> {
    const epoch = ++this.writeEpoch;
    const run = this.writeChain.then(
      () => task(epoch),
      () => task(epoch)
    );
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  async flushPendingWrites(): Promise<void> {
    await this.writeChain;
  }

  load(): PersistedPlayerState | null {
    if (!fs.existsSync(this.filePath)) {
      this.verifiedSnapshot = null;
      this.queueHash = '';
      return null;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      let loadedFromSidecar = false;
      let sidecarFailed = false;
      let sidecarDigest = '';
      let sidecarMeta: FileMetaProbe | null = null;
      let loadedSlot: 0 | 1 = this.slot;

      if (parsed?.queueSlot === 0 || parsed?.queueSlot === 1) {
        loadedSlot = parsed.queueSlot;
        this.slot = loadedSlot;
        const sidecarFile = this.queuePath(loadedSlot);
        try {
          const contents = fs.readFileSync(sidecarFile, 'utf8');
          const digest = createHash('sha256').update(contents).digest('hex');
          if (digest !== parsed.queueHash) throw new Error('播放队列校验失败');
          const snapshot = JSON.parse(contents);
          parsed.queue = snapshot.queue;
          parsed.shuffleOrder = snapshot.shuffleOrder;
          loadedFromSidecar = true;
          sidecarDigest = digest;
          sidecarMeta = probeFileMetaSync(sidecarFile);
          this.queueHash = digest;
        } catch (error) {
          console.warn('[qianli] 无法恢复队列，保留播放器偏好', error);
          parsed.queue = [];
          parsed.currentIndex = -1;
          delete parsed.shuffleOrder;
          delete parsed.resumeTimeMs;
          this.queueHash = '';
          sidecarFailed = true;
        }
      }

      const detailed = sanitizePersistedStateDetailed(parsed);
      if (!detailed) {
        this.verifiedSnapshot = null;
        this.queueHash = '';
        this.backupCorruptFile();
        return null;
      }

      const { state, droppedTracks, currentDroppedOrClamped, shuffleChanged } = detailed;
      const dirtyOnDisk = sidecarFailed || droppedTracks || currentDroppedOrClamped || shuffleChanged;
      const separate = loadedFromSidecar && state.queue.length > INLINE_QUEUE_MAX_TRACKS;

      this.verifiedSnapshot = sidecarFailed
        ? null
        : {
            queue: state.queue,
            ...(state.shuffleOrder !== undefined ? { shuffleOrder: state.shuffleOrder } : {}),
            separate,
            digest: separate ? sidecarDigest : '',
            slot: loadedSlot,
            queueVersion: 0,
            sidecarMeta: separate ? sidecarMeta : null,
            dirtyOnDisk
          };

      return state;
    } catch (err) {
      console.warn('[qianli] Corrupted player-state.json detected; backing up to .corrupt:', err);
      this.verifiedSnapshot = null;
      this.queueHash = '';
      this.backupCorruptFile();
      return null;
    }
  }

  save(state: PersistedPlayerState, queueVersion?: number): boolean {
    const detailed = sanitizePersistedStateDetailed(state);
    if (!detailed) return false;
    const epoch = ++this.writeEpoch;
    return this.commitFullSync(detailed.state, queueVersion, epoch);
  }

  saveSanitized(state: PersistedPlayerState, queueVersion?: number): boolean {
    const epoch = ++this.writeEpoch;
    return this.commitFullSync(state, queueVersion, epoch);
  }

  saveSanitizedAsync(state: PersistedPlayerState, queueVersion?: number): Promise<boolean> {
    return this.enqueueWrite(async (epoch) => {
      if (epoch !== this.writeEpoch) return true;
      return this.commitFullAsync(state, queueVersion, epoch);
    });
  }

  saveMeta(meta: PersistedPlayerMetaState): StateSaveMetaResult {
    const safeMeta = sanitizePersistedMetaState(meta);
    if (!safeMeta) return { saved: false };
    const epoch = ++this.writeEpoch;
    return this.commitMetaSync(safeMeta, epoch);
  }

  saveMetaAsync(meta: PersistedPlayerMetaState): Promise<StateSaveMetaResult> {
    const safeMeta = sanitizePersistedMetaState(meta);
    if (!safeMeta) return Promise.resolve({ saved: false });
    return this.enqueueWrite(async (epoch) => {
      if (epoch !== this.writeEpoch) {
        return { saved: true, queueVersion: safeMeta.queueVersion };
      }
      return this.commitMetaAsync(safeMeta, epoch);
    });
  }

  private resolveMetaPreferences(
    meta: PersistedPlayerMetaState,
    snapshot: VerifiedQueueSnapshot
  ): Omit<PersistedPlayerState, 'queue' | 'shuffleOrder'> | null {
    if (snapshot.dirtyOnDisk || meta.queueVersion !== snapshot.queueVersion) {
      return null;
    }
    const queueLen = snapshot.queue.length;
    if (queueLen === 0) {
      if (meta.currentIndex !== -1) return null;
    } else if (meta.currentIndex >= queueLen) {
      return null;
    }
    const resumeTimeMs = meta.currentIndex >= 0 ? meta.resumeTimeMs : undefined;
    return {
      currentIndex: meta.currentIndex,
      playMode: meta.playMode,
      volume: meta.volume,
      theme: meta.theme,
      ...(meta.audioQuality ? { audioQuality: meta.audioQuality } : {}),
      ...(meta.audioQualityByProvider ? { audioQualityByProvider: meta.audioQualityByProvider } : {}),
      ...(meta.audioQualities && Object.keys(meta.audioQualities).length > 0 ? { audioQualities: meta.audioQualities } : {}),
      ...(resumeTimeMs !== undefined ? { resumeTimeMs } : {}),
      ...(meta.settings ? { settings: meta.settings } : {})
    };
  }

  private commitFullSync(
    sanitized: PersistedPlayerState,
    queueVersion: number | undefined,
    epoch: number
  ): boolean {
    if (epoch !== this.writeEpoch) return true;
    const { queue, shuffleOrder, ...preferences } = sanitized;
    const separate = queue.length > INLINE_QUEUE_MAX_TRACKS;
    const prev = this.verifiedSnapshot;
    const sidecarContents = separate ? JSON.stringify({ queue, shuffleOrder }) : '';
    const sidecarBuf = separate ? Buffer.from(sidecarContents, 'utf8') : Buffer.alloc(0);
    const digest = separate ? createHash('sha256').update(sidecarBuf).digest('hex') : '';

    let canReuseSidecar = false;
    if (separate && prev && prev.separate && prev.digest === digest && prev.sidecarMeta) {
      const activeMeta = probeFileMetaSync(this.queuePath(prev.slot));
      canReuseSidecar = sameFileMeta(activeMeta, prev.sidecarMeta);
    }

    const writeNewSidecar = separate && !canReuseSidecar;
    const nextSlot: 0 | 1 = separate ? (writeNewSidecar ? (this.slot === 0 ? 1 : 0) : prev!.slot) : this.slot;
    const payload = JSON.stringify(
      separate ? { ...preferences, queueSlot: nextSlot, queueHash: digest } : sanitized
    );
    if (Buffer.byteLength(payload) + sidecarBuf.byteLength > MAX_STATE_BYTES) {
      console.warn('[qianli] Persisted player state exceeds max byte budget; skipping save.');
      return false;
    }

    const dir = path.dirname(this.filePath);
    const stateTmp = this.nextTmpPath(this.filePath);
    const nextSidecarPath = this.queuePath(nextSlot);
    const sidecarTmp = writeNewSidecar ? this.nextTmpPath(nextSidecarPath) : '';
    let newSidecarCommitted = false;

    try {
      fs.mkdirSync(dir, { recursive: true });
      let nextSidecarMeta: FileMetaProbe | null = canReuseSidecar ? prev!.sidecarMeta : null;
      if (writeNewSidecar) {
        fs.writeFileSync(sidecarTmp, sidecarBuf);
        fs.renameSync(sidecarTmp, nextSidecarPath);
        newSidecarCommitted = true;
        nextSidecarMeta = probeFileMetaSync(nextSidecarPath);
        if (!matchesExpectedContents(nextSidecarMeta, sidecarBuf)) {
          throw new Error('重建播放队列文件后校验失败');
        }
      }
      fs.writeFileSync(stateTmp, payload, 'utf-8');
      fs.renameSync(stateTmp, this.filePath);

      this.queueHash = digest;
      this.slot = nextSlot;
      this.verifiedSnapshot = {
        queue,
        ...(shuffleOrder !== undefined ? { shuffleOrder } : {}),
        separate,
        digest,
        slot: nextSlot,
        queueVersion: queueVersion ?? (prev ? prev.queueVersion + 1 : 0),
        sidecarMeta: separate ? nextSidecarMeta : null,
        dirtyOnDisk: false
      };

      for (const index of [0, 1] as const) {
        if (separate && index === nextSlot) continue;
        safeUnlinkSync(this.queuePath(index));
      }
      return true;
    } catch (err) {
      console.error('[qianli] Failed to save player state:', err);
      if (stateTmp) safeUnlinkSync(stateTmp);
      if (sidecarTmp) safeUnlinkSync(sidecarTmp);
      if (newSidecarCommitted && nextSlot !== this.slot) {
        safeUnlinkSync(nextSidecarPath);
      }
      return false;
    }
  }

  private async commitFullAsync(
    sanitized: PersistedPlayerState,
    queueVersion: number | undefined,
    epoch: number
  ): Promise<boolean> {
    if (epoch !== this.writeEpoch) return true;
    const { queue, shuffleOrder, ...preferences } = sanitized;
    const separate = queue.length > INLINE_QUEUE_MAX_TRACKS;
    const prev = this.verifiedSnapshot;
    const sidecarContents = separate ? JSON.stringify({ queue, shuffleOrder }) : '';
    const sidecarBuf = separate ? Buffer.from(sidecarContents, 'utf8') : Buffer.alloc(0);
    const digest = separate ? createHash('sha256').update(sidecarBuf).digest('hex') : '';

    let canReuseSidecar = false;
    if (separate && prev && prev.separate && prev.digest === digest && prev.sidecarMeta) {
      const activeMeta = await probeFileMetaAsync(this.queuePath(prev.slot));
      if (epoch !== this.writeEpoch) return true;
      canReuseSidecar = sameFileMeta(activeMeta, prev.sidecarMeta);
    }

    const writeNewSidecar = separate && !canReuseSidecar;
    const nextSlot: 0 | 1 = separate ? (writeNewSidecar ? (this.slot === 0 ? 1 : 0) : prev!.slot) : this.slot;
    const payload = JSON.stringify(
      separate ? { ...preferences, queueSlot: nextSlot, queueHash: digest } : sanitized
    );
    if (Buffer.byteLength(payload) + sidecarBuf.byteLength > MAX_STATE_BYTES) {
      console.warn('[qianli] Persisted player state exceeds max byte budget; skipping save.');
      return false;
    }

    const dir = path.dirname(this.filePath);
    const stateTmp = this.nextTmpPath(this.filePath);
    const nextSidecarPath = this.queuePath(nextSlot);
    const sidecarTmp = writeNewSidecar ? this.nextTmpPath(nextSidecarPath) : '';
    let newSidecarCommitted = false;

    try {
      await fs.promises.mkdir(dir, { recursive: true });
      if (epoch !== this.writeEpoch) return true;

      let nextSidecarMeta: FileMetaProbe | null = canReuseSidecar ? prev!.sidecarMeta : null;
      if (writeNewSidecar) {
        await fs.promises.writeFile(sidecarTmp, sidecarBuf);
        if (epoch !== this.writeEpoch) {
          await safeUnlinkAsync(sidecarTmp);
          return true;
        }
        await fs.promises.rename(sidecarTmp, nextSidecarPath);
        newSidecarCommitted = true;
        nextSidecarMeta = await probeFileMetaAsync(nextSidecarPath);
        if (!matchesExpectedContents(nextSidecarMeta, sidecarBuf)) {
          throw new Error('重建播放队列文件后校验失败');
        }
        if (epoch !== this.writeEpoch) {
          if (nextSlot !== this.slot) await safeUnlinkAsync(nextSidecarPath);
          return true;
        }
      }

      await fs.promises.writeFile(stateTmp, payload, 'utf-8');
      if (epoch !== this.writeEpoch) {
        await safeUnlinkAsync(stateTmp);
        if (newSidecarCommitted && nextSlot !== this.slot) await safeUnlinkAsync(nextSidecarPath);
        return true;
      }
      await fs.promises.rename(stateTmp, this.filePath);

      this.queueHash = digest;
      this.slot = nextSlot;
      this.verifiedSnapshot = {
        queue,
        ...(shuffleOrder !== undefined ? { shuffleOrder } : {}),
        separate,
        digest,
        slot: nextSlot,
        queueVersion: queueVersion ?? (prev ? prev.queueVersion + 1 : 0),
        sidecarMeta: separate ? nextSidecarMeta : null,
        dirtyOnDisk: false
      };

      for (const index of [0, 1] as const) {
        if (epoch !== this.writeEpoch) return true;
        if (separate && index === nextSlot) continue;
        await safeUnlinkAsync(this.queuePath(index));
      }
      return true;
    } catch (err) {
      console.error('[qianli] Failed to save player state:', err);
      await safeUnlinkAsync(stateTmp);
      if (sidecarTmp) await safeUnlinkAsync(sidecarTmp);
      if (newSidecarCommitted && nextSlot !== this.slot) {
        await safeUnlinkAsync(nextSidecarPath);
      }
      return false;
    }
  }

  private commitMetaSync(meta: PersistedPlayerMetaState, epoch: number): StateSaveMetaResult {
    if (epoch !== this.writeEpoch) return { saved: true, queueVersion: meta.queueVersion };
    const snapshot = this.verifiedSnapshot;
    if (!snapshot) return { saved: false, needsFullQueue: true };
    const preferences = this.resolveMetaPreferences(meta, snapshot);
    if (!preferences) return { saved: false, needsFullQueue: true };

    let nextSlot: 0 | 1 = snapshot.slot;
    let nextSidecarMeta = snapshot.sidecarMeta;
    let writeNewSidecar = false;
    let sidecarBuf: Buffer | null = null;
    let sidecarDigest = snapshot.digest;

    if (snapshot.separate) {
      const currentMeta = probeFileMetaSync(this.queuePath(snapshot.slot));
      if (!sameFileMeta(currentMeta, snapshot.sidecarMeta)) {
        writeNewSidecar = true;
        nextSlot = this.slot === 0 ? 1 : 0;
        sidecarBuf = Buffer.from(
          JSON.stringify({ queue: snapshot.queue, shuffleOrder: snapshot.shuffleOrder }),
          'utf8'
        );
        sidecarDigest = createHash('sha256').update(sidecarBuf).digest('hex');
      }
    }

    const payload = JSON.stringify(
      snapshot.separate
        ? { ...preferences, queueSlot: nextSlot, queueHash: sidecarDigest }
        : {
            ...(snapshot.shuffleOrder !== undefined ? { shuffleOrder: snapshot.shuffleOrder } : {}),
            queue: snapshot.queue,
            ...preferences
          }
    );
    const sidecarBytes = sidecarBuf
      ? sidecarBuf.byteLength
      : snapshot.separate
        ? (snapshot.sidecarMeta?.byteLength ?? 0)
        : 0;
    const totalBytes = Buffer.byteLength(payload) + sidecarBytes;
    if (totalBytes > MAX_STATE_BYTES) {
      console.warn('[qianli] Persisted player state exceeds max byte budget; skipping save.');
      return { saved: false };
    }

    const dir = path.dirname(this.filePath);
    const stateTmp = this.nextTmpPath(this.filePath);
    const nextSidecarPath = this.queuePath(nextSlot);
    const sidecarTmp = writeNewSidecar ? this.nextTmpPath(nextSidecarPath) : '';
    let newSidecarCommitted = false;

    try {
      fs.mkdirSync(dir, { recursive: true });
      if (writeNewSidecar && sidecarBuf) {
        fs.writeFileSync(sidecarTmp, sidecarBuf);
        fs.renameSync(sidecarTmp, nextSidecarPath);
        newSidecarCommitted = true;
        nextSidecarMeta = probeFileMetaSync(nextSidecarPath);
        if (!matchesExpectedContents(nextSidecarMeta, sidecarBuf)) {
          throw new Error('重建播放队列文件后校验失败');
        }
      }
      fs.writeFileSync(stateTmp, payload, 'utf-8');
      fs.renameSync(stateTmp, this.filePath);

      this.queueHash = sidecarDigest;
      this.slot = nextSlot;
      snapshot.slot = nextSlot;
      snapshot.digest = sidecarDigest;
      snapshot.sidecarMeta = snapshot.separate ? nextSidecarMeta : null;

      if (writeNewSidecar) {
        for (const index of [0, 1] as const) {
          if (snapshot.separate && index === nextSlot) continue;
          safeUnlinkSync(this.queuePath(index));
        }
      }
      return { saved: true, queueVersion: snapshot.queueVersion };
    } catch (err) {
      console.error('[qianli] Failed to save player state metadata:', err);
      safeUnlinkSync(stateTmp);
      if (sidecarTmp) safeUnlinkSync(sidecarTmp);
      if (newSidecarCommitted && nextSlot !== this.slot) {
        safeUnlinkSync(nextSidecarPath);
      }
      return { saved: false };
    }
  }

  private async commitMetaAsync(
    meta: PersistedPlayerMetaState,
    epoch: number
  ): Promise<StateSaveMetaResult> {
    if (epoch !== this.writeEpoch) return { saved: true, queueVersion: meta.queueVersion };
    const snapshot = this.verifiedSnapshot;
    if (!snapshot) return { saved: false, needsFullQueue: true };
    const preferences = this.resolveMetaPreferences(meta, snapshot);
    if (!preferences) return { saved: false, needsFullQueue: true };

    let nextSlot: 0 | 1 = snapshot.slot;
    let nextSidecarMeta = snapshot.sidecarMeta;
    let writeNewSidecar = false;
    let sidecarBuf: Buffer | null = null;
    let sidecarDigest = snapshot.digest;

    if (snapshot.separate) {
      const currentMeta = await probeFileMetaAsync(this.queuePath(snapshot.slot));
      if (epoch !== this.writeEpoch) return { saved: true, queueVersion: meta.queueVersion };
      if (!sameFileMeta(currentMeta, snapshot.sidecarMeta)) {
        writeNewSidecar = true;
        nextSlot = this.slot === 0 ? 1 : 0;
        sidecarBuf = Buffer.from(
          JSON.stringify({ queue: snapshot.queue, shuffleOrder: snapshot.shuffleOrder }),
          'utf8'
        );
        sidecarDigest = createHash('sha256').update(sidecarBuf).digest('hex');
      }
    }

    const payload = JSON.stringify(
      snapshot.separate
        ? { ...preferences, queueSlot: nextSlot, queueHash: sidecarDigest }
        : {
            ...(snapshot.shuffleOrder !== undefined ? { shuffleOrder: snapshot.shuffleOrder } : {}),
            queue: snapshot.queue,
            ...preferences
          }
    );
    const sidecarBytes = sidecarBuf
      ? sidecarBuf.byteLength
      : snapshot.separate
        ? (snapshot.sidecarMeta?.byteLength ?? 0)
        : 0;
    const totalBytes = Buffer.byteLength(payload) + sidecarBytes;
    if (totalBytes > MAX_STATE_BYTES) {
      console.warn('[qianli] Persisted player state exceeds max byte budget; skipping save.');
      return { saved: false };
    }

    const dir = path.dirname(this.filePath);
    const stateTmp = this.nextTmpPath(this.filePath);
    const nextSidecarPath = this.queuePath(nextSlot);
    const sidecarTmp = writeNewSidecar ? this.nextTmpPath(nextSidecarPath) : '';
    let newSidecarCommitted = false;

    try {
      await fs.promises.mkdir(dir, { recursive: true });
      if (epoch !== this.writeEpoch) return { saved: true, queueVersion: meta.queueVersion };

      if (writeNewSidecar && sidecarBuf) {
        await fs.promises.writeFile(sidecarTmp, sidecarBuf);
        if (epoch !== this.writeEpoch) {
          await safeUnlinkAsync(sidecarTmp);
          return { saved: true, queueVersion: meta.queueVersion };
        }
        await fs.promises.rename(sidecarTmp, nextSidecarPath);
        newSidecarCommitted = true;
        nextSidecarMeta = await probeFileMetaAsync(nextSidecarPath);
        if (!matchesExpectedContents(nextSidecarMeta, sidecarBuf)) {
          throw new Error('重建播放队列文件后校验失败');
        }
        if (epoch !== this.writeEpoch) {
          if (nextSlot !== this.slot) await safeUnlinkAsync(nextSidecarPath);
          return { saved: true, queueVersion: meta.queueVersion };
        }
      }

      await fs.promises.writeFile(stateTmp, payload, 'utf-8');
      if (epoch !== this.writeEpoch) {
        await safeUnlinkAsync(stateTmp);
        if (newSidecarCommitted && nextSlot !== this.slot) await safeUnlinkAsync(nextSidecarPath);
        return { saved: true, queueVersion: meta.queueVersion };
      }
      await fs.promises.rename(stateTmp, this.filePath);

      this.queueHash = sidecarDigest;
      this.slot = nextSlot;
      snapshot.slot = nextSlot;
      snapshot.digest = sidecarDigest;
      snapshot.sidecarMeta = snapshot.separate ? nextSidecarMeta : null;

      if (writeNewSidecar) {
        for (const index of [0, 1] as const) {
          if (epoch !== this.writeEpoch) return { saved: true, queueVersion: meta.queueVersion };
          if (snapshot.separate && index === nextSlot) continue;
          await safeUnlinkAsync(this.queuePath(index));
        }
      }
      return { saved: true, queueVersion: snapshot.queueVersion };
    } catch (err) {
      console.error('[qianli] Failed to save player state metadata:', err);
      await safeUnlinkAsync(stateTmp);
      if (sidecarTmp) await safeUnlinkAsync(sidecarTmp);
      if (newSidecarCommitted && nextSlot !== this.slot) {
        await safeUnlinkAsync(nextSidecarPath);
      }
      return { saved: false };
    }
  }
}
