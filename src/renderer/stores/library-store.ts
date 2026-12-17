import { create } from 'zustand';
import type {
  AlbumDetailData,
  ArtistDetailData,
  HomeDiscoverData,
  HotSearchItem,
  OnlineProviderId,
  RecentTrackEntry,
  SearchSuggestResult,
  SearchType,
  ShareResolveResult,
  ToplistItem,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import { useAuthStore } from './auth-store';
import { usePlayerStore } from './player-store';
import { useUiStore } from './ui-store';

export const PLAYLIST_PAGE_SIZE = 200;
export const SEARCH_PAGE_SIZE = 30;
export const CLOUD_PAGE_SIZE = 50;
export const MAX_SEARCH_HISTORY = 12;
export const MAX_RECENT_TRACKS = 100;
export const SEARCH_HISTORY_STORAGE_KEY = 'qianli:search-history';
export const RECENT_PLAYS_STORAGE_KEY = 'qianli:recent-plays';

interface LibraryStore {
  playlists: Record<OnlineProviderId, UnifiedPlaylist[]>;
  likedIds: Record<OnlineProviderId, string[]>;
  likingTrackUid: string | null;
  collectingTrackUid: string | null;
  activePlaylist: UnifiedPlaylist | null;
  activeTracks: UnifiedTrack[];
  activePlaylistHasMore: boolean;
  loadingPlaylists: Record<OnlineProviderId, boolean>;
  loadingTracks: boolean;
  loadingMoreTracks: boolean;

  localFolders: string[];
  localTracks: UnifiedTrack[];
  loadingLocal: boolean;

  homeDiscover: HomeDiscoverData | null;
  loadingHome: boolean;

  activeArtist: ArtistDetailData | null;
  loadingArtist: boolean;
  activeAlbum: AlbumDetailData | null;
  loadingAlbum: boolean;
  toplists: ToplistItem[];
  loadingToplists: boolean;
  fmTracks: UnifiedTrack[];
  loadingFm: boolean;
  cloudTracks: UnifiedTrack[];
  cloudMeta: { count: number; sizeBytes: number; maxSizeBytes: number; hasMore: boolean };
  loadingCloud: boolean;
  loadingMoreCloud: boolean;
  recentTracks: RecentTrackEntry[];
  loadingRecent: boolean;

  searchKeyword: string;
  /** 保留只读字段以兼容 useActiveQueue */
  readonly searchFilter: OnlineProviderId | 'all';
  searchType: SearchType;
  searchResults: UnifiedTrack[];
  searchPlaylists: UnifiedPlaylist[];
  searchAlbums: UnifiedAlbum[];
  searchArtists: UnifiedArtist[];
  searchTotal: number;
  searchHasMore: boolean;
  loadingMoreSearch: boolean;
  searchHistory: string[];
  hotSearches: HotSearchItem[];
  loadingHotSearches: boolean;
  searchSuggest: SearchSuggestResult | null;
  searching: boolean;
  resolvedShare: ShareResolveResult | null;

  fetchPlaylists(provider: OnlineProviderId): Promise<void>;
  fetchLikedIds(provider: OnlineProviderId): Promise<void>;
  fetchHomeDiscover(force?: boolean): Promise<void>;
  clearPrivateLibrary(provider?: OnlineProviderId): void;
  toggleLikeTrack(track: UnifiedTrack): Promise<boolean>;
  addTrackToPlaylist(playlist: UnifiedPlaylist, track: UnifiedTrack): Promise<boolean>;
  createPlaylist(name: string, privacy?: boolean): Promise<UnifiedPlaylist | null>;
  renamePlaylist(playlistId: string, name: string): Promise<boolean>;
  deletePlaylist(playlistId: string): Promise<boolean>;
  removeTrackFromPlaylist(playlist: UnifiedPlaylist, track: UnifiedTrack): Promise<boolean>;
  toggleSubscribePlaylist(playlist: UnifiedPlaylist, subscribe: boolean): Promise<boolean>;
  selectPlaylist(playlist: UnifiedPlaylist): Promise<void>;
  loadMorePlaylistTracks(): Promise<void>;
  loadAllActivePlaylistTracks(): Promise<void>;
  playPlaylistDirect(playlist: UnifiedPlaylist): Promise<void>;
  openLikedPlaylist(): Promise<void>;
  setSearchKeyword(keyword: string): void;
  setSearchType(type: SearchType): void;
  executeSearch(keyword?: string, overrideType?: SearchType): Promise<void>;
  loadMoreSearchResults(): Promise<void>;
  fetchHotSearches(force?: boolean): Promise<void>;
  fetchSearchSuggestions(keyword: string): Promise<void>;
  removeSearchHistoryItem(word: string): void;
  clearSearchHistory(): void;
  clearResolvedShare(): void;

  openArtist(artistId: string): Promise<void>;
  openAlbum(albumId: string): Promise<void>;
  fetchToplists(force?: boolean): Promise<void>;
  fetchPersonalFm(append?: boolean): Promise<void>;
  trashFmTrack(trackId: string): Promise<void>;
  fetchUserCloud(reset?: boolean): Promise<void>;
  loadMoreCloudTracks(): Promise<void>;
  fetchRecentPlayed(): Promise<void>;
  recordLocalRecent(track: UnifiedTrack): void;

  fetchLocalLibrary(): Promise<void>;
  pickLocalMusicFolder(): Promise<void>;
  rescanLocalLibrary(): Promise<void>;
  removeLocalFolder(folderPath: string): Promise<void>;
}

let playlistsListReqSeq = 0;
let likedReqSeq = 0;
let playlistReqSeq = 0;
let loadAllActiveSeq = 0;
let directPlayReqSeq = 0;
let searchReqSeq = 0;
let searchMoreReqSeq = 0;
let hotSearchReqSeq = 0;
let searchSuggestReqSeq = 0;
let homeReqSeq = 0;
let artistReqSeq = 0;
let albumReqSeq = 0;
let toplistsReqSeq = 0;
let fmReqSeq = 0;
let fmAppendSeq = 0;
let fmAppendPromise: Promise<void> | null = null;
const trashedFmIds = new Set<string>();
let cloudReqSeq = 0;
let recentReqSeq = 0;
let localReqSeq = 0;
let activeSearchKeyword = '';

const MAX_PLAYLIST_AUTO_PAGES = 50;

function loadSearchHistory(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const word = item.trim();
      if (!word || seen.has(word)) continue;
      seen.add(word);
      result.push(word);
      if (result.length >= MAX_SEARCH_HISTORY) break;
    }
    return result;
  } catch {
    return [];
  }
}

function saveSearchHistory(history: string[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // 忽略本地存储配额或环境异常
  }
}

function pushSearchHistory(history: string[], word: string): string[] {
  const trimmed = word.trim();
  if (!trimmed) return history;
  return [trimmed, ...history.filter((item) => item !== trimmed)].slice(0, MAX_SEARCH_HISTORY);
}

function loadLocalRecentTracks(): RecentTrackEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(RECENT_PLAYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: RecentTrackEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Partial<RecentTrackEntry>;
      const track = entry.track;
      if (!track || typeof track !== 'object' || !track.uid || !track.id || seen.has(track.uid)) {
        continue;
      }
      const playedAt =
        typeof entry.playedAt === 'number' && Number.isFinite(entry.playedAt) && entry.playedAt > 0
          ? Math.floor(entry.playedAt)
          : 0;
      seen.add(track.uid);
      result.push({ track, playedAt });
      if (result.length >= MAX_RECENT_TRACKS) break;
    }
    return result.sort((a, b) => b.playedAt - a.playedAt);
  } catch {
    return [];
  }
}

function saveLocalRecentTracks(entries: RecentTrackEntry[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(RECENT_PLAYS_STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_RECENT_TRACKS)));
  } catch {
    // 忽略本地存储配额或环境异常
  }
}

function mergeRecentTrackEntries(
  localEntries: RecentTrackEntry[],
  cloudEntries: RecentTrackEntry[]
): RecentTrackEntry[] {
  const map = new Map<string, RecentTrackEntry>();
  for (const item of [...localEntries, ...cloudEntries]) {
    if (!item?.track?.uid) continue;
    const prev = map.get(item.track.uid);
    if (!prev || item.playedAt >= prev.playedAt) {
      map.set(item.track.uid, item);
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.playedAt - a.playedAt)
    .slice(0, MAX_RECENT_TRACKS);
}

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

function mergeUniqueByUid<T extends { uid: string }>(
  existing: T[],
  incoming: T[]
): {
  merged: T[];
  addedCount: number;
} {
  const seen = new Set(existing.map((item) => item.uid));
  const next = [...existing];
  let addedCount = 0;
  for (const item of incoming) {
    if (!seen.has(item.uid)) {
      seen.add(item.uid);
      next.push(item);
      addedCount++;
    }
  }
  return { merged: next, addedCount };
}

function mergeUniqueTracks(existing: UnifiedTrack[], incoming: UnifiedTrack[]): {
  merged: UnifiedTrack[];
  addedCount: number;
} {
  return mergeUniqueByUid(existing, incoming);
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

  localFolders: [],
  localTracks: [],
  loadingLocal: false,

  homeDiscover: null,
  loadingHome: false,

  activeArtist: null,
  loadingArtist: false,
  activeAlbum: null,
  loadingAlbum: false,
  toplists: [],
  loadingToplists: false,
  fmTracks: [],
  loadingFm: false,
  cloudTracks: [],
  cloudMeta: { count: 0, sizeBytes: 0, maxSizeBytes: 0, hasMore: false },
  loadingCloud: false,
  loadingMoreCloud: false,
  recentTracks: loadLocalRecentTracks(),
  loadingRecent: false,

  searchKeyword: '',
  searchFilter: 'all',
  searchType: 'song',
  searchResults: [],
  searchPlaylists: [],
  searchAlbums: [],
  searchArtists: [],
  searchTotal: 0,
  searchHasMore: false,
  loadingMoreSearch: false,
  searchHistory: loadSearchHistory(),
  hotSearches: [],
  loadingHotSearches: false,
  searchSuggest: null,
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
    fmReqSeq++;
    fmAppendSeq = 0;
    fmAppendPromise = null;
    trashedFmIds.clear();
    cloudReqSeq++;
    recentReqSeq++;
    usePlayerStore.getState().setFmQueueMode(false);
    set((s) => {
      const shouldClearActive = !s.activePlaylist || s.activePlaylist.provider === provider;
      return {
        playlists: { ...s.playlists, [provider]: [] },
        likedIds: { ...s.likedIds, [provider]: [] },
        loadingPlaylists: { ...s.loadingPlaylists, [provider]: false },
        likingTrackUid: null,
        collectingTrackUid: null,
        fmTracks: [],
        loadingFm: false,
        cloudTracks: [],
        cloudMeta: { count: 0, sizeBytes: 0, maxSizeBytes: 0, hasMore: false },
        loadingCloud: false,
        loadingMoreCloud: false,
        recentTracks: loadLocalRecentTracks(),
        loadingRecent: false,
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
    if (track.provider !== 'netease') {
      useUiStore.getState().showToast('本地曲目暂不支持云端红心收藏');
      return false;
    }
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
    if (track.provider !== 'netease') {
      useUiStore.getState().showToast('本地曲目暂不支持收藏到网易云歌单');
      return false;
    }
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

  async createPlaylist(name, privacy = false) {
    const cleanName = name.trim();
    if (!cleanName) {
      useUiStore.getState().showToast('请输入歌单名称');
      return null;
    }
    if (cleanName.length > 80) {
      useUiStore.getState().showToast('歌单名称不能超过 80 个字符');
      return null;
    }
    const api = window.qianliAPI.createPlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持新建歌单');
      return null;
    }
    try {
      const res = await api(cleanName, privacy);
      if (res.ok && res.data) {
        await get().fetchPlaylists('netease');
        useUiStore.getState().showToast(`已创建歌单「${res.data.name}」`);
        return res.data;
      }
      useUiStore.getState().showToast(res.error?.message ?? '新建歌单失败');
      return null;
    } catch {
      useUiStore.getState().showToast('新建歌单失败');
      return null;
    }
  },

  async renamePlaylist(playlistId, name) {
    const target =
      get().playlists.netease.find((pl) => pl.id === playlistId) ??
      (get().activePlaylist?.id === playlistId ? get().activePlaylist : null);
    if (target?.isLiked) {
      useUiStore.getState().showToast('「我喜欢的音乐」不支持重命名');
      return false;
    }
    const cleanName = name.trim();
    if (!cleanName) {
      useUiStore.getState().showToast('请输入歌单名称');
      return false;
    }
    if (cleanName.length > 80) {
      useUiStore.getState().showToast('歌单名称不能超过 80 个字符');
      return false;
    }
    const api = window.qianliAPI.renamePlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持重命名歌单');
      return false;
    }
    try {
      const res = await api(playlistId, cleanName);
      if (res.ok) {
        set((s) => ({
          playlists: {
            ...s.playlists,
            netease: s.playlists.netease.map((pl) =>
              pl.id === playlistId ? { ...pl, name: cleanName } : pl
            )
          },
          activePlaylist:
            s.activePlaylist?.id === playlistId
              ? { ...s.activePlaylist, name: cleanName }
              : s.activePlaylist
        }));
        useUiStore.getState().showToast(`已重命名为「${cleanName}」`);
        return true;
      }
      useUiStore.getState().showToast(res.error?.message ?? '重命名歌单失败');
      return false;
    } catch {
      useUiStore.getState().showToast('重命名歌单失败');
      return false;
    }
  },

  async deletePlaylist(playlistId) {
    const target =
      get().playlists.netease.find((pl) => pl.id === playlistId) ??
      (get().activePlaylist?.id === playlistId ? get().activePlaylist : null);
    if (target?.isLiked) {
      useUiStore.getState().showToast('「我喜欢的音乐」不支持删除');
      return false;
    }
    const api = window.qianliAPI.deletePlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持删除歌单');
      return false;
    }
    try {
      const res = await api(playlistId);
      if (res.ok) {
        const deletedActive = get().activePlaylist?.id === playlistId;
        if (deletedActive) {
          playlistReqSeq++;
        }
        set((s) => ({
          playlists: {
            ...s.playlists,
            netease: s.playlists.netease.filter((pl) => pl.id !== playlistId)
          },
          ...(deletedActive
            ? {
                activePlaylist: null,
                activeTracks: [],
                activePlaylistHasMore: false,
                loadingTracks: false,
                loadingMoreTracks: false
              }
            : {})
        }));
        if (deletedActive) {
          useUiStore.getState().setActiveView('home');
        }
        useUiStore
          .getState()
          .showToast(target?.name ? `已删除歌单「${target.name}」` : '已删除歌单');
        return true;
      }
      useUiStore.getState().showToast(res.error?.message ?? '删除歌单失败');
      return false;
    } catch {
      useUiStore.getState().showToast('删除歌单失败');
      return false;
    }
  },

  async removeTrackFromPlaylist(playlist, track) {
    const api = window.qianliAPI.removeTrackFromPlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持移出歌单曲目');
      return false;
    }

    const stateBefore = get();
    const isViewingTarget = stateBefore.activePlaylist?.uid === playlist.uid;
    const removedIndex = isViewingTarget
      ? stateBefore.activeTracks.findIndex((t) => t.uid === track.uid)
      : -1;
    let decrementedCount = false;

    if (isViewingTarget && removedIndex >= 0) {
      set((s) => {
        if (s.activePlaylist?.uid !== playlist.uid) return s;
        const nextTracks = s.activeTracks.filter((t) => t.uid !== track.uid);
        if (nextTracks.length === s.activeTracks.length) return s;
        const nextTrackCount = s.activePlaylist.trackCount > 0 ? s.activePlaylist.trackCount - 1 : 0;
        decrementedCount = s.activePlaylist.trackCount > 0;
        return {
          activeTracks: nextTracks,
          activePlaylist: { ...s.activePlaylist, trackCount: nextTrackCount }
        };
      });
    }

    const rollbackTrack = () => {
      if (removedIndex < 0) return;
      set((s) => {
        if (s.activePlaylist?.uid !== playlist.uid) return s;
        if (s.activeTracks.some((t) => t.uid === track.uid)) return s;
        const insertAt = Math.min(removedIndex, s.activeTracks.length);
        const restored = [
          ...s.activeTracks.slice(0, insertAt),
          track,
          ...s.activeTracks.slice(insertAt)
        ];
        return {
          activeTracks: restored,
          activePlaylist: decrementedCount
            ? { ...s.activePlaylist, trackCount: s.activePlaylist.trackCount + 1 }
            : s.activePlaylist
        };
      });
    };

    try {
      const res = await api(playlist.id, track.id);
      if (res.ok) {
        useUiStore.getState().showToast(`已从「${playlist.name}」移出 · ${track.title}`);
        await get().fetchPlaylists(playlist.provider);
        return true;
      }
      rollbackTrack();
      useUiStore.getState().showToast(res.error?.message ?? '从歌单移除曲目失败');
      return false;
    } catch {
      rollbackTrack();
      useUiStore.getState().showToast('从歌单移除曲目失败');
      return false;
    }
  },

  async toggleSubscribePlaylist(playlist, subscribe) {
    const api = window.qianliAPI.toggleSubscribePlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持收藏歌单');
      return false;
    }
    try {
      const res = await api(playlist.id, subscribe);
      if (res.ok) {
        await get().fetchPlaylists('netease');
        useUiStore
          .getState()
          .showToast(
            subscribe ? `已收藏歌单「${playlist.name}」` : `已取消收藏「${playlist.name}」`
          );
        return true;
      }
      useUiStore
        .getState()
        .showToast(res.error?.message ?? (subscribe ? '收藏歌单失败' : '取消收藏歌单失败'));
      return false;
    } catch {
      useUiStore.getState().showToast(subscribe ? '收藏歌单失败' : '取消收藏歌单失败');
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
    if (!searchKeyword.trim()) {
      searchSuggestReqSeq++;
      set({ searchKeyword, searchSuggest: null });
      return;
    }
    set({ searchKeyword });
  },

  setSearchType(type) {
    if (get().searchType === type) return;
    set({ searchType: type });
    const keyword = get().searchKeyword.trim();
    if (keyword && !/https?:\/\//i.test(keyword)) {
      void get().executeSearch(keyword, type);
    }
  },

  async executeSearch(explicitKeyword, overrideType) {
    const mySeq = ++searchReqSeq;
    searchMoreReqSeq++;
    searchSuggestReqSeq++;

    const activeType = overrideType ?? get().searchType;
    const rawKeyword = explicitKeyword ?? get().searchKeyword;
    const keyword = rawKeyword.trim();

    if (!keyword) {
      activeSearchKeyword = '';
      set({
        ...(explicitKeyword !== undefined ? { searchKeyword: explicitKeyword } : {}),
        ...(overrideType ? { searchType: overrideType } : {}),
        searchResults: [],
        searchPlaylists: [],
        searchAlbums: [],
        searchArtists: [],
        searchTotal: 0,
        searchHasMore: false,
        loadingMoreSearch: false,
        resolvedShare: null,
        searchSuggest: null,
        searching: false
      });
      return;
    }

    set({
      ...(explicitKeyword !== undefined ? { searchKeyword: explicitKeyword } : {}),
      ...(overrideType ? { searchType: overrideType } : {}),
      searching: true,
      loadingMoreSearch: false,
      resolvedShare: null,
      searchSuggest: null,
      searchResults: [],
      searchPlaylists: [],
      searchAlbums: [],
      searchArtists: [],
      searchTotal: 0,
      searchHasMore: false
    });

    try {
      if (/https?:\/\//i.test(keyword)) {
        const shareRes = await window.qianliAPI.resolveShareUrl(keyword);
        if (mySeq !== searchReqSeq) return;
        if (shareRes.ok && shareRes.data) {
          set({
            resolvedShare: shareRes.data,
            searchResults: shareRes.data.track ? [shareRes.data.track] : [],
            searchPlaylists: [],
            searchAlbums: [],
            searchArtists: [],
            searchTotal: shareRes.data.track ? 1 : 0,
            searchHasMore: false,
            searching: false
          });
          return;
        }
        set({
          searchResults: [],
          searchPlaylists: [],
          searchAlbums: [],
          searchArtists: [],
          searchTotal: 0,
          searchHasMore: false,
          resolvedShare: null,
          searching: false
        });
        useUiStore
          .getState()
          .showToast(shareRes.error?.message ?? '无法解析该分享链接，请确认是否为有效的网易云链接');
        return;
      }

      activeSearchKeyword = keyword;
      const nextHistory = pushSearchHistory(get().searchHistory, keyword);
      saveSearchHistory(nextHistory);
      set({ searchHistory: nextHistory });

      const res = await window.qianliAPI.searchComposite(keyword, activeType, SEARCH_PAGE_SIZE, 0);
      if (mySeq !== searchReqSeq) return;
      if (res.ok && res.data) {
        set({
          searchResults: activeType === 'song' ? res.data.tracks : [],
          searchPlaylists: activeType === 'playlist' ? res.data.playlists : [],
          searchAlbums: activeType === 'album' ? res.data.albums : [],
          searchArtists: activeType === 'artist' ? res.data.artists : [],
          searchTotal: res.data.total,
          searchHasMore: res.data.hasMore,
          searching: false
        });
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

  async loadMoreSearchResults() {
    const {
      searchKeyword,
      searchType,
      searching,
      loadingMoreSearch,
      searchHasMore,
      resolvedShare
    } = get();
    const keyword = (activeSearchKeyword || searchKeyword).trim();
    if (!keyword || resolvedShare || searching || loadingMoreSearch || !searchHasMore) {
      return;
    }

    const offset =
      searchType === 'song'
        ? get().searchResults.length
        : searchType === 'playlist'
          ? get().searchPlaylists.length
          : searchType === 'album'
            ? get().searchAlbums.length
            : get().searchArtists.length;

    const mySearchSeq = searchReqSeq;
    const myMoreSeq = ++searchMoreReqSeq;
    set({ loadingMoreSearch: true });

    try {
      const res = await window.qianliAPI.searchComposite(
        keyword,
        searchType,
        SEARCH_PAGE_SIZE,
        offset
      );
      if (mySearchSeq !== searchReqSeq || myMoreSeq !== searchMoreReqSeq) return;

      if (res.ok && res.data) {
        if (searchType === 'song') {
          const { merged, addedCount } = mergeUniqueByUid(get().searchResults, res.data.tracks);
          set({
            searchResults: merged,
            searchTotal: res.data.total,
            searchHasMore: res.data.hasMore && addedCount > 0,
            loadingMoreSearch: false
          });
        } else if (searchType === 'playlist') {
          const { merged, addedCount } = mergeUniqueByUid(
            get().searchPlaylists,
            res.data.playlists
          );
          set({
            searchPlaylists: merged,
            searchTotal: res.data.total,
            searchHasMore: res.data.hasMore && addedCount > 0,
            loadingMoreSearch: false
          });
        } else if (searchType === 'album') {
          const { merged, addedCount } = mergeUniqueByUid(get().searchAlbums, res.data.albums);
          set({
            searchAlbums: merged,
            searchTotal: res.data.total,
            searchHasMore: res.data.hasMore && addedCount > 0,
            loadingMoreSearch: false
          });
        } else {
          const { merged, addedCount } = mergeUniqueByUid(get().searchArtists, res.data.artists);
          set({
            searchArtists: merged,
            searchTotal: res.data.total,
            searchHasMore: res.data.hasMore && addedCount > 0,
            loadingMoreSearch: false
          });
        }
      } else {
        set({ loadingMoreSearch: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载更多搜索结果失败');
      }
    } catch {
      if (mySearchSeq !== searchReqSeq || myMoreSeq !== searchMoreReqSeq) return;
      set({ loadingMoreSearch: false });
      useUiStore.getState().showToast('加载更多搜索结果失败');
    }
  },

  async fetchHotSearches(force = false) {
    if (!force && get().hotSearches.length > 0) return;
    const mySeq = ++hotSearchReqSeq;
    set({ loadingHotSearches: true });
    try {
      const res = await window.qianliAPI.getHotSearches();
      if (mySeq !== hotSearchReqSeq) return;
      if (res.ok && Array.isArray(res.data)) {
        set({ hotSearches: res.data, loadingHotSearches: false });
      } else {
        set({ loadingHotSearches: false });
      }
    } catch {
      if (mySeq !== hotSearchReqSeq) return;
      set({ loadingHotSearches: false });
    }
  },

  async fetchSearchSuggestions(keyword) {
    const mySeq = ++searchSuggestReqSeq;
    const trimmed = keyword.trim();
    if (!trimmed || /https?:\/\//i.test(trimmed)) {
      set({ searchSuggest: null });
      return;
    }
    try {
      const res = await window.qianliAPI.getSearchSuggestions(trimmed);
      if (mySeq !== searchSuggestReqSeq) return;
      if (res.ok && res.data) {
        set({ searchSuggest: res.data });
      } else {
        set({ searchSuggest: null });
      }
    } catch {
      if (mySeq !== searchSuggestReqSeq) return;
      set({ searchSuggest: null });
    }
  },

  removeSearchHistoryItem(word) {
    const next = get().searchHistory.filter((item) => item !== word);
    saveSearchHistory(next);
    set({ searchHistory: next });
  },

  clearSearchHistory() {
    saveSearchHistory([]);
    set({ searchHistory: [] });
  },

  clearResolvedShare() {
    set({ resolvedShare: null });
  },

  async openArtist(artistId) {
    const id = artistId.trim();
    if (!id) return;
    const mySeq = ++artistReqSeq;
    useUiStore.getState().setActiveView('artist');
    set((s) => ({
      activeArtist: s.activeArtist?.artist.id === id ? s.activeArtist : null,
      loadingArtist: true
    }));
    try {
      const res = await window.qianliAPI.getArtistDetail(id);
      if (mySeq !== artistReqSeq) return;
      if (res.ok && res.data) {
        set({ activeArtist: res.data, loadingArtist: false });
      } else {
        set({ loadingArtist: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载歌手详情失败');
      }
    } catch {
      if (mySeq !== artistReqSeq) return;
      set({ loadingArtist: false });
      useUiStore.getState().showToast('加载歌手详情失败');
    }
  },

  async openAlbum(albumId) {
    const id = albumId.trim();
    if (!id) return;
    const mySeq = ++albumReqSeq;
    useUiStore.getState().setActiveView('album');
    set((s) => ({
      activeAlbum: s.activeAlbum?.album.id === id ? s.activeAlbum : null,
      loadingAlbum: true
    }));
    try {
      const res = await window.qianliAPI.getAlbumDetail(id);
      if (mySeq !== albumReqSeq) return;
      if (res.ok && res.data) {
        set({ activeAlbum: res.data, loadingAlbum: false });
      } else {
        set({ loadingAlbum: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载专辑详情失败');
      }
    } catch {
      if (mySeq !== albumReqSeq) return;
      set({ loadingAlbum: false });
      useUiStore.getState().showToast('加载专辑详情失败');
    }
  },

  async fetchToplists(force = false) {
    if (!force && get().toplists.length > 0) return;
    const mySeq = ++toplistsReqSeq;
    set({ loadingToplists: true });
    try {
      const res = await window.qianliAPI.getToplists();
      if (mySeq !== toplistsReqSeq) return;
      if (res.ok && Array.isArray(res.data)) {
        set({ toplists: res.data, loadingToplists: false });
      } else {
        set({ loadingToplists: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载排行榜失败');
      }
    } catch {
      if (mySeq !== toplistsReqSeq) return;
      set({ loadingToplists: false });
      useUiStore.getState().showToast('加载排行榜失败');
    }
  },

  async fetchPersonalFm(append = false) {
    if (append && fmAppendPromise) {
      return fmAppendPromise;
    }
    const mySeq = ++fmReqSeq;
    if (!append) {
      fmAppendSeq = 0;
      fmAppendPromise = null;
      trashedFmIds.clear();
    }
    if (!append || get().fmTracks.length === 0) {
      set({ loadingFm: true });
    }
    const task = (async () => {
      try {
        const res = await window.qianliAPI.getPersonalFm();
        if (mySeq !== fmReqSeq) return;
        if (res.ok && Array.isArray(res.data)) {
          const incoming = append
            ? res.data.filter((track) => !trashedFmIds.has(track.id))
            : res.data;
          const nextFm = append ? mergeUniqueTracks(get().fmTracks, incoming).merged : incoming;
          set({ fmTracks: nextFm, loadingFm: false });
          if (append && incoming.length > 0 && usePlayerStore.getState().isFmQueue) {
            usePlayerStore.getState().appendFmTracks(incoming);
          }
        } else {
          set({ loadingFm: false });
          if (!append && res.error?.code !== 'AUTH_REQUIRED') {
            useUiStore.getState().showToast(res.error?.message ?? '加载私人 FM 失败');
          }
        }
      } catch {
        if (mySeq !== fmReqSeq) return;
        set({ loadingFm: false });
        if (!append) {
          useUiStore.getState().showToast('加载私人 FM 失败');
        }
      } finally {
        if (append && fmAppendSeq === mySeq) {
          fmAppendSeq = 0;
          fmAppendPromise = null;
        }
      }
    })();

    if (append) {
      fmAppendSeq = mySeq;
      fmAppendPromise = task;
    }
    return task;
  },

  async trashFmTrack(trackId) {
    trashedFmIds.add(trackId);
    const prevTracks = get().fmTracks;
    const trashedTrack = prevTracks.find((t) => t.id === trackId) ?? null;
    const remaining = prevTracks.filter((t) => t.id !== trackId);
    set({ fmTracks: remaining });

    const player = usePlayerStore.getState();
    const currentTrack = player.currentIndex >= 0 ? player.queue[player.currentIndex] : null;
    const trashedUid = trashedTrack?.uid ?? (currentTrack?.id === trackId ? currentTrack.uid : null);
    const isPlayingTrashedFm = Boolean(
      player.isFmQueue &&
        currentTrack &&
        (currentTrack.id === trackId || (trashedUid && currentTrack.uid === trashedUid))
    );

    let needPlayAfterReplenish = false;
    let expectedQueueLenBeforeFetch = 0;

    if (isPlayingTrashedFm && trashedUid) {
      const nextQueue = player.queue.filter((t) => t.uid !== trashedUid);
      const nextTrack = nextQueue[player.currentIndex] ?? null;
      if (nextTrack) {
        // 队列后方仍有待播 FM 曲目：立即切到下一首，由下方垃圾桶上报完成后统一单次续拉
        void usePlayerStore.getState().playTrack(nextTrack, nextQueue, {
          isFmQueue: true,
          skipFmReplenish: true
        });
      } else {
        // 被跳过曲目已是当前 FM 队列末尾：先移除并保持 FM 上下文，等待续拉出新曲目后自动衔接播放
        usePlayerStore.getState().removeFromQueue(trashedUid, { preserveFmQueue: true });
        needPlayAfterReplenish = true;
        expectedQueueLenBeforeFetch = nextQueue.length;
      }
    } else if (player.isFmQueue && trashedUid) {
      usePlayerStore.getState().removeFromQueue(trashedUid, { preserveFmQueue: true });
    }

    try {
      const res = await window.qianliAPI.trashPersonalFm(trackId);
      if (!res.ok) {
        useUiStore.getState().showToast(res.error?.message ?? '操作失败');
      }
    } catch {
      useUiStore.getState().showToast('操作失败');
    }

    const latestPlayer = usePlayerStore.getState();
    const remainingPlayable =
      latestPlayer.isFmQueue && latestPlayer.currentIndex >= 0
        ? Math.max(0, latestPlayer.queue.length - 1 - latestPlayer.currentIndex)
        : get().fmTracks.length;

    if (
      needPlayAfterReplenish ||
      get().fmTracks.length <= 2 ||
      (latestPlayer.isFmQueue && remainingPlayable <= 2)
    ) {
      const replenishTask = get().fetchPersonalFm(true);
      if (needPlayAfterReplenish) {
        await replenishTask;
        const afterPlayer = usePlayerStore.getState();
        if (afterPlayer.isFmQueue && !afterPlayer.isPlaying && !afterPlayer.isLoadingStream) {
          const targetTrack =
            afterPlayer.queue[expectedQueueLenBeforeFetch] ??
            afterPlayer.queue[0] ??
            get().fmTracks[0] ??
            null;
          if (targetTrack) {
            const targetQueue = afterPlayer.queue.length > 0 ? afterPlayer.queue : get().fmTracks;
            await usePlayerStore.getState().playTrack(targetTrack, targetQueue, {
              isFmQueue: true,
              skipFmReplenish: true
            });
          }
        }
      }
    }
  },

  async fetchUserCloud(reset = true) {
    const mySeq = ++cloudReqSeq;
    set({
      loadingCloud: true,
      loadingMoreCloud: false,
      ...(reset
        ? {
            cloudTracks: [],
            cloudMeta: { count: 0, sizeBytes: 0, maxSizeBytes: 0, hasMore: false }
          }
        : {})
    });
    try {
      const res = await window.qianliAPI.getUserCloud(CLOUD_PAGE_SIZE, 0);
      if (mySeq !== cloudReqSeq) return;
      if (res.ok && res.data) {
        set({
          cloudTracks: res.data.tracks,
          cloudMeta: {
            count: res.data.count,
            sizeBytes: res.data.sizeBytes,
            maxSizeBytes: res.data.maxSizeBytes,
            hasMore: res.data.hasMore
          },
          loadingCloud: false
        });
      } else {
        set({ loadingCloud: false });
        if (res.error?.code !== 'AUTH_REQUIRED') {
          useUiStore.getState().showToast(res.error?.message ?? '加载音乐云盘失败');
        }
      }
    } catch {
      if (mySeq !== cloudReqSeq) return;
      set({ loadingCloud: false });
      useUiStore.getState().showToast('加载音乐云盘失败');
    }
  },

  async loadMoreCloudTracks() {
    const { loadingCloud, loadingMoreCloud, cloudMeta, cloudTracks } = get();
    if (loadingCloud || loadingMoreCloud || !cloudMeta.hasMore) return;
    const mySeq = cloudReqSeq;
    set({ loadingMoreCloud: true });
    try {
      const res = await window.qianliAPI.getUserCloud(CLOUD_PAGE_SIZE, cloudTracks.length);
      if (mySeq !== cloudReqSeq) return;
      if (res.ok && res.data) {
        const { merged, addedCount } = mergeUniqueTracks(get().cloudTracks, res.data.tracks);
        set({
          cloudTracks: merged,
          cloudMeta: {
            count: res.data.count,
            sizeBytes: res.data.sizeBytes,
            maxSizeBytes: res.data.maxSizeBytes,
            hasMore: res.data.hasMore && addedCount > 0
          },
          loadingMoreCloud: false
        });
      } else {
        set({ loadingMoreCloud: false });
        useUiStore.getState().showToast(res.error?.message ?? '加载更多云盘曲目失败');
      }
    } catch {
      if (mySeq !== cloudReqSeq) return;
      set({ loadingMoreCloud: false });
      useUiStore.getState().showToast('加载更多云盘曲目失败');
    }
  },

  recordLocalRecent(track) {
    if (!track || !track.uid || !track.id) return;
    const entry: RecentTrackEntry = { track, playedAt: Date.now() };
    const localNext = [
      entry,
      ...loadLocalRecentTracks().filter((item) => item.track.uid !== track.uid)
    ].slice(0, MAX_RECENT_TRACKS);
    saveLocalRecentTracks(localNext);

    const stateNext = [
      entry,
      ...get().recentTracks.filter((item) => item.track.uid !== track.uid)
    ].slice(0, MAX_RECENT_TRACKS);
    set({ recentTracks: stateNext });
  },

  async fetchRecentPlayed() {
    const mySeq = ++recentReqSeq;
    const localEntries = loadLocalRecentTracks();
    const neteaseStatus = useAuthStore.getState().statuses.netease;
    const loggedIn = Boolean(neteaseStatus.loggedIn && !neteaseStatus.expired);

    if (!loggedIn) {
      set({
        recentTracks: mergeRecentTrackEntries(localEntries, get().recentTracks),
        loadingRecent: false
      });
      return;
    }

    set({
      recentTracks: mergeRecentTrackEntries(localEntries, get().recentTracks),
      loadingRecent: true
    });
    try {
      const res = await window.qianliAPI.getRecentPlayed(MAX_RECENT_TRACKS);
      if (mySeq !== recentReqSeq) return;
      if (res.ok && Array.isArray(res.data)) {
        set({
          recentTracks: mergeRecentTrackEntries(loadLocalRecentTracks(), res.data),
          loadingRecent: false
        });
      } else {
        set({ loadingRecent: false });
      }
    } catch {
      if (mySeq !== recentReqSeq) return;
      set({ loadingRecent: false });
    }
  },

  async fetchLocalLibrary() {
    const api = window.qianliAPI?.getLocalLibrary;
    if (!api) return;
    const mySeq = ++localReqSeq;
    set({ loadingLocal: true });
    try {
      const res = await api();
      if (mySeq !== localReqSeq) return;
      if (res.ok && res.data) {
        set({
          localFolders: res.data.folders,
          localTracks: res.data.tracks,
          loadingLocal: false
        });
      } else {
        set({ loadingLocal: false });
      }
    } catch {
      if (mySeq !== localReqSeq) return;
      set({ loadingLocal: false });
    }
  },

  async pickLocalMusicFolder() {
    const api = window.qianliAPI?.pickLocalMusicFolder;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持导入本地文件夹');
      return;
    }
    const mySeq = ++localReqSeq;
    set({ loadingLocal: true });
    try {
      const res = await api();
      if (mySeq !== localReqSeq) return;
      if (res.ok && res.data) {
        set({
          localFolders: res.data.folders,
          localTracks: res.data.tracks,
          loadingLocal: false
        });
        useUiStore.getState().showToast(`已扫描到本地曲目 · 共 ${res.data.tracks.length} 首`);
      } else {
        set({ loadingLocal: false });
        if (!res.ok) {
          useUiStore.getState().showToast(res.error?.message ?? '添加本地文件夹失败');
        }
      }
    } catch {
      if (mySeq !== localReqSeq) return;
      set({ loadingLocal: false });
      useUiStore.getState().showToast('添加本地文件夹失败');
    }
  },

  async rescanLocalLibrary() {
    const api = window.qianliAPI?.rescanLocalLibrary;
    if (!api) return;
    const mySeq = ++localReqSeq;
    set({ loadingLocal: true });
    try {
      const res = await api();
      if (mySeq !== localReqSeq) return;
      if (res.ok && res.data) {
        set({
          localFolders: res.data.folders,
          localTracks: res.data.tracks,
          loadingLocal: false
        });
        useUiStore.getState().showToast(`重新扫描完成 · 共 ${res.data.tracks.length} 首本地曲目`);
      } else {
        set({ loadingLocal: false });
        useUiStore.getState().showToast(res.error?.message ?? '重新扫描本地曲库失败');
      }
    } catch {
      if (mySeq !== localReqSeq) return;
      set({ loadingLocal: false });
      useUiStore.getState().showToast('重新扫描本地曲库失败');
    }
  },

  async removeLocalFolder(folderPath) {
    const api = window.qianliAPI?.removeLocalFolder;
    if (!api) return;
    const mySeq = ++localReqSeq;
    set({ loadingLocal: true });
    try {
      const res = await api(folderPath);
      if (mySeq !== localReqSeq) return;
      if (res.ok && res.data) {
        set({
          localFolders: res.data.folders,
          localTracks: res.data.tracks,
          loadingLocal: false
        });
        useUiStore.getState().showToast('已移除本地文件夹');
      } else {
        set({ loadingLocal: false });
        useUiStore.getState().showToast(res.error?.message ?? '移除本地文件夹失败');
      }
    } catch {
      if (mySeq !== localReqSeq) return;
      set({ loadingLocal: false });
      useUiStore.getState().showToast('移除本地文件夹失败');
    }
  }
}));
