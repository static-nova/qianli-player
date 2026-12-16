import { detectShareTarget } from '@shared/share-url';
import type {
  AuthStatus,
  LyricLine,
  ProviderId,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import { ProviderError, type MusicProvider, type RawStreamResult } from './provider.interface';
import type { NeteaseProvider } from './netease/netease-provider';
import type { QishuiProvider } from './qishui/qishui-provider';

export class ProviderRegistry {
  private readonly map: Record<ProviderId, MusicProvider>;

  constructor(
    public readonly netease: NeteaseProvider,
    public readonly qishui: QishuiProvider
  ) {
    this.map = { netease, qishui };
  }

  get(id: ProviderId): MusicProvider {
    return this.map[id];
  }

  async getAllAuthStatus(): Promise<Record<ProviderId, AuthStatus>> {
    const [netease, qishui] = await Promise.all([
      this.netease.getAuthStatus(),
      this.qishui.getAuthStatus()
    ]);
    return { netease, qishui };
  }

  async search(keyword: string, scope: ProviderId | 'all', limit = 25): Promise<UnifiedTrack[]> {
    const q = keyword.trim();
    if (!q) return [];
    if (scope !== 'all') {
      return this.get(scope).searchTracks(q, limit);
    }

    const [neRes, qsRes] = await Promise.allSettled([
      this.netease.searchTracks(q, Math.ceil(limit / 2)),
      this.qishui.searchTracks(q, Math.ceil(limit / 2))
    ]);

    const neTracks = neRes.status === 'fulfilled' ? neRes.value : [];
    const qsTracks = qsRes.status === 'fulfilled' ? qsRes.value : [];

    // 交错混排，兼顾双平台结果可见性
    const merged: UnifiedTrack[] = [];
    const maxLen = Math.max(neTracks.length, qsTracks.length);
    for (let i = 0; i < maxLen; i++) {
      if (neTracks[i]) merged.push(neTracks[i]);
      if (qsTracks[i]) merged.push(qsTracks[i]);
    }
    return merged.slice(0, limit);
  }

  async resolveShareUrl(input: string): Promise<ShareResolveResult> {
    const target = detectShareTarget(input);
    if (!target) {
      throw new ProviderError('INVALID_SHARE_URL', '未识别到有效的网易云或汽水音乐分享链接');
    }
    const provider = this.get(target.provider);
    return provider.resolveShare(target.kind, target.id ?? target.url);
  }

  getUserPlaylists(provider: ProviderId): Promise<UnifiedPlaylist[]> {
    return this.get(provider).getUserPlaylists();
  }

  getPlaylistTracks(provider: ProviderId, playlistId: string, limit?: number, offset?: number): Promise<UnifiedTrack[]> {
    return this.get(provider).getPlaylistTracks(playlistId, limit, offset);
  }

  resolveRawStream(provider: ProviderId, trackId: string): Promise<RawStreamResult> {
    return this.get(provider).resolveRawStream(trackId);
  }

  getLyrics(provider: ProviderId, trackId: string): Promise<LyricLine[]> {
    return this.get(provider).getLyrics(trackId);
  }
}
