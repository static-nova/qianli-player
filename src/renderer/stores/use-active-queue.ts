import { useMemo } from 'react';
import type { OnlineProviderId } from '@shared/types';
import { useAuthStore } from './auth-store';
import { useLibraryStore } from './library-store';
import { usePlayerStore } from './player-store';
import { filterQueueByProvider, resolveActiveQueueProvider } from './queue-logic';
import { useUiStore } from './ui-store';

const ONLINE_PROVIDERS: OnlineProviderId[] = ['netease'];

export function useActiveQueue() {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const searchFilter = useLibraryStore((s) => s.searchFilter);
  const activeView = useUiStore((s) => s.activeView);
  const statuses = useAuthStore((s) => s.statuses);

  const currentTrack = currentIndex >= 0 ? queue[currentIndex] ?? null : null;

  const activeProvider = useMemo(() => {
    const loggedInProviders = ONLINE_PROVIDERS.filter((p) => statuses[p].loggedIn);
    return resolveActiveQueueProvider({
      currentTrack,
      activePlaylistProvider: activePlaylist?.provider ?? null,
      activeView,
      searchFilter,
      loggedInProviders,
      queue
    });
  }, [
    currentTrack,
    activePlaylist?.provider,
    activeView,
    searchFilter,
    statuses.netease.loggedIn,
    queue
  ]);

  const items = useMemo(
    () => filterQueueByProvider(queue, activeProvider),
    [queue, activeProvider]
  );

  return {
    activeProvider,
    items,
    currentTrack,
    currentIndex
  };
}
