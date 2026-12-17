import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { OnlineProviderId } from '@shared/types';

interface EncryptedVault {
  encrypted: boolean;
  data: Partial<Record<OnlineProviderId, string>>;
}

const PROVIDERS: readonly OnlineProviderId[] = ['netease'];

function isValidProvider(provider: unknown): provider is OnlineProviderId {
  return typeof provider === 'string' && PROVIDERS.includes(provider as OnlineProviderId);
}

/** 基于 Electron safeStorage 的本地凭证加密存储（拒绝明文降级落盘，原子写入）。 */
export class CredentialStore {
  private readonly filePath: string;
  private readonly cache = new Map<OnlineProviderId, string>();
  private vaultLocked = false;

  constructor(baseDir?: string) {
    const dir = baseDir ?? app.getPath('userData');
    this.filePath = path.join(dir, 'credentials.vault.json');
    this.loadFromDisk();
  }

  /** 当磁盘存在已加密凭证但当前系统加密服务不可用时为 true（禁止覆写磁盘）。 */
  isVaultLocked(): boolean {
    return this.vaultLocked;
  }

  getCookie(provider: OnlineProviderId): string {
    if (!isValidProvider(provider)) return '';
    return this.cache.get(provider) ?? '';
  }

  setCookie(provider: OnlineProviderId, cookie: string): void {
    if (!isValidProvider(provider)) return;
    const trimmed = typeof cookie === 'string' ? cookie.trim() : '';
    if (!trimmed) {
      this.cache.delete(provider);
    } else {
      this.cache.set(provider, trimmed);
    }
    this.saveToDisk();
  }

  clearCookie(provider: OnlineProviderId): void {
    if (!isValidProvider(provider)) return;
    this.cache.delete(provider);
    this.saveToDisk();
  }

  private backupCorruptFile(): void {
    try {
      fs.renameSync(this.filePath, `${this.filePath}.corrupt`);
    } catch {
      // 忽略备份失败，避免阻塞启动
    }
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.filePath)) return;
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

      for (const key of PROVIDERS) {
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
    } catch (err) {
      console.warn('[qianli] Failed to load credential vault; backing up corrupt file:', err);
      this.cache.clear();
      this.backupCorruptFile();
    }
  }

  private saveToDisk(): void {
    if (this.vaultLocked) {
      console.warn('[qianli] Refusing to overwrite locked encrypted credential vault.');
      return;
    }
    if (!safeStorage.isEncryptionAvailable()) {
      console.warn('[qianli] safeStorage encryption unavailable; credentials kept in memory only.');
      return;
    }

    const out: EncryptedVault = { encrypted: true, data: {} };
    for (const key of PROVIDERS) {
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
    } catch (err) {
      console.error('[qianli] Failed to persist credential vault:', err);
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // 忽略临时文件清理异常
      }
    }
  }
}
