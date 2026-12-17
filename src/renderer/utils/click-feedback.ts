/**
 * 全局委托式点击微光反馈：
 * - 仅监听一次 document 的 pointerdown / keydown，零 React 重渲染、零 DOM 增删、零阻塞；
 * - 通过交替切换 data-pulse="a" | "b" 在合成器层重启 CSS 径向高光，避免强制同步回流（reflow）；
 * - 自动尊重 prefers-reduced-motion，并在禁用元素或非主键点击时跳过。
 */

const RIPPLE_SELECTOR = '.qianli-ripple';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isDisabledInteractive(el: HTMLElement): boolean {
  if (el.matches(':disabled')) return true;
  if (el.getAttribute('aria-disabled') === 'true') return true;
  return false;
}

export function triggerGlassPulse(
  el: HTMLElement,
  clientX?: number,
  clientY?: number
): boolean {
  if (prefersReducedMotion() || isDisabledInteractive(el)) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }

  const hasCoords =
    typeof clientX === 'number' &&
    typeof clientY === 'number' &&
    (clientX !== 0 || clientY !== 0);

  const relX = hasCoords ? Math.min(rect.width, Math.max(0, clientX - rect.left)) : rect.width / 2;
  const relY = hasCoords ? Math.min(rect.height, Math.max(0, clientY - rect.top)) : rect.height / 2;

  // 光晕直径随目标尺寸自适应：按钮更紧致，宽列表行不过分扩散
  const maxDim = Math.max(rect.width, rect.height);
  const size = Math.min(340, Math.max(76, Math.round(maxDim * 1.15)));

  el.style.setProperty('--rx', `${Math.round(relX)}px`);
  el.style.setProperty('--ry', `${Math.round(relY)}px`);
  el.style.setProperty('--rsize', `${size}px`);
  el.dataset.pulse = el.dataset.pulse === 'a' ? 'b' : 'a';
  return true;
}

export function installClickFeedback(doc: Document = document): () => void {
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const rawTarget = e.target;
    if (!(rawTarget instanceof Element)) return;
    const target = rawTarget.closest<HTMLElement>(RIPPLE_SELECTOR);
    if (!target) return;
    triggerGlassPulse(target, e.clientX, e.clientY);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
    const rawTarget = e.target;
    if (!(rawTarget instanceof Element)) return;
    const target = rawTarget.closest<HTMLElement>(RIPPLE_SELECTOR);
    if (!target) return;
    triggerGlassPulse(target);
  };

  doc.addEventListener('pointerdown', onPointerDown, { passive: true });
  doc.addEventListener('keydown', onKeyDown, { passive: true });

  return () => {
    doc.removeEventListener('pointerdown', onPointerDown);
    doc.removeEventListener('keydown', onKeyDown);
  };
}
