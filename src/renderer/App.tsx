import { useCallback, useEffect, useState } from 'react';
import { AuthModal } from '@renderer/components/AuthModal';
import { FloatingDock } from '@renderer/components/FloatingDock';
import { ImmersiveLyrics } from '@renderer/components/ImmersiveLyrics';
import { PlaylistView } from '@renderer/components/PlaylistView';
import { QueueDrawer } from '@renderer/components/QueueDrawer';
import { SearchView } from '@renderer/components/SearchView';
import { Sidebar } from '@renderer/components/Sidebar';
import { TitleBar } from '@renderer/components/TitleBar';
import { ExpiredAuthBanner, ToastBanner } from '@renderer/components/ToastBanner';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

export function App() {
  const theme = useUiStore((s) => s.theme);
  const activeView = useUiStore((s) => s.activeView);
  const ambientColors = useUiStore((s) => s.ambientColors);
  const setActiveView = useUiStore((s) => s.setActiveView);

  const [searchFocusSeq, setSearchFocusSeq] = useState(0);

  const openSearchAndFocus = useCallback(() => {
    setActiveView('search');
    setSearchFocusSeq((n) => n + 1);
  }, [setActiveView]);

  // 同步 HTML 根节点主题属性
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // 启动初始化：播放器状态恢复、双平台账号校验与歌单同步
  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      await Promise.all([
        usePlayerStore.getState().init(),
        useAuthStore.getState().refreshAll()
      ]);
      if (!active) return;

      const { statuses } = useAuthStore.getState();
      const { fetchPlaylists } = useLibraryStore.getState();
      if (statuses.netease.loggedIn && !statuses.netease.expired) {
        void fetchPlaylists('netease');
      }
      if (statuses.qishui.loggedIn && !statuses.qishui.expired) {
        void fetchPlaylists('qishui');
      }
    };

    void bootstrap();
    return () => {
      active = false;
    };
  }, []);

  // 订阅主进程媒体快捷键与授权状态推送
  useEffect(() => {
    const offMedia = window.qianliAPI.onMediaAction((action) => {
      const player = usePlayerStore.getState();
      if (action === 'play-pause') player.togglePlay();
      else if (action === 'next') void player.nextTrack();
      else if (action === 'prev') void player.prevTrack();
    });

    const offAuth = window.qianliAPI.onAuthUpdated((status) => {
      useAuthStore.getState().updateStatus(status);
      if (status.loggedIn && !status.expired) {
        void useLibraryStore.getState().fetchPlaylists(status.provider);
      }
    });

    return () => {
      offMedia();
      offAuth();
    };
  }, []);

  // 全局快捷键：Ctrl+K 聚焦聚合搜索，Escape 关闭浮层
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearchAndFocus();
        return;
      }

      if (e.key === 'Escape') {
        const ui = useUiStore.getState();
        if (ui.authModalProvider) {
          ui.closeAuthModal();
        } else if (ui.queueOpen) {
          ui.setQueueOpen(false);
        } else if (ui.lyricsOpen) {
          ui.setLyricsOpen(false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openSearchAndFocus]);

  return (
    <div
      className="relative w-full h-full overflow-hidden flex flex-col"
      style={{
        background: 'var(--win-bg)',
        color: 'var(--text-primary)'
      }}
    >
      {/* 封面氛围微光层 */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="ambient-orb-a absolute -top-[22%] left-[12%] w-[520px] h-[520px] rounded-full blur-[130px] transition-colors duration-1000"
          style={{
            background: ambientColors[0],
            opacity: 'var(--orb-opacity)'
          }}
        />
        <div
          className="ambient-orb-b absolute -bottom-[26%] right-[4%] w-[560px] h-[560px] rounded-full blur-[140px] transition-colors duration-1000"
          style={{
            background: ambientColors[1],
            opacity: 'var(--orb-opacity)'
          }}
        />
        <div className="acrylic-noise absolute inset-0" />
      </div>

      {/* 顶部极简标题栏 */}
      <TitleBar />

      {/* 单平台登录过期非阻塞横幅 */}
      <ExpiredAuthBanner />

      {/* 主双栏工作区 */}
      <div className="flex-1 min-h-0 flex relative z-10">
        <Sidebar onOpenSearch={openSearchAndFocus} />
        <main className="flex-1 min-w-0 h-full overflow-hidden relative">
          {activeView === 'search' ? (
            <SearchView focusSeq={searchFocusSeq} />
          ) : (
            <PlaylistView />
          )}
        </main>
      </div>

      {/* 悬浮播控条、混排队列抽屉、全屏沉浸歌词、登录弹窗与非阻塞 Toast */}
      <FloatingDock />
      <QueueDrawer />
      <ImmersiveLyrics />
      <AuthModal />
      <ToastBanner />
    </div>
  );
}
