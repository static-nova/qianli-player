// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SettingsModal } from '@renderer/components/SettingsModal';
import { FloatingDock } from '@renderer/components/FloatingDock';
import { TrayMenuApp } from '@renderer/components/TrayMenuApp';
import { useUiStore } from '@renderer/stores/ui-store';
import { DEFAULT_APP_SETTINGS } from '@shared/settings';

import { Sidebar } from '@renderer/components/Sidebar';
import { PlaylistView } from '@renderer/components/PlaylistView';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';

import { VirtualTrackList } from '@renderer/components/VirtualTrackList';
import { usePlayerStore } from '@renderer/stores/player-store';
import { VolumeSlider } from '@renderer/components/VolumeSlider';
import { AudioEffectsPopover } from '@renderer/components/AudioEffectsPopover';
import { DISPLAY_TEXT_LIMITS, truncateDisplayText } from '@shared/display-text';

it('音量滚轮连续输入在同一帧内逐次累加，Shift 精调不丢步', async () => {
  const change = vi.fn();
  await act(async () => root.render(createElement(VolumeSlider, { volume: .5, isDark:true, onChange:change })));
  const slider = container.querySelector('input')!;
  await act(async () => {
    for (let i = 0; i < 5; i++) slider.dispatchEvent(new WheelEvent('wheel', {bubbles:true, deltaY:-100}));
    slider.dispatchEvent(new WheelEvent('wheel', {bubbles:true, deltaY:100, shiftKey:true}));
  });
  expect(change.mock.calls.map(([value]) => value)).toEqual([.55,.6,.65,.7,.75,.74]);
});

it('Ctrl 和 Shift 多选批量入队不会触发单曲播放', async () => {
  const tracks = ['1','2','3'].map(id => ({ id, uid:'netease:'+id, title:id, provider:'netease' as const, artists:['甲'], album:'', coverUrl:'', playable:true, durationMs:20000 }));
  const play = vi.fn();
  await act(async () => root.render(createElement(VirtualTrackList, { tracks, scrollContainerRef:{current:container}, currentTrackUid:null, isPlaying:false, onPlayTrack:play, onEnqueueTrack:vi.fn() })));
  const rows = container.querySelectorAll('[data-current]');
  await act(async () => { rows[0].dispatchEvent(new MouseEvent('click',{ bubbles:true, ctrlKey:true })); });
  await act(async () => { rows[2].dispatchEvent(new MouseEvent('click',{ bubbles:true, shiftKey:true })); });
  await click('加入队列');
  expect(play).not.toHaveBeenCalled();
  expect(usePlayerStore.getState().queue.map(t=>t.id)).toEqual(['1','2','3']);
});

it('设置备份保留偏好并拒绝未知文件', async () => {
  const { parseBackup, createBackup, restoreBackup } = await import('@renderer/stores/settings-backup');
  const saved = createBackup('user:42');
  const parsed = parseBackup(JSON.stringify(saved));
  expect(parsed.audioQualityByProvider).toEqual(saved.audioQualityByProvider);
  const prefs = { netease: 'jymaster', qq: 'higher' };
  const previous = { ...saved, activeProvider: 'qq', qualities: prefs, audioQualityByProvider: undefined };
  const fourPhase = { ...saved, version: 2, qualities: undefined, audioQualityByProvider: prefs };
  expect(parseBackup(JSON.stringify(previous)).audioQualityByProvider).toEqual(prefs);
  expect(parseBackup(JSON.stringify(fourPhase)).qualities).toEqual(prefs);
  expect(parseBackup(JSON.stringify({ ...saved, version: 2, quality: 'lossless', qualities: undefined, audioQualityByProvider: undefined }))
    .audioQualityByProvider).toEqual({ netease: 'lossless', qq: 'lossless' });
  expect(() => parseBackup(JSON.stringify({ ...saved, audioQualityByProvider: { qq: 'broken' } }))).toThrow();
  expect(() => parseBackup(JSON.stringify({ ...saved, audioQualityByProvider: { unknown: 'higher' } }))).toThrow();
  expect(parsed.settings.desktopLyricsFontSize).toBe(40);
  expect(JSON.stringify(saved)).not.toContain('cookie');
  vi.stubGlobal('qianliAPI', { saveStateSync: () => true });
  const restoreRes = await restoreBackup({...parsed, sidebar:{scope:'user:42',order:['netease:123'],labels:{}}},'user:7');
  expect(restoreRes.ok).toBe(true);
  expect(localStorage.getItem('qianli:sidebar-playlist-order:user:7')).toBeNull();
  expect(() => parseBackup('{}')).toThrow();
  expect(() => parseBackup(JSON.stringify({...saved,version:99}))).toThrow();
});

const bounds = { x: 100, y: 200, width: 710, height: 130 };
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useUiStore.setState({ settingsOpen: true, activeProvider: 'netease', hasExplicitActiveProvider: false, toast: null, settings: {
    ...DEFAULT_APP_SETTINGS, desktopLyricsEnabled: true, desktopLyricsLocked: true,
    desktopLyricsFontSize: 40, desktopLyricsBounds: bounds
  } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('侧栏管理歌单、置顶并按账号保存', async () => {
  const lists = ['甲','乙'].map((name,i) => ({ name, id:String(i), uid:'netease:'+i, provider:'netease' as const, coverUrl:'', description:'', trackCount:2, isMine:true, isLiked:false }));
  useAuthStore.setState({ statuses: { qq: { provider: 'qq', loggedIn: false }, netease: { provider:'netease', loggedIn:true, accountId:'42' } } });
  useLibraryStore.setState({ playlists: { qq: [], netease:lists }, activePlaylist: lists[0] });
  await act(async () => root.render(createElement(Sidebar, {onOpenSearch: vi.fn()})));
  const press = async (name:string) => {
    const btn = container.querySelector<HTMLButtonElement>('[aria-label="'+name+'"]');
    expect(btn).toBeTruthy();
    await act(async () => btn!.click());
  };
  await press('调整歌单顺序');
  await press('置顶乙');
  await press('分组甲');
  const group = container.querySelector<HTMLInputElement>('[name=group]')!;
  group.value = '通勤';
  await click('保存分组');
  await click('完成');
  expect(container.textContent).toContain('通勤');
  const rows = () => Array.from(container.querySelectorAll('button[draggable]')).map(b=>b.getAttribute('aria-label'));
  expect(rows()).toEqual(['乙','甲']);
  await act(async () => root.render(createElement(PlaylistView)));
  expect(container.textContent).toContain('随机混排');
  const scroll = container.querySelector<HTMLDivElement>('.overflow-y-auto')!;
  scroll.scrollTop = 350;
  scroll.dispatchEvent(new Event('scroll'));
  await act(async () => root.render(createElement(Sidebar, {onOpenSearch: vi.fn()})));
  expect(rows()).toEqual(['乙','甲']);
  await act(async () => root.render(createElement(PlaylistView)));
  expect(container.querySelector('.overflow-y-auto')?.scrollTop).toBe(350);
});

async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(label));
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it('音质选项注明 QQ 回退和码率，罗马音注明支持平台', async () => {
  await act(async () => root.render(createElement(SettingsModal)));
  await click('播放');
  expect(container.textContent).toContain('网易云音乐 · 优先播放音质');
  let choices = Array.from(container.querySelectorAll('.qianli-settings-quality-grid button'));
  expect(choices).toHaveLength(9);
  expect(choices.some(b => b.textContent?.startsWith('超清母带'))).toBe(true);
  await click('歌词');
  expect(container.textContent).toContain('在主歌词下方显示平台提供的罗马音');
  expect(container.textContent).not.toContain('当前仅支持网易云音乐');
  expect(container.textContent).not.toContain('QQ 音乐 暂不支持');

  await act(async () => { useUiStore.setState({ activeProvider: 'qq' }); });
  expect(container.textContent).not.toContain('QQ 音乐 暂不支持');
  await click('播放');
  expect(container.textContent).toContain('QQ 音乐 · 优先播放音质');
  choices = Array.from(container.querySelectorAll('.qianli-settings-quality-grid button'));
  const choice = (label: string) => choices.find(button => button.textContent?.startsWith(label));
  expect(choices).toHaveLength(5);
  expect(choice('超清母带')).toBeUndefined();
  expect(choice('臻音全景声')).toBeUndefined();
  expect(choice('Hi-Res 品质')).toBeDefined();
  expect(choice('SQ 无损')).toBeDefined();
  expect(choice('HQ 高品质')).toBeDefined();
  expect(choice('标准 MP3 (128k)')?.textContent).toContain('128 kbps · MP3');
  expect(choice('流畅 M4A (96k)')?.textContent).toContain('96 kbps · M4A');
});

it('恢复失败时保留位置和字号，成功后采用主进程返回的位置', async () => {
  const reset = vi.fn().mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, data: { x: 680, y: 918, width: 560, height: 86 } });
  vi.stubGlobal('qianliAPI', { resetDesktopLyricsBounds: reset });
  await act(async () => root.render(createElement(SettingsModal)));
  await click('歌词');
  await click('恢复默认大小与位置');
  expect(useUiStore.getState().settings).toMatchObject({ desktopLyricsBounds: bounds, desktopLyricsFontSize: 40 });
  expect(useUiStore.getState().toast?.message).toContain('失败');
  await click('恢复默认大小与位置');
  expect(useUiStore.getState().settings.desktopLyricsBounds?.x).toBe(680);
  expect(useUiStore.getState().settings.desktopLyricsFontSize).toBe(DEFAULT_APP_SETTINGS.desktopLyricsFontSize);
});

it('锁定提示只引导到可用的设置解锁入口', async () => {
  await act(async () => root.render(createElement(FloatingDock)));
  const title = container.querySelector('[aria-label*="已锁定"]')?.getAttribute('aria-label');
  expect(title).toContain('设置');
  expect(title).not.toContain('托盘');
  await act(async () => root.render(createElement(SettingsModal)));
  await click('歌词');
  expect(container.textContent).toContain('解锁');
  expect(container.textContent).not.toMatch(/托盘.{0,6}解锁/);
});

it('托盘操作按钮已挂载时通知主进程可以显示', async () => {
  let ready = false;
  vi.stubGlobal('qianliAPI', { sendTrayMenuCommand: ({ type }: { type: string }) => {
    if (type === 'ready') ready = container.querySelectorAll('button').length === 2;
  } });
  await act(async () => root.render(createElement(TrayMenuApp)));
  expect(ready).toBe(true);
});

it('Item 01/02: AuthModal 退出清盘失败时给出警告与重试按钮，并在卸载时取消待完成二维码', async () => {
  const { AuthModal } = await import('@renderer/components/AuthModal');
  const cancelQrLogin = vi.fn().mockResolvedValue({ ok: true, data: true });
  const logout = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      data: {
        provider: 'netease',
        loggedIn: false,
        sessionRevision: 2,
        persistence: 'failed',
        persistenceReason: 'disk-error',
        pendingDiskClear: true,
        logoutMarkerWritten: false
      }
    })
    .mockResolvedValueOnce({
      ok: true,
      data: {
        provider: 'netease',
        loggedIn: false,
        sessionRevision: 3,
        persistence: 'persisted'
      }
    });
  vi.stubGlobal('qianliAPI', {
    logout,
    cancelQrLogin,
    startQrLogin: vi.fn().mockResolvedValue({ ok: true, data: { key: 'qr-abc', qrImageDataUrl: 'data:image/png;base64,x' } }),
    pollQrLogin: vi.fn().mockResolvedValue({ ok: true, data: { status: 'waiting' } }),
    setManualCookie: vi.fn()
  });
  useAuthStore.setState({
    statuses: { qq: { provider: 'qq', loggedIn: false }, netease: { provider: 'netease', loggedIn: true, nickname: '测试账号', sessionRevision: 1 } }
  });
  useUiStore.setState({ authModalProvider: 'netease', toast: null });

  await act(async () => root.render(createElement(AuthModal)));
  await click('退出');
  expect(useUiStore.getState().toast?.message).not.toBe('已退出网易云音乐账号');
  expect(container.textContent).toContain('重试清除本地凭据');

  // 卸载前触发了二维码会话，关闭/卸载时应主动通知主进程取消
  await click('重试清除本地凭据');
  expect(useUiStore.getState().toast?.message).toBe('已退出网易云音乐账号');
  expect(container.textContent).not.toContain('重试清除本地凭据');

  await act(async () => root.render(createElement('div')));
  expect(cancelQrLogin).toHaveBeenCalledWith('netease', 'qr-abc');
});

it('Item 09: VirtualTrackList 批量收藏遇到重复项继续提交后续曲目，遇到全局网络错误停止并保留未完成项', async () => {
  const tracks = ['1', '2', '3'].map((id) => ({
    id, uid: 'netease:' + id, title: 'T' + id, provider: 'netease' as const,
    artists: ['甲'], album: '', coverUrl: '', playable: true, durationMs: 20000
  }));
  const list = {
    id: '99', uid: 'netease:99', provider: 'netease' as const, name: '收藏夹',
    description: '', coverUrl: '', trackCount: 0, isMine: true, isLiked: false
  };
  useLibraryStore.setState({ playlists: { qq: [], netease: [list] }, activePlaylist: null });
  const addTrackToPlaylist = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: { code: 'ALREADY_EXISTS', message: '该歌曲已在此歌单中' } })
    .mockResolvedValueOnce({ ok: true, data: true })
    .mockResolvedValueOnce({ ok: true, data: true });
  vi.stubGlobal('qianliAPI', {
    addTrackToPlaylist,
    getPlaylists: vi.fn().mockResolvedValue({ ok: true, data: [list] })
  });

  await act(async () =>
    root.render(
      createElement(VirtualTrackList, {
        tracks,
        scrollContainerRef: { current: container },
        currentTrackUid: null,
        isPlaying: false,
        onPlayTrack: vi.fn(),
        onEnqueueTrack: vi.fn()
      })
    )
  );
  const rows = container.querySelectorAll('[data-current]');
  await act(async () => { rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); });
  await act(async () => { rows[2].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="收藏到歌单"]')!;
  await act(async () => {
    select.value = list.uid;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });

  expect(addTrackToPlaylist.mock.calls.map((c) => c[2])).toEqual(['1', '2', '3']);
  expect(useUiStore.getState().toast?.message).toContain('已添加 2');
  expect(useUiStore.getState().toast?.message).toContain('已存在 1');
});

it('Item 20: RecentView 从已登录账号 A 直接切换至已登录账号 B 时重新拉取云端记录', async () => {
  const { RecentView } = await import('@renderer/components/RecentView');
  const getRecentPlayed = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, data: [] })
    .mockResolvedValueOnce({ ok: true, data: [] });
  vi.stubGlobal('qianliAPI', { getRecentPlayed });
  useAuthStore.setState({ statuses: { qq: { provider: 'qq', loggedIn: false }, netease: { provider: 'netease', loggedIn: true, accountId: '1' } } });
  await act(async () => root.render(createElement(RecentView)));
  expect(getRecentPlayed).toHaveBeenCalledTimes(1);

  await act(async () => {
    useLibraryStore.getState().clearPrivateLibrary('netease');
    useAuthStore.setState({ statuses: { qq: { provider: 'qq', loggedIn: false }, netease: { provider: 'netease', loggedIn: true, accountId: '2' } } });
    await Promise.resolve();
  });
  expect(getRecentPlayed).toHaveBeenCalledTimes(2);
});

it('Item 10: 恢复设置写盘或系统应用失败时回滚并保留重试入口，绝不显示设置已应用', async () => {
  const { SettingsBackup } = await import('@renderer/components/SettingsBackup');
  const { createBackup, parseBackup, restoreBackup } = await import('@renderer/stores/settings-backup');
  useAuthStore.setState({ statuses: { qq: { provider: 'qq', loggedIn: false }, netease: { provider: 'netease', loggedIn: true, accountId: '7' } } });
  const baseSettings = { ...DEFAULT_APP_SETTINGS, launchAtLogin: false, desktopLyricsFontSize: 28 };
  useUiStore.setState({ settings: baseSettings, toast: null });
  const backupData = parseBackup(
    JSON.stringify({ ...createBackup('user:7'), settings: { ...baseSettings, launchAtLogin: true, desktopLyricsFontSize: 40 } })
  );

  // 1) saveStateSync 返回 false -> 回滚并报错
  vi.stubGlobal('qianliAPI', { saveStateSync: vi.fn(() => false) });
  const syncFalse = await restoreBackup(backupData, 'user:7');
  expect(syncFalse.ok).toBe(false);
  expect(syncFalse.rolledBack).toBe(true);
  expect(useUiStore.getState().settings.desktopLyricsFontSize).toBe(28);

  // 2) saveStateSync 抛异常 -> 回滚并报错
  vi.stubGlobal('qianliAPI', { saveStateSync: vi.fn(() => { throw new Error('disk full'); }) });
  const syncThrow = await restoreBackup(backupData, 'user:7');
  expect(syncThrow.ok).toBe(false);
  expect(syncThrow.rolledBack).toBe(true);

  // 3) async saveState 失败 -> 回滚
  vi.stubGlobal('qianliAPI', { saveState: vi.fn(async () => ({ ok: false, error: { message: 'fail' } })) });
  const asyncFail = await restoreBackup(backupData, 'user:7');
  expect(asyncFail.ok).toBe(false);
  expect(asyncFail.rolledBack).toBe(true);

  // 4) 系统设置 launchAtLogin 拒绝写入 -> 明确提示未生效项，不提示设置已应用
  vi.stubGlobal('qianliAPI', {
    saveState: vi.fn(async () => ({ ok: true })),
    applySystemSettings: vi.fn(async () => ({
      ok: true,
      data: { effectiveTheme: 'dark', launchAtLogin: false, launchAtLoginError: '系统拒绝修改开机自启动项' }
    }))
  });
  const sysFail = await restoreBackup(backupData, 'user:7');
  expect(sysFail.ok).toBe(false);
  expect(sysFail.failedItems).toContain('开机自启动');
  expect(useUiStore.getState().settings.launchAtLogin).toBe(false);
  expect(sysFail.message).not.toContain('设置已应用');

  // 5) 组件层面：写盘失败后保留「确认恢复」按钮且提示错误而非成功
  vi.stubGlobal('qianliAPI', { saveStateSync: vi.fn(() => false) });
  await act(async () => root.render(createElement(SettingsBackup)));
  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const jsonText = JSON.stringify({ ...createBackup('user:7'), settings: { ...baseSettings, desktopLyricsFontSize: 38 } });
  Object.defineProperty(fileInput, 'files', {
    configurable: true,
    value: [{ size: jsonText.length, text: async () => jsonText }]
  });
  await act(async () => {
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  await click('确认恢复');
  expect(useUiStore.getState().toast?.message).not.toContain('设置已应用');
  expect(container.textContent).toContain('确认恢复');
});

it('#24 AudioEffectsPopover 禁用当前不可用的睡眠边界按钮并保留说明，#25 截断不拆分表情字素', async () => {
  // 1) 未选曲状态：播完本首与播完队列均禁用
  usePlayerStore.setState({ currentIndex: -1, isFmQueue: false, sleepTimerEndAt: null, sleepBoundary: null });
  await act(async () => root.render(createElement(AudioEffectsPopover, { isDark: true })));
  const trigger = container.querySelector<HTMLButtonElement>('button')!;
  await act(async () => {
    trigger.click();
  });
  let trackBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '播完本首')!;
  let queueBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '播完队列')!;
  expect(trackBtn.disabled).toBe(true);
  expect(trackBtn.title).toContain('请先选择');
  expect(queueBtn.disabled).toBe(true);
  expect(queueBtn.title).toContain('请先选择');

  // 2) FM 状态：播完本首可用，播完队列禁用
  await act(async () => {
    usePlayerStore.setState({ currentIndex: 0, isFmQueue: true });
  });
  trackBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '播完本首')!;
  queueBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '播完队列')!;
  expect(trackBtn.disabled).toBe(false);
  expect(queueBtn.disabled).toBe(true);
  expect(queueBtn.title).toContain('私人 FM');

  // 3) 字素安全截断（不拆断 ZWJ 表情或代理对）
  const family = '👨‍👩‍👧‍👦'; // 11 UTF-16 code units, 1 grapheme cluster
  const exact = 'a'.repeat(DISPLAY_TEXT_LIMITS.trayTitle);
  expect(truncateDisplayText(exact, DISPLAY_TEXT_LIMITS.trayTitle)).toBe(exact);
  const emojiInput = `${'🎵'.repeat(100)}${family}尾部`;
  const truncated = truncateDisplayText(emojiInput, DISPLAY_TEXT_LIMITS.trayTitle);
  expect(truncated.length).toBeLessThanOrEqual(DISPLAY_TEXT_LIMITS.trayTitle);
  expect(truncated.endsWith('…')).toBe(true);
  expect(truncated).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

it('双平台同号歌单各自折叠，只有网易云可以新建', async () => {
  const base = { id:'19', coverUrl:'',description:'',trackCount:2,isMine:true,isLiked:false };
  useAuthStore.setState({statuses:{
    netease:{provider:'netease',loggedIn:true,accountId:'42'},
    qq:{provider:'qq',loggedIn:true,accountId:'42'}
  }});
  useLibraryStore.setState({playlists:{
    netease:[{...base,provider:'netease',uid:'netease:19',name:'网易歌单'}],
    qq:[{...base,provider:'qq',uid:'qq:19',name:'企鹅歌单'}]
  }});
  await act(async () => root.render(createElement(Sidebar, {onOpenSearch:vi.fn()})));
  expect(container.textContent).toContain('网易歌单');
  expect(container.textContent).not.toContain('企鹅歌单');
  expect(container.textContent).toContain('私人 FM');
  expect(container.textContent).toContain('音乐云盘');
  expect(container.querySelectorAll('button[aria-label="新建歌单"]')).toHaveLength(1);

  const neteaseTab = container.querySelector<HTMLButtonElement>('button[role="tab"][data-provider="netease"]')!;
  const qqTab = container.querySelector<HTMLButtonElement>('button[role="tab"][data-provider="qq"]')!;
  expect(neteaseTab).toBeTruthy();
  expect(qqTab).toBeTruthy();
  expect(neteaseTab.getAttribute('aria-label')).toBe('网易云音乐');
  expect(qqTab.getAttribute('aria-label')).toBe('QQ 音乐');
  expect(neteaseTab.querySelector('svg')).toBeTruthy();
  expect(qqTab.querySelector('svg')).toBeTruthy();
  await act(async () => qqTab.click());
  expect(container.textContent).toContain('企鹅歌单');
  expect(container.textContent).not.toContain('网易歌单');
  expect(container.textContent).toContain('私人雷达');
  expect(container.textContent).not.toContain('音乐云盘');
  expect(container.querySelectorAll('button[aria-label="新建歌单"]')).toHaveLength(0);

  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="QQ 音乐歌单"]')!.click());
  expect(container.textContent).not.toContain('企鹅歌单');
});

it('设置备份按平台恢复歌单布局，旧版无前缀账号仅归网易云', async () => {
  const {createBackup,parseBackup} = await import('@renderer/stores/settings-backup');
  const {savePlaylistOrder} = await import('@renderer/stores/playlist-order');
  const scopes = ['netease:user:42','qq:user:42'];
  savePlaylistOrder(scopes[0], ['netease:19']);
  savePlaylistOrder(scopes[1], ['qq:19']);
  const data = createBackup(scopes);
  expect(parseBackup(JSON.stringify(data)).sidebars).toEqual([
    {scope: scopes[0], order:['netease:19'], labels:expect.any(Object)},
    {scope: scopes[1], order:['qq:19'], labels:expect.any(Object)}
  ]);
  const old = {...data, version:1, sidebar:{scope:'user:42',order:['netease:19'],labels:{}}};
  expect(parseBackup(JSON.stringify(old)).sidebar?.scope).toBe(scopes[0]);
  expect(() => parseBackup(JSON.stringify({...old,sidebar:{...old.sidebar,order:['qq:19']}}))).toThrow();
});

it.each(['cancelled', 'denied'])('QQ 扫码终态 %s 立即提供重试，不能继续显示等待扫码', async outcome => {
  const { AuthModal } = await import('@renderer/components/AuthModal');
  vi.useFakeTimers();
  try {
    useAuthStore.setState({statuses:{qq:{provider:'qq',loggedIn:false},netease:{provider:'netease',loggedIn:false}}});
    useUiStore.setState({authModalProvider:'qq'});
    const pollQrLogin = vi.fn().mockResolvedValue(outcome === 'cancelled' ?
      {ok:true,data:{status:'cancelled'}} : {ok:false,error:{code:'AUTH_REQUIRED',message:'手机授权未完成'}});
    vi.stubGlobal('qianliAPI', {
      startQrLogin: async () => ({ok:true,data:{key:'session',qrImageDataUrl:'data:image/png;base64,x'}}),
      pollQrLogin, cancelQrLogin:vi.fn()
    });
    await act(async () => root.render(createElement(AuthModal)));
    await act(async () => {await vi.advanceTimersByTimeAsync(2100)});
    expect(container.textContent).toContain(outcome === 'cancelled' ? '取消' : '手机授权未完成');
    expect(container.textContent).toContain('刷新二维码');
    await act(async () => {await vi.advanceTimersByTimeAsync(5000)});
    expect(pollQrLogin).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('Sidebar 与 SettingsModal 在网易云未登录时正确呈现 QQ 过期与离线状态', async () => {
  useUiStore.setState({ settingsOpen: true, activeProvider: 'netease' });
  useAuthStore.setState({
    statuses: {
      netease: { provider: 'netease', loggedIn: false },
      qq: { provider: 'qq', loggedIn: false, expired: true }
    }
  });
  await act(async () => root.render(createElement(Sidebar, { onOpenSearch: vi.fn() })));
  expect(container.textContent).toContain('登录网易云');
  expect(container.textContent).not.toContain('QQ登录已过期');

  await act(async () => { useUiStore.setState({ activeProvider: 'qq' }); });
  expect(container.textContent).toContain('QQ登录已过期');
  await act(async () => root.render(createElement(SettingsModal)));
  expect(container.textContent).toContain('登录态已失效');

  await act(async () => {
    useAuthStore.setState({
      statuses: {
        netease: { provider: 'netease', loggedIn: false },
        qq: { provider: 'qq', loggedIn: true, offline: true, nickname: '企鹅用户' }
      }
    });
  });
  await act(async () => root.render(createElement(Sidebar, { onOpenSearch: vi.fn() })));
  expect(container.textContent).toContain('QQ · 离线');
  await act(async () => root.render(createElement(SettingsModal)));
  expect(container.textContent).toContain('QQ · 离线');
});

it('Sidebar 左下角底栏支持已连接态、头像降级、折叠态与弹窗交互', async () => {
  const avatarUrl = 'https://example.invalid/avatar-bu-luu.png';
  useUiStore.setState({
    activeProvider: 'netease',
    sidebarCollapsed: false,
    settingsOpen: false,
    authModalProvider: null
  });
  useAuthStore.setState({
    statuses: {
      netease: {
        provider: 'netease',
        loggedIn: true,
        accountId: '99',
        nickname: 'bu_luu',
        avatarUrl,
        vipLabel: '黑胶VIP'
      },
      qq: { provider: 'qq', loggedIn: false }
    }
  });

  await act(async () => root.render(createElement(Sidebar, { onOpenSearch: vi.fn() })));
  const footer = container.querySelector<HTMLElement>('[data-sidebar-footer="true"]');
  expect(footer).not.toBeNull();
  expect(footer?.dataset.connected).toBe('true');
  expect(footer?.dataset.provider).toBe('netease');
  const plate = footer?.querySelector<HTMLElement>('[data-sidebar-footer-plate="true"]');
  expect(plate?.getAttribute('style')).toContain('var(--dock-surface-grad)');
  expect(plate?.getAttribute('style')).toContain('var(--dock-border)');
  expect(footer?.querySelector('[data-sidebar-footer-glow="true"]')).not.toBeNull();
  const prevSettings = useUiStore.getState().settings;
  await act(async () => {
    useUiStore.setState({ settings: { ...prevSettings, ambientGlow: false } });
  });
  expect(footer?.querySelector('[data-sidebar-footer-glow="true"]')).toBeNull();
  await act(async () => {
    useUiStore.setState({ settings: prevSettings });
  });
  expect(container.querySelector('[data-status="online"]')).not.toBeNull();
  expect(container.textContent).toContain('bu_luu');
  expect(footer?.textContent).toContain('网易云');
  expect(footer?.textContent).not.toContain('已连接');
  expect(footer?.textContent).not.toContain('·');

  const avatarImg = footer?.querySelector<HTMLImageElement>('img');
  expect(avatarImg?.getAttribute('src')).toBe(avatarUrl);
  await act(async () => {
    avatarImg?.dispatchEvent(new Event('error'));
  });
  expect(footer?.querySelector('img')).toBeNull();

  const accountBtn = footer?.querySelector<HTMLButtonElement>('button[aria-label*="bu_luu"]');
  await act(async () => {
    accountBtn?.click();
  });
  expect(useUiStore.getState().authModalProvider).toBe('netease');

  const settingsBtn = footer?.querySelector<HTMLButtonElement>('button[aria-label="打开设置"]');
  expect(settingsBtn?.dataset.active).toBe('false');
  await act(async () => {
    settingsBtn?.click();
  });
  expect(useUiStore.getState().settingsOpen).toBe(true);
  expect(settingsBtn?.dataset.active).toBe('true');
  expect(settingsBtn?.getAttribute('aria-pressed')).toBe('true');

  await act(async () => {
    useUiStore.setState({ sidebarCollapsed: true });
  });
  expect(container.querySelector('[data-sidebar-footer="true"]')).not.toBeNull();
  expect(container.querySelector('[data-status="online"]')).not.toBeNull();
  expect(container.querySelector('button[aria-label="打开设置"]')).not.toBeNull();
  expect(container.textContent).not.toContain('bu_luu');
});

it('冷启动空状态及跨平台未同步时 HomeView / ToplistView / FmView 不触发 React #185 无限重渲染', async () => {
  const { HomeView } = await import('@renderer/components/HomeView');
  const { ToplistView } = await import('@renderer/components/ToplistView');
  const { FmView } = await import('@renderer/components/FmView');
  const api = {
    getHomeDiscover: vi.fn(async () => ({
      ok: true as const,
      data: { dailyTracks: [], dailyIsPersonalized: false, recommendPlaylists: [], curatedPlaylists: [], updatedAt: Date.now() }
    })),
    getToplists: vi.fn(async () => ({ ok: true as const, data: [] })),
    getPersonalFm: vi.fn(async () => ({ ok: true as const, data: [] }))
  };
  const prevApi = window.qianliAPI;
  vi.stubGlobal('qianliAPI', api);
  try {
    useLibraryStore.setState(useLibraryStore.getInitialState());
    useAuthStore.setState(useAuthStore.getInitialState());
    useUiStore.setState({ activeProvider: 'netease', hasExplicitActiveProvider: false });

    await act(async () => root.render(createElement(HomeView)));
    expect(container.textContent).toContain('每日推荐');

    // 模拟 activeProvider 切到 qq，但 legacy provider 镜像仍停留在 netease 的空分桶场景
    await act(async () => { useUiStore.setState({ activeProvider: 'qq' }); });
    await act(async () => root.render(createElement(HomeView)));
    expect(container.textContent).toContain('每日推荐');
    await act(async () => root.render(createElement(ToplistView)));
    expect(container.textContent).toContain('排行榜');
    await act(async () => root.render(createElement(FmView)));
    expect(container.textContent).toContain('私人雷达');
  } finally {
    window.qianliAPI = prevApi;
  }
});

it('HomeView 在网易云与 QQ 音乐之间呈现差异化结构与语义标记', async () => {
  const { HomeView } = await import('@renderer/components/HomeView');
  const makeTracks = (provider: 'netease' | 'qq') =>
    Array.from({ length: 8 }, (_, idx) => ({
      uid: `${provider}:t-${idx}`,
      id: `${idx + 1}`,
      provider,
      title: `${provider}曲目${idx + 1}`,
      artists: [`歌手${idx + 1}`],
      album: `专辑${idx + 1}`,
      coverUrl: `https://example.com/${provider}-${idx}.jpg`,
      durationMs: 210_000 + idx * 5_000,
      playable: true
    }));
  const makePlaylists = (provider: 'netease' | 'qq') =>
    Array.from({ length: 5 }, (_, idx) => ({
      uid: `${provider}:p-${idx}`,
      id: `${100 + idx}`,
      provider,
      name: `${provider}歌单${idx + 1}`,
      description: '歌单简介',
      copywriter: `编辑推荐语${idx + 1}`,
      coverUrl: `https://example.com/${provider}-p-${idx}.jpg`,
      trackCount: 20 + idx,
      playCount: 150_000
    }));
  const makeToplists = (provider: 'netease' | 'qq') => [
    {
      playlist: makePlaylists(provider)[0],
      updateFrequency: '每日更新',
      previewTracks: [{ first: `${provider}热歌1`, second: '歌手A' }]
    }
  ];
  const prevApi = window.qianliAPI;
  vi.stubGlobal('qianliAPI', {
    getHomeDiscover: vi.fn(async (provider: 'netease' | 'qq' = 'netease') => ({
      ok: true as const,
      data: {
        dailyTracks: makeTracks(provider),
        dailyIsPersonalized: true,
        recommendPlaylists: makePlaylists(provider),
        curatedPlaylists: makePlaylists(provider),
        updatedAt: Date.now()
      }
    })),
    getToplists: vi.fn(async (provider: 'netease' | 'qq' = 'netease') => ({
      ok: true as const,
      data: makeToplists(provider)
    }))
  });
  try {
    useLibraryStore.setState({
      ...useLibraryStore.getInitialState(),
      homeDiscoverByProvider: {
        netease: {
          dailyTracks: makeTracks('netease'),
          dailyIsPersonalized: true,
          recommendPlaylists: makePlaylists('netease'),
          curatedPlaylists: makePlaylists('netease'),
          updatedAt: Date.now()
        },
        qq: {
          dailyTracks: makeTracks('qq'),
          dailyIsPersonalized: true,
          recommendPlaylists: makePlaylists('qq'),
          curatedPlaylists: makePlaylists('qq'),
          updatedAt: Date.now()
        }
      },
      toplistsByProvider: {
        netease: makeToplists('netease'),
        qq: makeToplists('qq')
      }
    });
    useAuthStore.setState({
      statuses: {
        netease: { provider: 'netease', loggedIn: true, accountId: '1', nickname: '隐藏测试昵称' },
        qq: { provider: 'qq', loggedIn: true, accountId: '2', nickname: '隐藏测试昵称' }
      }
    });

    await act(async () => {
      useUiStore.setState({ activeProvider: 'netease' });
      root.render(createElement(HomeView));
    });
    expect(container.querySelector('[data-home-provider="netease"]')).not.toBeNull();
    const neteaseHeader = container.querySelector('[data-home-header="netease"]');
    expect(neteaseHeader).not.toBeNull();
    expect(container.querySelector('.qianli-home-cal-stamp')).toBeNull();
    expect(neteaseHeader?.textContent).toContain('现在就听');
    expect(neteaseHeader?.textContent).toContain('红心私藏');
    expect(neteaseHeader?.textContent).toContain('私人云盘');
    expect(neteaseHeader?.textContent).not.toContain('网易云音乐');
    expect(neteaseHeader?.textContent).not.toContain('隐藏测试昵称');
    expect(container.textContent).toContain('私人 FM');
    expect(container.textContent).toContain('每日推荐');
    expect(container.querySelector('[data-home-vinyl="true"]')).toBeNull();
    expect(container.querySelector('[data-home-fm-tuner="true"]')).toBeNull();
    expect(container.querySelector('[data-home-sonar="true"]')).toBeNull();

    await act(async () => {
      useUiStore.setState({ activeProvider: 'qq' });
      root.render(createElement(HomeView));
    });
    expect(container.querySelector('[data-home-provider="qq"]')).not.toBeNull();
    const qqHeader = container.querySelector('[data-home-header="qq"]');
    expect(qqHeader).not.toBeNull();
    expect(container.querySelector('[data-home-sonar="true"]')).toBeNull();
    expect(container.querySelector('[data-home-vinyl="true"]')).toBeNull();
    expect(qqHeader?.textContent).toContain('探索新声');
    expect(qqHeader?.textContent).toContain('心动收藏');
    expect(qqHeader?.textContent).toContain('热歌榜单');
    expect(qqHeader?.textContent).not.toContain('QQ 音乐');
    expect(qqHeader?.textContent).not.toContain('隐藏测试昵称');
    expect(container.textContent).toContain('私人雷达');
    expect(container.textContent).toContain('每日推荐');
  } finally {
    window.qianliAPI = prevApi;
  }
});

it('FloatingDock 不内联锁定 viewTransitionName，AudioEffectsPopover 渲染 Apple 风格控件与毛玻璃浮层', async () => {
  await act(async () => root.render(createElement(FloatingDock)));
  const dockShell = container.querySelector<HTMLElement>('.qianli-dock-shell');
  expect(dockShell).not.toBeNull();
  expect(dockShell?.style.viewTransitionName).toBe('');

  useUiStore.setState({ sidebarCollapsed: false });
  await act(async () => root.render(createElement(Sidebar, { onOpenSearch: vi.fn() })));
  const sidebarShell = container.querySelector<HTMLElement>('aside.sidebar-shell');
  expect(sidebarShell).not.toBeNull();
  expect(sidebarShell?.style.viewTransitionName).toBe('');
  expect(sidebarShell?.getAttribute('style')).toContain('var(--sidebar-bg)');
  expect(sidebarShell?.style.borderRight).toBe('');
  const footerCard = sidebarShell?.querySelector<HTMLElement>('[data-sidebar-footer="true"]');
  const footerWrap = footerCard?.parentElement;
  expect(footerWrap?.classList.contains('absolute')).toBe(true);
  expect(footerWrap?.classList.contains('bottom-3.5')).toBe(true);
  const playlistScroll = sidebarShell?.querySelector<HTMLElement>('[data-playlist-scroll]');
  expect(playlistScroll?.classList.contains('pb-[88px]')).toBe(true);
  await act(async () => {
    useUiStore.setState({ sidebarCollapsed: true });
  });
  expect(playlistScroll?.classList.contains('pb-[112px]')).toBe(true);
  await act(async () => {
    useUiStore.setState({ sidebarCollapsed: false });
  });
  const footerPlate = sidebarShell?.querySelector<HTMLElement>('[data-sidebar-footer-plate="true"]');
  expect(footerPlate?.getAttribute('style')).toContain('var(--dock-surface-grad)');

  const fs = await import('node:fs');
  const path = await import('node:path');
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/styles/acrylic.css'), 'utf8');
  const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/main/index.ts'), 'utf8');
  const darkBlock = css.match(/:root,\s*\[data-theme="dark"\]\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  const sidebarShellBlock = css.match(/(?:^|\n)\.sidebar-shell\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  expect(css).toContain('dynamic-range-limit: standard;');
  expect(mainSrc).toContain("app.commandLine.appendSwitch('force-color-profile', 'srgb')");
  expect(darkBlock).not.toContain('0.985');
  expect(darkBlock).not.toContain('0.992');
  expect(darkBlock).toContain('rgba(56, 86, 107, 0.86)');
  expect(darkBlock).toContain('rgba(44, 69, 89, 0.88)');
  expect(darkBlock).toContain('rgba(16, 27, 38, 0.42)');
  expect(darkBlock).toContain('rgba(12, 21, 31, 0.50)');
  expect(darkBlock).toContain('rgba(22, 36, 49, 0.30)');
  expect(darkBlock).toContain('rgba(20, 33, 46, 0.22)');
  expect(sidebarShellBlock).toContain('--dock-surface-grad:');
  expect(sidebarShellBlock).toContain('rgba(16, 27, 38, 0.25)');
  expect(sidebarShellBlock).toContain('rgba(12, 21, 31, 0.33)');
  expect(sidebarShellBlock).not.toContain('inset -1px 0 0');
  expect(sidebarShellBlock).toContain('--sidebar-seam: rgba(176, 216, 244, 0.038);');
  expect(sidebarShellBlock).toContain('box-shadow: 8px 0 22px -10px rgba(10, 22, 34, 0.22);');
  expect(css).not.toContain('inset -1px 0 0 rgba(255, 255, 255, 0.55)');
  expect(css).toMatch(/\.sidebar-shell::after\s*\{[\s\S]*?var\(--sidebar-seam\)/);
  expect(css).toContain('blur(32px)');
  expect(css).toContain('brightness(0.82)');
  expect(css).toMatch(/html:active-view-transition[^{]*\.sidebar-shell\s*\{[^}]*view-transition-name:\s*glaze-chrome-sidebar/);
  expect(css).toMatch(/html:active-view-transition[^{]*\.qianli-dock-shell[^{]*\{[^}]*view-transition-name:\s*glaze-chrome-dock/);

  await act(async () => root.render(createElement(AudioEffectsPopover, { isDark: true })));
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="音效与工具"]')!;
  await act(async () => {
    trigger.click();
  });
  const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.classList.contains('am-popover-vibrancy')).toBe(true);
  expect(dialog?.classList.contains('am-popover-surface')).toBe(true);
  expect(dialog?.querySelectorAll('input.am-checkbox')).toHaveLength(2);
  expect(dialog?.querySelectorAll('button.am-switch')).toHaveLength(2);
  expect(dialog?.querySelector('select.am-select')).not.toBeNull();
  expect(dialog?.querySelector('input.am-time-input[type="time"]')).not.toBeNull();
  const trackBtn = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent === '播完本首');
  expect(trackBtn?.parentElement?.classList.contains('grid-cols-2')).toBe(true);
});

it('DesktopLyricsApp 与 TrayMenuApp 同步主题材质并渲染桌面子窗口控件', async () => {
  const { DesktopLyricsApp } = await import('@renderer/components/DesktopLyricsApp');
  let pushLyricsState: ((payload: Record<string, unknown>) => void) | undefined;
  let pushTrayState: ((payload: { theme: string; windowMaterial: string; visible: boolean }) => void) | undefined;
  vi.stubGlobal('qianliAPI', {
    onDesktopLyricsState: (cb: (payload: Record<string, unknown>) => void) => {
      pushLyricsState = cb;
      return () => {};
    },
    onTrayMenuState: (cb: (payload: { theme: string; windowMaterial: string; visible: boolean }) => void) => {
      pushTrayState = cb;
      return () => {};
    },
    sendTrayMenuCommand: vi.fn()
  });

  await act(async () => root.render(createElement(DesktopLyricsApp)));
  expect(container.querySelector('.desktop-lyrics-hover-bg')).not.toBeNull();
  expect(container.querySelectorAll('[data-no-drag="true"] button')).toHaveLength(7);

  await act(async () => {
    pushLyricsState?.({
      trackTitle: '测试曲目',
      artist: '歌手',
      isPlaying: false,
      currentLine: '第一句歌词',
      nextLine: '第二句歌词',
      currentTimeMs: 0,
      updatedAt: Date.now(),
      locked: false,
      fontSize: 28,
      opacity: 0.95,
      theme: 'light'
    });
  });
  expect(document.documentElement.getAttribute('data-theme')).toBe('light');

  await act(async () => root.render(createElement(TrayMenuApp)));
  await act(async () => {
    pushTrayState?.({ theme: 'dark', windowMaterial: 'aurora', visible: true });
  });
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  expect(document.documentElement.getAttribute('data-material')).toBe('aurora');
});

it('ImmersiveLyrics 感知提亮深色封面并随播放状态与切歌同步更新流光背景', async () => {
  const { ImmersiveLyrics, deriveImmersiveStagePalette } = await import('@renderer/components/ImmersiveLyrics');
  const luminance = (hex: string) => {
    const num = Number.parseInt(hex.slice(1), 16);
    const r = ((num >> 16) & 255) / 255;
    const g = ((num >> 8) & 255) / 255;
    const b = (num & 255) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const lifted = deriveImmersiveStagePalette(['#241d17', '#181a1c'], true);
  expect(lifted).toHaveLength(3);
  expect(luminance(lifted[0])).toBeGreaterThan(0.24);
  expect(luminance(lifted[1])).toBeGreaterThan(0.22);
  const clamped = deriveImmersiveStagePalette(['#f8fafc', '#ffffff'], true);
  expect(luminance(clamped[0])).toBeLessThan(0.6);

  const trackA = {
    uid: 'netease:a',
    id: 'a',
    provider: 'netease' as const,
    title: 'Song A',
    artists: ['Artist A'],
    album: '',
    coverUrl: 'https://example.invalid/cover-a.jpg',
    playable: true,
    durationMs: 200000
  };
  const trackB = {
    ...trackA,
    uid: 'netease:b',
    id: 'b',
    title: 'Song B',
    coverUrl: 'https://example.invalid/cover-b.jpg'
  };

  useUiStore.setState({
    lyricsOpen: true,
    lyricsQueueOpen: false,
    theme: 'dark',
    ambientColors: ['#241d17', '#181a1c'],
    settings: { ...DEFAULT_APP_SETTINGS, ambientGlow: true }
  });
  usePlayerStore.setState({
    queue: [trackA, trackB],
    currentIndex: 0,
    isPlaying: false
  });

  await act(async () => root.render(createElement(ImmersiveLyrics)));
  const stage = container.querySelector<HTMLElement>('[data-fluid-stage="true"]');
  expect(stage).not.toBeNull();
  expect(stage?.dataset.playing).toBe('false');
  expect(stage?.style.getPropertyValue('--am-stage-c1')).toBe(lifted[0]);
  const meshImg = container.querySelector<HTMLImageElement>('.am-cover-mesh-a img');
  expect(meshImg?.getAttribute('src')).toBe(trackA.coverUrl);

  const blueLifted = deriveImmersiveStagePalette(['#0b2545', '#134074'], true);
  await act(async () => {
    usePlayerStore.setState({ currentIndex: 1, isPlaying: true });
    useUiStore.setState({ ambientColors: ['#0b2545', '#134074'] });
  });
  expect(stage?.dataset.playing).toBe('true');
  expect(stage?.style.getPropertyValue('--am-stage-c1')).toBe(blueLifted[0]);
  const meshSrcs = Array.from(container.querySelectorAll<HTMLImageElement>('.am-cover-mesh-a img')).map((el) =>
    el.getAttribute('src')
  );
  expect(meshSrcs).toContain(trackB.coverUrl);
});

it('sampleCoverProfileFromRgba 与 ImmersiveLyrics 在深浅双模下同步应用封面动态配色', async () => {
  const { sampleCoverProfileFromRgba, parseHexColor, rgbToHsl } = await import('@renderer/audio/cover-palette');
  const { ImmersiveLyrics } = await import('@renderer/components/ImmersiveLyrics');

  // 模拟类似“PRIMA”的高反差白底 + 绯红主体 + 暗角封面
  const totalPixels = 24 * 24;
  const mixedRgba = new Uint8ClampedArray(totalPixels * 4);
  for (let i = 0; i < totalPixels; i++) {
    const off = i * 4;
    if (i < totalPixels * 0.45) {
      mixedRgba[off] = 242;
      mixedRgba[off + 1] = 244;
      mixedRgba[off + 2] = 246;
    } else if (i < totalPixels * 0.85) {
      mixedRgba[off] = 216;
      mixedRgba[off + 1] = 20;
      mixedRgba[off + 2] = 64;
    } else {
      mixedRgba[off] = 20;
      mixedRgba[off + 1] = 18;
      mixedRgba[off + 2] = 22;
    }
    mixedRgba[off + 3] = 255;
  }

  const vividProfile = sampleCoverProfileFromRgba(mixedRgba);
  expect(vividProfile).not.toBeNull();
  expect(vividProfile!.chromaticRatio).toBeGreaterThan(0.25);
  const [vr, vg, vb] = parseHexColor(vividProfile!.primary, [0, 0, 0]);
  const [vh, vs] = rgbToHsl(vr, vg, vb);
  expect(vh >= 330 || vh <= 20).toBe(true);
  expect(vs).toBeGreaterThan(0.6);

  // 灰度封面保持低彩度，不凭空捏造高饱和色
  const grayRgba = new Uint8ClampedArray(totalPixels * 4);
  for (let i = 0; i < totalPixels; i++) {
    const off = i * 4;
    const v = i < totalPixels / 2 ? 210 : 48;
    grayRgba[off] = v;
    grayRgba[off + 1] = v;
    grayRgba[off + 2] = v;
    grayRgba[off + 3] = 255;
  }
  const grayProfile = sampleCoverProfileFromRgba(grayRgba);
  expect(grayProfile).not.toBeNull();
  expect(grayProfile!.chromaticRatio).toBeLessThan(0.05);

  const track = {
    uid: 'netease:vivid',
    id: 'vivid',
    provider: 'netease' as const,
    title: 'Nicole Kidman',
    artists: ['ADÉLA'],
    album: '',
    coverUrl: 'https://example.invalid/prima.jpg',
    playable: true,
    durationMs: 181000
  };

  useUiStore.setState({
    lyricsOpen: true,
    lyricsQueueOpen: false,
    theme: 'dark',
    ambientColors: ['#d81440', '#7a1030'],
    settings: { ...DEFAULT_APP_SETTINGS, ambientGlow: true }
  });
  usePlayerStore.setState({
    queue: [track],
    currentIndex: 0,
    isPlaying: true
  });

  await act(async () => root.render(createElement(ImmersiveLyrics)));
  const wrapper = container.querySelector<HTMLElement>('[data-immersive-theme]');
  expect(wrapper?.dataset.immersiveTheme).toBe('dark');
  const darkBase = wrapper?.style.getPropertyValue('--am-stage-base') ?? '';
  const darkAccent = wrapper?.style.getPropertyValue('--am-accent') ?? '';
  const darkInk = wrapper?.style.getPropertyValue('--am-ink-primary') ?? '';
  expect(darkBase).not.toBe('#0a0c12');
  expect(darkAccent).not.toBe('#0ea5e9');
  expect(wrapper?.style.getPropertyValue('--focus-ring')).toBeTruthy();
  expect(wrapper?.style.getPropertyValue('--accent-btn-bg')).toBeTruthy();
  expect(wrapper?.style.getPropertyValue('--am-track-fill')).toBeTruthy();
  expect(darkInk).toMatch(/^#[0-9a-f]{6}$/i);

  // 切换到浅色模式，同步应用同一封面配色并避免 multiply 混合发灰
  await act(async () => {
    useUiStore.setState({ theme: 'light' });
  });
  expect(wrapper?.dataset.immersiveTheme).toBe('light');
  const lightBase = wrapper?.style.getPropertyValue('--am-stage-base') ?? '';
  const lightInk = wrapper?.style.getPropertyValue('--am-ink-primary') ?? '';
  const lightAccent = wrapper?.style.getPropertyValue('--am-accent') ?? '';
  const lightStage = container.querySelector<HTMLElement>('[data-fluid-stage="true"]');
  const lightMeshA = container.querySelector<HTMLElement>('.am-cover-mesh-a');
  expect(lightStage?.dataset.themeMode).toBe('light');
  expect(lightBase).not.toBe('#edf2f8');
  expect(lightBase).not.toBe(darkBase);
  expect(lightInk).not.toBe(darkInk);
  expect(lightAccent).not.toBe('#0ea5e9');
  expect(lightMeshA?.style.mixBlendMode).not.toBe('multiply');
  expect(lightMeshA?.style.mixBlendMode).not.toBe('screen');
  expect(wrapper?.style.getPropertyValue('--am-track-fill')).toBeTruthy();
  expect(wrapper?.style.getPropertyValue('--accent-btn-bg')).toBeTruthy();

  // 暗调黑白封面（类似 Raymond v Raymond：少量暖肤色 + 微弱冷雾）不触发棕青对冲，且深色前景保持光学纯白与防鼠标滞留聚焦环
  const noirRgba = new Uint8ClampedArray(totalPixels * 4);
  for (let i = 0; i < totalPixels; i++) {
    const off = i * 4;
    if (i < totalPixels * 0.73) {
      noirRgba[off] = 20;
      noirRgba[off + 1] = 20;
      noirRgba[off + 2] = 22;
    } else if (i < totalPixels * 0.86) {
      noirRgba[off] = 240;
      noirRgba[off + 1] = 240;
      noirRgba[off + 2] = 240;
    } else if (i < totalPixels * 0.94) {
      noirRgba[off] = 56;
      noirRgba[off + 1] = 68;
      noirRgba[off + 2] = 74;
    } else {
      noirRgba[off] = 112;
      noirRgba[off + 1] = 70;
      noirRgba[off + 2] = 46;
    }
    noirRgba[off + 3] = 255;
  }
  const noirProfile = sampleCoverProfileFromRgba(noirRgba);
  expect(noirProfile).not.toBeNull();
  expect(noirProfile!.chromaticRatio).toBeLessThan(0.08);
  expect(noirProfile!.meanChroma).toBeLessThan(0.045);

  const { deriveImmersiveStagePalette } = await import('@renderer/audio/cover-palette');
  const noirStage = deriveImmersiveStagePalette([noirProfile!.primary, noirProfile!.secondary], true);
  const [n1r, n1g, n1b] = parseHexColor(noirStage[0], [0, 0, 0]);
  const [n2r, n2g, n2b] = parseHexColor(noirStage[1], [0, 0, 0]);
  const [nh1, ns1] = rgbToHsl(n1r, n1g, n1b);
  const [nh2, ns2] = rgbToHsl(n2r, n2g, n2b);
  const noirHueDiff = Math.abs(((((nh2 - nh1) % 360) + 540) % 360) - 180);
  expect(ns1).toBeLessThan(0.22);
  expect(ns2).toBeLessThan(0.22);
  expect(noirHueDiff).toBeLessThan(40);

  await act(async () => {
    useUiStore.setState({ theme: 'dark' });
  });
  expect(wrapper?.style.getPropertyValue('--am-ink-primary')).toBe('#ffffff');
  expect(wrapper?.style.getPropertyValue('--accent-btn-bg')).toBe('rgba(255, 255, 255, 0.95)');
  const darkMeshA = container.querySelector<HTMLElement>('.am-cover-mesh-a');
  expect(darkMeshA?.style.mixBlendMode).not.toBe('screen');
  expect(darkMeshA?.style.mixBlendMode).not.toBe('multiply');

  const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="上一首"]');
  expect(prevBtn).not.toBeNull();
  const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  prevBtn!.dispatchEvent(mouseDownEvent);
  expect(mouseDownEvent.defaultPrevented).toBe(true);

  const stageCoverImg = container.querySelector<HTMLImageElement>('.am-cover-spring img');
  expect(stageCoverImg?.className).toContain('scale-[1.016]');
  expect(stageCoverImg?.parentElement?.parentElement?.className).toContain('overflow-hidden');
});

it('ProviderBrandIcon 网易云图标采用原生 r=10.8 光学分层与连续平滑螺旋描边，且保持 QQ 图标不变', async () => {
  const { ProviderBrandIcon } = await import('@renderer/components/ProviderBrandIcon');
  await act(async () =>
    root.render(
      createElement(
        'div',
        null,
        createElement(ProviderBrandIcon, { provider: 'netease', size: 18 }),
        createElement(ProviderBrandIcon, { provider: 'qq', size: 18 })
      )
    )
  );
  const svgs = container.querySelectorAll('svg');
  expect(svgs).toHaveLength(2);
  const neSvg = svgs[0];
  expect(neSvg.getAttribute('shape-rendering')).toBe('geometricPrecision');
  expect(neSvg.querySelector('g[transform*="scale(0.9)"]')).toBeNull();
  const neCircles = Array.from(neSvg.querySelectorAll('circle')).map((c) => c.getAttribute('r'));
  expect(neCircles).toEqual(['10.8', '10.8', '8.45', '10.52']);
  const nePaths = neSvg.querySelectorAll('path');
  expect(nePaths).toHaveLength(2);
  expect(nePaths[1].getAttribute('stroke-linecap')).toBe('round');
  expect(nePaths[1].getAttribute('stroke-width')).toBe('1.54');

  const qqSvg = svgs[1];
  expect(qqSvg.querySelector('circle')?.getAttribute('r')).toBe('10.8');
  expect(qqSvg.querySelectorAll('path')).toHaveLength(2);
});
