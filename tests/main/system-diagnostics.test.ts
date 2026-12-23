import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => {
  const appListeners = new Map<string, (...args: unknown[]) => void>();
  return {
    appListeners,
    reset() {
      appListeners.clear();
      electronMock.app.getPath.mockClear();
      electronMock.app.getVersion.mockClear();
      electronMock.app.on.mockClear();
    },
    app: {
      isPackaged: false,
      getPath: vi.fn(() => os.tmpdir()),
      getVersion: vi.fn(() => '0.1.0'),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        appListeners.set(event, listener);
      }),
      off: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        if (appListeners.get(event) === listener) {
          appListeners.delete(event);
        }
      })
    }
  };
});

vi.mock('electron', () => ({
  app: electronMock.app
}));

import { AppLogger, sanitizeLogText } from '@main/system/logger';
import { AppUpdater, type AutoUpdaterLike } from '@main/system/updater';

describe('sanitizeLogText', () => {
  it('redacts MUSIC_U, MUSIC_A, Cookie, Set-Cookie, /stream/<token>, and /cover/<token>', () => {
    const raw = [
      'Auth token: MUSIC_U=abcdef1234567890; MUSIC_A=secret_a_val; os=pc',
      'Cookie: MUSIC_U=leak_cookie_value; __csrf=xyz123',
      'Set-Cookie: MUSIC_U=new_secret; Path=/; HttpOnly',
      '{"Cookie":"MUSIC_U=json_secret","Set-Cookie":"MUSIC_A=json_a"}',
      '{"Set-Cookie":["__csrf=csrf_arr_secret; Path=/","NMTID=nmtid_secret; HttpOnly"],"status":200}',
      '{"Cookie":["__csrf=cookie_arr_secret; os=pc","session_id=sess_999"],"ok":true}',
      'Stream URL: http://127.0.0.1:45678/stream/deadbeef0123456789?foo=bar',
      'Cover URL: http://127.0.0.1:45678/cover/cafe9876543210'
    ].join('\n');

    const sanitized = sanitizeLogText(raw);

    expect(sanitized).not.toContain('abcdef1234567890');
    expect(sanitized).not.toContain('secret_a_val');
    expect(sanitized).not.toContain('leak_cookie_value');
    expect(sanitized).not.toContain('xyz123');
    expect(sanitized).not.toContain('new_secret');
    expect(sanitized).not.toContain('json_secret');
    expect(sanitized).not.toContain('json_a');
    expect(sanitized).not.toContain('csrf_arr_secret');
    expect(sanitized).not.toContain('nmtid_secret');
    expect(sanitized).not.toContain('cookie_arr_secret');
    expect(sanitized).not.toContain('sess_999');
    expect(sanitized).not.toContain('deadbeef0123456789');
    expect(sanitized).not.toContain('cafe9876543210');

    expect(sanitized).toContain('MUSIC_U=***');
    expect(sanitized).toContain('MUSIC_A=***');
    expect(sanitized).toContain('Cookie: [REDACTED]');
    expect(sanitized).toContain('Set-Cookie: [REDACTED]');
    expect(sanitized).toContain('"Set-Cookie":["[REDACTED]"],"status":200');
    expect(sanitized).toContain('"Cookie":["[REDACTED]"],"ok":true');
    expect(sanitized).toContain('/stream/[REDACTED]');
    expect(sanitized).toContain('/cover/[REDACTED]');
  });

  it('redacts QQ Music credentials and tokens in query/cookie/JSON logs', () => {
    const raw = [
      'qm_keyst=qq_key_secret; qqmusic_key=qq_music_secret; p_skey=pskey_secret; qrsig=qrsig_secret; ptsigx=ptsigx_secret; vkey=vkey_secret',
      '{"musickey":"mk_secret","authst":"auth_secret","refresh_token":"rt_secret","access_token":"at_secret","refresh_key":"rk_secret"}'
    ].join('\n');
    const sanitized = sanitizeLogText(raw);
    for (const secret of ['qq_key_secret', 'qq_music_secret', 'pskey_secret', 'qrsig_secret', 'ptsigx_secret', 'vkey_secret', 'mk_secret', 'auth_secret', 'rt_secret', 'at_secret', 'rk_secret']) {
      expect(sanitized).not.toContain(secret);
    }
    expect(sanitized).toContain('qm_keyst=***');
    expect(sanitized).toContain('"musickey":"[REDACTED]"');
    expect(sanitized).toContain('"refresh_token":"[REDACTED]"');
  });
});

describe('AppLogger', () => {
  let tmpDir: string;

  beforeEach(() => {
    electronMock.reset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-logs-'));
  });

  afterEach(() => {
    AppLogger.resetGlobalHooks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('writes sanitized log entries to qianli.log and supports custom logDir', () => {
    const logger = new AppLogger({ logDir: tmpDir });
    expect(logger.getLogDir()).toBe(tmpDir);
    expect(logger.getLogFilePath()).toBe(path.join(tmpDir, 'qianli.log'));

    logger.log('info', 'fetch failed with MUSIC_U=supersecret123', {
      headers: { Cookie: 'MUSIC_U=nested_secret' },
      streamUrl: 'http://127.0.0.1:12345/stream/tok_999'
    });

    const content = fs.readFileSync(logger.getLogFilePath(), 'utf-8');
    expect(content).toContain('[INFO]');
    expect(content).toContain('MUSIC_U=***');
    expect(content).toContain('/stream/[REDACTED]');
    expect(content).not.toContain('supersecret123');
    expect(content).not.toContain('nested_secret');
    expect(content).not.toContain('tok_999');
  });

  it('rotates logs as qianli.log -> qianli.1.log -> qianli.2.log and enforces maxFiles', () => {
    const logger = new AppLogger({ logDir: tmpDir, maxBytes: 180, maxFiles: 3 });

    for (let i = 1; i <= 10; i++) {
      logger.log('warn', `rotation test line #${i} - padding payload for deterministic size`);
    }

    const files = fs.readdirSync(tmpDir).sort();
    expect(files).toEqual(['qianli.1.log', 'qianli.2.log', 'qianli.log']);
    expect(files.length).toBeLessThanOrEqual(3);
    expect(fs.existsSync(path.join(tmpDir, 'qianli.3.log'))).toBe(false);

    const active = fs.readFileSync(path.join(tmpDir, 'qianli.log'), 'utf-8');
    expect(active).toContain('rotation test line #10');
  });

  it('fails silently without throwing if logDir cannot be created', () => {
    const blockingFile = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(blockingFile, 'occupied', 'utf-8');
    const logger = new AppLogger({ logDir: blockingFile });

    expect(() => logger.log('error', 'should not crash')).not.toThrow();
  });

  it('installGlobalHooks attaches process and app error listeners idempotently across instances', () => {
    const secondDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianli-logs-2-'));
    const logger1 = new AppLogger({ logDir: tmpDir });
    const logger2 = new AppLogger({ logDir: secondDir });
    const processOnSpy = vi.spyOn(process, 'on');

    try {
      logger1.installGlobalHooks();
      logger1.installGlobalHooks();
      logger2.installGlobalHooks();

      expect(electronMock.app.on).toHaveBeenCalledTimes(1);
      expect(electronMock.app.on).toHaveBeenCalledWith('render-process-gone', expect.any(Function));
      expect(
        processOnSpy.mock.calls.filter(([event]) => event === 'uncaughtException')
      ).toHaveLength(1);
      expect(
        processOnSpy.mock.calls.filter(([event]) => event === 'unhandledRejection')
      ).toHaveLength(1);

      const renderGoneListener = electronMock.appListeners.get('render-process-gone');
      expect(renderGoneListener).toBeTypeOf('function');
      renderGoneListener!({}, {}, { reason: 'crashed', exitCode: 1 });

      expect(fs.existsSync(logger1.getLogFilePath())).toBe(false);
      const logContent = fs.readFileSync(logger2.getLogFilePath(), 'utf-8');
      expect(logContent).toContain('render-process-gone');
      expect(logContent).toContain('crashed');
    } finally {
      processOnSpy.mockRestore();
      fs.rmSync(secondDir, { recursive: true, force: true });
    }
  });
});

describe('AppUpdater', () => {
  it.each(['manual', 'off', 'rc', 'file', 'dir', 'both'])('阻止不支持的安装入口 %s', async mode => {
    const loadAutoUpdater = vi.fn();
    try {
      if (mode === 'file' || mode === 'both') vi.stubEnv('PORTABLE_EXECUTABLE_FILE', 'player.exe');
      if (mode === 'dir' || mode === 'both') vi.stubEnv('PORTABLE_EXECUTABLE_DIR', 'portable');
      const updater = new AppUpdater({ isPackaged: true, currentVersion: mode === 'rc' ? '0.2.0-rc.1' : '0.2.0',
        onlineUpdates: mode === 'manual' ? undefined : mode !== 'off', hasUpdateConfig: () => true, loadAutoUpdater });
      expect(await updater.downloadAndInstall()).toBe(false);
      expect(await updater.checkForUpdates()).toMatchObject({ status: 'unsupported' });
      expect(await updater.downloadAndInstall()).toBe(false);
      expect(loadAutoUpdater).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it('returns unsupported in dev mode or when app-update.yml is missing', async () => {
    const loadAutoUpdater = vi.fn();

    const devUpdater = new AppUpdater({
      onlineUpdates: true,
      isPackaged: false,
      currentVersion: '0.1.0',
      hasUpdateConfig: () => true,
      loadAutoUpdater
    });
    const devRes = await devUpdater.checkForUpdates();
    expect(devRes).toEqual({
      status: 'unsupported',
      currentVersion: '0.1.0',
      message: '当前为开发模式或未配置在线更新源'
    });
    expect(loadAutoUpdater).not.toHaveBeenCalled();

    const noConfigUpdater = new AppUpdater({
      isPackaged: true,
      onlineUpdates: true,
      currentVersion: '0.1.0',
      hasUpdateConfig: () => false,
      loadAutoUpdater
    });
    const noConfigRes = await noConfigUpdater.checkForUpdates();
    expect(noConfigRes.status).toBe('unsupported');
    expect(await noConfigUpdater.downloadAndInstall()).toBe(false);
    expect(loadAutoUpdater).not.toHaveBeenCalled();
  });

  it('handles available, up-to-date, and error responses from mocked autoUpdater', async () => {
    const checkForUpdatesMock = vi.fn();
    const fakeEmitter = new EventEmitter();
    const fakeAutoUpdater: AutoUpdaterLike = Object.assign(fakeEmitter, {
      autoDownload: true,
      checkForUpdates: checkForUpdatesMock,
      downloadUpdate: vi.fn(async () => ['installer.exe']),
      quitAndInstall: vi.fn()
    });

    const updater = new AppUpdater({
      isPackaged: true,
      onlineUpdates: true,
      currentVersion: '0.1.0',
      hasUpdateConfig: () => true,
      loadAutoUpdater: async () => fakeAutoUpdater
    });

    checkForUpdatesMock.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '0.2.0', releaseNotes: '新增诊断面板与局部刷新' }
    });
    const availRes = await updater.checkForUpdates();
    expect(fakeAutoUpdater.autoDownload).toBe(false);
    try {
      vi.stubEnv('PORTABLE_EXECUTABLE_DIR', 'portable');
      expect(await updater.downloadAndInstall()).toBe(false);
      expect(fakeAutoUpdater.downloadUpdate).not.toHaveBeenCalled();
      expect(fakeAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
    expect(availRes).toEqual({
      status: 'available',
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      releaseNotes: '新增诊断面板与局部刷新'
    });

    checkForUpdatesMock.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: '0.1.0' }
    });
    const upToDateRes = await updater.checkForUpdates();
    expect(upToDateRes).toEqual({
      status: 'up-to-date',
      currentVersion: '0.1.0',
      latestVersion: '0.1.0'
    });

    checkForUpdatesMock.mockRejectedValueOnce(new Error('network timeout'));
    const errRes = await updater.checkForUpdates();
    expect(errRes.status).toBe('error');
    expect(errRes.currentVersion).toBe('0.1.0');
    expect(errRes.message).toContain('network timeout');
  });

  it('forwards download-progress and invokes quitAndInstall(false, true) on downloadAndInstall', async () => {
    const fakeEmitter = new EventEmitter();
    const progressEvents: Array<{
      percent: number;
      transferredBytes: number;
      totalBytes: number;
      bytesPerSecond: number;
    }> = [];

    const fakeAutoUpdater: AutoUpdaterLike = Object.assign(fakeEmitter, {
      autoDownload: true,
      checkForUpdates: vi.fn(async () => ({
        isUpdateAvailable: true,
        updateInfo: { version: '0.2.0' }
      })),
      downloadUpdate: vi.fn(async () => {
        fakeEmitter.emit('download-progress', {
          percent: 42.5,
          transferred: 4250,
          total: 10000,
          bytesPerSecond: 1024
        });
        fakeEmitter.emit('download-progress', {
          percent: 100,
          transferred: 10000,
          total: 10000,
          bytesPerSecond: 2048
        });
        return ['C:\\temp\\qianli-setup.exe'];
      }),
      quitAndInstall: vi.fn()
    });

    const updater = new AppUpdater({
      isPackaged: true,
      onlineUpdates: true,
      currentVersion: '0.1.0',
      hasUpdateConfig: () => true,
      loadAutoUpdater: async () => fakeAutoUpdater,
      onProgress: (p) => progressEvents.push(p)
    });

    const checkRes = await updater.checkForUpdates();
    expect(checkRes.status).toBe('available');

    const installed = await updater.downloadAndInstall();
    expect(installed).toBe(true);
    expect(progressEvents).toEqual([
      { percent: 42.5, transferredBytes: 4250, totalBytes: 10000, bytesPerSecond: 1024 },
      { percent: 100, transferredBytes: 10000, totalBytes: 10000, bytesPerSecond: 2048 }
    ]);
    expect(fakeAutoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('Item 26: coalesces concurrent downloadAndInstall calls so check, download, and quitAndInstall run at most once', async () => {
    const fakeEmitter = new EventEmitter();
    let resolveCheck!: (v: { isUpdateAvailable: boolean; updateInfo: { version: string } }) => void;
    const fakeAutoUpdater: AutoUpdaterLike = Object.assign(fakeEmitter, {
      autoDownload: true,
      checkForUpdates: vi.fn(
        () =>
          new Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } }>((r) => {
            resolveCheck = r;
          })
      ),
      downloadUpdate: vi.fn(async () => ['C:\\temp\\qianli-setup.exe']),
      quitAndInstall: vi.fn()
    });
    const updater = new AppUpdater({
      isPackaged: true,
      onlineUpdates: true,
      currentVersion: '0.1.0',
      hasUpdateConfig: () => true,
      loadAutoUpdater: async () => fakeAutoUpdater
    });

    const p1 = updater.downloadAndInstall();
    const p2 = updater.downloadAndInstall();
    await vi.waitFor(() => expect(fakeAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1));
    resolveCheck({ isUpdateAvailable: true, updateInfo: { version: '0.2.0' } });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(fakeAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(fakeAutoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(fakeAutoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);

    // 失败或无可用版本释放锁后允许再次发起操作
    const retryCheck = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { version: '0.1.0' } })
      .mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '0.3.0' } });
    const retryUpdater = new AppUpdater({
      isPackaged: true,
      onlineUpdates: true,
      currentVersion: '0.1.0',
      hasUpdateConfig: () => true,
      loadAutoUpdater: async () =>
        Object.assign(new EventEmitter(), {
          autoDownload: true,
          checkForUpdates: retryCheck,
          downloadUpdate: vi.fn(async () => ['C:\\temp\\qianli-setup.exe']),
          quitAndInstall: vi.fn()
        })
    });
    expect(await retryUpdater.downloadAndInstall()).toBe(false);
    expect(await retryUpdater.downloadAndInstall()).toBe(false);
    expect(await retryUpdater.downloadAndInstall()).toBe(true);
    expect(retryCheck).toHaveBeenCalledTimes(3);
  });
});
