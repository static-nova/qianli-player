import { app, BrowserWindow, globalShortcut, Menu, Tray } from 'electron';
import { IPC_CHANNELS, type MediaAction } from '@shared/ipc-channels';
import { getTrayIcon } from './app-icon';

export function setupTrayAndShortcuts(
  getWindow: () => BrowserWindow | null,
  onQuit: () => void
): Tray {
  const sendAction = (action: MediaAction) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.EVENT_MEDIA_ACTION, action);
    }
  };

  const icon = getTrayIcon();
  if (icon.isEmpty()) {
    throw new Error('Failed to load tray icon image from resources/');
  }
  const tray = new Tray(icon);
  tray.setToolTip('浅璃 · Glaze');

  const showWindow = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const menu = Menu.buildFromTemplate([
    { label: '显示浅璃', click: showWindow },
    { type: 'separator' },
    { label: '播放 / 暂停', click: () => sendAction('play-pause') },
    { label: '上一首', click: () => sendAction('prev') },
    { label: '下一首', click: () => sendAction('next') },
    { type: 'separator' },
    {
      label: '退出浅璃',
      click: () => {
        onQuit();
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', showWindow);

  globalShortcut.register('MediaPlayPause', () => sendAction('play-pause'));
  globalShortcut.register('MediaNextTrack', () => sendAction('next'));
  globalShortcut.register('MediaPreviousTrack', () => sendAction('prev'));

  return tray;
}
