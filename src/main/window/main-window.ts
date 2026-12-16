import path from 'node:path';
import { BrowserWindow, nativeTheme, shell } from 'electron';
import type { ThemeMode } from '@shared/types';
import { getAppWindowIcon } from './app-icon';

export function createMainWindow(initialTheme: ThemeMode = 'dark'): BrowserWindow {
  nativeTheme.themeSource = initialTheme;
  const appIcon = getAppWindowIcon();

  const win = new BrowserWindow({
    width: 1140,
    height: 720,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: '浅璃 · Glaze',
    ...(appIcon.isEmpty() ? {} : { icon: appIcon }),
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          void shell.openExternal(url);
        }
      } catch {
        // 忽略非法外部链接
      }
    }
    return { action: 'deny' };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}

export function applyWindowTheme(win: BrowserWindow | null, theme: ThemeMode): void {
  nativeTheme.themeSource = theme;
  if (win && !win.isDestroyed()) {
    win.setBackgroundMaterial('acrylic');
  }
}
