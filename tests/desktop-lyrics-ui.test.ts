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
  expect(parsed.settings.desktopLyricsFontSize).toBe(40);
  expect(JSON.stringify(saved)).not.toContain('cookie');
  vi.stubGlobal('qianliAPI', { saveStateSync: () => true });
  restoreBackup({...parsed, sidebar:{scope:'user:42',order:['netease:123'],labels:{}}},'user:7');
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
  useUiStore.setState({ settingsOpen: true, toast: null, settings: {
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
  useAuthStore.setState({ statuses: { netease: { provider:'netease', loggedIn:true, accountId:'42' } } });
  useLibraryStore.setState({ playlists: { netease:lists }, activePlaylist: lists[0] });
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
