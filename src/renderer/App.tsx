import { ONLINE_PROVIDERS, hasProviderCapability, isOnlineProviderId } from '@shared/providers';
import { NavigationPage } from '@renderer/components/NavigationPage';
import { closeOverlay, installNavigation } from '@renderer/utils/navigation';
import { prefersReducedMotion, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { addTransitionType, startTransition, useCallback, useEffect, useState } from 'react';
import { DISPLAY_TEXT_LIMITS, truncateDisplayText } from '@shared/display-text';
import { findActiveLyricIndex } from '@shared/lyrics';
import type { DesktopLyricsPayload } from '@shared/types';
import { AlbumView } from '@renderer/components/AlbumView';
import { ArtistView } from '@renderer/components/ArtistView';
import { AuthModal } from '@renderer/components/AuthModal';
import { CloudView } from '@renderer/components/CloudView';
import { DailyView } from '@renderer/components/DailyView';
import { FloatingDock } from '@renderer/components/FloatingDock';
import { FmView } from '@renderer/components/FmView';
import { HomeView } from '@renderer/components/HomeView';
import { ImmersiveLyrics } from '@renderer/components/ImmersiveLyrics';
import { LocalMusicView } from '@renderer/components/LocalMusicView';
import { PlaylistView } from '@renderer/components/PlaylistView';
import { QueueDrawer } from '@renderer/components/QueueDrawer';
import { RecentView } from '@renderer/components/RecentView';
import { SearchView } from '@renderer/components/SearchView';
import { SettingsModal } from '@renderer/components/SettingsModal';
import { Sidebar } from '@renderer/components/Sidebar';
import { TitleBar } from '@renderer/components/TitleBar';
import { ExpiredAuthBanner, ToastBanner } from '@renderer/components/ToastBanner';
import { ToplistView } from '@renderer/components/ToplistView';
import {
  closeTrackContextMenu,
  TrackContextMenu,
  useTrackContextMenuStore
} from '@renderer/components/TrackContextMenu';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { installClickFeedback } from '@renderer/utils/click-feedback';
import { resolveAppShortcutAction } from '@renderer/utils/keyboard-shortcuts';

const navigationClasses = {
  default: 'none',
  'nav-lateral': 'glaze-nav-lateral',
  'nav-forward': 'glaze-nav-forward',
  'nav-back': 'glaze-nav-back'
};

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
      ? (s.likedIds[currentTrack.provider] ?? []).includes(currentTrack.id)
      : false
  );
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);

  const openSearchAndFocus = useCallback(() => {
    setActiveView('search');
    setSearchFocusSeq((n) => n + 1);
  }, [setActiveView]);

  // 全局委托式非阻塞点击高光反馈
  useEffect(() => {
    return installClickFeedback(document);
  }, []);

  // 启动初始化：播放器状态恢复、账号校验与歌单同步
  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      try {
        await Promise.allSettled([
          usePlayerStore.getState().init(),
          useAuthStore.getState().refreshAll()
        ]);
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
        library.syncActiveProvider(initialProvider);
        const { fetchPlaylists, fetchLikedIds, fetchHomeDiscover, fetchToplists } = library;
        void fetchHomeDiscover(true, initialProvider);
        void fetchToplists(false, initialProvider);
        for (const provider of ONLINE_PROVIDERS) {
          if (!statuses[provider]?.loggedIn || statuses[provider].expired) continue;
          if (hasProviderCapability(provider, 'library.userPlaylists')) void fetchPlaylists(provider);
          if (hasProviderCapability(provider, 'library.likedList')) void fetchLikedIds(provider);
        }
      } catch {
        // 忽略启动阶段非致命异常，确保首屏仍可交互
      }
    };

    void bootstrap();
    return () => {
      active = false;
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
          for (const provider of ONLINE_PROVIDERS) {
            if (!statuses[provider]?.loggedIn || statuses[provider].expired) continue;
            if (hasProviderCapability(provider, 'library.userPlaylists')) void fetchPlaylists(provider);
            if (hasProviderCapability(provider, 'library.likedList')) void fetchLikedIds(provider);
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

  // 只为系统提示及原生备用菜单同步所需字段，截断展示副本避免整条更新被丢弃。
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

      if (!snap.payload.isPlaying) {
        return;
      }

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

  // 应用内快捷键：Ctrl/Meta+K 聚焦搜索、Escape 关闭浮层、Space/方向键/M/L 播控与歌词切换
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
      {/* 封面氛围微光层（展开沉浸歌词时立即暂停并隐藏，收起时延迟淡入避免与退场动画争抢 GPU） */}
      {ambientGlow && (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{
            opacity: lyricsOpen ? 0 : 1,
            transition: lyricsOpen
              ? 'opacity 180ms ease-out'
              : 'opacity 420ms cubic-bezier(0.32, 0.72, 0, 1) 140ms'
          }}
          aria-hidden="true"
        >
          <div
            className="ambient-orb-a absolute -top-[22%] left-[12%] w-[520px] h-[520px] rounded-full blur-[130px] transition-colors duration-1000"
            style={{
              background: ambientColors[0],
              opacity: 'var(--orb-opacity)',
              animationPlayState: lyricsOpen ? 'paused' : 'running'
            }}
          />
          <div
            className="ambient-orb-b absolute -bottom-[26%] right-[4%] w-[560px] h-[560px] rounded-full blur-[140px] transition-colors duration-1000"
            style={{
              background: ambientColors[1],
              opacity: 'var(--orb-opacity)',
              animationPlayState: lyricsOpen ? 'paused' : 'running'
            }}
          />
          <div className="acrylic-noise absolute inset-0" />
        </div>
      )}

      {/* 无边框全高双栏工作区：保持稳定原生合成层，避免全屏缩放触发 Acrylic 重栅格化掉帧 */}
      <div className="flex-1 min-h-0 flex relative z-10">
        <Sidebar onOpenSearch={openSearchAndFocus} />

        <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
          {/* 右上角悬浮胶囊窗控与顶部拖拽热区 */}
          <TitleBar />

          {/* 单平台登录过期非阻塞横幅（避让右上角胶囊） */}
          <ExpiredAuthBanner />

          <main className="flex-1 min-h-0 overflow-hidden relative">
            <ViewTransition default="none" enter={navigationClasses} exit={navigationClasses}
              key={
                ['home', 'daily', 'fm', 'toplist', 'recent'].includes(activeView)
                  ? JSON.stringify([activeView, activeProvider, entry.key, entry.submitted?.keyword])
                  : JSON.stringify([activeView, entry.key, entry.submitted?.keyword])
              }
            >
              <NavigationPage entry={entry}>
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
              </NavigationPage>
            </ViewTransition>
          </main>

          {/* 悬浮播控栏随右侧内容区居中 */}
          <FloatingDock />
        </div>
      </div>

      {/* 队列抽屉、全屏沉浸歌词、设置弹窗、登录弹窗、右键菜单与非阻塞 Toast */}
      <QueueDrawer />
      <ImmersiveLyrics />
      <SettingsModal />
      <AuthModal />
      <TrackContextMenu />
      <ToastBanner />
    </div>
  );
}
