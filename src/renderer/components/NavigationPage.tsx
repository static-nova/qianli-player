import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { NavigationEntry } from '@renderer/stores/ui-store';

export function NavigationPage({ entry, children }: { entry: NavigationEntry; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = host.current;
    // PlaylistView already waits for its own paginated data before restoring.
    if (!node || entry.view === 'playlist') return;
    const target = entry.scrollTop ?? 0;
    const restore = () => {
      const page = node.querySelector<HTMLElement>(':scope > .overflow-y-auto');
      if (!page) return false;
      page.scrollTop = target;
      return page.scrollTop >= target - 1;
    };
    const observer = new MutationObserver(() => {
      if (restore()) observer.disconnect();
    });
    if (!restore()) observer.observe(node, { childList: true, subtree: true });
    const stop = () => observer.disconnect();
    node.addEventListener('wheel', stop);
    node.addEventListener('pointerdown', stop);
    return () => {
      stop();
      node.removeEventListener('wheel', stop);
      node.removeEventListener('pointerdown', stop);
    };
  }, [entry]);

  return (
    <div ref={host} className="qianli-view-enter h-full w-full" onScrollCapture={(e) => {
      const el = e.target;
      if (el instanceof HTMLElement && el.parentElement === host.current && entry.view !== 'playlist') {
        entry.scrollTop = el.scrollTop;
      }
    }}>
      {children}
    </div>
  );
}
