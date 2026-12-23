import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react';

export function useSlidingIndicator(
  containerRef?: RefObject<HTMLElement | null>,
  activeSelector = '[data-active="true"]'
) {
  const pill = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = pill.current;
    const host = containerRef?.current ?? el?.parentElement;
    if (!host || !el) return;
    const active = host.querySelector<HTMLElement>(activeSelector);
    if (!active) {
      el.hidden = true;
      return;
    }
    const measure = () => {
      // offset coordinates ignore transient press scales and parent animations.
      const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = active;
      el.hidden = !w || !h;
      if (el.hidden) return;
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      el.style.width = w + 'px';
      el.style.height = h + 'px';
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    for (const child of host.children) {
      if (child !== el) observer.observe(child);
    }
    return () => observer.disconnect();
  });
  return pill;
}

export function SlidingPill({ selector, className = '', style }: {
  selector?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useSlidingIndicator(undefined, selector);
  return <span ref={ref} aria-hidden="true" className={`glaze-sliding-pill ${className}`} style={style} />;
}
