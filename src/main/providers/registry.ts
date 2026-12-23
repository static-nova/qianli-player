import { detectShareTarget } from '@shared/share-url';
import type {
  AlbumDetailData,
  ArtistDetailData,
  AudioQuality,
  AuthStatus,
  CloudTracksPage,
  HomeDiscoverData,
  HotSearchItem,
  LyricLine,
  OnlineProviderId,
  RecentTrackEntry,
  SearchPageResult,
  SearchSuggestResult,
  SearchType,
  ShareResolveResult,
  ToplistItem,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import { ProviderError, type MusicProvider, type RawStreamResult } from './provider.interface';
import { createProviderRecord } from '@shared/providers';

// 旧版扩展接口在未指定平台时沿用网易云。
export const DEFAULT_PROVIDER: OnlineProviderId = 'netease';

type Operation = Exclude<keyof MusicProvider, 'id' | 'capabilities'>;

function requireMethod<K extends Operation>(provider: MusicProvider, method: K, supported: boolean) {
  const fn = provider[method];
  if (!supported || typeof fn !== 'function') {
    throw new ProviderError('UNSUPPORTED_CAPABILITY', '该平台暂不支持此功能', provider.id);
  }
  return fn.bind(provider) as NonNullable<MusicProvider[K]>;
}

export class ProviderRegistry {
  private readonly map: Map<OnlineProviderId, MusicProvider>;

  constructor(providers: MusicProvider | MusicProvider[]) {
    const entries = Array.isArray(providers) ? providers : [providers];
    this.map = new Map(entries.map(provider => [provider.id, provider]));
  }

  get(id: OnlineProviderId): MusicProvider {
    const provider = this.map.get(id);
    if (!provider) {
      throw new ProviderError('UNKNOWN_ERROR', `不支持的音乐平台：${String(id)}`);
    }
    return provider;
  }

  async getAllAuthStatus(): Promise<Record<OnlineProviderId, AuthStatus>> {
    const statuses = createProviderRecord<AuthStatus>(provider => ({ provider, loggedIn: false, offline: true }));
    await Promise.all(Array.from(this.map.values(), async provider => {
      try {
        statuses[provider.id] = await provider.getAuthStatus();
      } catch (err) {
        if (err instanceof ProviderError && err.code === 'AUTH_EXPIRED') {
          statuses[provider.id] = { provider: provider.id, loggedIn: false, expired: true };
        }
      }
    }));
    return statuses;
  }

  async search(
    keyword: string,
    scope: OnlineProviderId | 'all',
    limit = 25,
    reportFailure?: (provider: OnlineProviderId, error: unknown) => void
  ): Promise<UnifiedTrack[]> {
    const q = keyword.trim();
    if (!q) return [];
    if (scope !== 'all') {
      const p = this.get(scope);
      return requireMethod(p, 'searchTracks', p.capabilities.search.track)(q, limit);
    }
    const providers = Array.from(this.map.values()).filter(p => p.capabilities.search.track);
    const results = await Promise.allSettled(providers.map(async p => {
      try {
        return await p.searchTracks(q, limit);
      } catch (error) {
        // 及时处理登录失效，避免等待其他平台期间误清用户重新登录的会话。
        reportFailure?.(p.id, error);
        throw error;
      }
    }));
    return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  }

  async searchComposite(keyword: string, type: SearchType, limit = 30, offset = 0, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<SearchPageResult> {
    const p = this.get(provider);
    return requireMethod(p, 'searchComposite', p.capabilities.search[type === 'song' ? 'track' : type])(keyword, type, limit, offset);
  }

  async getSearchSuggestions(keyword: string, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<SearchSuggestResult> {
    const p = this.get(provider);
    return requireMethod(p, 'getSearchSuggestions', p.capabilities.search.suggest)(keyword);
  }

  async getHotSearches(provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<HotSearchItem[]> {
    const p = this.get(provider);
    return requireMethod(p, 'getHotSearches', p.capabilities.search.hot)();
  }

  async resolveShareUrl(input: string): Promise<ShareResolveResult> {
    const target = detectShareTarget(input);
    if (!target) {
      throw new ProviderError('INVALID_SHARE_URL', '未识别到有效的音乐分享链接');
    }
    const provider = this.get(target.provider);
    return requireMethod(provider, 'resolveShare', provider.capabilities.discover.shareUrl)(target.kind, target.id ?? target.url);
  }

  async getUserPlaylists(provider: OnlineProviderId): Promise<UnifiedPlaylist[]> {
    const p = this.get(provider);
    return requireMethod(p, 'getUserPlaylists', p.capabilities.library.userPlaylists)();
  }

  async getPlaylistTracks(provider: OnlineProviderId, playlistId: string, limit?: number, offset?: number, reportTotal?: (total: number, nextOffset?: number) => void): Promise<UnifiedTrack[]> {
    const p = this.get(provider);
    return requireMethod(
      p,
      'getPlaylistTracks',
      p.capabilities.search.playlist || p.capabilities.library.userPlaylists || p.capabilities.discover.toplist
    )(playlistId, limit, offset, reportTotal);
  }

  async getLikedTrackIds(provider: OnlineProviderId): Promise<string[]> {
    const p = this.get(provider);
    return requireMethod(p, 'getLikedTrackIds', p.capabilities.library.likedList)();
  }

  async toggleLikeTrack(provider: OnlineProviderId, trackId: string, liked: boolean): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'toggleLikeTrack', p.capabilities.library.toggleLike)(trackId, liked);
  }

  async addTrackToPlaylist(provider: OnlineProviderId, playlistId: string, trackId: string): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'addTrackToPlaylist', p.capabilities.library.addToPlaylist)(playlistId, trackId);
  }

  async createPlaylist(name: string, privacy = false, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<UnifiedPlaylist> {
    const p = this.get(provider);
    return requireMethod(p, 'createPlaylist', p.capabilities.library.playlistCrud)(name, privacy);
  }

  async renamePlaylist(playlistId: string, name: string, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'renamePlaylist', p.capabilities.library.playlistCrud)(playlistId, name);
  }

  async deletePlaylist(playlistId: string, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'deletePlaylist', p.capabilities.library.playlistCrud)(playlistId);
  }

  async removeTrackFromPlaylist(playlistId: string, trackId: string, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'removeTrackFromPlaylist', p.capabilities.library.removeFromPlaylist)(playlistId, trackId);
  }

  async toggleSubscribePlaylist(playlistId: string, subscribe: boolean, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'toggleSubscribePlaylist', p.capabilities.library.subscribePlaylist)(playlistId, subscribe);
  }

  async resolveRawStream(provider: OnlineProviderId, trackId: string, quality?: AudioQuality, signal?: AbortSignal): Promise<RawStreamResult> {
    const p = this.get(provider);
    return requireMethod(p, 'resolveRawStream', p.capabilities.playback.stream)(trackId, quality, signal);
  }

  async getLyrics(provider: OnlineProviderId, trackId: string): Promise<LyricLine[]> {
    const p = this.get(provider);
    if (!p.capabilities.lyrics.lrc) return [];
    return p.getLyrics(trackId);
  }

  async getHomeDiscover(provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<HomeDiscoverData> {
    const p = this.get(provider);
    return requireMethod(p, 'getHomeDiscover', p.capabilities.discover.home)();
  }

  async getArtistDetail(artistId: string, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<ArtistDetailData> {
    const p = this.get(provider);
    return requireMethod(p, 'getArtistDetail', p.capabilities.discover.artistDetail)(artistId);
  }

  async getAlbumDetail(albumId: string, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<AlbumDetailData> {
    const p = this.get(provider);
    return requireMethod(p, 'getAlbumDetail', p.capabilities.discover.albumDetail)(albumId);
  }

  async getToplists(provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<ToplistItem[]> {
    const p = this.get(provider);
    return requireMethod(p, 'getToplists', p.capabilities.discover.toplist)();
  }

  async getPersonalFm(provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<UnifiedTrack[]> {
    const p = this.get(provider);
    return requireMethod(p, 'getPersonalFm', p.capabilities.discover.personalFm)();
  }

  async trashPersonalFm(trackId: string, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'trashPersonalFm', p.capabilities.discover.personalFm)(trackId);
  }

  async getUserCloud(limit?: number, offset?: number, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<CloudTracksPage> {
    const p = this.get(provider);
    return requireMethod(p, 'getUserCloud', p.capabilities.discover.cloudDisk)(limit, offset);
  }

  async getRecentPlayed(limit?: number, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<RecentTrackEntry[]> {
    const p = this.get(provider);
    return requireMethod(p, 'getRecentPlayed', p.capabilities.discover.recentPlayed)(limit);
  }

  async scrobbleTrack(trackId: string, sourceId: string, timeSec: number, provider: OnlineProviderId = DEFAULT_PROVIDER): Promise<boolean> {
    const p = this.get(provider);
    return requireMethod(p, 'scrobbleTrack', p.capabilities.discover.scrobble)(trackId, sourceId, timeSec);
  }
}
