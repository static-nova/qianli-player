import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { ProviderError } from '@main/providers/provider.interface';
import { ProviderRegistry } from '@main/providers/registry';
import { PROVIDER_DESCRIPTORS } from '@shared/providers';

const electronMock = vi.hoisted(() => {
  let encryptionAvailable = true;
  const invokeHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const syncListeners = new Map<string, (...args: unknown[]) => unknown>();
  const registeredShortcuts = new Map<string, () => void>();
  let themeSource = 'dark';
  let shouldUseDarkColors = true;

  return {
    get encryptionAvailable() {
      return encryptionAvailable;
    },
    setEncryptionAvailable(val: boolean) {
      encryptionAvailable = val;
    },
    invokeHandlers,
    syncListeners,
    registeredShortcuts,
    get themeSource() {
      return themeSource;
    },
    setShouldUseDarkColors(val: boolean) {
      shouldUseDarkColors = val;
    },
    reset() {
      encryptionAvailable = true;
      invokeHandlers.clear();
      syncListeners.clear();
      registeredShortcuts.clear();
      themeSource = 'dark';
      shouldUseDarkColors = true;
      electronMock.app.isPackaged = false;
      electronMock.app.setLoginItemSettings.mockClear();
      electronMock.app.quit.mockClear();
      electronMock.app.getVersion.mockClear();
      electronMock.shell.openExternal.mockClear();
      electronMock.shell.openPath.mockClear();
      electronMock.Menu.buildFromTemplate.mockClear();
      electronMock.globalShortcut.register.mockClear();
      electronMock.globalShortcut.unregister.mockClear();
      electronMock.globalShortcut.unregisterAll.mockClear();
      electronMock.globalShortcut.isRegistered.mockClear();
    },
    app: {
      isPackaged: false,
      getAppPath: vi.fn(() => process.cwd()),
      getPath: vi.fn(() => os.tmpdir()),
      getVersion: vi.fn(() => '0.1.0'),
      setLoginItemSettings: vi.fn(),
      quit: vi.fn()
    },
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => encryptionAvailable),
      encryptString: vi.fn((plain: string) => Buffer.from(`enc:${plain}`, 'utf-8')),
      decryptString: vi.fn((buf: Buffer) => {
        const text = buf.toString('utf-8');
        if (!text.startsWith('enc:')) throw new Error('Invalid ciphertext');
        return text.slice(4);
      })
    },
    ipcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        invokeHandlers.set(channel, handler);
      }),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
        syncListeners.set(channel, listener);
      })
    },
    nativeTheme: {
      get themeSource() {
        return themeSource;
      },
      set themeSource(val: string) {
        if (val !== 'dark' && val !== 'light' && val !== 'system') {
          throw new TypeError(`Invalid themeSource: ${val}`);
        }
        themeSource = val;
      },
      get shouldUseDarkColors() {
        return shouldUseDarkColors;
      }
    },
    nativeImage: {
      createEmpty: vi.fn(() => ({ isEmpty: () => true })),
      createFromPath: vi.fn(() => ({ isEmpty: () => true })),
      createFromDataURL: vi.fn((url: string) => ({ isEmpty: () => !url.startsWith('data:image/png;base64,') }))
    },
    shell: {
      openExternal: vi.fn(async () => {}),
      openPath: vi.fn(async () => '')
    },
    dialog: {
      showErrorBox: vi.fn(),
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] }))
    },
    Menu: {
      buildFromTemplate: vi.fn((template: unknown[]) => ({ template }))
    },
    globalShortcut: {
      register: vi.fn((accelerator: string, cb: () => void) => {
        registeredShortcuts.set(accelerator, cb);
        return true;
      }),
      unregister: vi.fn((accelerator: string) => {
        registeredShortcuts.delete(accelerator);
      }),
      unregisterAll: vi.fn(() => {
        registeredShortcuts.clear();
      }),
      isRegistered: vi.fn((accelerator: string) => registeredShortcuts.has(accelerator))
    },
    Tray: vi.fn(),
    BrowserWindow: vi.fn()
  };
});

vi.mock('electron', () => ({
  app: electronMock.app,
  safeStorage: electronMock.safeStorage,
  ipcMain: electronMock.ipcMain,
  nativeTheme: electronMock.nativeTheme,
  nativeImage: electronMock.nativeImage,
  shell: electronMock.shell,
  dialog: electronMock.dialog,
  Menu: electronMock.Menu,
  globalShortcut: electronMock.globalShortcut,
  Tray: electronMock.Tray,
  BrowserWindow: electronMock.BrowserWindow
}));

import { CredentialStore } from '@main/storage/credential-store';
import { sanitizePersistedState, sanitizeThemeMode, StateStore } from '@main/storage/state-store';
import { DEFAULT_APP_SETTINGS, sanitizeAppSettings } from '@shared/settings';
import {
  applyWindowMaterial,
  isAllowedAppNavigation,
  normalizeSafeExternalUrl
} from '@main/window/main-window';
import {
  installWin32BackdropGuard,
  isNcActivateWParamActive,
  keepWin32BackdropActive,
  readNativeWindowHandle,
  WM_NCACTIVATE
} from '@main/window/win32-backdrop-guard';
import { createProdCspPlugin, PROD_META_CSP } from '../../electron.vite.config';
import {
  assertAuthorizedSender,
  assertBoundedInt,
  assertNumericId,
  assertOptionalAudioQuality,
  assertPersistedState,
  assertProviderEntityId,
  assertProviderId,
  assertSearchType,
  assertSystemSettingsPayload,
  assertThemeMode,
  registerIpcHandlers
} from '@main/ipc/register-handlers';
import {
  setupTrayAndShortcuts,
  syncGlobalMediaShortcuts,
  updateTrayDesktopLyricsState,
  updateTrayState
} from '@main/window/tray-and-shortcuts';

describe('CredentialStore', () => {
  let tmpDir: string;

  beforeEach(() => {
    electronMock.reset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-cred-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps independent encrypted sessions when one platform logs out of a locked vault', () => {
    const initial = new CredentialStore(tmpDir);
    const qq = { v: 1 as const, cookie: 'uin=7; qm_keyst=private', loginType: 'qq', refreshToken: 'refresh' };
    expect(initial.setCredentialPayload('qq', qq)).toEqual({ persistence: 'persisted' });
    expect(initial.setCookie('netease', 'MUSIC_U=one')).toEqual({ persistence: 'persisted' });
    const both = new CredentialStore(tmpDir);
    expect(both.getCredentialPayload('qq')).toEqual(qq);
    expect(both.getCookie('netease')).toBe('MUSIC_U=one');
    const file = path.join(tmpDir, 'credentials.vault.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(raw.encrypted).toBe(true);
    expect(Buffer.from(raw.data.qq, 'base64').toString()).toBe('enc:' + JSON.stringify(qq));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      electronMock.setEncryptionAvailable(false);
      const locked = new CredentialStore(tmpDir);
      expect(locked.clearCookie('qq')).toMatchObject({ reason: 'vault-locked', logoutMarkerWritten: true });
      expect(locked.hasPendingClear('netease')).toBe(false);
    } finally {
      warn.mockRestore();
      electronMock.setEncryptionAvailable(true);
    }
    const restored = new CredentialStore(tmpDir);
    expect(restored.getCookie('netease')).toBe('MUSIC_U=one');
    expect(restored.getCredentialPayload('qq')).toBeUndefined();
    expect(new CredentialStore(tmpDir).getCookie('qq')).toBe('');
  });

  it('reads legacy encrypted cookies and keeps structured credentials out of cookie headers', () => {
    const store = new CredentialStore(tmpDir);
    store.setCookie('netease', 'MUSIC_U=legacy');
    const upgraded = new CredentialStore(tmpDir);
    expect(upgraded.getCredentialPayload('netease')).toEqual({ v: 1, cookie: 'MUSIC_U=legacy' });
    const payload = { v: 1 as const, cookie: 'MUSIC_U=test', refreshToken: 'private', expiresAt: 12345 };
    expect(upgraded.setCredentialPayload('netease', payload)).toEqual({ persistence: 'persisted' });
    const restored = new CredentialStore(tmpDir);
    expect(restored.getCookie('netease')).toBe('MUSIC_U=test');
    expect(restored.getCredentialPayload('netease')).toEqual(payload);
    restored.clearCookie('netease');
    expect(new CredentialStore(tmpDir).getCredentialPayload('netease')).toBeUndefined();
  });

  it('encrypts and persists credentials atomically when safeStorage is available', () => {
    const store = new CredentialStore(tmpDir);
    store.setCookie('netease', 'MUSIC_U=secret_token');

    const vaultPath = path.join(tmpDir, 'credentials.vault.json');
    expect(fs.existsSync(vaultPath)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(vaultPath, 'utf-8'));
    expect(raw.encrypted).toBe(true);
    expect(Buffer.from(raw.data.netease, 'base64').toString('utf-8')).toBe('enc:MUSIC_U=secret_token');

    // 无残留 .tmp 临时文件
    const files = fs.readdirSync(tmpDir);
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);

    // 重新加载后可解密还原
    const reloaded = new CredentialStore(tmpDir);
    expect(reloaded.isVaultLocked()).toBe(false);
    expect(reloaded.getCookie('netease')).toBe('MUSIC_U=secret_token');
  });

  it('refuses plaintext disk persistence when safeStorage is unavailable', () => {
    electronMock.setEncryptionAvailable(false);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const store = new CredentialStore(tmpDir);
    store.setCookie('netease', 'MUSIC_U=ephemeral_only');

    expect(store.getCookie('netease')).toBe('MUSIC_U=ephemeral_only');
    expect(fs.existsSync(path.join(tmpDir, 'credentials.vault.json'))).toBe(false);
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('locks existing encrypted vault instead of overwriting when safeStorage is transiently unavailable', () => {
    const vaultPath = path.join(tmpDir, 'credentials.vault.json');
    const initial = new CredentialStore(tmpDir);
    initial.setCookie('netease', 'MUSIC_U=precious');
    const encryptedDiskContent = fs.readFileSync(vaultPath, 'utf-8');

    electronMock.setEncryptionAvailable(false);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const locked = new CredentialStore(tmpDir);
    expect(locked.isVaultLocked()).toBe(true);
    expect(locked.getCookie('netease')).toBe('');

    // 即使触发写入或清理，也绝不覆写磁盘上已加密的凭证文件
    locked.clearCookie('netease');
    locked.setCookie('netease', 'MUSIC_U=new_temp');
    expect(fs.readFileSync(vaultPath, 'utf-8')).toBe(encryptedDiskContent);

    warnSpy.mockRestore();
  });

  it('Item 01: reports disk-error/vault-locked/encryption-unavailable and blocks auto-login with logout marker', () => {
    const vaultPath = path.join(tmpDir, 'credentials.vault.json');
    const initial = new CredentialStore(tmpDir);
    const saveRes = initial.setCookie('netease', 'MUSIC_U=saved_token');
    expect(saveRes).toEqual({ persistence: 'persisted' });

    // 1) 模拟 credentials.vault.json 原子替换失败：当前内存立即清空，写出独立退出标记阻止重启自动登录
    const origRename = fs.renameSync;
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === vaultPath) throw new Error('simulated disk error');
      return origRename(from, to);
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const clearRes = initial.clearCookie('netease');
    expect(clearRes.persistence).toBe('failed');
    expect(clearRes.reason).toBe('disk-error');
    expect(clearRes.logoutMarkerWritten).toBe(true);
    expect(initial.getCookie('netease')).toBe('');
    expect(initial.hasPendingClear('netease')).toBe(true);

    // 重启后不应恢复旧账号，但仍保留待清理标记
    renameSpy.mockRestore();
    const restartedWhileBlocked = new CredentialStore(tmpDir);
    expect(restartedWhileBlocked.getCookie('netease')).toBe('');
    expect(restartedWhileBlocked.hasPendingClear('netease')).toBe(false);
    // 可写启动时已延迟清理完成
    expect(new CredentialStore(tmpDir).getCookie('netease')).toBe('');

    // 2) 加密服务不可用 + 磁盘存在旧凭据：锁定 vault 不覆写，写出退出标记
    const seeded = new CredentialStore(tmpDir);
    expect(seeded.setCookie('netease', 'MUSIC_U=locked_old')).toEqual({ persistence: 'persisted' });
    const rawVault = fs.readFileSync(vaultPath, 'utf-8');
    electronMock.setEncryptionAvailable(false);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const locked = new CredentialStore(tmpDir);
    const lockedClear = locked.clearCookie('netease');
    expect(lockedClear.persistence).toBe('failed');
    expect(lockedClear.reason).toBe('vault-locked');
    expect(lockedClear.logoutMarkerWritten).toBe(true);
    expect(fs.readFileSync(vaultPath, 'utf-8')).toBe(rawVault);
    expect(locked.getCookie('netease')).toBe('');

    // 3) 恢复加密服务后再次重试 clearCookie 可彻底清除并解除 pendingClear
    electronMock.setEncryptionAvailable(true);
    const recovered = new CredentialStore(tmpDir);
    expect(recovered.getCookie('netease')).toBe('');
    const retryRes = recovered.clearCookie('netease');
    expect(retryRes).toEqual({ persistence: 'persisted' });
    expect(recovered.hasPendingClear('netease')).toBe(false);

    // 4) 切换账号遭遇写盘失败应返回 failed，不误报已持久化
    const failSwitchSpy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('disk full');
    });
    const switchRes = recovered.setCookie('netease', 'MUSIC_U=unsaved_new');
    expect(switchRes.persistence).toBe('failed');
    expect(switchRes.reason).toBe('disk-error');
    failSwitchSpy.mockRestore();

    // 5) 全新无磁盘凭据且加密不可用：写入仅内存生效
    const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-cred-mem-'));
    try {
      electronMock.setEncryptionAvailable(false);
      const memStore = new CredentialStore(freshDir);
      expect(memStore.setCookie('netease', 'MUSIC_U=mem_only')).toEqual({
        persistence: 'memory-only',
        reason: 'encryption-unavailable'
      });
    } finally {
      fs.rmSync(freshDir, { recursive: true, force: true });
    }

    errSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('backs up corrupted vault JSON to .corrupt without crashing', () => {
    const vaultPath = path.join(tmpDir, 'credentials.vault.json');
    fs.writeFileSync(vaultPath, '{ broken json', 'utf-8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const store = new CredentialStore(tmpDir);
    expect(store.getCookie('netease')).toBe('');
    expect(fs.existsSync(`${vaultPath}.corrupt`)).toBe(true);

    warnSpy.mockRestore();
  });
});

describe('StateStore & Sanitization', () => {
  let tmpDir: string;

  beforeEach(() => {
    electronMock.reset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-state-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('sanitizes invalid theme, NaN/out-of-range volume, playMode, quality, and queue bounds', () => {
    expect(sanitizeThemeMode('')).toBe('dark');
    expect(sanitizeThemeMode('sepia')).toBe('dark');
    expect(sanitizeThemeMode('light')).toBe('light');

    const cleaned = sanitizePersistedState({
      theme: 'invalid-theme',
      volume: Number.NaN,
      playMode: 'bogus',
      audioQuality: 'invalid',
      currentIndex: 99,
      queue: [
        {
          uid: 'netease:123',
          id: '123',
          provider: 'netease',
          title: 'Song A',
          artists: ['Artist A'],
          album: 'Album A',
          coverUrl: 'https://p1.music.126.net/a.jpg',
          durationMs: 210_000,
          playable: true
        },
        {
          uid: 'other:999',
          id: '999',
          provider: 'other',
          title: 'Foreign',
          artists: [],
          album: '',
          coverUrl: '',
          durationMs: 1000,
          playable: true
        }
      ]
    });

    expect(cleaned).not.toBeNull();
    expect(cleaned!.theme).toBe('dark');
    expect(cleaned!.volume).toBe(0.72);
    expect(cleaned!.playMode).toBe('list');
    expect(cleaned!.audioQuality).toBeUndefined();
    expect(cleaned!.queue).toHaveLength(1);
    expect(cleaned!.currentIndex).toBe(0);

    expect(sanitizePersistedState({ theme: 'dark', volume: 5, playMode: 'list', queue: [], currentIndex: 0 })?.volume).toBe(1);
    expect(sanitizePersistedState({ theme: 'dark', volume: -3, playMode: 'list', queue: [], currentIndex: 0 })?.volume).toBe(0);
    expect(sanitizePersistedState(null)).toBeNull();
    expect(sanitizePersistedState([])).toBeNull();
  });

  it('preserves mixed-provider queue identities and current index across restart', () => {
    const track = { title: 'Song', artists: ['Artist'], album: '', coverUrl: '', durationMs: 1000, playable: true };
    const queue = [
      { ...track, provider: 'netease' as const, id: '7', uid: 'netease:7' },
      { ...track, provider: 'qq' as const, id: '007sID', uid: 'qq:007sID' },
      { ...track, provider: 'local' as const, id: '1234567890abcdef', uid: 'local:1234567890abcdef' }
    ];
    const store = new StateStore(tmpDir);
    expect(store.save({ queue, currentIndex: 1, playMode: 'list', volume: 0.5, theme: 'dark' })).toBe(true);
    const restored = new StateStore(tmpDir).load();
    expect(restored?.queue.map(t => t.uid)).toEqual(['netease:7', 'qq:007sID', 'local:1234567890abcdef']);
    expect(restored?.currentIndex).toBe(1);
  });

  it('persists audioQualities and settings.activeProvider while keeping legacy audioQuality sanitization intact', async () => {
    const cleaned = sanitizePersistedState({
      theme: 'dark',
      volume: 0.5,
      playMode: 'list',
      audioQuality: 'invalid',
      audioQualities: { netease: 'jymaster', qq: 'jymaster' },
      settings: { activeProvider: 'qq', themePreference: 'dark' },
      queue: [],
      currentIndex: -1
    });
    expect(cleaned?.audioQuality).toBeUndefined();
    expect(cleaned?.audioQualities).toEqual({ netease: 'jymaster', qq: 'hires' });
    expect(cleaned?.settings?.activeProvider).toBe('qq');

    const store = new StateStore(tmpDir);
    expect(store.save({
      queue: [],
      currentIndex: -1,
      playMode: 'list',
      volume: 0.6,
      theme: 'dark',
      audioQuality: 'jymaster',
      audioQualities: { netease: 'jymaster', qq: 'lossless' },
      settings: {
        activeProvider: 'qq',
        themePreference: 'dark',
        windowMaterial: 'acrylic',
        ambientGlow: true,
        closeAction: 'tray',
        launchAtLogin: false,
        startMinimizedToTray: false,
        globalMediaShortcuts: false,
        audioFade: true,
        smartTransition: true,
        smartTransitionDuration: 0,
        skipPreviewTracks: false,
        rememberProgress: true,
        autoPlayOnStartup: false,
        lyricShowTranslation: true,
        lyricShowRomanization: false,
        lyricFontSize: 'md',
        lyricAlign: 'left',
        lyricBlur: true,
        desktopLyricsEnabled: false,
        desktopLyricsLocked: false,
        desktopLyricsFontSize: 28,
        desktopLyricsOpacity: 0.95,
        audioCacheMaxMb: 512,
        eqEnabled: false,
        eqPreset: 'flat',
        eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        loudnessNormalization: false,
        audioOutputDeviceId: '',
        playbackRate: 1
      }
    })).toBe(true);

    const metaRes = await store.saveMeta({
      queueVersion: 0,
      currentIndex: -1,
      playMode: 'list',
      volume: 0.6,
      theme: 'dark',
      audioQuality: 'lossless',
      audioQualities: { netease: 'lossless', qq: 'hires' },
      settings: store.load()!.settings
    });
    expect(metaRes.saved).toBe(true);
    const reloaded = store.load();
    expect(reloaded?.audioQualities).toEqual({ netease: 'lossless', qq: 'hires' });
    expect(reloaded?.settings?.activeProvider).toBe('qq');
  });

  it('完整保存大队列和随机顺序，拒绝重复索引', () => {
    const store = new StateStore(tmpDir);
    const queue = Array.from({ length: 1234 }, (_, i) => ({
      provider: 'netease' as const, uid: 'netease:'+i, id: String(i), title:'长歌名'.repeat(60),
      artists:['测试'], album:'', coverUrl:'', durationMs:1000, playable:true
    }));
    const shuffleOrder = queue.map((_, i) => queue.length - 1 - i);
    expect(store.save({ queue, shuffleOrder, currentIndex: 999, playMode:'shuffle', volume:0.5, theme:'dark' })).toBe(true);
    const restored = new StateStore(tmpDir).load();
    expect(restored?.queue).toHaveLength(1234);
    expect(restored?.currentIndex).toBe(999);
    expect(restored?.shuffleOrder).toEqual(shuffleOrder);
    expect(sanitizePersistedState({queue, shuffleOrder: shuffleOrder.fill(0)})?.shuffleOrder).toBeUndefined();
  });

  it('saves atomically and backs up corrupted player-state.json to .corrupt', () => {
    const store = new StateStore(tmpDir);
    const saved = store.save({
      queue: [],
      currentIndex: -1,
      playMode: 'shuffle',
      volume: 0.5,
      theme: 'light',
      audioQuality: 'lossless',
      audioQualityByProvider: { netease: 'lossless', qq: 'higher' }
    });
    expect(saved).toBe(true);
    expect(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp'))).toBe(false);

    const loaded = store.load();
    expect(loaded).toEqual({
      queue: [],
      currentIndex: -1,
      playMode: 'shuffle',
      volume: 0.5,
      theme: 'light',
      audioQuality: 'lossless',
      audioQualityByProvider: { netease: 'lossless', qq: 'higher' }
    });

    // 写入损坏 JSON 后 load 自动备份为 .corrupt 并返回 null
    const statePath = path.join(tmpDir, 'player-state.json');
    fs.writeFileSync(statePath, '{ invalid', 'utf-8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(store.load()).toBeNull();
    expect(fs.existsSync(`${statePath}.corrupt`)).toBe(true);
    warnSpy.mockRestore();
  });

  it('sanitizes AppSettings and resumeTimeMs bounds in persisted state', () => {
    const cleanSettings = sanitizeAppSettings(
      {
        themePreference: 'invalid',
        windowMaterial: 'mica',
        closeAction: 'quit',
        lyricFontSize: 'lg',
        lyricAlign: 'center',
        smartTransition: false,
        smartTransitionDuration: 8,
        skipPreviewTracks: true,
        globalMediaShortcuts: true
      },
      'light'
    );
    expect(DEFAULT_APP_SETTINGS.globalMediaShortcuts).toBe(false);
    expect(cleanSettings).toEqual({
      ...DEFAULT_APP_SETTINGS,
      themePreference: 'light',
      windowMaterial: 'aurora',
      closeAction: 'quit',
      lyricFontSize: 'lg',
      lyricAlign: 'center',
      smartTransition: false,
      smartTransitionDuration: 8,
      skipPreviewTracks: true,
      globalMediaShortcuts: true
    });
    expect(sanitizeAppSettings({ smartTransitionDuration: 99 }).smartTransitionDuration).toBe(0);
    expect(sanitizeAppSettings({ globalMediaShortcuts: 'yes' }).globalMediaShortcuts).toBe(false);

    // 桌面悬浮歌词设置清洗与边界钳制
    expect(DEFAULT_APP_SETTINGS.desktopLyricsEnabled).toBe(false);
    expect(DEFAULT_APP_SETTINGS.desktopLyricsLocked).toBe(false);
    expect(DEFAULT_APP_SETTINGS.desktopLyricsFontSize).toBe(28);
    expect(DEFAULT_APP_SETTINGS.desktopLyricsOpacity).toBe(0.95);

    const desktopLyricsCleaned = sanitizeAppSettings({
      desktopLyricsEnabled: true,
      desktopLyricsLocked: true,
      desktopLyricsFontSize: 99,
      desktopLyricsOpacity: 0.1,
      desktopLyricsBounds: { x: 100.4, y: 200.6, width: 720, height: 116 }
    });
    expect(desktopLyricsCleaned.desktopLyricsEnabled).toBe(true);
    expect(desktopLyricsCleaned.desktopLyricsLocked).toBe(true);
    expect(desktopLyricsCleaned.desktopLyricsFontSize).toBe(48);
    expect(desktopLyricsCleaned.desktopLyricsOpacity).toBe(0.35);
    expect(desktopLyricsCleaned.desktopLyricsBounds).toEqual({
      x: 100,
      y: 201,
      width: 720,
      height: 116
    });

    const desktopLyricsBad = sanitizeAppSettings({
      desktopLyricsEnabled: 'yes',
      desktopLyricsLocked: 1,
      desktopLyricsFontSize: 10,
      desktopLyricsOpacity: 5,
      desktopLyricsBounds: { x: Number.NaN, y: 0, width: -10, height: 100 }
    });
    expect(desktopLyricsBad.desktopLyricsEnabled).toBe(false);
    expect(desktopLyricsBad.desktopLyricsLocked).toBe(false);
    expect(desktopLyricsBad.desktopLyricsFontSize).toBe(18);
    expect(desktopLyricsBad.desktopLyricsOpacity).toBe(1);
    expect(desktopLyricsBad.desktopLyricsBounds).toBeUndefined();

    const desktopLyricsNonNumber = sanitizeAppSettings({
      desktopLyricsFontSize: 'big',
      desktopLyricsOpacity: null
    });
    expect(desktopLyricsNonNumber.desktopLyricsFontSize).toBe(28);
    expect(desktopLyricsNonNumber.desktopLyricsOpacity).toBe(0.95);

    const cleaned = sanitizePersistedState({
      theme: 'light',
      volume: 0.8,
      playMode: 'list',
      currentIndex: 0,
      queue: [
        {
          uid: 'netease:1',
          id: '1',
          provider: 'netease',
          title: 'Valid',
          artists: ['Artist'],
          album: '',
          coverUrl: '',
          durationMs: 120_000,
          playable: true
        }
      ],
      resumeTimeMs: 999_999_999,
      settings: {
        themePreference: 'system',
        windowMaterial: 'solid',
        ambientGlow: false
      }
    });
    expect(cleaned?.resumeTimeMs).toBe(86_400_000);
    expect(cleaned?.settings?.themePreference).toBe('system');
    expect(cleaned?.settings?.windowMaterial).toBe('satin');
    expect(cleaned?.settings?.ambientGlow).toBe(false);
  });

  it('sanitizes optional artistIds and albumId on persisted tracks safely', () => {
    const cleaned = sanitizePersistedState({
      theme: 'dark',
      volume: 0.7,
      playMode: 'list',
      currentIndex: 0,
      queue: [
        {
          uid: 'netease:186016',
          id: '186016',
          provider: 'netease',
          title: '晴天',
          artists: ['周杰伦'],
          artistIds: ['6452', '', 123, 'x'.repeat(80), ' 2116 '],
          album: '叶惠美',
          albumId: ' 18907 ',
          coverUrl: 'https://p1.music.126.net/a.jpg',
          durationMs: 269000,
          playable: true
        },
        {
          uid: 'netease:999',
          id: '999',
          provider: 'netease',
          title: '非法ID字段',
          artists: ['测试'],
          artistIds: 'not-array',
          album: '专辑',
          albumId: 'y'.repeat(100),
          coverUrl: '',
          durationMs: 1000,
          playable: true
        }
      ]
    });

    expect(cleaned?.queue[0].artistIds).toEqual(['6452', '2116']);
    expect(cleaned?.queue[0].albumId).toBe('18907');
    expect(cleaned?.queue[1].artistIds).toBeUndefined();
    expect(cleaned?.queue[1].albumId).toBeUndefined();
  });

  it('preserves local tracks alongside netease tracks in persisted queue', () => {
    const cleaned = sanitizePersistedState({
      theme: 'dark',
      volume: 0.7,
      playMode: 'list',
      currentIndex: 1,
      queue: [
        {
          uid: 'netease:186016',
          id: '186016',
          provider: 'netease',
          title: '晴天',
          artists: ['周杰伦'],
          album: '叶惠美',
          coverUrl: 'https://p1.music.126.net/a.jpg',
          durationMs: 269000,
          playable: true
        },
        {
          uid: 'local:abcdef0123456789abcdef01',
          id: 'abcdef0123456789abcdef01',
          provider: 'local',
          title: '本地无损',
          artists: ['测试歌手'],
          album: '本地专辑',
          coverUrl: 'http://127.0.0.1:45678/cover/deadbeef',
          durationMs: 180000,
          playable: true
        }
      ]
    });
    expect(cleaned?.queue).toHaveLength(2);
    expect(cleaned?.queue[1].provider).toBe('local');
    expect(cleaned?.currentIndex).toBe(1);
  });
});

describe('Navigation & External URL Guards', () => {
  it('enforces strict origin checks in dev and renderer directory containment in prod', () => {
    expect(
      isAllowedAppNavigation('http://localhost:5173/index.html', {
        rendererUrl: 'http://localhost:5173'
      })
    ).toBe(true);
    expect(
      isAllowedAppNavigation('https://evil.example/phish', {
        rendererUrl: 'http://localhost:5173'
      })
    ).toBe(false);

    const rendererDir = path.resolve(os.tmpdir(), 'qianli-renderer-dir');
    const insideUrl = pathToFileURL(path.join(rendererDir, 'index.html')).toString();
    const outsideUrl = pathToFileURL(path.resolve(rendererDir, '..', 'outside.html')).toString();

    expect(isAllowedAppNavigation(insideUrl, { rendererUrl: '', rendererDir })).toBe(true);
    expect(isAllowedAppNavigation(outsideUrl, { rendererUrl: '', rendererDir })).toBe(false);
    expect(isAllowedAppNavigation('https://music.163.com', { rendererUrl: '', rendererDir })).toBe(false);
  });

  it('Item 03: ignores ELECTRON_RENDERER_URL when packaged, rejects non-loopback dev URLs, non-index files, and enforces window routes', () => {
    const rendererDir = path.resolve(os.tmpdir(), 'qianli-renderer-sec');
    const indexUrl = pathToFileURL(path.join(rendererDir, 'index.html')).toString();
    const otherInsideUrl = pathToFileURL(path.join(rendererDir, 'other.html')).toString();

    // 打包模式即使带入 ELECTRON_RENDERER_URL 也绝不信任开发地址
    expect(
      isAllowedAppNavigation('http://localhost:5173/index.html', {
        isPackaged: true,
        rendererUrl: 'http://localhost:5173',
        rendererDir
      })
    ).toBe(false);
    expect(
      isAllowedAppNavigation(indexUrl, {
        isPackaged: true,
        rendererUrl: 'http://localhost:5173',
        rendererDir,
        windowRole: 'main'
      })
    ).toBe(true);
    expect(
      isAllowedAppNavigation(otherInsideUrl, {
        isPackaged: true,
        rendererUrl: '',
        rendererDir
      })
    ).toBe(false);

    // 路由匹配
    expect(
      isAllowedAppNavigation(`${indexUrl}#/desktop-lyrics`, {
        isPackaged: true,
        rendererDir,
        windowRole: 'desktop-lyrics'
      })
    ).toBe(true);
    expect(
      isAllowedAppNavigation(`${indexUrl}#/desktop-lyrics`, {
        isPackaged: true,
        rendererDir,
        windowRole: 'main'
      })
    ).toBe(false);
    expect(
      isAllowedAppNavigation(`${indexUrl}#/tray-menu`, {
        isPackaged: true,
        rendererDir,
        windowRole: 'tray-menu'
      })
    ).toBe(true);
    expect(
      isAllowedAppNavigation(indexUrl, {
        isPackaged: true,
        rendererDir,
        windowRole: 'tray-menu'
      })
    ).toBe(false);

    // 开发模式下拒绝非本机回环地址与非入口路径
    expect(
      isAllowedAppNavigation('https://evil.example/index.html', {
        isPackaged: false,
        rendererUrl: 'https://evil.example',
        rendererDir
      })
    ).toBe(false);
    expect(
      isAllowedAppNavigation('http://localhost:5173/other.html', {
        isPackaged: false,
        rendererUrl: 'http://localhost:5173',
        rendererDir
      })
    ).toBe(false);
  });

  it('normalizes https external URLs and rejects http, file, javascript, and credentialed URLs', () => {
    expect(normalizeSafeExternalUrl('https://music.163.com/song?id=1')).toBe('https://music.163.com/song?id=1');
    expect(normalizeSafeExternalUrl('http://music.163.com/song?id=1')).toBeNull();
    expect(normalizeSafeExternalUrl('file:///C:/Windows/System32/calc.exe')).toBeNull();
    expect(normalizeSafeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeSafeExternalUrl('https://user:pass@music.163.com/')).toBeNull();
  });
});

describe('IPC Validation & registerIpcHandlers', () => {
  let tmpDir: string;

  beforeEach(() => {
    electronMock.reset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-ipc-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('authorizes generic QR requests, validates variants and suppresses stale confirmations', async () => {
    const sender = { send: vi.fn() };
    const event = { sender, senderFrame: { url: 'http://localhost:5173/' } };
    const session = { key: 'session-id', qrImageDataUrl: 'data:image/png;base64,abc' };
    const registry = new ProviderRegistry([{
      id: 'netease',
      capabilities: { auth: { qr: true } },
      getSessionRevision: () => 3,
      startQrLogin: async () => session,
      pollQrLogin: async (key: string) => ({
        status: 'confirmed', authStatus: { provider: 'netease', loggedIn: true, sessionRevision: key === session.key ? 3 : 1 }
      }),
      cancelPendingLogin: (key: string) => key === session.key
    } as never]);
    registerIpcHandlers({
      getWindow: () => ({ isDestroyed: () => false, webContents: sender }) as unknown as Electron.BrowserWindow,
      registry, audioProxy: {} as never, stateStore: new StateStore(tmpDir),
      allowedUrlCheck: url => url === event.senderFrame.url
    });
    const start = electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_QR_START)!;
    const poll = electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_QR_POLL)!;
    const cancel = electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_QR_CANCEL)!;
    expect(start).toBeTypeOf('function');
    expect(await start({ ...event, sender: {} }, 'netease')).toMatchObject({ ok: false });
    expect(await start(event, 'local')).toMatchObject({ ok: false });
    expect(await start(event, 'netease', 'wx')).toMatchObject({ ok: false });
    expect(await start(event, 'netease')).toEqual({ ok: true, data: session });
    expect(await poll(event, 'netease', ' ')).toMatchObject({ ok: false });
    await poll(event, 'netease', 'old');
    expect(sender.send).not.toHaveBeenCalled();
    await poll(event, 'netease', session.key);
    expect(sender.send).toHaveBeenCalledOnce();
    expect(await cancel(event, 'netease', session.key)).toEqual({ ok: true, data: true });
  });

  it('checks entity IDs by platform', () => {
    expect(assertProviderEntityId('qq', 'track', '003Az0Xr', 'trackId')).toBe('003Az0Xr');
    for (const id of ['a'.repeat(65), '../a', 'a\n,b', 'x&uin=1', 'constructor/path', 42]) {
      expect(() => assertProviderEntityId('qq', 'track', id, 'trackId')).toThrow(ProviderError);
    }
    expect(assertProviderEntityId('netease', 'track', ' 123 ', 'trackId')).toBe('123');
    expect(() => assertProviderEntityId('netease', 'artist', 'A5', 'artistId')).toThrow(ProviderError);
  });

  it('preserves partial search results and isolates auth and write operations across platforms', async () => {
    const sender = { send: vi.fn() };
    const event = { sender, senderFrame: { url: 'http://localhost:5173/' } };
    const track = { uid: 'qq:Ab12', id: 'Ab12', provider: 'qq' };
    const searchNetease = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new ProviderError('AUTH_EXPIRED', '登录过期', 'netease'))
      .mockRejectedValueOnce(new ProviderError('AUTH_EXPIRED', '缺少平台'));
    const registry = new ProviderRegistry([
      {
        id: 'netease', capabilities: PROVIDER_DESCRIPTORS.netease.capabilities,
        getAuthStatus: async () => { throw new Error('offline'); },
        searchTracks: searchNetease
      } as never,
      {
        id: 'qq', capabilities: PROVIDER_DESCRIPTORS.qq.capabilities,
        getAuthStatus: async () => ({ provider: 'qq', loggedIn: true }),
        startQrLogin: async (variant: string) => ({ key: variant + '-session', qrImageDataUrl: 'data:image/png;base64,abc' }),
        searchTracks: async () => [track],
        getArtistDetail: async (id: string) => ({ artist: { provider: 'qq', id } }),
        getUserPlaylists: async () => { throw new ProviderError('AUTH_EXPIRED', '登录过期', 'qq'); },
        toggleLikeTrack: async () => true
      } as never
    ]);
    registerIpcHandlers({
      getWindow: () => ({ isDestroyed: () => false, webContents: sender }) as unknown as Electron.BrowserWindow,
      registry, audioProxy: {} as never, stateStore: new StateStore(tmpDir),
      allowedUrlCheck: url => url === event.senderFrame.url
    });
    const invoke = (channel: string, ...args: unknown[]) => electronMock.invokeHandlers.get(channel)!(event, ...args);
    expect(await invoke(IPC_CHANNELS.AUTH_GET_ALL)).toMatchObject({
      ok: true, data: { netease: { loggedIn: false, offline: true }, qq: { loggedIn: true } }
    });
    expect(await invoke(IPC_CHANNELS.SEARCH_TRACKS, 'song', 'all')).toEqual({
      ok: true, data: [track], failedProviders: ['netease']
    });
    expect(await invoke(IPC_CHANNELS.AUTH_QR_START, 'qq', 'wx')).toMatchObject({
      ok: true, data: { key: 'wx-session' }
    });
    expect(await invoke(IPC_CHANNELS.ARTIST_GET_DETAIL, 'A883', 'qq')).toMatchObject({
      ok: true, data: { artist: { provider: 'qq', id: 'A883' } }
    });
    expect(await invoke(IPC_CHANNELS.LIBRARY_TOGGLE_LIKE, 'qq', 'Ab12', true)).toMatchObject({
      ok: false, error: { code: 'UNSUPPORTED_CAPABILITY', provider: 'qq' }
    });
    await invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, 'qq');
    expect(sender.send).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.EVENT_AUTH_UPDATED, {
      provider: 'qq', loggedIn: false, expired: true
    });
    sender.send.mockClear();
    expect(await invoke(IPC_CHANNELS.SEARCH_TRACKS, 'song', 'all')).toEqual({
      ok: true, data: [track], failedProviders: ['netease']
    });
    await invoke(IPC_CHANNELS.SEARCH_TRACKS, 'song', 'all');
    expect(sender.send).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.EVENT_AUTH_UPDATED, {
      provider: 'netease', loggedIn: false, expired: true
    });
  });

  it('rejects disabled and unimplemented provider methods explicitly and isolates failed auth lookups', async () => {
    const registry = new ProviderRegistry([{
      id: 'netease', capabilities: { discover: { personalFm: false, toplist: true } },
      getAuthStatus: async () => { throw new Error('offline'); },
      getPersonalFm: async () => []
    } as never]);
    await expect(registry.getPersonalFm()).rejects.toMatchObject({
      code: 'UNSUPPORTED_CAPABILITY', provider: 'netease'
    });
    await expect(registry.getToplists()).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
    expect((await registry.getAllAuthStatus()).netease).toMatchObject({ loggedIn: false, offline: true });
  });

  it('allows getPlaylistTracks via library.userPlaylists or discover.toplist and forwards nextOffset in IPC', async () => {
    const sender = { send: vi.fn() };
    const event = { sender, senderFrame: { url: 'http://localhost:5173/' } };
    const registry = new ProviderRegistry([
      {
        id: 'netease',
        capabilities: {
          ...PROVIDER_DESCRIPTORS.netease.capabilities,
          search: { ...PROVIDER_DESCRIPTORS.netease.capabilities.search, playlist: false },
          library: { ...PROVIDER_DESCRIPTORS.netease.capabilities.library, userPlaylists: true },
          discover: { ...PROVIDER_DESCRIPTORS.netease.capabilities.discover, toplist: false }
        },
        getPlaylistTracks: async (_id: string, _limit?: number, _offset?: number, reportTotal?: (t: number, n?: number) => void) => {
          reportTotal?.(250, 100);
          return [{ uid: 'netease:1', id: '1', provider: 'netease', title: 'A', artists: [], album: '', coverUrl: '', durationMs: 0, playable: true }];
        }
      } as never
    ]);
    registerIpcHandlers({
      getWindow: () => ({ isDestroyed: () => false, webContents: sender }) as unknown as Electron.BrowserWindow,
      registry, audioProxy: {} as never, stateStore: new StateStore(tmpDir),
      allowedUrlCheck: url => url === event.senderFrame.url
    });
    const res = await electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS)!(event, 'netease', '12', 200, 0);
    expect(res).toMatchObject({ ok: true, total: 250, nextOffset: 100 });
  });

  it('rejects prototype keys, non-numeric IDs, out-of-bounds ints, and invalid themes', () => {
    expect(assertProviderId('netease')).toBe('netease');
    expect(() => assertProviderId('__proto__')).toThrow(ProviderError);
    expect(() => assertProviderId('constructor')).toThrow(ProviderError);

    expect(assertNumericId('123456', 'trackId')).toBe('123456');
    expect(() => assertNumericId('123,456', 'trackId')).toThrow(ProviderError);
    expect(() => assertNumericId('../123', 'trackId')).toThrow(ProviderError);

    expect(assertBoundedInt(undefined, 25, 1, 100, 'limit')).toBe(25);
    expect(() => assertBoundedInt(0, 25, 1, 100, 'limit')).toThrow(ProviderError);
    expect(() => assertBoundedInt(999999, 25, 1, 100, 'limit')).toThrow(ProviderError);

    expect(assertThemeMode('dark')).toBe('dark');
    expect(() => assertThemeMode('sepia')).toThrow(ProviderError);
    expect(assertOptionalAudioQuality('lossless')).toBe('lossless');
    expect(() => assertOptionalAudioQuality('invalid')).toThrow(ProviderError);
    expect(() => assertPersistedState('not-an-object')).toThrow(ProviderError);
  });

  it('enforces sender validation, broadcasts AUTH_EXPIRED, guards AUTH_SET_COOKIE broadcast, and handles STATE_SAVE_SYNC', async () => {
    const sentEvents: Array<{ channel: string; payload: unknown }> = [];
    const mockWebContents = {
      send: vi.fn((channel: string, payload: unknown) => {
        sentEvents.push({ channel, payload });
      })
    };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents,
      minimize: vi.fn(),
      maximize: vi.fn(),
      unmaximize: vi.fn(),
      isMaximized: () => false,
      close: vi.fn(),
      setBackgroundMaterial: vi.fn()
    };

    const setManualCookie = vi.fn();
    const getUserPlaylists = vi.fn();
    const mockRegistry = {
      netease: {
        startQrLogin: vi.fn(),
        pollQrLogin: vi.fn()
      },
      get: vi.fn(() => ({
        setManualCookie,
        logout: vi.fn(async () => ({ provider: 'netease', loggedIn: false }))
      })),
      getAllAuthStatus: vi.fn(),
      getUserPlaylists,
      getPlaylistTracks: vi.fn(),
      getLikedTrackIds: vi.fn(),
      toggleLikeTrack: vi.fn(),
      addTrackToPlaylist: vi.fn(),
      getHomeDiscover: vi.fn(),
      search: vi.fn(),
      resolveShareUrl: vi.fn(),
      resolveRawStream: vi.fn(),
      getLyrics: vi.fn()
    };

    const stateStore = new StateStore(tmpDir);
    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: mockRegistry as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore,
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/')
    });

    const validEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const untrustedEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    // assertAuthorizedSender 拦截非法来源帧与非主帧（子帧 / iframe）
    expect(() =>
      assertAuthorizedSender(untrustedEvent, () => mockWindow as unknown as Electron.BrowserWindow, (u) =>
        u.startsWith('http://localhost:5173/')
      )
    ).toThrow(ProviderError);

    const mainFrameObj = { url: 'http://localhost:5173/index.html' };
    const winWithMainFrame = {
      isDestroyed: () => false,
      webContents: { ...mockWebContents, mainFrame: mainFrameObj }
    };
    const subFrameObj = { url: 'http://localhost:5173/index.html', parent: mainFrameObj, top: mainFrameObj };
    expect(() =>
      assertAuthorizedSender(
        { sender: winWithMainFrame.webContents, senderFrame: subFrameObj },
        () => winWithMainFrame as unknown as Electron.BrowserWindow,
        (u) => u.startsWith('http://localhost:5173/')
      )
    ).toThrow(ProviderError);
    expect(() =>
      assertAuthorizedSender(
        { sender: winWithMainFrame.webContents, senderFrame: mainFrameObj },
        () => winWithMainFrame as unknown as Electron.BrowserWindow,
        (u) => u.startsWith('http://localhost:5173/')
      )
    ).not.toThrow();

    // AUTH_EXPIRED 自动向主窗口广播 EVENT_AUTH_UPDATED
    getUserPlaylists.mockRejectedValueOnce(new ProviderError('AUTH_EXPIRED', '登录已失效', 'netease'));
    const getPlaylistsHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS)!;
    const expiredRes = (await getPlaylistsHandler(validEvent, 'netease')) as { ok: boolean; error?: { code: string } };
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.error?.code).toBe('AUTH_EXPIRED');
    expect(sentEvents).toContainEqual({
      channel: IPC_CHANNELS.EVENT_AUTH_UPDATED,
      payload: { provider: 'netease', loggedIn: false, expired: true }
    });

    sentEvents.length = 0;
    getUserPlaylists.mockRejectedValueOnce(new ProviderError('AUTH_EXPIRED', '登录已失效'));
    await getPlaylistsHandler(validEvent, 'netease');
    expect(sentEvents).toHaveLength(0);

    // AUTH_SET_COOKIE 仅在 status.loggedIn 为 true 时广播
    sentEvents.length = 0;
    const setCookieHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_SET_COOKIE)!;
    setManualCookie.mockResolvedValueOnce({ provider: 'netease', loggedIn: false });
    await setCookieHandler(validEvent, 'netease', 'MUSIC_U=bad');
    expect(sentEvents).toHaveLength(0);

    setManualCookie.mockResolvedValueOnce({ provider: 'netease', loggedIn: true, nickname: 'Tester' });
    await setCookieHandler(validEvent, 'netease', 'MUSIC_U=good');
    expect(sentEvents).toHaveLength(1);
    expect(sentEvents[0].channel).toBe(IPC_CHANNELS.EVENT_AUTH_UPDATED);

    // THEME_SET 非法主题返回 ok: false 而不抛未捕获异常
    const themeHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.THEME_SET)!;
    const badThemeRes = (await themeHandler(validEvent, 'invalid')) as { ok: boolean };
    expect(badThemeRes.ok).toBe(false);

    // STATE_SAVE_SYNC 校验来源与数据，并设置 returnValue
    const syncHandler = electronMock.syncListeners.get(IPC_CHANNELS.STATE_SAVE_SYNC)!;
    const badSyncEvent = { ...untrustedEvent, returnValue: undefined as unknown };
    syncHandler(badSyncEvent, { queue: [], currentIndex: -1, playMode: 'list', volume: 0.5, theme: 'dark' });
    expect(badSyncEvent.returnValue).toBe(false);

    const goodSyncEvent = { ...validEvent, returnValue: undefined as unknown };
    syncHandler(goodSyncEvent, { queue: [], currentIndex: -1, playMode: 'list', volume: 0.6, theme: 'light' });
    expect(goodSyncEvent.returnValue).toBe(true);
    expect(stateStore.load()?.theme).toBe('light');

    // SETTINGS_APPLY_SYSTEM 校验与系统设置应用
    expect(() => assertSystemSettingsPayload({ themePreference: 'bad' })).toThrow(ProviderError);
    expect(() =>
      assertSystemSettingsPayload({
        themePreference: 'dark',
        windowMaterial: 'acrylic',
        closeAction: 'tray',
        launchAtLogin: false,
        startMinimizedToTray: false,
        globalMediaShortcuts: 'invalid'
      })
    ).toThrow(ProviderError);
    const applySysHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.SETTINGS_APPLY_SYSTEM)!;
    const badSysRes = (await applySysHandler(validEvent, { themePreference: 'bad' })) as { ok: boolean };
    expect(badSysRes.ok).toBe(false);

    electronMock.setShouldUseDarkColors(false);
    const goodSysRes = (await applySysHandler(validEvent, {
      themePreference: 'system',
      windowMaterial: 'sunset',
      closeAction: 'quit',
      launchAtLogin: true,
      startMinimizedToTray: true,
      globalMediaShortcuts: true
    })) as { ok: boolean; data?: { effectiveTheme: string; launchAtLogin: boolean } };
    expect(goodSysRes.ok).toBe(true);
    expect(goodSysRes.data).toEqual({ effectiveTheme: 'light', launchAtLogin: true });
    expect(electronMock.nativeTheme.themeSource).toBe('system');
    expect(electronMock.app.setLoginItemSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        openAtLogin: true,
        args: expect.arrayContaining(['--hidden'])
      })
    );
  });

  it('syncs global media shortcuts on demand and guards against registration errors', () => {
    const mockWebContents = { send: vi.fn() };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents
    };
    const getWin = () => mockWindow as unknown as Electron.BrowserWindow;

    syncGlobalMediaShortcuts(true, getWin);
    expect(electronMock.registeredShortcuts.has('MediaPlayPause')).toBe(true);
    expect(electronMock.registeredShortcuts.has('MediaNextTrack')).toBe(true);
    expect(electronMock.registeredShortcuts.has('MediaPreviousTrack')).toBe(true);

    electronMock.registeredShortcuts.get('MediaPlayPause')?.();
    electronMock.registeredShortcuts.get('MediaNextTrack')?.();
    electronMock.registeredShortcuts.get('MediaPreviousTrack')?.();
    expect(mockWebContents.send).toHaveBeenNthCalledWith(1, IPC_CHANNELS.EVENT_MEDIA_ACTION, 'play-pause');
    expect(mockWebContents.send).toHaveBeenNthCalledWith(2, IPC_CHANNELS.EVENT_MEDIA_ACTION, 'next');
    expect(mockWebContents.send).toHaveBeenNthCalledWith(3, IPC_CHANNELS.EVENT_MEDIA_ACTION, 'prev');

    // 关闭时仅注销媒体快捷键
    syncGlobalMediaShortcuts(false, getWin);
    expect(electronMock.registeredShortcuts.size).toBe(0);

    // 某键注册抛异常时不崩溃且继续尝试注册其他键
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    electronMock.globalShortcut.register.mockImplementationOnce(() => {
      throw new Error('conflict');
    });
    expect(() => syncGlobalMediaShortcuts(true, getWin)).not.toThrow();
    expect(electronMock.registeredShortcuts.has('MediaNextTrack')).toBe(true);
    expect(electronMock.registeredShortcuts.has('MediaPreviousTrack')).toBe(true);
    warnSpy.mockRestore();
  });

  it('validates sender & payload for TRAY_UPDATE_STATE and updates dynamic tray tooltip/menu', () => {
    const mockWebContents = { send: vi.fn() };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents
    };
    const onTrayStateUpdated = vi.fn();

    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: {} as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore: new StateStore(tmpDir),
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/'),
      onTrayStateUpdated
    });

    const trayListener = electronMock.syncListeners.get(IPC_CHANNELS.TRAY_UPDATE_STATE);
    expect(trayListener).toBeTypeOf('function');

    const validEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const untrustedEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    // 非法来源被拦截
    trayListener!(untrustedEvent, {
      title: '晴天',
      artist: '周杰伦',
      isPlaying: true,
      isLiked: false
    });
    expect(onTrayStateUpdated).not.toHaveBeenCalled();

    // 非法载荷被拦截
    trayListener!(validEvent, { title: '', artist: '周杰伦', isPlaying: true, isLiked: false });
    trayListener!(validEvent, { title: '晴天', artist: 123, isPlaying: 'yes', isLiked: false });
    expect(onTrayStateUpdated).not.toHaveBeenCalled();

    // 合法载荷与 null 回退透传
    trayListener!(validEvent, {
      title: '晴天',
      artist: '周杰伦',
      isPlaying: true,
      isLiked: true
    });
    expect(onTrayStateUpdated).toHaveBeenLastCalledWith({
      title: '晴天',
      artist: '周杰伦',
      isPlaying: true,
      isLiked: true
    });

    trayListener!(validEvent, null);
    expect(onTrayStateUpdated).toHaveBeenLastCalledWith(null);

    // updateTrayState 动态更新 Tooltip 与菜单项
    const mockTray = {
      isDestroyed: () => false,
      setToolTip: vi.fn(),
      setContextMenu: vi.fn()
    };

    updateTrayState(mockTray as unknown as Electron.Tray, {
      title: '晴天',
      artist: '周杰伦',
      isPlaying: true,
      isLiked: true
    });
    expect(mockTray.setToolTip).toHaveBeenLastCalledWith('晴天 - 周杰伦');
    const playingTemplate = electronMock.Menu.buildFromTemplate.mock.calls.at(-1)?.[0] as Array<{
      label?: string;
      enabled?: boolean;
      type?: string;
    }>;
    expect(playingTemplate[0]).toEqual(
      expect.objectContaining({ label: '晴天 - 周杰伦', enabled: false })
    );
    expect(playingTemplate.some((item) => item.label === '暂停')).toBe(true);
    expect(playingTemplate.some((item) => item.label === '取消喜欢当前歌曲')).toBe(true);

    // 暂停且未喜欢时动态切换文案
    updateTrayState(mockTray as unknown as Electron.Tray, {
      title: '稻香',
      artist: '周杰伦',
      isPlaying: false,
      isLiked: false
    });
    expect(mockTray.setToolTip).toHaveBeenLastCalledWith('稻香 - 周杰伦');
    const pausedTemplate = electronMock.Menu.buildFromTemplate.mock.calls.at(-1)?.[0] as Array<{
      label?: string;
    }>;
    expect(pausedTemplate.some((item) => item.label === '播放')).toBe(true);
    expect(pausedTemplate.some((item) => item.label === '喜欢当前歌曲')).toBe(true);

    updateTrayState(mockTray as unknown as Electron.Tray, {
      title: '稻香', artist: '周杰伦', isPlaying: true, isLiked: false, canLike: false
    });
    expect(electronMock.Menu.buildFromTemplate.mock.calls.at(-1)?.[0]).toContainEqual(
      expect.objectContaining({ label: '喜欢当前歌曲', enabled: false })
    );

    // 无曲目时回退默认 Tooltip
    updateTrayState(mockTray as unknown as Electron.Tray, null);
    expect(mockTray.setToolTip).toHaveBeenLastCalledWith('浅璃 · Glaze');

    // 通过 setupTrayAndShortcuts 创建托盘后，点击动态菜单「取消喜欢当前歌曲」触发 toggle-like 媒体动作
    const trayHandlers = new Map<string, () => void>();
    const createdTrayInstance = {
      isDestroyed: () => false,
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      on: vi.fn((evt: string, cb: () => void) => {
        trayHandlers.set(evt, cb);
      })
    };
    electronMock.Tray.mockImplementationOnce(function MockTrayCtor() {
      return createdTrayInstance;
    });
    const showWindow = vi.fn();
    const onQuit = vi.fn();
    const prevResourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    Object.defineProperty(process, 'resourcesPath', {
      value: tmpDir,
      configurable: true,
      writable: true
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let createdTray: Electron.Tray | null = null;
    try {
      createdTray = setupTrayAndShortcuts(
        () => mockWindow as unknown as Electron.BrowserWindow,
        showWindow,
        onQuit
      );
    } finally {
      warnSpy.mockRestore();
      if (prevResourcesPath === undefined) {
        Reflect.deleteProperty(process, 'resourcesPath');
      } else {
        Object.defineProperty(process, 'resourcesPath', {
          value: prevResourcesPath,
          configurable: true,
          writable: true
        });
      }
    }
    expect(createdTray).toBe(createdTrayInstance);

    updateTrayState(createdTray, {
      title: '七里香',
      artist: '周杰伦',
      isPlaying: true,
      isLiked: true
    });
    const latestTemplate = electronMock.Menu.buildFromTemplate.mock.calls.at(-1)?.[0] as Array<{
      label?: string;
      click?: () => void;
    }>;
    const unlikeItem = latestTemplate.find((item) => item.label === '取消喜欢当前歌曲');
    expect(unlikeItem?.click).toBeTypeOf('function');
    unlikeItem!.click!();
    expect(mockWebContents.send).toHaveBeenCalledWith(IPC_CHANNELS.EVENT_MEDIA_ACTION, 'toggle-like');

    // 托盘菜单支持动态切换桌面歌词显示/隐藏与锁定/解锁
    updateTrayDesktopLyricsState(createdTray, { enabled: true, locked: true });
    const lyricsLockedTemplate = electronMock.Menu.buildFromTemplate.mock.calls.at(-1)?.[0] as Array<{
      label?: string;
      enabled?: boolean;
    }>;
    expect(lyricsLockedTemplate.some((item) => item.label === '隐藏桌面歌词')).toBe(true);
    expect(
      lyricsLockedTemplate.some((item) => item.label === '解锁桌面歌词' && item.enabled === true)
    ).toBe(true);

    updateTrayDesktopLyricsState(createdTray, { enabled: false, locked: false });
    const lyricsHiddenTemplate = electronMock.Menu.buildFromTemplate.mock.calls.at(-1)?.[0] as Array<{
      label?: string;
      enabled?: boolean;
    }>;
    expect(lyricsHiddenTemplate.some((item) => item.label === '显示桌面歌词')).toBe(true);
    expect(
      lyricsHiddenTemplate.some((item) => item.label === '锁定桌面歌词' && item.enabled === false)
    ).toBe(true);
  });

  it('validates SEARCH_COMPOSITE, SEARCH_SUGGEST, and SEARCH_HOT IPC parameters and sender', async () => {
    expect(assertSearchType('song')).toBe('song');
    expect(assertSearchType('playlist')).toBe('playlist');
    expect(assertSearchType('album')).toBe('album');
    expect(assertSearchType('artist')).toBe('artist');
    expect(() => assertSearchType('mv')).toThrow(ProviderError);
    expect(() => assertSearchType('__proto__')).toThrow(ProviderError);
    expect(() => assertSearchType(1)).toThrow(ProviderError);

    const mockWebContents = { send: vi.fn() };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents
    };
    const searchComposite = vi.fn(async () => ({
      type: 'song',
      tracks: [],
      playlists: [],
      albums: [],
      artists: [],
      total: 0,
      hasMore: false
    }));
    const getSearchSuggestions = vi.fn(async () => ({
      keywords: ['晴天'],
      songs: [],
      artists: [],
      albums: [],
      playlists: []
    }));
    const getHotSearches = vi.fn(async () => [{ searchWord: '晴天', score: 100 }]);

    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: {
        searchComposite,
        getSearchSuggestions,
        getHotSearches
      } as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore: new StateStore(tmpDir),
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/')
    });

    const validEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const untrustedEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    const compositeHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.SEARCH_COMPOSITE)!;
    const suggestHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.SEARCH_SUGGEST)!;
    const hotHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.SEARCH_HOT)!;

    expect(compositeHandler).toBeTypeOf('function');
    expect(suggestHandler).toBeTypeOf('function');
    expect(hotHandler).toBeTypeOf('function');

    // 未授权来源全部拒绝
    expect(((await compositeHandler(untrustedEvent, '周杰伦', 'song')) as { ok: boolean }).ok).toBe(false);
    expect(((await suggestHandler(untrustedEvent, '周杰伦')) as { ok: boolean }).ok).toBe(false);
    expect(((await hotHandler(untrustedEvent)) as { ok: boolean }).ok).toBe(false);

    // 非法 type、越界 limit/offset、非法 keyword 全部拦截
    expect(((await compositeHandler(validEvent, '周杰伦', 'mv', 30, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await compositeHandler(validEvent, '周杰伦', 'song', 0, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await compositeHandler(validEvent, '周杰伦', 'song', 101, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await compositeHandler(validEvent, '周杰伦', 'song', 30, -1)) as { ok: boolean }).ok).toBe(false);
    expect(((await compositeHandler(validEvent, '周杰伦', 'song', 30, 100_001)) as { ok: boolean }).ok).toBe(false);
    expect(((await compositeHandler(validEvent, 123, 'song', 30, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await suggestHandler(validEvent, 'x'.repeat(201))) as { ok: boolean }).ok).toBe(false);
    expect(searchComposite).not.toHaveBeenCalled();
    expect(getSearchSuggestions).not.toHaveBeenCalled();

    // 合法请求正常透传
    const okComp = (await compositeHandler(validEvent, '周杰伦', 'album', 20, 40)) as { ok: boolean };
    expect(okComp.ok).toBe(true);
    expect(searchComposite).toHaveBeenCalledWith('周杰伦', 'album', 20, 40);

    const okSuggest = (await suggestHandler(validEvent, '晴天')) as { ok: boolean };
    expect(okSuggest.ok).toBe(true);
    expect(getSearchSuggestions).toHaveBeenCalledWith('晴天');
    const suggest = electronMock.invokeHandlers.get(IPC_CHANNELS.SEARCH_SUGGEST)!;
    expect(await suggest(validEvent, '晴天', 'local')).toMatchObject({ ok: false });
    expect(await suggest(validEvent, '晴天', 'netease')).toMatchObject({ ok: true });
    expect(getSearchSuggestions).toHaveBeenLastCalledWith('晴天', 'netease');

    const okHot = (await hotHandler(validEvent)) as { ok: boolean; data?: unknown[] };
    expect(okHot.ok).toBe(true);
    expect(okHot.data).toEqual([{ searchWord: '晴天', score: 100 }]);
  });

  it('validates Task 4 IPC channels (artist, album, toplist, FM, cloud, recent, scrobble) sender & params', async () => {
    const mockWebContents = { send: vi.fn() };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents
    };
    const getArtistDetail = vi.fn(async (id: string) => ({
      artist: { uid: `netease:${id}`, id, provider: 'netease', name: '歌手', avatarUrl: '' },
      briefDesc: '',
      hotTracks: [],
      albums: []
    }));
    const getAlbumDetail = vi.fn(async (id: string) => ({
      album: { uid: `netease:${id}`, id, provider: 'netease', name: '专辑', artist: '歌手', coverUrl: '' },
      description: '',
      tracks: []
    }));
    const getToplists = vi.fn(async () => []);
    const getPersonalFm = vi.fn(async () => []);
    const trashPersonalFm = vi.fn(async () => true);
    const getUserCloud = vi.fn(async () => ({
      tracks: [],
      count: 0,
      sizeBytes: 0,
      maxSizeBytes: 0,
      hasMore: false
    }));
    const getRecentPlayed = vi.fn(async () => []);
    const scrobbleTrack = vi.fn(async () => true);

    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: {
        getArtistDetail,
        getAlbumDetail,
        getToplists,
        getPersonalFm,
        trashPersonalFm,
        getUserCloud,
        getRecentPlayed,
        scrobbleTrack
      } as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore: new StateStore(tmpDir),
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/')
    });

    const validEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const untrustedEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    const artistH = electronMock.invokeHandlers.get(IPC_CHANNELS.ARTIST_GET_DETAIL)!;
    const albumH = electronMock.invokeHandlers.get(IPC_CHANNELS.ALBUM_GET_DETAIL)!;
    const toplistH = electronMock.invokeHandlers.get(IPC_CHANNELS.DISCOVER_GET_TOPLISTS)!;
    const fmNextH = electronMock.invokeHandlers.get(IPC_CHANNELS.FM_GET_NEXT)!;
    const fmTrashH = electronMock.invokeHandlers.get(IPC_CHANNELS.FM_TRASH)!;
    const cloudH = electronMock.invokeHandlers.get(IPC_CHANNELS.CLOUD_GET_TRACKS)!;
    const recentH = electronMock.invokeHandlers.get(IPC_CHANNELS.RECENT_GET_SONGS)!;
    const scrobbleH = electronMock.invokeHandlers.get(IPC_CHANNELS.TRACK_SCROBBLE)!;

    for (const fn of [artistH, albumH, toplistH, fmNextH, fmTrashH, cloudH, recentH, scrobbleH]) {
      expect(fn).toBeTypeOf('function');
    }

    // 非法来源全部拦截
    expect(((await artistH(untrustedEvent, '6452')) as { ok: boolean }).ok).toBe(false);
    expect(((await albumH(untrustedEvent, '18907')) as { ok: boolean }).ok).toBe(false);
    expect(((await toplistH(untrustedEvent)) as { ok: boolean }).ok).toBe(false);
    expect(((await fmNextH(untrustedEvent)) as { ok: boolean }).ok).toBe(false);
    expect(((await fmTrashH(untrustedEvent, '186016')) as { ok: boolean }).ok).toBe(false);
    expect(((await cloudH(untrustedEvent, 50, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await recentH(untrustedEvent, 100)) as { ok: boolean }).ok).toBe(false);
    expect(((await scrobbleH(untrustedEvent, '186016', '0', 30)) as { ok: boolean }).ok).toBe(false);

    // 非法数字 ID 与越界 limit/offset/timeSec 全部拦截
    expect(((await artistH(validEvent, '../123')) as { ok: boolean }).ok).toBe(false);
    expect(((await albumH(validEvent, 'abc')) as { ok: boolean }).ok).toBe(false);
    expect(((await fmTrashH(validEvent, '')) as { ok: boolean }).ok).toBe(false);
    expect(((await cloudH(validEvent, 0, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await cloudH(validEvent, 201, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await cloudH(validEvent, 50, -1)) as { ok: boolean }).ok).toBe(false);
    expect(((await recentH(validEvent, 0)) as { ok: boolean }).ok).toBe(false);
    expect(((await recentH(validEvent, 301)) as { ok: boolean }).ok).toBe(false);
    expect(((await scrobbleH(validEvent, 'bad', '0', 30)) as { ok: boolean }).ok).toBe(false);
    expect(((await scrobbleH(validEvent, '186016', '../bad', 30)) as { ok: boolean }).ok).toBe(false);
    expect(((await scrobbleH(validEvent, '186016', '0', 0)) as { ok: boolean }).ok).toBe(false);
    expect(getArtistDetail).not.toHaveBeenCalled();
    expect(scrobbleTrack).not.toHaveBeenCalled();

    // 合法参数透传
    expect(((await artistH(validEvent, '6452')) as { ok: boolean }).ok).toBe(true);
    expect(getArtistDetail).toHaveBeenCalledWith('6452');

    expect(((await albumH(validEvent, '18907')) as { ok: boolean }).ok).toBe(true);
    expect(getAlbumDetail).toHaveBeenCalledWith('18907');

    expect(((await toplistH(validEvent)) as { ok: boolean }).ok).toBe(true);
    expect(getToplists).toHaveBeenCalledTimes(1);

    expect(((await fmNextH(validEvent)) as { ok: boolean }).ok).toBe(true);
    expect(getPersonalFm).toHaveBeenCalledTimes(1);

    expect(((await fmTrashH(validEvent, '186016')) as { ok: boolean }).ok).toBe(true);
    expect(trashPersonalFm).toHaveBeenCalledWith('186016');

    expect(((await cloudH(validEvent, 50, 100)) as { ok: boolean }).ok).toBe(true);
    expect(getUserCloud).toHaveBeenCalledWith(50, 100);

    expect(((await recentH(validEvent, 80)) as { ok: boolean }).ok).toBe(true);
    expect(getRecentPlayed).toHaveBeenCalledWith(80);

    expect(((await scrobbleH(validEvent, '186016', '18907', 42)) as { ok: boolean }).ok).toBe(true);
    expect(scrobbleTrack).toHaveBeenCalledWith('186016', '18907', 42);
  });

  it.each([
    [{ bitrate: 900_000 }, 'lossless'],
    [{ bitrate: 300_000 }, 'exhigh'],
    [{ bitrate: 180_000 }, 'higher'],
    [{ bitrate: 128_000 }, 'standard'],
    [{ bitrate: 128_000, quality: 'hires' }, 'hires'],
    [{ bitrate: 320_000, isPreviewOnly: true }, undefined],
    [{ bitrate: 0 }, undefined],
    [{ bitrate: Infinity }, undefined],
    [{}, undefined]
  ] as const)('uses stream metadata %j for cache tier %s only', async (metadata, tier) => {
    const sender = { send: vi.fn() };
    const raw = { url: 'https://example.com/full.mp3', isPreviewOnly: false, ...metadata };
    const registerStream = vi.fn(() => ({ streamUrl: 'proxy', expiresAt: Date.now() + 60_000 }));
    registerIpcHandlers({
      getWindow: () => ({ isDestroyed: () => false, webContents: sender }) as unknown as Electron.BrowserWindow,
      registry: { resolveRawStream: vi.fn().mockResolvedValue(raw) } as never,
      audioProxy: { registerStream } as never,
      stateStore: new StateStore(tmpDir),
      allowedUrlCheck: () => true
    });
    const stream = electronMock.invokeHandlers.get(IPC_CHANNELS.TRACK_GET_STREAM)!;
    const event = { sender, senderFrame: { url: 'http://localhost:5173/index.html' } };
    const result = await stream(event, 'netease', '186016', 'lossless');
    expect(result).toMatchObject({ ok: true, data: { quality: 'quality' in metadata ? metadata.quality : undefined } });
    expect(registerStream).toHaveBeenCalledWith(
      raw.url, undefined, undefined, tier ? { cacheKey: `v2:netease:186016:${tier}` } : undefined
    );
  });

  it('validates Task 7 cache IPC channels (auth, bounds) and skips cacheKey for 30s VIP previews', async () => {
    const mockWebContents = { send: vi.fn() };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents
    };

    let currentMaxBytes = 512 * 1024 * 1024;
    const mockAudioCache = {
      getStats: vi.fn(async () => ({ bytes: 1024, files: 2, maxBytes: currentMaxBytes })),
      clear: vi.fn(async () => {}),
      setMaxBytes: vi.fn(async (next: number) => {
        currentMaxBytes = next;
      })
    };
    const registerStream = vi.fn((_url: string, _headers?: Record<string, string>, _ttl?: number, _opts?: { cacheKey?: string }) => ({
      streamUrl: 'http://127.0.0.1:9999/stream/tok',
      expiresAt: Date.now() + 60_000
    }));
    const resolveRawStream = vi
      .fn()
      .mockResolvedValueOnce({
        url: 'https://m7.music.126.net/full.mp3',
        isPreviewOnly: false,
        quality: 'lossless'
      })
      .mockResolvedValueOnce({
        url: 'https://m7.music.126.net/preview.mp3',
        isPreviewOnly: true,
        quality: 'standard'
      });

    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: { resolveRawStream } as never,
      audioProxy: { registerStream } as never,
      audioCache: mockAudioCache as never,
      stateStore: new StateStore(tmpDir),
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/')
    });

    const validEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const untrustedEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    const statsH = electronMock.invokeHandlers.get(IPC_CHANNELS.CACHE_GET_STATS)!;
    const clearH = electronMock.invokeHandlers.get(IPC_CHANNELS.CACHE_CLEAR)!;
    const setMaxH = electronMock.invokeHandlers.get(IPC_CHANNELS.CACHE_SET_MAX_MB)!;
    const streamH = electronMock.invokeHandlers.get(IPC_CHANNELS.TRACK_GET_STREAM)!;

    expect(statsH).toBeTypeOf('function');
    expect(clearH).toBeTypeOf('function');
    expect(setMaxH).toBeTypeOf('function');

    // 未授权来源全部拒绝
    expect(((await statsH(untrustedEvent)) as { ok: boolean }).ok).toBe(false);
    expect(((await clearH(untrustedEvent)) as { ok: boolean }).ok).toBe(false);
    expect(((await setMaxH(untrustedEvent, 512)) as { ok: boolean }).ok).toBe(false);

    // 非法 maxMb 参数被拒绝
    expect(((await setMaxH(validEvent, -1)) as { ok: boolean }).ok).toBe(false);
    expect(((await setMaxH(validEvent, 4097)) as { ok: boolean }).ok).toBe(false);
    expect(((await setMaxH(validEvent, 12.5)) as { ok: boolean }).ok).toBe(false);
    expect(((await setMaxH(validEvent, '512')) as { ok: boolean }).ok).toBe(false);
    expect(((await setMaxH(validEvent, undefined)) as { ok: boolean }).ok).toBe(false);
    expect(mockAudioCache.setMaxBytes).not.toHaveBeenCalled();

    // 合法查询、修改上限与清空
    const statsRes = (await statsH(validEvent)) as { ok: boolean; data?: { bytes: number; files: number; maxBytes: number } };
    expect(statsRes.ok).toBe(true);
    expect(statsRes.data).toEqual({ bytes: 1024, files: 2, maxBytes: 512 * 1024 * 1024 });

    const setRes = (await setMaxH(validEvent, 256)) as { ok: boolean; data?: { maxBytes: number } };
    expect(setRes.ok).toBe(true);
    expect(mockAudioCache.setMaxBytes).toHaveBeenCalledWith(256 * 1024 * 1024);
    expect(setRes.data?.maxBytes).toBe(256 * 1024 * 1024);

    const clearRes = (await clearH(validEvent)) as { ok: boolean; data?: boolean };
    expect(clearRes.ok).toBe(true);
    expect(clearRes.data).toBe(true);
    expect(mockAudioCache.clear).toHaveBeenCalledTimes(1);

    // TRACK_GET_STREAM：完整曲目传 cacheKey，30 秒 VIP 试听绝不传 cacheKey
    await streamH(validEvent, 'netease', '186016', 'exhigh');
    expect(registerStream).toHaveBeenNthCalledWith(
      1,
      'https://m7.music.126.net/full.mp3',
      undefined,
      undefined,
      { cacheKey: 'v2:netease:186016:lossless' }
    );

    resolveRawStream.mockResolvedValueOnce({ url: 'https://example.com/a.mp3', bitrate: 128000, ttlMs: 4567 });

    await streamH(validEvent, 'netease', '186017', 'exhigh');
    expect(registerStream).toHaveBeenNthCalledWith(
      2,
      'https://m7.music.126.net/preview.mp3',
      undefined,
      undefined,
      undefined
    );
    await streamH(validEvent, 'netease', '186018', 'lossless');
    expect(registerStream.mock.calls[2][3]).toBeUndefined();
    expect(registerStream.mock.calls[2][2]).toBe(4567);

    let finish!: (value: unknown) => void;
    resolveRawStream.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ url: 'https://example.com/b.mp3' });
    const pending = streamH(validEvent, 'netease', '186019');
    await streamH(validEvent, 'netease', '186020', 'standard', { preload: true });
    const signal = resolveRawStream.mock.calls[3][3];
    const before = signal?.aborted;
    await streamH(validEvent, 'netease', '186021');
    finish({ url: 'https://example.com/stale.mp3' });
    expect(await pending).toMatchObject({ ok: false });
    expect(before).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(registerStream).toHaveBeenCalledTimes(5);
  });


  it('validates Task 8 playlist CRUD IPC channels (sender auth, numeric IDs, 1..80 name, booleans)', async () => {
    const mockWebContents = { send: vi.fn() };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents
    };

    const createPlaylist = vi.fn(async (name: string, privacy: boolean) => ({
      uid: 'netease:9001',
      id: '9001',
      provider: 'netease' as const,
      name,
      description: '',
      coverUrl: '',
      trackCount: 0,
      isMine: true,
      isLiked: false,
      privacy
    }));
    const renamePlaylist = vi.fn(async () => true);
    const deletePlaylist = vi.fn(async () => true);
    const removeTrackFromPlaylist = vi.fn(async () => true);
    const toggleSubscribePlaylist = vi.fn(async () => true);

    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: {
        createPlaylist,
        renamePlaylist,
        deletePlaylist,
        removeTrackFromPlaylist,
        toggleSubscribePlaylist
      } as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore: new StateStore(tmpDir),
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/')
    });

    const validEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const untrustedEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    const createH = electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_CREATE_PLAYLIST)!;
    const renameH = electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_RENAME_PLAYLIST)!;
    const deleteH = electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_DELETE_PLAYLIST)!;
    const removeH = electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_REMOVE_FROM_PLAYLIST)!;
    const subscribeH = electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_SUBSCRIBE_PLAYLIST)!;

    expect(createH).toBeTypeOf('function');
    expect(renameH).toBeTypeOf('function');
    expect(deleteH).toBeTypeOf('function');
    expect(removeH).toBeTypeOf('function');
    expect(subscribeH).toBeTypeOf('function');

    // 未授权来源全部拒绝
    expect(((await createH(untrustedEvent, '新歌单', false)) as { ok: boolean }).ok).toBe(false);
    expect(((await renameH(untrustedEvent, '9001', '改名')) as { ok: boolean }).ok).toBe(false);
    expect(((await deleteH(untrustedEvent, '9001')) as { ok: boolean }).ok).toBe(false);
    expect(((await removeH(untrustedEvent, '9001', '186016')) as { ok: boolean }).ok).toBe(false);
    expect(((await subscribeH(untrustedEvent, '9001', true)) as { ok: boolean }).ok).toBe(false);

    // 非法名称、超长名称（>80）、非法 ID、非法布尔值全部拦截
    const over80 = 'a'.repeat(81);
    expect(((await createH(validEvent, '   ', false)) as { ok: boolean }).ok).toBe(false);
    expect(((await createH(validEvent, over80, false)) as { ok: boolean }).ok).toBe(false);
    expect(((await createH(validEvent, '合法名', 'true')) as { ok: boolean }).ok).toBe(false);
    expect(((await renameH(validEvent, '../123', '合法名')) as { ok: boolean }).ok).toBe(false);
    expect(((await renameH(validEvent, '9001', '')) as { ok: boolean }).ok).toBe(false);
    expect(((await renameH(validEvent, '9001', over80)) as { ok: boolean }).ok).toBe(false);
    expect(((await deleteH(validEvent, 'not-num')) as { ok: boolean }).ok).toBe(false);
    expect(((await removeH(validEvent, 'abc', '186016')) as { ok: boolean }).ok).toBe(false);
    expect(((await removeH(validEvent, '9001', 'bad-track')) as { ok: boolean }).ok).toBe(false);
    expect(((await subscribeH(validEvent, 'bad', true)) as { ok: boolean }).ok).toBe(false);
    expect(((await subscribeH(validEvent, '9001', 1)) as { ok: boolean }).ok).toBe(false);
    expect(createPlaylist).not.toHaveBeenCalled();
    expect(renamePlaylist).not.toHaveBeenCalled();
    expect(deletePlaylist).not.toHaveBeenCalled();
    expect(removeTrackFromPlaylist).not.toHaveBeenCalled();
    expect(toggleSubscribePlaylist).not.toHaveBeenCalled();

    // 合法参数透传（含 80 字边界与首尾空白裁剪）
    const exact80 = '歌'.repeat(80);
    expect(((await createH(validEvent, `  ${exact80}  `, true)) as { ok: boolean }).ok).toBe(true);
    expect(createPlaylist).toHaveBeenCalledWith(exact80, true);

    expect(((await renameH(validEvent, '9001', '  深夜漫游  ')) as { ok: boolean }).ok).toBe(true);
    expect(renamePlaylist).toHaveBeenCalledWith('9001', '深夜漫游');

    expect(((await deleteH(validEvent, '9001')) as { ok: boolean }).ok).toBe(true);
    expect(deletePlaylist).toHaveBeenCalledWith('9001');

    expect(((await removeH(validEvent, '9001', '186016')) as { ok: boolean }).ok).toBe(true);
    expect(removeTrackFromPlaylist).toHaveBeenCalledWith('9001', '186016');

    expect(((await subscribeH(validEvent, '9001', false)) as { ok: boolean }).ok).toBe(true);
    expect(toggleSubscribePlaylist).toHaveBeenCalledWith('9001', false);
  });

  it('validates Task 9 local library IPC channels, routes local stream/lyrics, and blocks local on NetEase-only channels', async () => {
    const mockWebContents = { send: vi.fn() };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents
    };

    const sampleSnapshot = {
      folders: ['C:\\Music'],
      tracks: [
        {
          uid: 'local:0123456789abcdef01234567',
          id: '0123456789abcdef01234567',
          provider: 'local' as const,
          title: '本地晴天',
          artists: ['周杰伦'],
          album: '叶惠美',
          coverUrl: '',
          durationMs: 269000,
          playable: true
        }
      ]
    };

    const mockLocalLibrary = {
      getSnapshot: vi.fn(() => sampleSnapshot),
      getOrScanSnapshot: vi.fn(async () => sampleSnapshot),
      addFolder: vi.fn(async () => sampleSnapshot),
      removeFolder: vi.fn(async () => ({ folders: [], tracks: [] })),
      rescan: vi.fn(async () => sampleSnapshot),
      resolveAuthorizedTrackFile: vi.fn((id: string) =>
        id === '0123456789abcdef01234567'
          ? { filePath: 'C:\\Music\\song.flac', contentType: 'audio/flac' }
          : null
      ),
      getTrackLyrics: vi.fn(() => [{ timeMs: 1000, text: '本地歌词' }])
    };
    const registerLocalFile = vi.fn(() => ({
      streamUrl: 'http://127.0.0.1:45678/stream/localtok',
      expiresAt: Date.now() + 60_000
    }));
    const toggleLikeTrack = vi.fn(async () => true);

    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: {
        toggleLikeTrack,
        getUserPlaylists: vi.fn(),
        addTrackToPlaylist: vi.fn(),
        resolveRawStream: vi.fn(),
        getLyrics: vi.fn()
      } as never,
      audioProxy: { registerStream: vi.fn(), registerLocalFile, getPort: () => 45678 } as never,
      localLibrary: mockLocalLibrary as never,
      stateStore: new StateStore(tmpDir),
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/')
    });

    const validEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const untrustedEvent = {
      sender: mockWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    const save = electronMock.invokeHandlers.get(IPC_CHANNELS.STATE_SAVE)!;
    const load = electronMock.invokeHandlers.get(IPC_CHANNELS.STATE_LOAD)!;
    const local = sampleSnapshot.tracks[0];
    await save(validEvent, {
      queue: [{ ...local, coverUrl: 'http://127.0.0.1:33333/cover/' + 'a'.repeat(32) }],
      currentIndex: 0, volume: 1, theme: 'dark', playMode: 'list'
    });
    expect(await load(validEvent)).toMatchObject({
      data: { queue: [{ coverUrl: 'http://127.0.0.1:45678/cover/' + local.id }] }
    });

    const getLibH = electronMock.invokeHandlers.get(IPC_CHANNELS.LOCAL_GET_LIBRARY)!;
    const pickH = electronMock.invokeHandlers.get(IPC_CHANNELS.LOCAL_PICK_FOLDER)!;
    const rescanH = electronMock.invokeHandlers.get(IPC_CHANNELS.LOCAL_RESCAN)!;
    const removeH = electronMock.invokeHandlers.get(IPC_CHANNELS.LOCAL_REMOVE_FOLDER)!;
    const streamH = electronMock.invokeHandlers.get(IPC_CHANNELS.TRACK_GET_STREAM)!;
    const lyricsH = electronMock.invokeHandlers.get(IPC_CHANNELS.TRACK_GET_LYRICS)!;
    const likeH = electronMock.invokeHandlers.get(IPC_CHANNELS.LIBRARY_TOGGLE_LIKE)!;

    expect(getLibH).toBeTypeOf('function');
    expect(pickH).toBeTypeOf('function');
    expect(rescanH).toBeTypeOf('function');
    expect(removeH).toBeTypeOf('function');

    // 未授权来源全部拦截
    expect(((await getLibH(untrustedEvent)) as { ok: boolean }).ok).toBe(false);
    expect(((await pickH(untrustedEvent)) as { ok: boolean }).ok).toBe(false);
    expect(((await rescanH(untrustedEvent)) as { ok: boolean }).ok).toBe(false);
    expect(((await removeH(untrustedEvent, 'C:\\Music')) as { ok: boolean }).ok).toBe(false);

    // 网易云专属 IPC 拒绝 'local'
    expect(((await likeH(validEvent, 'local', '0123456789abcdef01234567', true)) as { ok: boolean }).ok).toBe(false);
    expect(toggleLikeTrack).not.toHaveBeenCalled();

    // 本地流与本地歌词路由至 LocalLibrary，且拒绝路径穿越 trackId
    expect(((await streamH(validEvent, 'local', '../secret.mp3')) as { ok: boolean }).ok).toBe(false);
    const localStreamRes = (await streamH(validEvent, 'local', '0123456789abcdef01234567')) as {
      ok: boolean;
      data?: { streamUrl: string; isPreviewOnly: boolean };
    };
    expect(localStreamRes.ok).toBe(true);
    expect(localStreamRes.data?.streamUrl).toBe('http://127.0.0.1:45678/stream/localtok');
    expect(localStreamRes.data?.isPreviewOnly).toBe(false);
    expect(registerLocalFile).toHaveBeenCalledWith('C:\\Music\\song.flac', 'audio/flac');

    const localLyricsRes = (await lyricsH(validEvent, 'local', '0123456789abcdef01234567')) as {
      ok: boolean;
      data?: Array<{ timeMs: number; text: string }>;
    };
    expect(localLyricsRes.ok).toBe(true);
    expect(localLyricsRes.data).toEqual([{ timeMs: 1000, text: '本地歌词' }]);

    // 合法本地曲库操作
    expect(((await getLibH(validEvent)) as { ok: boolean }).ok).toBe(true);
    expect(((await rescanH(validEvent)) as { ok: boolean }).ok).toBe(true);
    expect(((await removeH(validEvent, 'C:\\Music')) as { ok: boolean }).ok).toBe(true);
    expect(mockLocalLibrary.removeFolder).toHaveBeenCalledWith('C:\\Music');
  });

  it('validates Task 10 SYSTEM_* IPC channels (main-window-only sender auth and strict path isolation)', async () => {
    const mainWebContents = { send: vi.fn() };
    const mainWindow = {
      isDestroyed: () => false,
      webContents: mainWebContents
    };
    const lyricsWebContents = { send: vi.fn() };
    const lyricsWindow = {
      isDestroyed: () => false,
      webContents: lyricsWebContents
    };

    const logDir = path.join(tmpDir, 'diag-logs');
    const mockLogger = {
      getLogDir: vi.fn(() => logDir),
      log: vi.fn()
    };
    const { AppUpdater } = await import('@main/system/updater');
    const { EventEmitter } = await import('node:events');
    const engine = Object.assign(new EventEmitter(), {
      autoDownload: true, checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.2.1' } })),
      downloadUpdate: vi.fn(async () => ['installer.exe']), quitAndInstall: vi.fn()
    });
    const loadAutoUpdater = vi.fn(async () => engine);
    let updater: InstanceType<typeof AppUpdater>;
    const mockUpdater = {
      checkForUpdates: () => updater.checkForUpdates(),
      downloadAndInstall: () => updater.downloadAndInstall()
    };

    registerIpcHandlers({
      getWindow: () => mainWindow as unknown as Electron.BrowserWindow,
      getDesktopLyricsWindow: () => lyricsWindow as unknown as Electron.BrowserWindow,
      registry: {} as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore: new StateStore(tmpDir),
      logger: mockLogger as never,
      appUpdater: mockUpdater as never,
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/')
    });

    const mainEvent = {
      sender: mainWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const lyricsEvent = {
      sender: lyricsWebContents,
      senderFrame: { url: 'http://localhost:5173/desktop-lyrics.html' }
    };
    const untrustedEvent = {
      sender: mainWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    const diagH = electronMock.invokeHandlers.get(IPC_CHANNELS.SYSTEM_GET_DIAGNOSTICS)!;
    const openLogsH = electronMock.invokeHandlers.get(IPC_CHANNELS.SYSTEM_OPEN_LOGS_FOLDER)!;
    const checkUpdatesH = electronMock.invokeHandlers.get(IPC_CHANNELS.SYSTEM_CHECK_UPDATES)!;
    const installUpdateH = electronMock.invokeHandlers.get(IPC_CHANNELS.SYSTEM_INSTALL_UPDATE)!;

    expect(diagH).toBeTypeOf('function');
    expect(openLogsH).toBeTypeOf('function');
    expect(checkUpdatesH).toBeTypeOf('function');
    expect(installUpdateH).toBeTypeOf('function');

    // 拒绝非主窗口与未授权来源调用（含桌面歌词副窗）
    for (const badEvent of [untrustedEvent, lyricsEvent]) {
      expect(((await diagH(badEvent)) as { ok: boolean }).ok).toBe(false);
      expect(((await openLogsH(badEvent)) as { ok: boolean }).ok).toBe(false);
      expect(((await checkUpdatesH(badEvent)) as { ok: boolean }).ok).toBe(false);
      expect(((await installUpdateH(badEvent)) as { ok: boolean }).ok).toBe(false);
    }
    expect(electronMock.shell.openPath).not.toHaveBeenCalled();

    // 主窗口合法调用：OPEN_LOGS_FOLDER 即使传入伪造路径也绝不采纳，仅打开主进程 logger.getLogDir()
    const openRes = (await openLogsH(mainEvent, 'C:\\Windows\\System32')) as { ok: boolean; data?: boolean };
    expect(openRes.ok).toBe(true);
    expect(openRes.data).toBe(true);
    expect(electronMock.shell.openPath).toHaveBeenCalledTimes(1);
    expect(electronMock.shell.openPath).toHaveBeenCalledWith(logDir);

    const diagRes = (await diagH(mainEvent)) as {
      ok: boolean;
      data?: { version: string; electronVersion: string; platform: string; logDir: string; isPackaged: boolean };
    };
    expect(diagRes.ok).toBe(true);
    expect(diagRes.data?.version).toBe('0.1.0');
    expect(diagRes.data?.logDir).toBe(logDir);
    expect(diagRes.data?.isPackaged).toBe(false);

    for (const mode of ['dev', 'rc', 'file', 'dir', 'both', 'manual', 'off', 'missing']) {
      try {
        if (mode === 'file' || mode === 'both') vi.stubEnv('PORTABLE_EXECUTABLE_FILE', 'portable.exe');
        if (mode === 'dir' || mode === 'both') vi.stubEnv('PORTABLE_EXECUTABLE_DIR', 'portable');
        updater = new AppUpdater({ isPackaged: mode !== 'dev', currentVersion: mode === 'rc' ? '0.2.0-rc.1' : '0.2.0',
          onlineUpdates: mode === 'manual' ? undefined : mode !== 'off', hasUpdateConfig: () => mode !== 'missing', loadAutoUpdater });
        expect(await installUpdateH(mainEvent), mode).toMatchObject({ ok: true, data: false });
        expect(await checkUpdatesH(mainEvent), mode).toMatchObject({ ok: true, data: { status: 'unsupported' } });
        expect(await installUpdateH(mainEvent), mode).toMatchObject({ ok: true, data: false });
        Object.assign(updater, { lastCheckResult: { status: 'available', latestVersion: '0.2.1' } });
        expect(await installUpdateH(mainEvent), mode).toMatchObject({ ok: true, data: false });
        expect(loadAutoUpdater).not.toHaveBeenCalled();
        expect(engine.downloadUpdate).not.toHaveBeenCalled();
        expect(engine.quitAndInstall).not.toHaveBeenCalled();
      } finally { vi.unstubAllEnvs(); }
    }
    updater = new AppUpdater({ isPackaged: true, currentVersion: '0.2.0', onlineUpdates: true, hasUpdateConfig: () => true, loadAutoUpdater });
    expect(await checkUpdatesH(mainEvent)).toMatchObject({ ok: true, data: { status: 'available' } });
    expect(await installUpdateH(mainEvent)).toMatchObject({ ok: true, data: true });
    expect(engine.downloadUpdate).toHaveBeenCalledOnce();
    expect(engine.quitAndInstall).toHaveBeenCalledOnce();
  });
});

describe('Production Build CSP Meta Injection', () => {
  it('injects strict CSP meta tag on build only without meta-unsupported frame-ancestors', () => {
    const plugin = createProdCspPlugin();
    expect(plugin.apply).toBe('build');

    const tags = plugin.transformIndexHtml();
    expect(tags).toHaveLength(1);
    expect(tags[0]).toEqual({
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: PROD_META_CSP
      },
      injectTo: 'head-prepend'
    });
    expect(PROD_META_CSP).toContain("default-src 'self'");
    expect(PROD_META_CSP).toContain("script-src 'self'");
    expect(PROD_META_CSP).toContain("img-src 'self' https: http://127.0.0.1:* data: blob:");
    expect(PROD_META_CSP).toContain('media-src http://127.0.0.1:*');
    expect(PROD_META_CSP).toContain("object-src 'none'");
    expect(PROD_META_CSP).toContain("base-uri 'none'");
    expect(PROD_META_CSP).not.toContain('frame-ancestors');
  });
});

describe('Window materials', () => {
  it('preserves acrylic, migrates old preferences and validates live changes separately', () => {
    expect(DEFAULT_APP_SETTINGS.windowMaterial).toBe('acrylic');
    for (const [saved, expected] of [
      ['acrylic', 'acrylic'], ['mica', 'aurora'], ['tabbed', 'sunset'], ['solid', 'satin'],
      ['unknown', 'acrylic']
    ]) {
      expect(sanitizeAppSettings({ windowMaterial: saved }).windowMaterial).toBe(expected);
      const payload = { ...DEFAULT_APP_SETTINGS, windowMaterial: expected };
      expect(sanitizeAppSettings(payload).windowMaterial).toBe(expected);
      expect(assertSystemSettingsPayload(payload).windowMaterial).toBe(expected);
    }
    expect(() => assertSystemSettingsPayload({ ...DEFAULT_APP_SETTINGS, windowMaterial: 'unknown' }))
      .toThrow(ProviderError);
  });

  it('skips redundant setBackgroundMaterial calls for unchanged transparent material unless forced', () => {
    const setBackgroundMaterial = vi.fn();
    const setBackgroundColor = vi.fn();
    const fakeWin = {
      setBackgroundMaterial,
      setBackgroundColor
    } as unknown as Parameters<typeof applyWindowMaterial>[0];

    applyWindowMaterial(fakeWin, 'acrylic', 'dark');
    if (process.platform === 'win32') {
      expect(setBackgroundMaterial).toHaveBeenCalledTimes(1);
      expect(setBackgroundMaterial).toHaveBeenLastCalledWith('acrylic');
      expect(setBackgroundColor).toHaveBeenCalledTimes(1);

      // 重复下发同一透明材质时应跳过，避免 Win11 DWM 亚克力材质丢失/闪退
      applyWindowMaterial(fakeWin, 'acrylic', 'dark');
      expect(setBackgroundMaterial).toHaveBeenCalledTimes(1);
      expect(setBackgroundColor).toHaveBeenCalledTimes(1);

      // force: true（如从最小化/托盘恢复）仍应强制重挂材质
      applyWindowMaterial(fakeWin, 'acrylic', 'dark', { force: true });
      expect(setBackgroundMaterial).toHaveBeenCalledTimes(2);

      // 同一原生底层上的两种叠色不应重置 DWM。
      applyWindowMaterial(fakeWin, 'aurora', 'dark');
      applyWindowMaterial(fakeWin, 'sunset', 'dark');
      expect(setBackgroundMaterial).toHaveBeenCalledTimes(2);

      applyWindowMaterial(fakeWin, 'satin', 'dark');
      expect(setBackgroundMaterial).toHaveBeenLastCalledWith('none');
      expect(setBackgroundColor).toHaveBeenLastCalledWith('#0f1117');
      applyWindowMaterial(fakeWin, 'aurora', 'light');
      expect(setBackgroundMaterial).toHaveBeenLastCalledWith('acrylic');
      expect(setBackgroundColor).toHaveBeenLastCalledWith('#00000000');
    } else {
      expect(setBackgroundColor).toHaveBeenCalled();
    }
  });
});

describe('Win32 DWM Backdrop Guard', () => {
  it('parses 32-bit/64-bit HWND buffers and WM_NCACTIVATE wParam flags safely', () => {
    const buf64 = Buffer.alloc(8);
    buf64.writeBigUInt64LE(0x0000000123456789n, 0);
    expect(readNativeWindowHandle(buf64)).toBe(0x0000000123456789n);

    const buf32 = Buffer.alloc(4);
    buf32.writeUInt32LE(0x001a2b3c, 0);
    expect(readNativeWindowHandle(buf32)).toBe(0x001a2b3cn);

    expect(readNativeWindowHandle(Buffer.alloc(8))).toBeNull();
    expect(readNativeWindowHandle(Buffer.alloc(2))).toBeNull();

    const activeParam = Buffer.alloc(8);
    activeParam.writeUInt16LE(1, 0);
    const inactiveParam = Buffer.alloc(8);
    inactiveParam.writeUInt16LE(0, 0);
    expect(isNcActivateWParamActive(activeParam)).toBe(true);
    expect(isNcActivateWParamActive(inactiveParam)).toBe(false);
  });

  it('posts WM_NCACTIVATE(TRUE) only on deactivation when translucent material is active and window is visible', () => {
    const hwndBuf = Buffer.alloc(8);
    hwndBuf.writeBigUInt64LE(0x0000000000778899n, 0);

    let visible = true;
    let minimized = false;
    let destroyed = false;
    let keepActive = true;

    const hookWindowMessage = vi.fn(
      (_msg: number, _cb: (wParam: Buffer, lParam: Buffer) => void) => {}
    );
    const unhookWindowMessage = vi.fn();
    const isWindowMessageHooked = vi.fn(() => true);
    const postNcActivate = vi.fn(() => true);

    const fakeWin = {
      isDestroyed: () => destroyed,
      isVisible: () => visible,
      isMinimized: () => minimized,
      getNativeWindowHandle: () => hwndBuf,
      hookWindowMessage,
      unhookWindowMessage,
      isWindowMessageHooked
    };

    const dispose = installWin32BackdropGuard(fakeWin, () => keepActive, {
      platform: 'win32',
      postNcActivate
    });

    expect(hookWindowMessage).toHaveBeenCalledTimes(1);
    expect(hookWindowMessage).toHaveBeenCalledWith(WM_NCACTIVATE, expect.any(Function));
    const hookedCb = hookWindowMessage.mock.calls[0]?.[1];
    expect(hookedCb).toBeTypeOf('function');

    const inactiveWParam = Buffer.alloc(8);
    const activeWParam = Buffer.alloc(8);
    activeWParam.writeUInt16LE(1, 0);
    const zeroLParam = Buffer.alloc(8);

    // 激活态消息不应触发补发，避免自激循环
    hookedCb?.(activeWParam, zeroLParam);
    expect(postNcActivate).not.toHaveBeenCalled();

    // 失焦消息 + 透明材质 + 可见未最小化 => 立即补发 WM_NCACTIVATE(TRUE)
    hookedCb?.(inactiveWParam, zeroLParam);
    expect(postNcActivate).toHaveBeenCalledTimes(1);
    expect(postNcActivate).toHaveBeenLastCalledWith(0x0000000000778899n);

    // solid 纯色材质下不应补发
    keepActive = false;
    hookedCb?.(inactiveWParam, zeroLParam);
    expect(postNcActivate).toHaveBeenCalledTimes(1);

    // 隐藏或最小化态不应补发
    keepActive = true;
    visible = false;
    hookedCb?.(inactiveWParam, zeroLParam);
    expect(postNcActivate).toHaveBeenCalledTimes(1);

    visible = true;
    minimized = true;
    hookedCb?.(inactiveWParam, zeroLParam);
    expect(postNcActivate).toHaveBeenCalledTimes(1);

    // 直接调用 keepWin32BackdropActive 也遵守可见与非最小化守卫
    expect(keepWin32BackdropActive(fakeWin, { platform: 'win32', postNcActivate })).toBe(false);
    minimized = false;
    expect(keepWin32BackdropActive(fakeWin, { platform: 'win32', postNcActivate })).toBe(true);
    expect(postNcActivate).toHaveBeenCalledTimes(2);

    // dispose 后解绑钩子且不再响应
    dispose();
    expect(unhookWindowMessage).toHaveBeenCalledWith(WM_NCACTIVATE);
    hookedCb?.(inactiveWParam, zeroLParam);
    expect(postNcActivate).toHaveBeenCalledTimes(2);

    destroyed = true;
    expect(keepWin32BackdropActive(fakeWin, { platform: 'win32', postNcActivate })).toBe(false);
  });

  it('Item 02: suppresses stale/superseded EVENT_AUTH_UPDATED broadcasts in IPC handlers', async () => {
    const sentEvents: Array<{ channel: string; payload: unknown }> = [];
    const mainFrame = { url: 'http://localhost:5173/index.html' };
    const mockWebContents = {
      mainFrame,
      send: vi.fn((channel: string, payload: unknown) => {
        sentEvents.push({ channel, payload });
      })
    };
    const mockWindow = { isDestroyed: () => false, webContents: mockWebContents };
    const cancelPendingLogin = vi.fn(() => true);
    const mockProvider = {
      id: 'netease',
      capabilities: { auth: { qr: true, manualCookie: true } },
      getSessionRevision: () => 5,
      setManualCookie: vi.fn(),
      logout: vi.fn(async () => ({ provider: 'netease', loggedIn: false, sessionRevision: 5 })),
      cancelPendingLogin
    };
    const mockRegistry = {
      netease: {
        ...mockProvider,
        startQrLogin: vi.fn(),
        pollQrLogin: vi.fn()
      },
      get: vi.fn(() => mockRegistry.netease)
    };
    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: mockRegistry as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore: { load: vi.fn(), save: vi.fn() } as never,
      allowedUrlCheck: (u) => u.startsWith('http://localhost:5173/')
    });
    const ev = { sender: mockWebContents, senderFrame: mainFrame };

    // superseded 手动登录不得广播
    mockProvider.setManualCookie.mockResolvedValueOnce({
      provider: 'netease',
      loggedIn: true,
      superseded: true,
      sessionRevision: 5
    });
    await electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_SET_COOKIE)!(ev, 'netease', 'MUSIC_U=old');
    expect(sentEvents).toHaveLength(0);

    // 过期 sessionRevision 的扫码确认不得广播
    mockRegistry.netease.pollQrLogin.mockResolvedValueOnce({
      status: 'confirmed',
      authStatus: { provider: 'netease', loggedIn: true, sessionRevision: 4 }
    });
    await electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_NETEASE_QR_POLL)!(ev, 'old-key');
    expect(sentEvents).toHaveLength(0);

    // 有效当前 sessionRevision 正常广播
    mockRegistry.netease.pollQrLogin.mockResolvedValueOnce({
      status: 'confirmed',
      authStatus: { provider: 'netease', loggedIn: true, sessionRevision: 5 }
    });
    await electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_NETEASE_QR_POLL)!(ev, 'live-key');
    expect(sentEvents).toHaveLength(1);

    // AUTH_NETEASE_QR_CANCEL 路由到 cancelPendingLogin
    const cancelRes = (await electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_NETEASE_QR_CANCEL)!(ev, 'live-key')) as { ok: boolean };
    expect(cancelRes.ok).toBe(true);
    expect(cancelPendingLogin).toHaveBeenCalledWith('live-key');
  });

  it('Item 06/12: LOCAL_REMOVE_FOLDER revokes local tokens and TRACK_GET_STREAM supports bypassCache/fromCache', async () => {
    const mainFrame = { url: 'http://localhost:5173/index.html' };
    const mockWebContents = { mainFrame, send: vi.fn() };
    const mockWindow = { isDestroyed: () => false, webContents: mockWebContents };
    const revokeUnauthorizedLocalFiles = vi.fn(() => 1);
    const registerStream = vi.fn(() => ({ streamUrl: 'http://127.0.0.1:45678/stream/tok', expiresAt: 12345 }));
    const audioCache = {
      has: vi.fn(() => true),
      delete: vi.fn(async () => true),
      getStats: vi.fn(),
      clear: vi.fn(),
      setMaxBytes: vi.fn()
    };
    const localLibrary = {
      removeFolder: vi.fn(async () => ({ folders: [], tracks: [] }))
    };
    const mockRegistry = {
      resolveRawStream: vi.fn(async () => ({
        url: 'https://cdn.example.com/song.mp3',
        isPreviewOnly: false,
        quality: 'exhigh' as const,
        bitrate: 320000
      }))
    };

    registerIpcHandlers({
      getWindow: () => mockWindow as unknown as Electron.BrowserWindow,
      registry: mockRegistry as never,
      audioProxy: { registerStream, registerLocalFile: vi.fn(), revokeUnauthorizedLocalFiles } as never,
      audioCache: audioCache as never,
      localLibrary: localLibrary as never,
      stateStore: { load: vi.fn(), save: vi.fn() } as never,
      allowedUrlCheck: (u) => u.startsWith('http://localhost:5173/')
    });

    const ev = { sender: mockWebContents, senderFrame: mainFrame };
    await electronMock.invokeHandlers.get(IPC_CHANNELS.LOCAL_REMOVE_FOLDER)!(ev, 'C:\\Music');
    expect(revokeUnauthorizedLocalFiles).toHaveBeenCalledTimes(1);

    const streamH = electronMock.invokeHandlers.get(IPC_CHANNELS.TRACK_GET_STREAM)!;
    const hitRes = (await streamH(ev, 'netease', '12345', 'exhigh')) as { ok: boolean; data?: { fromCache?: boolean } };
    expect(hitRes.ok).toBe(true);
    expect(hitRes.data?.fromCache).toBe(true);
    expect(registerStream).toHaveBeenLastCalledWith(
      'https://cdn.example.com/song.mp3',
      undefined,
      undefined,
      { cacheKey: 'v2:netease:12345:exhigh' }
    );

    const bypassRes = (await streamH(ev, 'netease', '12345', 'exhigh', { bypassCache: true })) as { ok: boolean; data?: { fromCache?: boolean } };
    expect(bypassRes.ok).toBe(true);
    expect(bypassRes.data?.fromCache).toBeUndefined();
    expect(audioCache.delete).toHaveBeenCalledWith('v2:netease:12345:exhigh');
    expect(registerStream).toHaveBeenLastCalledWith(
      'https://cdn.example.com/song.mp3',
      undefined,
      undefined,
      { cacheKey: 'v2:netease:12345:exhigh', bypassCache: true }
    );
  });

  it('Item 11: resolves portable/installed login-item targets consistently and reports real OS state on failure', async () => {
    const { resolveLoginItemTarget } = await import('@main/ipc/register-handlers');
    const localTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-login-'));
    const fakePortable = path.join(localTmpDir, 'Qianli-Portable.exe');
    fs.writeFileSync(fakePortable, 'exe');

    const prevPackaged = electronMock.app.isPackaged;
    electronMock.app.isPackaged = true;
    const appWithGet = electronMock.app as typeof electronMock.app & {
      getLoginItemSettings?: ReturnType<typeof vi.fn>;
    };
    const origGet = appWithGet.getLoginItemSettings;
    try {
      // 安装版使用 process.execPath + --hidden
      expect(resolveLoginItemTarget(true, {})).toEqual({
        ok: true,
        path: process.execPath,
        args: ['--hidden'],
        mode: 'installed'
      });

      // 便携版使用验证过的 PORTABLE_EXECUTABLE_FILE
      expect(resolveLoginItemTarget(true, { PORTABLE_EXECUTABLE_FILE: fakePortable })).toEqual({
        ok: true,
        path: fakePortable,
        args: ['--hidden'],
        mode: 'portable'
      });

      // 便携版路径无效/缺失时绝不回退到临时 process.execPath
      const badPortable = resolveLoginItemTarget(true, {
        PORTABLE_EXECUTABLE_DIR: localTmpDir,
        PORTABLE_EXECUTABLE_FILE: path.join(localTmpDir, 'missing.exe')
      });
      expect(badPortable.ok).toBe(false);

      // IPC SETTINGS_APPLY_SYSTEM：当系统拒绝写入或实际状态不一致时返回真实值与错误
      const mainFrame = { url: 'http://localhost:5173/index.html' };
      const mockWc = { mainFrame, send: vi.fn() };
      const mockWin = { isDestroyed: () => false, webContents: mockWc, setBackgroundMaterial: vi.fn() };
      registerIpcHandlers({
        getWindow: () => mockWin as unknown as Electron.BrowserWindow,
        registry: {} as never,
        audioProxy: { registerStream: vi.fn() } as never,
        stateStore: { load: vi.fn(), save: vi.fn() } as never,
        allowedUrlCheck: (u) => u.startsWith('http://localhost:5173/')
      });
      const applyH = electronMock.invokeHandlers.get(IPC_CHANNELS.SETTINGS_APPLY_SYSTEM)!;
      const ev = { sender: mockWc, senderFrame: mainFrame };

      electronMock.app.setLoginItemSettings.mockImplementationOnce(() => {
        throw new Error('registry access denied');
      });
      appWithGet.getLoginItemSettings = vi.fn(() => ({ openAtLogin: false }));
      const deniedRes = (await applyH(ev, {
        themePreference: 'dark',
        windowMaterial: 'acrylic',
        closeAction: 'tray',
        launchAtLogin: true,
        startMinimizedToTray: true,
        globalMediaShortcuts: false
      })) as { ok: boolean; data?: { launchAtLogin: boolean; launchAtLoginError?: string } };
      expect(deniedRes.ok).toBe(true);
      expect(deniedRes.data?.launchAtLogin).toBe(false);
      expect(deniedRes.data?.launchAtLoginError).toBeTruthy();
      expect(electronMock.app.setLoginItemSettings).toHaveBeenLastCalledWith({
        openAtLogin: true,
        path: process.execPath,
        args: ['--hidden']
      });
      expect(appWithGet.getLoginItemSettings).toHaveBeenLastCalledWith({
        path: process.execPath,
        args: ['--hidden']
      });
    } finally {
      electronMock.app.isPackaged = prevPackaged;
      if (origGet) appWithGet.getLoginItemSettings = origGet;
      else delete appWithGet.getLoginItemSettings;
      fs.rmSync(localTmpDir, { recursive: true, force: true });
    }
  });
});

describe('Batch 5: StateStore positional remap, sidecar recovery & meta persistence (#13, #14, #15, #27)', () => {
  let tmpDir: string;

  const makeValidTrack = (id: string, uid = `netease:${id}`) => ({
    uid,
    id,
    provider: 'netease' as const,
    title: `Track ${id}`,
    artists: ['Singer'],
    album: 'Album',
    coverUrl: '',
    durationMs: 240_000,
    playable: true
  });

  const makeBadTrack = () => ({
    uid: 'other:bad',
    id: 'bad',
    provider: 'other',
    title: 'Invalid'
  });

  beforeEach(() => {
    electronMock.reset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-batch5-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('#15 remaps currentIndex & shuffleOrder positionally and clears resumeTimeMs when current track is dropped or duplicated', () => {
    const a = makeValidTrack('1');
    const b = makeValidTrack('2');
    const bad = makeBadTrack();

    // 无效项在当前歌曲之前：[bad, A, B], currentIndex=1(A), shuffleOrder=[2,1,0]
    const beforeCurrent = sanitizePersistedState({
      theme: 'dark',
      volume: 0.7,
      playMode: 'shuffle',
      queue: [bad, a, b],
      currentIndex: 1,
      resumeTimeMs: 30_000,
      shuffleOrder: [2, 1, 0]
    });
    expect(beforeCurrent?.queue.map((t) => t.uid)).toEqual(['netease:1', 'netease:2']);
    expect(beforeCurrent?.currentIndex).toBe(0);
    expect(beforeCurrent?.resumeTimeMs).toBe(30_000);
    expect(beforeCurrent?.shuffleOrder).toEqual([1, 0]);

    // 无效项在当前歌曲之后：[A, B, bad], currentIndex=1(B)
    const afterCurrent = sanitizePersistedState({
      theme: 'dark',
      volume: 0.7,
      playMode: 'list',
      queue: [a, b, bad],
      currentIndex: 1,
      resumeTimeMs: 42_000
    });
    expect(afterCurrent?.currentIndex).toBe(1);
    expect(afterCurrent?.resumeTimeMs).toBe(42_000);

    // 无效项恰好为当前项且队列含重复歌曲：[A, bad, A], currentIndex=1 -> 不得错认重复项
    const atCurrentDup = sanitizePersistedState({
      theme: 'dark',
      volume: 0.7,
      playMode: 'list',
      queue: [a, bad, a],
      currentIndex: 1,
      resumeTimeMs: 55_000
    });
    expect(atCurrentDup?.queue).toHaveLength(2);
    expect(atCurrentDup?.currentIndex).toBe(-1);
    expect(atCurrentDup?.resumeTimeMs).toBeUndefined();

    // 重复歌曲存活：[A, bad, A], currentIndex=2 -> 新索引 1 并保留进度
    const dupSurvives = sanitizePersistedState({
      theme: 'dark',
      volume: 0.7,
      playMode: 'list',
      queue: [a, bad, a],
      currentIndex: 2,
      resumeTimeMs: 45_000
    });
    expect(dupSurvives?.currentIndex).toBe(1);
    expect(dupSurvives?.resumeTimeMs).toBe(45_000);

    // 分文件加载失败时清除 resumeTimeMs 并保留偏好
    const store = new StateStore(tmpDir);
    const largeQueue = Array.from({ length: 201 }, (_, i) => makeValidTrack(String(i)));
    expect(
      store.save({
        queue: largeQueue,
        currentIndex: 10,
        playMode: 'list',
        volume: 0.35,
        theme: 'light',
        resumeTimeMs: 65_000
      })
    ).toBe(true);
    const slotFile = path.join(tmpDir, 'playback-queue-0.json');
    const slotAlt = path.join(tmpDir, 'playback-queue-1.json');
    if (fs.existsSync(slotFile)) fs.unlinkSync(slotFile);
    if (fs.existsSync(slotAlt)) fs.unlinkSync(slotAlt);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const recovered = new StateStore(tmpDir).load();
    warnSpy.mockRestore();
    expect(recovered?.queue).toHaveLength(0);
    expect(recovered?.currentIndex).toBe(-1);
    expect(recovered?.resumeTimeMs).toBeUndefined();
    expect(recovered?.volume).toBe(0.35);
    expect(recovered?.theme).toBe('light');
  });

  it('#14/#27 persists 199/200 inline, 201/500 via sidecar, rebuilds on missing/truncated/corrupt, and preserves old snapshot on rebuild failure', () => {
    // 199 / 200 首内联保存；201 / 500 首走分文件且保留重复项位置、索引、随机顺序
    for (const count of [199, 200, 201, 500]) {
      const caseDir = fs.mkdtempSync(path.join(tmpDir, `q-${count}-`));
      try {
        const s = new StateStore(caseDir);
        const queue = Array.from({ length: count }, (_, i) =>
          makeValidTrack(i === 5 || i === 150 ? 'dup' : String(i), i === 5 || i === 150 ? 'netease:dup' : `netease:${i}`)
        );
        const shuffleOrder = queue.map((_, i) => count - 1 - i);
        const currentIndex = count > 150 ? 150 : 1;
        expect(
          s.save({
            queue,
            shuffleOrder,
            currentIndex,
            playMode: 'shuffle',
            volume: 0.6,
            theme: 'dark',
            resumeTimeMs: 12_345
          })
        ).toBe(true);

        const files = fs.readdirSync(caseDir);
        const hasSidecar = files.some((f) => f.startsWith('playback-queue-'));
        expect(hasSidecar).toBe(count > 200);

        const loaded = new StateStore(caseDir).load();
        expect(loaded?.queue).toHaveLength(count);
        expect(loaded?.queue[5].uid).toBe('netease:dup');
        expect(loaded?.queue[150].uid).toBe('netease:dup');
        expect(loaded?.currentIndex).toBe(currentIndex);
        expect(loaded?.resumeTimeMs).toBe(12_345);
        expect(loaded?.shuffleOrder).toEqual(shuffleOrder);
      } finally {
        fs.rmSync(caseDir, { recursive: true, force: true });
      }
    }

    // 201 首：缺失、截断、头尾损坏 -> 保存/元数据保存自动重建到备用槽
    const store = new StateStore(tmpDir);
    const q201 = Array.from({ length: 201 }, (_, i) => makeValidTrack(String(i)));
    const order201 = q201.map((_, i) => 200 - i);
    expect(
      store.save(
        {
          queue: q201,
          shuffleOrder: order201,
          currentIndex: 20,
          playMode: 'shuffle',
          volume: 0.5,
          theme: 'dark',
          resumeTimeMs: 10_000
        },
        1
      )
    ).toBe(true);

    const activeSidecarPath = () => {
      const stateJson = JSON.parse(fs.readFileSync(path.join(tmpDir, 'player-state.json'), 'utf8'));
      return path.join(tmpDir, `playback-queue-${stateJson.queueSlot}.json`);
    };

    // 1) 删除当前分文件后仅改音量保存 -> 自动重建并切换槽位
    const firstSlotPath = activeSidecarPath();
    fs.unlinkSync(firstSlotPath);
    expect(
      store.saveMeta({
        queueVersion: 1,
        currentIndex: 20,
        playMode: 'shuffle',
        volume: 0.3,
        theme: 'dark',
        resumeTimeMs: 10_000
      }).saved
    ).toBe(true);
    const secondSlotPath = activeSidecarPath();
    expect(secondSlotPath).not.toBe(firstSlotPath);
    let reloaded = new StateStore(tmpDir).load();
    expect(reloaded?.queue).toHaveLength(201);
    expect(reloaded?.volume).toBe(0.3);
    expect(reloaded?.shuffleOrder).toEqual(order201);

    // 2) 截断当前分文件 -> 通过 save 自动重建
    fs.truncateSync(secondSlotPath, 10);
    expect(
      store.save(
        {
          queue: q201,
          shuffleOrder: order201,
          currentIndex: 21,
          playMode: 'shuffle',
          volume: 0.4,
          theme: 'light',
          resumeTimeMs: 20_000
        },
        1
      )
    ).toBe(true);
    const thirdSlotPath = activeSidecarPath();
    expect(thirdSlotPath).not.toBe(secondSlotPath);
    reloaded = new StateStore(tmpDir).load();
    expect(reloaded?.queue).toHaveLength(201);
    expect(reloaded?.currentIndex).toBe(21);
    expect(reloaded?.volume).toBe(0.4);

    // 3) 头部字节损坏（保持文件大小与 mtime/ctime 尝试模拟原位篡改）
    const origBuf = fs.readFileSync(thirdSlotPath);
    const origStat = fs.statSync(thirdSlotPath);
    const badBuf = Buffer.from(origBuf);
    badBuf[0] = badBuf[0] === 0x7b ? 0x5b : 0x7b;
    fs.writeFileSync(thirdSlotPath, badBuf);
    fs.utimesSync(thirdSlotPath, origStat.atime, origStat.mtime);
    expect(
      store.saveMeta({
        queueVersion: 1,
        currentIndex: 22,
        playMode: 'shuffle',
        volume: 0.45,
        theme: 'light',
        resumeTimeMs: 25_000
      }).saved
    ).toBe(true);
    reloaded = new StateStore(tmpDir).load();
    expect(reloaded?.queue).toHaveLength(201);
    expect(reloaded?.currentIndex).toBe(22);

    // 4) 重建期间分文件 rename 失败 -> 返回 false，不破坏旧状态与旧槽，无 .tmp 残留
    const stableSlotPath = activeSidecarPath();
    const stableStateText = fs.readFileSync(path.join(tmpDir, 'player-state.json'), 'utf8');
    const q202 = [...q201, makeValidTrack('201')];
    const origRename = fs.renameSync;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).includes('playback-queue-')) throw new Error('sidecar rename failed');
      return origRename(from, to);
    });
    expect(
      store.save(
        {
          queue: q202,
          currentIndex: 0,
          playMode: 'list',
          volume: 0.9,
          theme: 'dark'
        },
        2
      )
    ).toBe(false);
    renameSpy.mockRestore();
    expect(fs.readFileSync(path.join(tmpDir, 'player-state.json'), 'utf8')).toBe(stableStateText);
    expect(fs.existsSync(stableSlotPath)).toBe(true);
    expect(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp'))).toBe(false);
    expect(new StateStore(tmpDir).load()?.queue).toHaveLength(201);

    // 5) 切换中断：新分文件已写入，但 player-state.json rename 失败 -> 回滚新分文件，旧状态仍可加载
    const statePath = path.join(tmpDir, 'player-state.json');
    const renameSpy2 = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === statePath) throw new Error('state rename interrupted');
      return origRename(from, to);
    });
    expect(
      store.save(
        {
          queue: q202,
          currentIndex: 0,
          playMode: 'list',
          volume: 0.9,
          theme: 'dark'
        },
        2
      )
    ).toBe(false);
    renameSpy2.mockRestore();
    errSpy.mockRestore();
    expect(fs.readFileSync(statePath, 'utf8')).toBe(stableStateText);
    expect(fs.existsSync(stableSlotPath)).toBe(true);
    expect(fs.readdirSync(tmpDir).some((f) => f.endsWith('.tmp'))).toBe(false);
    expect(new StateStore(tmpDir).load()?.queue).toHaveLength(201);
  });

  it('#13 handles STATE_SAVE_META without queue traversal, fences stale async writes on sync quit save, and beats full-queue save at 10k & 50k tracks', async () => {
    const store = new StateStore(tmpDir);
    const mockWc = {
      isDestroyed: () => false,
      send: vi.fn(),
      getURL: () => 'http://localhost:5173/index.html',
      mainFrame: undefined as unknown
    };
    const mainFrame = { url: 'http://localhost:5173/index.html', parent: null };
    mockWc.mainFrame = mainFrame;

    registerIpcHandlers({
      getWindow: () => ({ isDestroyed: () => false, webContents: mockWc } as never),
      registry: {} as never,
      audioProxy: { registerStream: vi.fn(), getPort: () => 45678 } as never,
      stateStore: store,
      allowedUrlCheck: (u) => u.startsWith('http://localhost:5173/')
    });

    const saveH = electronMock.invokeHandlers.get(IPC_CHANNELS.STATE_SAVE)!;
    const saveMetaH = electronMock.invokeHandlers.get(IPC_CHANNELS.STATE_SAVE_META)!;
    const saveMetaSyncH = electronMock.syncListeners.get(IPC_CHANNELS.STATE_SAVE_META_SYNC)!;
    const ev = { sender: mockWc, senderFrame: mainFrame };

    // 无快照时元数据保存应请求全量同步
    const missingRes = (await saveMetaH(ev, {
      queueVersion: 0,
      currentIndex: 0,
      playMode: 'list',
      volume: 0.7,
      theme: 'dark',
      resumeTimeMs: 5_000
    })) as { ok: boolean; data?: { saved: boolean; needsFullQueue?: boolean } };
    expect(missingRes.ok).toBe(true);
    expect(missingRes.data).toEqual({ saved: false, needsFullQueue: true });

    // 写入异步全量队列后立刻触发同步保存（模拟退出前围栏），旧异步写不得覆盖新同步状态或误删活跃槽
    const qOld = Array.from({ length: 205 }, (_, i) => makeValidTrack(`old${i}`));
    const qNew = Array.from({ length: 206 }, (_, i) => makeValidTrack(`new${i}`));
    const pendingAsync = store.saveSanitizedAsync(
      { queue: qOld, currentIndex: 0, playMode: 'list', volume: 0.1, theme: 'dark' },
      1
    );
    expect(
      store.saveSanitized(
        { queue: qNew, currentIndex: 5, playMode: 'list', volume: 0.8, theme: 'light', resumeTimeMs: 9_000 },
        2
      )
    ).toBe(true);
    await pendingAsync;
    await store.flushPendingWrites();

    const afterFence = new StateStore(tmpDir).load();
    expect(afterFence?.queue).toHaveLength(206);
    expect(afterFence?.volume).toBe(0.8);
    expect(afterFence?.theme).toBe('light');
    expect(afterFence?.currentIndex).toBe(5);
    expect(afterFence?.resumeTimeMs).toBe(9_000);

    // 版本不匹配返回 needsFullQueue
    const mismatchEv = { ...ev, returnValue: undefined as unknown };
    saveMetaSyncH(mismatchEv, {
      queueVersion: 1,
      currentIndex: 5,
      playMode: 'list',
      volume: 0.8,
      theme: 'light',
      resumeTimeMs: 12_000
    });
    expect(mismatchEv.returnValue).toEqual({ saved: false, needsFullQueue: true });

    // 10k 与 50k 基准：进度更新只传元数据（无 queue 字段），耗时应显著低于全量保存
    for (const size of [10_000, 50_000]) {
      const benchDir = fs.mkdtempSync(path.join(tmpDir, `bench-${size}-`));
      try {
        const benchStore = new StateStore(benchDir);
        const bigQueue = Array.from({ length: size }, (_, i) => makeValidTrack(String(i)));
        const bigState = {
          queue: bigQueue,
          currentIndex: 100,
          playMode: 'list' as const,
          volume: 0.7,
          theme: 'dark' as const,
          resumeTimeMs: 15_000
        };

        // 直接替换测试用 save/meta 处理器目标以独立测量真实 StateStore
        registerIpcHandlers({
          getWindow: () => ({ isDestroyed: () => false, webContents: mockWc } as never),
          registry: {} as never,
          audioProxy: { registerStream: vi.fn(), getPort: () => 45678 } as never,
          stateStore: benchStore,
          allowedUrlCheck: (u) => u.startsWith('http://localhost:5173/')
        });
        const benchSave = electronMock.invokeHandlers.get(IPC_CHANNELS.STATE_SAVE)!;
        const benchMeta = electronMock.invokeHandlers.get(IPC_CHANNELS.STATE_SAVE_META)!;

        // 预热一次写入快照
        const initRes = (await benchSave(ev, bigState, 1)) as { ok: boolean };
        expect(initRes.ok).toBe(true);

        const fullSamples: number[] = [];
        const metaSamples: number[] = [];
        for (let r = 0; r < 5; r++) {
          const t0 = performance.now();
          const resFull = (await benchSave(ev, { ...bigState, resumeTimeMs: 20_000 + r * 1000 }, 1)) as {
            ok: boolean;
          };
          const t1 = performance.now();
          expect(resFull.ok).toBe(true);
          fullSamples.push(t1 - t0);

          const m0 = performance.now();
          const resMeta = (await benchMeta(ev, {
            queueVersion: 1,
            currentIndex: 100,
            playMode: 'list',
            volume: 0.7,
            theme: 'dark',
            resumeTimeMs: 30_000 + r * 1000
          })) as { ok: boolean; data?: { saved: boolean } };
          const m1 = performance.now();
          expect(resMeta.ok).toBe(true);
          expect(resMeta.data?.saved).toBe(true);
          metaSamples.push(m1 - m0);
        }

        const median = (arr: number[]) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)];
        const fullMed = median(fullSamples);
        const metaMed = median(metaSamples);
        expect(metaMed).toBeLessThan(fullMed);
        // 核实最新元数据已落盘且队列完整保留
        const check = new StateStore(benchDir).load();
        expect(check?.queue).toHaveLength(size);
        expect(check?.resumeTimeMs).toBe(34_000);
        console.info(
          `[bench #13] size=${size} full_ms=${fullSamples.map((v) => v.toFixed(1)).join(',')} (med=${fullMed.toFixed(1)}) meta_ms=${metaSamples.map((v) => v.toFixed(1)).join(',')} (med=${metaMed.toFixed(1)})`
        );
      } finally {
        fs.rmSync(benchDir, { recursive: true, force: true });
      }
    }
    // 保留 unused lint
    void saveH;
  });
});
