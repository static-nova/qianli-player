// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUiStore } from '@renderer/stores/ui-store';
import { artworkName, runThemeOrMaterialTransition } from '@renderer/utils/view-transition';
import { TrackContextMenu, openTrackContextMenu, closeTrackContextMenu } from '@renderer/components/TrackContextMenu';
import { FmView } from '@renderer/components/FmView';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { SlidingPill } from '@renderer/components/SlidingIndicator';

const ui = useUiStore.getState;
const rootClass = () => document.documentElement.classList.contains('glaze-theme-transition');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useUiStore.setState(useUiStore.getInitialState());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'startViewTransition');
});

it('导航方向与历史序号在同一轮同步更新', () => {
  ui().goHome();
  expect(ui()).toMatchObject({ navTransitionType: 'nav-lateral', navSeq: 1 });
  ui().setActiveView('playlist', 'qq:12');
  expect(ui()).toMatchObject({ navTransitionType: 'nav-forward', navSeq: 2 });
  ui().goBack();
  expect(ui()).toMatchObject({ activeView: 'home', navTransitionType: 'nav-back', navSeq: 3 });
  ui().goForward();
  expect(ui()).toMatchObject({ activeView: 'playlist', navTransitionType: 'nav-forward', navSeq: 4 });
  ui().pushSearch();
  expect(ui()).toMatchObject({ navTransitionType: 'nav-lateral', navSeq: 5 });
  ui().setActiveView('fm', undefined, undefined, { navType: 'nav-forward' });
  expect(ui()).toMatchObject({ navTransitionType: 'nav-forward', navSeq: 6 });
});

it('同一封面在多个货架上只有点击来源和详情共用名称', () => {
  const ref = { uid: 'qq:12', slot: 'a' };
  expect(artworkName(ref, ref.uid, 'a')).toBe(artworkName(ref, ref.uid));
  expect(artworkName(ref, ref.uid)).toMatch(/^glaze-art-[a-z0-9_-]+$/);
  expect(artworkName(ref, ref.uid, 'b')).toBeUndefined();
  expect(artworkName(ref, 'qq:1')).toBeUndefined();
});

it('无转场 API、减动效和原生异常均同步写入且不残留标记', () => {
  const apply = vi.fn();
  Object.defineProperty(document, 'startViewTransition', { configurable: true, writable: true, value: undefined });
  runThemeOrMaterialTransition(apply);
  expect(apply).toHaveBeenCalledTimes(1);
  const start = vi.fn(() => { throw Error('unavailable'); });
  document.startViewTransition = start;
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  runThemeOrMaterialTransition(apply);
  expect(start).not.toHaveBeenCalled();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  runThemeOrMaterialTransition(apply);
  expect(start).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledTimes(3);
  expect(rootClass()).toBe(false);
});

it('连续切换材质时旧回调不能覆盖新值或提前清除根节点标记', async () => {
  const updates: Array<() => void> = [];
  const finish: Array<() => void> = [];
  Object.defineProperty(document, 'startViewTransition', { configurable: true, value: (fn: () => void) => {
    updates.push(fn);
    return { finished: new Promise<void>((resolve) => finish.push(resolve)) };
  } });
  const apply = vi.fn();
  runThemeOrMaterialTransition(() => apply('old'));
  runThemeOrMaterialTransition(() => apply('new'));
  updates[1]();
  updates[0]();
  finish[0]();
  await Promise.resolve();
  expect(rootClass()).toBe(true);
  finish[1]();
  await Promise.resolve();
  expect(apply.mock.calls).toEqual([['new']]);
  expect(rootClass()).toBe(false);
});

it('菜单退出时保留曲目并停止交互，140ms 后卸载', () => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const track = { uid: 'qq:1', id: '1', title: '月光', provider: 'qq' as const, album: '',
    artists: ['A'], coverUrl: '', playable: true, durationMs: 1000 };
  try {
    act(() => {
      openTrackContextMenu({ track, x: 12, y: 20 });
      root.render(h(TrackContextMenu));
    });
    act(() => vi.advanceTimersByTime(60));
    expect(host.querySelector('[role=menu]')?.getAttribute('data-state')).toBe('open');
    act(closeTrackContextMenu);
    act(() => vi.advanceTimersByTime(139));
    expect(host.querySelector('[inert][data-state=closed]')?.getAttribute('aria-label')).toContain(track.title);
    act(() => vi.advanceTimersByTime(1));
    expect(host.querySelector('[role=menu]')).toBeNull();
  } finally { act(() => root.unmount()); }
});

it('没有 ResizeObserver 时仍能按激活项重新定位胶囊', () => {
  vi.stubGlobal('ResizeObserver', undefined);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(48);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(24);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return this.textContent === 'B' ? 48 : 0;
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (active: string) => act(() => root.render(h('div', null, h(SlidingPill, {}),
    ...['A', 'B'].map((id) => h('button', { key: id, 'data-active': id === active }, id)))));
  try {
    render('A');
    const pill = host.querySelector('span')!;
    expect(pill.style.transform).toBe('translate3d(0px, 0px, 0)');
    render('B');
    expect(pill.style.transform).toBe('translate3d(48px, 0px, 0)');
  } finally { act(() => root.unmount()); }
});

it('私人 FM 在登录状态切换时能挂载和卸载封面', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const { statuses } = useAuthStore.getState();
  const { fmTracksByProvider, fetchPersonalFm } = useLibraryStore.getState();
  const track = { uid: 'netease:1', id: '1', title: '月光', provider: 'netease' as const, album: '',
    artists: ['A'], coverUrl: 'cover.jpg', playable: true, durationMs: 1000 };
  useLibraryStore.setState({
    fmTracksByProvider: { ...fmTracksByProvider, netease: [track] },
    fetchPersonalFm: vi.fn()
  });
  try {
    act(() => root.render(h(FmView)));
    expect(host.querySelector('img')).toBeNull();
    act(() => useAuthStore.setState({ statuses: { ...statuses, netease: { provider: 'netease', loggedIn: true } } }));
    expect(host.querySelector('img')?.alt).toBe(track.title);
    act(() => useAuthStore.setState({ statuses }));
    expect(host.querySelector('img')).toBeNull();
  } finally {
    act(() => root.unmount());
    useAuthStore.setState({ statuses });
    useLibraryStore.setState({ fmTracksByProvider, fetchPersonalFm });
  }
});
