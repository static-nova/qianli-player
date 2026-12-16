import { BrowserWindow, session } from 'electron';

export const QISHUI_PARTITION = 'persist:qishui';
const QISHUI_WEB_ORIGIN = 'https://music.douyin.com';
const QISHUI_LOGIN_URL = 'https://music.douyin.com/qishui';
const BRIDGE_IDLE_MS = 5 * 60 * 1000;

export class QishuiSessionManager {
  private bridgeWindow: BrowserWindow | null = null;
  private bridgeReadyPromise: Promise<BrowserWindow> | null = null;
  private bridgeGen = 0;
  private bridgeIdleTimer: NodeJS.Timeout | null = null;

  getSession() {
    return session.fromPartition(QISHUI_PARTITION);
  }

  async getCookieHeader(): Promise<string> {
    const ses = this.getSession();
    const [douyinCookies, qishuiCookies] = await Promise.all([
      ses.cookies.get({ domain: 'douyin.com' }),
      ses.cookies.get({ domain: 'qishui.com' })
    ]);
    const map = new Map<string, string>();
    for (const c of [...douyinCookies, ...qishuiCookies]) {
      map.set(c.name, c.value);
    }
    return Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async hasAuthCookie(): Promise<boolean> {
    const header = await this.getCookieHeader();
    return /(?:^|;\s*)(sessionid|sessionid_ss|sid_tt|passport_auth_status)=[^;]+/i.test(header);
  }

  async importCookieString(cookieStr: string): Promise<void> {
    const ses = this.getSession();
    const pairs = cookieStr
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const pair of pairs) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      for (const url of ['https://music.douyin.com', 'https://api.qishui.com']) {
        await ses.cookies.set({ url, name, value, path: '/' }).catch(() => {});
      }
    }
  }

  async clearSession(): Promise<void> {
    this.destroyBridge();
    await this.getSession().clearStorageData({ storages: ['cookies', 'localstorage'] });
  }

  async openLoginWindow(parent?: BrowserWindow | null): Promise<boolean> {
    const ses = this.getSession();
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let settleTimer: NodeJS.Timeout | null = null;
      const win = new BrowserWindow({
        width: 520,
        height: 680,
        parent: parent ?? undefined,
        modal: false,
        title: '浅璃 · 登录汽水音乐',
        autoHideMenuBar: true,
        webPreferences: {
          partition: QISHUI_PARTITION,
          contextIsolation: true,
          nodeIntegration: false
        }
      });

      const finish = (loggedIn: boolean) => {
        if (settled) return;
        settled = true;
        if (settleTimer) {
          clearTimeout(settleTimer);
          settleTimer = null;
        }
        ses.cookies.removeListener('changed', onCookieChange);
        if (!win.isDestroyed()) win.close();
        resolve(loggedIn);
      };

      const onCookieChange = (_e: Electron.Event, cookie: Electron.Cookie): void => {
        if (/^(sessionid|sessionid_ss|sid_tt)$/i.test(cookie.name) && cookie.value) {
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = setTimeout(() => finish(true), 800);
        }
      };

      ses.cookies.on('changed', onCookieChange);
      win.on('closed', () => {
        void this.hasAuthCookie().then((ok) => finish(ok));
      });
      void win.loadURL(QISHUI_LOGIN_URL);
    });
  }

  /**
   * 隐藏签名桥：在官方 persist:qishui 页面上下文内发起同源/带签名请求，
   * 空闲 5 分钟自动销毁以节约内存。
   */
  async fetchJsonViaBridge<T = Record<string, any>>(url: string): Promise<T> {
    const win = await this.ensureBridgeWindow();
    this.resetBridgeIdleTimer();
    const script = `
      (async () => {
        const res = await fetch(${JSON.stringify(url)}, {
          credentials: 'include',
          signal: AbortSignal.timeout(10000)
        });
        const text = await res.text();
        return { ok: res.ok, status: res.status, text };
      })();
    `;
    const result = (await win.webContents.executeJavaScript(script, true)) as {
      ok: boolean;
      status: number;
      text: string;
    };
    if (!result.ok) {
      throw new Error(`Qishui bridge HTTP ${result.status}`);
    }
    return JSON.parse(result.text) as T;
  }

  destroyBridge(): void {
    this.bridgeGen++;
    this.bridgeReadyPromise = null;
    if (this.bridgeIdleTimer) {
      clearTimeout(this.bridgeIdleTimer);
      this.bridgeIdleTimer = null;
    }
    if (this.bridgeWindow && !this.bridgeWindow.isDestroyed()) {
      this.bridgeWindow.destroy();
    }
    this.bridgeWindow = null;
  }

  private async ensureBridgeWindow(): Promise<BrowserWindow> {
    if (this.bridgeWindow && !this.bridgeWindow.isDestroyed()) {
      return this.bridgeWindow;
    }
    if (!this.bridgeReadyPromise) {
      const gen = ++this.bridgeGen;
      this.bridgeReadyPromise = (async () => {
        const win = new BrowserWindow({
          show: false,
          width: 960,
          height: 640,
          webPreferences: {
            partition: QISHUI_PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false
          }
        });
        win.on('closed', () => {
          if (this.bridgeWindow === win) this.bridgeWindow = null;
        });
        try {
          await win.loadURL(QISHUI_WEB_ORIGIN);
          if (win.isDestroyed() || this.bridgeGen !== gen) {
            throw new Error('Qishui bridge initialization aborted');
          }
          this.bridgeWindow = win;
          this.resetBridgeIdleTimer();
          return win;
        } catch (err) {
          if (!win.isDestroyed()) win.destroy();
          if (this.bridgeWindow === win) this.bridgeWindow = null;
          throw err;
        } finally {
          if (this.bridgeGen === gen) {
            this.bridgeReadyPromise = null;
          }
        }
      })();
    }
    return this.bridgeReadyPromise;
  }

  private resetBridgeIdleTimer(): void {
    if (this.bridgeIdleTimer) clearTimeout(this.bridgeIdleTimer);
    this.bridgeIdleTimer = setTimeout(() => this.destroyBridge(), BRIDGE_IDLE_MS);
  }
}
