import { IPC_CHANNELS } from '@shared/ipc-channels';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, app, dialog, nativeTheme, shell } from 'electron';
import { sanitizeThemePreference, sanitizeWindowMaterial } from '@shared/settings';
import type { ThemeMode, ThemePreference, WindowMaterial } from '@shared/types';
import { sanitizeThemeMode } from '@main/storage/state-store';
import { getAppWindowIcon } from './app-icon';
import {
  buildWindowStateSnapshot,
  WindowTransitionController
} from './window-transitions';
import {
  installWin32BackdropGuard,
  keepWin32BackdropActive
} from './win32-backdrop-guard';

let currentWindowMaterial: WindowMaterial = 'acrylic';
const windowControllers = new WeakMap<BrowserWindow, WindowTransitionController>();
// 极光与暮霞共用亚克力底层，切换叠色时只需更新渲染器，避免重置 DWM。
type NativeBackdrop = 'acrylic' | 'none';
const appliedBackdrops = new WeakMap<BrowserWindow, NativeBackdrop>();

function nativeBackdrop(material: WindowMaterial): NativeBackdrop {
  return material === 'satin' ? 'none' : 'acrylic';
}

function getOrCreateController(win: BrowserWindow): WindowTransitionController {
  let controller = windowControllers.get(win);
  if (!controller) {
    controller = new WindowTransitionController();
    windowControllers.set(win, controller);
  }
  return controller;
}

function getCurrentEffectiveTheme(): ThemeMode {
  return nativeTheme.themeSource === 'light'
    ? 'light'
    : nativeTheme.themeSource === 'dark'
      ? 'dark'
      : nativeTheme.shouldUseDarkColors
        ? 'dark'
        : 'light';
}

function ensureMaterialForReveal(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  applyWindowMaterial(win, currentWindowMaterial, getCurrentEffectiveTheme(), { force: true });
}

export type AppWindowRole = 'main' | 'desktop-lyrics' | 'tray-menu';

export interface AllowedNavigationOptions {
  rendererUrl?: string;
  rendererDir?: string;
  isPackaged?: boolean;
  windowRole?: AppWindowRole;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** 仅在未打包开发模式且 URL 为无凭据本机回环 HTTP 地址时信任开发服务器。 */
export function resolveTrustedDevRendererUrl(options?: {
  isPackaged?: boolean;
  rendererUrl?: string;
}): URL | null {
  const packaged = options?.isPackaged ?? Boolean(app?.isPackaged);
  if (packaged) return null;
  const raw = options?.rendererUrl !== undefined ? options.rendererUrl : process.env.ELECTRON_RENDERER_URL;
  if (!raw || typeof raw !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password) return null;
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  return parsed;
}

export type WindowEntryTarget =
  | { mode: 'url'; url: string }
  | { mode: 'file'; filePath: string; hash?: string };

/** 统一主窗口、桌面歌词与托盘弹窗的入口解析规则，打包态强制使用应用内 index.html。 */
export function resolveWindowEntryTarget(
  role: AppWindowRole,
  options?: { isPackaged?: boolean; rendererUrl?: string; indexHtmlPath?: string }
): WindowEntryTarget {
  const trustedDev = resolveTrustedDevRendererUrl({
    isPackaged: options?.isPackaged,
    rendererUrl: options?.rendererUrl
  });
  if (trustedDev) {
    const rawBase = (options?.rendererUrl !== undefined ? options.rendererUrl : process.env.ELECTRON_RENDERER_URL) ?? trustedDev.origin;
    const base = rawBase.replace(/#.*$/, '');
    return {
      mode: 'url',
      url: role === 'main' ? base : `${base}#/${role}`
    };
  }
  const filePath = options?.indexHtmlPath ?? path.join(__dirname, '../renderer/index.html');
  return role === 'main'
    ? { mode: 'file', filePath }
    : { mode: 'file', filePath, hash: `/${role}` };
}

function isAllowedWindowHash(hash: string, role?: AppWindowRole): boolean {
  if (role === 'main') return hash === '' || hash === '#' || hash === '#/';
  if (role === 'desktop-lyrics') return hash === '#/desktop-lyrics';
  if (role === 'tray-menu') return hash === '#/tray-menu';
  return (
    hash === '' ||
    hash === '#' ||
    hash === '#/' ||
    hash === '#/desktop-lyrics' ||
    hash === '#/tray-menu'
  );
}

/** 校验导航或 IPC 来源帧 URL 是否属于本应用受信任的渲染器入口与对应窗口路由。 */
export function isAllowedAppNavigation(
  targetUrl: string,
  options?: AllowedNavigationOptions
): boolean {
  if (!targetUrl || typeof targetUrl !== 'string') return false;

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }

  if (!isAllowedWindowHash(parsed.hash, options?.windowRole)) return false;

  const trustedDev = resolveTrustedDevRendererUrl({
    isPackaged: options?.isPackaged,
    rendererUrl: options?.rendererUrl
  });
  if (trustedDev) {
    return (
      parsed.origin === trustedDev.origin &&
      (parsed.pathname === '/' || parsed.pathname === '/index.html')
    );
  }

  if (parsed.protocol !== 'file:') return false;

  try {
    const rendererDir = path.resolve(options?.rendererDir ?? path.join(__dirname, '../renderer'));
    const expectedIndex = path.resolve(rendererDir, 'index.html');
    const targetPath = path.resolve(fileURLToPath(parsed));
    if (process.platform === 'win32') {
      return targetPath.toLowerCase() === expectedIndex.toLowerCase();
    }
    return targetPath === expectedIndex;
  } catch {
    return false;
  }
}

/** 仅允许标准无凭据 https:// 外部链接并返回归一化后的 URL。 */
export function normalizeSafeExternalUrl(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

function getFallbackBackgroundColor(theme: ThemeMode): string {
  return theme === 'light' ? '#f5f7fb' : '#0f1117';
}

export function resolveEffectiveTheme(themePref: ThemePreference): ThemeMode {
  const safePref = sanitizeThemePreference(themePref);
  nativeTheme.themeSource = safePref;
  if (safePref === 'system') {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  }
  return safePref;
}

export function applyWindowMaterial(
  win: BrowserWindow,
  material: WindowMaterial,
  effectiveTheme: ThemeMode,
  options?: { force?: boolean }
): void {
  const safeMaterial = sanitizeWindowMaterial(material);
  currentWindowMaterial = safeMaterial;
  const backdrop = nativeBackdrop(safeMaterial);
  const prevApplied = appliedBackdrops.get(win);
  const force = Boolean(options?.force);

  if (process.platform !== 'win32' || typeof win.setBackgroundMaterial !== 'function') {
    try {
      win.setBackgroundColor?.(getFallbackBackgroundColor(effectiveTheme));
    } catch {
      // 忽略背景色设置异常
    }
    appliedBackdrops.set(win, 'none');
    return;
  }

  if (backdrop === 'none') {
    if (force || prevApplied !== 'none') {
      try {
        win.setBackgroundMaterial('none');
      } catch {
        // 忽略取消透明材质异常
      }
    }
    try {
      win.setBackgroundColor?.(getFallbackBackgroundColor(effectiveTheme));
    } catch {
      // 忽略纯色背景设置异常
    }
    appliedBackdrops.set(win, 'none');
    return;
  }

  if (!force && prevApplied === backdrop) {
    return;
  }

  try {
    win.setBackgroundColor?.('#00000000');
  } catch {
    // 忽略透明底色预置异常
  }
  try {
    win.setBackgroundMaterial(backdrop);
    appliedBackdrops.set(win, backdrop);
    if (!win.isDestroyed?.() && win.isVisible?.() && !win.isMinimized?.() && !win.isFocused?.()) {
      keepWin32BackdropActive(win);
    }
  } catch (err) {
    console.warn(`[qianli] Failed to apply ${safeMaterial} material; falling back to solid background:`, err);
    try {
      win.setBackgroundColor?.(getFallbackBackgroundColor(effectiveTheme));
    } catch {
      // 忽略回退异常
    }
    appliedBackdrops.set(win, 'none');
  }
}

export interface CreateMainWindowOptions {
  localCoverPort?: number;
  themePreference?: ThemePreference;
  windowMaterial?: WindowMaterial;
  startHidden?: boolean;
}

export function createMainWindow(
  initialOrOptions: ThemeMode | CreateMainWindowOptions = 'dark'
): BrowserWindow {
  const opts: CreateMainWindowOptions =
    typeof initialOrOptions === 'string'
      ? { themePreference: sanitizeThemeMode(initialOrOptions) }
      : initialOrOptions;

  const safeThemePref = sanitizeThemePreference(opts.themePreference, 'dark');
  const safeMaterial = sanitizeWindowMaterial(opts.windowMaterial);
  const effectiveTheme = resolveEffectiveTheme(safeThemePref);
  currentWindowMaterial = safeMaterial;

  const appIcon = getAppWindowIcon();
  const isWindows = process.platform === 'win32';
  const backdrop = isWindows ? nativeBackdrop(safeMaterial) : 'none';
  const useTransparentMaterial = backdrop !== 'none';

  const win = new BrowserWindow({
    width: 1140,
    height: 720,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: '浅璃 · Glaze',
    ...(appIcon.isEmpty() ? {} : { icon: appIcon }),
    backgroundColor: useTransparentMaterial ? '#00000000' : getFallbackBackgroundColor(effectiveTheme),
    ...(useTransparentMaterial ? { backgroundMaterial: backdrop } : {}),
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      additionalArguments: [
        '--qianli-window=main',
        ...(opts.localCoverPort ? [`--qianli-cover-port=${opts.localCoverPort}`] : []),
        `--qianli-theme=${effectiveTheme}`,
        `--qianli-material=${safeMaterial}`
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  appliedBackdrops.set(win, backdrop);

  const disposeBackdropGuard = installWin32BackdropGuard(
    win,
    () => nativeBackdrop(currentWindowMaterial) !== 'none'
  );

  const controller = getOrCreateController(win);

  let initialRevealDone = false;
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  let loadGraceTimer: ReturnType<typeof setTimeout> | null = null;
  const clearRevealTimers = () => {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    if (loadGraceTimer) {
      clearTimeout(loadGraceTimer);
      loadGraceTimer = null;
    }
  };
  const revealInitially = () => {
    if (initialRevealDone || win.isDestroyed()) return;
    initialRevealDone = true;
    clearRevealTimers();
    if (!opts.startHidden) {
      controller.animateOpen(win);
    }
  };
  win.once('ready-to-show', revealInitially);
  // did-finish-load 可能早于首帧绘制，留出短暂宽限等待 ready-to-show 以避免首帧透明/白屏闪烁
  win.webContents.once('did-finish-load', () => {
    if (initialRevealDone || win.isDestroyed()) return;
    loadGraceTimer = setTimeout(revealInitially, 60);
  });
  // Windows 亚克力窗口在部分环境下可能丢失 ready-to-show，设置超时兜底确保可见
  revealTimer = setTimeout(revealInitially, 4000);

  win.on('app-command', (event, command) => {
    if (command !== 'browser-backward' && command !== 'browser-forward') return;
    event.preventDefault();
    win.webContents.send(IPC_CHANNELS.EVENT_NAVIGATE, command === 'browser-backward' ? 'back' : 'forward');
  });
  win.on('minimize', () => controller.handleNativeMinimize(win));
  win.on('restore', () =>
    controller.handleNativeRestore(win, () => {
      if (process.platform === 'win32' && nativeBackdrop(currentWindowMaterial) !== 'none') {
        ensureMaterialForReveal(win);
      }
    })
  );
  win.on('maximize', () => controller.handleMaximizeChange(win, true));
  win.on('unmaximize', () => controller.handleMaximizeChange(win, false));
  win.on('focus', () => controller.handleNativeShowOrFocus(win));
  win.on('blur', () => controller.emitState(win));
  win.on('show', () => controller.handleNativeShowOrFocus(win));

  win.once('closed', () => {
    clearRevealTimers();
    disposeBackdropGuard();
    controller.dispose();
    windowControllers.delete(win);
    appliedBackdrops.delete(win);
  });

  // 禁止弹出新窗口，仅允许安全 https:// 外部链接交由系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safeUrl = normalizeSafeExternalUrl(url);
    if (safeUrl) {
      void shell.openExternal(safeUrl);
    }
    return { action: 'deny' };
  });

  // 拦截任意非应用源的顶层导航与重定向，防止拖拽文件/外部链接接管 preload 上下文
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppNavigation(url, { windowRole: 'main' })) {
      event.preventDefault();
      const safeUrl = normalizeSafeExternalUrl(url);
      if (safeUrl) {
        void shell.openExternal(safeUrl);
      }
    }
  });

  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedAppNavigation(url, { windowRole: 'main' })) {
      event.preventDefault();
    }
  });

  const loadRenderer = (): Promise<void> => {
    const target = resolveWindowEntryTarget('main');
    if (target.mode === 'url') {
      return win.loadURL(target.url);
    }
    return win.loadFile(target.filePath);
  };

  let failLoadNotified = false;
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    console.error('[qianli] Renderer failed to load:', { errorCode, errorDescription, validatedURL });
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
    if (!failLoadNotified) {
      failLoadNotified = true;
      dialog.showErrorBox(
        '浅璃界面加载失败',
        `无法加载应用界面（${errorDescription || errorCode}）。请重新启动应用或检查安装包完整性。`
      );
    }
  });

  let crashCount = 0;
  let lastCrashAt = 0;
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[qianli] Renderer process gone:', details);
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;

    const now = Date.now();
    if (now - lastCrashAt > 30_000) {
      crashCount = 0;
    }
    lastCrashAt = now;
    crashCount += 1;

    if (crashCount <= 2) {
      void loadRenderer().catch((err) => {
        console.error('[qianli] Renderer reload after crash failed:', err);
      });
    } else {
      dialog.showErrorBox(
        '浅璃渲染进程异常退出',
        `应用界面多次异常中断（${details.reason}），请重启浅璃。`
      );
    }
  });

  void loadRenderer().catch((err) => {
    console.error('[qianli] Initial renderer load failed:', err);
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
  });

  return win;
}

export function applyWindowAppearance(
  win: BrowserWindow | null,
  themePref: ThemePreference,
  material: WindowMaterial
): ThemeMode {
  const effectiveTheme = resolveEffectiveTheme(themePref);
  if (win && !win.isDestroyed()) {
    applyWindowMaterial(win, material, effectiveTheme);
  } else {
    currentWindowMaterial = sanitizeWindowMaterial(material);
  }
  return effectiveTheme;
}

export function applyWindowTheme(win: BrowserWindow | null, theme: ThemeMode): void {
  applyWindowAppearance(win, sanitizeThemeMode(theme), currentWindowMaterial);
}

/** 恢复并前置窗口；隐藏/最小化唤醒前先挂载当前材质并置零透明度，再平滑淡入避免 DWM 闪烁。 */
export function revealWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const controller = getOrCreateController(win);
  controller.animateReveal(win, () => ensureMaterialForReveal(win));
}

/** 平滑淡出后隐藏窗口到系统托盘。 */
export function hideWindowToTray(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const controller = getOrCreateController(win);
  controller.animateHideToTray(win);
}

/** 平滑收起后最小化窗口；对测试替身等无 controller 场景回退到原生 minimize。 */
export function minimizeWindowAnimated(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const controller = windowControllers.get(win);
  if (!controller) {
    win.minimize();
    return;
  }
  controller.animateMinimize(win);
}

/** 关闭窗口前平滑淡出；返回 true 表示允许原生关闭立即放行。 */
export function prepareAnimatedWindowClose(win: BrowserWindow, proceedClose: () => void): boolean {
  if (win.isDestroyed()) return true;
  const controller = windowControllers.get(win);
  if (!controller || controller.isReadyForFinalClose() || !win.isVisible() || win.isMinimized()) {
    return true;
  }
  controller.animateClose(win, proceedClose);
  return false;
}

export function getWindowStateSnapshot(win: BrowserWindow | null) {
  if (!win || win.isDestroyed()) {
    return {
      isMaximized: false,
      isFocused: false,
      isMinimized: false,
      isVisible: false
    };
  }
  return buildWindowStateSnapshot(win);
}
