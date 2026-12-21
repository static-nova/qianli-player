import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  screen,
  Tray,
  type MenuItemConstructorOptions,
  type Point,
  type Rectangle
} from 'electron';
import { IPC_CHANNELS, type MediaAction, type TrayPlaybackState } from '@shared/ipc-channels';
import { getFallbackTrayIcon, getTrayIcon } from './app-icon';

const DEFAULT_TRAY_TOOLTIP = '浅璃 · Glaze';
const MAX_MENU_TITLE_LENGTH = 64;

const GLOBAL_MEDIA_SHORTCUTS: ReadonlyArray<readonly [string, MediaAction]> = [
  ['MediaPlayPause', 'play-pause'],
  ['MediaNextTrack', 'next'],
  ['MediaPreviousTrack', 'prev']
];

export interface TrayDesktopLyricsState {
  enabled: boolean;
  locked: boolean;
}

export interface TrayDesktopLyricsHandlers {
  getState: () => TrayDesktopLyricsState;
  toggleOpen: () => void;
  toggleLocked: () => void;
}

export interface TrayCustomContextMenuHandlers {
  toggle: (trayBounds?: Rectangle, cursorPoint?: Point) => void;
  hide?: () => void;
}

interface TrayCallbacks {
  sendAction: (action: MediaAction) => void;
  showWindow: () => void;
  onQuit: () => void;
  toggleDesktopLyrics: () => void;
  toggleDesktopLyricsLock: () => void;
  customContextMenu?: TrayCustomContextMenuHandlers;
}

interface TrayRuntimeState {
  playback: TrayPlaybackState;
  desktopLyrics: TrayDesktopLyricsState;
}

const trayCallbacksMap = new WeakMap<Tray, TrayCallbacks>();
const trayStateMap = new WeakMap<Tray, TrayRuntimeState>();

function formatMenuLabel(text: string): string {
  const truncated =
    text.length > MAX_MENU_TITLE_LENGTH ? `${text.slice(0, MAX_MENU_TITLE_LENGTH - 1)}…` : text;
  // Windows 托盘菜单将单个 & 视作助记符，需转义以原样显示曲名中的 &
  return truncated.replace(/&/g, '&&');
}

function buildNativeMenuTemplate(
  callbacks: TrayCallbacks,
  state: TrayRuntimeState
): MenuItemConstructorOptions[] {
  const payload = state.playback;
  const lyrics = state.desktopLyrics;
  const title = payload?.title.trim() ?? '';
  const artist = payload?.artist.trim() ?? '';
  const hasTrack = Boolean(payload && title);
  const trackLabel = hasTrack ? (artist ? `${title} - ${artist}` : title) : DEFAULT_TRAY_TOOLTIP;

  const desktopLyricsItems: MenuItemConstructorOptions[] = [
    { type: 'separator' },
    {
      label: lyrics.enabled ? '隐藏桌面歌词' : '显示桌面歌词',
      click: () => callbacks.toggleDesktopLyrics()
    },
    {
      label: lyrics.locked ? '解锁桌面歌词' : '锁定桌面歌词',
      enabled: lyrics.enabled || lyrics.locked,
      click: () => callbacks.toggleDesktopLyricsLock()
    }
  ];

  return hasTrack
    ? [
        { label: formatMenuLabel(trackLabel), enabled: false },
        { type: 'separator' },
        { label: payload!.isPlaying ? '暂停' : '播放', click: () => callbacks.sendAction('play-pause') },
        { label: '上一首', click: () => callbacks.sendAction('prev') },
        { label: '下一首', click: () => callbacks.sendAction('next') },
        {
          label: payload!.isLiked ? '取消喜欢当前歌曲' : '喜欢当前歌曲',
          enabled: payload!.canLike !== false,
          click: () => {
            if (payload!.canLike !== false) callbacks.sendAction('toggle-like');
          }
        },
        ...desktopLyricsItems,
        { type: 'separator' },
        { label: '打开浅璃', click: callbacks.showWindow },
        {
          label: '退出浅璃',
          click: () => {
            callbacks.onQuit();
            app.quit();
          }
        }
      ]
    : [
        { label: `${DEFAULT_TRAY_TOOLTIP}（未在播放）`, enabled: false },
        { type: 'separator' },
        { label: '播放 / 暂停', click: () => callbacks.sendAction('play-pause') },
        { label: '上一首', click: () => callbacks.sendAction('prev') },
        { label: '下一首', click: () => callbacks.sendAction('next') },
        { label: '喜欢当前歌曲', enabled: false },
        ...desktopLyricsItems,
        { type: 'separator' },
        { label: '打开浅璃', click: callbacks.showWindow },
        {
          label: '退出浅璃',
          click: () => {
            callbacks.onQuit();
            app.quit();
          }
        }
      ];
}

export function showNativeTrayMenu(tray: Tray): void {
  const callbacks = trayCallbacksMap.get(tray);
  const state = trayStateMap.get(tray);
  if (!callbacks || !state || tray.isDestroyed()) return;
  tray.popUpContextMenu(Menu.buildFromTemplate(buildNativeMenuTemplate(callbacks, state)));
}

function rebuildTrayMenu(tray: Tray, state: TrayRuntimeState): void {
  const callbacks: TrayCallbacks = trayCallbacksMap.get(tray) ?? {
    sendAction: () => {},
    showWindow: () => {},
    onQuit: () => {},
    toggleDesktopLyrics: () => {},
    toggleDesktopLyricsLock: () => {}
  };

  const payload = state.playback;
  const title = payload?.title.trim() ?? '';
  const artist = payload?.artist.trim() ?? '';
  const hasTrack = Boolean(payload && title);
  const trackLabel = hasTrack ? (artist ? `${title} - ${artist}` : title) : DEFAULT_TRAY_TOOLTIP;

  tray.setToolTip(trackLabel);

  if (callbacks.customContextMenu) return;

  tray.setContextMenu(Menu.buildFromTemplate(buildNativeMenuTemplate(callbacks, state)));
}

/**
 * 动态更新系统托盘 Tooltip 与右键菜单状态。
 * 有播放曲目时展示「曲名 - 歌手」、动态「暂停/播放」与「喜欢/取消喜欢当前歌曲」；
 * 无曲目时回退默认标题与基础控台。
 */
export function updateTrayState(
  tray: Tray | null,
  payload: TrayPlaybackState,
  desktopLyrics?: TrayDesktopLyricsState
): void {
  if (!tray || tray.isDestroyed?.()) return;
  const prev = trayStateMap.get(tray) ?? {
    playback: null,
    desktopLyrics: { enabled: false, locked: false }
  };
  const next: TrayRuntimeState = {
    playback: payload,
    desktopLyrics: desktopLyrics ?? prev.desktopLyrics
  };
  trayStateMap.set(tray, next);
  rebuildTrayMenu(tray, next);
}

/** 动态同步桌面歌词开关与鼠标穿透锁定状态至托盘菜单（保留当前播放曲目文案）。 */
export function updateTrayDesktopLyricsState(
  tray: Tray | null,
  desktopLyrics: TrayDesktopLyricsState
): void {
  if (!tray || tray.isDestroyed?.()) return;
  const prev = trayStateMap.get(tray) ?? {
    playback: null,
    desktopLyrics: { enabled: false, locked: false }
  };
  const next: TrayRuntimeState = {
    playback: prev.playback,
    desktopLyrics
  };
  trayStateMap.set(tray, next);
  rebuildTrayMenu(tray, next);
}

/**
 * 初始化系统托盘菜单（不再无条件抢占全局媒体快捷键，由 Chromium SMTC 协同管理）。
 * 若托盘图标资源缺失则自动降级为内嵌兜底图标；若托盘创建失败则降级返回 null，不阻断主窗口启动。
 * 单击与双击托盘图标均触发 showWindow 恢复并前置主窗口。
 */
export function setupTrayAndShortcuts(
  getWindow: () => BrowserWindow | null,
  showWindow: () => void,
  onQuit: () => void,
  desktopLyricsHandlers?: TrayDesktopLyricsHandlers,
  customContextMenu?: TrayCustomContextMenuHandlers
): Tray | null {
  const sendAction = (action: MediaAction) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.EVENT_MEDIA_ACTION, action);
    }
  };

  let icon = getTrayIcon();
  if (icon.isEmpty()) {
    console.warn('[qianli] Failed to load tray icon from resources/; using embedded fallback icon.');
    icon = getFallbackTrayIcon();
  }
  if (icon.isEmpty()) {
    console.warn('[qianli] Fallback tray icon is empty; skipping system tray setup.');
    return null;
  }

  let tray: Tray;
  try {
    tray = new Tray(icon);
  } catch (err) {
    console.warn('[qianli] Failed to create system tray; continuing without tray:', err);
    return null;
  }

  const callbacks: TrayCallbacks = {
    sendAction,
    showWindow,
    onQuit,
    toggleDesktopLyrics: () => desktopLyricsHandlers?.toggleOpen(),
    toggleDesktopLyricsLock: () => desktopLyricsHandlers?.toggleLocked(),
    customContextMenu
  };
  trayCallbacksMap.set(tray, callbacks);
  updateTrayState(
    tray,
    null,
    desktopLyricsHandlers?.getState() ?? { enabled: false, locked: false }
  );

  const handleActivateMain = () => {
    customContextMenu?.hide?.();
    showWindow();
  };
  tray.on('click', handleActivateMain);
  tray.on('double-click', handleActivateMain);

  if (customContextMenu) {
    tray.on('right-click', (_event, bounds) => {
      try {
        const cursorPoint = screen.getCursorScreenPoint?.();
        const trayBounds =
          bounds && bounds.width > 0 && bounds.height > 0 ? bounds : tray.getBounds?.();
        customContextMenu.toggle(trayBounds, cursorPoint);
      } catch (err) {
        console.warn('[qianli] Custom tray popup failed; falling back to native menu:', err);
        showNativeTrayMenu(tray);
      }
    });
  }

  return tray;
}

/**
 * 按需注册或注销后台全局媒体快捷键（MediaPlayPause / MediaNextTrack / MediaPreviousTrack）。
 * 单键异常或系统冲突均捕获降级，确保不中断其余快捷键注册或导致主进程崩溃。
 */
export function syncGlobalMediaShortcuts(
  enabled: boolean,
  getWindow: () => BrowserWindow | null
): void {
  for (const [accelerator] of GLOBAL_MEDIA_SHORTCUTS) {
    try {
      globalShortcut.unregister(accelerator);
    } catch (err) {
      console.warn(`[qianli] Failed to unregister global shortcut ${accelerator}:`, err);
    }
  }

  if (!enabled) return;

  for (const [accelerator, action] of GLOBAL_MEDIA_SHORTCUTS) {
    try {
      const ok = globalShortcut.register(accelerator, () => {
        const win = getWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.EVENT_MEDIA_ACTION, action);
        }
      });
      if (!ok) {
        console.warn(`[qianli] Global media shortcut registration rejected: ${accelerator}`);
      }
    } catch (err) {
      console.warn(`[qianli] Failed to register global shortcut ${accelerator}:`, err);
    }
  }
}
