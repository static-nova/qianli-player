import { create } from 'zustand';
import type {
  HomeDiscoverData,
  ProviderId,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import { useAuthStore } from './auth-store';
import { usePlayerStore } from './player-store';
import { useUiStore } from './ui-store';

export const PLAYLIST_PAGE_SIZE = 200;

interface LibraryStore {
  playlists: Record<ProviderId, UnifiedPlaylist[]>;
  likedIds: Record<ProviderId, string[]>;
  likingTrackUid: string | null;
  collectingTrackUid: string | null;
  activePlaylist: UnifiedPlaylist | null;
  activeTracks: UnifiedTrack[];
  activePlaylistHasMore: boolean;
  loadingPlaylists: Record<ProviderId, boolean>;
  loadingTracks: boolean;
  loadingMoreTracks: boolean;

  homeDiscover: HomeDiscoverData | null;
  loadingHome: boolean;

  searchKeyword: string;
  /** 保留只读字段以兼容 useActiveQueue */
  readonly searchFilter: ProviderId | 'all';
  searchResults: UnifiedTrack[];
  searching: boolean;
  resolvedShare: ShareResolveResult | null;

  fetchPlaylists(provider: ProviderId): Promise<void>;
  fetchLikedIds(provider: ProviderId): Promise<void>;
  fetchHomeDiscover(force?: boolean): Promise<void>;
  clearPrivateLibrary(provider?: ProviderId): void;
  toggleLikeTrack(track: UnifiedTrack): Promise<boolean>;
  addTrackToPlaylist(playlist: UnifiedPlaylist, track: UnifiedTrack): Promise<boolean>;
  selectPlaylist(playlist: UnifiedPlaylist): Promise<void>;
  loadMorePlaylistTracks(): Promise<void>;
  loadAllActivePlaylistTracks(): Promise<void>;
  playPlaylistDirect(playlist: UnifiedPlaylist): Promise<void>;
  openLikedPlaylist(): Promise<void>;
  setSearchKeyword(keyword: string): void;
  executeSearch(keyword?: string): Promise<void>;
  clearResolvedShare(): void;
}

let playlistsListReqSeq = 0;
let likedReqSeq = 0;
let playlistReqSeq = 0;
let loadAllActiveSeq = 0;
let directPlayReqSeq = 0;
let searchReqSeq = 0;
let homeReqSeq = 0;

const MAX_PLAYLIST_AUTO_PAGES = 50;

/** 按歌名、歌手、专辑对歌单内曲目执行大小写不敏感的多关键词筛选。 */
export function filterPlaylistTracks(tracks: UnifiedTrack[], rawQuery: string): UnifiedTrack[] {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return tracks;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return tracks;

  return tracks.filter((track) => {
    const haystack = `${track.title} ${track.artists.join(' ')} ${track.album}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

function mergeUniqueTracks(existing: UnifiedTrack[], incoming: UnifiedTrack[]): {
  merged: UnifiedTrack[];
  addedCount: number;
} {
  const seen = new Set(existing.map((t) => t.uid));
  const next = [...existing];
  let addedCount = 0;
  for (const track of incoming) {
    if (!seen.has(track.uid)) {
      seen.add(track.uid);
      next.push(track);
      addedCount++;
    }
  }
  return { merged: next, addedCount };
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  playlists: { netease: [] },
  likedIds: { netease: [] },
  likingTrackUid: null,
  collectingTrackUid: null,
  activePlaylist: null,
  activeTracks: [],
  activePlaylistHasMore: false,
  loadingPlaylists: { netease: false },
  loadingTracks: false,
  loadingMoreTracks: false,

  homeDiscover: null,
  loadingHome: false,

  searchKeyword: '',
  searchFilter: 'all',
  searchResults: [],
  searching: false,
  resolvedShare: null,

  async fetchPlaylists(provider) {
    const mySeq = ++playlistsListReqSeq;
    set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: true } }));
    try {
      const res = await window.qianliAPI.getPlaylists(provider);
      if (mySeq !== playlistsListReqSeq) return;
      if (res.ok && res.data) {
        set((s) => ({
          playlists: { ...s.playlists, [provider]: res.data! },
          loadingPlaylists: { ...s.loadingPlaylists, [provider]: false }
        }));
      } else {
        set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: false } }));
      }
    } catch {
      if (mySeq !== playlistsListReqSeq) return;
      set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: false } }));
    }
  },

  async fetchHomeDiscover(force = false) {
    const existing = get().homeDiscover;
    if (!force && existing && Date.now() - existing.updatedAt < 5 * 60_000) {
      return;
    }
    const mySeq = ++homeReqSeq;
    set({ loadingHome: true });
    try {
      const res = await window.qianliAPI.getHomeDiscover();
      if (mySeq !== homeReqSeq) return;
      if (res.ok && res.data) {
        set({ homeDiscover: res.data, loadingHome: false });
      } else {
        set({ loadingHome: false });
      }
    } catch {
      if (mySeq !== homeReqSeq) return;
      set({ loadingHome: false });
    }
  },

  async fetchLikedIds(provider) {
    const mySeq = ++likedReqSeq;
    try {
      const res = await window.qianliAPI.getLikedTrackIds(provider);
      if (mySeq !== likedReqSeq) return;
      if (res.ok && Array.isArray(res.data)) {
        set((s) => ({
          likedIds: { ...s.likedIds, [provider]: res.data! }
        }));
      }
    } catch {
      // 忽略拉取红心列表失败
    }
  },

  clearPrivateLibrary(provider = 'netease') {
    playlistsListReqSeq++;
    likedReqSeq++;
    playlistReqSeq++;
    set((s) => {
      const shouldClearActive = !s.activePlaylist || s.activePlaylist.provider === provider;
      return {
        playlists: { ...s.playlists, [provider]: [] },
        likedIds: { ...s.likedIds, [provider]: [] },
        loadingPlaylists: { ...s.loadingPlaylists, [provider]: false },
        likingTrackUid: null,
        collectingTrackUid: null,
        ...(shouldClearActive
          ? {
              activePlaylist: null,
              activeTracks: [],
              activePlaylistHasMore: false,
              loadingTracks: false,
              loadingMoreTracks: false
            }
          : {})
      };
    });
  },

  async toggleLikeTrack(track) {
    const provider = track.provider;
    const wasLiked = (get().likedIds[provider] ?? []).includes(track.id);
    const nextLiked = !wasLiked;

    // 乐观更新红心状态：仅针对当前 track.id 增量修改，避免覆盖并发操作
    set((s) => {
      const currentIds = s.likedIds[provider] ?? [];
      const optimisticIds = nextLiked
        ? currentIds.includes(track.id)
          ? currentIds
          : [...currentIds, track.id]
        : currentIds.filter((id) => id !== track.id);
      return {
        likingTrackUid: track.uid,
        likedIds: { ...s.likedIds, [provider]: optimisticIds }
      };
    });

    const rollbackCurrentTrack = () => {
      set((s) => {
        const currentIds = s.likedIds[provider] ?? [];
        const revertedIds = wasLiked
          ? currentIds.includes(track.id)
            ? currentIds
            : [...currentIds, track.id]
          : currentIds.filter((id) => id !== track.id);
        return {
          likingTrackUid: s.likingTrackUid === track.uid ? null : s.likingTrackUid,
          likedIds: { ...s.likedIds, [provider]: revertedIds }
        };
      });
    };

    try {
      const res = await window.qianliAPI.toggleLikeTrack(provider, track.id, nextLiked);
      if (res.ok) {
        set((s) => ({
          likingTrackUid: s.likingTrackUid === track.uid ? null : s.likingTrackUid
        }));
        useUiStore
          .getState()
          .showToast(nextLiked ? `已添加到我喜欢的音乐 · ${track.title}` : `已取消喜欢 · ${track.title}`);
        void get().fetchPlaylists(provider);
        const activePl = get().activePlaylist;
        if (activePl?.provider === provider && activePl.isLiked) {
          void get().selectPlaylist(activePl);
        }
        return true;
      }

      rollbackCurrentTrack();
      useUiStore.getState().showToast(res.error?.message ?? '更新喜欢状态失败');
      return false;
    } catch {
      rollbackCurrentTrack();
      useUiStore.getState().showToast('更新喜欢状态失败');
      return false;
    }
  },

  async addTrackToPlaylist(playlist, track) {
    if (playlist.provider !== track.provider) {
      useUiStore.getState().showToast('仅支持收藏到同一平台的歌单');
      return false;
    }
    set({ collectingTrackUid: track.uid });
    try {
      const res = await window.qianliAPI.addTrackToPlaylist(track.provider, playlist.id, track.id);
      set((s) => ({
        collectingTrackUid: s.collectingTrackUid === track.uid ? null : s.collectingTrackUid
      }));
      if (res.ok) {
        useUiStore.getState().showToast(`已收藏到「${playlist.name}」`);
        void get().fetchPlaylists(track.provider);
        if (get().activePlaylist?.uid === playlist.uid) {
          void get().selectPlaylist(playlist);
        }
        return true;
      }
      useUiStore.getState().showToast(res.error?.message ?? '收藏到歌单失败');
      return false;
    } catch {
      set((s) => ({
        collectingTrackUid: s.collectingTrackUid === track.uid ? null : s.collectingTrackUid
      }));
      useUiStore.getState().showToast('收藏到歌单失败');
      return false;
    }
  },

  async selectPlaylist(playlist) {
    const mySeq = ++playlistReqSeq;
    useUiStore.getState().setActiveView('playlist');
    set({
      activePlaylist: playlist,
      loadingTracks: true,
      loadingMoreTracks: false,
      activeTracks: [],
      activePlaylistHasMore: false
    });
    try {
      const res = await window.qianliAPI.getPlaylistTracks(
        playlist.provider,
        playlist.id,
        PLAYLIST_PAGE_SIZE,
        0
      );
      if (mySeq !== playlistReqSeq) return;
      if (res.ok && res.data) {
        const hasMore =
          res.data.length >= PLAYLIST_PAGE_SIZE &&
          (playlist.trackCount <= 0 || res.data.length < playlist.trackCount);
        set({
          activeTracks: res.data,
          activePlaylistHasMore: hasMore,
          loadingTracks: false
        });
      } else {
        set({ loadingTracks: false, activePlaylistHasMore: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载歌单曲目失败');
      }
    } catch {
      if (mySeq !== playlistReqSeq) return;
      set({ loadingTracks: false, activePlaylistHasMore: false });
      useUiStore.getState().showToast('加载歌单曲目失败');
    }
  },

  async loadMorePlaylistTracks() {
    const { activePlaylist, activeTracks, loadingTracks, loadingMoreTracks, activePlaylistHasMore } =
      get();
    if (!activePlaylist || loadingTracks || loadingMoreTracks || !activePlaylistHasMore) {
      return;
    }
    const mySeq = playlistReqSeq;
    const offset = activeTracks.length;
    set({ loadingMoreTracks: true });
    try {
      const res = await window.qianliAPI.getPlaylistTracks(
        activePlaylist.provider,
        activePlaylist.id,
        PLAYLIST_PAGE_SIZE,
        offset
      );
      if (mySeq !== playlistReqSeq) return;
      if (res.ok && res.data) {
        const { merged, addedCount } = mergeUniqueTracks(get().activeTracks, res.data);
        const hasMore =
          addedCount > 0 &&
          res.data.length >= PLAYLIST_PAGE_SIZE &&
          (activePlaylist.trackCount <= 0 || merged.length < activePlaylist.trackCount);
        set({
          activeTracks: merged,
          activePlaylistHasMore: hasMore,
          loadingMoreTracks: false
        });
      } else {
        set({ loadingMoreTracks: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载更多曲目失败');
      }
    } catch {
      if (mySeq !== playlistReqSeq) return;
      set({ loadingMoreTracks: false });
      useUiStore.getState().showToast('加载更多曲目失败');
    }
  },

  async loadAllActivePlaylistTracks() {
    const mySeq = playlistReqSeq;
    if (!get().activePlaylist || !get().activePlaylistHasMore) return;
    if (loadAllActiveSeq === mySeq) return;
    loadAllActiveSeq = mySeq;

    try {
      let pages = 0;
      while (
        pages < MAX_PLAYLIST_AUTO_PAGES &&
        mySeq === playlistReqSeq &&
        get().activePlaylistHasMore
      ) {
        const prevCount = get().activeTracks.length;
        await get().loadMorePlaylistTracks();
        if (mySeq !== playlistReqSeq) break;
        if (get().activeTracks.length <= prevCount) break;
        pages++;
      }
    } finally {
      if (loadAllActiveSeq === mySeq) {
        loadAllActiveSeq = 0;
      }
    }
  },

  async playPlaylistDirect(playlist) {
    const mySeq = ++directPlayReqSeq;
    try {
      const res = await window.qianliAPI.getPlaylistTracks(
        playlist.provider,
        playlist.id,
        PLAYLIST_PAGE_SIZE,
        0
      );
      if (mySeq !== directPlayReqSeq) return;
      if (res.ok && res.data && res.data.length > 0) {
        const playable = res.data.filter((t) => t.playable);
        const list = playable.length > 0 ? playable : res.data;
        await usePlayerStore.getState().playTrack(list[0], list);
        if (mySeq !== directPlayReqSeq) return;
        useUiStore.getState().showToast(`正在播放 · ${playlist.name}`);
      } else {
        useUiStore.getState().showToast(res.error?.message ?? '该歌单暂无可播放曲目');
      }
    } catch {
      if (mySeq !== directPlayReqSeq) return;
      useUiStore.getState().showToast('播放歌单失败');
    }
  },

  async openLikedPlaylist() {
    const neteaseStatus = useAuthStore.getState().statuses.netease;
    if (!neteaseStatus.loggedIn || neteaseStatus.expired) {
      useUiStore.getState().openAuthModal('netease');
      useUiStore.getState().showToast('请先登录网易云账号同步喜欢歌单');
      return;
    }
    const { playlists } = get();
    const liked = playlists.netease.find((p) => p.isLiked) ?? playlists.netease[0];
    if (liked) {
      await get().selectPlaylist(liked);
      return;
    }
    await get().fetchPlaylists('netease');
    const refreshed = get().playlists.netease;
    const target = refreshed.find((p) => p.isLiked) ?? refreshed[0];
    if (target) {
      await get().selectPlaylist(target);
      return;
    }
    useUiStore.getState().showToast('暂未获取到喜欢歌单，请稍后重试');
  },

  setSearchKeyword(searchKeyword) {
    set({ searchKeyword });
  },

  async executeSearch(explicitKeyword) {
    const mySeq = ++searchReqSeq;
    const keyword = (explicitKeyword ?? get().searchKeyword).trim();
    if (!keyword) {
      set({ searchResults: [], resolvedShare: null, searching: false });
      return;
    }
    set({ searching: true, resolvedShare: null });

    try {
      if (/https?:\/\//i.test(keyword)) {
        const shareRes = await window.qianliAPI.resolveShareUrl(keyword);
        if (mySeq !== searchReqSeq) return;
        if (shareRes.ok && shareRes.data) {
          set({
            resolvedShare: shareRes.data,
            searchResults: shareRes.data.track ? [shareRes.data.track] : [],
            searching: false
          });
          return;
        }
        set({ searchResults: [], resolvedShare: null, searching: false });
        useUiStore
          .getState()
          .showToast(shareRes.error?.message ?? '无法解析该分享链接，请确认是否为有效的网易云链接');
        return;
      }

      const res = await window.qianliAPI.searchTracks(keyword, get().searchFilter, 30);
      if (mySeq !== searchReqSeq) return;
      if (res.ok && res.data) {
        set({ searchResults: res.data, searching: false });
      } else {
        set({ searching: false });
        useUiStore.getState().showToast(res.error?.message ?? '搜索失败');
      }
    } catch {
      if (mySeq !== searchReqSeq) return;
      set({ searching: false });
      useUiStore.getState().showToast('搜索失败');
    }
  },

  clearResolvedShare() {
    set({ resolvedShare: null });
  }
}));
