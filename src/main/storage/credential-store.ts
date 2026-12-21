import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { ONLINE_PROVIDERS, isOnlineProviderId as isValidProvider } from '@shared/providers';
import type {
  CredentialPersistenceReason,
  CredentialPersistenceState,
  OnlineProviderId
} from '@shared/types';

interface EncryptedVault {
  encrypted: boolean;
  data: Partial<Record<OnlineProviderId, string>>;
}

export interface CredentialWriteResult {
  persistence: CredentialPersistenceState;
  reason?: CredentialPersistenceReason;
  logoutMarkerWritten?: boolean;
}

export interface ProviderCredentialPayload {
  v: 1;
  cookie?: string;
  accessToken?: string;
  refreshToken?: string;
  accountId?: string;
  loginType?: string;
  expiresAt?: number;
  extra?: Record<string, string>;
}

/** 基于 Electron safeStorage 的本地凭证加密存储（拒绝明文降级落盘，原子写入，支持退出墓碑保护）。 */
export class CredentialStore {
  private readonly filePath: string;
  private readonly logoutMarkerPath: string;
  private readonly cache = new Map<OnlineProviderId, string>();
  private readonly pendingClearProviders = new Set<OnlineProviderId>();
  private readonly lastWriteState = new Map<OnlineProviderId, CredentialWriteResult>();
  private vaultLocked = false;

  constructor(baseDir?: string) {
    const dir = baseDir ?? app.getPath('userData');
    this.filePath = path.join(dir, 'credentials.vault.json');
    this.logoutMarkerPath = path.join(dir, 'credentials.logout.json');
    this.loadFromDisk();
  }

  /** 当磁盘存在已加密凭证但当前系统加密服务不可用时为 true（禁止覆写磁盘）。 */
  isVaultLocked(): boolean {
    return this.vaultLocked;
  }

  hasPendingClear(provider: OnlineProviderId): boolean {
    if (!isValidProvider(provider)) return false;
    return this.pendingClearProviders.has(provider);
  }

  getPersistenceInfo(provider: OnlineProviderId): CredentialWriteResult | undefined {
    if (!isValidProvider(provider)) return undefined;
    return this.lastWriteState.get(provider);
  }

  getCookie(provider: OnlineProviderId): string {
    const cookie = this.getCredentialPayload(provider)?.cookie;
    return typeof cookie === 'string' ? cookie : '';
  }

  getCredentialPayload(provider: OnlineProviderId): ProviderCredentialPayload | undefined {
    if (!isValidProvider(provider)) return undefined;
    const raw = this.cache.get(provider);
    if (!raw) return undefined;
    if (raw.startsWith('{')) {
      try {
        const payload = JSON.parse(raw);
        if (payload?.v === 1) return payload;
      } catch {
        // 旧版仅保存原始 Cookie。
      }
    }
    return { v: 1, cookie: raw };
  }

  setCredentialPayload(provider: OnlineProviderId, payload: ProviderCredentialPayload): CredentialWriteResult {
    return this.writeCredential(provider, JSON.stringify(payload));
  }

  setCookie(provider: OnlineProviderId, cookie: string): CredentialWriteResult {
    return this.writeCredential(provider, cookie);
  }

  private writeCredential(provider: OnlineProviderId, cookie: string): CredentialWriteResult {
    if (!isValidProvider(provider)) {
      return { persistence: 'failed', reason: 'disk-error' };
    }
    const trimmed = typeof cookie === 'string' ? cookie.trim() : '';
    if (!trimmed) {
      return this.clearCookie(provider);
    }
    this.cache.set(provider, trimmed);
    const saveRes = this.saveToDisk();
    if (saveRes.ok) {
      this.pendingClearProviders.delete(provider);
      this.syncLogoutMarker();
      const result: CredentialWriteResult = { persistence: 'persisted' };
      this.lastWriteState.set(provider, result);
      return result;
    }
    const hasVaultOnDisk = this.safeExists(this.filePath);
    const persistence: CredentialPersistenceState =
      saveRes.reason === 'encryption-unavailable' && !this.vaultLocked
        ? 'memory-only'
        : saveRes.reason === 'vault-locked' && !hasVaultOnDisk
          ? 'memory-only'
          : 'failed';
    const result: CredentialWriteResult = { persistence, reason: saveRes.reason };
    this.lastWriteState.set(provider, result);
    return result;
  }

  clearCookie(provider: OnlineProviderId): CredentialWriteResult {
    if (!isValidProvider(provider)) {
      return { persistence: 'failed', reason: 'disk-error' };
    }
    this.cache.delete(provider);
    const saveRes = this.saveToDisk();
    if (saveRes.ok) {
      this.pendingClearProviders.delete(provider);
      this.syncLogoutMarker();
      const result: CredentialWriteResult = { persistence: 'persisted' };
      this.lastWriteState.set(provider, result);
      return result;
    }
    if (saveRes.reason === 'encryption-unavailable' && !this.safeExists(this.filePath)) {
      this.pendingClearProviders.delete(provider);
      this.syncLogoutMarker();
      const result: CredentialWriteResult = { persistence: 'persisted' };
      this.lastWriteState.set(provider, result);
      return result;
    }
    this.pendingClearProviders.add(provider);
    const logoutMarkerWritten = this.syncLogoutMarker();
    const result: CredentialWriteResult = {
      persistence: 'failed',
      reason: saveRes.reason,
      logoutMarkerWritten
    };
    this.lastWriteState.set(provider, result);
    return result;
  }

  private safeExists(targetPath: string): boolean {
    try {
      return fs.existsSync(targetPath);
    } catch {
      return false;
    }
  }

  private loadLogoutMarker(): void {
    if (!this.safeExists(this.logoutMarkerPath)) return;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.logoutMarkerPath, 'utf-8'));
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { providers?: unknown }).providers)
          ? (parsed as { providers: unknown[] }).providers
          : [];
      for (const item of list) {
        if (isValidProvider(item)) {
          this.pendingClearProviders.add(item);
        }
      }
    } catch (err) {
      console.warn('[qianli] Failed to load credential logout marker:', err);
    }
  }

  private syncLogoutMarker(): boolean {
    if (this.pendingClearProviders.size === 0) {
      try {
        if (this.safeExists(this.logoutMarkerPath)) {
          fs.unlinkSync(this.logoutMarkerPath);
        }
        return true;
      } catch {
        return false;
      }
    }
    const dir = path.dirname(this.logoutMarkerPath);
    const payload = JSON.stringify({ providers: Array.from(this.pendingClearProviders) });
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.logoutMarkerPath, payload, { encoding: 'utf-8', mode: 0o600 });
      return true;
    } catch (err) {
      console.error('[qianli] Failed to write credential logout marker:', err);
      return false;
    }
  }

  private backupCorruptFile(): void {
    try {
      fs.renameSync(this.filePath, `${this.filePath}.corrupt`);
    } catch {
      // 忽略备份失败，避免阻塞启动
    }
  }

  private loadFromDisk(): void {
    this.loadLogoutMarker();
    if (!this.safeExists(this.filePath)) {
      if (this.pendingClearProviders.size > 0) {
        this.pendingClearProviders.clear();
        this.syncLogoutMarker();
      }
      return;
    }
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.cache.clear();
        this.backupCorruptFile();
        return;
      }
      const raw = parsed as Partial<EncryptedVault>;
      if (raw.encrypted === true && !safeStorage.isEncryptionAvailable()) {
        // 加密库存在但当前系统密钥服务不可用：锁定磁盘写入，避免覆写清空已有凭证
        this.vaultLocked = true;
        this.cache.clear();
        console.warn('[qianli] Encrypted credential vault is locked because safeStorage is unavailable.');
        return;
      }

      const data = raw.data && typeof raw.data === 'object' ? raw.data : null;
      if (!data) {
        this.cache.clear();
        return;
      }

      for (const key of ONLINE_PROVIDERS) {
        if (this.pendingClearProviders.has(key)) continue;
        if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
        const value = data[key];
        if (typeof value !== 'string' || !value) continue;
        const decoded =
          raw.encrypted === true
            ? safeStorage.decryptString(Buffer.from(value, 'base64'))
            : Buffer.from(value, 'base64').toString('utf-8');
        if (decoded) {
          this.cache.set(key, decoded);
        }
      }

      // 若存在上次退出未落盘的清理标记且当前可写，则启动时自动补清旧凭据
      if (this.pendingClearProviders.size > 0 && !this.vaultLocked && safeStorage.isEncryptionAvailable()) {
        const res = this.saveToDisk();
        if (res.ok) {
          this.pendingClearProviders.clear();
          this.syncLogoutMarker();
        }
      }
    } catch (err) {
      console.warn('[qianli] Failed to load credential vault; backing up corrupt file:', err);
      this.cache.clear();
      this.backupCorruptFile();
    }
  }

  private saveToDisk(): { ok: true } | { ok: false; reason: CredentialPersistenceReason } {
    if (this.vaultLocked) {
      console.warn('[qianli] Refusing to overwrite locked encrypted credential vault.');
      return { ok: false, reason: 'vault-locked' };
    }
    if (!safeStorage.isEncryptionAvailable()) {
      console.warn('[qianli] safeStorage encryption unavailable; credentials kept in memory only.');
      return { ok: false, reason: 'encryption-unavailable' };
    }

    const out: EncryptedVault = { encrypted: true, data: {} };
    for (const key of ONLINE_PROVIDERS) {
      const val = this.cache.get(key);
      if (!val) continue;
      out.data[key] = safeStorage.encryptString(val).toString('base64');
    }

    const dir = path.dirname(this.filePath);
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmpPath, JSON.stringify(out, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmpPath, this.filePath);
      return { ok: true };
    } catch (err) {
      console.error('[qianli] Failed to persist credential vault:', err);
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // 忽略临时文件清理异常
      }
      return { ok: false, reason: 'disk-error' };
    }
  }
}
