import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { DesktopLyricsBounds, DesktopLyricsPayload } from '@shared/types';

type EventHandler = (...args: unknown[]) => void;

interface MockBrowserWindowInstance {
  options: Record<string, unknown>;
  destroyed: boolean;
  visible: boolean;
  bounds: DesktopLyricsBounds;
  winEvents: Map<string, EventHandler[]>;
  wcEvents: Map<string, EventHandler[]>;
  windowOpenHandler: ((details: { url: string }) => { action: string }) | null;
  webContents: {
    send: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    isDestroyed: () => boolean;
    setWindowOpenHandler: ReturnType<typeof vi.fn>;
  };
  isDestroyed: () => boolean;
  isVisible: () => boolean;
  show: ReturnType<typeof vi.fn>;
  showInactive: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setIgnoreMouseEvents: ReturnType<typeof vi.fn>;
  setFocusable: ReturnType<typeof vi.fn>;
  setAlwaysOnTop: ReturnType<typeof vi.fn>;
  getBounds: ReturnType<typeof vi.fn>;
  setBounds: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  loadFile: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
  emitWin(event: string, ...args: unknown[]): void;
  emitWc(event: string, ...args: unknown[]): void;
}

const electronMock = vi.hoisted(() => {
  const createdWindows: MockBrowserWindowInstance[] = [];
  const invokeHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const onListeners = new Map<string, (...args: unknown[]) => unknown>();
  const rendererListeners = new Map<string, EventHandler[]>();
  const exposedWorld: Record<string, unknown> = {};
  let displays: Array<{ workArea: DesktopLyricsBounds }> = [
    { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  ];

  function createWindowInstance(options: Record<string, unknown>): MockBrowserWindowInstance {
    const winEvents = new Map<string, EventHandler[]>();
    const wcEvents = new Map<string, EventHandler[]>();
    const addListener = (map: Map<string, EventHandler[]>, evt: string, fn: EventHandler) => {
      const list = map.get(evt) ?? [];
      list.push(fn);
      map.set(evt, list);
    };
    const emit = (map: Map<string, EventHandler[]>, evt: string, ...args: unknown[]) => {
      const list = [...(map.get(evt) ?? [])];
      for (const fn of list) fn(...args);
    };

    const inst: MockBrowserWindowInstance = {
      options,
      destroyed: false,
      visible: Boolean(options.show),
      bounds: {
        x: typeof options.x === 'number' ? options.x : 0,
        y: typeof options.y === 'number' ? options.y : 0,
        width: typeof options.width === 'number' ? options.width : 560,
        height: typeof options.height === 'number' ? options.height : 86
      },
      winEvents,
      wcEvents,
      windowOpenHandler: null,
      webContents: {
        send: vi.fn(),
        on: vi.fn((evt: string, fn: EventHandler) => addListener(wcEvents, evt, fn)),
        once: vi.fn((evt: string, fn: EventHandler) => {
          const wrapper: EventHandler = (...args) => {
            const list = wcEvents.get(evt) ?? [];
            wcEvents.set(
              evt,
              list.filter((item) => item !== wrapper)
            );
            fn(...args);
          };
          addListener(wcEvents, evt, wrapper);
        }),
        isDestroyed: () => inst.destroyed,
        setWindowOpenHandler: vi.fn((handler: (details: { url: string }) => { action: string }) => {
          inst.windowOpenHandler = handler;
        })
      },
      isDestroyed: () => inst.destroyed,
      isVisible: () => inst.visible,
      show: vi.fn(() => {
        inst.visible = true;
      }),
      showInactive: vi.fn(() => {
        inst.visible = true;
      }),
      close: vi.fn(() => {
        inst.destroyed = true;
        inst.visible = false;
        emit(winEvents, 'closed');
      }),
      destroy: vi.fn(() => {
        inst.destroyed = true;
        inst.visible = false;
        emit(winEvents, 'closed');
      }),
      setIgnoreMouseEvents: vi.fn(),
      setFocusable: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      getBounds: vi.fn(() => ({ ...inst.bounds })),
      setBounds: vi.fn((next: DesktopLyricsBounds) => {
        inst.bounds = { ...next };
      }),
      loadURL: vi.fn(async () => {}),
      loadFile: vi.fn(async () => {}),
      on: vi.fn((evt: string, fn: EventHandler) => addListener(winEvents, evt, fn)),
      once: vi.fn((evt: string, fn: EventHandler) => {
        const wrapper: EventHandler = (...args) => {
          const list = winEvents.get(evt) ?? [];
          winEvents.set(
            evt,
            list.filter((item) => item !== wrapper)
          );
          fn(...args);
        };
        addListener(winEvents, evt, wrapper);
      }),
      emitWin(evt: string, ...args: unknown[]) {
        emit(winEvents, evt, ...args);
      },
      emitWc(evt: string, ...args: unknown[]) {
        emit(wcEvents, evt, ...args);
      }
    };

    createdWindows.push(inst);
    return inst;
  }

  return {
    createdWindows,
    invokeHandlers,
    onListeners,
    rendererListeners,
    exposedWorld,
    emitRendererIpc(channel: string, ...args: unknown[]) {
      const list = [...(rendererListeners.get(channel) ?? [])];
      for (const fn of list) fn({}, ...args);
    },
    setDisplays(next: Array<{ workArea: DesktopLyricsBounds }>) {
      displays = next;
    },
    reset() {
      createdWindows.length = 0;
      invokeHandlers.clear();
      onListeners.clear();
      displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
      electronMock.BrowserWindow.mockClear();
      electronMock.screen.getAllDisplays.mockClear();
      electronMock.ipcRenderer.send.mockClear();
    },
    contextBridge: {
      exposeInMainWorld: vi.fn((key: string, api: unknown) => {
        exposedWorld[key] = api;
      })
    },
    ipcRenderer: {
      invoke: vi.fn(),
      send: vi.fn(),
      sendSync: vi.fn(),
      on: vi.fn((channel: string, listener: EventHandler) => {
        const list = rendererListeners.get(channel) ?? [];
        list.push(listener);
        rendererListeners.set(channel, list);
      }),
      removeListener: vi.fn((channel: string, listener: EventHandler) => {
        const list = rendererListeners.get(channel) ?? [];
        rendererListeners.set(
          channel,
          list.filter((fn) => fn !== listener)
        );
      })
    },
    app: {
      isPackaged: false,
      getAppPath: vi.fn(() => process.cwd()),
      getPath: vi.fn(() => os.tmpdir()),
      setLoginItemSettings: vi.fn(),
      quit: vi.fn()
    },
    ipcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        invokeHandlers.set(channel, handler);
      }),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
        onListeners.set(channel, listener);
      })
    },
    nativeTheme: {
      themeSource: 'dark',
      shouldUseDarkColors: true
    },
    nativeImage: {
      createEmpty: vi.fn(() => ({ isEmpty: () => true })),
      createFromPath: vi.fn(() => ({ isEmpty: () => true })),
      createFromDataURL: vi.fn(() => ({ isEmpty: () => false }))
    },
    shell: {
      openExternal: vi.fn(async () => {})
    },
    dialog: {
      showErrorBox: vi.fn()
    },
    screen: {
      getAllDisplays: vi.fn(() => displays)
    },
    Menu: {
      buildFromTemplate: vi.fn((template: unknown[]) => ({ template }))
    },
    globalShortcut: {
      register: vi.fn(() => true),
      unregister: vi.fn(),
      unregisterAll: vi.fn()
    },
    Tray: vi.fn(),
    BrowserWindow: vi.fn(function MockBrowserWindow(options: Record<string, unknown>) {
      return createWindowInstance(options);
    })
  };
});

vi.mock('electron', () => ({
  app: electronMock.app,
  contextBridge: electronMock.contextBridge,
  ipcMain: electronMock.ipcMain,
  ipcRenderer: electronMock.ipcRenderer,
  nativeTheme: electronMock.nativeTheme,
  nativeImage: electronMock.nativeImage,
  shell: electronMock.shell,
  dialog: electronMock.dialog,
  screen: electronMock.screen,
  Menu: electronMock.Menu,
  globalShortcut: electronMock.globalShortcut,
  Tray: electronMock.Tray,
  BrowserWindow: electronMock.BrowserWindow
}));

import {
  clampBoundsToVisibleDisplay,
  computeMinHeightForFontSize,
  DesktopLyricsController
} from '@main/window/desktop-lyrics-window';
import { registerIpcHandlers } from '@main/ipc/register-handlers';
import { StateStore } from '@main/storage/state-store';

function makeSamplePayload(overrides?: Partial<DesktopLyricsPayload>): DesktopLyricsPayload {
  return {
    trackTitle: '晴天',
    artist: '周杰伦',
    isPlaying: true,
    currentLine: '故事的小黄花',
    nextLine: '从出生那年就飘着',
    translation: 'The little yellow flower of the story',
    words: [
      { startMs: 1000, durationMs: 300, text: '故' },
      { startMs: 1300, durationMs: 300, text: '事' }
    ],
    lineStartMs: 1000,
    lineEndMs: 3500,
    currentTimeMs: 1200,
    updatedAt: 1_700_000_000_000,
    locked: false,
    fontSize: 28,
    opacity: 0.95,
    theme: 'dark',
    ...overrides
  };
}

describe('clampBoundsToVisibleDisplay', () => {
  const primaryOnly = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
  const dualDisplays = [
    { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } }
  ];

  it('returns primary bottom-centered 560x86 bounds when undefined', () => {
    const res = clampBoundsToVisibleDisplay(undefined, primaryOnly);
    expect(res.width).toBe(560);
    expect(res.height).toBe(86);
    expect(res.x).toBe(Math.round((1920 - 560) / 2));
    expect(res.y).toBeGreaterThan(850);
    expect(res.y + res.height).toBeLessThanOrEqual(1040);
  });

  it('preserves valid coordinates on primary or connected secondary display', () => {
    const onPrimary = clampBoundsToVisibleDisplay(
      { x: 320, y: 600, width: 640, height: 96 },
      primaryOnly
    );
    expect(onPrimary).toEqual({ x: 320, y: 600, width: 640, height: 96 });

    const onSecondary = clampBoundsToVisibleDisplay(
      { x: 2200, y: 700, width: 560, height: 86 },
      dualDisplays
    );
    expect(onSecondary).toEqual({ x: 2200, y: 700, width: 560, height: 86 });
  });

  it('pulls disconnected secondary display off-screen bounds back to primary bottom-center', () => {
    const recovered = clampBoundsToVisibleDisplay(
      { x: 2400, y: 700, width: 560, height: 86 },
      primaryOnly
    );
    expect(recovered.x).toBe(Math.round((1920 - 560) / 2));
    expect(recovered.y).toBeGreaterThan(850);
    expect(recovered.y + recovered.height).toBeLessThanOrEqual(1040);
    expect(recovered.width).toBe(560);
    expect(recovered.height).toBe(86);
  });

  it('clamps undersized dimensions to at least 280x58', () => {
    const clamped = clampBoundsToVisibleDisplay(
      { x: 200, y: 200, width: 180, height: 40 },
      primaryOnly
    );
    expect(clamped.width).toBe(280);
    expect(clamped.height).toBe(58);
    expect(clamped.x).toBe(200);
    expect(clamped.y).toBe(200);
  });
});

describe('DesktopLyricsController', () => {
  beforeEach(() => {
    electronMock.reset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.ELECTRON_RENDERER_URL;
  });

  it('creates hardened transparent frameless always-on-top window and loads #/desktop-lyrics', () => {
    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173';
    const controller = new DesktopLyricsController();
    controller.open(undefined, false);

    expect(electronMock.BrowserWindow).toHaveBeenCalledTimes(1);
    const win = electronMock.createdWindows[0];
    expect(win.options.transparent).toBe(true);
    expect(win.options.frame).toBe(false);
    expect(win.options.alwaysOnTop).toBe(true);
    expect(win.options.skipTaskbar).toBe(true);
    expect(win.options.hasShadow).toBe(false);
    expect(win.options.resizable).toBe(true);
    expect(win.options.focusable).toBe(false);
    expect(win.options.minWidth).toBe(280);
    expect(win.options.minHeight).toBe(58);
    expect(win.options.backgroundColor).toBe('#00000000');

    // 未锁定态展示也必须使用 showInactive，避免抢占主窗口焦点导致 Windows DWM 材质（Acrylic/Mica/Tabbed）失活
    win.emitWin('ready-to-show');
    expect(win.showInactive).toHaveBeenCalledTimes(1);
    expect(win.show).not.toHaveBeenCalled();

    const wp = win.options.webPreferences as Record<string, unknown>;
    expect(wp.sandbox).toBe(true);
    expect(wp.contextIsolation).toBe(true);
    expect(wp.nodeIntegration).toBe(false);
    expect(wp.webSecurity).toBe(true);

    expect(win.loadURL).toHaveBeenCalledWith('http://localhost:5173#/desktop-lyrics');
    expect(win.windowOpenHandler?.({ url: 'https://evil.example' })).toEqual({ action: 'deny' });

    // 拦截非应用源导航与重定向
    const navPrevent = vi.fn();
    win.emitWc('will-navigate', { preventDefault: navPrevent }, 'https://evil.example/phish');
    expect(navPrevent).toHaveBeenCalledTimes(1);

    const redirPrevent = vi.fn();
    win.emitWc('will-redirect', { preventDefault: redirPrevent }, 'https://evil.example/redir');
    expect(redirPrevent).toHaveBeenCalledTimes(1);
  });

  it('loads index.html with hash in production mode when ELECTRON_RENDERER_URL is absent', () => {
    delete process.env.ELECTRON_RENDERER_URL;
    const controller = new DesktopLyricsController();
    controller.open();
    const win = electronMock.createdWindows[0];
    expect(win.loadFile).toHaveBeenCalledWith(expect.stringContaining('index.html'), {
      hash: '/desktop-lyrics'
    });
  });

  it('Item 03: ignores ELECTRON_RENDERER_URL when packaged and scopes preload window role', () => {
    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173';
    electronMock.app.isPackaged = true;
    try {
      const controller = new DesktopLyricsController();
      controller.open();
      const win = electronMock.createdWindows[0];
      expect(win.loadURL).not.toHaveBeenCalled();
      expect(win.loadFile).toHaveBeenCalledWith(expect.stringContaining('index.html'), {
        hash: '/desktop-lyrics'
      });
      const wp = win.options.webPreferences as { additionalArguments?: string[] };
      expect(wp.additionalArguments).toContain('--qianli-window=desktop-lyrics');
    } finally {
      electronMock.app.isPackaged = false;
    }
  });

  it('applies click-through lock with forward:true and syncs state', () => {
    const onLockedChanged = vi.fn();
    const controller = new DesktopLyricsController({ onLockedChanged });
    controller.open(undefined, false);
    const win = electronMock.createdWindows[0];

    controller.setLocked(true);
    expect(controller.isLocked()).toBe(true);
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
    expect(win.setFocusable).toHaveBeenLastCalledWith(false);
    expect(onLockedChanged).toHaveBeenLastCalledWith(true);

    controller.setLocked(false);
    expect(controller.isLocked()).toBe(false);
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    expect(win.setFocusable).toHaveBeenLastCalledWith(false);
    expect(onLockedChanged).toHaveBeenLastCalledWith(false);
  });

  it('caches pushed state and replays it after did-finish-load', () => {
    const controller = new DesktopLyricsController();
    const payload = makeSamplePayload({ currentLine: '窗外的麻雀' });
    // 在窗口打开前推送状态也应缓存
    controller.pushState(payload);

    controller.open(undefined, true);
    const win = electronMock.createdWindows[0];
    expect(win.webContents.send).not.toHaveBeenCalled();

    win.emitWc('did-finish-load');
    expect(win.webContents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, {
      ...payload,
      locked: true
    });

    // 重载完成后再次自动回放最新状态
    const updated = makeSamplePayload({ currentLine: '在电线杆上多嘴' });
    controller.pushState(updated);
    win.webContents.send.mockClear();
    win.emitWc('did-finish-load');
    expect(win.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, {
      ...updated,
      locked: true
    });
  });

  it('debounces moved/resized bounds persistence by 300ms and destroys cleanly on quit', () => {
    const onBoundsChanged = vi.fn();
    const onOpenChanged = vi.fn();
    const controller = new DesktopLyricsController({ onBoundsChanged, onOpenChanged });
    controller.open();
    const win = electronMock.createdWindows[0];

    win.bounds = { x: 400, y: 780, width: 760, height: 120 };
    win.emitWin('moved');
    win.bounds = { x: 420, y: 800, width: 760, height: 120 };
    win.emitWin('resized');
    expect(onBoundsChanged).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    expect(onBoundsChanged).toHaveBeenCalledTimes(1);
    expect(onBoundsChanged).toHaveBeenCalledWith({ x: 420, y: 800, width: 760, height: 120 });

    // destroy() 用于主进程退出清理，强制销毁窗口且不误发 onOpenChanged(false)
    onOpenChanged.mockClear();
    controller.destroy();
    expect(win.destroy).toHaveBeenCalledTimes(1);
    expect(controller.isOpen()).toBe(false);
    expect(controller.getWindow()).toBeNull();
    expect(onOpenChanged).not.toHaveBeenCalled();
  });

  it('跨上下双屏慢拖累计被限位的位移，重新按下从实际窗口位置起步', () => {
    const controller = new DesktopLyricsController({ getDisplays: () => [
      { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { workArea: { x: 0, y: 1080, width: 1280, height: 720 } }
    ] });
    controller.open({ x: 120, y: 900, width: 560, height: 86 }, false);
    const win = electronMock.createdWindows[0];
    for (let i = 0; i < 60; i++) controller.moveBy(0, 5);
    expect(win.bounds.y).toBe(1200);
    for (let i = 0; i < 60; i++) controller.moveBy(0, -5);
    expect(win.bounds.y).toBe(900);
    controller.moveBy(0, 120);
    expect(win.bounds.y).toBe(1000);
    controller.beginDrag();
    controller.moveBy(0, -5);
    expect(win.bounds.y).toBe(995);
  });

  it.each(['s', 'nw'] as const)('48px 双行歌词限制 %s 缩放下限，固定对边', (edge) => {
    const controller = new DesktopLyricsController();
    controller.open({ x: 500, y: 400, width: 560, height: 150 }, false);
    controller.pushState(makeSamplePayload({ fontSize: 48 }));
    controller.resizeBy(edge, 0, edge === 's' ? -100 : 100);
    controller.pushState(makeSamplePayload({ fontSize: 48 }));
    expect(electronMock.createdWindows[0].bounds).toMatchObject({
      height: 116, y: edge === 's' ? 400 : 434
    });
  });

  it('副屏下方空区不可停留，关闭时立即提交位置', () => {
    const onBoundsChanged = vi.fn();
    const controller = new DesktopLyricsController({ onBoundsChanged, getDisplays: () => [
      { workArea: { x: 0, y: 0, width: 1920, height: 1080 } },
      { workArea: { x: 1920, y: 0, width: 1280, height: 720 } }
    ] });
    controller.open({ x: 2000, y: 600, width: 560, height: 86 }, false);
    controller.moveBy(0, 200);
    controller.close();
    expect(onBoundsChanged.mock.calls[0]?.[0].y).toBeLessThanOrEqual(680);
  });

  it('moves unlocked window via moveBy with display clamping, persists bounds, and ignores locked/non-finite deltas', () => {
    const onBoundsChanged = vi.fn();
    const controller = new DesktopLyricsController({ onBoundsChanged });
    controller.open({ x: 500, y: 400, width: 720, height: 116 }, false);
    const win = electronMock.createdWindows[0];

    controller.moveBy(40, -25);
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 540, y: 375, width: 720, height: 116 });
    expect(onBoundsChanged).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    expect(onBoundsChanged).toHaveBeenCalledWith({ x: 540, y: 375, width: 720, height: 116 });

    // 非有限数值与锁定态均被忽略
    win.setBounds.mockClear();
    controller.moveBy(Number.NaN, 10);
    controller.moveBy(10, Number.POSITIVE_INFINITY);
    expect(win.setBounds).not.toHaveBeenCalled();

    controller.setLocked(true);
    controller.moveBy(20, 20);
    expect(win.setBounds).not.toHaveBeenCalled();

    // 解锁后极端拖出边界时仍至少保留可抓回区域
    controller.setLocked(false);
    controller.moveBy(5000, 5000);
    const clampedBounds = win.setBounds.mock.calls.at(-1)?.[0] as DesktopLyricsBounds;
    expect(clampedBounds.x).toBeLessThanOrEqual(1920 - 80);
    expect(clampedBounds.y).toBeLessThanOrEqual(1040 - 40);
    expect(clampedBounds.width).toBe(720);
    expect(clampedBounds.height).toBe(116);
  });

  it('resizes unlocked window across edges/corners with anchored opposite edge, display clamping, and debounce', () => {
    const onBoundsChanged = vi.fn();
    const controller = new DesktopLyricsController({ onBoundsChanged });
    controller.open({ x: 500, y: 400, width: 720, height: 116 }, false);
    const win = electronMock.createdWindows[0];

    // 右下角拉大：左上角保持不动
    controller.resizeBy('se', 80, 44);
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 500, y: 400, width: 800, height: 160 });
    expect(onBoundsChanged).not.toHaveBeenCalled();

    // 左上角收缩到小于最小尺寸：锚定右下角 (1300, 560) 不漂移，尺寸钳制在 280×58
    controller.resizeBy('nw', 700, 300);
    expect(win.setBounds).toHaveBeenLastCalledWith({
      x: 1300 - 280,
      y: 560 - 58,
      width: 280,
      height: 58
    });

    // 锁定态或非有限数值均忽略
    win.setBounds.mockClear();
    controller.resizeBy('e', Number.NaN, 0);
    controller.setLocked(true);
    controller.resizeBy('e', 50, 0);
    expect(win.setBounds).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    expect(onBoundsChanged).toHaveBeenCalledTimes(1);
    expect(onBoundsChanged).toHaveBeenLastCalledWith({
      x: 1300 - 280,
      y: 560 - 58,
      width: 280,
      height: 58
    });
  });

  it('auto-expands height when fontSize grows near screen bottom without shrinking larger windows, and resets bounds cleanly', () => {
    const onBoundsChanged = vi.fn();
    const controller = new DesktopLyricsController({ onBoundsChanged });
    // 贴近 1040 底部、高度 76 的窗口
    controller.open({ x: 500, y: 960, width: 560, height: 76 }, false);
    const win = electronMock.createdWindows[0];
    win.emitWc('did-finish-load');

    const neededAt48 = computeMinHeightForFontSize(48);
    expect(neededAt48).toBeGreaterThan(86);
    expect(neededAt48).toBeLessThanOrEqual(180);

    controller.pushState(makeSamplePayload({ fontSize: 28 }));
    controller.setFontSize(48);

    const expanded = win.setBounds.mock.calls.at(-1)?.[0] as DesktopLyricsBounds;
    expect(expanded.height).toBe(neededAt48);
    expect(expanded.y + expanded.height).toBeLessThanOrEqual(1040);

    // 缩小字号绝不主动缩小窗口
    win.setBounds.mockClear();
    controller.setFontSize(22);
    expect(win.setBounds).not.toHaveBeenCalled();

    // resetBounds 立即回到底部居中 560×86 并同步回调
    const resetRes = controller.resetBounds();
    expect(resetRes.width).toBe(560);
    expect(resetRes.height).toBe(86);
    expect(resetRes.x).toBe(Math.round((1920 - 560) / 2));
    expect(onBoundsChanged).toHaveBeenLastCalledWith(resetRes);
  });

  it('prevents Windows fractional-DPI getBounds inflation drift across repeated moveBy and shrink resizeBy calls', () => {
    const onBoundsChanged = vi.fn();
    const controller = new DesktopLyricsController({ onBoundsChanged });
    controller.open({ x: 300, y: 400, width: 720, height: 116 }, false);
    const win = electronMock.createdWindows[0];

    expect(win.options.maximizable).toBe(false);
    expect(win.options.minimizable).toBe(false);
    expect(win.options.fullscreenable).toBe(false);

    // 模拟 Windows 非整数倍 DPI（如 105%/125%/150%）：每次 setBounds 后 getBounds 膨胀 +2px 并回发 moved/resized
    win.setBounds.mockImplementation((next: DesktopLyricsBounds) => {
      win.bounds = {
        x: next.x,
        y: next.y,
        width: next.width + 2,
        height: next.height + 2
      };
      win.emitWin('moved');
      win.emitWin('resized');
    });

    // 连续拖拽移动 10 帧：尺寸绝不能随移动逐帧膨胀
    for (let i = 0; i < 10; i++) {
      controller.moveBy(3, 2);
    }
    expect(win.setBounds).toHaveBeenLastCalledWith({
      x: 330,
      y: 420,
      width: 720,
      height: 116
    });

    // 连续缩小 10 帧（每帧 -2px）：绝不能被 +2px 抵消卡死，必须精准缩到 700×96
    for (let i = 0; i < 10; i++) {
      controller.resizeBy('se', -2, -2);
    }
    expect(win.setBounds).toHaveBeenLastCalledWith({
      x: 330,
      y: 420,
      width: 700,
      height: 96
    });

    // 左上角收缩 3 帧（每帧 +10, +4）：锚定右下角 (1030, 516) 不漂移
    for (let i = 0; i < 3; i++) {
      controller.resizeBy('nw', 10, 4);
    }
    expect(win.setBounds).toHaveBeenLastCalledWith({
      x: 360,
      y: 432,
      width: 670,
      height: 84
    });

    // 300ms 防抖落盘应保存无膨胀的逻辑尺寸而非 getBounds() 膨胀值
    vi.advanceTimersByTime(300);
    expect(onBoundsChanged).toHaveBeenLastCalledWith({
      x: 360,
      y: 432,
      width: 670,
      height: 84
    });
  });

  it('recovers bloated legacy full/half-screen bounds back to compact 560x86 bottom-center on open', () => {
    const recovered = clampBoundsToVisibleDisplay(
      { x: 0, y: 200, width: 1829, height: 480 },
      [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }]
    );
    expect(recovered.width).toBe(560);
    expect(recovered.height).toBe(86);
    expect(recovered.x).toBe(Math.round((1920 - 560) / 2));
  });
});

describe('Preload Desktop Lyrics State Buffer & Drag Bridge', () => {
  it('buffers EVENT_DESKTOP_LYRICS_STATE arriving before subscription and replays immediately on subscribe', async () => {
    electronMock.reset();
    const argv = process.argv;
    try {
      process.argv = [...argv, '--qianli-cover-port=45678'];
      await import('../../src/preload/index');
    } finally {
      process.argv = argv;
    }
    expect(electronMock.exposedWorld.qianliAPI).toMatchObject({ localCoverPort: 45678 });
    const api = electronMock.exposedWorld.qianliAPI as {
      onDesktopLyricsState?: (cb: (payload: DesktopLyricsPayload) => void) => () => void;
      moveDesktopLyricsBy?: (dx: number, dy: number) => void;
      resizeDesktopLyricsBy?: (edge: string, dx: number, dy: number) => void;
      resetDesktopLyricsBounds?: () => Promise<unknown>;
    };
    expect(api?.onDesktopLyricsState).toBeTypeOf('function');
    expect(api?.moveDesktopLyricsBy).toBeTypeOf('function');
    expect(api?.resizeDesktopLyricsBy).toBeTypeOf('function');
    expect(api?.resetDesktopLyricsBounds).toBeTypeOf('function');

    // 模拟 did-finish-load 早于动态 import() 与 React useEffect：事件先到达
    const earlyPayload = makeSamplePayload({
      currentLine: '暂停态首帧缓存句',
      isPlaying: false,
      fontSize: 34
    });
    electronMock.emitRendererIpc(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, earlyPayload);

    // 稍后组件挂载并注册订阅，应立即同步收到缓存的最新状态
    const cb1 = vi.fn();
    const unsub1 = api.onDesktopLyricsState!(cb1);
    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb1).toHaveBeenCalledWith(earlyPayload);

    // 后续推送仍正常投递
    const nextPayload = makeSamplePayload({ currentLine: '下一句实时推送' });
    electronMock.emitRendererIpc(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, nextPayload);
    expect(cb1).toHaveBeenCalledTimes(2);
    expect(cb1).toHaveBeenLastCalledWith(nextPayload);

    // 取消订阅仅移除该回调，不影响预加载常驻缓冲；新订阅者仍可立即拿到最新状态
    unsub1();
    const afterUnsubPayload = makeSamplePayload({ currentLine: '取消订阅后的最新状态' });
    electronMock.emitRendererIpc(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, afterUnsubPayload);
    expect(cb1).toHaveBeenCalledTimes(2);

    const cb2 = vi.fn();
    const unsub2 = api.onDesktopLyricsState!(cb2);
    expect(cb2).toHaveBeenCalledTimes(1);
    expect(cb2).toHaveBeenCalledWith(afterUnsubPayload);
    unsub2();

    // moveDesktopLyricsBy 与 resizeDesktopLyricsBy 透传对应通道
    api.moveDesktopLyricsBy!(12, -8);
    expect(electronMock.ipcRenderer.send).toHaveBeenCalledWith(
      IPC_CHANNELS.DESKTOP_LYRICS_MOVE_BY,
      12,
      -8
    );

    api.resizeDesktopLyricsBy!('se', 24, 10);
    expect(electronMock.ipcRenderer.send).toHaveBeenCalledWith(
      IPC_CHANNELS.DESKTOP_LYRICS_RESIZE_BY,
      'se',
      24,
      10
    );

    void api.resetDesktopLyricsBounds!();
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      IPC_CHANNELS.DESKTOP_LYRICS_RESET_BOUNDS
    );
  });
});

describe('Desktop Lyrics IPC Authorization Boundary', () => {
  let tmpDir: string;

  beforeEach(() => {
    electronMock.reset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-dlyrics-ipc-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('allows desktop lyrics window ONLY on DESKTOP_LYRICS_COMMAND and rejects privileged channels', async () => {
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

    const logoutMock = vi.fn(async () => ({ provider: 'netease', loggedIn: false }));
    const onDesktopLyricsSetOpen = vi.fn((open: boolean) => open);
    const onDesktopLyricsSetLocked = vi.fn((locked: boolean) => locked);
    const onDesktopLyricsPushState = vi.fn();
    const onDesktopLyricsCommand = vi.fn();
    const onDesktopLyricsMoveBy = vi.fn();
    const onDesktopLyricsResizeBy = vi.fn();
    const onDesktopLyricsResetBounds = vi.fn(() => ({ x: 600, y: 876, width: 720, height: 116 }));

    const stateStore = new StateStore(tmpDir);
    registerIpcHandlers({
      getWindow: () => mainWindow as unknown as Electron.BrowserWindow,
      getDesktopLyricsWindow: () => lyricsWindow as unknown as Electron.BrowserWindow,
      registry: {
        get: vi.fn(() => ({ logout: logoutMock }))
      } as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore,
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/'),
      onDesktopLyricsSetOpen,
      onDesktopLyricsSetLocked,
      onDesktopLyricsPushState,
      onDesktopLyricsCommand,
      onDesktopLyricsMoveBy,
      onDesktopLyricsResizeBy,
      onDesktopLyricsResetBounds
    });

    const mainEvent = {
      sender: mainWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html' }
    };
    const lyricsEvent = {
      sender: lyricsWebContents,
      senderFrame: { url: 'http://localhost:5173/index.html#/desktop-lyrics' }
    };
    const untrustedLyricsEvent = {
      sender: lyricsWebContents,
      senderFrame: { url: 'https://evil.example/' }
    };

    // 1. 桌面歌词窗尝试调用主进程特权通道 AUTH_LOGOUT 与 STATE_SAVE 必须被拒绝
    const logoutHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.AUTH_LOGOUT)!;
    const logoutRes = (await logoutHandler(lyricsEvent, 'netease')) as { ok: boolean };
    expect(logoutRes.ok).toBe(false);
    expect(logoutMock).not.toHaveBeenCalled();

    const saveStateHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.STATE_SAVE)!;
    const saveRes = (await saveStateHandler(lyricsEvent, {
      queue: [],
      currentIndex: -1,
      playMode: 'list',
      volume: 0.5,
      theme: 'dark'
    })) as { ok: boolean };
    expect(saveRes.ok).toBe(false);
    expect(stateStore.load()).toBeNull();

    // 桌面歌词窗也不能调用主窗专用的 DESKTOP_LYRICS_SET_OPEN / PUSH_STATE
    const setOpenHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.DESKTOP_LYRICS_SET_OPEN)!;
    expect(((await setOpenHandler(lyricsEvent, true)) as { ok: boolean }).ok).toBe(false);
    expect(onDesktopLyricsSetOpen).not.toHaveBeenCalled();

    const pushStateListener = electronMock.onListeners.get(IPC_CHANNELS.DESKTOP_LYRICS_PUSH_STATE)!;
    pushStateListener(lyricsEvent, makeSamplePayload());
    expect(onDesktopLyricsPushState).not.toHaveBeenCalled();

    // 2. 主窗口可以正常调用 DESKTOP_LYRICS_SET_OPEN / SET_LOCKED / PUSH_STATE
    const setLockedHandler = electronMock.invokeHandlers.get(IPC_CHANNELS.DESKTOP_LYRICS_SET_LOCKED)!;
    expect(await setOpenHandler(mainEvent, true)).toEqual({ ok: true, data: true });
    expect(onDesktopLyricsSetOpen).toHaveBeenCalledWith(true);
    expect(await setLockedHandler(mainEvent, true)).toEqual({ ok: true, data: true });
    expect(onDesktopLyricsSetLocked).toHaveBeenCalledWith(true);

    // 非法参数被拦截
    expect(((await setOpenHandler(mainEvent, 'yes')) as { ok: boolean }).ok).toBe(false);
    expect(((await setLockedHandler(mainEvent, 1)) as { ok: boolean }).ok).toBe(false);

    pushStateListener(mainEvent, makeSamplePayload());
    expect(onDesktopLyricsPushState).toHaveBeenCalledTimes(1);

    // 3. 桌面歌词窗可以调用 DESKTOP_LYRICS_COMMAND 受限通道
    const cmdListener = electronMock.onListeners.get(IPC_CHANNELS.DESKTOP_LYRICS_COMMAND)!;
    expect(cmdListener).toBeTypeOf('function');

    // 非法来源或非法命令均被忽略
    cmdListener(untrustedLyricsEvent, 'play-pause');
    cmdListener(lyricsEvent, 'delete-all');
    expect(mainWebContents.send).not.toHaveBeenCalled();
    expect(onDesktopLyricsCommand).not.toHaveBeenCalled();

    // 合法播控命令转发给主窗口 EVENT_MEDIA_ACTION，窗口控制命令透传回调
    cmdListener(lyricsEvent, 'play-pause');
    expect(mainWebContents.send).toHaveBeenLastCalledWith(
      IPC_CHANNELS.EVENT_MEDIA_ACTION,
      'play-pause'
    );
    cmdListener(lyricsEvent, 'next');
    expect(mainWebContents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.EVENT_MEDIA_ACTION, 'next');
    cmdListener(lyricsEvent, 'prev');
    expect(mainWebContents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.EVENT_MEDIA_ACTION, 'prev');

    cmdListener(lyricsEvent, 'toggle-lock');
    expect(onDesktopLyricsCommand).toHaveBeenCalledWith('toggle-lock');
    cmdListener(lyricsEvent, 'close');
    expect(onDesktopLyricsCommand).toHaveBeenCalledWith('close');
    cmdListener(lyricsEvent, 'font-up');
    expect(onDesktopLyricsCommand).toHaveBeenCalledWith('font-up');
    cmdListener(lyricsEvent, 'font-down');
    expect(onDesktopLyricsCommand).toHaveBeenCalledWith('font-down');
    cmdListener(lyricsEvent, 'drag-start');
    expect(onDesktopLyricsCommand).toHaveBeenCalledWith('drag-start');

    // 4. DESKTOP_LYRICS_MOVE_BY 仅放行桌面歌词窗，拒绝主窗/非法来源与 NaN/Infinity
    const moveListener = electronMock.onListeners.get(IPC_CHANNELS.DESKTOP_LYRICS_MOVE_BY)!;
    expect(moveListener).toBeTypeOf('function');

    moveListener(mainEvent, 10, 10);
    moveListener(untrustedLyricsEvent, 10, 10);
    moveListener(lyricsEvent, Number.NaN, 10);
    moveListener(lyricsEvent, 10, Number.POSITIVE_INFINITY);
    moveListener(lyricsEvent, Number.NEGATIVE_INFINITY, 0);
    moveListener(lyricsEvent, '10', 5);
    expect(onDesktopLyricsMoveBy).not.toHaveBeenCalled();

    moveListener(lyricsEvent, 18.4, -12.6);
    expect(onDesktopLyricsMoveBy).toHaveBeenLastCalledWith(18, -13);

    // 极端大位移钳制到安全上限 [-2000, 2000]
    moveListener(lyricsEvent, 99999, -99999);
    expect(onDesktopLyricsMoveBy).toHaveBeenLastCalledWith(2000, -2000);

    // 5. DESKTOP_LYRICS_RESIZE_BY 仅放行桌面歌词窗 + 合法 8 方向，拒绝主窗/非法方向/NaN
    const resizeListener = electronMock.onListeners.get(IPC_CHANNELS.DESKTOP_LYRICS_RESIZE_BY)!;
    expect(resizeListener).toBeTypeOf('function');

    resizeListener(mainEvent, 'se', 10, 10);
    resizeListener(untrustedLyricsEvent, 'se', 10, 10);
    resizeListener(lyricsEvent, 'center', 10, 10);
    resizeListener(lyricsEvent, 'nw', Number.NaN, 10);
    expect(onDesktopLyricsResizeBy).not.toHaveBeenCalled();

    resizeListener(lyricsEvent, 'nw', -24.4, 15.6);
    expect(onDesktopLyricsResizeBy).toHaveBeenLastCalledWith('nw', -24, 16);

    // 6. DESKTOP_LYRICS_RESET_BOUNDS 仅允许主窗口调用
    const resetBoundsHandler = electronMock.invokeHandlers.get(
      IPC_CHANNELS.DESKTOP_LYRICS_RESET_BOUNDS
    )!;
    expect(((await resetBoundsHandler(lyricsEvent)) as { ok: boolean }).ok).toBe(false);
    expect(onDesktopLyricsResetBounds).not.toHaveBeenCalled();

    expect(await resetBoundsHandler(mainEvent)).toEqual({
      ok: true,
      data: { x: 600, y: 876, width: 720, height: 116 }
    });
    expect(onDesktopLyricsResetBounds).toHaveBeenCalledTimes(1);
  });
});
