import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { ProviderId } from '@shared/types';

interface EncryptedVault {
  encrypted: boolean;
  data: Partial<Record<ProviderId, string>>;
}

const PROVIDERS: ProviderId[] = ['netease', 'qishui'];

/** 基于 Electron safeStorage 的本地双平台凭证加密存储。 */
export class CredentialStore {
  private readonly filePath: string;
  private cache: Partial<Record<ProviderId, string>> = {};

  constructor(baseDir?: string) {
    const dir = baseDir ?? app.getPath('userData');
    this.filePath = path.join(dir, 'credentials.vault.json');
    this.loadFromDisk();
  }

  getCookie(provider: ProviderId): string {
    return this.cache[provider] ?? '';
  }

  setCookie(provider: ProviderId, cookie: string): void {
    const trimmed = cookie.trim();
    if (!trimmed) {
      delete this.cache[provider];
    } else {
      this.cache[provider] = trimmed;
    }
    this.saveToDisk();
  }

  clearCookie(provider: ProviderId): void {
    delete this.cache[provider];
    this.saveToDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as EncryptedVault;
      if (raw.encrypted && !safeStorage.isEncryptionAvailable()) {
        this.cache = {};
        return;
      }
      for (const key of PROVIDERS) {
        const value = raw.data?.[key];
        if (!value) continue;
        this.cache[key] = raw.encrypted
          ? safeStorage.decryptString(Buffer.from(value, 'base64'))
          : Buffer.from(value, 'base64').toString('utf-8');
      }
    } catch {
      this.cache = {};
    }
  }

  private saveToDisk(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const encrypt = safeStorage.isEncryptionAvailable();
    const out: EncryptedVault = { encrypted: encrypt, data: {} };
    for (const key of PROVIDERS) {
      const val = this.cache[key];
      if (!val) continue;
      out.data[key] = encrypt
        ? safeStorage.encryptString(val).toString('base64')
        : Buffer.from(val, 'utf-8').toString('base64');
    }
    fs.writeFileSync(this.filePath, JSON.stringify(out, null, 2), 'utf-8');
  }
}
