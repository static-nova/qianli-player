// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installClickFeedback,
  KEY_ENTER_PRESS_MS,
  MIN_PRESS_MS,
  triggerGlassPulse
} from '@renderer/utils/click-feedback';

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches }))
  );
}

function mockButtonRect(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number }
) {
  el.getBoundingClientRect = () =>
    ({
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({})
    }) as DOMRect;
}

function dispatchPointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  opts: {
    button?: number;
    isPrimary?: boolean;
    pointerId?: number;
    clientX?: number;
    clientY?: number;
  } = {}
) {
  const evt = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: opts.button ?? 0,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0
  });
  Object.defineProperty(evt, 'isPrimary', { value: opts.isPrimary ?? true });
  Object.defineProperty(evt, 'pointerId', { value: opts.pointerId ?? 1 });
  target.dispatchEvent(evt);
}

describe('triggerGlassPulse (adaptive size & zero-reflow pulse)', () => {
  beforeEach(() => {
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clamps pointer coords, adapts size by button geometry, and alternates a/b', () => {
    const standard = document.createElement('button');
    mockButtonRect(standard, { left: 100, top: 50, width: 120, height: 40 });

    expect(triggerGlassPulse(standard, 130, 68)).toBe(true);
    expect(standard.style.getPropertyValue('--rx')).toBe('30px');
    expect(standard.style.getPropertyValue('--ry')).toBe('18px');
    expect(standard.style.getPropertyValue('--rsize')).toBe('138px');
    expect(standard.dataset.pulse).toBe('a');

    // 连续触发交替为 b 并钳制越界坐标
    expect(triggerGlassPulse(standard, 500, -10)).toBe(true);
    expect(standard.style.getPropertyValue('--rx')).toBe('120px');
    expect(standard.style.getPropertyValue('--ry')).toBe('0px');
    expect(standard.dataset.pulse).toBe('b');

    // 键盘居中触发
    expect(triggerGlassPulse(standard)).toBe(true);
    expect(standard.style.getPropertyValue('--rx')).toBe('60px');
    expect(standard.style.getPropertyValue('--ry')).toBe('20px');
    expect(standard.dataset.pulse).toBe('a');

    // 小图标按钮收敛光晕尺寸（不再 76px 过曝）
    const tinyIcon = document.createElement('button');
    tinyIcon.dataset.btn = 'icon';
    mockButtonRect(tinyIcon, { left: 0, top: 0, width: 24, height: 24 });
    expect(triggerGlassPulse(tinyIcon, 12, 12)).toBe(true);
    expect(tinyIcon.style.getPropertyValue('--rsize')).toBe('35px');

    // 宽列表行限制光斑上限
    const wideRow = document.createElement('div');
    wideRow.setAttribute('role', 'button');
    mockButtonRect(wideRow, { left: 0, top: 0, width: 640, height: 52 });
    expect(triggerGlassPulse(wideRow, 200, 26)).toBe(true);
    expect(wideRow.style.getPropertyValue('--rsize')).toBe('177px');
  });

  it('skips disabled, aria-disabled, ghost/switch/off ripple, and reduced motion', () => {
    const disabled = document.createElement('button');
    disabled.disabled = true;
    mockButtonRect(disabled, { left: 0, top: 0, width: 80, height: 32 });
    expect(triggerGlassPulse(disabled, 20, 16)).toBe(false);
    expect(disabled.dataset.pulse).toBeUndefined();

    const ariaDisabled = document.createElement('button');
    ariaDisabled.setAttribute('aria-disabled', 'true');
    mockButtonRect(ariaDisabled, { left: 0, top: 0, width: 80, height: 32 });
    expect(triggerGlassPulse(ariaDisabled, 20, 16)).toBe(false);

    const ghost = document.createElement('button');
    ghost.dataset.btn = 'ghost';
    mockButtonRect(ghost, { left: 0, top: 0, width: 80, height: 24 });
    expect(triggerGlassPulse(ghost, 20, 12)).toBe(false);

    const sw = document.createElement('button');
    sw.setAttribute('role', 'switch');
    mockButtonRect(sw, { left: 0, top: 0, width: 42, height: 24 });
    expect(triggerGlassPulse(sw, 20, 12)).toBe(false);

    const rippleOff = document.createElement('button');
    rippleOff.dataset.ripple = 'off';
    mockButtonRect(rippleOff, { left: 0, top: 0, width: 80, height: 32 });
    expect(triggerGlassPulse(rippleOff, 20, 16)).toBe(false);

    stubReducedMotion(true);
    const normal = document.createElement('button');
    mockButtonRect(normal, { left: 0, top: 0, width: 80, height: 32 });
    expect(triggerGlassPulse(normal, 20, 16)).toBe(false);
    expect(normal.dataset.pulse).toBeUndefined();
  });
});

describe('installClickFeedback (full press/cancel/release/keyboard lifecycle)', () => {
  let cleanup: (() => void) | null = null;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    host = document.createElement('div');
    document.body.appendChild(host);
    cleanup = installClickFeedback(document);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('guarantees minimum press commit on fast tap and pulses cleanly on release', () => {
    const btn = document.createElement('button');
    mockButtonRect(btn, { left: 10, top: 10, width: 100, height: 36 });
    host.appendChild(btn);

    dispatchPointer(btn, 'pointerdown', { clientX: 40, clientY: 24 });
    expect(btn.dataset.press).toBe('down');
    expect(btn.dataset.pulse).toBeUndefined();
    expect(btn.style.getPropertyValue('--rx')).toBe('30px');

    // 20ms 闪电快击：松手后仍驻留按压态至 MIN_PRESS_MS 再弹回放光
    vi.advanceTimersByTime(20);
    dispatchPointer(btn, 'pointerup', { clientX: 40, clientY: 24 });
    expect(btn.dataset.press).toBe('down');
    expect(btn.dataset.pulse).toBeUndefined();

    vi.advanceTimersByTime(MIN_PRESS_MS - 20);
    expect(btn.dataset.press).toBeUndefined();
    expect(btn.dataset.pulse).toBe('a');
  });

  it('keeps hold glow alive during long press and commits immediately on release', () => {
    const btn = document.createElement('button');
    mockButtonRect(btn, { left: 0, top: 0, width: 96, height: 36 });
    host.appendChild(btn);

    dispatchPointer(btn, 'pointerdown', { clientX: 30, clientY: 18 });
    vi.advanceTimersByTime(500);
    expect(btn.dataset.press).toBe('down');
    expect(btn.dataset.pulse).toBeUndefined();

    dispatchPointer(btn, 'pointerup', { clientX: 30, clientY: 18 });
    expect(btn.dataset.press).toBeUndefined();
    expect(btn.dataset.pulse).toBe('a');
  });

  it('cancels press without release ripple when pointer drags out or native drag starts', () => {
    const btn = document.createElement('button');
    mockButtonRect(btn, { left: 50, top: 50, width: 80, height: 32 });
    host.appendChild(btn);

    // 拖出边界 + 4px 容差 -> 立即撤销按压且不放波纹
    dispatchPointer(btn, 'pointerdown', { clientX: 70, clientY: 60 });
    expect(btn.dataset.press).toBe('down');
    dispatchPointer(document, 'pointermove', { clientX: 200, clientY: 60 });
    expect(btn.dataset.press).toBe('cancel');
    dispatchPointer(document, 'pointerup', { clientX: 200, clientY: 60 });
    expect(btn.dataset.press).toBeUndefined();
    expect(btn.dataset.pulse).toBeUndefined();

    // 触发原生拖拽（如侧栏歌单排序）-> 取消按压态
    dispatchPointer(btn, 'pointerdown', { clientX: 70, clientY: 60 });
    btn.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(btn.dataset.press).toBe('cancel');
    btn.dispatchEvent(new Event('dragend', { bubbles: true }));
    expect(btn.dataset.press).toBeUndefined();
    expect(btn.dataset.pulse).toBeUndefined();
  });

  it('synchronizes Space hold/release and Enter tap on keyboard, while ignoring inputs', () => {
    const btn = document.createElement('button');
    mockButtonRect(btn, { left: 0, top: 0, width: 100, height: 36 });
    host.appendChild(btn);

    // Space 按住下沉，松开回弹并居中绽光
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(btn.dataset.press).toBe('down');
    expect(btn.style.getPropertyValue('--rx')).toBe('50px');
    vi.advanceTimersByTime(100);
    btn.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
    expect(btn.dataset.press).toBeUndefined();
    expect(btn.dataset.pulse).toBe('a');

    // Enter 触发完整短按驻留与回弹交替至 b
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(btn.dataset.press).toBe('down');
    vi.advanceTimersByTime(KEY_ENTER_PRESS_MS);
    expect(btn.dataset.press).toBeUndefined();
    expect(btn.dataset.pulse).toBe('b');

    // 输入框内的按键不会误触发外层按钮反馈
    const wrap = document.createElement('div');
    wrap.setAttribute('role', 'button');
    mockButtonRect(wrap, { left: 0, top: 0, width: 200, height: 40 });
    const input = document.createElement('input');
    wrap.appendChild(input);
    host.appendChild(wrap);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(wrap.dataset.press).toBeUndefined();
  });

  it('isolates nested inner buttons from parent row and supports rapid repeated clicks', () => {
    const row = document.createElement('div');
    row.setAttribute('role', 'button');
    mockButtonRect(row, { left: 0, top: 0, width: 400, height: 48 });
    const inner = document.createElement('button');
    mockButtonRect(inner, { left: 360, top: 10, width: 28, height: 28 });
    row.appendChild(inner);
    host.appendChild(row);

    dispatchPointer(inner, 'pointerdown', { clientX: 374, clientY: 24 });
    expect(inner.dataset.press).toBe('down');
    expect(row.dataset.press).toBeUndefined();

    // 连续快点两次：第二次按下中断第一次的释放定时器并正常交替光晕
    vi.advanceTimersByTime(15);
    dispatchPointer(inner, 'pointerup', { clientX: 374, clientY: 24 });
    vi.advanceTimersByTime(20);
    dispatchPointer(inner, 'pointerdown', { clientX: 374, clientY: 24 });
    expect(inner.dataset.press).toBe('down');
    vi.advanceTimersByTime(90);
    dispatchPointer(inner, 'pointerup', { clientX: 374, clientY: 24 });
    expect(inner.dataset.press).toBeUndefined();
    expect(inner.dataset.pulse).toBe('a');

    dispatchPointer(inner, 'pointerdown', { clientX: 374, clientY: 24 });
    vi.advanceTimersByTime(90);
    dispatchPointer(inner, 'pointerup', { clientX: 374, clientY: 24 });
    expect(inner.dataset.pulse).toBe('b');
  });

  it('preserves instant press state without ripple under reduced motion and on ghost/switch tiers', () => {
    const ghost = document.createElement('button');
    ghost.dataset.btn = 'ghost';
    mockButtonRect(ghost, { left: 0, top: 0, width: 80, height: 24 });
    host.appendChild(ghost);

    dispatchPointer(ghost, 'pointerdown', { clientX: 20, clientY: 12 });
    expect(ghost.dataset.press).toBe('down');
    vi.advanceTimersByTime(90);
    dispatchPointer(ghost, 'pointerup', { clientX: 20, clientY: 12 });
    expect(ghost.dataset.press).toBeUndefined();
    expect(ghost.dataset.pulse).toBeUndefined();

    stubReducedMotion(true);
    const regular = document.createElement('button');
    mockButtonRect(regular, { left: 0, top: 0, width: 100, height: 36 });
    host.appendChild(regular);

    dispatchPointer(regular, 'pointerdown', { clientX: 30, clientY: 18 });
    expect(regular.dataset.press).toBe('down');
    expect(regular.style.getPropertyValue('--rx')).toBe('');
    dispatchPointer(regular, 'pointerup', { clientX: 30, clientY: 18 });
    // 减动效下松手零延迟清除，不触发光晕
    expect(regular.dataset.press).toBeUndefined();
    expect(regular.dataset.pulse).toBeUndefined();
  });
});
