import { create } from 'zustand';
import type { ProviderId, ShareResolveResult, UnifiedPlaylist, UnifiedTrack } from '@shared/types';
import { useUiStore } from './ui-store';

interface LibraryStore {
  playlists: Record<ProviderId, UnifiedPlaylist[]>;
  activePlaylist: UnifiedPlaylist | null;
  activeTracks: UnifiedTrack[];
  loadingPlaylists: Record<ProviderId, boolean>;
  loadingTracks: boolean;

  searchKeyword: string;
  searchFilter: ProviderId | 'all';
  searchResults: UnifiedTrack[];
  searching: boolean;
  resolvedShare: ShareResolveResult | null;

  fetchPlaylists(provider: ProviderId): Promise<void>;
  selectPlaylist(playlist: UnifiedPlaylist): Promise<void>;
  setSearchKeyword(keyword: string): void;
  setSearchFilter(filter: ProviderId | 'all'): void;
  executeSearch(keyword?: string): Promise<void>;
  clearResolvedShare(): void;
}

let playlistReqSeq = 0;
let searchReqSeq = 0;

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  playlists: { netease: [], qishui: [] },
  activePlaylist: null,
  activeTracks: [],
  loadingPlaylists: { netease: false, qishui: false },
  loadingTracks: false,

  searchKeyword: '',
  searchFilter: 'all',
  searchResults: [],
  searching: false,
  resolvedShare: null,

  async fetchPlaylists(provider) {
    set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: true } }));
    try {
      const res = await window.qianliAPI.getPlaylists(provider);
      if (res.ok && res.data) {
        set((s) => ({
          playlists: { ...s.playlists, [provider]: res.data! },
          loadingPlaylists: { ...s.loadingPlaylists, [provider]: false }
        }));
        if (!get().activePlaylist && res.data.length > 0) {
          await get().selectPlaylist(res.data[0]);
        }
      } else {
        set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: false } }));
      }
    } catch {
      set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: false } }));
    }
  },

  async selectPlaylist(playlist) {
    const mySeq = ++playlistReqSeq;
    useUiStore.getState().setActiveView('playlist');
    set({ activePlaylist: playlist, loadingTracks: true, activeTracks: [] });
    try {
      const res = await window.qianliAPI.getPlaylistTracks(playlist.provider, playlist.id, 100, 0);
      if (mySeq !== playlistReqSeq) return;
      if (res.ok && res.data) {
        set({ activeTracks: res.data, loadingTracks: false });
      } else {
        set({ loadingTracks: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载歌单曲目失败');
      }
    } catch {
      if (mySeq !== playlistReqSeq) return;
      set({ loadingTracks: false });
      useUiStore.getState().showToast('加载歌单曲目失败');
    }
  },

  setSearchKeyword(searchKeyword) {
    set({ searchKeyword });
  },

  setSearchFilter(searchFilter) {
    set({ searchFilter });
    if (get().searchKeyword.trim()) {
      void get().executeSearch();
    }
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
