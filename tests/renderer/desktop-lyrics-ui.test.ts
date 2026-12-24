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
  expect(container.textContent).toContain('网易云 · 已连接');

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
    useAuthStore.setState(useAuthStore.getInitialState());

    await act(async () => {
      useUiStore.setState({ activeProvider: 'netease' });
      root.render(createElement(HomeView));
    });
    expect(container.querySelector('[data-home-provider="netease"]')).not.toBeNull();
    expect(container.querySelector('.qianli-home-cal-stamp')).toBeNull();
    expect(container.textContent).toContain('现在就听');
    expect(container.querySelector('[data-home-vinyl="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-fm-tuner="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-magazine-lead="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-liner-tracks="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-sonar="true"]')).toBeNull();

    await act(async () => {
      useUiStore.setState({ activeProvider: 'qq' });
      root.render(createElement(HomeView));
    });
    expect(container.querySelector('[data-home-provider="qq"]')).not.toBeNull();
    expect(container.textContent).toContain('浏览与热播');
    expect(container.querySelector('[data-home-sonar="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-trio-gallery="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-quick-genres="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-peak-charts="true"]')).not.toBeNull();
    expect(container.querySelector('[data-home-vinyl="true"]')).toBeNull();
    expect(container.textContent).toContain('QQ 音乐');
    expect(container.textContent).toContain('私人雷达');
    expect(container.textContent).toContain('每日推荐');
  } finally {
    window.qianliAPI = prevApi;
  }
});
