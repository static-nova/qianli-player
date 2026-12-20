import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { ProviderError } from '@main/providers/provider.interface';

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
import { createProdCspPlugin, PROD_META_CSP } from '../electron.vite.config';
import {
  assertAuthorizedSender,
  assertBoundedInt,
  assertNumericId,
  assertOptionalAudioQuality,
  assertPersistedState,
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
      audioQuality: 'lossless'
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
      audioQuality: 'lossless'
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
      queue: [],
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

    // assertAuthorizedSender 拦截非法来源帧
    expect(() =>
      assertAuthorizedSender(untrustedEvent, () => mockWindow as unknown as Electron.BrowserWindow, (u) =>
        u.startsWith('http://localhost:5173/')
      )
    ).toThrow(ProviderError);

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

    resolveRawStream.mockResolvedValueOnce({ url: 'https://example.com/a.mp3', bitrate: 128000 });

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
    const mockUpdater = {
      checkForUpdates: vi.fn(async () => ({
        status: 'unsupported' as const,
        currentVersion: '0.1.0',
        message: '当前为开发模式或未配置在线更新源'
      })),
      downloadAndInstall: vi.fn(async () => false)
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

    const checkRes = (await checkUpdatesH(mainEvent)) as { ok: boolean; data?: { status: string } };
    expect(checkRes.ok).toBe(true);
    expect(checkRes.data?.status).toBe('unsupported');

    const installRes = (await installUpdateH(mainEvent)) as { ok: boolean; data?: boolean };
    expect(installRes.ok).toBe(true);
    expect(installRes.data).toBe(false);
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
});
