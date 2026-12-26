import { ONLINE_PROVIDERS, hasProviderCapability, isOnlineProviderId } from '@shared/providers';
import { NavigationPage } from '@renderer/components/NavigationPage';
import { closeOverlay, installNavigation } from '@renderer/utils/navigation';
import { prefersReducedMotion, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { addTransitionType, lazy, startTransition, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { DISPLAY_TEXT_LIMITS, truncateDisplayText } from '@shared/display-text';
import { findActiveLyricIndex } from '@shared/lyrics';
import type { DesktopLyricsPayload } from '@shared/types';
import { FloatingDock } from '@renderer/components/FloatingDock';
import { HomeView } from '@renderer/components/HomeView';
import { Sidebar } from '@renderer/components/Sidebar';
import { TitleBar } from '@renderer/components/TitleBar';
import { ExpiredAuthBanner, ToastBanner } from '@renderer/components/ToastBanner';
import {
  closeTrackContextMenu,
  useTrackContextMenuStore
} from '@renderer/components/TrackContextMenu';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { installClickFeedback } from '@renderer/utils/click-feedback';
import { resolveAppShortcutAction } from '@renderer/utils/keyboard-shortcuts';

// 二级视图与重型浮层按需懒加载，显著压缩首屏 JS 解析与内存开销
const AlbumView = lazy(() => import('@renderer/components/AlbumView').then((m) => ({ default: m.AlbumView })));
const ArtistView = lazy(() => import('@renderer/components/ArtistView').then((m) => ({ default: m.ArtistView })));
const CloudView = lazy(() => import('@renderer/components/CloudView').then((m) => ({ default: m.CloudView })));
const DailyView = lazy(() => import('@renderer/components/DailyView').then((m) => ({ default: m.DailyView })));
const FmView = lazy(() => import('@renderer/components/FmView').then((m) => ({ default: m.FmView })));
const LocalMusicView = lazy(() => import('@renderer/components/LocalMusicView').then((m) => ({ default: m.LocalMusicView })));
const PlaylistView = lazy(() => import('@renderer/components/PlaylistView').then((m) => ({ default: m.PlaylistView })));
const RecentView = lazy(() => import('@renderer/components/RecentView').then((m) => ({ default: m.RecentView })));
const SearchView = lazy(() => import('@renderer/components/SearchView').then((m) => ({ default: m.SearchView })));
const ToplistView = lazy(() => import('@renderer/components/ToplistView').then((m) => ({ default: m.ToplistView })));

const LazyImmersiveLyrics = lazy(() => import('@renderer/components/ImmersiveLyrics').then((m) => ({ default: m.ImmersiveLyrics })));
const LazySettingsModal = lazy(() => import('@renderer/components/SettingsModal').then((m) => ({ default: m.SettingsModal })));
const LazyAuthModal = lazy(() => import('@renderer/components/AuthModal').then((m) => ({ default: m.AuthModal })));
const LazyQueueDrawer = lazy(() => import('@renderer/components/QueueDrawer').then((m) => ({ default: m.QueueDrawer })));
const LazyTrackContextMenu = lazy(() => import('@renderer/components/TrackContextMenu').then((m) => ({ default: m.TrackContextMenu })));

const navigationClasses = {
  default: 'none',
  'nav-lateral': 'glaze-nav-lateral',
  'nav-forward': 'glaze-nav-forward',
  'nav-back': 'glaze-nav-back'
};

/** 仅在首次打开后挂载懒加载浮层，同时保留关闭退场动画（usePresence），零额外 useEffect 首帧延迟。 */
function DeferredOverlay({ active, children }: { active: boolean; children: React.ReactNode }) {
  const everOpenedRef = useRef(false);
  if (active) everOpenedRef.current = true;
  if (!everOpenedRef.current) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}

function DeferredOverlays() {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const authOpen = useUiStore((s) => Boolean(s.authModalProvider));
  const menuOpen = useTrackContextMenuStore((s) => Boolean(s.menu));
  return (
    <>
      <DeferredOverlay active={queueOpen}><LazyQueueDrawer /></DeferredOverlay>
      <DeferredOverlay active={lyricsOpen}><LazyImmersiveLyrics /></DeferredOverlay>
      <DeferredOverlay active={settingsOpen}><LazySettingsModal /></DeferredOverlay>
      <DeferredOverlay active={authOpen}><LazyAuthModal /></DeferredOverlay>
      <DeferredOverlay active={menuOpen}><LazyTrackContextMenu /></DeferredOverlay>
    </>
  );
}

export function App() {
  useEffect(installNavigation, []);
  const ambientGlow = useUiStore((s) => s.settings.ambientGlow);
  const desktopLyricsEnabled = useUiStore((s) => s.settings.desktopLyricsEnabled);
  const currentEntry = useUiStore((s) => s.navHistory[s.navIndex]);
  const provider = useUiStore((s) => s.activeProvider);
  const navSeq = useUiStore((s) => s.navSeq);
  const direction = useUiStore((s) => s.navTransitionType);
  const [displayedRoute, setDisplayedRoute] = useState({ entry: currentEntry, provider, navSeq });
  useEffect(() => {
    if (displayedRoute.entry === currentEntry && displayedRoute.provider === provider && displayedRoute.navSeq === navSeq) return;
    const next = { entry: currentEntry, provider, navSeq };
    if (prefersReducedMotion() || typeof document.startViewTransition !== 'function') {
      setDisplayedRoute(next);
      return;
    }
    startTransition(() => {
      addTransitionType(displayedRoute.navSeq === navSeq ? 'nav-lateral' : direction);
      setDisplayedRoute(next);
    });
  }, [currentEntry, provider, navSeq, direction, displayedRoute]);
  const { entry, provider: activeProvider } = displayedRoute;
  const activeView = entry.view;
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const ambientColors = useUiStore((s) => s.ambientColors);
  const windowFocused = useUiStore((s) => s.windowFocused);
  const windowTransition = useUiStore((s) => s.windowTransition);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const currentTrack = usePlayerStore((s) =>
    s.currentIndex >= 0 ? (s.queue[s.currentIndex] ?? null) : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isCurrentLiked = useLibraryStore((s) =>
    currentTrack && isOnlineProviderId(currentTrack.provider)
      ? s.likedIdSets[currentTrack.provider].has(currentTrack.id)
      : false
  );
  const wasLyricsOpen = useRef(false);
  useEffect(() => {
    if (wasLyricsOpen.current && !lyricsOpen &&
        (document.activeElement === document.body || document.activeElement?.closest('.am-lyrics-overlay'))) {
      document.querySelector<HTMLButtonElement>('[title="展开沉浸歌词页"]')?.focus({preventScroll:true});
    }
    wasLyricsOpen.current = lyricsOpen;
  }, [lyricsOpen]);

  const [searchFocusSeq, setSearchFocusSeq] = useState(0);

  const openSearchAndFocus = useCallback(() => {
    setActiveView('search');
    const lib = useLibraryStore.getState();
    if (lib.searchKeyword.trim() && !lib.searching && !lib.searchTotal && !lib.resolvedShare) {
      void lib.executeSearch(lib.searchKeyword);
    }
    setSearchFocusSeq((n) => n + 1);
  }, [setActiveView]);

  // 全局委托式非阻塞点击高光反馈
  useEffect(() => {
    return installClickFeedback(document);
  }, []);

  // 启动并行初始化：首页公开内容与鉴权探测不再串行阻塞
  useEffect(() => {
    let active = true;
    const preloadTimer = window.setTimeout(() => {
      if (!active) return;
      void import('@renderer/components/SearchView');
      void import('@renderer/components/SettingsModal');
      void import('@renderer/components/PlaylistView');
      void import('@renderer/components/QueueDrawer');
      void import('@renderer/components/AuthModal');
      void import('@renderer/components/ImmersiveLyrics');
    }, 350);

    const bootstrap = async () => {
      try {
        const uiInitial = useUiStore.getState();
        const libraryInitial = useLibraryStore.getState();
        const initialDefaultProvider = uiInitial.activeProvider;
        libraryInitial.syncActiveProvider(initialDefaultProvider);

        const homePromise = libraryInitial.fetchHomeDiscover(true, initialDefaultProvider);
        const toplistPromise = libraryInitial.fetchToplists(false, initialDefaultProvider);
        const authPromise = useAuthStore.getState().refreshAll();
        const playerPromise = usePlayerStore.getState().init();

        await Promise.allSettled([playerPromise, authPromise]);
        if (!active) return;

        const { statuses } = useAuthStore.getState();
        const uiState = useUiStore.getState();
        let initialProvider = uiState.activeProvider;
        if (
          !uiState.hasExplicitActiveProvider &&
          statuses.qq.loggedIn &&
          !statuses.netease.loggedIn
        ) {
          initialProvider = 'qq';
          uiState.setActiveProvider('qq', false);
        }
        usePlayerStore.getState().syncActiveProviderQuality(initialProvider);
        const library = useLibraryStore.getState();
        if (initialProvider !== initialDefaultProvider) {
          library.syncActiveProvider(initialProvider);
          void library.fetchHomeDiscover(true, initialProvider);
          void library.fetchToplists(false, initialProvider);
        }
        for (const p of ONLINE_PROVIDERS) {
          if (!statuses[p]?.loggedIn || statuses[p].expired) continue;
          if (hasProviderCapability(p, 'library.userPlaylists')) void library.fetchPlaylists(p);
          if (hasProviderCapability(p, 'library.likedList')) void library.fetchLikedIds(p);
        }
        void Promise.allSettled([homePromise, toplistPromise]);
      } catch {
        // 忽略启动阶段非致命异常，确保首屏仍可交互
      }
    };

    void bootstrap();
    return () => {
      active = false;
      window.clearTimeout(preloadTimer);
    };
  }, []);

  // 网络恢复自动重检授权与同步歌单，关闭前同步刷盘播放器状态
  useEffect(() => {
    const onOnline = () => {
      void (async () => {
        try {
          await useAuthStore.getState().refreshAll();
          const { statuses } = useAuthStore.getState();
          const { fetchPlaylists, fetchLikedIds, fetchHomeDiscover } = useLibraryStore.getState();
          for (const p of ONLINE_PROVIDERS) {
            if (!statuses[p]?.loggedIn || statuses[p].expired) continue;
            if (hasProviderCapability(p, 'library.userPlaylists')) void fetchPlaylists(p);
            if (hasProviderCapability(p, 'library.likedList')) void fetchLikedIds(p);
          }
          void fetchHomeDiscover(true, useUiStore.getState().activeProvider);
        } catch {
          // 忽略弱网恢复重试异常
        }
      })();
    };

    const onBeforeUnload = () => {
      usePlayerStore.getState().flushPersist();
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  const title = currentTrack?.title.trim();
  const artist = currentTrack?.artists.join(' / ') ?? '';
  useEffect(() => {
    window.qianliAPI.updateTrayPlaybackState?.(
      title
        ? {
            title: truncateDisplayText(title, DISPLAY_TEXT_LIMITS.trayTitle),
            artist: truncateDisplayText(artist, DISPLAY_TEXT_LIMITS.trayArtist),
            isPlaying,
            isLiked: isCurrentLiked,
            canLike: !!currentTrack && hasProviderCapability(currentTrack.provider, 'library.toggleLike')
          }
        : null
    );
  }, [title, artist, isPlaying, isCurrentLiked, currentTrack]);

  useEffect(() => {
    const offMedia = window.qianliAPI.onMediaAction((action) => {
      const player = usePlayerStore.getState();
      if (action === 'play-pause') player.togglePlay();
      else if (action === 'next') {
        void player.nextTrack();
      } else if (action === 'prev') {
        void player.prevTrack();
      } else if (action === 'toggle-like') {
        const current = player.currentIndex >= 0 ? player.queue[player.currentIndex] : null;
        if (current && hasProviderCapability(current.provider, 'library.toggleLike')) {
          void useLibraryStore.getState().toggleLikeTrack(current);
        }
      }
    });

    const offMediaSeek = window.qianliAPI.onMediaSeek?.((timeMs) => {
      usePlayerStore.getState().seek(timeMs);
    });

    const offAuth = window.qianliAPI.onAuthUpdated((status) => {
      const auth = useAuthStore.getState();
      if (!auth.canAcceptStatus(status)) return;
      if (status.expired && auth.statuses[status.provider].expired) return;
      const library = useLibraryStore.getState();
      if (status.loggedIn && !status.expired) {
        library.clearPrivateLibrary(status.provider);
        auth.updateStatus(status);
        if (hasProviderCapability(status.provider, 'library.userPlaylists')) void library.fetchPlaylists(status.provider);
        if (hasProviderCapability(status.provider, 'library.likedList')) void library.fetchLikedIds(status.provider);
      } else if (!status.loggedIn && !status.offline && !status.expired) {
        library.clearPrivateLibrary(status.provider);
        auth.updateStatus(status);
      } else {
        auth.updateStatus(status);
      }
      if (hasProviderCapability(status.provider, 'discover.home')) {
        void library.fetchHomeDiscover(true, status.provider);
      }
    });

    const offSystemTheme = window.qianliAPI.onSystemThemeUpdated?.((effectiveTheme) => {
      useUiStore.getState().applyResolvedSystemTheme(effectiveTheme);
    });

    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSettleIfTransient = (transition?: string) => {
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (
        transition === 'restore-native' ||
        transition === 'maximize' ||
        transition === 'unmaximize'
      ) {
        settleTimer = setTimeout(() => {
          settleTimer = null;
          const ui = useUiStore.getState();
          if (ui.windowTransition === transition) {
            ui.applyWindowState({
              isMaximized: ui.windowMaximized,
              isFocused: ui.windowFocused,
              isMinimized: false,
              isVisible: true,
              transition: 'idle'
            });
          }
        }, 230);
      }
    };

    const offWindowState = window.qianliAPI.onWindowStateChanged?.((snapshot) => {
      useUiStore.getState().applyWindowState(snapshot);
      scheduleSettleIfTransient(snapshot.transition);
    });

    const offDesktopLyricsSettings = window.qianliAPI.onDesktopLyricsSettingsChanged?.((patch) => {
      useUiStore.getState().syncDesktopLyricsFromMain(patch);
    });

    void window.qianliAPI
      .getWindowState?.()
      .then((snapshot) => {
        if (snapshot) {
          useUiStore.getState().applyWindowState(snapshot);
        }
      })
      .catch(() => {});

    return () => {
      offMedia();
      offMediaSeek?.();
      offAuth();
      offSystemTheme?.();
      offWindowState?.();
      offDesktopLyricsSettings?.();
      if (settleTimer) clearTimeout(settleTimer);
    };
  }, []);

  // 桌面悬浮歌词双向同步：仅在开启时订阅播控与歌词状态，关闭时零开销
  useEffect(() => {
    if (!desktopLyricsEnabled || !window.qianliAPI?.pushDesktopLyricsState) {
      return undefined;
    }

    const THROTTLE_MS = 150;
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastPushedAt = 0;
    let lastTrackUid = '';
    let lastLineIdx = -2;
    let lastIsPlaying = false;
    let lastLyricsRef: unknown = null;
    let lastStyleKey = '';
    let lastTimeMs = 0;

    const buildPayload = (): {
      payload: DesktopLyricsPayload;
      trackUid: string;
      lineIdx: number;
      lyricsRef: unknown;
      styleKey: string;
    } => {
      const player = usePlayerStore.getState();
      const ui = useUiStore.getState();
      const track = player.currentIndex >= 0 ? (player.queue[player.currentIndex] ?? null) : null;
      const previewBase = player.isPreviewOnly && player.previewStartMs > 0 ? player.previewStartMs : 0;
      const syncTimeMs = player.currentTimeMs + previewBase;
      const lineIdx = findActiveLyricIndex(player.lyrics, syncTimeMs);
      const activeLine = lineIdx >= 0 ? player.lyrics[lineIdx] : null;
      const nextLineObj = lineIdx >= 0 ? player.lyrics[lineIdx + 1] : player.lyrics[0];

      const payload: DesktopLyricsPayload = {
        trackTitle: truncateDisplayText(track?.title ?? '', DISPLAY_TEXT_LIMITS.desktopLyricsTitle),
        artist: truncateDisplayText(
          track ? track.artists.join(' / ') : '',
          DISPLAY_TEXT_LIMITS.desktopLyricsArtist
        ),
        isPlaying: player.isPlaying,
        currentLine: truncateDisplayText(
          activeLine?.text ?? '',
          DISPLAY_TEXT_LIMITS.desktopLyricsLine
        ),
        nextLine: truncateDisplayText(
          nextLineObj?.text ?? '',
          DISPLAY_TEXT_LIMITS.desktopLyricsLine
        ),
        ...(ui.settings.lyricShowTranslation && activeLine?.translation
          ? {
              translation: truncateDisplayText(
                activeLine.translation,
                DISPLAY_TEXT_LIMITS.desktopLyricsLine
              )
            }
          : {}),
        ...(activeLine?.words && activeLine.words.length > 0
          ? {
              words: activeLine.words
                .slice(0, DISPLAY_TEXT_LIMITS.desktopLyricsMaxWords)
                .map((w) => ({
                  ...w,
                  text: truncateDisplayText(w.text, DISPLAY_TEXT_LIMITS.desktopLyricsWordText)
                }))
            }
          : {}),
        ...(activeLine ? { lineStartMs: activeLine.timeMs } : {}),
        ...(activeLine?.endMs !== undefined ? { lineEndMs: activeLine.endMs } : {}),
        playbackRate: ui.settings.playbackRate,
        currentTimeMs: syncTimeMs,
        updatedAt: Date.now(),
        locked: ui.settings.desktopLyricsLocked,
        fontSize: ui.settings.desktopLyricsFontSize,
        opacity: ui.settings.desktopLyricsOpacity,
        theme: ui.theme
      };

      const styleKey = `${ui.theme}:${ui.settings.desktopLyricsLocked ? 1 : 0}:${ui.settings.desktopLyricsFontSize}:${ui.settings.desktopLyricsOpacity}:${ui.settings.lyricShowTranslation ? 1 : 0}`;
      return {
        payload,
        trackUid: track?.uid ?? '',
        lineIdx,
        lyricsRef: player.lyrics,
        styleKey
      };
    };

    const flushNow = () => {
      if (throttleTimer) {
        clearTimeout(throttleTimer);
        throttleTimer = null;
      }
      const snap = buildPayload();
      lastPushedAt = Date.now();
      lastTrackUid = snap.trackUid;
      lastLineIdx = snap.lineIdx;
      lastIsPlaying = snap.payload.isPlaying;
      lastLyricsRef = snap.lyricsRef;
      lastStyleKey = snap.styleKey;
      lastTimeMs = snap.payload.currentTimeMs;
      window.qianliAPI.pushDesktopLyricsState?.(snap.payload);
    };

    const scheduleSync = (forceImmediate = false) => {
      const snap = buildPayload();
      const jumped = Math.abs(snap.payload.currentTimeMs - lastTimeMs) > 400;
      const immediate =
        forceImmediate ||
        snap.trackUid !== lastTrackUid ||
        snap.lineIdx !== lastLineIdx ||
        snap.payload.isPlaying !== lastIsPlaying ||
        snap.lyricsRef !== lastLyricsRef ||
        snap.styleKey !== lastStyleKey ||
        jumped;

      if (immediate) {
        flushNow();
        return;
      }
      if (!snap.payload.isPlaying) return;

      const elapsed = Date.now() - lastPushedAt;
      if (elapsed >= THROTTLE_MS) {
        flushNow();
      } else if (!throttleTimer) {
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          flushNow();
        }, THROTTLE_MS - elapsed);
      }
    };

    flushNow();

    const unsubPlayer = usePlayerStore.subscribe(() => {
      scheduleSync(false);
    });
    const unsubUi = useUiStore.subscribe((state, prev) => {
      if (
        state.theme !== prev.theme ||
        state.settings.playbackRate !== prev.settings.playbackRate ||
        state.settings.desktopLyricsLocked !== prev.settings.desktopLyricsLocked ||
        state.settings.desktopLyricsFontSize !== prev.settings.desktopLyricsFontSize ||
        state.settings.desktopLyricsOpacity !== prev.settings.desktopLyricsOpacity ||
        state.settings.lyricShowTranslation !== prev.settings.lyricShowTranslation
      ) {
        scheduleSync(true);
      }
    });

    return () => {
      unsubPlayer();
      unsubUi();
      if (throttleTimer) {
        clearTimeout(throttleTimer);
        throttleTimer = null;
      }
    };
  }, [desktopLyricsEnabled]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const action = resolveAppShortcutAction(e);
      if (!action) return;

      if (action === 'open-search') {
        e.preventDefault();
        closeTrackContextMenu();
        openSearchAndFocus();
        return;
      }

      if (action === 'close-overlay') {
        if (useTrackContextMenuStore.getState().menu) {
          e.preventDefault();
          closeTrackContextMenu();
          return;
        }
        if (closeOverlay()) e.preventDefault();
        return;
      }

      if (action === 'toggle-play') {
        e.preventDefault();
        usePlayerStore.getState().togglePlay();
        return;
      }

      if (action === 'seek-forward' || action === 'seek-backward') {
        const player = usePlayerStore.getState();
        if (player.currentIndex < 0) return;
        e.preventDefault();
        const delta = action === 'seek-forward' ? 5000 : -5000;
        const maxMs =
          player.durationMs > 0
            ? player.durationMs
            : (player.queue[player.currentIndex]?.durationMs ?? 0);
        const rawTarget = player.currentTimeMs + delta;
        const target = maxMs > 0 ? Math.min(maxMs, Math.max(0, rawTarget)) : Math.max(0, rawTarget);
        player.seek(target);
        return;
      }

      if (action === 'volume-up' || action === 'volume-down') {
        e.preventDefault();
        const player = usePlayerStore.getState();
        const delta = action === 'volume-up' ? 0.05 : -0.05;
        const nextVol = Math.min(1, Math.max(0, Math.round((player.volume + delta) * 100) / 100));
        player.setVolume(nextVol);
        return;
      }

      if (action === 'toggle-mute') {
        e.preventDefault();
        const player = usePlayerStore.getState();
        if (player.volume > 0) {
          player.setVolume(0);
        } else {
          player.setVolume(player.lastNonZeroVolume > 0 ? player.lastNonZeroVolume : 0.72);
        }
        return;
      }

      if (action === 'toggle-lyrics') {
        const ui = useUiStore.getState();
        if (ui.settingsOpen || ui.authModalProvider) return;
        if (ui.lyricsOpen) {
          e.preventDefault();
          ui.setLyricsOpen(false);
          return;
        }
        const player = usePlayerStore.getState();
        if (player.currentIndex >= 0 && player.queue[player.currentIndex]) {
          e.preventDefault();
          ui.setLyricsOpen(true);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openSearchAndFocus]);

  return (
    <div
      data-window-transition={windowTransition}
      data-window-focused={windowFocused ? 'true' : 'false'}
      className="qianli-window-shell relative w-full h-full overflow-hidden flex flex-col"
      style={{
        background: 'var(--win-bg)',
        color: 'var(--text-primary)'
      }}
    >
      {/* 极轻静态 CSS 径向氛围底衬（零 GPU blur 滤镜、零持续帧动画） */}
      {ambientGlow && (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{
            opacity: lyricsOpen ? 0 : 1,
            transition: 'opacity 180ms ease-out',
            background: `radial-gradient(76% 62% at 16% -8%, color-mix(in srgb, ${ambientColors[0]} 5%, transparent), transparent 72%), radial-gradient(70% 58% at 88% 106%, color-mix(in srgb, ${ambientColors[1]} 4%, transparent), transparent 72%)`
          }}
          aria-hidden="true"
        />
      )}

      <div inert={lyricsOpen && Boolean(currentTrack)} className="flex-1 min-h-0 flex relative z-10">
        <Sidebar onOpenSearch={openSearchAndFocus} />

        <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
          <TitleBar />
          <ExpiredAuthBanner />

          <main className="flex-1 min-h-0 overflow-hidden relative">
            <ViewTransition
              default="none"
              enter={navigationClasses}
              exit={navigationClasses}
              key={
                ['home', 'daily', 'fm', 'toplist', 'recent'].includes(activeView)
                  ? JSON.stringify([activeView, activeProvider, entry.key, entry.submitted?.keyword])
                  : JSON.stringify([activeView, entry.key, entry.submitted?.keyword])
              }
            >
              <NavigationPage entry={entry}>
                <Suspense fallback={<div className="h-full" aria-busy="true" />}>
                  {activeView === 'home' ? (
                    <HomeView />
                  ) : activeView === 'daily' ? (
                    <DailyView />
                  ) : activeView === 'fm' ? (
                    <FmView />
                  ) : activeView === 'toplist' ? (
                    <ToplistView />
                  ) : activeView === 'cloud' ? (
                    <CloudView />
                  ) : activeView === 'recent' ? (
                    <RecentView />
                  ) : activeView === 'local' ? (
                    <LocalMusicView />
                  ) : activeView === 'artist' ? (
                    <ArtistView />
                  ) : activeView === 'album' ? (
                    <AlbumView />
                  ) : activeView === 'search' ? (
                    <SearchView focusSeq={searchFocusSeq} />
                  ) : (
                    <PlaylistView />
                  )}
                </Suspense>
              </NavigationPage>
            </ViewTransition>
          </main>

          <FloatingDock />
        </div>
      </div>

      <DeferredOverlays />
      <ToastBanner />
    </div>
  );
}
