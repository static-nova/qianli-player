import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useUiStore, type NavigationEntry } from '@renderer/stores/ui-store';

// Keep outgoing views bound to their own history entry until React commits the next page.
const DisplayedEntry = createContext<NavigationEntry | null>(null);

export function useDisplayedEntry(): NavigationEntry {
  const displayed = useContext(DisplayedEntry);
  return useUiStore((s) => displayed ?? s.navHistory[s.navIndex]);
}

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
    // 页面转场中布局可能暂时收缩，下一帧重新校准，用户操作时立即让出控制。
    let frame = target > 0 ? requestAnimationFrame(() => {
      restore();
      frame = requestAnimationFrame(restore);
    }) : 0;
    const stop = () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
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
      <DisplayedEntry value={entry}>{children}</DisplayedEntry>
    </div>
  );
}
