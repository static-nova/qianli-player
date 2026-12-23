import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { UpdateCheckResult, UpdateDownloadProgress } from '@shared/types';
import type { AppLogger } from './logger';

export interface AutoUpdaterProgressLike {
  percent?: number;
  transferred?: number;
  total?: number;
  transferredBytes?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
}

export interface AutoUpdaterCheckResultLike {
  isUpdateAvailable?: boolean;
  updateInfo?: {
    version?: string;
    releaseNotes?: string | Array<{ note?: string | null }> | null;
  };
}

export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit?: boolean;
  logger?: {
    info(message?: unknown): void;
    warn(message?: unknown): void;
    error(message?: unknown): void;
  } | null;
  on(event: 'download-progress', listener: (info: AutoUpdaterProgressLike) => void): unknown;
  off?(event: 'download-progress', listener: (info: AutoUpdaterProgressLike) => void): unknown;
  removeListener?(
    event: 'download-progress',
    listener: (info: AutoUpdaterProgressLike) => void
  ): unknown;
  checkForUpdates(): Promise<AutoUpdaterCheckResultLike | null>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface AppUpdaterOptions {
  isPackaged?: boolean;
  onlineUpdates?: boolean;
  currentVersion?: string;
  hasUpdateConfig?: () => boolean;
  loadAutoUpdater?: () => Promise<AutoUpdaterLike>;
  onProgress?: (progress: UpdateDownloadProgress) => void;
  logger?: AppLogger;
}

function defaultHasUpdateConfig(): boolean {
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (!resPath) return false;
  return fs.existsSync(path.join(resPath, 'app-update.yml'));
}

async function defaultLoadAutoUpdater(): Promise<AutoUpdaterLike> {
  const mod = (await import('electron-updater')) as unknown as {
    autoUpdater?: AutoUpdaterLike;
    default?: { autoUpdater?: AutoUpdaterLike };
  };
  const updater = mod.autoUpdater ?? mod.default?.autoUpdater;
  if (!updater) {
    throw new Error('electron-updater autoUpdater instance unavailable');
  }
  return updater;
}

function normalizeReleaseNotes(
  notes: string | Array<{ note?: string | null }> | null | undefined
): string | undefined {
  if (!notes) return undefined;
  if (typeof notes === 'string') {
    const trimmed = notes.trim();
    return trimmed || undefined;
  }
  if (Array.isArray(notes)) {
    const joined = notes
      .map((item) => (typeof item?.note === 'string' ? item.note.trim() : ''))
      .filter(Boolean)
      .join('\n');
    return joined || undefined;
  }
  return undefined;
}

function toDownloadProgress(info: AutoUpdaterProgressLike): UpdateDownloadProgress {
  const finiteOrZero = (n: unknown): number =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;

  return {
    percent: Math.min(100, finiteOrZero(info.percent)),
    transferredBytes: finiteOrZero(info.transferred ?? info.transferredBytes),
    totalBytes: finiteOrZero(info.total ?? info.totalBytes),
    bytesPerSecond: finiteOrZero(info.bytesPerSecond)
  };
}

export class AppUpdater {
  private readonly isPackaged: boolean;
  private readonly onlineUpdates: boolean;
  private readonly currentVersion: string;
  private readonly hasUpdateConfig: () => boolean;
  private readonly loadAutoUpdater: () => Promise<AutoUpdaterLike>;
  private readonly onProgress?: (progress: UpdateDownloadProgress) => void;
  private readonly logger?: AppLogger;
  private lastCheckResult: UpdateCheckResult | null = null;
  private downloading = false;
  private installPromise: Promise<boolean> | null = null;

  constructor(options?: AppUpdaterOptions) {
    this.isPackaged = options?.isPackaged ?? Boolean(app.isPackaged);
    this.onlineUpdates = options?.onlineUpdates === true;
    this.currentVersion = options?.currentVersion ?? app.getVersion();
    this.hasUpdateConfig = options?.hasUpdateConfig ?? defaultHasUpdateConfig;
    this.loadAutoUpdater = options?.loadAutoUpdater ?? defaultLoadAutoUpdater;
    this.onProgress = options?.onProgress;
    this.logger = options?.logger;
  }

  private unsupportedReason(): string | undefined {
    if (!this.isPackaged) return '当前为开发模式或未配置在线更新源';
    if (process.env.PORTABLE_EXECUTABLE_FILE !== undefined || process.env.PORTABLE_EXECUTABLE_DIR !== undefined) {
      return '便携版请完全退出后手动替换便携包。';
    }
    if (!/^\d+\.\d+\.\d+$/.test(this.currentVersion)) return '预发布版请手动安装正式版。';
    if (!this.onlineUpdates || !this.hasUpdateConfig()) return '请备份数据，完全退出后手动安装新版。';
  }

  private async getConfiguredAutoUpdater(): Promise<AutoUpdaterLike> {
    const updater = await this.loadAutoUpdater();
    updater.autoDownload = false;
    if (this.logger) {
      updater.logger = {
        info: (msg?: unknown) => this.logger?.log('info', '[updater]', msg),
        warn: (msg?: unknown) => this.logger?.log('warn', '[updater]', msg),
        error: (msg?: unknown) => this.logger?.log('error', '[updater]', msg)
      };
    }
    return updater;
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    const reason = this.unsupportedReason();
    if (reason) {
      const unsupported: UpdateCheckResult = {
        status: 'unsupported',
        currentVersion: this.currentVersion,
        message: reason
      };
      this.lastCheckResult = unsupported;
      return unsupported;
    }

    try {
      const autoUpdater = await this.getConfiguredAutoUpdater();
      const raw = await autoUpdater.checkForUpdates();
      if (!raw) {
        const upToDate: UpdateCheckResult = {
          status: 'up-to-date',
          currentVersion: this.currentVersion
        };
        this.lastCheckResult = upToDate;
        return upToDate;
      }

      const latestVersion = raw.updateInfo?.version?.trim() || undefined;
      const isAvailable =
        typeof raw.isUpdateAvailable === 'boolean'
          ? raw.isUpdateAvailable
          : Boolean(latestVersion && latestVersion !== this.currentVersion);
      const releaseNotes = normalizeReleaseNotes(raw.updateInfo?.releaseNotes);

      const result: UpdateCheckResult = isAvailable
        ? {
            status: 'available',
            currentVersion: this.currentVersion,
            ...(latestVersion ? { latestVersion } : {}),
            ...(releaseNotes ? { releaseNotes } : {})
          }
        : {
            status: 'up-to-date',
            currentVersion: this.currentVersion,
            ...(latestVersion ? { latestVersion } : {})
          };

      this.lastCheckResult = result;
      this.logger?.log('info', `checkForUpdates completed: ${result.status}`, {
        currentVersion: result.currentVersion,
        latestVersion: result.latestVersion
      });
      return result;
    } catch (err) {
      const message = (err as Error)?.message || '检查更新失败';
      this.logger?.log('error', 'checkForUpdates failed', err);
      const errorRes: UpdateCheckResult = {
        status: 'error',
        currentVersion: this.currentVersion,
        message
      };
      this.lastCheckResult = errorRes;
      return errorRes;
    }
  }

  downloadAndInstall(): Promise<boolean> {
    if (this.unsupportedReason()) {
      return Promise.resolve(false);
    }
    if (this.installPromise) {
      return this.installPromise;
    }

    this.downloading = true;
    const task = (async (): Promise<boolean> => {
      if (this.lastCheckResult?.status !== 'available') {
        const checked = await this.checkForUpdates();
        if (checked.status !== 'available') {
          return false;
        }
      }

      try {
        const autoUpdater = await this.getConfiguredAutoUpdater();
        const progressListener = (info: AutoUpdaterProgressLike) => {
          this.onProgress?.(toDownloadProgress(info));
        };
        autoUpdater.on('download-progress', progressListener);
        try {
          await autoUpdater.downloadUpdate();
        } finally {
          if (typeof autoUpdater.off === 'function') {
            autoUpdater.off('download-progress', progressListener);
          } else if (typeof autoUpdater.removeListener === 'function') {
            autoUpdater.removeListener('download-progress', progressListener);
          }
        }

        this.logger?.log('info', 'update downloaded; invoking quitAndInstall');
        autoUpdater.quitAndInstall(false, true);
        return true;
      } catch (err) {
        this.logger?.log('error', 'downloadAndInstall failed', err);
        return false;
      }
    })().finally(() => {
      this.downloading = false;
      if (this.installPromise === task) {
        this.installPromise = null;
      }
    });

    this.installPromise = task;
    return task;
  }
}
