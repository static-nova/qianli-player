import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc-channels';

type EventHandler = (...args: unknown[]) => void;

interface MockTrayWin {
  options: Record<string, unknown>;
  destroyed: boolean;
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number };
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
  hide: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setAlwaysOnTop: ReturnType<typeof vi.fn>;
  setBounds: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  loadFile: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
  emitWin(event: string, ...args: unknown[]): void;
  emitWc(event: string, ...args: unknown[]): void;
}

const electronMock = vi.hoisted(() => {
  const createdWindows: MockTrayWin[] = [];
  const invokeHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const syncListeners = new Map<string, (...args: unknown[]) => unknown>();

  function createWindow(options: Record<string, unknown>): MockTrayWin {
    const winEvents = new Map<string, EventHandler[]>();
    const wcEvents = new Map<string, EventHandler[]>();
    const add = (map: Map<string, EventHandler[]>, evt: string, fn: EventHandler) => {
      const list = map.get(evt) ?? [];
      list.push(fn);
      map.set(evt, list);
    };
    const emit = (map: Map<string, EventHandler[]>, evt: string, ...args: unknown[]) => {
      for (const fn of [...(map.get(evt) ?? [])]) fn(...args);
    };

    const inst: MockTrayWin = {
      options,
      destroyed: false,
      visible: Boolean(options.show),
      bounds: {
        x: 0,
        y: 0,
        width: Number(options.width ?? 320),
        height: Number(options.height ?? 266)
      },
      winEvents,
      wcEvents,
      windowOpenHandler: null,
      webContents: {
        send: vi.fn(),
        on: vi.fn((evt: string, fn: EventHandler) => add(wcEvents, evt, fn)),
        once: vi.fn((evt: string, fn: EventHandler) => add(wcEvents, evt, fn)),
        isDestroyed: () => inst.destroyed,
        setWindowOpenHandler: vi.fn((fn: (details: { url: string }) => { action: string }) => {
          inst.windowOpenHandler = fn;
        })
      },
      isDestroyed: () => inst.destroyed,
      isVisible: () => inst.visible,
      show: vi.fn(() => {
        inst.visible = true;
      }),
      hide: vi.fn(() => {
        inst.visible = false;
      }),
      focus: vi.fn(),
      destroy: vi.fn(() => {
        inst.destroyed = true;
        inst.visible = false;
        emit(winEvents, 'closed');
      }),
      setAlwaysOnTop: vi.fn(),
      setBounds: vi.fn((b: { x: number; y: number; width: number; height: number }) => {
        inst.bounds = { ...b };
      }),
      loadURL: vi.fn(() => Promise.resolve()),
      loadFile: vi.fn(() => Promise.resolve()),
      on: vi.fn((evt: string, fn: EventHandler) => add(winEvents, evt, fn)),
      once: vi.fn((evt: string, fn: EventHandler) => add(winEvents, evt, fn)),
      emitWin(event, ...args) {
        emit(winEvents, event, ...args);
      },
      emitWc(event, ...args) {
        emit(wcEvents, event, ...args);
      }
    };
    createdWindows.push(inst);
    return inst;
  }

  return {
    createdWindows,
    createWindow,
    invokeHandlers,
    syncListeners,
    BrowserWindow: vi.fn(function MockBW(options: Record<string, unknown>) {
      return createWindow(options);
    }),
    Tray: vi.fn(),
    Menu: {
      buildFromTemplate: vi.fn((tpl: unknown) => ({ tpl }))
    },
    screen: {
      getAllDisplays: vi.fn(() => [
        {
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
          workArea: { x: 0, y: 0, width: 1920, height: 1040 }
        }
      ]),
      getPrimaryDisplay: vi.fn(() => ({
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 }
      })),
      getCursorScreenPoint: vi.fn(() => ({ x: 1820, y: 1060 }))
    },
    ipcMain: {
      handle: vi.fn((ch: string, fn: (...args: unknown[]) => unknown) => invokeHandlers.set(ch, fn)),
      on: vi.fn((ch: string, fn: (...args: unknown[]) => unknown) => syncListeners.set(ch, fn))
    },
    nativeImage: {
      createFromPath: vi.fn(() => ({ isEmpty: () => false })),
      createFromDataURL: vi.fn(() => ({ isEmpty: () => false }))
    },
    app: {
      quit: vi.fn(),
      isPackaged: false,
      getPath: vi.fn(() => 'C:\\tmp'),
      getAppPath: vi.fn(() => process.cwd())
    }
  };
});

vi.mock('electron', () => ({
  app: electronMock.app,
  BrowserWindow: electronMock.BrowserWindow,
  Tray: electronMock.Tray,
  Menu: electronMock.Menu,
  screen: electronMock.screen,
  ipcMain: electronMock.ipcMain,
  nativeImage: electronMock.nativeImage,
  nativeTheme: { themeSource: 'dark', shouldUseDarkColors: true },
  globalShortcut: { register: vi.fn(), unregister: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() }
}));

import {
  computeTrayPopupBounds,
  TRAY_MENU_SHADOW_INSET,
  TRAY_MENU_WINDOW_HEIGHT,
  TRAY_MENU_WINDOW_WIDTH,
  TrayMenuController
} from '@main/window/tray-menu-window';
import { setupTrayAndShortcuts, updateTrayState } from '@main/window/tray-and-shortcuts';
import {
  assertDesktopLyricsPayload,
  assertTrayMenuCommand,
  assertTrayPlaybackState,
  registerIpcHandlers
} from '@main/ipc/register-handlers';

describe('computeTrayPopupBounds', () => {
  const primaryDisplay = {
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 }
  };

  it('anchors above bottom taskbar and clamps within right edge of workArea', () => {
    const bounds = computeTrayPopupBounds(
      { trayBounds: { x: 1850, y: 1044, width: 24, height: 32 } },
      [primaryDisplay]
    );
    expect(bounds).toMatchObject({ width: 86, height: 72 });
    expect(bounds.width).toBe(TRAY_MENU_WINDOW_WIDTH);
    expect(bounds.height).toBe(TRAY_MENU_WINDOW_HEIGHT);
    // 可视卡片右边缘不超出工作区且留有安全边距
    expect(bounds.x + bounds.width - TRAY_MENU_SHADOW_INSET).toBeLessThanOrEqual(1910);
    // 可视卡片底边缘位于任务栏上方且保留 10px 间距
    expect(bounds.y + bounds.height - TRAY_MENU_SHADOW_INSET).toBeLessThanOrEqual(1030);
  });

  it('keeps the same menu origin across clicks on the overflow icon', () => {
    const trayBounds = { x: 1720, y: 860, width: 40, height: 40 };
    for (const cursorPoint of [null, { x: 1722, y: 862 }, { x: 1758, y: 898 }]) {
      expect(computeTrayPopupBounds({ trayBounds, cursorPoint }, [primaryDisplay]))
        .toMatchObject({ x: 1742, y: 872 });
    }
  });

  it('uses the overflow click when Windows reports stale taskbar bounds', () => {
    const trayBounds = { x: 1700, y: 1044, width: 24, height: 32 };
    const cursorPoint = { x: 1740, y: 880 };
    expect(computeTrayPopupBounds({ trayBounds, cursorPoint }, [primaryDisplay]))
      .toMatchObject({ x: 1742, y: 872 });
  });

  it('keeps the overflow menu inside the bottom right corner', () => {
    const trayBounds = { x: 1880, y: 1000, width: 40, height: 40 };
    expect(computeTrayPopupBounds({ trayBounds }, [primaryDisplay]))
      .toMatchObject({ x: 1824, y: 958 });
  });

  it('anchors below top taskbar when taskbar is at top', () => {
    const topBarDisplay = {
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 40, width: 1920, height: 1040 }
    };
    const bounds = computeTrayPopupBounds(
      { trayBounds: { x: 1700, y: 4, width: 24, height: 32 } },
      [topBarDisplay]
    );
    expect(bounds.y + TRAY_MENU_SHADOW_INSET).toBeGreaterThanOrEqual(40);
  });

  it('selects secondary display when cursorPoint is on secondary monitor', () => {
    const secondary = {
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1920, y: 0, width: 1920, height: 1040 }
    };
    const bounds = computeTrayPopupBounds(
      { cursorPoint: { x: 3760, y: 1060 } },
      [primaryDisplay, secondary]
    );
    expect(bounds.x).toBeGreaterThanOrEqual(1920 - TRAY_MENU_SHADOW_INSET);
    expect(bounds.x + bounds.width - TRAY_MENU_SHADOW_INSET).toBeLessThanOrEqual(3840);
  });
});

describe('TrayMenuController', () => {
  beforeEach(() => {
    electronMock.createdWindows.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('从首次右键起只有旧矩形时，点击同一托盘格的两端保持稳定', () => {
    const controller = new TrayMenuController();
    const stale = { x: 1700, y: 1044, width: 24, height: 32 };
    controller.showAt(stale, { x: 1722, y: 862 });
    const win = electronMock.createdWindows[0];
    const first = win.bounds;
    controller.showAt(stale, { x: 1758, y: 898 });
    expect(win.bounds).toEqual(first);
  });

  it('图标位置缺失时同一格复用定位，移动到其他格后重新定位', () => {
    const controller = new TrayMenuController({ getDisplays: () => [{
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 }
    }] });
    controller.showAt({ x: 1720, y: 860, width: 40, height: 40 }, { x: 1722, y: 862 });
    const win = electronMock.createdWindows[0];
    controller.showAt(null, { x: 1758, y: 898 });
    expect(win.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ x: 1742, y: 872 }), false);
    controller.showAt(null, { x: 1780, y: 880 });
    expect(win.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ x: 1782 }), false);
  });

  it('主文档已加载但组件未挂载时不显示空窗，超时只回退一次', () => {
    vi.useFakeTimers();
    const fallback = vi.fn();
    const controller = new TrayMenuController({ onLoadFailure: fallback });
    controller.showAt();
    const win = electronMock.createdWindows[0];
    win.emitWc('did-finish-load');
    expect(win.visible).toBe(false);
    vi.advanceTimersByTime(10000);
    expect(controller.getWindow()).toBeNull();
    expect(fallback).toHaveBeenCalledOnce();
    win.emitWc('render-process-gone');
    expect(fallback).toHaveBeenCalledOnce();
  });

  it('预热进程退出时静默释放，下次右键重建，已展开时崩溃回退原生菜单', () => {
    const fallback = vi.fn();
    const controller = new TrayMenuController({ onLoadFailure: fallback });
    controller.prewarm();
    electronMock.createdWindows[0].emitWc('render-process-gone');
    expect(controller.getWindow()).toBeNull();
    expect(fallback).not.toHaveBeenCalled();
    controller.showAt();
    const win = electronMock.createdWindows[1];
    controller.markReady();
    expect(win.visible).toBe(true);
    win.emitWc('render-process-gone');
    expect(controller.getState().visible).toBe(false);
    expect(fallback).toHaveBeenCalledOnce();
  });

  it('托盘窗口加载失败时释放窗口并回退到原生菜单', async () => {
    const fallback = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    electronMock.BrowserWindow.mockImplementationOnce(function (options) {
      const win = electronMock.createWindow(options);
      win.loadURL.mockRejectedValueOnce(new Error('load failed'));
      return win;
    });
    try {
      const controller = new TrayMenuController({ rendererUrl: 'http://localhost:5173', onLoadFailure: fallback });
      controller.showAt();
      await Promise.resolve();
      expect(controller.getWindow()).toBeNull();
      expect(fallback).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });

  it('enforces sandbox security, prewarms hidden window, and pushes state on load and toggle', () => {
    const controller = new TrayMenuController({
      initialTheme: 'dark',
      rendererUrl: 'http://localhost:5173'
    });

    controller.prewarm();
    expect(electronMock.createdWindows).toHaveLength(1);
    const win = electronMock.createdWindows[0];

    expect(win.options.transparent).not.toBe(true);
    expect(win.options.webPreferences).toMatchObject({
      additionalArguments: expect.arrayContaining(['--qianli-material=acrylic'])
    });
    expect(win.options.frame).toBe(false);
    expect(win.options.skipTaskbar).toBe(true);
    expect(win.options.webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    });
    expect(win.loadURL).toHaveBeenCalledWith('http://localhost:5173#/tray-menu');
    expect(win.windowOpenHandler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' });

    // 非应用源导航被拦截
    const navEvt = { preventDefault: vi.fn() };
    win.emitWc('will-navigate', navEvt, 'https://evil.example/');
    expect(navEvt.preventDefault).toHaveBeenCalled();

    // 预热完成后同步状态并右键展开
    win.emitWc('did-finish-load');
    controller.markReady();
    expect(win.webContents.send).toHaveBeenLastCalledWith(
      IPC_CHANNELS.EVENT_TRAY_MENU_STATE,
      expect.objectContaining({ theme: 'dark' })
    );

    expect(controller.getState()).not.toHaveProperty('playback');
    expect(controller.getState()).not.toHaveProperty('desktopLyrics');
    controller.toggle({ x: 1850, y: 1044, width: 24, height: 32 });
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
    expect(controller.isVisible()).toBe(true);
    expect(controller.getState().visible).toBe(true);
    expect(controller.getState().openSeq).toBe(1);

    // 失焦自动隐藏，且通知渲染层进入隐藏态；短时间内重复右键不闪烁重开
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    win.emitWin('blur');
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(controller.isVisible()).toBe(false);
    expect(controller.getState().visible).toBe(false);
    expect(win.webContents.send).toHaveBeenLastCalledWith(
      IPC_CHANNELS.EVENT_TRAY_MENU_STATE,
      expect.objectContaining({ visible: false, openSeq: 1 })
    );

    vi.setSystemTime(10100);
    controller.toggle({ x: 1850, y: 1044, width: 24, height: 32 });
    expect(win.show).toHaveBeenCalledTimes(1);

    // 超过防抖窗口后可正常再次展开，openSeq 递增以触发新展开态
    vi.setSystemTime(10500);
    controller.toggle({ x: 1850, y: 1044, width: 24, height: 32 });
    expect(win.show).toHaveBeenCalledTimes(2);
    expect(controller.getState().visible).toBe(true);
    expect(controller.getState().openSeq).toBe(2);

    // 主题切换同步下发
    controller.setMaterial('aurora');
    expect(win.webContents.send).toHaveBeenLastCalledWith(
      IPC_CHANNELS.EVENT_TRAY_MENU_STATE,
      expect.objectContaining({ windowMaterial: 'aurora' })
    );
    controller.setTheme('light');
    expect(win.webContents.send).toHaveBeenLastCalledWith(
      IPC_CHANNELS.EVENT_TRAY_MENU_STATE,
      expect.objectContaining({ theme: 'light' })
    );

    // 非退出阶段 close 仅隐藏，不销毁；destroy 时彻底销毁
    const closeEvt = { preventDefault: vi.fn() };
    win.emitWin('close', closeEvt);
    expect(closeEvt.preventDefault).toHaveBeenCalled();
    expect(win.destroy).not.toHaveBeenCalled();

    controller.destroy();
    expect(win.destroy).toHaveBeenCalledTimes(1);
    expect(controller.getWindow()).toBeNull();
  });
});

describe('Tray IPC validators & custom tray context menu wiring', () => {
  beforeEach(() => {
    electronMock.syncListeners.clear();
    electronMock.invokeHandlers.clear();
    vi.clearAllMocks();
  });

  it('validates extended TrayPlaybackState fields and strips unsafe coverUrl/colors', () => {
    const basic = assertTrayPlaybackState({
      title: '梦醒',
      artist: 'handsome lau',
      isPlaying: true,
      isLiked: true
    });
    expect(basic).toEqual({
      title: '梦醒',
      artist: 'handsome lau',
      isPlaying: true,
      isLiked: true
    });

    const extended = assertTrayPlaybackState({
      title: '梦醒',
      artist: 'handsome lau',
      isPlaying: true,
      isLiked: false,
      canLike: true,
      coverUrl: 'https://p1.music.126.net/demo.jpg',
      ambientColors: ['#60a5fa', '#f472b6'],
      playbackRate: 1.5,
      currentTimeMs: 88200.4,
      durationMs: 226000,
      canSeek: true,
      updatedAt: 1700000000000
    });
    expect(extended).toEqual({
      title: '梦醒',
      artist: 'handsome lau',
      isPlaying: true,
      isLiked: false,
      canLike: true,
      coverUrl: 'https://p1.music.126.net/demo.jpg',
      ambientColors: ['#60a5fa', '#f472b6'],
      playbackRate: 1.5,
      currentTimeMs: 88200,
      durationMs: 226000,
      canSeek: true,
      updatedAt: 1700000000000
    });

    const sanitized = assertTrayPlaybackState({
      title: '本地歌',
      artist: '',
      isPlaying: false,
      isLiked: false,
      coverUrl: 'javascript:alert(1)',
      ambientColors: ['red; url(evil)', '#ffffff']
    });
    expect(sanitized).toEqual({
      title: '本地歌',
      artist: '',
      isPlaying: false,
      isLiked: false
    });
  });

  it('validates TrayMenuCommand and enforces sender isolation on TRAY_MENU_COMMAND', () => {
    expect(assertTrayMenuCommand({ type: 'play-pause' })).toEqual({ type: 'play-pause' });
    expect(assertTrayMenuCommand({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(assertTrayMenuCommand({ type: 'load-failed' })).toEqual({ type: 'load-failed' });
    expect(assertTrayMenuCommand({ type: 'seek', timeMs: -50 })).toEqual({
      type: 'seek',
      timeMs: 0
    });
    expect(() => assertTrayMenuCommand({ type: 'seek', timeMs: Number.NaN })).toThrow();
    expect(() => assertTrayMenuCommand({ type: 'eval' })).toThrow();

    const mainWc = { send: vi.fn() };
    const trayWc = { send: vi.fn() };
    const onTrayMenuCommand = vi.fn();

    registerIpcHandlers({
      getWindow: () => ({ isDestroyed: () => false, webContents: mainWc }) as never,
      getTrayMenuWindow: () => ({ isDestroyed: () => false, webContents: trayWc }) as never,
      registry: {} as never,
      audioProxy: { registerStream: vi.fn() } as never,
      stateStore: { load: vi.fn(), save: vi.fn() } as never,
      allowedUrlCheck: (url) => url.startsWith('http://localhost:5173/'),
      onTrayMenuCommand
    });

    const listener = electronMock.syncListeners.get(IPC_CHANNELS.TRAY_MENU_COMMAND);
    expect(listener).toBeTypeOf('function');

    // 主窗口不可冒充托盘弹窗发送指令
    listener!(
      { sender: mainWc, senderFrame: { url: 'http://localhost:5173/index.html' } },
      { type: 'quit-app' }
    );
    expect(onTrayMenuCommand).not.toHaveBeenCalled();

    // 托盘弹窗合法来源放行
    listener!(
      { sender: trayWc, senderFrame: { url: 'http://localhost:5173/index.html#/tray-menu' } },
      { type: 'seek', timeMs: 42000 }
    );
    expect(onTrayMenuCommand).toHaveBeenCalledWith({ type: 'seek', timeMs: 42000 });
  });

  it('Item 03: TrayMenuController ignores ELECTRON_RENDERER_URL when packaged and tags window role', () => {
    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173';
    electronMock.app.isPackaged = true;
    const beforeCount = electronMock.createdWindows.length;
    try {
      const controller = new TrayMenuController();
      controller.prewarm();
      const win = electronMock.createdWindows[beforeCount];
      expect(win).toBeDefined();
      expect(win.loadURL).not.toHaveBeenCalled();
      expect(win.loadFile).toHaveBeenCalledWith(expect.stringContaining('index.html'), {
        hash: '/tray-menu'
      });
      const wp = win.options.webPreferences as { additionalArguments?: string[] };
      expect(wp.additionalArguments).toContain('--qianli-window=tray-menu');
    } finally {
      delete process.env.ELECTRON_RENDERER_URL;
      electronMock.app.isPackaged = false;
    }
  });

  it('routes right-click to custom tray popup while preserving left-click showWindow', () => {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const trayInstance = {
      isDestroyed: () => false,
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      popUpContextMenu: vi.fn(),
      getBounds: vi.fn(() => ({ x: 1840, y: 1044, width: 24, height: 32 })),
      on: vi.fn((evt: string, cb: (...args: unknown[]) => void) => {
        handlers.set(evt, cb);
      })
    };
    electronMock.Tray.mockImplementationOnce(function MockTray() {
      return trayInstance;
    });

    const showWindow = vi.fn();
    const toggle = vi.fn();
    const hide = vi.fn();

    const prevResourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    Object.defineProperty(process, 'resourcesPath', {
      value: process.cwd(),
      configurable: true,
      writable: true
    });
    let tray: Electron.Tray | null = null;
    try {
      tray = setupTrayAndShortcuts(
        () => null,
        showWindow,
        vi.fn(),
        undefined,
        { toggle, hide }
      );
    } finally {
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
    expect(tray).toBe(trayInstance);
    // 启用自定义托盘弹窗时不绑定原生 ContextMenu，避免 Windows 抢占右键
    expect(trayInstance.setContextMenu).not.toHaveBeenCalled();

    // 左键单击：隐藏弹窗并唤起主窗口
    handlers.get('click')?.();
    expect(hide).toHaveBeenCalledTimes(1);
    expect(showWindow).toHaveBeenCalledTimes(1);

    // 右键单击：弹出自定义琉璃弹窗
    handlers.get('right-click')?.({}, { x: 1850, y: 1044, width: 24, height: 32 });
    expect(toggle).toHaveBeenCalledWith(
      { x: 1850, y: 1044, width: 24, height: 32 },
      { x: 1820, y: 1060 }
    );

    // 动态更新播放状态只需同步 Tooltip
    updateTrayState(tray, {
      title: '梦醒',
      artist: 'handsome lau',
      isPlaying: true,
      isLiked: true
    });
    expect(trayInstance.setToolTip).toHaveBeenLastCalledWith('梦醒 - handsome lau');
    expect(trayInstance.setContextMenu).not.toHaveBeenCalled();
  });

  it('#25 truncates oversized tray & desktop-lyrics display text without dropping isPlaying, while still rejecting empty title and bad types', () => {
    const family = '👨‍👩‍👧‍👦';
    const longTitle = `${'歌'.repeat(160)}${family}${'名'.repeat(160)}`;
    const longArtists = Array.from({ length: 40 }, (_, i) => `歌手${i + 1}`).join(' / ');
    const longLine = `歌词${'🎵'.repeat(280)}${family}`;

    // 托盘：超长标题与多人歌手串降级截断，保留播放态；空标题或非法类型仍抛异常
    const traySafe = assertTrayPlaybackState({
      title: longTitle,
      artist: longArtists,
      isPlaying: true,
      isLiked: true
    });
    expect(traySafe).not.toBeNull();
    expect(traySafe!.title.length).toBeLessThanOrEqual(200);
    expect(traySafe!.title.endsWith('…')).toBe(true);
    expect(traySafe!.artist.length).toBeLessThanOrEqual(200);
    expect(traySafe!.isPlaying).toBe(true);
    expect(traySafe!.isLiked).toBe(true);
    expect(traySafe!.title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(() =>
      assertTrayPlaybackState({ title: '   ', artist: 'A', isPlaying: true, isLiked: false })
    ).toThrow();
    expect(() =>
      assertTrayPlaybackState({ title: 123, artist: 'A', isPlaying: true, isLiked: false })
    ).toThrow();

    // 桌面歌词：301+ 标题、超长译文、205 个逐字词与超长单词文本均安全截断
    const lyricsSafe = assertDesktopLyricsPayload({
      trackTitle: '标'.repeat(301),
      artist: longArtists + longArtists,
      isPlaying: true,
      currentLine: longLine,
      nextLine: '下'.repeat(600),
      translation: '译'.repeat(550),
      words: Array.from({ length: 205 }, (_, i) => ({
        startMs: i * 100,
        durationMs: 100,
        text: i === 0 ? `字${'😀'.repeat(50)}` : 'x'
      })),
      locked: false,
      fontSize: 28,
      opacity: 0.95,
      theme: 'dark'
    });
    expect(lyricsSafe.trackTitle.length).toBeLessThanOrEqual(300);
    expect(lyricsSafe.artist.length).toBeLessThanOrEqual(300);
    expect(lyricsSafe.currentLine.length).toBeLessThanOrEqual(500);
    expect(lyricsSafe.nextLine.length).toBeLessThanOrEqual(500);
    expect(lyricsSafe.translation!.length).toBeLessThanOrEqual(500);
    expect(lyricsSafe.words).toHaveLength(200);
    expect(lyricsSafe.words![0].text.length).toBeLessThanOrEqual(64);
    expect(lyricsSafe.isPlaying).toBe(true);
    expect(lyricsSafe.currentLine).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);

    // 桌面歌词结构错误仍抛出
    expect(() =>
      assertDesktopLyricsPayload({
        trackTitle: 'T',
        artist: 'A',
        isPlaying: 'yes',
        currentLine: '',
        nextLine: '',
        locked: false,
        fontSize: 28,
        opacity: 1,
        theme: 'dark'
      })
    ).toThrow();
    expect(() =>
      assertDesktopLyricsPayload({
        trackTitle: 'T',
        artist: 'A',
        isPlaying: true,
        currentLine: '',
        nextLine: '',
        words: 'not-array',
        locked: false,
        fontSize: 28,
        opacity: 1,
        theme: 'dark'
      })
    ).toThrow();
  });
});
