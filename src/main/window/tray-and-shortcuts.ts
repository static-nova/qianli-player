import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from 'electron';
import { IPC_CHANNELS, type MediaAction } from '@shared/ipc-channels';

const TRAY_SVG = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#182032"/><circle cx="16" cy="16" r="9" fill="none" stroke="#38bdf8" stroke-width="2.5"/><circle cx="16" cy="16" r="3" fill="#f8fafc"/></svg>'
).toString('base64')}`;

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

  const icon = nativeImage.createFromDataURL(TRAY_SVG);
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
