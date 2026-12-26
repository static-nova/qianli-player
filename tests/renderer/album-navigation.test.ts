// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedTrack } from '@shared/types';
import { VirtualTrackList } from '@renderer/components/VirtualTrackList';
import { SearchView } from '@renderer/components/SearchView';
import { ArtistView } from '@renderer/components/ArtistView';
import { FmView } from '@renderer/components/FmView';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { useUiStore } from '@renderer/stores/ui-store';

let root: Root;
let container: HTMLDivElement;
let getAlbumDetailMock: ReturnType<typeof vi.fn>;
let searchCompositeMock: ReturnType<typeof vi.fn>;
let getSearchSuggestionsMock: ReturnType<typeof vi.fn>;

const onlineTrack: UnifiedTrack = {
  uid: 'netease:1001',
  id: '1001',
  provider: 'netease',
  title: 'Moody',
  artists: ['Savannah Sgro'],
  artistIds: ['2001'],
  album: 'Moody EP',
  albumId: '3001',
  coverUrl: 'https://example.com/cover.jpg',
  durationMs: 189000,
  playable: true
};

const noAlbumIdTrack: UnifiedTrack = {
  uid: 'netease:1002',
  id: '1002',
  provider: 'netease',
  title: 'NoId',
  artists: ['Artist B'],
  album: 'Mystery Album',
  coverUrl: '',
  durationMs: 150000,
  playable: true
};

const zeroAlbumIdTrack: UnifiedTrack = {
  uid: 'netease:1003',
  id: '1003',
  provider: 'netease',
  title: 'ZeroId',
  artists: ['Artist C'],
  album: 'Zero Album',
  albumId: '0',
  coverUrl: '',
  durationMs: 160000,
  playable: true
};

const localTrack: UnifiedTrack = {
  uid: 'local:abcdef0123456789',
  id: 'abcdef0123456789',
  provider: 'local',
  title: 'Local Song',
  artists: ['Local Artist'],
  album: 'Local Album',
  albumId: '9999',
  coverUrl: '',
  durationMs: 200000,
  playable: true
};

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  useUiStore.setState(useUiStore.getInitialState());
  useLibraryStore.setState(useLibraryStore.getInitialState());
  useAuthStore.setState(useAuthStore.getInitialState());

  getAlbumDetailMock = vi.fn(async (id: string) => ({
    ok: true,
    data: {
      album: {
        uid: `netease:${id}`,
        id,
        provider: 'netease' as const,
        name: `Album ${id}`,
        artist: 'Test Artist',
        coverUrl: ''
      },
      description: '',
      tracks: []
    }
  }));
  searchCompositeMock = vi.fn(async () => ({
    ok: true,
    data: {
      type: 'song' as const,
      tracks: [],
      playlists: [],
      albums: [],
      artists: [],
      total: 0,
      hasMore: false
    }
  }));
  getSearchSuggestionsMock = vi.fn(async () => ({
    ok: true,
    data: {
      keywords: [],
      songs: [{ id: '10', name: 'Song Hit', artist: 'Singer' }],
      artists: [],
      albums: [{ id: '501', name: 'Hurry Up Tomorrow', artist: 'The Weeknd' }],
      playlists: []
    }
  }));

  expect((window as Partial<Window>).qianliAPI).toBeUndefined();
  vi.stubGlobal('qianliAPI', {
    getAlbumDetail: getAlbumDetailMock,
    searchComposite: searchCompositeMock,
    getSearchSuggestions: getSearchSuggestionsMock,
    getHotSearches: vi.fn(async () => ({ ok: true, data: [] }))
  } as unknown as typeof window.qianliAPI);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('TrackRow / VirtualTrackList album navigation', () => {
  it('QQ 自建歌单显示来源和只读状态，隐藏写入和编辑操作', async () => {
    const { PlaylistView } = await import('@renderer/components/PlaylistView');
    useLibraryStore.setState({
      activePlaylist: {
        uid: 'qq:99', id: '99', provider: 'qq', name: '晨间', coverUrl: '',
        description: '', isMine: true, trackCount: 1
      },
      activeTracks: [{ ...onlineTrack, provider: 'qq', uid: 'qq:1001' }]
    });
    await act(async () => { root.render(createElement(PlaylistView)); });
    expect(container.textContent).toContain('QQ 音乐');
    expect(container.textContent).toContain('只读');
    expect(container.textContent).not.toMatch(/重命名|删除|收藏歌单/);
  });

  it('QQ 曲目进入 QQ 专辑，混合多选只收藏同源曲目并提示跳过数量', async () => {
    const qqTrack: UnifiedTrack = { ...onlineTrack, provider: 'qq', uid: 'qq:1001', albumId: '003RMaRI1iFoYd' };
    const list = {
      id: '55', uid: 'netease:55', provider: 'netease' as const, isMine: true, name: '歌单',
      description: '', coverUrl: '', trackCount: 1
    };
    useLibraryStore.setState({ playlists: { netease: [list], qq: [] } });
    const add = vi.fn(async () => ({ ok: true, data: true }));
    window.qianliAPI.addTrackToPlaylist = add;
    window.qianliAPI.getPlaylists = async () => ({ ok: true, data: [list] });
    await act(async () => {
      root.render(createElement(VirtualTrackList, {
        tracks: [qqTrack, onlineTrack], scrollContainerRef: { current: container },
        currentTrackUid: null, isPlaying: false, onPlayTrack: vi.fn(), onEnqueueTrack: vi.fn(), onToggleLike: vi.fn()
      }));
    });
    const rows = container.querySelectorAll('[data-current]');
    expect(rows[0].textContent).toContain('QQ');
    expect(rows[0].querySelector('[title="收藏到歌单"],[title="喜欢"]')).toBeNull();
    await act(async () => rows[0].querySelector<HTMLButtonElement>('[data-album-trigger]')!.click());
    expect(getAlbumDetailMock).toHaveBeenCalledWith(qqTrack.albumId, 'qq');
    for (const row of rows) {
      await act(async () => { row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); });
    }
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="收藏到歌单"]')!;
    await act(async () => {
      select.value = list.uid;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(add.mock.calls).toEqual([['netease', '55', '1001']]);
    expect(useUiStore.getState().toast?.message).toContain('跳过其他平台的 1 首');
  });

  it('无效的专辑 ID 不展示详情按钮，曲目明确标注来源', async () => {
    await act(async () => {
      root.render(createElement(VirtualTrackList, {
        tracks: [{ ...onlineTrack, albumId: 'invalid-path/' }],
        scrollContainerRef: { current: container }, currentTrackUid: null, isPlaying: false,
        onPlayTrack: vi.fn(), onEnqueueTrack: vi.fn()
      }));
    });
    expect(container.querySelector('[data-album-trigger]')).toBeNull();
    expect(container.textContent).toContain('网易云');
  });

  it('点击宽屏专辑列与窄屏行内专辑名直接进入专辑详情，不触发播放', async () => {
    const onPlayTrack = vi.fn();
    await act(async () => {
      root.render(
        createElement(VirtualTrackList, {
          tracks: [onlineTrack],
          scrollContainerRef: { current: container },
          currentTrackUid: null,
          isPlaying: false,
          onPlayTrack,
          onEnqueueTrack: vi.fn()
        })
      );
    });

    const columnBtn = container.querySelector<HTMLButtonElement>('[data-album-trigger="column"]');
    const inlineBtn = container.querySelector<HTMLButtonElement>('[data-album-trigger="inline"]');
    expect(columnBtn).toBeTruthy();
    expect(inlineBtn).toBeTruthy();

    await act(async () => {
      columnBtn!.click();
    });
    expect(onPlayTrack).not.toHaveBeenCalled();
    expect(getAlbumDetailMock).toHaveBeenCalledTimes(1);
    expect(getAlbumDetailMock).toHaveBeenLastCalledWith('3001', 'netease');
    expect(useUiStore.getState().activeView).toBe('album');

    await act(async () => {
      useUiStore.setState(useUiStore.getInitialState());
    });
    await act(async () => {
      inlineBtn!.click();
    });
    expect(onPlayTrack).not.toHaveBeenCalled();
    expect(getAlbumDetailMock).toHaveBeenCalledTimes(2);
    expect(getAlbumDetailMock).toHaveBeenLastCalledWith('3001', 'netease');
    expect(useUiStore.getState().activeView).toBe('album');
  });

  it('点击歌名、歌手或专辑列空白区域仍正常播放，不跳转专辑', async () => {
    const onPlayTrack = vi.fn();
    await act(async () => {
      root.render(
        createElement(VirtualTrackList, {
          tracks: [onlineTrack],
          scrollContainerRef: { current: container },
          currentTrackUid: null,
          isPlaying: false,
          onPlayTrack,
          onEnqueueTrack: vi.fn()
        })
      );
    });

    const row = container.querySelector('[data-current]')!;
    const columnBtn = container.querySelector<HTMLButtonElement>('[data-album-trigger="column"]')!;
    const columnWrapper = columnBtn.parentElement!;
    const titleEl = Array.from(row.querySelectorAll('span')).find((el) => el.textContent === 'Moody')!;
    const artistEl = Array.from(row.querySelectorAll('span')).find((el) => el.textContent === 'Savannah Sgro')!;

    await act(async () => {
      titleEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      artistEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      columnWrapper.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onPlayTrack).toHaveBeenCalledTimes(3);
    expect(getAlbumDetailMock).not.toHaveBeenCalled();
    expect(useUiStore.getState().activeView).not.toBe('album');
  });

  it('Ctrl/Shift 点击专辑进入多选；多选态下点击专辑文本仅切换勾选', async () => {
    const onPlayTrack = vi.fn();
    await act(async () => {
      root.render(
        createElement(VirtualTrackList, {
          tracks: [onlineTrack, { ...onlineTrack, uid: 'netease:1009', id: '1009', title: 'Track 2', album: 'Second Album', albumId: '3009' }],
          scrollContainerRef: { current: container },
          currentTrackUid: null,
          isPlaying: false,
          onPlayTrack,
          onEnqueueTrack: vi.fn()
        })
      );
    });

    const firstColumnBtn = container.querySelectorAll<HTMLButtonElement>('[data-album-trigger="column"]')[0];
    await act(async () => {
      firstColumnBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    });

    expect(getAlbumDetailMock).not.toHaveBeenCalled();
    expect(onPlayTrack).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-album-trigger]').length).toBe(0);
    expect(container.textContent).toContain('已选 1 首');

    const secondAlbumText = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === 'Second Album')!;
    await act(async () => {
      secondAlbumText.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(getAlbumDetailMock).not.toHaveBeenCalled();
    expect(onPlayTrack).not.toHaveBeenCalled();
    expect(container.textContent).toContain('已选 2 首');
  });

  it('在专辑按钮上右键仍可打开曲目右键菜单', async () => {
    const onTrackContextMenu = vi.fn();
    await act(async () => {
      root.render(
        createElement(VirtualTrackList, {
          tracks: [onlineTrack],
          scrollContainerRef: { current: container },
          currentTrackUid: null,
          isPlaying: false,
          onPlayTrack: vi.fn(),
          onEnqueueTrack: vi.fn(),
          onTrackContextMenu
        })
      );
    });

    const columnBtn = container.querySelector<HTMLButtonElement>('[data-album-trigger="column"]')!;
    await act(async () => {
      columnBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(onTrackContextMenu).toHaveBeenCalledTimes(1);
    expect(onTrackContextMenu.mock.calls[0][0].uid).toBe(onlineTrack.uid);
  });

  it('本地曲目、缺少 albumId、albumId 为 0 以及 hideAlbumColumn=true 不渲染专辑跳转按钮', async () => {
    const onPlayTrack = vi.fn();
    await act(async () => {
      root.render(
        createElement(VirtualTrackList, {
          tracks: [localTrack, noAlbumIdTrack, zeroAlbumIdTrack],
          scrollContainerRef: { current: container },
          currentTrackUid: null,
          isPlaying: false,
          onPlayTrack,
          onEnqueueTrack: vi.fn()
        })
      );
    });

    expect(container.querySelectorAll('[data-album-trigger]').length).toBe(0);
    const localAlbumText = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === 'Local Album')!;
    await act(async () => {
      localAlbumText.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onPlayTrack).toHaveBeenCalledTimes(1);
    expect(getAlbumDetailMock).not.toHaveBeenCalled();

    await act(async () => {
      root.render(
        createElement(VirtualTrackList, {
          tracks: [onlineTrack],
          scrollContainerRef: { current: container },
          currentTrackUid: null,
          isPlaying: false,
          hideAlbumColumn: true,
          onPlayTrack,
          onEnqueueTrack: vi.fn()
        })
      );
    });
    expect(container.querySelectorAll('[data-album-trigger]').length).toBe(0);
  });
});

describe('SearchView album navigation', () => {
  it('榜单可单独切换到 QQ 音乐，首页仅显示已支持的来源', async () => {
    const { ToplistView } = await import('@renderer/components/ToplistView');
    const { HomeView } = await import('@renderer/components/HomeView');
    const { switchActiveProvider } = await import('@renderer/stores/provider-switch');
    window.qianliAPI.getToplists = async (provider = 'netease') => ({
      ok: true, data: [{ playlist: {
        uid: provider + ':1', id: '1', name: provider + '排行', provider,
        description: '', coverUrl: '', trackCount: 1
      }, previewTracks: [] }]
    });
    window.qianliAPI.getHomeDiscover = async () => ({
      ok: true, data: {
        dailyTracks: [], dailyIsPersonalized: false, recommendPlaylists: [], curatedPlaylists: [], updatedAt: Date.now()
      }
    });
    await act(async () => { root.render(createElement(ToplistView)); });
    await flushPromises();
    expect(container.querySelector('[aria-label="榜单来源"]')).toBeNull();
    expect(container.textContent).toContain('netease排行');
    await act(async () => { switchActiveProvider('qq', { silent: true }); });
    await flushPromises();
    expect(container.textContent).toContain('qq排行');
    expect(container.textContent).not.toContain('netease排行');
    await act(async () => { root.render(createElement(HomeView)); });
    await flushPromises();
    expect(container.querySelector('[aria-label="推荐来源"]')).toBeNull();
    expect(container.querySelector('[data-home-header="qq"]')?.textContent).toContain('探索新声');
    expect(container.querySelector('[data-home-header="qq"]')?.textContent).not.toContain('QQ 音乐');
    expect(container.textContent).toContain('私人雷达');
  });

  it('来源筛选支持 QQ 分享直达，全部模式仅显示单曲并标注失败平台', async () => {
    useLibraryStore.setState({ searchKeyword: 'https://y.qq.com/n/ryqq/songDetail/003RMaRI1iFoYd' });
    await act(async () => { root.render(createElement(SearchView, { focusSeq: 0 })); });
    expect(container.textContent).toContain('检测到QQ');
    const all = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '全部')!;
    window.qianliAPI.searchTracks = async () => ({ ok: true, data: [onlineTrack], failedProviders: ['qq'] });
    await act(async () => {
      useLibraryStore.getState().setSearchKeyword('Moody');
      all.click();
    });
    expect(container.textContent).toContain('Moody');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('QQ');
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });

  async function openSuggestDropdown() {
    vi.useFakeTimers();
    useLibraryStore.setState({ searchKeyword: 'hurry' });
    await act(async () => {
      root.render(createElement(SearchView, { focusSeq: 0 }));
    });
    const input = container.querySelector('input')!;
    await act(async () => {
      input.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    await flushPromises();
    vi.useRealTimers();
    return input;
  }

  it('点击搜索联想中的专辑直接打开专辑详情，不触发关键词搜索', async () => {
    await openSuggestDropdown();
    const albumOption = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((el) =>
      el.textContent?.includes('Hurry Up Tomorrow')
    );
    expect(albumOption).toBeTruthy();

    await act(async () => {
      albumOption!.click();
    });

    expect(getAlbumDetailMock).toHaveBeenCalledTimes(1);
    expect(getAlbumDetailMock).toHaveBeenCalledWith('501', 'netease');
    expect(searchCompositeMock).not.toHaveBeenCalled();
    expect(useUiStore.getState().activeView).toBe('album');
  });

  it('键盘上下选择专辑联想并回车直接打开专辑详情', async () => {
    const input = await openSuggestDropdown();
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

    expect(getAlbumDetailMock).toHaveBeenCalledTimes(1);
    expect(getAlbumDetailMock).toHaveBeenCalledWith('501', 'netease');
    expect(searchCompositeMock).not.toHaveBeenCalled();
    expect(useUiStore.getState().activeView).toBe('album');
  });

  it('点击非专辑联想条目仍执行关键词搜索', async () => {
    await openSuggestDropdown();
    const songOption = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((el) =>
      el.textContent?.includes('Song Hit')
    );
    expect(songOption).toBeTruthy();

    await act(async () => {
      songOption!.click();
    });
    await flushPromises();

    expect(getAlbumDetailMock).not.toHaveBeenCalled();
    expect(searchCompositeMock).toHaveBeenCalledTimes(1);
  });

  it('点击及回车激活搜索结果专辑卡片均直接进入专辑详情', async () => {
    useLibraryStore.setState({
      searchKeyword: 'Weeknd',
      searchType: 'album',
      searchAlbums: [
        {
          uid: 'netease:777',
          id: '777',
          provider: 'netease',
          name: 'After Hours',
          artist: 'The Weeknd',
          coverUrl: ''
        }
      ]
    });
    await act(async () => {
      root.render(createElement(SearchView, { focusSeq: 0 }));
    });

    const card = container.querySelector<HTMLElement>('[role="button"]');
    expect(card).toBeTruthy();
    expect(card!.textContent).toContain('After Hours');

    await act(async () => {
      card!.click();
    });
    expect(getAlbumDetailMock).toHaveBeenCalledTimes(1);
    expect(getAlbumDetailMock).toHaveBeenLastCalledWith('777', 'netease');
    expect(useUiStore.getState().activeView).toBe('album');

    await act(async () => {
      useUiStore.setState(useUiStore.getInitialState());
    });
    await act(async () => {
      card!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(getAlbumDetailMock).toHaveBeenCalledTimes(2);
    expect(getAlbumDetailMock).toHaveBeenLastCalledWith('777', 'netease');
    expect(useUiStore.getState().activeView).toBe('album');
  });
});

describe('ArtistView & FmView album navigation', () => {
  it('歌手页专辑标签下的专辑卡片支持点击与回车直达专辑详情', async () => {
    useLibraryStore.setState({
      activeArtist: {
        artist: {
          uid: 'netease:9',
          id: '9',
          provider: 'netease',
          name: 'The Weeknd',
          avatarUrl: ''
        },
        briefDesc: '',
        hotTracks: [],
        albums: [
          {
            uid: 'netease:888',
            id: '888',
            provider: 'netease',
            name: 'Dawn FM',
            artist: 'The Weeknd',
            coverUrl: ''
          }
        ]
      }
    });
    await act(async () => {
      root.render(createElement(ArtistView));
    });

    const albumsTab = container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1];
    await act(async () => {
      albumsTab.click();
    });

    const card = container.querySelector<HTMLElement>('[role="button"]');
    expect(card).toBeTruthy();
    expect(card!.textContent).toContain('Dawn FM');

    await act(async () => {
      card!.click();
    });
    expect(getAlbumDetailMock).toHaveBeenCalledTimes(1);
    expect(getAlbumDetailMock).toHaveBeenLastCalledWith('888', 'netease');
    expect(useUiStore.getState().activeView).toBe('album');

    await act(async () => {
      useUiStore.setState(useUiStore.getInitialState());
    });
    await act(async () => {
      card!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(getAlbumDetailMock).toHaveBeenCalledTimes(2);
    expect(getAlbumDetailMock).toHaveBeenLastCalledWith('888', 'netease');
    expect(useUiStore.getState().activeView).toBe('album');
  });

  it('私人 FM 当前曲目的专辑按钮直接进入专辑详情，albumId 为 0 时禁用', async () => {
    useAuthStore.setState({
      statuses: { ...useAuthStore.getInitialState().statuses, netease: { provider: 'netease', loggedIn: true } }
    });
    useLibraryStore.setState({ fmTracks: [onlineTrack] });

    await act(async () => {
      root.render(createElement(FmView));
    });

    const albumBtn = Array.from(container.querySelectorAll('button')).find((el) => el.textContent === 'Moody EP');
    expect(albumBtn).toBeTruthy();
    expect(albumBtn!.disabled).toBe(false);
    expect(albumBtn!.title).toBe('打开专辑 · Moody EP');

    await act(async () => {
      albumBtn!.click();
    });
    expect(getAlbumDetailMock).toHaveBeenCalledTimes(1);
    expect(getAlbumDetailMock).toHaveBeenLastCalledWith('3001', 'netease');
    expect(useUiStore.getState().activeView).toBe('album');

    await act(async () => {
      useUiStore.setState(useUiStore.getInitialState());
      useLibraryStore.setState({ fmTracks: [zeroAlbumIdTrack] });
      root.render(createElement(FmView));
    });
    const disabledBtn = Array.from(container.querySelectorAll('button')).find((el) => el.textContent === 'Zero Album');
    expect(disabledBtn).toBeTruthy();
    expect(disabledBtn!.disabled).toBe(true);
    expect(disabledBtn!.title).toBe('Zero Album');
  });
});
