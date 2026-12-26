/**
 * 全局委托式琉璃点击反馈控制器（零 React 重渲染、零 DOM 增删、零阻塞）：
 * - 统一覆盖主窗、桌面歌词窗与托盘菜单窗的所有交互按钮；
 * - 完整物理闭环：按下瞬时落点聚光 → 最小按压驻留（防快击吞动画）→ 拖离/拖拽自动撤销 → 松手弹簧回弹与微光绽放；
 * - 键盘 Enter / Space 与鼠标手势完全同构；
 * - 尊重 prefers-reduced-motion（保留即时底色压实，跳过缩放与光晕）及 :disabled / aria-disabled。
 */

export const MIN_PRESS_MS = 75;
export const KEY_ENTER_PRESS_MS = 80;
const POINTER_CANCEL_SLOP_PX = 4;

const INTERACTIVE_SELECTOR = [
  'button',
  '[role="button"]',
  '[role="switch"]',
  '[data-btn]',
  '.qianli-ripple',
  '.qianli-press',
  '.qianli-press-icon',
  '.qianli-press-win',
  '.qianli-press-row',
  '.qianli-nav-item',
  '.qianli-card-fab',
  '.am-btn-primary',
  '.am-btn-secondary',
  '.home-cta-brand',
  '.am-switch',
  '.am-grabber-btn'
].join(', ');

const NO_RIPPLE_TIERS = new Set(['ghost', 'switch', 'none']);

const lastPulseToken = new WeakMap<HTMLElement, 'a' | 'b'>();

interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface ActivePointerPress {
  el: HTMLElement;
  pointerId: number;
  downAt: number;
  clientX: number;
  clientY: number;
  rect: RectBounds;
  cancelled: boolean;
}

interface ActiveKeyPress {
  el: HTMLElement;
  downAt: number;
}

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isDisabledInteractive(el: HTMLElement): boolean {
  if (typeof el.matches === 'function' && el.matches(':disabled')) return true;
  if (el.getAttribute?.('aria-disabled') === 'true') return true;
  if (el.dataset?.btn === 'none' || el.dataset?.press === 'none') return true;
  return false;
}

function isRippleAllowed(el: HTMLElement): boolean {
  if (el.dataset?.ripple === 'off') return false;
  const tier = el.dataset?.btn;
  if (tier && NO_RIPPLE_TIERS.has(tier)) return false;
  if (el.getAttribute?.('role') === 'switch' && el.dataset?.ripple !== 'on') return false;
  const cl = el.classList;
  if (
    cl &&
    (cl.contains('am-switch') ||
      cl.contains('qianli-settings-switch') ||
      cl.contains('am-grabber-btn'))
  ) {
    return false;
  }
  return true;
}

function isEditableKeyboardTarget(rawTarget: EventTarget | null): boolean {
  if (!(rawTarget instanceof HTMLElement)) return false;
  if (rawTarget.isContentEditable) return true;
  const tag = rawTarget.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (rawTarget as HTMLInputElement).type;
    return type !== 'button' && type !== 'submit' && type !== 'reset';
  }
  return false;
}

function readRect(el: HTMLElement): RectBounds | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const right = typeof r.right === 'number' ? r.right : r.left + r.width;
  const bottom = typeof r.bottom === 'number' ? r.bottom : r.top + r.height;
  return { left: r.left, top: r.top, right, bottom, width: r.width, height: r.height };
}

function computeRippleSize(rect: RectBounds): number {
  const maxDim = Math.max(rect.width, rect.height);
  const minDim = Math.min(rect.width, rect.height);
  if (maxDim <= 48) {
    // 紧凑图标按钮收敛光晕尺寸，避免整圆白屏过曝
    return Math.max(30, Math.round(maxDim * 1.45));
  }
  if (rect.width > rect.height * 3.2) {
    // 宽列表行 / 侧栏导航项限制扩散上限，克制不抢文字视线
    return Math.min(220, Math.max(88, Math.round(minDim * 3.4)));
  }
  return Math.min(240, Math.max(72, Math.round(maxDim * 1.15)));
}

function writeOriginVars(
  el: HTMLElement,
  rect: RectBounds,
  clientX?: number,
  clientY?: number
): void {
  const hasCoords =
    typeof clientX === 'number' &&
    typeof clientY === 'number' &&
    (clientX !== 0 || clientY !== 0);

  const relX = hasCoords ? Math.min(rect.width, Math.max(0, clientX - rect.left)) : rect.width / 2;
  const relY = hasCoords ? Math.min(rect.height, Math.max(0, clientY - rect.top)) : rect.height / 2;
  const size = computeRippleSize(rect);

  el.style.setProperty('--rx', `${Math.round(relX)}px`);
  el.style.setProperty('--ry', `${Math.round(relY)}px`);
  el.style.setProperty('--rsize', `${size}px`);
}

function isWithinSlop(rect: RectBounds, clientX: number, clientY: number): boolean {
  return (
    clientX >= rect.left - POINTER_CANCEL_SLOP_PX &&
    clientX <= rect.right + POINTER_CANCEL_SLOP_PX &&
    clientY >= rect.top - POINTER_CANCEL_SLOP_PX &&
    clientY <= rect.bottom + POINTER_CANCEL_SLOP_PX
  );
}

function resolveInteractiveTarget(rawTarget: EventTarget | null): HTMLElement | null {
  if (!(rawTarget instanceof Element)) return null;
  return rawTarget.closest<HTMLElement>(INTERACTIVE_SELECTOR);
}

function clearTransientPress(el: HTMLElement): void {
  if (el.dataset.press === 'down' || el.dataset.press === 'cancel') {
    delete el.dataset.press;
  }
}

export function triggerGlassPulse(
  el: HTMLElement,
  clientX?: number,
  clientY?: number
): boolean {
  if (prefersReducedMotion() || isDisabledInteractive(el) || !isRippleAllowed(el)) {
    return false;
  }

  const rect = readRect(el);
  if (!rect) {
    return false;
  }

  writeOriginVars(el, rect, clientX, clientY);
  const prev = lastPulseToken.get(el) ?? (el.dataset.pulse === 'a' ? 'a' : el.dataset.pulse === 'b' ? 'b' : undefined);
  const next: 'a' | 'b' = prev === 'a' ? 'b' : 'a';
  lastPulseToken.set(el, next);
  el.dataset.pulse = next;
  return true;
}

export function installClickFeedback(doc: Document = document): () => void {
  let activePointer: ActivePointerPress | null = null;
  let activeKey: ActiveKeyPress | null = null;
  const pendingTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();

  const clearElementTimer = (el: HTMLElement) => {
    const id = pendingTimers.get(el);
    if (id !== undefined) {
      clearTimeout(id);
      pendingTimers.delete(el);
      activeTimers.delete(id);
    }
  };

  const scheduleElementTimer = (el: HTMLElement, delayMs: number, fn: () => void) => {
    clearElementTimer(el);
    const id = setTimeout(() => {
      pendingTimers.delete(el);
      activeTimers.delete(id);
      fn();
    }, delayMs);
    pendingTimers.set(el, id);
    activeTimers.add(id);
  };

  const beginPress = (el: HTMLElement, clientX?: number, clientY?: number): RectBounds | null => {
    const rect = readRect(el);
    if (!rect) return null;
    clearElementTimer(el);
    delete el.dataset.pulse;
    if (!prefersReducedMotion() && isRippleAllowed(el)) {
      writeOriginVars(el, rect, clientX, clientY);
    }
    el.dataset.press = 'down';
    return rect;
  };

  const commitRelease = (el: HTMLElement, clientX?: number, clientY?: number) => {
    clearTransientPress(el);
    if (el.isConnected === false || isDisabledInteractive(el)) return;
    if (!prefersReducedMotion() && isRippleAllowed(el)) {
      triggerGlassPulse(el, clientX, clientY);
    }
  };

  const scheduleConfirmedRelease = (
    el: HTMLElement,
    downAt: number,
    clientX?: number,
    clientY?: number
  ) => {
    if (prefersReducedMotion()) {
      clearTransientPress(el);
      return;
    }
    const remaining = MIN_PRESS_MS - (now() - downAt);
    if (remaining > 4) {
      scheduleElementTimer(el, Math.ceil(remaining), () => {
        commitRelease(el, clientX, clientY);
      });
    } else {
      commitRelease(el, clientX, clientY);
    }
  };

  const cancelPointer = (markCancelAttr: boolean) => {
    if (!activePointer) return;
    const prev = activePointer;
    if (markCancelAttr) {
      prev.cancelled = true;
      if (prev.el.dataset.press === 'down') {
        prev.el.dataset.press = 'cancel';
      }
    } else {
      clearTransientPress(prev.el);
      activePointer = null;
    }
  };

  const cancelKey = () => {
    if (!activeKey) return;
    clearTransientPress(activeKey.el);
    activeKey = null;
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const target = resolveInteractiveTarget(e.target);
    if (!target || isDisabledInteractive(target)) return;

    if (activePointer && activePointer.el !== target) {
      clearTransientPress(activePointer.el);
      activePointer = null;
    }

    const rect = beginPress(target, e.clientX, e.clientY);
    if (!rect) return;

    activePointer = {
      el: target,
      pointerId: e.pointerId,
      downAt: now(),
      clientX: e.clientX,
      clientY: e.clientY,
      rect,
      cancelled: false
    };
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!activePointer || e.pointerId !== activePointer.pointerId || activePointer.cancelled) {
      return;
    }
    if (!isWithinSlop(activePointer.rect, e.clientX, e.clientY)) {
      cancelPointer(true);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!activePointer || e.pointerId !== activePointer.pointerId) return;
    const press = activePointer;
    activePointer = null;

    if (
      press.cancelled ||
      press.el.isConnected === false ||
      isDisabledInteractive(press.el) ||
      !isWithinSlop(press.rect, e.clientX, e.clientY)
    ) {
      clearTransientPress(press.el);
      return;
    }

    scheduleConfirmedRelease(press.el, press.downAt, e.clientX, e.clientY);
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (!activePointer || e.pointerId !== activePointer.pointerId) return;
    cancelPointer(false);
  };

  const onDragStart = () => {
    // 原生拖拽（如侧栏歌单排序）起手时立即撤销按压态，防止节点卡在缩放状态
    cancelPointer(true);
  };

  const onDragEnd = () => {
    cancelPointer(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (isEditableKeyboardTarget(e.target)) return;

    const target = resolveInteractiveTarget(e.target);
    if (!target || isDisabledInteractive(target)) return;

    const rect = beginPress(target);
    if (!rect) return;

    if (e.key === ' ') {
      if (activeKey && activeKey.el !== target) {
        clearTransientPress(activeKey.el);
      }
      activeKey = { el: target, downAt: now() };
      return;
    }

    // Enter 键即时触发一次完整按压驻留与居中回弹释放
    const holdMs = prefersReducedMotion() ? 45 : KEY_ENTER_PRESS_MS;
    scheduleElementTimer(target, holdMs, () => {
      commitRelease(target);
    });
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key !== ' ' || !activeKey) return;
    const keyPress = activeKey;
    activeKey = null;

    if (keyPress.el.isConnected === false || isDisabledInteractive(keyPress.el)) {
      clearTransientPress(keyPress.el);
      return;
    }
    scheduleConfirmedRelease(keyPress.el, keyPress.downAt);
  };

  const onFocusOut = (e: FocusEvent) => {
    if (!activeKey) return;
    if (e.target === activeKey.el) {
      cancelKey();
    }
  };

  const onWindowBlur = () => {
    cancelPointer(false);
    cancelKey();
  };

  doc.addEventListener('pointerdown', onPointerDown, { passive: true });
  doc.addEventListener('pointermove', onPointerMove, { passive: true });
  doc.addEventListener('pointerup', onPointerUp, { passive: true });
  doc.addEventListener('pointercancel', onPointerCancel, { passive: true });
  doc.addEventListener('dragstart', onDragStart, { passive: true });
  doc.addEventListener('dragend', onDragEnd, { passive: true });
  doc.addEventListener('keydown', onKeyDown, { passive: true });
  doc.addEventListener('keyup', onKeyUp, { passive: true });
  doc.addEventListener('focusout', onFocusOut, { passive: true });
  doc.defaultView?.addEventListener('blur', onWindowBlur, { passive: true });

  return () => {
    doc.removeEventListener('pointerdown', onPointerDown);
    doc.removeEventListener('pointermove', onPointerMove);
    doc.removeEventListener('pointerup', onPointerUp);
    doc.removeEventListener('pointercancel', onPointerCancel);
    doc.removeEventListener('dragstart', onDragStart);
    doc.removeEventListener('dragend', onDragEnd);
    doc.removeEventListener('keydown', onKeyDown);
    doc.removeEventListener('keyup', onKeyUp);
    doc.removeEventListener('focusout', onFocusOut);
    doc.defaultView?.removeEventListener('blur', onWindowBlur);
    cancelPointer(false);
    cancelKey();
    for (const id of activeTimers) {
      clearTimeout(id);
    }
    activeTimers.clear();
  };
}
