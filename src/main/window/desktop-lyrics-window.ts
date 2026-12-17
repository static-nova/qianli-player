import path from 'node:path';
import { BrowserWindow, screen } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { DesktopLyricsBounds, DesktopLyricsPayload } from '@shared/types';
import { isAllowedAppNavigation } from './main-window';

const DEFAULT_WIDTH = 720;
const DEFAULT_HEIGHT = 116;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 76;
const DEFAULT_BOTTOM_MARGIN = 48;
const BOUNDS_SAVE_DEBOUNCE_MS = 300;
const MIN_VISIBLE_OVERLAP_W = 40;
const MIN_VISIBLE_OVERLAP_H = 30;
const MAX_MOVE_DELTA = 2000;
const DRAG_MIN_VISIBLE_X = 80;
const DRAG_MIN_VISIBLE_Y = 40;

const FALLBACK_WORK_AREA: DesktopLyricsBounds = {
  x: 0,
  y: 0,
  width: 1280,
  height: 720
};

function computePrimaryBottomCentered(
  workArea: DesktopLyricsBounds,
  targetWidth: number,
  targetHeight: number
): DesktopLyricsBounds {
  const maxW = Math.max(MIN_WIDTH, Math.round(workArea.width));
  const maxH = Math.max(MIN_HEIGHT, Math.round(workArea.height));
  const width = Math.min(Math.max(MIN_WIDTH, Math.round(targetWidth)), maxW);
  const height = Math.min(Math.max(MIN_HEIGHT, Math.round(targetHeight)), maxH);
  const bottomMargin = Math.min(
    DEFAULT_BOTTOM_MARGIN,
    Math.max(0, Math.floor((workArea.height - height) / 4))
  );
  const rawX = Math.round(workArea.x + (workArea.width - width) / 2);
  const rawY = Math.round(workArea.y + workArea.height - height - bottomMargin);
  const x = Math.min(
    Math.max(workArea.x, rawX),
    workArea.x + Math.max(0, workArea.width - width)
  );
  const y = Math.min(
    Math.max(workArea.y, rawY),
    workArea.y + Math.max(0, workArea.height - height)
  );
  return { x, y, width, height };
}

/**
 * 将桌面歌词窗口坐标钳制在当前可见屏幕工作区内，防止多屏断开或异常尺寸导致窗口丢失；
 * 无初始坐标或坐标完全落在所有可见屏幕之外时，自动拉回主屏底部居中（默认 720×116）。
 */
export function clampBoundsToVisibleDisplay(
  bounds: DesktopLyricsBounds | undefined,
  displays: Array<{ workArea: DesktopLyricsBounds }>
): DesktopLyricsBounds {
  const validDisplays = displays.filter(
    (d) =>
      d &&
      d.workArea &&
      Number.isFinite(d.workArea.x) &&
      Number.isFinite(d.workArea.y) &&
      Number.isFinite(d.workArea.width) &&
      Number.isFinite(d.workArea.height) &&
      d.workArea.width > 0 &&
      d.workArea.height > 0
  );
  const primary = validDisplays[0]?.workArea ?? FALLBACK_WORK_AREA;

  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return computePrimaryBottomCentered(primary, DEFAULT_WIDTH, DEFAULT_HEIGHT);
  }

  const clampedWidth = Math.max(MIN_WIDTH, Math.round(bounds.width));
  const clampedHeight = Math.max(MIN_HEIGHT, Math.round(bounds.height));

  let bestWorkArea: DesktopLyricsBounds | null = null;
  let bestOverlapArea = 0;

  for (const display of validDisplays) {
    const wa = display.workArea;
    const overlapLeft = Math.max(bounds.x, wa.x);
    const overlapTop = Math.max(bounds.y, wa.y);
    const overlapRight = Math.min(bounds.x + clampedWidth, wa.x + wa.width);
    const overlapBottom = Math.min(bounds.y + clampedHeight, wa.y + wa.height);
    const overlapW = overlapRight - overlapLeft;
    const overlapH = overlapBottom - overlapTop;
    if (overlapW >= MIN_VISIBLE_OVERLAP_W && overlapH >= MIN_VISIBLE_OVERLAP_H) {
      const area = overlapW * overlapH;
      if (area > bestOverlapArea) {
        bestOverlapArea = area;
        bestWorkArea = wa;
      }
    }
  }

  if (!bestWorkArea) {
    return computePrimaryBottomCentered(primary, clampedWidth, clampedHeight);
  }

  const finalWidth = Math.min(clampedWidth, Math.max(MIN_WIDTH, Math.round(bestWorkArea.width)));
  const finalHeight = Math.min(clampedHeight, Math.max(MIN_HEIGHT, Math.round(bestWorkArea.height)));
  const maxX = bestWorkArea.x + Math.max(0, Math.round(bestWorkArea.width) - finalWidth);
  const maxY = bestWorkArea.y + Math.max(0, Math.round(bestWorkArea.height) - finalHeight);
  const finalX = Math.min(Math.max(Math.round(bestWorkArea.x), Math.round(bounds.x)), maxX);
  const finalY = Math.min(Math.max(Math.round(bestWorkArea.y), Math.round(bounds.y)), maxY);

  return {
    x: finalX,
    y: finalY,
    width: finalWidth,
    height: finalHeight
  };
}

export interface DesktopLyricsControllerOptions {
  onBoundsChanged?: (bounds: DesktopLyricsBounds) => void;
  onOpenChanged?: (open: boolean) => void;
  onLockedChanged?: (locked: boolean) => void;
  getDisplays?: () => Array<{ workArea: DesktopLyricsBounds }>;
  preloadPath?: string;
  rendererUrl?: string;
  indexHtmlPath?: string;
}

/**
 * 桌面透明悬浮歌词窗口控制器：
 * 维护单一透明置顶无边框窗口，负责安全隔离、鼠标穿透锁定、位置防抖落盘、状态缓存回放与退出强制销毁。
 */
export class DesktopLyricsController {
  private win: BrowserWindow | null = null;
  private locked = false;
  private lastState: DesktopLyricsPayload | null = null;
  private boundsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private isInternalDestroying = false;
  private hasFinishedLoad = false;

  constructor(private readonly options: DesktopLyricsControllerOptions = {}) {}

  private clearBoundsTimer(): void {
    if (this.boundsSaveTimer) {
      clearTimeout(this.boundsSaveTimer);
      this.boundsSaveTimer = null;
    }
  }

  private scheduleBoundsSave(win: BrowserWindow): void {
    this.clearBoundsTimer();
    this.boundsSaveTimer = setTimeout(() => {
      this.boundsSaveTimer = null;
      if (win.isDestroyed()) return;
      try {
        const b = win.getBounds();
        this.options.onBoundsChanged?.({
          x: Math.round(b.x),
          y: Math.round(b.y),
          width: Math.round(b.width),
          height: Math.round(b.height)
        });
      } catch {
        // 忽略窗口已销毁时的坐标读取异常
      }
    }, BOUNDS_SAVE_DEBOUNCE_MS);
  }

  private applyLockToWindow(win: BrowserWindow, locked: boolean): void {
    if (win.isDestroyed()) return;
    try {
      win.setIgnoreMouseEvents(locked, { forward: true });
    } catch {
      // 忽略底层不支持穿透设置异常
    }
    try {
      win.setFocusable?.(!locked);
    } catch {
      // 忽略聚焦属性设置异常
    }
  }

  private revealWindow(win: BrowserWindow): void {
    if (win.isDestroyed() || win.isVisible()) return;
    if (this.locked && typeof win.showInactive === 'function') {
      win.showInactive();
    } else {
      win.show();
    }
  }

  open(initialBounds?: DesktopLyricsBounds, locked?: boolean): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) {
      if (typeof locked === 'boolean' && locked !== this.locked) {
        this.setLocked(locked);
      }
      this.revealWindow(this.win);
      return this.win;
    }

    const displays = this.options.getDisplays
      ? this.options.getDisplays()
      : typeof screen?.getAllDisplays === 'function'
        ? screen.getAllDisplays()
        : [];
    const safeBounds = clampBoundsToVisibleDisplay(initialBounds, displays);
    if (typeof locked === 'boolean') {
      this.locked = locked;
    }
    this.hasFinishedLoad = false;

    const preloadPath = this.options.preloadPath ?? path.join(__dirname, '../preload/index.js');
    const win = new BrowserWindow({
      x: safeBounds.x,
      y: safeBounds.y,
      width: safeBounds.width,
      height: safeBounds.height,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      resizable: true,
      focusable: !this.locked,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false
      }
    });

    this.win = win;

    try {
      win.setAlwaysOnTop?.(true, 'screen-saver');
    } catch {
      // 忽略置顶层级设置降级
    }
    this.applyLockToWindow(win, this.locked);

    // 安全加固：禁止弹窗、拦截一切非应用源导航与重定向
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedAppNavigation(url)) {
        event.preventDefault();
      }
    });
    win.webContents.on('will-redirect', (event, url) => {
      if (!isAllowedAppNavigation(url)) {
        event.preventDefault();
      }
    });

    win.once('ready-to-show', () => {
      this.revealWindow(win);
    });

    win.webContents.on('did-finish-load', () => {
      if (win.isDestroyed()) return;
      this.hasFinishedLoad = true;
      this.revealWindow(win);
      if (this.lastState) {
        const synced: DesktopLyricsPayload = { ...this.lastState, locked: this.locked };
        this.lastState = synced;
        win.webContents.send(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, synced);
      }
    });

    win.on('moved', () => this.scheduleBoundsSave(win));
    win.on('resized', () => this.scheduleBoundsSave(win));

    win.once('closed', () => {
      this.clearBoundsTimer();
      const wasCurrent = this.win === win;
      if (wasCurrent) {
        this.win = null;
        this.hasFinishedLoad = false;
      }
      if (!this.isInternalDestroying && wasCurrent) {
        this.options.onOpenChanged?.(false);
      }
    });

    const devRendererUrl = this.options.rendererUrl ?? process.env.ELECTRON_RENDERER_URL;
    const loadPromise = devRendererUrl
      ? win.loadURL(`${devRendererUrl.replace(/#.*$/, '')}#/desktop-lyrics`)
      : win.loadFile(
          this.options.indexHtmlPath ?? path.join(__dirname, '../renderer/index.html'),
          { hash: '/desktop-lyrics' }
        );
    void Promise.resolve(loadPromise).catch((err) => {
      console.error('[qianli] Failed to load desktop lyrics window:', err);
    });

    this.options.onOpenChanged?.(true);
    return win;
  }

  close(): void {
    this.clearBoundsTimer();
    const target = this.win;
    if (!target || target.isDestroyed()) {
      this.win = null;
      this.hasFinishedLoad = false;
      return;
    }
    target.close();
  }

  /** 应用退出时强制销毁悬浮歌词窗，避免孤儿窗口阻滞退出或误改持久化开关。 */
  destroy(): void {
    this.isInternalDestroying = true;
    this.clearBoundsTimer();
    const target = this.win;
    this.win = null;
    this.hasFinishedLoad = false;
    try {
      if (target && !target.isDestroyed()) {
        target.destroy();
      }
    } finally {
      this.isInternalDestroying = false;
    }
  }

  setLocked(locked: boolean): void {
    const nextLocked = Boolean(locked);
    this.locked = nextLocked;
    if (this.win && !this.win.isDestroyed()) {
      this.applyLockToWindow(this.win, nextLocked);
      if (this.lastState) {
        const synced: DesktopLyricsPayload = { ...this.lastState, locked: nextLocked };
        this.lastState = synced;
        if (this.hasFinishedLoad && !this.win.webContents.isDestroyed?.()) {
          this.win.webContents.send(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, synced);
        }
      }
    } else if (this.lastState) {
      this.lastState = { ...this.lastState, locked: nextLocked };
    }
    this.options.onLockedChanged?.(nextLocked);
  }

  pushState(payload: DesktopLyricsPayload): void {
    const synced: DesktopLyricsPayload = { ...payload, locked: this.locked };
    this.lastState = synced;
    if (
      this.win &&
      !this.win.isDestroyed() &&
      this.hasFinishedLoad &&
      !this.win.webContents.isDestroyed?.()
    ) {
      this.win.webContents.send(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, synced);
    }
  }

  /**
   * 响应桌面歌词窗指针拖拽增量并更新窗口位置（锁定态或非法数值忽略）：
   * 按全部可见屏联合包络保留可抓回余量，避免跨屏卡死或拖出视野，并以 setBounds 保持高 DPI 下尺寸稳定。
   */
  moveBy(dx: number, dy: number): void {
    if (!this.win || this.win.isDestroyed() || this.locked) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const safeDx = Math.max(-MAX_MOVE_DELTA, Math.min(MAX_MOVE_DELTA, Math.round(dx)));
    const safeDy = Math.max(-MAX_MOVE_DELTA, Math.min(MAX_MOVE_DELTA, Math.round(dy)));
    if (safeDx === 0 && safeDy === 0) return;

    const current = this.win.getBounds();
    let nextX = Math.round(current.x + safeDx);
    let nextY = Math.round(current.y + safeDy);

    const displays = this.options.getDisplays
      ? this.options.getDisplays()
      : typeof screen?.getAllDisplays === 'function'
        ? screen.getAllDisplays()
        : [];
    const validDisplays = displays.filter(
      (d) =>
        d &&
        d.workArea &&
        Number.isFinite(d.workArea.x) &&
        Number.isFinite(d.workArea.y) &&
        Number.isFinite(d.workArea.width) &&
        Number.isFinite(d.workArea.height) &&
        d.workArea.width > 0 &&
        d.workArea.height > 0
    );

    if (validDisplays.length > 0) {
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const d of validDisplays) {
        minX = Math.min(minX, d.workArea.x);
        minY = Math.min(minY, d.workArea.y);
        maxX = Math.max(maxX, d.workArea.x + d.workArea.width);
        maxY = Math.max(maxY, d.workArea.y + d.workArea.height);
      }
      const clampMinX = Math.round(minX - current.width + DRAG_MIN_VISIBLE_X);
      const clampMaxX = Math.round(maxX - DRAG_MIN_VISIBLE_X);
      const clampMinY = Math.round(minY);
      const clampMaxY = Math.round(maxY - DRAG_MIN_VISIBLE_Y);
      nextX = Math.min(Math.max(clampMinX, nextX), Math.max(clampMinX, clampMaxX));
      nextY = Math.min(Math.max(clampMinY, nextY), Math.max(clampMinY, clampMaxY));
    }

    if (nextX === current.x && nextY === current.y) return;

    const nextBounds: DesktopLyricsBounds = {
      x: nextX,
      y: nextY,
      width: current.width,
      height: current.height
    };
    if (typeof this.win.setBounds === 'function') {
      this.win.setBounds(nextBounds);
    } else {
      this.win.setPosition?.(nextX, nextY);
    }
    this.scheduleBoundsSave(this.win);
  }

  getWindow(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  isOpen(): boolean {
    return Boolean(this.getWindow());
  }

  isLocked(): boolean {
    return this.locked;
  }
}
