import { app, BrowserWindow, globalShortcut, type Tray } from 'electron';
import { registerIpcHandlers } from './ipc/register-handlers';
import { NeteaseProvider } from './providers/netease/netease-provider';
import { QishuiProvider } from './providers/qishui/qishui-provider';
import { QishuiSessionManager } from './providers/qishui/qishui-session';
import { ProviderRegistry } from './providers/registry';
import { AudioProxyServer } from './proxy/audio-proxy';
import { CredentialStore } from './storage/credential-store';
import { StateStore } from './storage/state-store';
import { createMainWindow } from './window/main-window';
import { setupTrayAndShortcuts } from './window/tray-and-shortcuts';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

const audioProxy = new AudioProxyServer();
const qishuiSession = new QishuiSessionManager();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    await audioProxy.start();

    const credentialStore = new CredentialStore();
    const stateStore = new StateStore();
    const savedState = stateStore.load();

    const netease = new NeteaseProvider(credentialStore);
    const qishui = new QishuiProvider(credentialStore, qishuiSession);
    const registry = new ProviderRegistry(netease, qishui);

    registerIpcHandlers({
      getWindow: () => mainWindow,
      registry,
      audioProxy,
      stateStore
    });

    mainWindow = createMainWindow(savedState?.theme ?? 'dark');
    mainWindow.on('close', (event) => {
      if (!isQuitting) {
        event.preventDefault();
        mainWindow?.hide();
      }
    });

    tray = setupTrayAndShortcuts(
      () => mainWindow,
      () => {
        isQuitting = true;
      }
    );
  }).catch((err) => {
    console.error('[qianli] startup failed:', err);
    app.quit();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    qishuiSession.destroyBridge();
    void audioProxy.stop();
    tray?.destroy();
  });
}
