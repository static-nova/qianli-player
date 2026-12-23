import { getProviderDescriptor, hasProviderCapability, isOnlineProviderId } from '@shared/providers';
import type { OnlineProviderId } from '@shared/types';
import { useAuthStore } from './auth-store';
import { useLibraryStore } from './library-store';
import { usePlayerStore } from './player-store';
import { useUiStore } from './ui-store';

export interface SwitchActiveProviderOptions {
  silent?: boolean;
  explicit?: boolean;
}

/**
 * 协调平台分区切换：同步 UI、音质镜像、内容分桶、导航栈与当前视图数据。
 * 刻意放在独立模块中，避免 ui-store / library-store / player-store 之间形成循环依赖。
 */
export function switchActiveProvider(
  nextProvider: OnlineProviderId,
  options: SwitchActiveProviderOptions = {}
): void {
  const ui = useUiStore.getState();
  const prevProvider = ui.activeProvider;
  const changed = prevProvider !== nextProvider;

  ui.setActiveProvider(nextProvider, options.explicit ?? true);

  const lib = useLibraryStore.getState();
  lib.syncActiveProvider(nextProvider);
  usePlayerStore.getState().syncActiveProviderQuality(nextProvider);

  useUiStore.getState().pruneNavForProviderSwitch(nextProvider, {
    activePlaylistProvider:
      lib.activePlaylist?.provider && isOnlineProviderId(lib.activePlaylist.provider)
        ? lib.activePlaylist.provider
        : null,
    activeArtistProvider:
      lib.activeArtist?.artist.provider && isOnlineProviderId(lib.activeArtist.artist.provider)
        ? lib.activeArtist.artist.provider
        : null,
    activeAlbumProvider:
      lib.activeAlbum?.album.provider && isOnlineProviderId(lib.activeAlbum.album.provider)
        ? lib.activeAlbum.album.provider
        : null
  });

  const activeView = useUiStore.getState().activeView;
  const latestLib = useLibraryStore.getState();
  const status = useAuthStore.getState().statuses[nextProvider];
  const canReadCloud = Boolean(status?.loggedIn && !status.expired);

  if (activeView === 'home' || activeView === 'daily') {
    if (hasProviderCapability(nextProvider, 'discover.home')) {
      void latestLib.fetchHomeDiscover(false, nextProvider);
    }
    if (activeView === 'home' && hasProviderCapability(nextProvider, 'discover.toplist')) {
      void latestLib.fetchToplists(false, nextProvider);
    }
  } else if (activeView === 'toplist') {
    if (hasProviderCapability(nextProvider, 'discover.toplist')) {
      void latestLib.fetchToplists(false, nextProvider);
    }
  } else if (activeView === 'fm') {
    if (
      hasProviderCapability(nextProvider, 'discover.personalFm') &&
      latestLib.fmTracksByProvider[nextProvider].length === 0 &&
      (nextProvider === 'qq' || canReadCloud)
    ) {
      void latestLib.fetchPersonalFm(false, nextProvider);
    }
  } else if (activeView === 'recent') {
    void latestLib.fetchRecentPlayed(nextProvider);
  } else if (activeView === 'search') {
    void latestLib.fetchHotSearches(true);
    if (latestLib.searchKeyword.trim()) {
      void latestLib.executeSearch(latestLib.searchKeyword, latestLib.searchType, nextProvider);
    }
  }

  if (changed && !options.silent) {
    ui.showToast(`已切换至 ${getProviderDescriptor(nextProvider).name} 分区`);
  }
}
