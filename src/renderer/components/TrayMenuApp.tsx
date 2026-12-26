import { useEffect } from 'react';
import { installClickFeedback } from '@renderer/utils/click-feedback';
import type { TrayMenuCommand } from '@shared/ipc-channels';

function send(type: 'show-main-window' | 'quit-app' | 'close-menu') {
  const command: TrayMenuCommand = { type };
  window.qianliAPI?.sendTrayMenuCommand?.(command);
}

export function TrayMenuApp() {
  useEffect(() => {
    const offClickFeedback = installClickFeedback(document);
    const unsubscribe = window.qianliAPI?.onTrayMenuState?.(({ theme, windowMaterial, visible }) => {
      const root = document.documentElement;
      root.dataset.theme = theme;
      root.dataset.material = windowMaterial;
      if (!visible && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') send('close-menu');
    };
    window.addEventListener('keydown', onKeyDown);
    window.qianliAPI?.sendTrayMenuCommand?.({ type: 'ready' });
    return () => {
      offClickFeedback();
      unsubscribe?.();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div className="tray-menu" role="group" aria-label="浅璃托盘菜单" onContextMenu={(e) => e.preventDefault()}>
      <button type="button" data-btn="row" onClick={() => send('show-main-window')}>打开浅璃</button>
      <button type="button" data-btn="row" data-tone="danger" onClick={() => send('quit-app')}>退出</button>
    </div>
  );
}
