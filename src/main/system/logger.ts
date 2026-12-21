import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export type LogLevel = 'info' | 'warn' | 'error';

export interface AppLoggerOptions {
  logDir?: string;
  maxBytes?: number;
  maxFiles?: number;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILES = 3;
const LOG_FILENAME = 'qianli.log';

/** 强制脱敏日志文本中的凭证、Cookie 头与本地音频/封面代理令牌。 */
export function sanitizeLogText(input: string): string {
  if (!input) return '';
  return input
    .replace(/\/stream\/[^\s'"`,;)\]}>]+/gi, '/stream/[REDACTED]')
    .replace(/\/cover\/[^\s'"`,;)\]}>]+/gi, '/cover/[REDACTED]')
    .replace(/MUSIC_U=[^;\s,'"&\r\n]*/gi, 'MUSIC_U=***')
    .replace(/MUSIC_A=[^;\s,'"&\r\n]*/gi, 'MUSIC_A=***')
    .replace(/\b(qm_keyst|qqmusic_key|p_skey|qrsig|ptsigx|vkey|musickey|authst|refresh_token|access_token|refresh_key)=[^;\s,'"&\r\n]*/gi, '$1=***')
    .replace(/"(qm_keyst|qqmusic_key|p_skey|qrsig|ptsigx|vkey|musickey|authst|refresh_token|access_token|refresh_key)"\s*:\s*"(?:\\.|[^"\\])*"/gi, '"$1":"[REDACTED]"')
    .replace(/"Set-Cookie"\s*:\s*\[(?:[^\]"]|"(?:\\.|[^"\\])*")*\]/gi, '"Set-Cookie":["[REDACTED]"]')
    .replace(/"Cookie"\s*:\s*\[(?:[^\]"]|"(?:\\.|[^"\\])*")*\]/gi, '"Cookie":["[REDACTED]"]')
    .replace(/"Set-Cookie"\s*:\s*"(?:\\.|[^"\\])*"/gi, '"Set-Cookie":"[REDACTED]"')
    .replace(/"Cookie"\s*:\s*"(?:\\.|[^"\\])*"/gi, '"Cookie":"[REDACTED]"')
    .replace(/(?<![A-Za-z0-9-])Set-Cookie\s*:\s*[^\r\n]+/gi, 'Set-Cookie: [REDACTED]')
    .replace(/(?<![A-Za-z0-9-])Cookie\s*:\s*[^\r\n]+/gi, 'Cookie: [REDACTED]');
}

function formatDetail(detail: unknown): string {
  if (detail === undefined) return '';
  if (detail instanceof Error) {
    return detail.stack || `${detail.name}: ${detail.message}`;
  }
  if (typeof detail === 'string') {
    return detail;
  }
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

let globalHooksInstalled = false;
let activeGlobalLogger: AppLogger | null = null;
let uncaughtExceptionListener: ((err: Error) => void) | null = null;
let unhandledRejectionListener: ((reason: unknown) => void) | null = null;
let renderProcessGoneListener: ((...args: unknown[]) => void) | null = null;

export class AppLogger {
  private readonly logDir: string;
  private readonly maxBytes: number;
  private readonly maxFiles: number;

  constructor(options?: AppLoggerOptions) {
    this.logDir = options?.logDir
      ? path.resolve(options.logDir)
      : path.join(app.getPath('userData'), 'logs');
    this.maxBytes =
      typeof options?.maxBytes === 'number' &&
      Number.isFinite(options.maxBytes) &&
      options.maxBytes > 0
        ? Math.floor(options.maxBytes)
        : DEFAULT_MAX_BYTES;
    this.maxFiles =
      typeof options?.maxFiles === 'number' &&
      Number.isFinite(options.maxFiles) &&
      options.maxFiles >= 1
        ? Math.floor(options.maxFiles)
        : DEFAULT_MAX_FILES;
  }

  getLogDir(): string {
    return this.logDir;
  }

  getLogFilePath(): string {
    return path.join(this.logDir, LOG_FILENAME);
  }

  private getRotatedPath(index: number): string {
    return path.join(this.logDir, `qianli.${index}.log`);
  }

  private rotateIfNeeded(incomingBytes: number): void {
    const activePath = this.getLogFilePath();
    if (!fs.existsSync(activePath)) return;

    const currentSize = fs.statSync(activePath).size;
    if (currentSize <= 0) return;
    if (currentSize < this.maxBytes && currentSize + incomingBytes <= this.maxBytes) {
      return;
    }

    if (this.maxFiles <= 1) {
      fs.rmSync(activePath, { force: true });
      return;
    }

    const maxBackupIndex = this.maxFiles - 1;
    const oldestPath = this.getRotatedPath(maxBackupIndex);
    if (fs.existsSync(oldestPath)) {
      fs.rmSync(oldestPath, { force: true });
    }

    for (let i = maxBackupIndex - 1; i >= 1; i--) {
      const src = this.getRotatedPath(i);
      const dst = this.getRotatedPath(i + 1);
      if (fs.existsSync(src)) {
        fs.renameSync(src, dst);
      }
    }

    fs.renameSync(activePath, this.getRotatedPath(1));
  }

  log(level: LogLevel, message: string, detail?: unknown): void {
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      const detailText = formatDetail(detail);
      const rawLine = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${message}${
        detailText ? ` ${detailText}` : ''
      }`;
      const line = `${sanitizeLogText(rawLine)}\n`;
      const incomingBytes = Buffer.byteLength(line, 'utf-8');

      this.rotateIfNeeded(incomingBytes);
      fs.appendFileSync(this.getLogFilePath(), line, 'utf-8');
    } catch {
      // 写盘失败静默容错，绝不引发二次崩溃
    }
  }

  installGlobalHooks(): void {
    activeGlobalLogger = this;
    if (globalHooksInstalled) return;
    globalHooksInstalled = true;

    uncaughtExceptionListener = (err: Error) => {
      activeGlobalLogger?.log('error', 'uncaughtException', err);
    };
    unhandledRejectionListener = (reason: unknown) => {
      activeGlobalLogger?.log('error', 'unhandledRejection', reason);
    };

    process.on('uncaughtException', uncaughtExceptionListener);
    process.on('unhandledRejection', unhandledRejectionListener);

    if (typeof app?.on === 'function') {
      renderProcessGoneListener = (_event: unknown, _webContents: unknown, details: unknown) => {
        activeGlobalLogger?.log('error', 'render-process-gone', details);
      };
      app.on('render-process-gone', renderProcessGoneListener);
    }
  }

  /** 卸载并重置模块级全局异常钩子（主要用于测试隔离与清理）。 */
  static resetGlobalHooks(): void {
    if (uncaughtExceptionListener) {
      process.off('uncaughtException', uncaughtExceptionListener);
      uncaughtExceptionListener = null;
    }
    if (unhandledRejectionListener) {
      process.off('unhandledRejection', unhandledRejectionListener);
      unhandledRejectionListener = null;
    }
    if (renderProcessGoneListener) {
      if (typeof app?.off === 'function') {
        app.off('render-process-gone', renderProcessGoneListener);
      } else if (typeof app?.removeListener === 'function') {
        app.removeListener('render-process-gone', renderProcessGoneListener);
      }
      renderProcessGoneListener = null;
    }
    activeGlobalLogger = null;
    globalHooksInstalled = false;
  }
}
