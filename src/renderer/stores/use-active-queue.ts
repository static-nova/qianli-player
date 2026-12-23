import { useMemo } from 'react';
import { ONLINE_PROVIDERS } from '@shared/providers';
import { useAuthStore } from './auth-store';
import { useLibraryStore } from './library-store';
import { usePlayerStore } from './player-store';
import { filterQueueByProvider, resolveActiveQueueProvider } from './queue-logic';
import { useUiStore } from './ui-store';


export function useActiveQueue() {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const searchFilter = useLibraryStore((s) => s.searchFilter);
  const activeView = useUiStore((s) => s.activeView);
  const uiActiveProvider = useUiStore((s) => s.activeProvider);
  const statuses = useAuthStore((s) => s.statuses);

  const currentTrack = currentIndex >= 0 ? queue[currentIndex] ?? null : null;

  const activeProvider = useMemo(() => {
    const loggedInProviders = ONLINE_PROVIDERS.filter((p) => statuses[p].loggedIn);
    return resolveActiveQueueProvider({
      activeProvider: uiActiveProvider,
      currentTrack,
      activePlaylistProvider: activePlaylist?.provider ?? null,
      activeView,
      searchFilter,
      loggedInProviders,
      queue
    });
  }, [
    uiActiveProvider,
    currentTrack,
    activePlaylist?.provider,
    activeView,
    searchFilter,
    statuses,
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
