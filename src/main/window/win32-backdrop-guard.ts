/** Win32 非客户区激活状态消息：DWM 依据 wParam（TRUE/FALSE）决定是否保持 Acrylic / Mica / Tabbed 材质激活。 */
export const WM_NCACTIVATE = 0x0086;

export interface BackdropGuardWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isFocused?(): boolean;
  getNativeWindowHandle?(): Buffer;
  hookWindowMessage?(message: number, callback: (wParam: Buffer, lParam: Buffer) => void): void;
  unhookWindowMessage?(message: number): void;
  isWindowMessageHooked?(message: number): boolean;
}

export type PostNcActivateFn = (hwnd: bigint) => boolean;

export interface Win32BackdropGuardDeps {
  platform?: NodeJS.Platform;
  postNcActivate?: PostNcActivateFn;
}

type Win32PostMessageW = (hWnd: bigint, msg: number, wParam: bigint, lParam: bigint) => boolean;

let cachedPostMessageW: Win32PostMessageW | null | undefined;

function getNativePostMessageW(): Win32PostMessageW | null {
  if (cachedPostMessageW !== undefined) {
    return cachedPostMessageW;
  }
  if (process.platform !== 'win32') {
    cachedPostMessageW = null;
    return null;
  }
  try {
    const koffi = require('koffi') as typeof import('koffi');
    const user32 = koffi.load('user32.dll');
    cachedPostMessageW = user32.func(
      'bool __stdcall PostMessageW(uintptr_t hWnd, uint32_t Msg, uintptr_t wParam, intptr_t lParam)'
    ) as Win32PostMessageW;
  } catch (err) {
    console.warn('[qianli] Failed to bind user32!PostMessageW for DWM backdrop guard:', err);
    cachedPostMessageW = null;
  }
  return cachedPostMessageW;
}

function defaultPostNcActivate(hwnd: bigint): boolean {
  const postMessageW = getNativePostMessageW();
  if (!postMessageW) return false;
  try {
    return Boolean(postMessageW(hwnd, WM_NCACTIVATE, 1n, 0n));
  } catch {
    return false;
  }
}

/** 安全解析 Electron getNativeWindowHandle() 返回的 32/64 位 HWND 缓冲区。 */
export function readNativeWindowHandle(buf: Buffer | Uint8Array | null | undefined): bigint | null {
  if (!buf || buf.byteLength < 4) return null;
  const view = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.byteLength >= 8) {
    const val = view.readBigUInt64LE(0);
    return val === 0n ? null : val;
  }
  const val = BigInt(view.readUInt32LE(0));
  return val === 0n ? null : val;
}

/** 解析 WM_NCACTIVATE 的 wParam 低 16 位 fActive 标志（非 0 表示激活，0 表示失活）。 */
export function isNcActivateWParamActive(wParam: Buffer | Uint8Array | null | undefined): boolean {
  if (!wParam || wParam.byteLength === 0) return false;
  const view = Buffer.isBuffer(wParam)
    ? wParam
    : Buffer.from(wParam.buffer, wParam.byteOffset, wParam.byteLength);
  if (view.byteLength >= 2) {
    return view.readUInt16LE(0) !== 0;
  }
  return view[0] !== 0;
}

/**
 * 向可见且未最小化的 Win32 主窗异步投递 WM_NCACTIVATE(TRUE, 0)，
 * 在不抢占系统前台焦点的前提下令 Windows 11 DWM 保持 Acrylic / Mica / Tabbed 原生材质激活态。
 */
export function keepWin32BackdropActive(
  win: BackdropGuardWindowLike,
  deps?: Win32BackdropGuardDeps
): boolean {
  const platform = deps?.platform ?? process.platform;
  if (platform !== 'win32') return false;
  if (win.isDestroyed() || !win.isVisible() || win.isMinimized()) return false;
  if (typeof win.getNativeWindowHandle !== 'function') return false;

  let hwnd: bigint | null = null;
  try {
    hwnd = readNativeWindowHandle(win.getNativeWindowHandle());
  } catch {
    return false;
  }
  if (hwnd === null) return false;

  const post = deps?.postNcActivate ?? defaultPostNcActivate;
  return post(hwnd);
}

/**
 * 挂载 Windows 11 DWM 材质保活钩子：
 * 拦截系统失焦下发的 WM_NCACTIVATE(FALSE)，在当前启用透明材质（acrylic / mica / tabbed）
 * 且窗口仍处于桌面可见状态时，立即异步投递 WM_NCACTIVATE(TRUE) 避免 DWM 将整窗退化为不透明纯灰。
 */
export function installWin32BackdropGuard(
  win: BackdropGuardWindowLike,
  shouldKeepActive: () => boolean,
  deps?: Win32BackdropGuardDeps
): () => void {
  const platform = deps?.platform ?? process.platform;
  if (platform !== 'win32' || typeof win.hookWindowMessage !== 'function') {
    return () => {};
  }

  let disposed = false;

  try {
    win.hookWindowMessage(WM_NCACTIVATE, (wParam) => {
      if (disposed || win.isDestroyed()) return;
      if (isNcActivateWParamActive(wParam)) return;
      if (!shouldKeepActive()) return;
      keepWin32BackdropActive(win, deps);
    });
  } catch (err) {
    console.warn('[qianli] Failed to hook WM_NCACTIVATE for DWM backdrop guard:', err);
    return () => {};
  }

  return () => {
    if (disposed) return;
    disposed = true;
    if (win.isDestroyed() || typeof win.unhookWindowMessage !== 'function') return;
    try {
      if (typeof win.isWindowMessageHooked !== 'function' || win.isWindowMessageHooked(WM_NCACTIVATE)) {
        win.unhookWindowMessage(WM_NCACTIVATE);
      }
    } catch {
      // 忽略窗口销毁期解绑异常
    }
  };
}
