import path from 'node:path';
import { BrowserWindow, screen } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import {
  DESKTOP_LYRICS_DEFAULT_HEIGHT,
  DESKTOP_LYRICS_DEFAULT_WIDTH,
  DESKTOP_LYRICS_MAX_HEIGHT,
  DESKTOP_LYRICS_MAX_WIDTH,
  DESKTOP_LYRICS_MIN_HEIGHT,
  DESKTOP_LYRICS_MIN_WIDTH,
  sanitizeDesktopLyricsFontSize
} from '@shared/settings';
import type {
  DesktopLyricsBounds,
  DesktopLyricsPayload,
  DesktopLyricsResizeEdge
} from '@shared/types';
import { isAllowedAppNavigation, resolveWindowEntryTarget } from './main-window';

const DEFAULT_WIDTH = DESKTOP_LYRICS_DEFAULT_WIDTH;
const DEFAULT_HEIGHT = DESKTOP_LYRICS_DEFAULT_HEIGHT;
const MIN_WIDTH = DESKTOP_LYRICS_MIN_WIDTH;
const MIN_HEIGHT = DESKTOP_LYRICS_MIN_HEIGHT;
const MAX_WIDTH = DESKTOP_LYRICS_MAX_WIDTH;
const MAX_HEIGHT = DESKTOP_LYRICS_MAX_HEIGHT;
const MAX_WORK_AREA_WIDTH_RATIO = 0.72;
const DEFAULT_BOTTOM_MARGIN = 36;
const BOUNDS_SAVE_DEBOUNCE_MS = 300;
const MIN_VISIBLE_OVERLAP_W = 40;
const MIN_VISIBLE_OVERLAP_H = 30;
const MAX_MOVE_DELTA = 2000;
const DRAG_MIN_VISIBLE_X = 80;
const DRAG_MIN_VISIBLE_Y = 40;

function computeMaxWidthForWorkArea(workAreaWidth: number): number {
  const ratioCap = Math.round(workAreaWidth * MAX_WORK_AREA_WIDTH_RATIO);
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, ratioCap, Math.round(workAreaWidth)));
}

/** 根据桌面歌词字号计算避免主/副行裁切与工具栏遮挡的紧凑最小安全窗口高度。 */
export function computeMinHeightForFontSize(fontSize: number): number {
  const safeFont = sanitizeDesktopLyricsFontSize(fontSize);
  const primaryHeight = Math.ceil(safeFont * 1.32);
  const secondaryFontSize = Math.max(12, Math.min(22, Math.round(safeFont * 0.5)));
  const secondaryHeight = Math.ceil(secondaryFontSize * 1.32) + 2;
  return Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, primaryHeight + secondaryHeight + 20));
}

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
 * 将桌面歌词窗口坐标钳制在当前可见屏幕工作区内，防止多屏断开或异常尺寸导致窗口丢失或过度遮挡；
 * 无初始坐标、坐标落在屏幕外或检测到历史异常膨胀尺寸时，自动拉回主屏底部居中紧凑条（默认 560×86）。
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
    bounds.height <= 0 ||
    bounds.width > MAX_WIDTH * 1.15 ||
    bounds.height > MAX_HEIGHT * 1.35
  ) {
    return computePrimaryBottomCentered(primary, DEFAULT_WIDTH, DEFAULT_HEIGHT);
  }

  const clampedWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(bounds.width)));
  const clampedHeight = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(bounds.height)));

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

  const finalWidth = Math.min(clampedWidth, computeMaxWidthForWorkArea(bestWorkArea.width));
  const finalHeight = Math.min(
    clampedHeight,
    Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(bestWorkArea.height)))
  );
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
  private lastEnsuredFontSize: number | null = null;
  private logicalBounds: DesktopLyricsBounds | null = null;
  private dragTarget: { x: number; y: number } | null = null;
  private isApplyingBounds = false;
  private lastSelfBoundsAt = 0;
  private boundsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private isInternalDestroying = false;
  private hasFinishedLoad = false;

  constructor(private readonly options: DesktopLyricsControllerOptions = {}) {}

  private getCurrentLogicalBounds(win: BrowserWindow): DesktopLyricsBounds {
    if (this.logicalBounds) {
      return { ...this.logicalBounds };
    }
    const raw = win.getBounds();
    const snapped: DesktopLyricsBounds = {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      width: Math.round(raw.width),
      height: Math.round(raw.height)
    };
    this.logicalBounds = snapped;
    return { ...snapped };
  }

  /**
   * 以逻辑坐标为唯一真相源写入窗口矩形，屏蔽 Windows 非整数倍 DPI 下
   * getBounds() 每次回读膨胀 +1~2px 并反馈到下一帧 setBounds() 的雪球漂移。
   */
  private applyLogicalBounds(
    win: BrowserWindow,
    nextBounds: DesktopLyricsBounds,
    options?: { saveDebounced?: boolean }
  ): void {
    const clean: DesktopLyricsBounds = {
      x: Math.round(nextBounds.x),
      y: Math.round(nextBounds.y),
      width: Math.round(nextBounds.width),
      height: Math.round(nextBounds.height)
    };
    this.logicalBounds = clean;
    this.isApplyingBounds = true;
    this.lastSelfBoundsAt = Date.now();
    try {
      if (typeof win.setBounds === 'function') {
        win.setBounds({ ...clean });
      } else {
        win.setPosition?.(clean.x, clean.y);
      }
    } finally {
      this.isApplyingBounds = false;
    }
    if (options?.saveDebounced !== false) {
      this.scheduleBoundsSave(win);
    }
  }

  private getValidDisplays(): Array<{ workArea: DesktopLyricsBounds }> {
    const displays = this.options.getDisplays
      ? this.options.getDisplays()
      : typeof screen?.getAllDisplays === 'function'
        ? screen.getAllDisplays()
        : [];
    return displays.filter(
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
  }

  private resolveActiveWorkArea(bounds: DesktopLyricsBounds): DesktopLyricsBounds {
    const validDisplays = this.getValidDisplays();
    if (validDisplays.length === 0) return FALLBACK_WORK_AREA;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    for (const d of validDisplays) {
      const wa = d.workArea;
      if (cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height) {
        return wa;
      }
    }
    return validDisplays[0].workArea;
  }

  private clearBoundsTimer(): void {
    if (this.boundsSaveTimer) {
      clearTimeout(this.boundsSaveTimer);
      this.boundsSaveTimer = null;
    }
  }

  private flushBoundsSave(): void {
    if (!this.boundsSaveTimer) return;
    this.clearBoundsTimer();
    if (this.logicalBounds) this.options.onBoundsChanged?.({ ...this.logicalBounds });
  }

  private scheduleBoundsSave(win: BrowserWindow): void {
    this.clearBoundsTimer();
    this.boundsSaveTimer = setTimeout(() => {
      this.boundsSaveTimer = null;
      if (win.isDestroyed()) return;
      try {
        const b = this.logicalBounds ?? win.getBounds();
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
      // 悬浮歌词窗始终保持不可聚焦（Windows 下对应 WS_EX_NOACTIVATE），
      // 避免打开、解锁、悬停点击或拖拽时抢占主窗口焦点导致 Windows 11 Acrylic/Mica/Tabbed 材质失活。
      win.setFocusable?.(false);
    } catch {
      // 忽略聚焦属性设置异常
    }
  }

  private revealWindow(win: BrowserWindow): void {
    if (win.isDestroyed() || win.isVisible()) return;
    if (typeof win.showInactive === 'function') {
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

    const displays = this.getValidDisplays();
    const safeBounds = clampBoundsToVisibleDisplay(initialBounds, displays);
    if (typeof locked === 'boolean') {
      this.locked = locked;
    }
    this.hasFinishedLoad = false;
    this.lastEnsuredFontSize = null;
    this.logicalBounds = { ...safeBounds };
    this.dragTarget = null;
    this.lastSelfBoundsAt = 0;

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
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      focusable: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: preloadPath,
        additionalArguments: ['--qianli-window=desktop-lyrics'],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
        spellcheck: false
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
      if (!isAllowedAppNavigation(url, { windowRole: 'desktop-lyrics' })) {
        event.preventDefault();
      }
    });
    win.webContents.on('will-redirect', (event, url) => {
      if (!isAllowedAppNavigation(url, { windowRole: 'desktop-lyrics' })) {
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
        this.ensureMinHeightForFontSize(synced.fontSize);
        this.lastEnsuredFontSize = synced.fontSize;
        win.webContents.send(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_STATE, synced);
      }
    });

    const handleExternalBoundsChange = () => {
      if (win.isDestroyed()) return;
      // 忽略由 applyLogicalBounds 触发的原生回波事件，避免 Windows 高 DPI 舍入误差覆盖逻辑坐标
      if (this.isApplyingBounds || (this.lastSelfBoundsAt > 0 && Date.now() - this.lastSelfBoundsAt < 150)) {
        return;
      }
      try {
        const b = win.getBounds();
        this.logicalBounds = {
          x: Math.round(b.x),
          y: Math.round(b.y),
          width: Math.round(b.width),
          height: Math.round(b.height)
        };
      } catch {
        // 忽略窗口销毁瞬间的坐标读取异常
      }
      this.scheduleBoundsSave(win);
    };

    win.on('moved', handleExternalBoundsChange);
    win.on('resized', handleExternalBoundsChange);

    win.once('closed', () => {
      const wasCurrent = this.win === win;
      if (wasCurrent) this.flushBoundsSave();
      if (wasCurrent) {
        this.win = null;
        this.logicalBounds = null;
        this.hasFinishedLoad = false;
      }
      if (!this.isInternalDestroying && wasCurrent) {
        this.options.onOpenChanged?.(false);
      }
    });

    const target = resolveWindowEntryTarget('desktop-lyrics', {
      rendererUrl: this.options.rendererUrl,
      indexHtmlPath: this.options.indexHtmlPath
    });
    const loadPromise =
      target.mode === 'url'
        ? win.loadURL(target.url)
        : win.loadFile(target.filePath, target.hash ? { hash: target.hash } : undefined);
    void Promise.resolve(loadPromise).catch((err) => {
      console.error('[qianli] Failed to load desktop lyrics window:', err);
    });

    this.options.onOpenChanged?.(true);
    return win;
  }

  close(): void {
    this.flushBoundsSave();
    const target = this.win;
    if (!target || target.isDestroyed()) {
      this.win = null;
      this.logicalBounds = null;
      this.hasFinishedLoad = false;
      return;
    }
    target.close();
  }

  /** 应用退出时强制销毁悬浮歌词窗，避免孤儿窗口阻滞退出或误改持久化开关。 */
  destroy(): void {
    this.isInternalDestroying = true;
    this.flushBoundsSave();
    const target = this.win;
    this.win = null;
    this.logicalBounds = null;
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

  /** 放大字号时自动保底撑高窗口避免文字裁切，但不主动缩小用户手动拉大的窗口。 */
  ensureMinHeightForFontSize(fontSize: number): void {
    if (!this.win || this.win.isDestroyed()) return;
    const neededHeight = computeMinHeightForFontSize(fontSize);
    const current = this.getCurrentLogicalBounds(this.win);
    if (current.height >= neededHeight) return;

    const workArea = this.resolveActiveWorkArea(current);
    const maxAllowedHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(workArea.height)));
    const nextHeight = Math.min(neededHeight, maxAllowedHeight);
    if (nextHeight <= current.height) return;

    let nextY = current.y;
    const workAreaBottom = Math.round(workArea.y + workArea.height);
    if (nextY + nextHeight > workAreaBottom) {
      nextY = Math.max(Math.round(workArea.y), workAreaBottom - nextHeight);
    }

    this.applyLogicalBounds(this.win, {
      x: current.x,
      y: Math.round(nextY),
      width: current.width,
      height: nextHeight
    });
  }

  /** 立即更新桌面歌词字号并推送至悬浮窗，放大时自动保底窗口最小高度。 */
  setFontSize(fontSize: number): void {
    const safeFont = sanitizeDesktopLyricsFontSize(fontSize);
    const shouldEnsureHeight =
      this.lastEnsuredFontSize === null || safeFont > this.lastEnsuredFontSize;
    this.lastEnsuredFontSize = safeFont;

    if (this.lastState) {
      const synced: DesktopLyricsPayload = {
        ...this.lastState,
        fontSize: safeFont,
        locked: this.locked
      };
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

    if (shouldEnsureHeight) {
      this.ensureMinHeightForFontSize(safeFont);
    }
  }

  pushState(payload: DesktopLyricsPayload): void {
    const synced: DesktopLyricsPayload = { ...payload, locked: this.locked };
    const shouldEnsureHeight =
      this.lastEnsuredFontSize === null || synced.fontSize > this.lastEnsuredFontSize;
    this.lastEnsuredFontSize = synced.fontSize;
    this.lastState = synced;

    if (shouldEnsureHeight) {
      this.ensureMinHeightForFontSize(synced.fontSize);
    }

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
   * 响应桌面歌词窗 8 方向边缘/角点指针拖拽缩放：
   * 锚定对侧边防止窗口漂移，同时按屏幕工作区与最小/最大尺寸钳制并防抖持久化。
   */
  resizeBy(edge: DesktopLyricsResizeEdge, dx: number, dy: number): void {
    if (!this.win || this.win.isDestroyed() || this.locked) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const safeDx = Math.max(-MAX_MOVE_DELTA, Math.min(MAX_MOVE_DELTA, Math.round(dx)));
    const safeDy = Math.max(-MAX_MOVE_DELTA, Math.min(MAX_MOVE_DELTA, Math.round(dy)));
    if (safeDx === 0 && safeDy === 0) return;

    const current = this.getCurrentLogicalBounds(this.win);
    const validDisplays = this.getValidDisplays();
    const activeWorkArea = this.resolveActiveWorkArea(current);

    let minDisplayX = activeWorkArea.x;
    let minDisplayY = activeWorkArea.y;
    let maxDisplayX = activeWorkArea.x + activeWorkArea.width;
    let maxDisplayY = activeWorkArea.y + activeWorkArea.height;
    if (validDisplays.length > 0) {
      minDisplayX = Number.POSITIVE_INFINITY;
      minDisplayY = Number.POSITIVE_INFINITY;
      maxDisplayX = Number.NEGATIVE_INFINITY;
      maxDisplayY = Number.NEGATIVE_INFINITY;
      for (const d of validDisplays) {
        minDisplayX = Math.min(minDisplayX, d.workArea.x);
        minDisplayY = Math.min(minDisplayY, d.workArea.y);
        maxDisplayX = Math.max(maxDisplayX, d.workArea.x + d.workArea.width);
        maxDisplayY = Math.max(maxDisplayY, d.workArea.y + d.workArea.height);
      }
    }

    const maxWidth = computeMaxWidthForWorkArea(activeWorkArea.width);
    const maxHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(activeWorkArea.height)));
    const minHeight = this.lastEnsuredFontSize === null ? MIN_HEIGHT
      : Math.min(maxHeight, computeMinHeightForFontSize(this.lastEnsuredFontSize));

    let nextX = current.x;
    let nextY = current.y;
    let nextWidth = current.width;
    let nextHeight = current.height;

    const right = current.x + current.width;
    const bottom = current.y + current.height;

    if (edge.includes('e')) {
      const effectiveMaxRight = Math.max(right, Math.round(maxDisplayX));
      const minRight = current.x + MIN_WIDTH;
      const maxRight = Math.min(effectiveMaxRight, current.x + maxWidth);
      const nextRight = Math.min(
        Math.max(minRight, right + safeDx),
        Math.max(minRight, maxRight)
      );
      nextWidth = nextRight - current.x;
    } else if (edge.includes('w')) {
      const effectiveMinLeft = Math.min(current.x, Math.round(minDisplayX));
      const minLeft = Math.max(effectiveMinLeft, right - maxWidth);
      const maxLeft = right - MIN_WIDTH;
      nextX = Math.min(Math.max(minLeft, current.x + safeDx), maxLeft);
      nextWidth = right - nextX;
    }

    if (edge.includes('s')) {
      const effectiveMaxBottom = Math.max(bottom, Math.round(maxDisplayY));
      const minBottom = current.y + minHeight;
      const maxBottom = Math.min(effectiveMaxBottom, current.y + maxHeight);
      const nextBottom = Math.min(
        Math.max(minBottom, bottom + safeDy),
        Math.max(minBottom, maxBottom)
      );
      nextHeight = nextBottom - current.y;
    } else if (edge.includes('n')) {
      const effectiveMinTop = Math.min(current.y, Math.round(minDisplayY));
      const minTop = Math.max(effectiveMinTop, bottom - maxHeight);
      const maxTop = bottom - minHeight;
      nextY = Math.min(Math.max(minTop, current.y + safeDy), maxTop);
      nextHeight = bottom - nextY;
    }

    if (
      nextX === current.x &&
      nextY === current.y &&
      nextWidth === current.width &&
      nextHeight === current.height
    ) {
      return;
    }

    this.applyLogicalBounds(this.win, {
      x: Math.round(nextX),
      y: Math.round(nextY),
      width: Math.round(nextWidth),
      height: Math.round(nextHeight)
    });
  }

  /** 将桌面歌词恢复为主屏底部居中紧凑默认尺寸与位置（560×86）。 */
  resetBounds(): DesktopLyricsBounds {
    this.dragTarget = null;
    this.clearBoundsTimer();
    const defaultBounds = clampBoundsToVisibleDisplay(undefined, this.getValidDisplays());
    this.logicalBounds = { ...defaultBounds };
    if (this.win && !this.win.isDestroyed()) {
      this.applyLogicalBounds(this.win, defaultBounds, { saveDebounced: false });
    }
    this.options.onBoundsChanged?.(defaultBounds);
    return defaultBounds;
  }

  beginDrag(): void {
    this.dragTarget = null;
  }

  /** 在一次拖动中累计原始目标位置，允许小步拖过任务栏或屏幕之间的空隙。 */
  moveBy(dx: number, dy: number): void {
    if (!this.win || this.win.isDestroyed() || this.locked) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const safeDx = Math.max(-MAX_MOVE_DELTA, Math.min(MAX_MOVE_DELTA, Math.round(dx)));
    const safeDy = Math.max(-MAX_MOVE_DELTA, Math.min(MAX_MOVE_DELTA, Math.round(dy)));
    if (safeDx === 0 && safeDy === 0) return;

    const current = this.getCurrentLogicalBounds(this.win);
    const target = this.dragTarget ?? current;
    let nextX = target.x + safeDx;
    let nextY = target.y + safeDy;
    this.dragTarget = { x: nextX, y: nextY };

    const validDisplays = this.getValidDisplays();

    // 各屏幕独立限位，避免把错位显示器之间的空白当成可见区域。
    let bestDistance = Infinity;
    const desiredX = nextX;
    const desiredY = nextY;
    for (const { workArea: area } of validDisplays) {
      const x = Math.max(area.x - current.width + DRAG_MIN_VISIBLE_X,
        Math.min(desiredX, area.x + area.width - DRAG_MIN_VISIBLE_X));
      const y = Math.max(area.y, Math.min(desiredY, area.y + area.height - DRAG_MIN_VISIBLE_Y));
      const distance = Math.hypot(x - desiredX, y - desiredY);
      if (distance < bestDistance) {
        bestDistance = distance;
        nextX = x;
        nextY = y;
      }
    }

    if (nextX === current.x && nextY === current.y) return;

    this.applyLogicalBounds(this.win, {
      x: nextX,
      y: nextY,
      width: current.width,
      height: current.height
    });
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
