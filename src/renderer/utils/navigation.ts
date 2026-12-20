import { useUiStore } from '@renderer/stores/ui-store';

type Direction = 'back' | 'forward';

export function closeOverlay(): boolean {
  const ui = useUiStore.getState();
  if (ui.settingsOpen) ui.setSettingsOpen(false);
  else if (ui.authModalProvider) ui.closeAuthModal();
  else if (ui.lyricsOpen && ui.lyricsQueueOpen) ui.setLyricsQueueOpen(false);
  else if (ui.queueOpen) ui.setQueueOpen(false);
  else if (ui.lyricsOpen) ui.setLyricsOpen(false);
  else return false;
  return true;
}

export function navigateHistory(direction: Direction) {
  // Local menus and editors already consume Escape. Let them handle one layer first.
  const escape = new KeyboardEvent('keydown', {
    key: 'Escape', code: 'Escape', bubbles: true, cancelable: true
  });
  if (!(document.activeElement ?? document).dispatchEvent(escape) || closeOverlay()) return;
  const ui = useUiStore.getState();
  if (direction === 'back') ui.goBack();
  else ui.goForward();
}

export function installNavigation() {
  const key = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    if (!e.repeat) navigateHistory(e.key === 'ArrowLeft' ? 'back' : 'forward');
  };
  // A Windows side button can also reach Chromium as a mouse event.
  let last: { time: number; direction: Direction; native: boolean } | undefined;
  const side = (direction: Direction, native: boolean) => {
    const time = performance.now();
    if (last && last.native !== native && last.direction === direction && time - last.time < 180) {
      last = undefined;
      return;
    }
    last = { time, direction, native };
    navigateHistory(direction);
  };
  const pointer = (e: MouseEvent) => {
    const sideButton = e.button === 3 || e.button === 4;
    const arrow = e.button === 0 && e.target instanceof Element && e.target.closest('[data-navigation]');
    if (!sideButton && !arrow) return;
    e.stopPropagation();
    if (e.type === 'mousedown') {
      e.preventDefault();
      if (sideButton) side(e.button === 3 ? 'back' : 'forward', false);
    }
  };
  const off = window.qianliAPI.onNavigate?.((direction) => side(direction, true));
  window.addEventListener('keydown', key);
  window.addEventListener('pointerdown', pointer, true);
  window.addEventListener('mousedown', pointer, true);
  return () => {
    off?.();
    window.removeEventListener('keydown', key);
    window.removeEventListener('pointerdown', pointer, true);
    window.removeEventListener('mousedown', pointer, true);
  };
}
