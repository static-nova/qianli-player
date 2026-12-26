import { createProviderRecord, getProvidersWithCapability, hasProviderCapability, isOnlineProviderId, ONLINE_PROVIDERS, PROVIDER_META } from '@shared/providers';
import { create } from 'zustand';
import { restoredLocalCoverUrl } from '@shared/local-cover';
import type {
  AlbumDetailData,
  ArtistDetailData,
  HomeDiscoverData,
  HotSearchItem,
  OnlineProviderId,
  ProviderId,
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
import { capturePlayback, usePlayerStore } from './player-store';
import { useUiStore, type NavigationEntry } from './ui-store';
import {
  filterPlaylistTracks,
  mergeUniqueByUid,
  mergeUniqueTracks,
  pruneMapToLimit,
  pruneSetToLimit
} from './library/merge-helpers';

export { filterPlaylistTracks };
const MAX_SYNC_OVERLAY_ENTRIES = 256;

export const PLAYLIST_PAGE_SIZE = 200;
export const SEARCH_PAGE_SIZE = 30;
export const CLOUD_PAGE_SIZE = 50;
export const MAX_SEARCH_HISTORY = 12;
export const MAX_RECENT_TRACKS = 100;
export const SEARCH_HISTORY_STORAGE_KEY = 'qianli:search-history';
export const RECENT_PLAYS_STORAGE_KEY = 'qianli:recent-plays';

type SearchFilter = OnlineProviderId | 'all';

export function supportsSearch(filter: SearchFilter, type: SearchType) {
  if (filter === 'all') return type === 'song';
  return hasProviderCapability(filter, type === 'song' ? 'search.track' : `search.${type}`);
}

function searchProviders(filter: SearchFilter, capability: 'search.hot' | 'search.suggest') {
  return getProvidersWithCapability(capability).filter(id => filter === 'all' || filter === id);
}

interface LibraryStore {
  accountEpoch: number;
  providerEpochs: Record<OnlineProviderId, number>;
  playlists: Record<OnlineProviderId, UnifiedPlaylist[]>;
  likedIds: Record<OnlineProviderId, string[]>;
  likedIdSets: Record<OnlineProviderId, ReadonlySet<string>>;
  likingTrackUid: string | null;
  collectingTrackUid: string | null;
  activePlaylist: UnifiedPlaylist | null;
  activeTracks: UnifiedTrack[];
  activePlaylistHasMore: boolean;
  loadingPlaylists: Record<OnlineProviderId, boolean>;
  loadingTracks: boolean;
  loadingMoreTracks: boolean;

  localFolders: string[];
  offlineFolders: string[];
  localTracks: UnifiedTrack[];
  loadingLocal: boolean;

  homeProvider: OnlineProviderId;
  homeDiscover: HomeDiscoverData | null;
  homePreview: HomeDiscoverData | null;
  loadingHome: boolean;
  homeDiscoverByProvider: Record<OnlineProviderId, HomeDiscoverData | null>;
  homePreviewByProvider: Record<OnlineProviderId, HomeDiscoverData | null>;
  loadingHomeByProvider: Record<OnlineProviderId, boolean>;

  activeArtist: ArtistDetailData | null;
  loadingArtist: boolean;
  activeAlbum: AlbumDetailData | null;
  loadingAlbum: boolean;
  toplistProvider: OnlineProviderId;
  toplists: ToplistItem[];
  loadingToplists: boolean;
  toplistsByProvider: Record<OnlineProviderId, ToplistItem[]>;
  loadingToplistsByProvider: Record<OnlineProviderId, boolean>;
  fmProvider: OnlineProviderId;
  fmTracks: UnifiedTrack[];
  loadingFm: boolean;
  fmTracksByProvider: Record<OnlineProviderId, UnifiedTrack[]>;
  loadingFmByProvider: Record<OnlineProviderId, boolean>;
  cloudTracks: UnifiedTrack[];
  cloudMeta: { count: number; sizeBytes: number; maxSizeBytes: number; hasMore: boolean };
  loadingCloud: boolean;
  loadingMoreCloud: boolean;
  recentTracks: RecentTrackEntry[];
  loadingRecent: boolean;

  searchKeyword: string;
  searchFilter: SearchFilter;
  searchFailedProviders: OnlineProviderId[];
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
  fetchHomeDiscover(force?: boolean | 'next', provider?: OnlineProviderId): Promise<void>;
  syncActiveProvider(provider: OnlineProviderId): void;
  clearPrivateLibrary(provider?: OnlineProviderId): void;
  toggleLikeTrack(track: UnifiedTrack): Promise<boolean>;
  addTrackToPlaylist(playlist: UnifiedPlaylist, track: UnifiedTrack): Promise<boolean>;
  createPlaylist(name: string, privacy?: boolean, provider?: OnlineProviderId): Promise<UnifiedPlaylist | null>;
  renamePlaylist(playlistId: string, name: string, provider?: OnlineProviderId): Promise<boolean>;
  deletePlaylist(playlistId: string, provider?: OnlineProviderId): Promise<boolean>;
  removeTrackFromPlaylist(playlist: UnifiedPlaylist, track: UnifiedTrack): Promise<boolean>;
  toggleSubscribePlaylist(playlist: UnifiedPlaylist, subscribe: boolean): Promise<boolean>;
  selectPlaylist(playlist: UnifiedPlaylist): Promise<void>;
  loadPlaylistTracks(playlist: UnifiedPlaylist, background?: boolean): Promise<void>;
  loadMorePlaylistTracks(): Promise<void>;
  loadAllActivePlaylistTracks(): Promise<void>;
  playPlaylistDirect(playlist: UnifiedPlaylist): Promise<void>;
  openLikedPlaylist(provider?: OnlineProviderId): Promise<void>;
  setSearchKeyword(keyword: string): void;
  setSearchType(type: SearchType): void;
  setSearchFilter(filter: SearchFilter): Promise<void>;
  executeSearch(keyword?: string, overrideType?: SearchType, filter?: SearchFilter): Promise<void>;
  loadMoreSearchResults(): Promise<void>;
  fetchHotSearches(force?: boolean): Promise<void>;
  fetchSearchSuggestions(keyword: string): Promise<void>;
  removeSearchHistoryItem(word: string): void;
  clearSearchHistory(): void;
  clearResolvedShare(): void;

  openArtist(artistId: string, provider?: ProviderId): Promise<void>;
  openAlbum(albumId: string, provider?: ProviderId): Promise<void>;
  fetchToplists(force?: boolean, provider?: OnlineProviderId): Promise<void>;
  fetchPersonalFm(append?: boolean, provider?: OnlineProviderId): Promise<void>;
  trashFmTrack(trackId: string, provider?: OnlineProviderId): Promise<void>;
  fetchUserCloud(reset?: boolean): Promise<void>;
  loadMoreCloudTracks(): Promise<void>;
  loadAllCloudTracks(): Promise<void>;
  fetchRecentPlayed(provider?: OnlineProviderId): Promise<void>;
  recordLocalRecent(track: UnifiedTrack): void;

  fetchLocalLibrary(): Promise<void>;
  pickLocalMusicFolder(): Promise<void>;
  rescanLocalLibrary(): Promise<void>;
  removeLocalFolder(folderPath: string): Promise<void>;
}

const defaultProvider: OnlineProviderId = ONLINE_PROVIDERS[0];

export function canOpenDetail(provider: ProviderId, type: 'album' | 'artist', id?: string): boolean {
  const value = id?.trim();
  return Boolean(value && value !== '0' && isOnlineProviderId(provider) &&
    hasProviderCapability(provider, type === 'album' ? 'discover.albumDetail' : 'discover.artistDetail') &&
    PROVIDER_META[provider].idPatterns[type].test(value));
}

function detailKey(item: UnifiedArtist | UnifiedAlbum) {
  return item.provider + ':' + item.id;
}

// A second provider may refresh or log out while another library is being written.
const sync = createProviderRecord(() => ({
  playlistsListReqSeq: 0,
  playlistsVersion: 0,
  deletedPlaylistVersions: new Map<string, number>(),
  renamedPlaylistOverlay: new Map<string, { name: string; version: number }>(),
  likedReqSeq: 0,
  likedVersion: 0,
  likedMutationOverlay: new Map<string, { liked: boolean; version: number }>(),
  likedTrackOpSeq: new Map<string, number>()
}));
let playlistReqSeq = 0;
let playlistOffset = 0;
// 分页按首屏快照的总数推进，乐观移除只改变界面计数，成功后再刷新快照。
let playlistSnapshotCount = 0;
let directPlayReqSeq = 0;
let searchReqSeq = 0;
let searchMoreReqSeq = 0;
let searchOffset = 0;
let searchNoProgressPages = 0;
const MAX_SEARCH_NO_PROGRESS_PAGES = 5;
let hotSearchReqSeq = 0;
let searchSuggestReqSeq = 0;
const homeReqSeqByProvider = createProviderRecord(() => 0);
let artistReqSeq = 0;
let albumReqSeq = 0;
const toplistsReqSeqByProvider = createProviderRecord(() => 0);
const fmReqSeqByProvider = createProviderRecord(() => 0);
const fmAppendSeqByProvider = createProviderRecord(() => 0);
const fmAppendPromiseByProvider = createProviderRecord<Promise<void> | null>(() => null);
const trashedFmIdsByProvider = createProviderRecord(() => new Set<string>());
let cloudReqSeq = 0;
let cloudOffset = 0;
let recentReqSeq = 0;
let lastRecentOwnerKey = '';
let localReqSeq = 0;
let activeSearchKeyword = '';
let playlistRevision = 0;
let loadedPlaylistRevision = -1;
let loadedPlaylistUid = '';
const HISTORY_CACHE_MS = 5 * 60_000;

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
      if (track.provider === 'local' && track.coverUrl) {
        const port = typeof window === 'undefined' ? undefined : window.qianliAPI?.localCoverPort;
        track.coverUrl = restoredLocalCoverUrl(track.id, port);
      }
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

// 分页偏移按服务端请求范围前进，避免缺失或重复曲目导致后续页错位。
function hasPlaylistPage(count: number, offset: number, received: number): boolean {
  return count > 0 ? offset < count : received >= PLAYLIST_PAGE_SIZE;
}

// 新内容优先，重复返回同一批时按上一次的展示顺序翻页。
function nextBatch<T extends { uid: string }>(previous: T[], incoming: T[], size: number): T[] {
  const pool = incoming.length ? incoming : previous;
  const remaining = new Map(pool.map((item) => [item.uid, item]));
  const known: T[] = [];
  for (const { uid } of previous) {
    const item = remaining.get(uid);
    if (item) {
      known.push(item);
      remaining.delete(uid);
    }
  }
  const step = known.length > size ? size : 1;
  return [...remaining.values(), ...known.slice(step), ...known.slice(0, step)];
}

function nextHomeBatch(previous: HomeDiscoverData, incoming: HomeDiscoverData): HomeDiscoverData {
  const columns = useUiStore.getState().sidebarCollapsed ? 6 : 5;
  return {
    ...incoming,
    dailyIsPersonalized: incoming.dailyTracks.length ? incoming.dailyIsPersonalized : previous.dailyIsPersonalized,
    dailyTracks: nextBatch(previous.dailyTracks, incoming.dailyTracks, 3),
    recommendPlaylists: nextBatch(previous.recommendPlaylists, incoming.recommendPlaylists, columns),
    curatedPlaylists: nextBatch(previous.curatedPlaylists, incoming.curatedPlaylists, columns)
  };
}

// 只给原队列追加后续页。手动重排、清空或改播其他列表后，不再修改队列。
export function playPagedTrack(
  track: UnifiedTrack,
  tracks: UnifiedTrack[],
  cloud = false,
  sourceId?: string
) {
  const library = useLibraryStore.getState();
  const revision = cloud ? cloudReqSeq : playlistReqSeq;
  const resolvedSourceId = cloud ? undefined : (sourceId ?? library.activePlaylist?.id);
  void usePlayerStore.getState().playTrack(
    track,
    tracks,
    resolvedSourceId ? { sourceId: resolvedSourceId } : undefined
  );
  if (!(cloud ? library.cloudMeta.hasMore : library.activePlaylistHasMore)) return;
  let queue = usePlayerStore.getState().queue;
  let seen = tracks.length;
  const unsubscribe = useLibraryStore.subscribe(next => {
    if (revision !== (cloud ? cloudReqSeq : playlistReqSeq) || queue !== usePlayerStore.getState().queue) {
      unsubscribe();
      return;
    }
    const list = cloud ? next.cloudTracks : next.activeTracks;
    if (list.length > seen) {
      const extra = list.slice(seen);
      seen = list.length;
      usePlayerStore.getState().appendQueuePage(extra);
      queue = usePlayerStore.getState().queue;
    }
  });
  const load = cloud ? library.loadAllCloudTracks : library.loadAllActivePlaylistTracks;
  void load().finally(unsubscribe);
}

export function beginListPlayback() {
  const seq = ++directPlayReqSeq;
  const current = capturePlayback();
  return () => seq === directPlayReqSeq && current();
}

async function completePages(
  current: () => boolean,
  pending: (state: LibraryStore) => boolean,
  more: (state: LibraryStore) => boolean,
  size: (state: LibraryStore) => number,
  load: () => Promise<void>
) {
  // 每页必须推进游标，云盘页较小，不能共用歌单的 50 页上限。
  for (let page = 0; page < 2000 && current(); page++) {
    const state = useLibraryStore.getState();
    if (!more(state)) break;
    const previousSize = size(state);
    if (pending(state)) {
      await new Promise<void>((resolve) => {
        const unsubscribe = useLibraryStore.subscribe((next) => {
          if (!pending(next) || !current()) {
            unsubscribe();
            resolve();
          }
        });
      });
    } else {
      await load();
    }
    if (size(useLibraryStore.getState()) <= previousSize) break;
  }
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  accountEpoch: 0,
  providerEpochs: createProviderRecord(() => 0),
  playlists: createProviderRecord(() => []),
  likedIds: createProviderRecord(() => []),
  likedIdSets: createProviderRecord<ReadonlySet<string>>(() => new Set<string>()),
  likingTrackUid: null,
  collectingTrackUid: null,
  activePlaylist: null,
  activeTracks: [],
  activePlaylistHasMore: false,
  loadingPlaylists: createProviderRecord(() => false),
  loadingTracks: false,
  loadingMoreTracks: false,

  localFolders: [],
  offlineFolders: [],
  localTracks: [],
  loadingLocal: false,

  homeProvider: getProvidersWithCapability('discover.home')[0] ?? defaultProvider,
  homeDiscover: null,
  homePreview: null,
  loadingHome: false,
  homeDiscoverByProvider: createProviderRecord<HomeDiscoverData | null>(() => null),
  homePreviewByProvider: createProviderRecord<HomeDiscoverData | null>(() => null),
  loadingHomeByProvider: createProviderRecord(() => false),

  activeArtist: null,
  loadingArtist: false,
  activeAlbum: null,
  loadingAlbum: false,
  toplistProvider: getProvidersWithCapability('discover.toplist')[0] ?? defaultProvider,
  toplists: [],
  loadingToplists: false,
  toplistsByProvider: createProviderRecord<ToplistItem[]>(() => []),
  loadingToplistsByProvider: createProviderRecord(() => false),
  fmProvider: getProvidersWithCapability('discover.personalFm')[0] ?? defaultProvider,
  fmTracks: [],
  loadingFm: false,
  fmTracksByProvider: createProviderRecord<UnifiedTrack[]>(() => []),
  loadingFmByProvider: createProviderRecord(() => false),
  cloudTracks: [],
  cloudMeta: { count: 0, sizeBytes: 0, maxSizeBytes: 0, hasMore: false },
  loadingCloud: false,
  loadingMoreCloud: false,
  recentTracks: loadLocalRecentTracks(),
  loadingRecent: false,

  searchKeyword: '',
  searchFilter: defaultProvider,
  searchFailedProviders: [],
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
    if (!hasProviderCapability(provider, 'library.userPlaylists')) return;
    const mySeq = ++sync[provider].playlistsListReqSeq;
    const startVersion = sync[provider].playlistsVersion;
    set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: true } }));
    try {
      const res = await window.qianliAPI.getPlaylists(provider);
      if (mySeq !== sync[provider].playlistsListReqSeq) return;
      if (res.ok && res.data) {
        const reconciled =
          startVersion === sync[provider].playlistsVersion
            ? res.data
            : res.data
                .filter((pl) => (sync[provider].deletedPlaylistVersions.get(pl.id) ?? 0) <= startVersion)
                .map((pl) => {
                  const rename = sync[provider].renamedPlaylistOverlay.get(pl.id);
                  return rename && rename.version > startVersion ? { ...pl, name: rename.name } : pl;
                });
        set((s) => ({
          playlists: { ...s.playlists, [provider]: reconciled },
          loadingPlaylists: { ...s.loadingPlaylists, [provider]: false }
        }));
      } else {
        set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: false } }));
      }
    } catch {
      if (mySeq !== sync[provider].playlistsListReqSeq) return;
      set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: false } }));
    }
  },

  syncActiveProvider(provider) {
    const state = get();
    const searchChanged = state.searchFilter !== provider;
    if (searchChanged) {
      searchReqSeq++;
      hotSearchReqSeq++;
      searchSuggestReqSeq++;
    }
    const nextHomeDiscover = state.homeDiscoverByProvider[provider] ?? null;
    const nextHomePreview = state.homePreviewByProvider[provider] ?? nextHomeDiscover;
    const nextToplists = state.toplistsByProvider[provider] ?? [];
    const nextFmTracks = state.fmTracksByProvider[provider] ?? [];
    set({
      homeProvider: provider,
      homeDiscover: nextHomeDiscover,
      homePreview: nextHomePreview,
      loadingHome: Boolean(state.loadingHomeByProvider[provider]),
      toplistProvider: provider,
      toplists: nextToplists,
      loadingToplists: Boolean(state.loadingToplistsByProvider[provider]),
      fmProvider: provider,
      fmTracks: nextFmTracks,
      loadingFm: Boolean(state.loadingFmByProvider[provider]),
      searchFilter: provider,
      ...(searchChanged && {
        searchResults: [], searchAlbums: [], searchArtists: [], searchPlaylists: [],
        searchTotal: 0, searchHasMore: false, resolvedShare: null, searching: false,
        loadingMoreSearch: false, searchFailedProviders: [],
        hotSearches: [],
        loadingHotSearches: false,
        searchSuggest: null
      })
    });
  },

  async fetchHomeDiscover(force: boolean | 'next' = false, provider = get().homeProvider) {
    if (!hasProviderCapability(provider, 'discover.home')) return;
    const state = get();
    const isMirrorTarget = provider === state.homeProvider;
    const original =
      state.homeDiscoverByProvider[provider] ?? (isMirrorTarget ? state.homeDiscover : null);
    const existing =
      state.homePreviewByProvider[provider] ?? (isMirrorTarget ? state.homePreview : null) ?? original;
    if (!force && existing && Date.now() - existing.updatedAt < 5 * 60_000) {
      return;
    }
    const mySeq = ++homeReqSeqByProvider[provider];
    const manual = force === 'next';
    const optimisticPreview = manual && existing ? nextHomeBatch(existing, existing) : existing;
    set((s) => ({
      loadingHomeByProvider: { ...s.loadingHomeByProvider, [provider]: true },
      homeDiscoverByProvider: { ...s.homeDiscoverByProvider, [provider]: original },
      homePreviewByProvider: { ...s.homePreviewByProvider, [provider]: optimisticPreview },
      ...(s.homeProvider === provider
        ? {
            loadingHome: true,
            homeDiscover: original,
            homePreview: optimisticPreview
          }
        : {})
    }));
    try {
      const res = await window.qianliAPI.getHomeDiscover(provider);
      if (mySeq !== homeReqSeqByProvider[provider]) return;
      if (res.ok && res.data) {
        const batch = manual && existing ? nextHomeBatch(existing, res.data) : res.data;
        // 首页轮换仅改变展示顺序，日推页面和播放队列使用接口原序。
        const homeDiscover = manual && original ? {
          ...res.data,
          dailyIsPersonalized: batch.dailyIsPersonalized,
          dailyTracks: res.data.dailyTracks.length ? res.data.dailyTracks : original.dailyTracks,
          recommendPlaylists: res.data.recommendPlaylists.length ? res.data.recommendPlaylists : original.recommendPlaylists,
          curatedPlaylists: res.data.curatedPlaylists.length ? res.data.curatedPlaylists : original.curatedPlaylists
        } : res.data;
        set((s) => ({
          homeDiscoverByProvider: { ...s.homeDiscoverByProvider, [provider]: homeDiscover },
          homePreviewByProvider: { ...s.homePreviewByProvider, [provider]: batch },
          loadingHomeByProvider: { ...s.loadingHomeByProvider, [provider]: false },
          ...(s.homeProvider === provider
            ? { homeDiscover, homePreview: batch, loadingHome: false }
            : {})
        }));
        if (manual && batch.dailyTracks[0]?.uid === existing?.dailyTracks[0]?.uid &&
            batch.recommendPlaylists[0]?.uid === existing?.recommendPlaylists[0]?.uid &&
            batch.curatedPlaylists[0]?.uid === existing?.curatedPlaylists[0]?.uid) {
          useUiStore.getState().showToast('暂无更多推荐，请稍后再试');
        }
      } else {
        set((s) => ({
          loadingHomeByProvider: { ...s.loadingHomeByProvider, [provider]: false },
          ...(s.homeProvider === provider ? { loadingHome: false } : {})
        }));
        if (manual) useUiStore.getState().showToast('推荐刷新失败，请稍后重试');
      }
    } catch {
      if (mySeq !== homeReqSeqByProvider[provider]) return;
      set((s) => ({
        loadingHomeByProvider: { ...s.loadingHomeByProvider, [provider]: false },
        ...(s.homeProvider === provider ? { loadingHome: false } : {})
      }));
      if (manual) useUiStore.getState().showToast('推荐刷新失败，请稍后重试');
    }
  },

  async fetchLikedIds(provider) {
    if (!hasProviderCapability(provider, 'library.likedList')) return;
    const mySeq = ++sync[provider].likedReqSeq;
    const startVersion = sync[provider].likedVersion;
    try {
      const res = await window.qianliAPI.getLikedTrackIds(provider);
      if (mySeq !== sync[provider].likedReqSeq) return;
      if (res.ok && Array.isArray(res.data)) {
        const nextSet = new Set(res.data);
        if (startVersion !== sync[provider].likedVersion) {
          for (const [id, mutation] of sync[provider].likedMutationOverlay.entries()) {
            if (mutation.version > startVersion) {
              if (mutation.liked) nextSet.add(id);
              else nextSet.delete(id);
            }
          }
        }
        set((s) => ({
          likedIds: { ...s.likedIds, [provider]: Array.from(nextSet) },
          likedIdSets: { ...s.likedIdSets, [provider]: nextSet }
        }));
      }
    } catch {
      // 忽略拉取红心列表失败
    }
  },

  clearPrivateLibrary(provider = defaultProvider) {
    useUiStore.getState().forgetPlaylists(undefined, provider);
    const state = get();
    const clearPlaylist = state.activePlaylist?.provider === provider;
    const clearHomeMirror = state.homeProvider === provider;
    const clearFm = hasProviderCapability(provider, 'discover.personalFm');
    const clearFmMirror = clearFm && state.fmProvider === provider;
    const clearCloud = hasProviderCapability(provider, 'discover.cloudDisk');
    const clearRecent = hasProviderCapability(provider, 'discover.recentPlayed');
    sync[provider].playlistsListReqSeq++;
    sync[provider].playlistsVersion = 0;
    sync[provider].deletedPlaylistVersions.clear();
    sync[provider].renamedPlaylistOverlay.clear();
    sync[provider].likedReqSeq++;
    sync[provider].likedVersion = 0;
    sync[provider].likedMutationOverlay.clear();
    sync[provider].likedTrackOpSeq.clear();
    if (clearPlaylist) playlistReqSeq++;
    homeReqSeqByProvider[provider]++;
    if (clearFm) {
      fmReqSeqByProvider[provider]++;
      fmAppendSeqByProvider[provider] = 0;
      fmAppendPromiseByProvider[provider] = null;
      trashedFmIdsByProvider[provider].clear();
      usePlayerStore.getState().setFmQueueMode(false, provider);
    }
    if (clearCloud) {
      cloudReqSeq++;
      cloudOffset = 0;
    }
    if (clearRecent) {
      recentReqSeq++;
      lastRecentOwnerKey = '';
    }
    set((s) => ({
      accountEpoch: s.accountEpoch + 1,
      providerEpochs: { ...s.providerEpochs, [provider]: s.providerEpochs[provider] + 1 },
      playlists: { ...s.playlists, [provider]: [] },
      likedIds: { ...s.likedIds, [provider]: [] },
      likedIdSets: { ...s.likedIdSets, [provider]: new Set<string>() },
      loadingPlaylists: { ...s.loadingPlaylists, [provider]: false },
      homeDiscoverByProvider: { ...s.homeDiscoverByProvider, [provider]: null },
      homePreviewByProvider: { ...s.homePreviewByProvider, [provider]: null },
      loadingHomeByProvider: { ...s.loadingHomeByProvider, [provider]: false },
      ...(s.likingTrackUid?.startsWith(provider + ':') && { likingTrackUid: null }),
      ...(s.collectingTrackUid?.startsWith(provider + ':') && { collectingTrackUid: null }),
      ...(clearHomeMirror && { homeDiscover: null, homePreview: null, loadingHome: false }),
      ...(clearFm && {
        fmTracksByProvider: { ...s.fmTracksByProvider, [provider]: [] },
        loadingFmByProvider: { ...s.loadingFmByProvider, [provider]: false }
      }),
      ...(clearFmMirror && { fmTracks: [], loadingFm: false }),
      ...(clearCloud && {
        cloudTracks: [],
        cloudMeta: { count: 0, sizeBytes: 0, maxSizeBytes: 0, hasMore: false },
        loadingCloud: false,
        loadingMoreCloud: false
      }),
      ...(clearRecent && { recentTracks: loadLocalRecentTracks(), loadingRecent: false }),
      ...(clearPlaylist && {
        activePlaylist: null,
        activeTracks: [],
        activePlaylistHasMore: false,
        loadingTracks: false,
        loadingMoreTracks: false
      })
    }));
  },

  async toggleLikeTrack(track) {
    playlistRevision++;
    if (!isOnlineProviderId(track.provider) || !hasProviderCapability(track.provider, 'library.toggleLike')) {
      useUiStore.getState().showToast('该平台暂不支持云端红心收藏');
      return false;
    }
    const provider = track.provider;
    const wasLiked = get().likedIdSets[provider].has(track.id);
    const nextLiked = !wasLiked;
    const myOpSeq = (sync[provider].likedTrackOpSeq.get(track.id) ?? 0) + 1;
    sync[provider].likedTrackOpSeq.set(track.id, myOpSeq);
    pruneMapToLimit(sync[provider].likedTrackOpSeq, MAX_SYNC_OVERLAY_ENTRIES);
    const optimisticVer = ++sync[provider].likedVersion;
    sync[provider].likedMutationOverlay.set(track.id, { liked: nextLiked, version: optimisticVer });
    pruneMapToLimit(sync[provider].likedMutationOverlay, MAX_SYNC_OVERLAY_ENTRIES);

    // 乐观更新红心状态：仅针对当前 track.id 增量修改，避免覆盖并发操作
    set((s) => {
      const currentIds = s.likedIds[provider] ?? [];
      const currentSet = s.likedIdSets[provider];
      const nextSet = new Set(currentSet);
      if (nextLiked) nextSet.add(track.id);
      else nextSet.delete(track.id);
      const optimisticIds = nextLiked
        ? currentSet.has(track.id)
          ? currentIds
          : [...currentIds, track.id]
        : currentIds.filter((id) => id !== track.id);
      return {
        likingTrackUid: track.uid,
        likedIds: { ...s.likedIds, [provider]: optimisticIds },
        likedIdSets: { ...s.likedIdSets, [provider]: nextSet }
      };
    });

    const rollbackCurrentTrack = () => {
      if (sync[provider].likedTrackOpSeq.get(track.id) === myOpSeq) {
        const rollbackVer = ++sync[provider].likedVersion;
        sync[provider].likedMutationOverlay.set(track.id, { liked: wasLiked, version: rollbackVer });
        pruneMapToLimit(sync[provider].likedMutationOverlay, MAX_SYNC_OVERLAY_ENTRIES);
      }
      set((s) => {
        if (sync[provider].likedTrackOpSeq.get(track.id) !== myOpSeq) {
          return {
            likingTrackUid: s.likingTrackUid === track.uid ? null : s.likingTrackUid
          };
        }
        const currentIds = s.likedIds[provider] ?? [];
        const nextSet = new Set(s.likedIdSets[provider]);
        if (wasLiked) nextSet.add(track.id);
        else nextSet.delete(track.id);
        const revertedIds = wasLiked
          ? s.likedIdSets[provider].has(track.id)
            ? currentIds
            : [...currentIds, track.id]
          : currentIds.filter((id) => id !== track.id);
        return {
          likingTrackUid: s.likingTrackUid === track.uid ? null : s.likingTrackUid,
          likedIds: { ...s.likedIds, [provider]: revertedIds },
          likedIdSets: { ...s.likedIdSets, [provider]: nextSet }
        };
      });
    };

    const epoch = get().providerEpochs[provider];
    try {
      const res = await window.qianliAPI.toggleLikeTrack(provider, track.id, nextLiked);
      if (epoch !== get().providerEpochs[provider]) return false;
      if (res.ok) {
        if (sync[provider].likedTrackOpSeq.get(track.id) === myOpSeq) {
          sync[provider].likedMutationOverlay.set(track.id, { liked: nextLiked, version: ++sync[provider].likedVersion });
          pruneMapToLimit(sync[provider].likedMutationOverlay, MAX_SYNC_OVERLAY_ENTRIES);
        }
        set((s) => ({
          likingTrackUid: s.likingTrackUid === track.uid ? null : s.likingTrackUid
        }));
        useUiStore
          .getState()
          .showToast(nextLiked ? `已添加到我喜欢的音乐 · ${track.title}` : `已取消喜欢 · ${track.title}`);
        void get().fetchPlaylists(provider);
        const activePl = get().activePlaylist;
        if (activePl?.provider === provider && activePl.isLiked) {
          await get().loadPlaylistTracks({
            ...activePl,
            trackCount: activePl.trackCount > 0 ? activePl.trackCount + (nextLiked ? 1 : -1) : 0
          });
        }
        return true;
      }

      rollbackCurrentTrack();
      if (res.error?.code === 'WRITE_UNCONFIRMED') {
        sync[provider].likedMutationOverlay.delete(track.id);
        useUiStore.getState().showToast('操作结果待确认，正在刷新最新状态');
        void get().fetchLikedIds(provider);
        void get().fetchPlaylists(provider);
        return false;
      }
      useUiStore.getState().showToast(res.error?.message ?? '更新喜欢状态失败');
      return false;
    } catch {
      if (epoch !== get().providerEpochs[provider]) return false;
      rollbackCurrentTrack();
      useUiStore.getState().showToast('更新喜欢状态失败');
      return false;
    }
  },

  async addTrackToPlaylist(playlist, track) {
    playlistRevision++;
    const provider = playlist.provider;
    if (!hasProviderCapability(provider, 'library.addToPlaylist') || playlist.isMine === false || playlist.isLiked) {
      useUiStore.getState().showToast('该歌单不支持添加曲目');
      return false;
    }
    if (playlist.provider !== track.provider) {
      useUiStore.getState().showToast('仅支持收藏到同一平台的歌单');
      return false;
    }
    set({ collectingTrackUid: track.uid });
    const epoch = get().providerEpochs[provider];
    try {
      const res = await window.qianliAPI.addTrackToPlaylist(track.provider, playlist.id, track.id);
      if (epoch !== get().providerEpochs[provider]) return false;
      set((s) => ({
        collectingTrackUid: s.collectingTrackUid === track.uid ? null : s.collectingTrackUid
      }));
      if (res.ok) {
        useUiStore.getState().showToast(`已收藏到「${playlist.name}」`);
        void get().fetchPlaylists(track.provider);
        const active = get().activePlaylist;
        if (active?.uid === playlist.uid) {
          await get().loadPlaylistTracks({
            ...active,
            trackCount: active.trackCount > 0 ? active.trackCount + 1 : 0
          });
        }
        return true;
      }
      if (res.error?.code === 'WRITE_UNCONFIRMED') {
        useUiStore.getState().showToast('操作结果待确认，正在刷新最新状态');
        void get().fetchPlaylists(track.provider);
        if (get().activePlaylist?.uid === playlist.uid) {
          void get().loadPlaylistTracks(get().activePlaylist!);
        }
        return false;
      }
      useUiStore.getState().showToast(res.error?.message ?? '收藏到歌单失败');
      return false;
    } catch {
      if (epoch !== get().providerEpochs[provider]) return false;
      set((s) => ({
        collectingTrackUid: s.collectingTrackUid === track.uid ? null : s.collectingTrackUid
      }));
      useUiStore.getState().showToast('收藏到歌单失败');
      return false;
    }
  },

  async createPlaylist(name, privacy = false, provider = defaultProvider) {
    if (!hasProviderCapability(provider, 'library.playlistCrud')) return null;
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
    const epoch = get().providerEpochs[provider];
    try {
      const res = await api(cleanName, privacy, provider);
      if (epoch !== get().providerEpochs[provider]) return null;
      if (res.ok && res.data) {
        await get().fetchPlaylists(provider);
        if (epoch !== get().providerEpochs[provider]) return null;
        useUiStore.getState().showToast(`已创建歌单「${res.data.name}」`);
        return res.data;
      }
      useUiStore.getState().showToast(res.error?.message ?? '新建歌单失败');
      return null;
    } catch {
      if (epoch !== get().providerEpochs[provider]) return null;
      useUiStore.getState().showToast('新建歌单失败');
      return null;
    }
  },

  async renamePlaylist(playlistId, name, provider = defaultProvider) {
    if (!hasProviderCapability(provider, 'library.playlistCrud')) return false;
    playlistRevision++;
    const target =
      get().playlists[provider].find((pl) => pl.id === playlistId) ??
      (get().activePlaylist?.provider === provider && get().activePlaylist?.id === playlistId ? get().activePlaylist : null);
    if (target?.isMine === false) return false;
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
    const epoch = get().providerEpochs[provider];
    try {
      const res = await api(playlistId, cleanName, provider);
      if (epoch !== get().providerEpochs[provider]) return false;
      if (res.ok) {
        const ver = ++sync[provider].playlistsVersion;
        sync[provider].renamedPlaylistOverlay.set(playlistId, { name: cleanName, version: ver });
        pruneMapToLimit(sync[provider].renamedPlaylistOverlay, MAX_SYNC_OVERLAY_ENTRIES);
        set((s) => ({
          playlists: {
            ...s.playlists,
            [provider]: s.playlists[provider].map((pl) =>
              pl.id === playlistId ? { ...pl, name: cleanName } : pl
            )
          },
          activePlaylist:
            s.activePlaylist?.provider === provider && s.activePlaylist.id === playlistId
              ? { ...s.activePlaylist, name: cleanName }
              : s.activePlaylist
        }));
        useUiStore.getState().showToast(`已重命名为「${cleanName}」`);
        return true;
      }
      if (res.error?.code === 'WRITE_UNCONFIRMED') {
        useUiStore.getState().showToast('操作结果待确认，正在刷新最新状态');
        void get().fetchPlaylists(provider);
        return false;
      }
      useUiStore.getState().showToast(res.error?.message ?? '重命名歌单失败');
      return false;
    } catch {
      if (epoch !== get().providerEpochs[provider]) return false;
      useUiStore.getState().showToast('重命名歌单失败');
      return false;
    }
  },

  async deletePlaylist(playlistId, provider = defaultProvider) {
    if (!hasProviderCapability(provider, 'library.playlistCrud')) return false;
    const target =
      get().playlists[provider].find((pl) => pl.id === playlistId) ??
      (get().activePlaylist?.provider === provider && get().activePlaylist?.id === playlistId ? get().activePlaylist : null);
    if (target?.isMine === false) return false;
    if (target?.isLiked) {
      useUiStore.getState().showToast('「我喜欢的音乐」不支持删除');
      return false;
    }
    const api = window.qianliAPI.deletePlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持删除歌单');
      return false;
    }
    const epoch = get().providerEpochs[provider];
    try {
      const res = await api(playlistId, provider);
      if (epoch !== get().providerEpochs[provider]) return false;
      if (res.ok) {
        const ver = ++sync[provider].playlistsVersion;
        sync[provider].deletedPlaylistVersions.set(playlistId, ver);
        pruneMapToLimit(sync[provider].deletedPlaylistVersions, MAX_SYNC_OVERLAY_ENTRIES);
        sync[provider].renamedPlaylistOverlay.delete(playlistId);
        playlistRevision++;
        useUiStore.getState().forgetPlaylists(target?.uid ?? provider + ':' + playlistId);
        const deletedActive = get().activePlaylist?.provider === provider && get().activePlaylist?.id === playlistId;
        if (deletedActive) {
          playlistReqSeq++;
        }
        set((s) => ({
          playlists: {
            ...s.playlists,
            [provider]: s.playlists[provider].filter((pl) => pl.id !== playlistId)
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
        if (deletedActive && useUiStore.getState().activeView === 'playlist') {
          useUiStore.getState().setActiveView('home');
        }
        useUiStore
          .getState()
          .showToast(target?.name ? `已删除歌单「${target.name}」` : '已删除歌单');
        return true;
      }
      if (res.error?.code === 'WRITE_UNCONFIRMED') {
        useUiStore.getState().showToast('操作结果待确认，正在刷新最新状态');
        void get().fetchPlaylists(provider);
        return false;
      }
      useUiStore.getState().showToast(res.error?.message ?? '删除歌单失败');
      return false;
    } catch {
      if (epoch !== get().providerEpochs[provider]) return false;
      useUiStore.getState().showToast('删除歌单失败');
      return false;
    }
  },

  async removeTrackFromPlaylist(playlist, track) {
    const provider = playlist.provider;
    if (provider !== track.provider || playlist.isMine === false || playlist.isLiked ||
        !hasProviderCapability(provider, 'library.removeFromPlaylist')) return false;
    playlistRevision++;
    const api = window.qianliAPI.removeTrackFromPlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持移出歌单曲目');
      return false;
    }

    const stateBefore = get();
    const isViewingTarget = stateBefore.activePlaylist?.uid === playlist.uid;
    const wasPaging = stateBefore.activePlaylistHasMore || stateBefore.loadingTracks;
    const originalRequest = playlistReqSeq;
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

    const epoch = get().providerEpochs[provider];
    try {
      const res = await api(playlist.id, track.id, provider);
      if (epoch !== get().providerEpochs[provider]) return false;
      if (res.ok) {
        useUiStore.getState().showToast(`已从「${playlist.name}」移出 · ${track.title}`);
        // 删除会使服务端 ID 列表整体前移。丢弃旧页并从新快照的首行开始。
        const active = get().activePlaylist;
        if (active?.uid === playlist.uid && (wasPaging || originalRequest !== playlistReqSeq)) {
          await get().loadPlaylistTracks(active);
        }
        if (epoch !== get().providerEpochs[provider]) return true;
        await get().fetchPlaylists(playlist.provider);
        return true;
      }
      rollbackTrack();
      if (res.error?.code === 'WRITE_UNCONFIRMED') {
        useUiStore.getState().showToast('操作结果待确认，正在刷新最新状态');
        void get().fetchPlaylists(playlist.provider);
        if (get().activePlaylist?.uid === playlist.uid) {
          void get().loadPlaylistTracks(get().activePlaylist!);
        }
        return false;
      }
      useUiStore.getState().showToast(res.error?.message ?? '从歌单移除曲目失败');
      return false;
    } catch {
      if (epoch !== get().providerEpochs[provider]) return false;
      rollbackTrack();
      useUiStore.getState().showToast('从歌单移除曲目失败');
      return false;
    }
  },

  async toggleSubscribePlaylist(playlist, subscribe) {
    const provider = playlist.provider;
    if (!hasProviderCapability(provider, 'library.subscribePlaylist')) return false;
    playlistRevision++;
    const api = window.qianliAPI.toggleSubscribePlaylist;
    if (!api) {
      useUiStore.getState().showToast('当前版本暂不支持收藏歌单');
      return false;
    }
    const epoch = get().providerEpochs[provider];
    try {
      const res = await api(playlist.id, subscribe, provider);
      if (epoch !== get().providerEpochs[provider]) return false;
      if (res.ok) {
        sync[provider].playlistsVersion++;
        await get().fetchPlaylists(provider);
        if (epoch !== get().providerEpochs[provider]) return false;
        useUiStore
          .getState()
          .showToast(
            subscribe ? `已收藏歌单「${playlist.name}」` : `已取消收藏「${playlist.name}」`
          );
        return true;
      }
      if (res.error?.code === 'WRITE_UNCONFIRMED') {
        useUiStore.getState().showToast('操作结果待确认，正在刷新最新状态');
        void get().fetchPlaylists(provider);
        return false;
      }
      useUiStore
        .getState()
        .showToast(res.error?.message ?? (subscribe ? '收藏歌单失败' : '取消收藏歌单失败'));
      return false;
    } catch {
      if (epoch !== get().providerEpochs[provider]) return false;
      useUiStore.getState().showToast(subscribe ? '收藏歌单失败' : '取消收藏歌单失败');
      return false;
    }
  },

  async selectPlaylist(playlist) {
    useUiStore.getState().setActiveView('playlist', playlist.uid, () => {
      const updated = get().playlists[playlist.provider].find((item) => item.uid === playlist.uid);
      void get().selectPlaylist(updated ?? playlist);
    });
    await get().loadPlaylistTracks(playlist);
  },

  async loadPlaylistTracks(playlist, background = false) {
    loadedPlaylistUid = '';
    const revision = playlistRevision;
    const mySeq = ++playlistReqSeq;
    playlistSnapshotCount = playlist.trackCount;
    set({
      activePlaylist: playlist,
      loadingTracks: !background,
      loadingMoreTracks: false,
      activeTracks: background ? get().activeTracks : [],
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
        loadedPlaylistRevision = revision;
        loadedPlaylistUid = playlist.uid;
        playlistSnapshotCount = res.total ?? playlistSnapshotCount;
        const nextOffset = typeof res.nextOffset === 'number' ? res.nextOffset : PLAYLIST_PAGE_SIZE;
        const madeProgress = typeof res.nextOffset === 'number' ? nextOffset > 0 : true;
        playlistOffset = madeProgress ? nextOffset : 0;
        const hasMore = madeProgress && hasPlaylistPage(playlistSnapshotCount, playlistOffset, res.data.length);
        set((s) => {
          if (sync[playlist.provider].deletedPlaylistVersions.has(playlist.id)) {
            return { loadingTracks: false, activePlaylistHasMore: false };
          }
          const latestMeta = s.playlists[playlist.provider].find((p) => p.uid === playlist.uid);
          const base =
            s.activePlaylist?.uid === playlist.uid
              ? {
                  ...s.activePlaylist,
                  ...(latestMeta
                    ? {
                        name: latestMeta.name,
                        description: latestMeta.description,
                        coverUrl: latestMeta.coverUrl
                      }
                    : {})
                }
              : (latestMeta ?? playlist);
          const nextActivePlaylist =
            res.total !== undefined && res.total !== base.trackCount
              ? { ...base, trackCount: res.total }
              : base;
          return {
            activeTracks: res.data!,
            activePlaylist: nextActivePlaylist,
            activePlaylistHasMore: hasMore,
            loadingTracks: false
          };
        });
        // 首屏渲染完成后，后台静默补全剩余分页曲目（切换歌单时由 playlistReqSeq 自动中断）
        if (hasMore) {
          void get().loadAllActivePlaylistTracks();
        }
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
    const { activePlaylist, loadingTracks, loadingMoreTracks, activePlaylistHasMore } =
      get();
    if (!activePlaylist || loadingTracks || loadingMoreTracks || !activePlaylistHasMore) {
      return;
    }
    const mySeq = playlistReqSeq;
    const offset = playlistOffset;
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
        const { merged } = mergeUniqueTracks(get().activeTracks, res.data);
        playlistSnapshotCount = res.total ?? playlistSnapshotCount;
        const nextOffset = typeof res.nextOffset === 'number' ? res.nextOffset : offset + PLAYLIST_PAGE_SIZE;
        const madeProgress = nextOffset > offset;
        playlistOffset = madeProgress ? nextOffset : offset;
        const hasMore = madeProgress && hasPlaylistPage(playlistSnapshotCount, playlistOffset, res.data.length);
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
    await completePages(
      () => mySeq === playlistReqSeq, (s) => s.loadingMoreTracks, (s) => s.activePlaylistHasMore,
      () => playlistOffset, get().loadMorePlaylistTracks
    );
  },

  async loadAllCloudTracks() {
    const mySeq = cloudReqSeq;
    await completePages(
      () => mySeq === cloudReqSeq, (s) => s.loadingMoreCloud, (s) => s.cloudMeta.hasMore,
      () => cloudOffset, get().loadMoreCloudTracks
    );
  },

  async playPlaylistDirect(playlist) {
    const currentPlayback = beginListPlayback();
    const epoch = get().providerEpochs[playlist.provider];
    const current = () => currentPlayback() && epoch === get().providerEpochs[playlist.provider];
    const mySeq = directPlayReqSeq;
    try {
      let tracks: UnifiedTrack[] = [];
      let offset = 0;
      for (let page = 0; page < MAX_PLAYLIST_AUTO_PAGES; page++) {
        const res = await window.qianliAPI.getPlaylistTracks(
          playlist.provider, playlist.id, PLAYLIST_PAGE_SIZE, offset
        );
        if (!current()) return;
        if (!res.ok || !res.data) {
          useUiStore.getState().showToast(res.error?.message ?? '加载歌单失败');
          return;
        }
        const { merged } = mergeUniqueTracks(tracks, res.data);
        tracks = merged;
        const nextOffset = typeof res.nextOffset === 'number' ? res.nextOffset : offset + PLAYLIST_PAGE_SIZE;
        if (nextOffset <= offset || !hasPlaylistPage(res.total ?? playlist.trackCount, nextOffset, res.data.length)) break;
        offset = nextOffset;
        if (page + 1 === MAX_PLAYLIST_AUTO_PAGES) {
          useUiStore.getState().showToast('歌单过大，请打开歌单分段播放');
          return;
        }
      }
      if (!tracks.length) {
        useUiStore.getState().showToast('该歌单暂无可播放曲目');
        return;
      }
      const playable = tracks.filter((t) => t.playable);
      const list = playable.length ? playable : tracks;
      await usePlayerStore.getState().playTrack(list[0], list, { sourceId: playlist.id });

    } catch {
      if (mySeq === directPlayReqSeq) useUiStore.getState().showToast('播放歌单失败');
    }
  },

  async openLikedPlaylist(provider = defaultProvider) {
    const status = useAuthStore.getState().statuses[provider];
    if (!status.loggedIn || status.expired) {
      useUiStore.getState().openAuthModal(provider);
      useUiStore.getState().showToast(`请先登录${PROVIDER_META[provider].shortName}账号同步喜欢歌单`);
      return;
    }
    const { playlists } = get();
    const liked = playlists[provider].find((p) => p.isLiked);
    if (liked) {
      await get().selectPlaylist(liked);
      return;
    }
    await get().fetchPlaylists(provider);
    const refreshed = get().playlists[provider];
    const target = refreshed.find((p) => p.isLiked);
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

  async setSearchFilter(filter) {
    if (get().searchFilter === filter) return;
    await get().executeSearch(get().searchKeyword, get().searchType, filter);
  },

  setSearchType(type) {
    if (get().searchType === type || !supportsSearch(get().searchFilter, type)) return;
    searchOffset = 0;
    searchNoProgressPages = 0;
    set({ searchType: type });
    const keyword = get().searchKeyword.trim();
    if (keyword && !/https?:\/\//i.test(keyword)) {
      void get().executeSearch(keyword, type);
    }
  },

  async executeSearch(explicitKeyword, overrideType, filter = get().searchFilter) {
    const mySeq = ++searchReqSeq;
    searchMoreReqSeq++;
    searchSuggestReqSeq++;
    searchOffset = 0;
    searchNoProgressPages = 0;

    const requested = overrideType ?? get().searchType;
    const activeType = supportsSearch(filter, requested) ? requested : 'song';
    const rawKeyword = explicitKeyword ?? get().searchKeyword;
    const keyword = rawKeyword.trim();
    const ui = useUiStore.getState();
    if (ui.activeView === 'search') {
      const entry = ui.navHistory[ui.navIndex];
      if (keyword && entry.submitted && entry.submitted.keyword !== keyword) {
        ui.pushSearch();
      }
      const current = useUiStore.getState();
      current.navHistory[current.navIndex].submitted = keyword ? { keyword, type: activeType, filter } : undefined;
    }

    const changed = filter !== get().searchFilter;
    if (changed) hotSearchReqSeq++;
    activeSearchKeyword = '';
    set({
      searchKeyword: rawKeyword,
      searchType: activeType,
      searchFilter: filter,
      searchFailedProviders: [],
      ...(changed && { hotSearches: [], loadingHotSearches: false }),
      searching: Boolean(keyword),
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
    if (!keyword) return;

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
          .showToast(shareRes.error?.message ?? '无法解析该分享链接，请确认链接是否有效');
        return;
      }

      activeSearchKeyword = keyword;
      const nextHistory = pushSearchHistory(get().searchHistory, keyword);
      saveSearchHistory(nextHistory);
      set({ searchHistory: nextHistory });

      if (filter === 'all') {
        const [res, local] = await Promise.all([
          window.qianliAPI.searchTracks(keyword, 'all', SEARCH_PAGE_SIZE),
          window.qianliAPI.getLocalLibrary?.().catch(() => undefined)
        ]);
        if (mySeq !== searchReqSeq) return;
        const matches = filterPlaylistTracks(local?.ok && local.data ? local.data.tracks : get().localTracks, keyword);
        const exact = (t: UnifiedTrack) => t.title.toLowerCase() === keyword.toLowerCase();
        const tracks = matches.filter(exact);
        const online = res.ok && res.data ? res.data : [];
        const groups = ONLINE_PROVIDERS.map(p => online.filter(t => t.provider === p));
        for (let i = 0; i < Math.max(...groups.map(g => g.length)); i++) {
          for (const group of groups) if (group[i]) tracks.push(group[i]);
        }
        tracks.push(...matches.filter(t => !exact(t)));
        set({
          searchResults: tracks, searchTotal: tracks.length, searching: false,
          searchFailedProviders: res.failedProviders ?? []
        });
        if (!res.ok) useUiStore.getState().showToast(res.error?.message ?? '搜索失败');
        return;
      }
      const res = await window.qianliAPI.searchComposite(keyword, activeType, SEARCH_PAGE_SIZE, 0, filter);
      if (mySeq !== searchReqSeq) return;
      if (res.ok && res.data) {
        const tracks = res.data.tracks ?? [];
        const playlists = res.data.playlists ?? [];
        const albums = res.data.albums ?? [];
        const artists = res.data.artists ?? [];
        const pageItems =
          activeType === 'song'
            ? tracks
            : activeType === 'playlist'
              ? playlists
              : activeType === 'album'
                ? albums
                : artists;
        searchOffset = res.data.nextOffset ?? pageItems.length;
        searchNoProgressPages = 0;
        set({
          searchResults: activeType === 'song' ? tracks : [],
          searchPlaylists: activeType === 'playlist' ? playlists : [],
          searchAlbums: activeType === 'album' ? albums : [],
          searchArtists: activeType === 'artist' ? artists : [],
          searchTotal: res.data.total,
          searchHasMore: Boolean(res.data.hasMore),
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
      searchFilter,
      searching,
      loadingMoreSearch,
      searchHasMore,
      resolvedShare
    } = get();
    const keyword = (activeSearchKeyword || searchKeyword).trim();
    if (searchFilter === 'all' || !keyword || resolvedShare || searching || loadingMoreSearch || !searchHasMore) {
      return;
    }

    const offset = searchOffset;

    const mySearchSeq = searchReqSeq;
    const myMoreSeq = ++searchMoreReqSeq;
    set({ loadingMoreSearch: true });

    try {
      const res = await window.qianliAPI.searchComposite(
        keyword,
        searchType,
        SEARCH_PAGE_SIZE,
        offset,
        searchFilter
      );
      if (mySearchSeq !== searchReqSeq || myMoreSeq !== searchMoreReqSeq) return;

      if (res.ok && res.data) {
        const incomingRaw =
          searchType === 'song'
            ? (res.data.tracks ?? [])
            : searchType === 'playlist'
              ? (res.data.playlists ?? [])
              : searchType === 'album'
                ? (res.data.albums ?? [])
                : (res.data.artists ?? []);
        const nextOffset = res.data.nextOffset ?? offset + incomingRaw.length;
        if (incomingRaw.length === 0 || nextOffset <= offset) {
          set({
            searchTotal: res.data.total,
            searchHasMore: false,
            loadingMoreSearch: false
          });
          return;
        }
        searchOffset = nextOffset;

        if (searchType === 'song') {
          const { merged, addedCount } = mergeUniqueByUid(get().searchResults, res.data.tracks ?? []);
          searchNoProgressPages = addedCount > 0 ? 0 : searchNoProgressPages + 1;
          set({
            searchResults: merged,
            searchTotal: res.data.total,
            searchHasMore: Boolean(res.data.hasMore) && searchNoProgressPages < MAX_SEARCH_NO_PROGRESS_PAGES,
            loadingMoreSearch: false
          });
        } else if (searchType === 'playlist') {
          const { merged, addedCount } = mergeUniqueByUid(
            get().searchPlaylists,
            res.data.playlists ?? []
          );
          searchNoProgressPages = addedCount > 0 ? 0 : searchNoProgressPages + 1;
          set({
            searchPlaylists: merged,
            searchTotal: res.data.total,
            searchHasMore: Boolean(res.data.hasMore) && searchNoProgressPages < MAX_SEARCH_NO_PROGRESS_PAGES,
            loadingMoreSearch: false
          });
        } else if (searchType === 'album') {
          const { merged, addedCount } = mergeUniqueByUid(get().searchAlbums, res.data.albums ?? []);
          searchNoProgressPages = addedCount > 0 ? 0 : searchNoProgressPages + 1;
          set({
            searchAlbums: merged,
            searchTotal: res.data.total,
            searchHasMore: Boolean(res.data.hasMore) && searchNoProgressPages < MAX_SEARCH_NO_PROGRESS_PAGES,
            loadingMoreSearch: false
          });
        } else {
          const { merged, addedCount } = mergeUniqueByUid(get().searchArtists, res.data.artists ?? []);
          searchNoProgressPages = addedCount > 0 ? 0 : searchNoProgressPages + 1;
          set({
            searchArtists: merged,
            searchTotal: res.data.total,
            searchHasMore: Boolean(res.data.hasMore) && searchNoProgressPages < MAX_SEARCH_NO_PROGRESS_PAGES,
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
    const providers = searchProviders(get().searchFilter, 'search.hot');
    const results = await Promise.allSettled(providers.map(async id => window.qianliAPI.getHotSearches(id)));
    if (mySeq !== hotSearchReqSeq) return;
    const lists = results.flatMap(r => r.status === 'fulfilled' && r.value.ok && Array.isArray(r.value.data)
      ? [r.value.data] : []);
    const seen = new Set<string>();
    const hotSearches: HotSearchItem[] = [];
    // Alternate sources by rank. Popularity scores from different services are not comparable.
    for (let i = 0; lists.some(list => i < list.length); i++) {
      for (const list of lists) {
        const item = list[i];
        if (item && !seen.has(item.searchWord)) {
          seen.add(item.searchWord);
          hotSearches.push(item);
        }
      }
    }
    set({ ...(lists.length && { hotSearches }), loadingHotSearches: false });
  },

  async fetchSearchSuggestions(keyword) {
    const mySeq = ++searchSuggestReqSeq;
    const trimmed = keyword.trim();
    if (!trimmed || /https?:\/\//i.test(trimmed)) {
      set({ searchSuggest: null });
      return;
    }
    const filter = get().searchFilter;
    const providers = searchProviders(filter, 'search.suggest');
    const results = await Promise.allSettled(providers.map(async id => window.qianliAPI.getSearchSuggestions(trimmed, id)));
    if (mySeq !== searchSuggestReqSeq) return;
    const lists = results.flatMap(r => r.status === 'fulfilled' && r.value.ok && r.value.data ? [r.value.data] : []);
    if (filter !== 'all' || !lists.length) {
      set({ searchSuggest: lists[0] ?? null });
      return;
    }
    const keywords = new Set(lists.flatMap(list => [
      ...list.songs.slice(0, 3).map(song => [song.name, song.artist].filter(Boolean).join(' ')),
      ...list.keywords.slice(0, 2)
    ]));
    set({ searchSuggest: { keywords: [...keywords], songs: [], artists: [], albums: [], playlists: [] } });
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

  async openArtist(artistId, provider = defaultProvider) {
    const id = artistId.trim();
    if (!isOnlineProviderId(provider) || !canOpenDetail(provider, 'artist', id)) return;
    const key = provider + ':' + id;
    const mySeq = ++artistReqSeq;
    useUiStore.getState().setActiveView('artist', key, () => void get().openArtist(id, provider));
    set((s) => ({
      activeArtist: s.activeArtist && detailKey(s.activeArtist.artist) === key ? s.activeArtist : null,
      loadingArtist: true
    }));
    try {
      const res = await window.qianliAPI.getArtistDetail(id, provider);
      if (mySeq !== artistReqSeq) return;
      if (res.ok && res.data) {
        set({ activeArtist: { ...res.data, artist: { ...res.data.artist, provider } }, loadingArtist: false });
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

  async openAlbum(albumId, provider = defaultProvider) {
    const id = albumId.trim();
    if (!isOnlineProviderId(provider) || !canOpenDetail(provider, 'album', id)) return;
    const key = provider + ':' + id;
    const mySeq = ++albumReqSeq;
    useUiStore.getState().setActiveView('album', key, () => void get().openAlbum(id, provider));
    set((s) => ({
      activeAlbum: s.activeAlbum && detailKey(s.activeAlbum.album) === key ? s.activeAlbum : null,
      loadingAlbum: true
    }));
    try {
      const res = await window.qianliAPI.getAlbumDetail(id, provider);
      if (mySeq !== albumReqSeq) return;
      if (res.ok && res.data) {
        const data = res.data;
        const known = data.trackNotice ? get().searchResults.filter(t => t.provider === provider && t.albumId === id) : [];
        const tracks = mergeUniqueByUid(data.tracks ?? [], known).merged;
        set({ activeAlbum: { ...data, tracks, album: { ...data.album, provider } }, loadingAlbum: false });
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

  async fetchToplists(force = false, provider = get().toplistProvider) {
    if (!hasProviderCapability(provider, 'discover.toplist')) return;
    const state = get();
    const isMirrorTarget = provider === state.toplistProvider;
    const existing = state.toplistsByProvider[provider].length
      ? state.toplistsByProvider[provider]
      : isMirrorTarget
        ? state.toplists
        : [];
    const isLoading = state.loadingToplistsByProvider[provider] || (isMirrorTarget && state.loadingToplists);
    if (!force && (existing.length > 0 || isLoading)) return;
    const mySeq = ++toplistsReqSeqByProvider[provider];
    set((s) => ({
      toplistsByProvider: { ...s.toplistsByProvider, [provider]: existing },
      loadingToplistsByProvider: { ...s.loadingToplistsByProvider, [provider]: true },
      ...(s.toplistProvider === provider ? { toplists: existing, loadingToplists: true } : {})
    }));
    try {
      const res = await window.qianliAPI.getToplists(provider);
      if (mySeq !== toplistsReqSeqByProvider[provider]) return;
      if (res.ok && Array.isArray(res.data)) {
        const list = res.data;
        set((s) => ({
          toplistsByProvider: { ...s.toplistsByProvider, [provider]: list },
          loadingToplistsByProvider: { ...s.loadingToplistsByProvider, [provider]: false },
          ...(s.toplistProvider === provider ? { toplists: list, loadingToplists: false } : {})
        }));
      } else {
        set((s) => ({
          loadingToplistsByProvider: { ...s.loadingToplistsByProvider, [provider]: false },
          ...(s.toplistProvider === provider ? { loadingToplists: false } : {})
        }));
        useUiStore.getState().showToast(res.error?.message ?? '加载排行榜失败');
      }
    } catch {
      if (mySeq !== toplistsReqSeqByProvider[provider]) return;
      set((s) => ({
        loadingToplistsByProvider: { ...s.loadingToplistsByProvider, [provider]: false },
        ...(s.toplistProvider === provider ? { loadingToplists: false } : {})
      }));
      useUiStore.getState().showToast('加载排行榜失败');
    }
  },

  async fetchPersonalFm(append = false, provider = get().fmProvider) {
    if (!hasProviderCapability(provider, 'discover.personalFm')) return;
    const fmLabel = provider === 'qq' ? '私人雷达' : '私人 FM';
    if (append && fmAppendPromiseByProvider[provider]) {
      return fmAppendPromiseByProvider[provider]!;
    }
    const mySeq = ++fmReqSeqByProvider[provider];
    if (!append) {
      fmAppendSeqByProvider[provider] = 0;
      fmAppendPromiseByProvider[provider] = null;
      trashedFmIdsByProvider[provider].clear();
    }
    const initialState = get();
    const initialList = initialState.fmTracksByProvider[provider].length
      ? initialState.fmTracksByProvider[provider]
      : provider === initialState.fmProvider
        ? initialState.fmTracks
        : [];
    if (!append || initialList.length === 0) {
      set((s) => ({
        loadingFmByProvider: { ...s.loadingFmByProvider, [provider]: true },
        ...(s.fmProvider === provider ? { loadingFm: true } : {})
      }));
    }
    const task = (async () => {
      try {
        const res = await window.qianliAPI.getPersonalFm(provider);
        if (mySeq !== fmReqSeqByProvider[provider]) return;
        if (res.ok && Array.isArray(res.data)) {
          const trashed = trashedFmIdsByProvider[provider];
          const incoming = append
            ? res.data.filter((track) => !trashed.has(track.id))
            : res.data;
          const latest = get();
          const previous = latest.fmTracksByProvider[provider].length
            ? latest.fmTracksByProvider[provider]
            : provider === latest.fmProvider
              ? latest.fmTracks
              : [];
          let nextFm = append ? mergeUniqueTracks(previous, incoming).merged : incoming;
          if (!append && previous.length) {
            nextFm = nextBatch(previous, incoming, 1);
            const player = usePlayerStore.getState();
            const current = player.queue[player.currentIndex]?.uid;
            // FM 卡片会优先定位正在播放的歌曲，换批时别让它重新占据首位。
            if (current && nextFm.length > 1) nextFm = nextFm.filter((t) => t.uid !== current);
            if (nextFm[0]?.uid === previous[0]?.uid && nextFm.length === 1) {
              useUiStore.getState().showToast(`暂无更多${fmLabel}推荐`);
            }
          }
          set((s) => ({
            fmTracksByProvider: { ...s.fmTracksByProvider, [provider]: nextFm },
            loadingFmByProvider: { ...s.loadingFmByProvider, [provider]: false },
            ...(s.fmProvider === provider ? { fmTracks: nextFm, loadingFm: false } : {})
          }));
          const playerState = usePlayerStore.getState();
          const activeFmQueueProvider = playerState.fmQueueProvider ?? 'netease';
          if (append && incoming.length > 0 && playerState.isFmQueue && activeFmQueueProvider === provider) {
            playerState.appendFmTracks(incoming);
          }
        } else {
          set((s) => ({
            loadingFmByProvider: { ...s.loadingFmByProvider, [provider]: false },
            ...(s.fmProvider === provider ? { loadingFm: false } : {})
          }));
          if (!append && res.error?.code !== 'AUTH_REQUIRED') {
            useUiStore.getState().showToast(res.error?.message ?? `加载${fmLabel}失败`);
          }
        }
      } catch {
        if (mySeq !== fmReqSeqByProvider[provider]) return;
        set((s) => ({
          loadingFmByProvider: { ...s.loadingFmByProvider, [provider]: false },
          ...(s.fmProvider === provider ? { loadingFm: false } : {})
        }));
        if (!append) {
          useUiStore.getState().showToast(`加载${fmLabel}失败`);
        }
      } finally {
        if (append && fmAppendSeqByProvider[provider] === mySeq) {
          fmAppendSeqByProvider[provider] = 0;
          fmAppendPromiseByProvider[provider] = null;
        }
      }
    })();

    if (append) {
      fmAppendSeqByProvider[provider] = mySeq;
      fmAppendPromiseByProvider[provider] = task;
    }
    return task;
  },

  async trashFmTrack(trackId, provider = get().fmProvider) {
    if (!hasProviderCapability(provider, 'discover.personalFm')) return;
    const epoch = get().providerEpochs[provider];
    trashedFmIdsByProvider[provider].add(trackId);
    pruneSetToLimit(trashedFmIdsByProvider[provider], MAX_SYNC_OVERLAY_ENTRIES);
    const stateNow = get();
    const prevTracks = stateNow.fmTracksByProvider[provider].length
      ? stateNow.fmTracksByProvider[provider]
      : provider === stateNow.fmProvider
        ? stateNow.fmTracks
        : [];
    const trashedTrack = prevTracks.find((t) => t.id === trackId) ?? null;
    const remaining = prevTracks.filter((t) => t.id !== trackId);
    set((s) => ({
      fmTracksByProvider: { ...s.fmTracksByProvider, [provider]: remaining },
      ...(s.fmProvider === provider ? { fmTracks: remaining } : {})
    }));

    const player = usePlayerStore.getState();
    const currentTrack = player.currentIndex >= 0 ? player.queue[player.currentIndex] : null;
    const activeFmProvider = player.fmQueueProvider ?? 'netease';
    const matchesFmProvider = player.isFmQueue && activeFmProvider === provider;
    const trashedUid = trashedTrack?.uid ?? (currentTrack?.id === trackId && currentTrack.provider === provider ? currentTrack.uid : null);
    const isPlayingTrashedFm = Boolean(
      matchesFmProvider &&
        currentTrack &&
        (currentTrack.provider === provider && currentTrack.id === trackId || (trashedUid && currentTrack.uid === trashedUid))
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
    } else if (matchesFmProvider && trashedUid) {
      usePlayerStore.getState().removeFromQueue(trashedUid, { preserveFmQueue: true });
    }

    const current = capturePlayback();
    try {
      const res = await window.qianliAPI.trashPersonalFm(trackId, provider);
      if (!res.ok) {
        useUiStore.getState().showToast(res.error?.message ?? '操作失败');
      }
    } catch {
      useUiStore.getState().showToast('操作失败');
    }

    if (epoch !== get().providerEpochs[provider]) return;
    const latestPlayer = usePlayerStore.getState();
    const stillMatchesFmProvider =
      latestPlayer.isFmQueue && (latestPlayer.fmQueueProvider ?? 'netease') === provider;
    const bucketTracks = get().fmTracksByProvider[provider] ?? [];
    const remainingPlayable =
      stillMatchesFmProvider && latestPlayer.currentIndex >= 0
        ? Math.max(0, latestPlayer.queue.length - 1 - latestPlayer.currentIndex)
        : bucketTracks.length;

    if (
      needPlayAfterReplenish ||
      bucketTracks.length <= 2 ||
      (stillMatchesFmProvider && remainingPlayable <= 2)
    ) {
      const replenishTask = get().fetchPersonalFm(true, provider);
      if (needPlayAfterReplenish) {
        await replenishTask;
        if (epoch !== get().providerEpochs[provider] || !current()) return;
        const afterPlayer = usePlayerStore.getState();
        if (
          afterPlayer.isFmQueue &&
          (afterPlayer.fmQueueProvider ?? 'netease') === provider &&
          !afterPlayer.isPlaying &&
          !afterPlayer.isLoadingStream
        ) {
          const latestBucket = get().fmTracksByProvider[provider] ?? [];
          const targetTrack =
            afterPlayer.queue[expectedQueueLenBeforeFetch] ??
            afterPlayer.queue[0] ??
            latestBucket[0] ??
            null;
          if (targetTrack) {
            const targetQueue = afterPlayer.queue.length > 0 ? afterPlayer.queue : latestBucket;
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
    if (reset) cloudOffset = 0;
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
        cloudOffset = res.data.nextOffset ?? res.data.tracks.length;
        set({
          cloudTracks: mergeUniqueTracks([], res.data.tracks).merged,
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
    const offset = cloudOffset;
    set({ loadingMoreCloud: true });
    try {
      const res = await window.qianliAPI.getUserCloud(CLOUD_PAGE_SIZE, offset);
      if (mySeq !== cloudReqSeq) return;
      if (res.ok && res.data) {
        const next = res.data.nextOffset ?? offset + res.data.tracks.length;
        if (next <= offset && res.data.hasMore) {
          set({ loadingMoreCloud: false });
          useUiStore.getState().showToast('云盘分页未返回数据，请稍后重试');
          return;
        }
        cloudOffset = next;
        const { merged } = mergeUniqueTracks(cloudTracks, res.data.tracks);
        set({
          cloudTracks: merged,
          cloudMeta: {
            count: res.data.count,
            sizeBytes: res.data.sizeBytes,
            maxSizeBytes: res.data.maxSizeBytes,
            hasMore: res.data.hasMore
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

  async fetchRecentPlayed(provider) {
    if (provider && !hasProviderCapability(provider, 'discover.recentPlayed')) {
      const merged = mergeRecentTrackEntries(loadLocalRecentTracks(), get().recentTracks);
      set({ recentTracks: merged, loadingRecent: false });
      return;
    }
    const mySeq = ++recentReqSeq;
    const localEntries = loadLocalRecentTracks();
    const { statuses } = useAuthStore.getState();
    const providers = getProvidersWithCapability('discover.recentPlayed').filter(
      id => (!provider || id === provider) && statuses[id]?.loggedIn && !statuses[id].expired
    );
    const ownerKey = JSON.stringify(providers.map(id => [id, statuses[id].accountId, get().providerEpochs[id]]));
    const sameOwner = ownerKey === lastRecentOwnerKey;
    lastRecentOwnerKey = ownerKey;
    const baseEntries = sameOwner
      ? mergeRecentTrackEntries(localEntries, get().recentTracks)
      : localEntries;

    if (!providers.length) {
      set({
        recentTracks: baseEntries,
        loadingRecent: false
      });
      return;
    }

    set({
      recentTracks: baseEntries,
      loadingRecent: true
    });
    const results = await Promise.allSettled(
      providers.map(async id => window.qianliAPI.getRecentPlayed(MAX_RECENT_TRACKS, id))
    );
    if (mySeq !== recentReqSeq) return;
    const entries = results.flatMap(result =>
      result.status === 'fulfilled' && result.value.ok && Array.isArray(result.value.data)
        ? [result.value.data] : []
    );
    set({
      ...(entries.length && { recentTracks: mergeRecentTrackEntries(loadLocalRecentTracks(), entries.flat()) }),
      loadingRecent: false
    });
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
          offlineFolders: res.data.offlineFolders ?? [],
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
          offlineFolders: res.data.offlineFolders ?? [],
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
          offlineFolders: res.data.offlineFolders ?? [],
          localTracks: res.data.tracks,
          loadingLocal: false
        });
        usePlayerStore.setState({ missingLocalUid: undefined });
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
          offlineFolders: res.data.offlineFolders ?? [],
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

// 主动联网校验和 IPC 推送都经过同一个过期转换，离线不清空本地视图。
useAuthStore.subscribe((state, prev) => {
  for (const id of ONLINE_PROVIDERS) {
    const status = state.statuses[id];
    if (status?.expired && !status.offline && !prev.statuses[id]?.expired) {
      useLibraryStore.getState().clearPrivateLibrary(id);
    }
  }
});


// Only the bounded navigation history retains these snapshots. Keep immutable
// result arrays by reference and discard stale responses on restoration.
function capturePage(entry: NavigationEntry) {
  const { getState, setState } = useLibraryStore;
  const s = getState();
  const epoch = s.accountEpoch;
  const expires = Date.now() + HISTORY_CACHE_MS;
  const sameAccount = (provider: OnlineProviderId | 'local') =>
    provider === 'local' || s.providerEpochs[provider] === getState().providerEpochs[provider];
  if (entry.view === 'search') {
    const { searchResults, searchPlaylists, searchArtists, searchFailedProviders,
      searchAlbums, searchTotal, searchHasMore, resolvedShare, searching } = s;
    const searchKeyword = entry.submitted?.keyword ?? s.searchKeyword;
    const searchType = entry.submitted?.type ?? s.searchType;
    const searchFilter = entry.submitted?.filter ?? s.searchFilter;
    const committed = activeSearchKeyword;
    const capturedOffset = searchOffset;
    const capturedNoProgress = searchNoProgressPages;
    entry.snapshot = () => {
      searchReqSeq++;
      searchMoreReqSeq++;
      searchSuggestReqSeq++;
      activeSearchKeyword = committed;
      searchOffset = capturedOffset;
      searchNoProgressPages = capturedNoProgress;
      if (searching || (searchFilter === 'all' ? epoch !== getState().accountEpoch : !sameAccount(searchFilter))) {
        void getState().executeSearch(searchKeyword, searchType, searchFilter);
      } else {
        const changed = searchFilter !== getState().searchFilter;
        if (changed) hotSearchReqSeq++;
        setState({ searchKeyword, searchType, searchResults, searchPlaylists, searchArtists,
          searchFailedProviders, searchFilter, ...(changed && { hotSearches: [], loadingHotSearches: false }),
          searchAlbums, searchTotal, searchHasMore, resolvedShare, searching: false,
          loadingMoreSearch: false, searchSuggest: null });
      }
      return true;
    };
  } else if (entry.view === 'playlist') {
    entry.snapshot = undefined;
    const { activePlaylist, activeTracks, activePlaylistHasMore } = s;
    if (!activePlaylist || activePlaylist.uid !== entry.key || loadedPlaylistUid !== entry.key ||
        s.loadingTracks || activePlaylistHasMore || loadedPlaylistRevision !== playlistRevision) return;
    const revision = playlistRevision;
    const offset = playlistOffset;
    const count = playlistSnapshotCount;
    entry.snapshot = () => {
      if (!sameAccount(activePlaylist.provider) || revision !== playlistRevision) return false;
      playlistReqSeq++;
      playlistOffset = offset;
      playlistSnapshotCount = count;
      loadedPlaylistUid = activePlaylist.uid;
      loadedPlaylistRevision = revision;
      setState({ activePlaylist, activeTracks, activePlaylistHasMore: false,
        loadingTracks: false, loadingMoreTracks: false });
      if (Date.now() >= expires) void getState().loadPlaylistTracks(activePlaylist, true);
      return true;
    };
  } else if (entry.view === 'artist') {
    const { activeArtist } = s;
    entry.snapshot = () => {
      if (!activeArtist || !sameAccount(activeArtist.artist.provider) || detailKey(activeArtist.artist) !== entry.key) return false;
      artistReqSeq++;
      setState({ activeArtist, loadingArtist: false });
      return Date.now() < expires;
    };
  } else if (entry.view === 'album') {
    const { activeAlbum } = s;
    entry.snapshot = () => {
      if (!activeAlbum || !sameAccount(activeAlbum.album.provider) || detailKey(activeAlbum.album) !== entry.key) return false;
      albumReqSeq++;
      setState({ activeAlbum, loadingAlbum: false });
      return Date.now() < expires;
    };
  }
}

useUiStore.subscribe((next, prev) => {
  const leaving = prev.navHistory[prev.navIndex];
  if (leaving && leaving !== next.navHistory[next.navIndex] && next.navHistory.includes(leaving)) {
    capturePage(leaving);
  }
});
