import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { WindowStateSnapshot } from '@shared/types';
import {
  easeInCubic,
  easeOutCubic,
  WindowTransitionController,
  type TransitionWindowLike
} from '@main/window/window-transitions';

function createMockWindow(initial?: {
  visible?: boolean;
  minimized?: boolean;
  maximized?: boolean;
  focused?: boolean;
  opacity?: number;
}) {
  let visible = initial?.visible ?? false;
  let minimized = initial?.minimized ?? false;
  let maximized = initial?.maximized ?? false;
  let focused = initial?.focused ?? false;
  let destroyed = false;
  let opacity = initial?.opacity ?? 1;

  const events: WindowStateSnapshot[] = [];
  const opacityHistory: number[] = [];
  const callOrder: string[] = [];

  const win: TransitionWindowLike & {
    events: WindowStateSnapshot[];
    opacityHistory: number[];
    callOrder: string[];
    setDestroyed: (val: boolean) => void;
    setMaximized: (val: boolean) => void;
  } = {
    events,
    opacityHistory,
    callOrder,
    setDestroyed(val: boolean) {
      destroyed = val;
    },
    setMaximized(val: boolean) {
      maximized = val;
    },
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    isMinimized: () => minimized,
    isMaximized: () => maximized,
    isFocused: () => focused,
    show: vi.fn(() => {
      visible = true;
      callOrder.push('show');
    }),
    hide: vi.fn(() => {
      visible = false;
      focused = false;
      callOrder.push('hide');
    }),
    minimize: vi.fn(() => {
      minimized = true;
      focused = false;
      callOrder.push('minimize');
    }),
    restore: vi.fn(() => {
      minimized = false;
      visible = true;
      callOrder.push('restore');
    }),
    moveTop: vi.fn(() => {
      callOrder.push('moveTop');
    }),
    focus: vi.fn(() => {
      focused = true;
      callOrder.push('focus');
    }),
    close: vi.fn(() => {
      callOrder.push('close');
    }),
    getOpacity: () => opacity,
    setOpacity: vi.fn((val: number) => {
      opacity = val;
      opacityHistory.push(val);
      callOrder.push(`opacity:${val.toFixed(2)}`);
    }),
    webContents: {
      isDestroyed: () => destroyed,
      send: vi.fn((channel: string, payload: unknown) => {
        if (channel === IPC_CHANNELS.EVENT_WINDOW_STATE) {
          events.push(payload as WindowStateSnapshot);
        }
      })
    }
  };

  return win;
}

describe('WindowTransitionController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('provides monotonic cubic easing curves bounded in [0, 1]', () => {
    expect(easeOutCubic(-1)).toBe(0);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(2)).toBe(1);

    expect(easeInCubic(-1)).toBe(0);
    expect(easeInCubic(0)).toBe(0);
    expect(easeInCubic(0.5)).toBeLessThan(0.5);
    expect(easeInCubic(1)).toBe(1);
    expect(easeInCubic(2)).toBe(1);
  });

  it('sets opacity to 0 before show on initial open and smoothly ramps to 1', () => {
    let now = 0;
    const controller = new WindowTransitionController({
      timers: { now: () => now },
      durations: { openMs: 160, frameMs: 16 }
    });
    const win = createMockWindow({ visible: false });

    controller.animateOpen(win);

    // 必须在 show 之前先置零透明度，防止首帧闪屏
    const firstZeroIdx = win.callOrder.indexOf('opacity:0.00');
    const showIdx = win.callOrder.indexOf('show');
    expect(firstZeroIdx).toBeGreaterThanOrEqual(0);
    expect(showIdx).toBeGreaterThan(firstZeroIdx);
    expect(win.events[0]?.transition).toBe('enter');

    for (let i = 0; i < 12; i++) {
      now += 16;
      vi.advanceTimersByTime(16);
    }

    expect(win.getOpacity?.()).toBe(1);
    expect(controller.getPhase()).toBe('idle');
    expect(win.events.at(-1)?.transition).toBe('idle');
  });

  it('does not re-apply material or blink opacity when revealing an already visible window', () => {
    const controller = new WindowTransitionController();
    const win = createMockWindow({ visible: true, minimized: false, opacity: 1 });
    const ensureMaterial = vi.fn();

    controller.animateReveal(win, ensureMaterial);

    expect(ensureMaterial).not.toHaveBeenCalled();
    expect(win.setOpacity).not.toHaveBeenCalled();
    expect(win.moveTop).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('applies material BEFORE show when revealing from hidden tray state', () => {
    let now = 0;
    const controller = new WindowTransitionController({
      timers: { now: () => now },
      durations: { revealMs: 120, frameMs: 16 }
    });
    const win = createMockWindow({ visible: false, minimized: false });
    const ensureMaterial = vi.fn(() => {
      win.callOrder.push('ensureMaterial');
    });

    controller.animateReveal(win, ensureMaterial);

    expect(ensureMaterial).toHaveBeenCalledTimes(1);
    expect(win.callOrder.indexOf('ensureMaterial')).toBeLessThan(win.callOrder.indexOf('show'));
    expect(win.callOrder.indexOf('opacity:0.00')).toBeLessThan(win.callOrder.indexOf('show'));
    expect(win.events[0]?.transition).toBe('restore');

    for (let i = 0; i < 10; i++) {
      now += 16;
      vi.advanceTimersByTime(16);
    }

    expect(win.getOpacity?.()).toBe(1);
    expect(win.events.at(-1)?.transition).toBe('idle');
  });

  it('cancels in-flight hide-to-tray smoothly when user immediately re-opens from tray', () => {
    let now = 0;
    const controller = new WindowTransitionController({
      timers: { now: () => now },
      durations: { hideMs: 160, revealMs: 160, frameMs: 16 }
    });
    const win = createMockWindow({ visible: true, opacity: 1 });

    controller.animateHideToTray(win);
    expect(win.events[0]?.transition).toBe('hide');

    // 淡出到一半时点击托盘唤醒
    for (let i = 0; i < 5; i++) {
      now += 16;
      vi.advanceTimersByTime(16);
    }
    expect(win.hide).not.toHaveBeenCalled();
    const midOpacity = win.getOpacity?.() ?? 1;
    expect(midOpacity).toBeLessThan(1);
    expect(midOpacity).toBeGreaterThan(0);

    controller.animateReveal(win);
    expect(win.events.at(-1)?.transition).toBe('restore');

    for (let i = 0; i < 12; i++) {
      now += 16;
      vi.advanceTimersByTime(16);
    }

    expect(win.hide).not.toHaveBeenCalled();
    expect(win.isVisible()).toBe(true);
    expect(win.getOpacity?.()).toBe(1);
    expect(controller.getPhase()).toBe('idle');
  });

  it('fades out before hiding to tray and restores native opacity while hidden', () => {
    let now = 0;
    const controller = new WindowTransitionController({
      timers: { now: () => now },
      durations: { hideMs: 100, frameMs: 20 }
    });
    const win = createMockWindow({ visible: true, opacity: 1 });

    controller.animateHideToTray(win);
    for (let i = 0; i < 6; i++) {
      now += 20;
      vi.advanceTimersByTime(20);
    }

    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(win.isVisible()).toBe(false);
    expect(win.getOpacity?.()).toBe(1);
    expect(win.events.at(-1)?.transition).toBe('hidden');
  });

  it('fades out before minimizing and restores opacity after minimize so taskbar preview stays intact', () => {
    let now = 0;
    const controller = new WindowTransitionController({
      timers: { now: () => now },
      durations: { minimizeMs: 100, frameMs: 20, restoreOpacityDelayMs: 60 }
    });
    const win = createMockWindow({ visible: true, minimized: false, opacity: 1 });

    controller.animateMinimize(win);
    for (let i = 0; i < 6; i++) {
      now += 20;
      vi.advanceTimersByTime(20);
    }

    expect(win.minimize).toHaveBeenCalledTimes(1);
    expect(win.isMinimized()).toBe(true);
    expect(win.events.at(-1)?.transition).toBe('minimized');

    // 最小化延迟后恢复不透明度 1
    vi.advanceTimersByTime(60);
    expect(win.getOpacity?.()).toBe(1);
  });

  it('handles OS taskbar restore without dropping window opacity to 0', () => {
    const controller = new WindowTransitionController();
    const win = createMockWindow({ visible: true, minimized: false, opacity: 1 });

    controller.handleNativeRestore(win);

    expect(win.setOpacity).not.toHaveBeenCalled();
    expect(win.events.at(-1)?.transition).toBe('restore-native');
  });

  it('animates close once and marks controller ready for final close without re-entrancy loop', () => {
    let now = 0;
    const controller = new WindowTransitionController({
      timers: { now: () => now },
      durations: { closeMs: 100, frameMs: 20 }
    });
    const win = createMockWindow({ visible: true, opacity: 1 });
    const proceed = vi.fn();

    controller.animateClose(win, proceed);
    // 动画进行中重复触发不重入
    controller.animateClose(win, proceed);
    expect(proceed).not.toHaveBeenCalled();

    for (let i = 0; i < 6; i++) {
      now += 20;
      vi.advanceTimersByTime(20);
    }

    expect(controller.isReadyForFinalClose()).toBe(true);
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(win.getOpacity?.()).toBe(0);
  });

  it('broadcasts maximize and unmaximize window states cleanly', () => {
    const controller = new WindowTransitionController();
    const win = createMockWindow({ visible: true, maximized: true, opacity: 1 });

    controller.handleMaximizeChange(win, true);
    expect(win.events.at(-1)).toMatchObject({
      isMaximized: true,
      transition: 'maximize'
    });

    win.setMaximized(false);
    controller.handleMaximizeChange(win, false);
    expect(win.events.at(-1)).toMatchObject({
      isMaximized: false,
      transition: 'unmaximize'
    });
  });
});
