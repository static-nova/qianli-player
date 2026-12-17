import { app, BrowserWindow, Menu, Tray } from 'electron';
import { IPC_CHANNELS, type MediaAction } from '@shared/ipc-channels';
import { getFallbackTrayIcon, getTrayIcon } from './app-icon';

/**
 * 初始化系统托盘菜单（不再无条件抢占全局媒体快捷键，由 Chromium SMTC 协同管理）。
 * 若托盘图标资源缺失则自动降级为内嵌兜底图标；若托盘创建失败则降级返回 null，不阻断主窗口启动。
 * 单击与双击托盘图标均触发 showWindow 恢复并前置主窗口。
 */
export function setupTrayAndShortcuts(
  getWindow: () => BrowserWindow | null,
  showWindow: () => void,
  onQuit: () => void
): Tray | null {
  const sendAction = (action: MediaAction) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.EVENT_MEDIA_ACTION, action);
    }
  };

  let icon = getTrayIcon();
  if (icon.isEmpty()) {
    console.warn('[qianli] Failed to load tray icon from resources/; using embedded fallback icon.');
    icon = getFallbackTrayIcon();
  }
  if (icon.isEmpty()) {
    console.warn('[qianli] Fallback tray icon is empty; skipping system tray setup.');
    return null;
  }

  let tray: Tray;
  try {
    tray = new Tray(icon);
  } catch (err) {
    console.warn('[qianli] Failed to create system tray; continuing without tray:', err);
    return null;
  }

  tray.setToolTip('浅璃 · Glaze');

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
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);

  return tray;
}
