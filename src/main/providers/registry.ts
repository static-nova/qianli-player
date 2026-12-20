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
import type { NeteaseProvider } from './netease/netease-provider';

export class ProviderRegistry {
  private readonly map: Map<OnlineProviderId, MusicProvider>;

  constructor(public readonly netease: NeteaseProvider) {
    this.map = new Map<OnlineProviderId, MusicProvider>([['netease', netease]]);
  }

  get(id: OnlineProviderId): MusicProvider {
    const provider = this.map.get(id);
    if (!provider) {
      throw new ProviderError('UNKNOWN_ERROR', `不支持的音乐平台：${String(id)}`);
    }
    return provider;
  }

  async getAllAuthStatus(): Promise<Record<OnlineProviderId, AuthStatus>> {
    const netease = await this.netease.getAuthStatus();
    return { netease };
  }

  async search(keyword: string, scope: OnlineProviderId | 'all', limit = 25): Promise<UnifiedTrack[]> {
    const q = keyword.trim();
    if (!q) return [];
    const provider = scope === 'all' ? this.netease : this.get(scope);
    return provider.searchTracks(q, limit);
  }

  searchComposite(
    keyword: string,
    type: SearchType,
    limit = 30,
    offset = 0
  ): Promise<SearchPageResult> {
    return this.netease.searchComposite(keyword, type, limit, offset);
  }

  getSearchSuggestions(keyword: string): Promise<SearchSuggestResult> {
    return this.netease.getSearchSuggestions(keyword);
  }

  getHotSearches(): Promise<HotSearchItem[]> {
    return this.netease.getHotSearches();
  }

  async resolveShareUrl(input: string): Promise<ShareResolveResult> {
    const target = detectShareTarget(input);
    if (!target) {
      throw new ProviderError('INVALID_SHARE_URL', '未识别到有效的网易云音乐分享链接');
    }
    const provider = this.get(target.provider);
    return provider.resolveShare(target.kind, target.id ?? target.url);
  }

  getUserPlaylists(provider: OnlineProviderId): Promise<UnifiedPlaylist[]> {
    return this.get(provider).getUserPlaylists();
  }

  getPlaylistTracks(provider: OnlineProviderId, playlistId: string, limit?: number, offset?: number, reportTotal?: (total: number) => void): Promise<UnifiedTrack[]> {
    return this.get(provider).getPlaylistTracks(playlistId, limit, offset, reportTotal);
  }

  getLikedTrackIds(provider: OnlineProviderId): Promise<string[]> {
    return this.get(provider).getLikedTrackIds();
  }

  toggleLikeTrack(provider: OnlineProviderId, trackId: string, liked: boolean): Promise<boolean> {
    return this.get(provider).toggleLikeTrack(trackId, liked);
  }

  addTrackToPlaylist(provider: OnlineProviderId, playlistId: string, trackId: string): Promise<boolean> {
    return this.get(provider).addTrackToPlaylist(playlistId, trackId);
  }

  createPlaylist(name: string, privacy = false): Promise<UnifiedPlaylist> {
    return this.netease.createPlaylist(name, privacy);
  }

  renamePlaylist(playlistId: string, name: string): Promise<boolean> {
    return this.netease.renamePlaylist(playlistId, name);
  }

  deletePlaylist(playlistId: string): Promise<boolean> {
    return this.netease.deletePlaylist(playlistId);
  }

  removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<boolean> {
    return this.netease.removeTrackFromPlaylist(playlistId, trackId);
  }

  toggleSubscribePlaylist(playlistId: string, subscribe: boolean): Promise<boolean> {
    return this.netease.toggleSubscribePlaylist(playlistId, subscribe);
  }

  resolveRawStream(provider: OnlineProviderId, trackId: string, quality?: AudioQuality): Promise<RawStreamResult> {
    return this.get(provider).resolveRawStream(trackId, quality);
  }

  getLyrics(provider: OnlineProviderId, trackId: string): Promise<LyricLine[]> {
    return this.get(provider).getLyrics(trackId);
  }

  getHomeDiscover(): Promise<HomeDiscoverData> {
    return this.netease.getHomeDiscover();
  }

  getArtistDetail(artistId: string): Promise<ArtistDetailData> {
    return this.netease.getArtistDetail(artistId);
  }

  getAlbumDetail(albumId: string): Promise<AlbumDetailData> {
    return this.netease.getAlbumDetail(albumId);
  }

  getToplists(): Promise<ToplistItem[]> {
    return this.netease.getToplists();
  }

  getPersonalFm(): Promise<UnifiedTrack[]> {
    return this.netease.getPersonalFm();
  }

  trashPersonalFm(trackId: string): Promise<boolean> {
    return this.netease.trashPersonalFm(trackId);
  }

  getUserCloud(limit?: number, offset?: number): Promise<CloudTracksPage> {
    return this.netease.getUserCloud(limit, offset);
  }

  getRecentPlayed(limit?: number): Promise<RecentTrackEntry[]> {
    return this.netease.getRecentPlayed(limit);
  }

  scrobbleTrack(trackId: string, sourceId: string, timeSec: number): Promise<boolean> {
    return this.netease.scrobbleTrack(trackId, sourceId, timeSec);
  }
}
