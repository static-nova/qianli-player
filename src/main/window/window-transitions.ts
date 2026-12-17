import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { WindowStateSnapshot, WindowTransitionPhase } from '@shared/types';

export interface TransitionWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isFocused(): boolean;
  show(): void;
  hide(): void;
  minimize(): void;
  restore(): void;
  moveTop(): void;
  focus(): void;
  close(): void;
  getOpacity?(): number;
  setOpacity?(opacity: number): void;
  webContents?: {
    isDestroyed?: () => boolean;
    send: (channel: string, payload: unknown) => void;
  };
}

export interface WindowTransitionTimers {
  now(): number;
  setInterval(cb: () => void, ms: number): ReturnType<typeof setInterval>;
  clearInterval(id: ReturnType<typeof setInterval>): void;
  setTimeout(cb: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

export interface WindowTransitionDurations {
  openMs: number;
  revealMs: number;
  hideMs: number;
  minimizeMs: number;
  closeMs: number;
  frameMs: number;
  restoreOpacityDelayMs: number;
}

export const DEFAULT_WINDOW_TRANSITION_DURATIONS: WindowTransitionDurations = {
  openMs: 185,
  revealMs: 170,
  hideMs: 135,
  minimizeMs: 120,
  closeMs: 130,
  frameMs: 16,
  restoreOpacityDelayMs: 60
};

export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - (1 - clamped) ** 3;
}

export function easeInCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped ** 3;
}

const DEFAULT_TIMERS: WindowTransitionTimers = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setInterval: (cb, ms) => setInterval(cb, ms),
  clearInterval: (id) => clearInterval(id),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (id) => clearTimeout(id)
};

function safeGetOpacity(win: TransitionWindowLike): number {
  if (typeof win.getOpacity !== 'function') return 1;
  try {
    const val = win.getOpacity();
    return Number.isFinite(val) ? Math.min(1, Math.max(0, val)) : 1;
  } catch {
    return 1;
  }
}

function safeSetOpacity(win: TransitionWindowLike, opacity: number): boolean {
  if (win.isDestroyed() || typeof win.setOpacity !== 'function') return false;
  try {
    win.setOpacity(Math.min(1, Math.max(0, opacity)));
    return true;
  } catch {
    return false;
  }
}

export function buildWindowStateSnapshot(
  win: TransitionWindowLike,
  transition?: WindowTransitionPhase
): WindowStateSnapshot {
  if (win.isDestroyed()) {
    return {
      isMaximized: false,
      isFocused: false,
      isMinimized: false,
      isVisible: false,
      transition
    };
  }
  return {
    isMaximized: win.isMaximized(),
    isFocused: win.isFocused(),
    isMinimized: win.isMinimized(),
    isVisible: win.isVisible(),
    transition
  };
}

/**
 * 统一协调 Electron 窗口的打开、隐藏到托盘、最小化、恢复、最大化与关闭过渡：
 * - 单调递增的动画代际令牌确保任意并发操作（如隐藏途中点击托盘恢复）立即平滑反转，绝不卡死透明态；
 * - 隐藏/打开前先准备材质与透明度，避免 Windows 亚克力/云母 DWM 合成闪烁；
 * - 最小化完成后恢复原生透明度，保留任务栏缩略图预览，系统任务栏恢复时不产生先闪再暗的 1 帧闪烁。
 */
export class WindowTransitionController {
  private readonly timers: WindowTransitionTimers;
  private readonly durations: WindowTransitionDurations;

  private activeInterval: ReturnType<typeof setInterval> | null = null;
  private postActionTimer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private activeTransition: 'idle' | 'opening' | 'revealing' | 'hiding' | 'minimizing' | 'closing' = 'idle';
  private readyForFinalClose = false;
  private suppressNextNativeRestore = false;

  constructor(options?: {
    timers?: Partial<WindowTransitionTimers>;
    durations?: Partial<WindowTransitionDurations>;
  }) {
    this.timers = { ...DEFAULT_TIMERS, ...options?.timers };
    this.durations = { ...DEFAULT_WINDOW_TRANSITION_DURATIONS, ...options?.durations };
  }

  public getPhase(): typeof this.activeTransition {
    return this.activeTransition;
  }

  public isReadyForFinalClose(): boolean {
    return this.readyForFinalClose;
  }

  public emitState(win: TransitionWindowLike, transition?: WindowTransitionPhase): void {
    if (win.isDestroyed()) return;
    const wc = win.webContents;
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
    try {
      wc.send(IPC_CHANNELS.EVENT_WINDOW_STATE, buildWindowStateSnapshot(win, transition));
    } catch {
      // 忽略窗口销毁瞬间的发送异常
    }
  }

  public cancelActive(): void {
    this.seq += 1;
    if (this.activeInterval !== null) {
      this.timers.clearInterval(this.activeInterval);
      this.activeInterval = null;
    }
    if (this.postActionTimer !== null) {
      this.timers.clearTimeout(this.postActionTimer);
      this.postActionTimer = null;
    }
    if (this.activeTransition !== 'closing') {
      this.activeTransition = 'idle';
    }
  }

  public dispose(): void {
    this.cancelActive();
    this.activeTransition = 'idle';
    this.readyForFinalClose = false;
    this.suppressNextNativeRestore = false;
  }

  private animateOpacity(
    win: TransitionWindowLike,
    from: number,
    to: number,
    durationMs: number,
    easing: (t: number) => number,
    onDone: () => void
  ): void {
    const token = ++this.seq;
    if (this.activeInterval !== null) {
      this.timers.clearInterval(this.activeInterval);
      this.activeInterval = null;
    }
    if (this.postActionTimer !== null) {
      this.timers.clearTimeout(this.postActionTimer);
      this.postActionTimer = null;
    }

    if (win.isDestroyed()) return;

    const canFade = typeof win.setOpacity === 'function' && durationMs > 0;
    if (!canFade) {
      safeSetOpacity(win, to);
      onDone();
      return;
    }

    safeSetOpacity(win, from);
    const startTime = this.timers.now();
    const delta = to - from;

    this.activeInterval = this.timers.setInterval(() => {
      if (token !== this.seq || win.isDestroyed()) {
        if (this.activeInterval !== null) {
          this.timers.clearInterval(this.activeInterval);
          this.activeInterval = null;
        }
        return;
      }

      const elapsed = this.timers.now() - startTime;
      const progress = Math.min(1, Math.max(0, elapsed / durationMs));
      const nextOpacity = progress >= 1 ? to : from + delta * easing(progress);
      safeSetOpacity(win, nextOpacity);

      if (progress >= 1) {
        if (this.activeInterval !== null) {
          this.timers.clearInterval(this.activeInterval);
          this.activeInterval = null;
        }
        onDone();
      }
    }, this.durations.frameMs);
  }

  /** 首次展示主窗口：先置零透明度并触发渲染层入场态，再平滑淡入，消除首帧硬切与闪烁。 */
  public animateOpen(win: TransitionWindowLike): void {
    if (win.isDestroyed()) return;
    this.readyForFinalClose = false;
    this.activeTransition = 'opening';
    const hasOpacity = typeof win.setOpacity === 'function';
    if (hasOpacity) {
      safeSetOpacity(win, 0);
    }
    this.emitState(win, 'enter');
    if (!win.isVisible()) {
      win.show();
    }
    win.focus();

    this.animateOpacity(win, 0, 1, this.durations.openMs, easeOutCubic, () => {
      this.activeTransition = 'idle';
      this.emitState(win, 'idle');
    });
  }

  /**
   * 恢复并前置主窗口（托盘点击 / 二次启动激活）：
   * - 若窗口已可见且未最小化、未处于淡出过程，直接置顶聚焦而不重置材质（避免可见窗口闪烁）；
   * - 若窗口正在淡出，则无缝反转当前透明度回 1；
   * - 若从隐藏或最小化恢复，先挂回材质并置零透明度再显示，防止 DWM 合成闪烁。
   */
  public animateReveal(win: TransitionWindowLike, onEnsureMaterial?: () => void): void {
    if (win.isDestroyed()) return;
    this.readyForFinalClose = false;

    const wasMidExit = this.activeTransition === 'hiding' || this.activeTransition === 'minimizing';
    const isVisible = win.isVisible();
    const isMinimized = win.isMinimized();
    const currentOpacity = safeGetOpacity(win);

    // 已经正常显示在桌面：仅前置聚焦，避免重设 DWM 材质导致闪烁
    if (isVisible && !isMinimized && !wasMidExit && currentOpacity >= 0.99) {
      win.moveTop();
      win.focus();
      return;
    }

    // 正在淡出途中被重新唤醒：立即取消退出，从当前透明度平滑弹回
    if (isVisible && !isMinimized && (wasMidExit || currentOpacity < 0.99)) {
      this.activeTransition = 'revealing';
      this.emitState(win, 'restore');
      win.moveTop();
      win.focus();
      const remainingRatio = Math.max(0.25, 1 - currentOpacity);
      const duration = Math.round(this.durations.revealMs * remainingRatio);
      this.animateOpacity(win, currentOpacity, 1, duration, easeOutCubic, () => {
        this.activeTransition = 'idle';
        this.emitState(win, 'idle');
      });
      return;
    }

    // 从托盘隐藏态或任务栏最小化态唤醒
    this.activeTransition = 'revealing';
    const hasOpacity = typeof win.setOpacity === 'function';
    if (hasOpacity) {
      safeSetOpacity(win, 0);
    }

    onEnsureMaterial?.();
    this.emitState(win, 'restore');

    if (isMinimized) {
      this.suppressNextNativeRestore = true;
      win.restore();
    }
    if (!win.isVisible()) {
      win.show();
    }
    win.moveTop();
    win.focus();

    this.animateOpacity(win, 0, 1, this.durations.revealMs, easeOutCubic, () => {
      this.suppressNextNativeRestore = false;
      this.activeTransition = 'idle';
      this.emitState(win, 'idle');
    });
  }

  /** 平滑隐藏到系统托盘（替代 0ms 瞬切 win.hide()）。 */
  public animateHideToTray(win: TransitionWindowLike): void {
    if (win.isDestroyed() || !win.isVisible()) return;
    if (this.activeTransition === 'hiding' || this.activeTransition === 'closing') return;

    this.activeTransition = 'hiding';
    const fromOpacity = safeGetOpacity(win);
    this.emitState(win, 'hide');

    const tokenAtStart = this.seq + 1;
    this.animateOpacity(win, fromOpacity, 0, this.durations.hideMs, easeInCubic, () => {
      if (this.seq !== tokenAtStart || win.isDestroyed()) return;
      win.hide();
      this.activeTransition = 'idle';
      this.emitState(win, 'hidden');
      // 隐藏后恢复原生不透明度，避免外部系统调用直接 show 时出现全透明窗口
      safeSetOpacity(win, 1);
    });
  }

  /** 点击自定义最小化按钮时的平滑收起动效；最小化完成后恢复不透明度以保活任务栏缩略图。 */
  public animateMinimize(win: TransitionWindowLike): void {
    if (win.isDestroyed() || win.isMinimized() || !win.isVisible()) return;
    if (this.activeTransition === 'minimizing' || this.activeTransition === 'closing') return;

    this.activeTransition = 'minimizing';
    const fromOpacity = safeGetOpacity(win);
    this.emitState(win, 'minimize');

    const tokenAtStart = this.seq + 1;
    this.animateOpacity(win, fromOpacity, 0, this.durations.minimizeMs, easeInCubic, () => {
      if (this.seq !== tokenAtStart || win.isDestroyed()) return;
      win.minimize();
      this.activeTransition = 'idle';
      this.emitState(win, 'minimized');
      this.postActionTimer = this.timers.setTimeout(() => {
        this.postActionTimer = null;
        if (!win.isDestroyed() && win.isMinimized()) {
          safeSetOpacity(win, 1);
        }
      }, this.durations.restoreOpacityDelayMs);
    });
  }

  /** 真实关闭窗口前的平滑淡出；完成后通过 proceedClose 放行原生关闭流程。 */
  public animateClose(win: TransitionWindowLike, proceedClose: () => void): void {
    if (win.isDestroyed()) return;
    if (this.readyForFinalClose || !win.isVisible() || win.isMinimized()) {
      this.readyForFinalClose = true;
      proceedClose();
      return;
    }
    if (this.activeTransition === 'closing') return;

    this.activeTransition = 'closing';
    const fromOpacity = safeGetOpacity(win);
    this.emitState(win, 'close');

    const tokenAtStart = this.seq + 1;
    this.animateOpacity(win, fromOpacity, 0, this.durations.closeMs, easeInCubic, () => {
      if (this.seq !== tokenAtStart || win.isDestroyed()) return;
      this.readyForFinalClose = true;
      this.activeTransition = 'idle';
      proceedClose();
    });
  }

  /** 响应系统级 minimize 事件：确保暂停后台重渲染并恢复缩略图不透明度。 */
  public handleNativeMinimize(win: TransitionWindowLike): void {
    if (win.isDestroyed()) return;
    if (this.activeTransition !== 'closing') {
      this.emitState(win, 'minimized');
      if (this.postActionTimer !== null) {
        this.timers.clearTimeout(this.postActionTimer);
      }
      this.postActionTimer = this.timers.setTimeout(() => {
        this.postActionTimer = null;
        if (!win.isDestroyed() && win.isMinimized()) {
          safeSetOpacity(win, 1);
        }
      }, this.durations.restoreOpacityDelayMs);
    }
  }

  /** 响应系统任务栏点击恢复：不重置窗口 alpha=0（防 1 帧闪烁），改由渲染层轻弹性过渡接管。 */
  public handleNativeRestore(win: TransitionWindowLike, onEnsureMaterial?: () => void): void {
    if (win.isDestroyed()) return;
    if (this.suppressNextNativeRestore) {
      this.suppressNextNativeRestore = false;
      return;
    }
    if (safeGetOpacity(win) < 1) {
      safeSetOpacity(win, 1);
    }
    onEnsureMaterial?.();
    this.emitState(win, 'restore-native');
  }

  /** 响应系统 show / focus：兜底保障窗口不会停留在低透明度。 */
  public handleNativeShowOrFocus(win: TransitionWindowLike): void {
    if (win.isDestroyed()) return;
    if (this.activeTransition === 'idle' && safeGetOpacity(win) < 1) {
      safeSetOpacity(win, 1);
    }
    this.emitState(win);
  }

  public handleMaximizeChange(win: TransitionWindowLike, maximized: boolean): void {
    if (win.isDestroyed()) return;
    if (this.activeTransition === 'idle' && safeGetOpacity(win) < 1) {
      safeSetOpacity(win, 1);
    }
    this.emitState(win, maximized ? 'maximize' : 'unmaximize');
  }
}
