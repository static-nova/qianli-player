import { createResilientFetch } from './system/resilient-fetch';
import createScanWorker from './local/scan-worker?nodeWorker';
import path from 'node:path';
import { app, BrowserWindow, globalShortcut, nativeTheme, session, type Tray } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import {
  DEFAULT_APP_SETTINGS,
  sanitizeAppSettings,
  sanitizeDesktopLyricsFontSize
} from '@shared/settings';
import type {
  CloseAction,
  DesktopLyricsBounds,
  DesktopLyricsSettingsPatch,
  ThemeMode,
  ThemePreference,
  WindowMaterial
} from '@shared/types';
import { registerIpcHandlers } from './ipc/register-handlers';
import { LocalLibrary } from './local/local-library';
import { NeteaseProvider } from './providers/netease/netease-provider';
import { QQProvider } from './providers/qq/qq-provider';
import { ProviderRegistry } from './providers/registry';
import { AudioDiskCache } from './proxy/audio-cache';
import { AudioProxyServer } from './proxy/audio-proxy';
import { CredentialStore } from './storage/credential-store';
import { sanitizeThemeMode, StateStore } from './storage/state-store';
import { AppLogger } from './system/logger';
import { AppUpdater } from './system/updater';
import { DesktopLyricsController } from './window/desktop-lyrics-window';
import {
  applyWindowMaterial,
  createMainWindow,
  hideWindowToTray,
  isAllowedAppNavigation,
  prepareAnimatedWindowClose,
  resolveEffectiveTheme,
  resolveTrustedDevRendererUrl,
  revealWindow
} from './window/main-window';
import { TrayMenuController } from './window/tray-menu-window';
import {
  setupTrayAndShortcuts,
  showNativeTrayMenu,
  syncGlobalMediaShortcuts,
  updateTrayDesktopLyricsState,
  updateTrayState
} from './window/tray-and-shortcuts';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let windowsReady = false;
let isQuitting = false;
let audioProxyStopped = false;
let quitWatchdog: ReturnType<typeof setTimeout> | null = null;
let runtimeCloseAction: CloseAction = 'tray';
let runtimeThemePreference: ThemePreference = 'dark';
let runtimeWindowMaterial: WindowMaterial = 'acrylic';
let runtimeDesktopLyricsLocked = false;
let runtimeDesktopLyricsFontSize = DEFAULT_APP_SETTINGS.desktopLyricsFontSize;
let runtimeDesktopLyricsBounds: DesktopLyricsBounds | undefined;

const QUIT_WATCHDOG_MS = 6000;
const PROXY_STOP_TIMEOUT_MS = 2500;

let audioProxy: AudioProxyServer | null = null;
let stateStoreRef: StateStore | null = null;

function notifyMainDesktopLyricsSettings(patch: DesktopLyricsSettingsPatch): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(IPC_CHANNELS.EVENT_DESKTOP_LYRICS_SETTINGS, patch);
  }
}

const desktopLyrics = new DesktopLyricsController({
  onBoundsChanged: (bounds) => {
    runtimeDesktopLyricsBounds = bounds;
    notifyMainDesktopLyricsSettings({ bounds });
  },
  onOpenChanged: (enabled) => {
    updateTrayDesktopLyricsState(tray, {
      enabled,
      locked: runtimeDesktopLyricsLocked
    });
    notifyMainDesktopLyricsSettings({ enabled });
  },
  onLockedChanged: (locked) => {
    runtimeDesktopLyricsLocked = locked;
    updateTrayDesktopLyricsState(tray, {
      enabled: desktopLyrics.isOpen(),
      locked
    });
    notifyMainDesktopLyricsSettings({ locked });
  }
});

const trayMenu = new TrayMenuController({
  onLoadFailure: () => {
    if (tray) showNativeTrayMenu(tray);
  }
});

function configureSessionSecurity(audioProxyPort: number): void {
  // 默认拒绝一切未显式授权的浏览器敏感权限（麦克风、摄像头、通知、定位等）
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  // 非开发服务器环境注入严格生产 CSP，避免破坏 Vite HMR；同时仅在应用内部会话中
  // 为本地音频代理补充 CORS 响应头，供 Web Audio API 安全读取音频帧而不对外暴露通配 CORS
  const trustedDevUrl = resolveTrustedDevRendererUrl();
  const isDevServer = trustedDevUrl !== null;
  const allowedAudioCorsOrigin = trustedDevUrl ? trustedDevUrl.origin : '*';
  const audioProxyPrefix = audioProxyPort > 0 ? `http://127.0.0.1:${audioProxyPort}/stream/` : '';
  const coverProxyPrefix = audioProxyPort > 0 ? `http://127.0.0.1:${audioProxyPort}/cover/` : '';
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: http://127.0.0.1:* data: blob:",
    'media-src http://127.0.0.1:*',
    "connect-src 'self' https:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'"
  ].join('; ');

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (audioProxyPrefix && details.url.startsWith(audioProxyPrefix)) {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Access-Control-Allow-Origin': [allowedAudioCorsOrigin],
          'Access-Control-Expose-Headers': ['Content-Length, Content-Range, Accept-Ranges']
        }
      });
      return;
    }
    if (coverProxyPrefix && details.url.startsWith(coverProxyPrefix)) {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Access-Control-Allow-Origin': [allowedAudioCorsOrigin]
        }
      });
      return;
    }
    if (!isDevServer && (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame')) {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp]
        }
      });
      return;
    }
    callback({ responseHeaders: details.responseHeaders });
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // 裁剪未使用的 Chromium 后台网络/路由/翻译/预备渲染进程特性以压低常驻内存与冷启开销
  app.commandLine.appendSwitch(
    'disable-features',
    'MediaRouter,AutofillServerCommunication,OptimizationHints,InterestFeedContentSuggestions,Translate,SpareRendererForSitePerProcess'
  );
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-sync');
  app.commandLine.appendSwitch('no-default-browser-check');
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256');

  if (process.platform === 'win32') {
    // 锁定 Windows 色彩空间为标准 sRGB，避免含 HDR 增益图的歌单封面在 Windows 11 HDR 显示器下触发 DXGI 交换链切换导致网易云与 QQ 分区明暗不一致
    app.commandLine.appendSwitch('force-color-profile', 'srgb');
    // 显式绑定 AUMID，确保 Windows 任务栏图标与运行中窗口关联一致
    app.setAppUserModelId('com.qianli.player');
  }

  const logger = new AppLogger();
  logger.installGlobalHooks();
  const appUpdater = new AppUpdater({
    logger,
    onProgress: (progress) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.EVENT_UPDATE_PROGRESS, progress);
      }
    }
  });

  // 全局加固所有 WebContents：禁止附加 <webview>，拦截非应用源导航
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
    contents.on('will-navigate', (event, url) => {
      if (!isAllowedAppNavigation(url)) {
        event.preventDefault();
      }
    });
  });

  app.on('second-instance', () => {
    showMainWindow();
  });

  function createAndBindMainWindow(startHidden = false): BrowserWindow {
    const win = createMainWindow({
      localCoverPort: audioProxy?.getPort(),
      themePreference: runtimeThemePreference,
      windowMaterial: runtimeWindowMaterial,
      startHidden
    });
    win.on('close', (event) => {
      if (!isQuitting && runtimeCloseAction === 'tray' && tray && !tray.isDestroyed()) {
        event.preventDefault();
        hideWindowToTray(win);
        return;
      }
      isQuitting = true;
      desktopLyrics.destroy();
      trayMenu.destroy();
      const canCloseNow = prepareAnimatedWindowClose(win, () => {
        if (!win.isDestroyed()) {
          win.close();
        }
      });
      if (!canCloseNow) {
        event.preventDefault();
      }
    });
    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
    });
    mainWindow = win;
    return win;
  }

  function showMainWindow(): void {
    if (isQuitting || !windowsReady) return;
    // 若主窗口已被销毁则重新创建（新窗口依赖首次显示兜底自动展示）
    if (!mainWindow || mainWindow.isDestroyed()) {
      createAndBindMainWindow();
      return;
    }
    revealWindow(mainWindow);
  }

  void app
    .whenReady()
    .then(async () => {
      const credentialStore = new CredentialStore();
      const store = new StateStore();
      stateStoreRef = store;

      const initialSaved = store.load();
      const initialSettings = sanitizeAppSettings(
        initialSaved?.settings,
        sanitizeThemeMode(initialSaved?.theme)
      );
      runtimeCloseAction = initialSettings.closeAction;
      runtimeThemePreference = initialSettings.themePreference;
      runtimeWindowMaterial = initialSettings.windowMaterial;
      runtimeDesktopLyricsLocked = initialSettings.desktopLyricsLocked;
      runtimeDesktopLyricsFontSize = initialSettings.desktopLyricsFontSize;
      runtimeDesktopLyricsBounds = initialSettings.desktopLyricsBounds;
      trayMenu.setMaterial(runtimeWindowMaterial);
      trayMenu.setTheme(resolveEffectiveTheme(runtimeThemePreference));

      const audioCache = new AudioDiskCache(
        path.join(app.getPath('userData'), 'audio-cache'),
        initialSettings.audioCacheMaxMb * 1024 * 1024,
        { lazyIndex: true }
      );
      const fetchImpl = createResilientFetch({ allowDirect: false });
      audioProxy = new AudioProxyServer({
        diskCache: audioCache,
        fetchImpl,
        onUpstreamError: (err, context) => {
          let safeUrl = '[invalid-url]';
          try {
            const parsed = new URL(context.url);
            safeUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
          } catch {
            safeUrl = '[invalid-url]';
          }
          logger.log('warn', 'audioProxy upstream error', {
            method: context.method,
            url: safeUrl,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      });
      await audioProxy.start();
      configureSessionSecurity(audioProxy.getPort());

      const netease = new NeteaseProvider(credentialStore, { fetchImpl, enablePcEapi: true });
      const qq = new QQProvider(credentialStore, fetchImpl);
      const registry = new ProviderRegistry([netease, qq]);
      const localLibrary = new LocalLibrary(
        app.getPath('userData'), undefined, createScanWorker, 'http://127.0.0.1:' + audioProxy.getPort() + '/cover/'
      );
      audioProxy.setCoverReader(async (id, digest) => {
        await localLibrary.ensureScanned();
        return localLibrary.readCover(id, digest);
      });
      audioProxy.setLocalFileAuthorizer(({ filePath, trackId }) =>
        trackId ? localLibrary.resolveAuthorizedTrackFile(trackId) : localLibrary.isFilePathAuthorized(filePath)
      );

      registerIpcHandlers({
        getWindow: () => mainWindow,
        getDesktopLyricsWindow: () => desktopLyrics.getWindow(),
        getTrayMenuWindow: () => trayMenu.getWindow(),
        registry,
        audioProxy,
        audioCache,
        localLibrary,
        stateStore: store,
        logger,
        appUpdater,
        onThemeUpdated: (effectiveTheme) => {
          trayMenu.setTheme(effectiveTheme);
        },
        onSystemSettingsChanged: (payload) => {
          runtimeCloseAction = payload.closeAction;
          runtimeThemePreference = payload.themePreference;
          runtimeWindowMaterial = payload.windowMaterial;
          trayMenu.setMaterial(runtimeWindowMaterial);
          syncGlobalMediaShortcuts(payload.globalMediaShortcuts, () => mainWindow);
        },
        onTrayStateUpdated: (payload) => {
          updateTrayState(tray, payload);
        },
        onTrayMenuCommand: (cmd) => {
          if (cmd.type === 'ready') return trayMenu.markReady();
          if (cmd.type === 'load-failed') return trayMenu.loadFailed();
          if (
            cmd.type === 'play-pause' ||
            cmd.type === 'prev' ||
            cmd.type === 'next' ||
            cmd.type === 'toggle-like'
          ) {
            if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
              mainWindow.webContents.send(IPC_CHANNELS.EVENT_MEDIA_ACTION, cmd.type);
            }
          } else if (cmd.type === 'seek') {
            if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
              mainWindow.webContents.send(IPC_CHANNELS.EVENT_MEDIA_SEEK, cmd.timeMs);
            }
          } else if (cmd.type === 'toggle-desktop-lyrics') {
            if (desktopLyrics.isOpen()) {
              desktopLyrics.close();
            } else {
              desktopLyrics.open(runtimeDesktopLyricsBounds, runtimeDesktopLyricsLocked);
            }
          } else if (cmd.type === 'toggle-desktop-lyrics-lock') {
            if (desktopLyrics.isOpen() || runtimeDesktopLyricsLocked) {
              const nextLocked = !runtimeDesktopLyricsLocked;
              runtimeDesktopLyricsLocked = nextLocked;
              desktopLyrics.setLocked(nextLocked);
            }
          } else if (cmd.type === 'show-main-window') {
            trayMenu.hide();
            showMainWindow();
          } else if (cmd.type === 'quit-app') {
            trayMenu.hide();
            isQuitting = true;
            desktopLyrics.destroy();
            trayMenu.destroy();
            app.quit();
          } else if (cmd.type === 'close-menu') {
            trayMenu.hide();
          }
        },
        onDesktopLyricsSetOpen: (open) => {
          if (open) {
            desktopLyrics.open(runtimeDesktopLyricsBounds, runtimeDesktopLyricsLocked);
            return desktopLyrics.isOpen();
          }
          desktopLyrics.close();
          return false;
        },
        onDesktopLyricsSetLocked: (locked) => {
          runtimeDesktopLyricsLocked = locked;
          desktopLyrics.setLocked(locked);
          return desktopLyrics.isLocked();
        },
        onDesktopLyricsPushState: (payload) => {
          runtimeDesktopLyricsFontSize = payload.fontSize;
          desktopLyrics.pushState(payload);
        },
        onDesktopLyricsCommand: (cmd) => {
          if (cmd === 'drag-start') return desktopLyrics.beginDrag();
          if (cmd === 'close') {
            desktopLyrics.close();
          } else if (cmd === 'toggle-lock') {
            const nextLocked = !desktopLyrics.isLocked();
            runtimeDesktopLyricsLocked = nextLocked;
            desktopLyrics.setLocked(nextLocked);
          } else if (cmd === 'font-up' || cmd === 'font-down') {
            const delta = cmd === 'font-up' ? 2 : -2;
            const nextFontSize = sanitizeDesktopLyricsFontSize(runtimeDesktopLyricsFontSize + delta);
            if (nextFontSize !== runtimeDesktopLyricsFontSize) {
              runtimeDesktopLyricsFontSize = nextFontSize;
              desktopLyrics.setFontSize(nextFontSize);
              notifyMainDesktopLyricsSettings({ fontSize: nextFontSize });
            }
          }
        },
        onDesktopLyricsMoveBy: (dx, dy) => {
          desktopLyrics.moveBy(dx, dy);
        },
        onDesktopLyricsResizeBy: (edge, dx, dy) => {
          desktopLyrics.resizeBy(edge, dx, dy);
        },
        onDesktopLyricsResetBounds: () => {
          runtimeDesktopLyricsFontSize = DEFAULT_APP_SETTINGS.desktopLyricsFontSize;
          desktopLyrics.setFontSize(runtimeDesktopLyricsFontSize);
          const bounds = desktopLyrics.resetBounds();
          notifyMainDesktopLyricsSettings({
            fontSize: runtimeDesktopLyricsFontSize,
            bounds
          });
          return bounds;
        }
      });

      tray = setupTrayAndShortcuts(
        () => mainWindow,
        showMainWindow,
        () => {
          isQuitting = true;
          desktopLyrics.destroy();
          trayMenu.destroy();
        },
        {
          getState: () => ({
            enabled: desktopLyrics.isOpen() || initialSettings.desktopLyricsEnabled,
            locked: runtimeDesktopLyricsLocked
          }),
          toggleOpen: () => {
            if (desktopLyrics.isOpen()) {
              desktopLyrics.close();
            } else {
              desktopLyrics.open(runtimeDesktopLyricsBounds, runtimeDesktopLyricsLocked);
            }
          },
          toggleLocked: () => {
            const nextLocked = !runtimeDesktopLyricsLocked;
            runtimeDesktopLyricsLocked = nextLocked;
            desktopLyrics.setLocked(nextLocked);
          }
        },
        {
          toggle: (trayBounds, cursorPoint) => trayMenu.toggle(trayBounds, cursorPoint),
          hide: () => trayMenu.hide()
        }
      );
      syncGlobalMediaShortcuts(initialSettings.globalMediaShortcuts, () => mainWindow);

      const startHidden = Boolean(
        tray &&
          !tray.isDestroyed() &&
          process.argv.includes('--hidden') &&
          initialSettings.startMinimizedToTray
      );
      const win = createAndBindMainWindow(startHidden);
      windowsReady = true;
      logger.log('info', 'main window initialized', {
        version: app.getVersion(),
        isPackaged: app.isPackaged
      });

      // 首帧展示后再后台预热磁盘缓存索引与本地目录扫描，避免与主窗口首屏争抢磁盘 I/O。
      // 托盘弹窗改为按需懒创建并在闲置后自动销毁回收，启动常驻减少一个完整 Chromium 渲染进程（~100MB）。
      let deferredWarmupDone = false;
      const runDeferredWarmup = () => {
        if (deferredWarmupDone || isQuitting) return;
        deferredWarmupDone = true;
        void audioCache.warmupIndex().catch((err) => {
          logger.log('warn', 'audioCache warmupIndex failed', err);
        });
        if (localLibrary.getSnapshot().folders.length > 0) {
          void localLibrary.rescan().catch((err) => {
            console.warn('[qianli] localLibrary initial rescan failed:', err);
            logger.log('warn', 'localLibrary initial rescan failed', err);
          });
        }
      };
      win.once('ready-to-show', () => {
        setTimeout(runDeferredWarmup, 200);
      });
      setTimeout(runDeferredWarmup, 2000).unref?.();

      if (initialSettings.desktopLyricsEnabled && !isQuitting) {
        desktopLyrics.open(runtimeDesktopLyricsBounds, runtimeDesktopLyricsLocked);
      }

      nativeTheme.on('updated', () => {
        if (runtimeThemePreference !== 'system') return;
        const effectiveTheme: ThemeMode = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
        trayMenu.setTheme(effectiveTheme);
        if (mainWindow && !mainWindow.isDestroyed()) {
          applyWindowMaterial(mainWindow, runtimeWindowMaterial, effectiveTheme);
          mainWindow.webContents.send(IPC_CHANNELS.EVENT_SYSTEM_THEME_UPDATED, effectiveTheme);
        }
      });
    })
    .catch((err) => {
      console.error('[qianli] startup failed:', err);
      logger.log('error', 'startup failed', err);
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (isQuitting || !tray || tray.isDestroyed()) {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    desktopLyrics.destroy();
    trayMenu.destroy();
    // 退出看门狗：避免底层句柄或渲染进程阻塞导致进程常驻锁死单实例
    if (!quitWatchdog) {
      quitWatchdog = setTimeout(() => {
        console.error('[qianli] quit timed out; forcing exit');
        app.exit(0);
      }, QUIT_WATCHDOG_MS);
    }
  });

  app.on('will-quit', (event) => {
    isQuitting = true;
    desktopLyrics.destroy();
    trayMenu.destroy();
    globalShortcut.unregisterAll();
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
    }
    tray = null;

    if (!audioProxyStopped) {
      event.preventDefault();
      audioProxyStopped = true;
      const timeout = new Promise<void>((resolve) => setTimeout(resolve, PROXY_STOP_TIMEOUT_MS));
      void Promise.race([
        Promise.allSettled([
          (audioProxy?.stop() ?? Promise.resolve()).catch((err) => {
            console.error('[qianli] audioProxy stop failed:', err);
            logger.log('error', 'audioProxy stop failed', err);
          }),
          (stateStoreRef?.flushPendingWrites() ?? Promise.resolve()).catch((err) => {
            console.error('[qianli] stateStore flush failed:', err);
            logger.log('error', 'stateStore flush failed', err);
          })
        ]),
        timeout
      ]).finally(() => {
        app.exit(0);
      });
    }
  });
}
