import { useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Disc3,
  HardDrive,
  Heart,
  History,
  Home,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Trophy
} from 'lucide-react';
import type { UnifiedPlaylist } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { PlaylistEditorModal } from './PlaylistEditorModal';

interface SidebarProps {
  onOpenSearch: () => void;
}

function sortPlaylistsLikedFirst(list: UnifiedPlaylist[]): UnifiedPlaylist[] {
  return [...list].sort((a, b) => Number(Boolean(b.isLiked)) - Number(Boolean(a.isLiked)));
}

function GlazeLogoIcon() {
  return (
    <svg
      className="w-7 h-7 shrink-0 pointer-events-none"
      viewBox="0 0 120 120"
      fill="none"
      aria-hidden="true"
      style={{ filter: 'drop-shadow(0 2px 6px rgba(14, 165, 233, 0.25))' }}
    >
      <defs>
        <linearGradient id="sb-glaze-base" x1="0" y1="0" x2="120" y2="120" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#E6F4FE" />
        </linearGradient>
        <linearGradient id="sb-glaze-note" x1="36" y1="26" x2="84" y2="94" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="55%" stopColor="#0EA5E9" />
          <stop offset="100%" stopColor="#0284C7" />
        </linearGradient>
      </defs>
      <rect
        x="4"
        y="4"
        width="112"
        height="112"
        rx="28"
        fill="url(#sb-glaze-base)"
        stroke="#0F172A"
        strokeOpacity="0.08"
        strokeWidth="2"
      />
      <ellipse
        cx="48"
        cy="76"
        rx="11.5"
        ry="8.6"
        transform="rotate(-18 48 76)"
        fill="#38BDF8"
        fillOpacity="0.22"
        stroke="url(#sb-glaze-note)"
        strokeWidth="5.4"
      />
      <path
        d="M57.8 73.2V34.2C57.8 33.1 58.8 32.3 60 32.6C69.6 35.4 77.8 41 81 49.6C82.2 53.2 80.6 56.8 77.6 58.4"
        stroke="url(#sb-glaze-note)"
        strokeWidth="5.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M57.8 45C65.2 47.2 71 51 73.5 55.8"
        stroke="#7DD3FC"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Sidebar({ onOpenSearch }: SidebarProps) {
  const statuses = useAuthStore((s) => s.statuses);
  const playlists = useLibraryStore((s) => s.playlists);
  const loadingPlaylists = useLibraryStore((s) => s.loadingPlaylists);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);
  const fetchPlaylists = useLibraryStore((s) => s.fetchPlaylists);
  const openLikedPlaylist = useLibraryStore((s) => s.openLikedPlaylist);

  const activeView = useUiStore((s) => s.activeView);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);
  const navIndex = useUiStore((s) => s.navIndex);
  const navHistory = useUiStore((s) => s.navHistory);
  const goBack = useUiStore((s) => s.goBack);
  const goForward = useUiStore((s) => s.goForward);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const openAuthModal = useUiStore((s) => s.openAuthModal);

  const [brokenCoverMap, setBrokenCoverMap] = useState<Record<string, boolean>>({});
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex < navHistory.length - 1;
  const isRefreshingAny = loadingPlaylists.netease;

  const combinedPlaylists = useMemo(() => {
    return statuses.netease.loggedIn ? sortPlaylistsLikedFirst(playlists.netease) : [];
  }, [playlists.netease, statuses.netease.loggedIn]);

  const primaryUser = statuses.netease.loggedIn ? statuses.netease : null;

  const handleRefreshAll = () => {
    if (statuses.netease.loggedIn) void fetchPlaylists('netease');
  };

  const discoverItems = [
    {
      id: 'home' as const,
      label: '主页',
      icon: Home,
      active: activeView === 'home',
      onClick: () => setActiveView('home')
    },
    {
      id: 'daily' as const,
      label: '每日推荐',
      icon: CalendarDays,
      active: activeView === 'daily',
      onClick: () => setActiveView('daily')
    },
    {
      id: 'fm' as const,
      label: '私人 FM',
      icon: Radio,
      active: activeView === 'fm',
      onClick: () => setActiveView('fm')
    },
    {
      id: 'toplist' as const,
      label: '排行榜',
      icon: Trophy,
      active: activeView === 'toplist',
      onClick: () => setActiveView('toplist')
    }
  ];

  const mineItems = [
    {
      id: 'liked' as const,
      label: '我喜欢的音乐',
      icon: Heart,
      active: activeView === 'playlist' && Boolean(activePlaylist?.isLiked),
      onClick: () => void openLikedPlaylist()
    },
    {
      id: 'recent' as const,
      label: '最近播放',
      icon: History,
      active: activeView === 'recent',
      onClick: () => setActiveView('recent')
    },
    {
      id: 'cloud' as const,
      label: '音乐云盘',
      icon: Cloud,
      active: activeView === 'cloud',
      onClick: () => setActiveView('cloud')
    },
    {
      id: 'local' as const,
      label: '本地音乐',
      icon: HardDrive,
      active: activeView === 'local',
      onClick: () => setActiveView('local')
    }
  ];

  const neteaseStatus = statuses.netease;
  const neteaseHealthy = neteaseStatus.loggedIn && !neteaseStatus.expired;

  return (
    <aside
      className="sidebar-shell shrink-0 h-full flex flex-col relative z-20 overflow-hidden"
      style={{
        width: sidebarCollapsed ? 68 : 232,
        background: 'var(--sidebar-bg)',
        borderRight: '1px solid var(--divider)'
      }}
    >
      {/* 顶部品牌区与折叠/历史控制（支持拖拽窗口） */}
      <div
        className={`h-[54px] shrink-0 flex items-center app-drag ${
          sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-3.5'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 app-no-drag">
          <button
            type="button"
            onClick={sidebarCollapsed ? toggleSidebarCollapsed : () => setActiveView('home')}
            title={sidebarCollapsed ? '展开侧边栏' : '返回主页'}
            aria-label={sidebarCollapsed ? '展开侧边栏' : '返回主页'}
            className="qianli-press-icon app-no-drag rounded-xl cursor-pointer shrink-0"
          >
            <GlazeLogoIcon />
          </button>

          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setActiveView('home')}
              className="am-sidebar-label-enter qianli-press app-no-drag flex items-baseline gap-1.5 min-w-0 cursor-pointer text-left"
            >
              <span
                className="text-[14.5px] font-bold tracking-tight truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                浅璃
              </span>
              <span
                className="text-[9.5px] font-semibold tracking-[0.2em] uppercase"
                style={{ color: 'var(--text-muted)' }}
              >
                GLAZE
              </span>
            </button>
          )}
        </div>

        {!sidebarCollapsed && (
          <div className="flex items-center gap-0.5 shrink-0 app-no-drag">
            <button
              type="button"
              onClick={goBack}
              disabled={!canGoBack}
              title="后退"
              aria-label="后退"
              className="qianli-press-icon qianli-ripple app-no-drag w-6 h-6 rounded-md flex items-center justify-center acrylic-hover disabled:opacity-30 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={goForward}
              disabled={!canGoForward}
              title="前进"
              aria-label="前进"
              className="qianli-press-icon qianli-ripple app-no-drag w-6 h-6 rounded-md flex items-center justify-center acrylic-hover disabled:opacity-30 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              title="收起侧边栏"
              aria-label="收起侧边栏"
              className="qianli-press-icon qianli-ripple app-no-drag w-6 h-6 rounded-md flex items-center justify-center acrylic-hover cursor-pointer ml-0.5"
              style={{ color: 'var(--text-secondary)' }}
            >
              <PanelLeftClose className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* 收起态显式展开按钮（位于拖拽热区下方，确保点击 100% 响应） */}
      {sidebarCollapsed && (
        <div className="shrink-0 px-2 pb-1.5 flex justify-center app-no-drag">
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title="展开侧边栏"
            aria-label="展开侧边栏"
            className="qianli-press-icon qianli-ripple app-no-drag w-10 h-8 rounded-xl flex items-center justify-center acrylic-hover cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <PanelLeftOpen className="w-4 h-4 pointer-events-none" />
          </button>
        </div>
      )}

      {/* 唯一搜索入口 */}
      <div className={`shrink-0 pb-2.5 ${sidebarCollapsed ? 'px-2 flex justify-center' : 'px-3'}`}>
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={onOpenSearch}
            title="搜索曲库 / 分享链 (Ctrl+K)"
            aria-label="搜索曲库"
            className="qianli-press-icon qianli-ripple w-10 h-9 rounded-xl flex items-center justify-center cursor-pointer"
            style={{
              background: activeView === 'search' ? 'var(--surface-2)' : 'var(--surface-1)',
              border: '1px solid var(--divider)',
              color: activeView === 'search' ? 'var(--text-primary)' : 'var(--text-secondary)'
            }}
          >
            <Search className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenSearch}
            className="qianli-press qianli-ripple w-full h-8 px-3 rounded-full flex items-center justify-between cursor-pointer"
            style={{
              background: activeView === 'search' ? 'var(--nav-active-bg)' : 'var(--surface-1)',
              border: '1px solid var(--divider)',
              color: activeView === 'search' ? 'var(--text-primary)' : 'var(--text-secondary)'
            }}
          >
            <span className="flex items-center gap-2 text-[12px] truncate">
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">搜索 / 粘贴分享链</span>
            </span>
            <kbd
              className="text-[9.5px] px-1.5 py-[1px] rounded-full font-sans shrink-0"
              style={{
                background: 'var(--pill-bg)',
                color: 'var(--text-muted)'
              }}
            >
              Ctrl K
            </kbd>
          </button>
        )}
      </div>

      {/* 主导航：发现 + 我的 */}
      <nav className={`shrink-0 space-y-2 ${sidebarCollapsed ? 'px-2' : 'px-2.5'}`}>
        <div className="space-y-0.5">
          {!sidebarCollapsed && (
            <div
              className="px-2.5 pb-0.5 text-[10.5px] font-medium tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              发现
            </div>
          )}
          {discoverItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                data-active={item.active ? 'true' : 'false'}
                title={item.label}
                className={`qianli-nav-item qianli-ripple w-full h-8 rounded-xl flex items-center cursor-pointer ${
                  sidebarCollapsed ? 'justify-center px-0' : 'gap-2.5 px-3'
                }`}
              >
                <Icon
                  className="w-[15.5px] h-[15.5px] shrink-0"
                  style={{ color: item.active ? 'var(--text-primary)' : undefined }}
                />
                {!sidebarCollapsed && <span className="text-[12.5px] truncate">{item.label}</span>}
              </button>
            );
          })}
        </div>

        <div className="space-y-0.5">
          {!sidebarCollapsed ? (
            <div
              className="px-2.5 pb-0.5 text-[10.5px] font-medium tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              我的
            </div>
          ) : (
            <div className="mx-1.5 my-1 h-px" style={{ background: 'var(--divider)' }} />
          )}
          {mineItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                data-active={item.active ? 'true' : 'false'}
                title={item.label}
                className={`qianli-nav-item qianli-ripple w-full h-8 rounded-xl flex items-center cursor-pointer ${
                  sidebarCollapsed ? 'justify-center px-0' : 'gap-2.5 px-3'
                }`}
              >
                <Icon
                  className="w-[15.5px] h-[15.5px] shrink-0"
                  style={{ color: item.active ? 'var(--text-primary)' : undefined }}
                />
                {!sidebarCollapsed && <span className="text-[12.5px] truncate">{item.label}</span>}
              </button>
            );
          })}
        </div>
      </nav>

      {/* 分割线 */}
      <div
        className="mx-3.5 my-2.5 h-px shrink-0"
        style={{ background: 'var(--divider)' }}
      />

      {/* 我的歌单头部（展开态） */}
      {!sidebarCollapsed && (
        <div className="px-3.5 pb-1.5 flex items-center justify-between shrink-0">
          <span
            className="text-[11px] font-medium tracking-wide"
            style={{ color: 'var(--text-muted)' }}
          >
            我的歌单
          </span>
          {statuses.netease.loggedIn && (
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setCreateModalOpen(true)}
                title="新建歌单"
                aria-label="新建歌单"
                className="qianli-press-icon qianli-ripple w-5 h-5 rounded-md flex items-center justify-center acrylic-hover cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRefreshAll}
                disabled={isRefreshingAny}
                title="刷新网易云歌单"
                className="qianli-press-icon qianli-ripple w-5 h-5 rounded-md flex items-center justify-center acrylic-hover disabled:opacity-50 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                {isRefreshingAny ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <RefreshCw className="w-3 h-3" />
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {/* 歌单封面列表 */}
      <div
        className={`flex-1 min-h-0 overflow-y-auto thin-scroll pb-3 space-y-0.5 ${
          sidebarCollapsed ? 'px-2' : 'px-2.5'
        }`}
      >
        {combinedPlaylists.length === 0 ? (
          !sidebarCollapsed ? (
            <div className="px-1.5 py-2 space-y-1.5">
              {!statuses.netease.loggedIn ? (
                <button
                  type="button"
                  onClick={() => openAuthModal('netease')}
                  className="qianli-press qianli-ripple w-full px-2.5 py-2 rounded-xl flex items-center gap-2 text-left text-[11.5px] acrylic-hover cursor-pointer"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)',
                    color: 'var(--text-secondary)'
                  }}
                >
                  <span
                    className="w-5 h-5 rounded-md inline-flex items-center justify-center text-[10px] font-semibold shrink-0"
                    style={{
                      background: 'var(--badge-netease-bg)',
                      color: 'var(--badge-netease-text)'
                    }}
                  >
                    云
                  </span>
                  <span className="truncate">连接网易云同步歌单</span>
                </button>
              ) : (
                <div className="px-2 py-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  暂无可显示的歌单
                </div>
              )}
            </div>
          ) : null
        ) : (
          combinedPlaylists.map((pl) => {
            const isActive = activeView === 'playlist' && activePlaylist?.uid === pl.uid;
            const showImg = Boolean(pl.coverUrl) && !brokenCoverMap[pl.uid];

            return (
              <button
                key={pl.uid}
                type="button"
                onClick={() => void selectPlaylist(pl)}
                data-active={isActive ? 'true' : 'false'}
                title={pl.name}
                className={`qianli-nav-item qianli-ripple w-full rounded-xl flex items-center cursor-pointer ${
                  sidebarCollapsed ? 'justify-center py-1.5 px-0' : 'gap-2.5 px-2 py-1.5'
                }`}
              >
                <div
                  className={`relative shrink-0 overflow-hidden flex items-center justify-center ${
                    sidebarCollapsed ? 'w-9 h-9 rounded-[10px]' : 'w-7 h-7 rounded-[8px]'
                  }`}
                  style={{
                    background: 'var(--surface-2)',
                    border: isActive
                      ? '1.5px solid var(--text-primary)'
                      : '1px solid var(--divider)'
                  }}
                >
                  {showImg ? (
                    <img
                      src={pl.coverUrl}
                      alt={pl.name}
                      onError={() =>
                        setBrokenCoverMap((prev) => ({ ...prev, [pl.uid]: true }))
                      }
                      className="w-full h-full object-cover"
                    />
                  ) : pl.isLiked ? (
                    <Heart className="w-3.5 h-3.5" style={{ color: 'var(--badge-netease-text)' }} />
                  ) : (
                    <Disc3 className="w-3.5 h-3.5 opacity-60" />
                  )}
                </div>

                {!sidebarCollapsed && (
                  <>
                    <span className="text-[12px] truncate flex-1 text-left">{pl.name}</span>
                    {pl.trackCount > 0 && (
                      <span
                        className="text-[10px] tabular-nums shrink-0"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {pl.trackCount}
                      </span>
                    )}
                  </>
                )}
              </button>
            );
          })
        )}
      </div>

      {/* 底部网易云账号状态栏与左下角设置按钮 */}
      <div
        className={`shrink-0 py-2.5 flex items-center ${
          sidebarCollapsed ? 'flex-col gap-1.5 px-2' : 'justify-between gap-1.5 px-2.5'
        }`}
        style={{ borderTop: '1px solid var(--divider)' }}
      >
        <button
          type="button"
          onClick={() => openAuthModal('netease')}
          title={primaryUser ? `${primaryUser.nickname} · 管理网易云账号` : '点击登录网易云音乐'}
          className={`qianli-press qianli-ripple flex items-center gap-2 min-w-0 rounded-xl p-1 acrylic-hover focus:outline-none cursor-pointer ${
            sidebarCollapsed ? 'justify-center' : 'flex-1'
          }`}
        >
          <div className="relative shrink-0">
            {primaryUser?.avatarUrl ? (
              <img
                src={primaryUser.avatarUrl}
                alt={primaryUser.nickname ?? '用户头像'}
                className="w-7 h-7 rounded-full object-cover"
              />
            ) : (
              <div
                className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold"
                style={{
                  background: 'var(--surface-2)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--divider)'
                }}
              >
                璃
              </div>
            )}
            <span
              className="w-2 h-2 rounded-full absolute -bottom-0.5 -right-0.5 ring-2 ring-black/25"
              style={{
                background: neteaseHealthy
                  ? '#34d399'
                  : neteaseStatus.expired
                    ? '#fbbf24'
                    : 'var(--text-muted)'
              }}
            />
          </div>

          {!sidebarCollapsed && (
            <div className="min-w-0 text-left flex-1">
              <div
                className="text-[12px] font-medium truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {primaryUser?.nickname ?? '登录网易云音乐'}
              </div>
              <div className="text-[10px] truncate flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                {neteaseHealthy ? (
                  neteaseStatus.vipLabel ? (
                    <>
                      <span>网易云</span>
                      <span
                        className="px-1 py-[0.5px] rounded-[4px] text-[9px] font-semibold leading-[13px] tracking-wide shrink-0"
                        style={
                          neteaseStatus.vipLabel === 'SVIP'
                            ? {
                                background: 'rgba(245, 158, 11, 0.18)',
                                color: 'var(--badge-preview-text)'
                              }
                            : {
                                background: 'var(--badge-netease-bg)',
                                color: 'var(--badge-netease-text)'
                              }
                        }
                      >
                        {neteaseStatus.vipLabel}
                      </span>
                      <span className="truncate">· 已连接</span>
                    </>
                  ) : (
                    '网易云已连接'
                  )
                ) : neteaseStatus.expired ? (
                  '登录已过期，点击重登'
                ) : neteaseStatus.offline ? (
                  '网络离线，恢复后自动重连'
                ) : (
                  '点击扫码登录同步歌单'
                )}
              </div>
            </div>
          )}
        </button>

        {/* 左下角设置按钮 */}
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="设置"
          aria-label="打开设置"
          aria-pressed={settingsOpen}
          className={`qianli-press-icon qianli-ripple shrink-0 rounded-xl flex items-center justify-center acrylic-hover focus:outline-none cursor-pointer ${
            sidebarCollapsed ? 'w-9 h-8' : 'w-8 h-8'
          }`}
          style={{
            background: settingsOpen ? 'var(--nav-active-bg)' : 'transparent',
            color: settingsOpen ? 'var(--text-primary)' : 'var(--text-secondary)'
          }}
        >
          <Settings className="w-[15px] h-[15px]" />
        </button>
      </div>

      <PlaylistEditorModal
        open={createModalOpen}
        mode="create"
        onClose={() => setCreateModalOpen(false)}
      />
    </aside>
  );
}
