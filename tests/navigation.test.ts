// @vitest-environment jsdom
import { it, expect, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { installNavigation } from '@renderer/utils/navigation';
import { ArtistView } from '@renderer/components/ArtistView';
import { NavigationPage } from '@renderer/components/NavigationPage';
import { TitleBar } from '@renderer/components/TitleBar';
import { useUiStore } from '@renderer/stores/ui-store';
import { useLibraryStore } from '@renderer/stores/library-store';

const ui = useUiStore.getState;
const lib = useLibraryStore.getState;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useUiStore.setState(useUiStore.getInitialState());
  useLibraryStore.setState(useLibraryStore.getInitialState());
  window.qianliAPI = {
    searchComposite: async (q: string) => ({ ok: true, data: { tracks: [{ title: q }], total: 1 } }),
    getAlbumDetail: vi.fn(async (id: string) => ({ ok: true, data: { album: { id } } })),
    getArtistDetail: vi.fn(async (id: string) => ({ ok: true, data: { artist: { id } } })),
    getPlaylistTracks: vi.fn(async (_: string, id: string) => ({ ok: true, data: [{ uid: id }], total: 1 }))
  } as unknown as typeof window.qianliAPI;
});

it('标题栏逐级后退、前进，主动回首页仍可后退', () => {
  const el = document.createElement('div');
  const root = createRoot(el);
  act(() => {
    root.render(createElement(TitleBar));
    ui().setActiveView('search');
    ui().setActiveView('artist', '1');
    ui().setActiveView('album', '2');
  });
  try {
    const [back, forward] = el.querySelectorAll('button');
    act(() => back.click());
    expect(ui().activeView).toBe('artist');
    act(() => forward.click());
    expect(ui().activeView).toBe('album');
    act(() => ui().setActiveView('home'));
    act(() => back.click());
    expect(ui().activeView).toBe('album');
    act(() => ui().setActiveView('daily'));
    expect(forward.disabled).toBe(true);
  } finally { act(() => root.unmount()); }
});

it('跨页搜索按历史恢复，歌手详情复用缓存', async () => {
  ui().setActiveView('search');
  await lib().executeSearch('A','song');
  await lib().openArtist('1');
  ui().setActiveView('search');
  await lib().executeSearch('B','song');
  ui().goBack();
  ui().goBack();
  expect(lib().searchResults[0].title).toBe('A');
  ui().goForward();
  ui().goForward();
  expect(lib().searchKeyword).toBe('B');
  expect(window.qianliAPI.getArtistDetail).toHaveBeenCalledTimes(1);
});

it('切换歌单后恢复曲目且不重复请求', async () => {
  for (const id of ['11','22']) {
    await lib().selectPlaylist({ id, uid: id, provider: 'netease', trackCount: 1 } as Parameters<ReturnType<typeof lib>['selectPlaylist']>[0]);
  }
  ui().goBack();
  expect(lib().activeTracks[0]?.uid).toBe('11');
  expect(window.qianliAPI.getPlaylistTracks).toHaveBeenCalledTimes(2);
});

it('同页连续搜索恢复已提交的关键词和分页结果', async () => {
  ui().setActiveView('search');
  await lib().executeSearch('A');
  useLibraryStore.setState({ searchResults: [...lib().searchResults, lib().searchResults[0]], searchHasMore: true });
  lib().setSearchKeyword('B');
  await lib().executeSearch();
  ui().goBack();
  expect(lib().searchKeyword).toBe('A');
  expect(lib().searchResults).toHaveLength(2);
  expect(lib().searchHasMore).toBe(true);
  ui().goForward();
  expect(lib().searchResults[0].title).toBe('B');
});

it('Alt 和鼠标侧键只退一层，原生重复消息不会二次跳转', () => {
  let native!: (direction: 'back' | 'forward') => void;
  window.qianliAPI.onNavigate = cb => { native = cb; return () => {}; };
  const cleanup = installNavigation();
  const press = (repeat = false) => window.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'ArrowLeft', altKey: true, cancelable: true, repeat }));
  try {
    ui().setActiveView('daily');
    ui().setActiveView('search');
    ui().setLyricsOpen(true);
    ui().setLyricsQueueOpen(true);
    press();
    expect(ui().lyricsQueueOpen).toBe(false);
    expect(ui().lyricsOpen).toBe(true);
    press();
    expect(ui().lyricsOpen).toBe(false);
    press(true);
    expect(ui().activeView).toBe('search');
    window.dispatchEvent(new MouseEvent('mousedown', { button: 3 }));
    native('back');
    expect(ui().activeView).toBe('daily');
    window.dispatchEvent(new MouseEvent('mousedown', { button: 4 }));
    expect(ui().activeView).toBe('search');
    document.addEventListener('keydown', e => e.preventDefault(), { once: true });
    press();
    expect(ui().activeView).toBe('search');
    press();
    expect(ui().activeView).toBe('daily');
  } finally { cleanup(); }
});

it('重新挂载页面恢复滚动位置', () => {
  const el = document.createElement('div');
  const root = createRoot(el);
  const entry = ui().navHistory[0];
  const mount = () => act(() => root.render(createElement(NavigationPage, {
    entry, children: createElement('div', { className: 'overflow-y-auto' })
  })));
  mount();
  const page = el.querySelector('div > div.overflow-y-auto')!;
  page.scrollTop = 473;
  page.dispatchEvent(new Event('scroll'));
  act(() => root.render(null));
  mount();
  expect(el.querySelector('.overflow-y-auto')?.scrollTop).toBe(473);
  act(() => root.unmount());
});

it('专辑返回歌手后保留专辑标签，再前进复用原专辑', async () => {
  await lib().openArtist('1');
  const el = document.createElement('div');
  const root = createRoot(el);
  try {
    act(() => root.render(createElement(ArtistView)));
    act(() => el.querySelectorAll<HTMLButtonElement>('[role=tab]')[1].click());
    act(() => root.render(null));
    await lib().openAlbum('2');
    ui().goBack();
    act(() => root.render(createElement(ArtistView)));
    expect(el.querySelectorAll('[role=tab]')[1].getAttribute('aria-selected')).toBe('true');
    act(() => root.render(null));
    ui().goForward();
    expect(lib().activeAlbum?.album.id).toBe('2');
    expect(window.qianliAPI.getAlbumDetail).toHaveBeenCalledTimes(1);
  } finally { act(() => root.unmount()); }
});

it('后退后迟到的搜索结果不会覆盖旧页面', async () => {
  ui().setActiveView('search');
  await lib().executeSearch('A');
  let finish!: () => void;
  const search = window.qianliAPI.searchComposite;
  window.qianliAPI.searchComposite = async (...args) => {
    await new Promise<void>(resolve => { finish = resolve; });
    return search(...args);
  };
  const pending = lib().executeSearch('B');
  ui().goBack();
  finish();
  await pending;
  expect(lib().searchResults[0].title).toBe('A');
});

it('歌单缓存过期后先显示已有内容，再后台更新', async () => {
  vi.useFakeTimers();
  try {
    await lib().selectPlaylist({ id: '11', uid: '11', provider: 'netease', trackCount: 1 } as Parameters<ReturnType<typeof lib>['selectPlaylist']>[0]);
    ui().setActiveView('daily');
    vi.advanceTimersByTime(301000);
    ui().goBack();
    expect(lib().activeTracks[0]?.uid).toBe('11');
    expect(lib().loadingTracks).toBe(false);
    expect(window.qianliAPI.getPlaylistTracks).toHaveBeenCalledTimes(2);
    await Promise.resolve();
  } finally { vi.useRealTimers(); }
});
