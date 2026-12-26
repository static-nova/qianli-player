import path from 'node:path';
import { BrowserWindow, screen, type Point, type Rectangle } from 'electron';
import { IPC_CHANNELS, type TrayMenuState } from '@shared/ipc-channels';
import type { ThemeMode, WindowMaterial } from '@shared/types';
import { applyWindowMaterial, isAllowedAppNavigation, resolveWindowEntryTarget } from './main-window';

/** 原生窗口负责圆角和阴影，定位直接使用菜单边界。 */
export const TRAY_MENU_SHADOW_INSET = 0;
export const TRAY_MENU_WINDOW_WIDTH = 86;
export const TRAY_MENU_WINDOW_HEIGHT = 72;
const WORK_AREA_EDGE_MARGIN = 10;
const ANCHOR_GAP = 10;
const OVERFLOW_CELL_SIZE = 40;
const OVERFLOW_MENU_OFFSET = { x: 2, y: -8 };
const TASKBAR_EDGE_TOLERANCE = 24;
const BLUR_TOGGLE_DEBOUNCE_MS = 220;

export interface TrayDisplayLike {
  bounds: Rectangle;
  workArea: Rectangle;
}

const FALLBACK_DISPLAY: TrayDisplayLike = {
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  workArea: { x: 0, y: 0, width: 1280, height: 680 }
};

function isValidRect(rect?: Partial<Rectangle> | null): rect is Rectangle {
  return Boolean(
    rect &&
      typeof rect.x === 'number' &&
      typeof rect.y === 'number' &&
      typeof rect.width === 'number' &&
      typeof rect.height === 'number' &&
      Number.isFinite(rect.x) &&
      Number.isFinite(rect.y) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height) &&
      rect.width > 0 &&
      rect.height > 0
  );
}

function isValidPoint(pt?: Partial<Point> | null): pt is Point {
  return Boolean(
    pt &&
      typeof pt.x === 'number' &&
      typeof pt.y === 'number' &&
      Number.isFinite(pt.x) &&
      Number.isFinite(pt.y)
  );
}

function pickNearestDisplay(
  point: Point,
  displays: TrayDisplayLike[]
): TrayDisplayLike {
  const valid = displays.filter((d) => d && isValidRect(d.workArea));
  if (valid.length === 0) return FALLBACK_DISPLAY;

  for (const d of valid) {
    const b = isValidRect(d.bounds) ? d.bounds : d.workArea;
    if (
      point.x >= b.x &&
      point.x <= b.x + b.width &&
      point.y >= b.y &&
      point.y <= b.y + b.height
    ) {
      return d;
    }
  }

  let best = valid[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const d of valid) {
    const wa = d.workArea;
    const cx = Math.max(wa.x, Math.min(point.x, wa.x + wa.width));
    const cy = Math.max(wa.y, Math.min(point.y, wa.y + wa.height));
    const dist = Math.hypot(point.x - cx, point.y - cy);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

/** 溢出面板以图标为锚点，固定任务栏按所在边缘展开。 */
export function computeTrayPopupBounds(
  anchor: { trayBounds?: Partial<Rectangle> | null; cursorPoint?: Partial<Point> | null },
  displays: TrayDisplayLike[],
  popupSize: { width: number; height: number } = {
    width: TRAY_MENU_WINDOW_WIDTH,
    height: TRAY_MENU_WINDOW_HEIGHT
  }
): Rectangle {
  const width = Math.max(1, Math.round(popupSize.width));
  const height = Math.max(1, Math.round(popupSize.height));

  const trayBounds = anchor.trayBounds;
  const cursorPoint = anchor.cursorPoint;
  const validTrayBounds = isValidRect(trayBounds) ? trayBounds : null;
  const validCursor = isValidPoint(cursorPoint) ? cursorPoint : null;

  const iconCenter = validTrayBounds && {
    x: Math.round(validTrayBounds.x + validTrayBounds.width / 2),
    y: Math.round(validTrayBounds.y + validTrayBounds.height / 2)
  };
  const probePoint = validCursor ?? iconCenter ?? { x: 1200, y: 700 };

  const display = pickNearestDisplay(probePoint, displays);
  const wa = display.workArea;
  const fullBounds = isValidRect(display.bounds) ? display.bounds : wa;

  const minX = Math.round(wa.x + WORK_AREA_EDGE_MARGIN - TRAY_MENU_SHADOW_INSET);
  const maxX = Math.max(
    minX,
    Math.round(wa.x + wa.width - width - WORK_AREA_EDGE_MARGIN + TRAY_MENU_SHADOW_INSET)
  );
  const minY = Math.round(wa.y + WORK_AREA_EDGE_MARGIN - TRAY_MENU_SHADOW_INSET);
  const maxY = Math.max(
    minY,
    Math.round(wa.y + wa.height - height - WORK_AREA_EDGE_MARGIN + TRAY_MENU_SHADOW_INSET)
  );

  // 判断任务栏方向（底部最常见，其次顶部、左侧、右侧）
  const bottomTaskbarHeight = fullBounds.y + fullBounds.height - (wa.y + wa.height);
  const topTaskbarHeight = wa.y - fullBounds.y;
  const leftTaskbarWidth = wa.x - fullBounds.x;
  const rightTaskbarWidth = fullBounds.x + fullBounds.width - (wa.x + wa.width);

  const insideWorkArea = (point: Point) =>
    point.x >= wa.x && point.x < wa.x + wa.width &&
    point.y >= wa.y && point.y < wa.y + wa.height;

  // Windows 有时返回任务栏上的旧矩形，此时使用溢出面板内的点击点兜底。
  const refPoint = iconCenter && insideWorkArea(iconCenter) ? iconCenter : probePoint;
  if (insideWorkArea(refPoint)) {
    return {
      x: Math.min(Math.max(minX, Math.round(refPoint.x + OVERFLOW_MENU_OFFSET.x)), maxX),
      y: Math.min(Math.max(minY, Math.round(refPoint.y + OVERFLOW_MENU_OFFSET.y)), maxY),
      width,
      height
    };
  }

  let rawX = Math.round(refPoint.x - width / 2);
  let rawY: number;

  if (topTaskbarHeight > 0 && refPoint.y <= wa.y + TASKBAR_EDGE_TOLERANCE) {
    rawY = Math.round(wa.y + ANCHOR_GAP - TRAY_MENU_SHADOW_INSET);
  } else if (leftTaskbarWidth > 0 && refPoint.x <= wa.x + TASKBAR_EDGE_TOLERANCE) {
    rawX = Math.round(wa.x + ANCHOR_GAP - TRAY_MENU_SHADOW_INSET);
    rawY = Math.round(refPoint.y - height / 2);
  } else if (rightTaskbarWidth > 0 && refPoint.x >= wa.x + wa.width - TASKBAR_EDGE_TOLERANCE) {
    rawX = Math.round(wa.x + wa.width - width - ANCHOR_GAP + TRAY_MENU_SHADOW_INSET);
    rawY = Math.round(refPoint.y - height / 2);
  } else if (bottomTaskbarHeight > 0 || refPoint.y >= wa.y + wa.height - TASKBAR_EDGE_TOLERANCE) {
    rawY = Math.round(wa.y + wa.height - height - ANCHOR_GAP + TRAY_MENU_SHADOW_INSET);
  } else {
    rawY = Math.round(refPoint.y - ANCHOR_GAP - height + TRAY_MENU_SHADOW_INSET);
  }

  return {
    x: Math.min(Math.max(minX, rawX), maxX),
    y: Math.min(Math.max(minY, rawY), maxY),
    width,
    height
  };
}

export interface TrayMenuControllerOptions {
  initialTheme?: ThemeMode;
  onLoadFailure?: () => void;
  getDisplays?: () => TrayDisplayLike[];
  preloadPath?: string;
  rendererUrl?: string;
  indexHtmlPath?: string;
  /** 隐藏闲置超过该毫秒数后销毁渲染进程以回收 ~100MB 内存（0 表示常驻）。默认 45s。 */
  idleDestroyMs?: number;
}

const DEFAULT_IDLE_DESTROY_MS = 45_000;

/**
 * 自定义琉璃系统托盘弹窗控制器：
 * 维护单一无边框置顶窗口，支持按需创建、右键锚定弹出、失焦自动隐藏与闲置进程回收。
 */
export class TrayMenuController {
  private win: BrowserWindow | null = null;
  private ready = false;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private idleDestroyTimer?: ReturnType<typeof setTimeout>;
  private pendingReveal = false;
  private isDestroying = false;
  private lastHiddenByBlurAt = 0;
  private lastAnchor?: { point: Point; layout: string; radius: number };
  private state: TrayMenuState;
  private readonly options: TrayMenuControllerOptions;
  private readonly idleDestroyMs: number;

  constructor(options: TrayMenuControllerOptions = {}) {
    this.options = options;
    this.idleDestroyMs =
      typeof options.idleDestroyMs === 'number' && Number.isFinite(options.idleDestroyMs) && options.idleDestroyMs >= 0
        ? options.idleDestroyMs
        : DEFAULT_IDLE_DESTROY_MS;
    this.state = {
      windowMaterial: 'acrylic',
      theme: options.initialTheme === 'light' ? 'light' : 'dark',
      visible: false,
      openSeq: 0
    };
  }

  private clearIdleDestroyTimer(): void {
    if (this.idleDestroyTimer) {
      clearTimeout(this.idleDestroyTimer);
      this.idleDestroyTimer = undefined;
    }
  }

  private scheduleIdleDestroy(): void {
    this.clearIdleDestroyTimer();
    if (this.idleDestroyMs <= 0 || this.isDestroying) return;
    this.idleDestroyTimer = setTimeout(() => {
      this.idleDestroyTimer = undefined;
      if (this.isDestroying || !this.win || this.win.isDestroyed() || this.win.isVisible()) return;
      const target = this.win;
      this.win = null;
      this.ready = false;
      this.pendingReveal = false;
      clearTimeout(this.readyTimer);
      try {
        target.destroy();
      } catch {
        // 忽略闲置回收异常
      }
    }, this.idleDestroyMs);
    this.idleDestroyTimer.unref?.();
  }

  getWindow(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  isVisible(): boolean {
    const win = this.getWindow();
    return Boolean(win && win.isVisible());
  }

  getState(): TrayMenuState {
    return this.state;
  }

  private getDisplays(): TrayDisplayLike[] {
    if (this.options.getDisplays) {
      return this.options.getDisplays();
    }
    try {
      const all = screen.getAllDisplays?.();
      if (Array.isArray(all) && all.length > 0) {
        return all.map((d) => ({ bounds: d.bounds, workArea: d.workArea }));
      }
      const primary = screen.getPrimaryDisplay?.();
      if (primary) {
        return [{ bounds: primary.bounds, workArea: primary.workArea }];
      }
    } catch {
      // 忽略异常回退默认显示器
    }
    return [FALLBACK_DISPLAY];
  }

  private pushStateToWindow(win: BrowserWindow | null): void {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    if (!this.ready) return;
    try {
      win.webContents.send(IPC_CHANNELS.EVENT_TRAY_MENU_STATE, this.state);
    } catch {
      // 忽略销毁瞬间发送异常
    }
  }

  private revealWindow(win: BrowserWindow): void {
    if (win.isDestroyed() || this.isDestroying) return;
    this.state = {
      ...this.state,
      visible: true,
      openSeq: (this.state.openSeq ?? 0) + 1
    };
    this.pushStateToWindow(win);
    try {
      win.setAlwaysOnTop?.(true, 'pop-up-menu');
    } catch {
      // 忽略置顶层级设置降级
    }
    win.show();
    win.focus();
  }

  // 动态导入完成且 React 已挂载后，才能展示可交互的菜单。
  markReady(): void {
    const win = this.getWindow();
    if (!win || this.ready || this.isDestroying) return;
    clearTimeout(this.readyTimer);
    this.ready = true;
    if (this.pendingReveal) {
      this.pendingReveal = false;
      this.revealWindow(win);
    } else {
      this.pushStateToWindow(win);
    }
  }

  loadFailed(win = this.win): void {
    if (!win || this.win !== win || this.isDestroying) return;
    const showFallback = this.pendingReveal || this.state.visible;
    clearTimeout(this.readyTimer);
    this.win = null;
    this.pendingReveal = false;
    this.ready = false;
    this.state = { ...this.state, visible: false };
    if (!win.isDestroyed()) win.destroy();
    if (showFallback) this.options.onLoadFailure?.();
  }

  private ensureWindow(): BrowserWindow {
    const existing = this.getWindow();
    if (existing) return existing;

    this.ready = false;
    const preloadPath = this.options.preloadPath ?? path.join(__dirname, '../preload/index.js');
    const win = new BrowserWindow({
      width: TRAY_MENU_WINDOW_WIDTH,
      height: TRAY_MENU_WINDOW_HEIGHT,
      roundedCorners: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: true,
      resizable: false,
      movable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      focusable: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: true,
        spellcheck: false,
        additionalArguments: [
          '--qianli-window=tray-menu',
          '--qianli-theme=' + this.state.theme,
          '--qianli-material=' + this.state.windowMaterial
        ]
      }
    });

    this.win = win;
    applyWindowMaterial(win, this.state.windowMaterial, this.state.theme);

    // 安全加固：禁止弹窗与非应用源导航
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedAppNavigation(url, { windowRole: 'tray-menu' })) {
        event.preventDefault();
      }
    });
    win.webContents.on('will-redirect', (event, url) => {
      if (!isAllowedAppNavigation(url, { windowRole: 'tray-menu' })) {
        event.preventDefault();
      }
    });

    win.webContents.on('render-process-gone', () => this.loadFailed(win));
    this.readyTimer = setTimeout(() => this.loadFailed(win), 5000);

    win.on('blur', () => {
      if (win.isDestroyed() || !win.isVisible()) return;
      this.lastHiddenByBlurAt = Date.now();
      this.hide();
    });

    win.on('close', (event) => {
      if (!this.isDestroying) {
        event.preventDefault();
        this.hide();
      }
    });

    win.once('closed', () => {
      if (this.win === win) {
        clearTimeout(this.readyTimer);
        this.win = null;
        this.ready = false;
        this.state = { ...this.state, visible: false };
        this.pendingReveal = false;
      }
    });

    const target = resolveWindowEntryTarget('tray-menu', {
      rendererUrl: this.options.rendererUrl,
      indexHtmlPath: this.options.indexHtmlPath
    });
    const loadPromise =
      target.mode === 'url'
        ? win.loadURL(target.url)
        : win.loadFile(target.filePath, target.hash ? { hash: target.hash } : undefined);
    void Promise.resolve(loadPromise).catch((err) => {
      if (this.win !== win || this.isDestroying) return;
      console.error('[qianli] Failed to load tray menu window:', err);
      this.loadFailed(win);
    });

    return win;
  }

  /** 启动后静默预热隐藏窗口，使首次右键托盘即可瞬时弹出无白屏。 */
  prewarm(): void {
    if (this.isDestroying) return;
    this.clearIdleDestroyTimer();
    try {
      this.ensureWindow();
    } catch (err) {
      console.warn('[qianli] Failed to prewarm tray menu window:', err);
    }
  }

  setMaterial(windowMaterial: WindowMaterial): void {
    if (this.state.windowMaterial === windowMaterial) return;
    this.state = { ...this.state, windowMaterial };
    const win = this.getWindow();
    if (win) applyWindowMaterial(win, windowMaterial, this.state.theme);
    this.pushStateToWindow(win);
  }

  setTheme(theme: ThemeMode): void {
    if (theme !== 'dark' && theme !== 'light') return;
    if (this.state.theme === theme) return;
    this.state = { ...this.state, theme };
    const win = this.getWindow();
    if (win) applyWindowMaterial(win, this.state.windowMaterial, theme);
    this.pushStateToWindow(win);
  }

  showAt(trayBounds?: Partial<Rectangle> | null, cursorPoint?: Partial<Point> | null): void {
    if (this.isDestroying) return;
    this.clearIdleDestroyTimer();
    const win = this.ensureWindow();
    const displays = this.getDisplays();
    // 溢出面板有时只返回旧任务栏矩形。仅在同一布局、同一图标格附近复用锚点。
    if (isValidPoint(cursorPoint)) {
      const display = pickNearestDisplay(cursorPoint, displays);
      const layout = JSON.stringify(display);
      const wa = display.workArea;
      const within = (point: Point, rect: Rectangle) =>
        point.x >= rect.x && point.x < rect.x + rect.width &&
        point.y >= rect.y && point.y < rect.y + rect.height;
      if (within(cursorPoint, wa)) {
        if (isValidRect(trayBounds) && within(cursorPoint, trayBounds)) {
          this.lastAnchor = {
            layout,
            radius: OVERFLOW_CELL_SIZE / 2,
            point: {
              x: Math.round(trayBounds.x + trayBounds.width / 2),
              y: Math.round(trayBounds.y + trayBounds.height / 2)
            }
          };
        } else {
          const previous = this.lastAnchor;
          // 首击也没有矩形时，点击点可能落在图标格的任意一端。
          const nearby = previous && previous.layout === layout &&
            Math.abs(previous.point.x - cursorPoint.x) <= previous.radius &&
            Math.abs(previous.point.y - cursorPoint.y) <= previous.radius;
          this.lastAnchor = nearby ? previous : {
            layout, point: cursorPoint, radius: OVERFLOW_CELL_SIZE - 1
          };
          cursorPoint = this.lastAnchor.point;
          trayBounds = null;
        }
      } else {
        this.lastAnchor = undefined;
      }
    }
    const bounds = computeTrayPopupBounds({ trayBounds, cursorPoint }, displays);
    try {
      win.setBounds(bounds, false);
    } catch {
      // 忽略极端平台 setBounds 异常
    }
    if (this.ready) {
      this.pendingReveal = false;
      this.revealWindow(win);
    } else {
      this.pendingReveal = true;
    }
  }

  toggle(trayBounds?: Partial<Rectangle> | null, cursorPoint?: Partial<Point> | null): void {
    if (this.isDestroying) return;
    const win = this.getWindow();
    if (win && win.isVisible()) {
      this.hide();
      return;
    }
    // 防止在已展开状态下再次右键托盘时，先触发 blur 隐藏又立刻被 right-click 重新弹出
    if (this.lastHiddenByBlurAt > 0 && Date.now() - this.lastHiddenByBlurAt < BLUR_TOGGLE_DEBOUNCE_MS) {
      this.lastHiddenByBlurAt = 0;
      return;
    }
    this.showAt(trayBounds, cursorPoint);
  }

  hide(): void {
    this.pendingReveal = false;
    const win = this.getWindow();
    if (!win) return;
    const wasVisible = win.isVisible();
    if (wasVisible) {
      win.hide();
    }
    if (wasVisible || this.state.visible) {
      this.state = { ...this.state, visible: false };
      this.pushStateToWindow(win);
    }
    this.scheduleIdleDestroy();
  }

  destroy(): void {
    this.isDestroying = true;
    this.pendingReveal = false;
    this.clearIdleDestroyTimer();
    const target = this.win;
    this.win = null;
    clearTimeout(this.readyTimer);
    this.ready = false;
    if (target && !target.isDestroyed()) {
      try {
        target.destroy();
      } catch {
        // 忽略销毁期异常
      }
    }
  }
}
