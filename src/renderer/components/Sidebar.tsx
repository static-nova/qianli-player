import type { OnlineProviderId } from '@shared/types';
import { ONLINE_PROVIDERS, getProviderDescriptor, hasProviderCapability } from '@shared/providers';
import { SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { startTransition, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  ArrowDownUp,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  Cloud,
  Disc3,
  HardDrive,
  Heart,
  History,
  Home,
  Plus, Pin, Folder,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Trophy
} from 'lucide-react';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { loadLabels, saveLabels, type PlaylistLabels, applyPlaylistOrder, movePlaylist, readPlaylistOrder, savePlaylistOrder } from '@renderer/stores/playlist-order';
import { switchActiveProvider } from '@renderer/stores/provider-switch';
import { useUiStore } from '@renderer/stores/ui-store';
import { PlaylistEditorModal } from './PlaylistEditorModal';
import { ProviderBrandIcon } from './ProviderBrandIcon';

const collapsedButtonClass =
  'qianli-press-icon qianli-ripple size-9 rounded-[9px] flex items-center justify-center cursor-pointer';

interface SidebarProps {
  onOpenSearch: () => void;
}

function dropSide(event: DragEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

function GlazeLogoIcon() {
  return (
    <svg
      className="w-7 h-7 shrink-0 pointer-events-none block"
      viewBox="0 0 120 120"
      fill="none"
      aria-hidden="true"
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
        x="1"
        y="1"
        width="118"
        height="118"
        rx="30"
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
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const openLikedPlaylist = useLibraryStore((s) => s.openLikedPlaylist);

  const activeView = useUiStore((s) => s.activeView);
  const activeProvider = useUiStore((s) => s.activeProvider);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const isDark = useUiStore((s) => s.theme === 'dark');
  const ambientColors = useUiStore((s) => s.ambientColors);
  const ambientGlow = useUiStore((s) => s.settings.ambientGlow);

  const activeMeta = getProviderDescriptor(activeProvider);
  const activeStatus = statuses[activeProvider];
  const activeHealthy = activeStatus.loggedIn && !activeStatus.expired;
  const activeUser = activeStatus.loggedIn ? activeStatus : null;
  const otherProvider = ONLINE_PROVIDERS.find((p) => p !== activeProvider) ?? ONLINE_PROVIDERS[0];
  const [brokenAvatarUrl, setBrokenAvatarUrl] = useState<string | null>(null);
  const showAvatar = Boolean(activeUser?.avatarUrl) && brokenAvatarUrl !== activeUser?.avatarUrl;
  const connectionState: 'online' | 'warning' | 'idle' =
    activeHealthy && !activeStatus.offline
      ? 'online'
      : activeStatus.expired || activeStatus.offline
        ? 'warning'
        : 'idle';
  const accountTitle = activeUser?.nickname || (activeUser ? activeMeta.name : `登录${activeMeta.shortName}`);
  const accountSubtitle = activeHealthy
    ? activeStatus.offline
      ? `${activeMeta.shortName} · 离线`
      : activeMeta.shortName
    : activeStatus.expired
      ? `${activeMeta.shortName}登录已过期`
      : activeStatus.offline
        ? '离线 · 恢复后重连'
        : `点击扫码登录${activeMeta.shortName}`;
  const subtitleColor =
    connectionState === 'warning'
      ? 'var(--status-warning)'
      : activeHealthy
        ? 'var(--text-secondary)'
        : 'var(--text-muted)';
  const accountTooltip = activeUser
    ? `${activeUser.nickname || activeMeta.name}${activeStatus.vipLabel ? ` · ${activeStatus.vipLabel}` : ''}（${accountSubtitle}）· 点击管理${activeMeta.name}账号`
    : activeStatus.expired
      ? `${accountTitle} · ${accountSubtitle}，点击重新登录`
      : `${accountTitle} · ${accountSubtitle}`;

  const discoverItems = [
    ...(hasProviderCapability(activeProvider, 'discover.home')
      ? [{
          id: 'home' as const,
          label: '主页',
          icon: Home,
          active: activeView === 'home',
          onClick: () => setActiveView('home')
        }]
      : []),
    ...(hasProviderCapability(activeProvider, 'discover.daily')
      ? [{
          id: 'daily' as const,
          label: '每日推荐',
          icon: CalendarDays,
          active: activeView === 'daily',
          onClick: () => setActiveView('daily')
        }]
      : []),
    ...(hasProviderCapability(activeProvider, 'discover.personalFm')
      ? [{
          id: 'fm' as const,
          label: activeProvider === 'qq' ? '私人雷达' : '私人 FM',
          icon: Radio,
          active: activeView === 'fm',
          onClick: () => setActiveView('fm')
        }]
      : []),
    ...(hasProviderCapability(activeProvider, 'discover.toplist')
      ? [{
          id: 'toplist' as const,
          label: '排行榜',
          icon: Trophy,
          active: activeView === 'toplist',
          onClick: () => setActiveView('toplist')
        }]
      : [])
  ];

  const mineItems = [
    {
      id: 'liked-' + activeProvider,
      label: '我喜欢的音乐',
      icon: Heart,
      active: activeView === 'playlist' && activePlaylist?.provider === activeProvider && Boolean(activePlaylist.isLiked),
      onClick: () => void openLikedPlaylist(activeProvider)
    },
    {
      id: 'recent' as const,
      label: '最近播放',
      icon: History,
      active: activeView === 'recent',
      onClick: () => setActiveView('recent')
    },
    ...(hasProviderCapability(activeProvider, 'discover.cloudDisk')
      ? [{
          id: 'cloud' as const,
          label: '音乐云盘',
          icon: Cloud,
          active: activeView === 'cloud',
          onClick: () => setActiveView('cloud')
        }]
      : []),
    {
      id: 'local' as const,
      label: '本地音乐',
      icon: HardDrive,
      active: activeView === 'local',
      onClick: () => setActiveView('local')
    }
  ];

  return (
    <aside
      className="sidebar-shell shrink-0 h-full flex flex-col relative z-20 overflow-hidden"
      style={{
        width: sidebarCollapsed ? 68 : 236,
        background: 'var(--sidebar-bg)'
      }}
    >
      {/* 顶部品牌区：左侧点击可收起/展开侧边栏，右侧集成紧凑滑动平台切换器 */}
      <div
        className={`h-[52px] shrink-0 flex items-center app-drag ${
          sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-3'
        }`}
      >
        <button
          type="button"
          onClick={toggleSidebarCollapsed}
          title={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
          aria-label={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
          className="qianli-press app-no-drag flex items-center gap-2 min-w-0 rounded-[7px] cursor-pointer text-left focus:outline-none focus-visible:!shadow-none"
        >
          <span className="shrink-0 rounded-[7px] overflow-hidden">
            <GlazeLogoIcon />
          </span>

          {!sidebarCollapsed && (
            <span className="am-sidebar-label-enter flex items-baseline gap-1.5 min-w-0">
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
            </span>
          )}
        </button>

        {!sidebarCollapsed && (
          <div
            role="tablist"
            aria-label="音乐平台分区"
            className="am-sidebar-label-enter app-no-drag relative inline-grid grid-cols-2 items-center p-[3px] rounded-full shrink-0"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--border-subtle)',
              boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.12)'
            }}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-[3px] left-[3px] w-[28px] h-[24px] rounded-full transition-transform duration-200"
              style={{
                transform: activeProvider === 'qq' ? 'translateX(28px)' : 'translateX(0)',
                transitionTimingFunction: 'var(--ease-spring-out)',
                background: 'var(--pill-active-bg)',
                boxShadow: '0 1px 4px rgba(0, 0, 0, 0.22), inset 0 0.5px 0 rgba(255, 255, 255, 0.22)'
              }}
            />
            {ONLINE_PROVIDERS.map((id) => {
              const desc = getProviderDescriptor(id);
              const selected = activeProvider === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  data-provider={id}
                  aria-label={desc.name}
                  title={desc.name}
                  aria-selected={selected}
                  onClick={() => switchActiveProvider(id)}
                  className="qianli-press relative z-10 w-[28px] h-[24px] rounded-full flex items-center justify-center cursor-pointer"
                >
                  <ProviderBrandIcon
                    provider={id}
                    size={16}
                    className={
                      selected
                        ? 'opacity-100 scale-100 transition-all duration-200'
                        : 'opacity-45 grayscale-[30%] scale-[0.88] hover:opacity-85 hover:grayscale-0 hover:scale-95 transition-all duration-200'
                    }
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 折叠态紧凑平台切换按钮 */}
      {sidebarCollapsed && (
        <div className="shrink-0 pb-2 pl-4 flex">
          <button
            type="button"
            onClick={() => switchActiveProvider(otherProvider)}
            title={`当前：${activeMeta.name}（点击切换至${getProviderDescriptor(otherProvider).name}）`}
            aria-label={`切换平台分区（当前${activeMeta.name}）`}
            className={`${collapsedButtonClass} acrylic-hover`}
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--divider)'
            }}
          >
            <ProviderBrandIcon provider={activeProvider} size={18} />
          </button>
        </div>
      )}

      {/* 唯一搜索入口（Apple Music 风格圆角内嵌搜索栏） */}
      <div className={sidebarCollapsed ? 'shrink-0 pb-3 pl-4 pr-3' : 'shrink-0 pb-3 px-3'}>
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={onOpenSearch}
            title="搜索曲库 / 分享链 (Ctrl+K)"
            aria-label="搜索曲库"
            className={collapsedButtonClass}
            style={{
              background: activeView === 'search' ? 'var(--nav-active-bg)' : 'var(--surface-1)',
              border: '1px solid var(--divider)',
              color: activeView === 'search' ? 'var(--am-accent-text)' : 'var(--text-secondary)'
            }}
          >
            <Search className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenSearch}
            title="搜索 (Ctrl+K)"
            aria-label="搜索"
            className="qianli-press qianli-ripple w-full h-[34px] px-[11px] rounded-[9px] flex items-center gap-2.5 acrylic-hover cursor-pointer"
            style={{
              background: activeView === 'search' ? 'var(--nav-active-bg)' : 'var(--surface-1)',
              border:
                activeView === 'search'
                  ? '1px solid var(--am-accent-border)'
                  : '1px solid var(--border-subtle)',
              boxShadow:
                activeView === 'search'
                  ? 'inset 0 1px 0 rgba(255, 255, 255, 0.08)'
                  : 'inset 0 1px 0 rgba(255, 255, 255, 0.04)',
              color: activeView === 'search' ? 'var(--text-primary)' : 'var(--text-muted)'
            }}
          >
            <Search
              className="w-3.5 h-3.5 shrink-0"
              strokeWidth={activeView === 'search' ? 2.1 : 1.85}
              style={{ color: activeView === 'search' ? 'var(--am-accent-text)' : 'var(--text-muted)' }}
            />
            <span className="am-sidebar-label-enter text-[12.5px] tracking-[0.01em] leading-none">搜索</span>
          </button>
        )}
      </div>

      {/* 主导航：发现 + 我的（统一圆角方形高亮 + 左侧琉璃蓝竖条指示） */}
      <nav className={`shrink-0 space-y-3 ${sidebarCollapsed ? 'px-2.5' : 'px-3'}`}>
        <div className="space-y-0.5">
          {!sidebarCollapsed && (
            <div
              className="am-sidebar-label-enter px-3 pb-1 text-[11px] font-semibold tracking-[0.01em]"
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
                className={`qianli-nav-item qianli-ripple w-full h-[32px] rounded-[9px] flex items-center cursor-pointer ${
                  sidebarCollapsed ? 'justify-center' : 'gap-2.5 pl-3 pr-2.5'
                }`}
              >
                <Icon
                  className="w-[15.5px] h-[15.5px] shrink-0"
                  strokeWidth={item.active ? 2.1 : 1.85}
                />
                {!sidebarCollapsed && (
                  <span className="am-sidebar-label-enter text-[13px] tracking-[-0.008em] truncate">{item.label}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="space-y-0.5">
          {!sidebarCollapsed ? (
            <div
              className="am-sidebar-label-enter px-3 pb-1 text-[11px] font-semibold tracking-[0.01em]"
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
                className={`qianli-nav-item qianli-ripple w-full h-[32px] rounded-[9px] flex items-center cursor-pointer ${
                  sidebarCollapsed ? 'justify-center' : 'gap-2.5 pl-3 pr-2.5'
                }`}
              >
                <Icon
                  className="w-[15.5px] h-[15.5px] shrink-0"
                  strokeWidth={item.active ? 2.1 : 1.85}
                />
                {!sidebarCollapsed && (
                  <span className="am-sidebar-label-enter text-[13px] tracking-[-0.008em] truncate">{item.label}</span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* 分割线 */}
      <div
        className={sidebarCollapsed ? 'mx-3.5 my-3 h-px shrink-0' : 'mx-3 my-3 h-px shrink-0'}
        style={{ background: 'var(--divider)' }}
      />

      <div
        data-playlist-scroll
        data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        className={`flex-1 min-h-0 overflow-y-auto thin-scroll ${
          sidebarCollapsed ? 'pb-[112px]' : 'pb-[88px]'
        }`}
      >
        <PlaylistGroup key={activeProvider} provider={activeProvider} />
      </div>

      {/* 左下角悬浮琉璃账号与设置底栏（与右侧 FloatingDock 共享悬浮层级、14px 底边距、62px 高度、实时磨砂底板与克制氛围微光） */}
      <div
        className={
          sidebarCollapsed
            ? 'pointer-events-none absolute inset-x-0 bottom-3.5 z-20 px-2.5'
            : 'pointer-events-none absolute inset-x-0 bottom-3.5 z-20 px-3'
        }
      >
        <div
          data-sidebar-footer="true"
          data-provider={activeProvider}
          data-connected={connectionState === 'online' ? 'true' : 'false'}
          data-collapsed={sidebarCollapsed ? 'true' : 'false'}
          className={`qianli-sidebar-footer-card pointer-events-auto relative ${
            sidebarCollapsed ? 'rounded-[15px]' : 'rounded-[18px]'
          }`}
        >
          {/* 与右侧 FloatingDock 完全一致的独立磨砂底板 */}
          <div
            data-sidebar-footer-plate="true"
            className="am-glass-vibrancy pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{
              background: 'var(--dock-surface-grad)',
              border: '1px solid var(--dock-border)',
              boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
            }}
            aria-hidden="true"
          />
          {/* 纯 CSS 柔和环境光底衬（按窄卡片等比收敛光斑与透明度，避免偏紫染色） */}
          {ambientGlow && (
            <div
              data-sidebar-footer-glow="true"
              className="pointer-events-none absolute inset-0 rounded-[inherit] overflow-hidden"
              style={{
                background: `radial-gradient(110px 72px at 12% 110%, color-mix(in srgb, ${ambientColors[0]} ${isDark ? '3%' : '6%'}, transparent), transparent 72%), radial-gradient(100px 68px at 90% -10%, color-mix(in srgb, ${ambientColors[1]} ${isDark ? '2.5%' : '4%'}, transparent), transparent 72%)`
              }}
              aria-hidden="true"
            />
          )}

          <div
            className={`relative z-10 flex items-center ${
              sidebarCollapsed
                ? 'flex-col gap-1.5 px-1 py-1.5'
                : 'h-[62px] gap-1 p-1.5'
            }`}
          >
            <button
              type="button"
              onClick={() => openAuthModal(activeProvider)}
              title={accountTooltip}
              aria-label={activeUser ? `${accountTitle}，管理${activeMeta.name}账号` : `登录${activeMeta.name}`}
              className={`qianli-sidebar-account-btn qianli-press qianli-ripple flex items-center min-w-0 cursor-pointer ${
                sidebarCollapsed
                  ? 'w-[37px] h-[37px] justify-center rounded-[11px]'
                  : 'flex-1 h-full gap-2 rounded-[12px] pl-1.5 pr-1.5 text-left'
              }`}
            >
              <div className="relative shrink-0">
                <div
                  className={`qianli-sidebar-avatar relative rounded-full overflow-hidden flex items-center justify-center ${
                    sidebarCollapsed ? 'w-8 h-8' : 'w-9 h-9'
                  }`}
                >
                  {showAvatar && activeUser?.avatarUrl ? (
                    <img
                      src={activeUser.avatarUrl}
                      alt={activeUser.nickname ?? '用户头像'}
                      onError={() => setBrokenAvatarUrl(activeUser.avatarUrl ?? null)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center"
                      style={{
                        background: activeUser ? activeMeta.badgeBg : 'var(--surface-2)'
                      }}
                    >
                      <ProviderBrandIcon
                        provider={activeProvider}
                        size={sidebarCollapsed ? 17 : 19}
                        className={activeUser ? 'opacity-100' : 'opacity-85'}
                      />
                    </div>
                  )}
                </div>
                <span
                  aria-hidden="true"
                  data-status={connectionState}
                  className="qianli-sidebar-status-dot w-2 h-2 rounded-full absolute bottom-0 right-0"
                />
              </div>

              {!sidebarCollapsed && (
                <div className="am-sidebar-label-enter min-w-0 flex-1">
                  <div
                    className="text-[13px] font-semibold tracking-[-0.012em] leading-[1.25] truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {accountTitle}
                  </div>
                  <div
                    className="mt-[3px] text-[10.5px] font-medium leading-[1.2] flex items-center gap-1 min-w-0"
                    style={{ color: subtitleColor }}
                  >
                    {activeHealthy && (
                      <ProviderBrandIcon
                        provider={activeProvider}
                        size={11}
                        className={activeStatus.offline ? 'opacity-70 grayscale-[35%]' : 'opacity-95'}
                      />
                    )}
                    <span className="truncate">{accountSubtitle}</span>
                  </div>
                </div>
              )}
            </button>

            <span
              aria-hidden="true"
              className={sidebarCollapsed ? 'w-5 h-px shrink-0' : 'w-px h-5 shrink-0'}
              style={{ background: 'var(--divider)' }}
            />

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="设置"
              aria-label="打开设置"
              aria-pressed={settingsOpen}
              data-active={settingsOpen ? 'true' : 'false'}
              className={`qianli-sidebar-settings-btn qianli-press-icon qianli-ripple shrink-0 rounded-[10px] flex items-center justify-center cursor-pointer ${
                sidebarCollapsed ? 'w-[37px] h-[34px]' : 'w-8 h-8'
              }`}
            >
              <Settings className="qianli-sidebar-settings-icon w-[16px] h-[16px]" strokeWidth={1.85} />
            </button>
          </div>
        </div>
      </div>

    </aside>
  );
}

function PlaylistGroup({ provider }: { provider: OnlineProviderId }) {
  const descriptor = getProviderDescriptor(provider);
  const [folded, setFolded] = useState(false);
  const status = useAuthStore(s => s.statuses[provider]);
  const lists = useLibraryStore(s => s.playlists[provider]);
  const loading = useLibraryStore(s => s.loadingPlaylists[provider]);
  const activePlaylist = useLibraryStore(s => s.activePlaylist);
  const selectPlaylist = useLibraryStore(s => s.selectPlaylist);
  const fetchPlaylists = useLibraryStore(s => s.fetchPlaylists);
  const activeView = useUiStore(s => s.activeView);
  const sidebarCollapsed = useUiStore(s => s.sidebarCollapsed);
  const openAuthModal = useUiStore(s => s.openAuthModal);
  const [brokenCoverMap, setBrokenCoverMap] = useState<Record<string, boolean>>({});
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [refreshSpinning, setRefreshSpinning] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const isRefreshingAny = loading;
  const showRefreshSpin = isRefreshingAny || refreshSpinning;

  // 每个账号都有独立的「我喜欢的音乐」歌单，使用其稳定标识隔离本机排序。
  const legacy = lists.find(pl => pl.isLiked)?.uid ?? '';
  const scope = !status.loggedIn ? '' : status.accountId ? provider + ':user:' + status.accountId : legacy;
  const [sorting, setSorting] = useState(false);
  const [query, setQuery] = useState('');
  const [groupTarget, setGroupTarget] = useState('');
  const [closed, setClosed] = useState<string[]>([]);
  const [draft, setDraft] = useState<{scope: string; labels: PlaylistLabels}>();
  const [restoreVersion, setRestoreVersion] = useState(0);
  useEffect(() => {
    const reload = () => {
      setRestoreVersion(v => v + 1);
      setCustomOrder(null);
      setDraft(undefined);
      setClosed([]);
    };
    window.addEventListener('qianli-sidebar-restore', reload);
    return () => window.removeEventListener('qianli-sidebar-restore', reload);
  }, []);
  const savedLabels = useMemo(() => loadLabels(scope), [scope, restoreVersion]);
  const labels = draft?.scope === scope ? draft.labels : savedLabels;
  const updateLabels = (next: PlaylistLabels) => {
    setDraft({scope, labels:next});
    if (!saveLabels(scope, next)) useUiStore.getState().showToast('分组保存失败，仅本次有效');
  };
  const section = (id: string) => labels[id]?.pinned ? '@pin' : labels[id]?.group ? '#' + labels[id].group : '';
  useEffect(() => {
    setQuery('');
    setClosed([]);
    setGroupTarget('');
  }, [scope, sidebarCollapsed, sorting]);
  const [customOrder, setCustomOrder] = useState<{ scope: string; ids: string[] } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const playlistListRef = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLDivElement | null>(null);
  const savedOrder = useMemo(() => {
    const current = readPlaylistOrder(scope);
    return current.length || !scope || scope === legacy ? current : readPlaylistOrder(legacy);
  }, [scope, legacy, restoreVersion]);
  useEffect(() => {
    if (legacy && scope && scope !== legacy && savedOrder.length && !readPlaylistOrder(scope).length) {
      if (savePlaylistOrder(scope, savedOrder)) savePlaylistOrder(legacy, []);
    }
  }, [scope, legacy, savedOrder]);
  const order = customOrder?.scope === scope ? customOrder.ids : savedOrder;
  const allPlaylists = useMemo(() => status.loggedIn
    ? applyPlaylistOrder(lists.filter(pl => !pl.isLiked), order)
    : [], [lists, status.loggedIn, order]);
  const canSort = Boolean(scope) && allPlaylists.length > 0;
  const groups = [...new Set(allPlaylists.map(p => labels[p.uid]?.group).filter(Boolean))];
  const sections = ['@pin', ...groups.map(name => '#' + name), ''];
  const buckets = new Map<string, typeof allPlaylists>();
  const term = query.trim().toLowerCase();
  for (const pl of allPlaylists) {
    if (term && !pl.name.toLowerCase().includes(term)) continue;
    const key = section(pl.uid);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(pl);
  }
  const combinedPlaylists = sections.flatMap(key => buckets.get(key) ?? []);
  const rowIndex = new Map(combinedPlaylists.map((pl, index) => [pl.uid, index]));
  const editing = sorting && !sidebarCollapsed && canSort;

  function clearDrag() {
    setDragged(null);
    if (marker.current) marker.current.style.boxShadow = '';
    marker.current = null;
  }

  useEffect(() => {
    setSorting(false);
    clearDrag();
  }, [scope, sidebarCollapsed, canSort]);

  useEffect(() => {
    if (!dragged) return;
    window.addEventListener('dragend', clearDrag);
    return () => window.removeEventListener('dragend', clearDrag);
  }, [dragged]);

  function saveOrder(ids: string[]) {
    setCustomOrder({ scope, ids });
    if (!savePlaylistOrder(scope, ids)) {
      useUiStore.getState().showToast('本机保存失败，排序仅在本次使用期间有效');
    }
  }

  function move(source: string, target: string, side: 'before' | 'after') {
    const ids = combinedPlaylists.map(pl => pl.uid);
    if (term || closed.length) return;
    if (section(source) !== section(target)) {
      updateLabels({ ...labels, [source]: labels[target] ?? { pinned: false, group: '' } });
    }
    const next = movePlaylist(ids, source, target, side);
    if (next !== ids || section(source) !== section(target)) saveOrder(next);
  }

  function step(index: number, direction: -1 | 1) {
    const neighbor = combinedPlaylists[index + direction];
    if (!neighbor || term || closed.length) return;
    move(combinedPlaylists[index].uid, neighbor.uid, direction < 0 ? 'before' : 'after');
    requestAnimationFrame(() => {
      playlistListRef.current?.querySelectorAll('[data-playlist-row]')[index + direction]?.scrollIntoView({ block: 'nearest' });
    });
  }

  const handleRefreshAll = () => {
    if (!status.loggedIn) return;
    setRefreshSpinning(true);
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      setRefreshSpinning(false);
    }, 650);
    void fetchPlaylists(provider);
  };


  return (
    <section className="pb-1">
      {/* 我的歌单头部（展开态） */}
      {!sidebarCollapsed && (
        <div className="am-sidebar-label-enter pl-3 pr-[7px] pb-1.5 flex items-center justify-between shrink-0">
          <span
            className="text-[11px] font-semibold tracking-[0.01em]"
            style={{ color: 'var(--text-muted)' }}
          >
            <button type="button" data-btn="ghost" aria-label={descriptor.name + '歌单'} aria-expanded={!folded}
              className="flex items-center gap-1 cursor-pointer" onClick={() => startTransition(() => setFolded(v => !v))}>
              <ChevronDown size={12} className={`transition-transform duration-200 ${folded ? '-rotate-90' : ''}`}/>
              <span style={{color:descriptor.badgeText}}>{descriptor.shortName}</span>歌单
            </button>
          </span>
          {editing ? (
            <div className="flex gap-2 text-[11.5px] h-5 items-center">
              <button type="button" data-btn="ghost" disabled={!order.length} onClick={() => saveOrder([])}
                className="cursor-pointer disabled:opacity-40 disabled:cursor-default text-[var(--text-secondary)] hover:underline">
                恢复默认
              </button>
              <button type="button" data-btn="ghost" onClick={() => setSorting(false)}
                className="cursor-pointer font-semibold text-[var(--am-accent-text)]">完成</button>
            </div>
          ) : status.loggedIn && (
            <div className="flex items-center gap-0.5">
              {canSort && (
                <button type="button" onClick={() => setSorting(true)}
                  title="调整歌单顺序（仅保存在本机）" aria-label="调整歌单顺序"
                  className="qianli-press-icon w-5 h-5 rounded-md flex items-center justify-center acrylic-hover cursor-pointer text-[var(--text-muted)]">
                  <ArrowDownUp className="w-3.5 h-3.5" />
                </button>
              )}
              {descriptor.capabilities.library.playlistCrud && <button
                type="button"
                onClick={() => setCreateModalOpen(true)}
                title="新建歌单"
                aria-label="新建歌单"
                className="qianli-press-icon qianli-ripple w-5 h-5 rounded-md flex items-center justify-center acrylic-hover cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>}
              <button
                type="button"
                onClick={handleRefreshAll}
                disabled={isRefreshingAny}
                title={'刷新' + descriptor.name + '歌单'}
                aria-label={'刷新' + descriptor.name + '歌单'}
                className="qianli-press-icon qianli-ripple w-5 h-5 rounded-md flex items-center justify-center acrylic-hover disabled:opacity-60 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <RefreshCw
                  className={`w-3 h-3 ${showRefreshSpin ? 'animate-spin' : ''}`}
                  style={showRefreshSpin ? { animationDuration: '650ms' } : undefined}
                />
              </button>
            </div>
          )}
        </div>
      )}

      {(!folded || sidebarCollapsed) && (
        <ViewTransition default="none" enter="glaze-disclosure-in" exit="glaze-disclosure-out">
      {!sidebarCollapsed && canSort && !editing && (
        <div className="am-search-field ml-3 mr-[7px] mb-1.5 px-3 h-7 rounded-[9px] flex items-center gap-2 bg-[var(--surface-1)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
          <Search size={13} />
          <input type="search" aria-label="搜索我的歌单" placeholder="搜索我的歌单" value={query}
            onChange={e => setQuery(e.target.value)} className="min-w-0 flex-1 bg-transparent outline-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]" />
        </div>
      )}
      {editing && groupTarget && (
        <form
          key={groupTarget}
          className="ml-3 mr-[7px] mb-2 p-2.5 rounded-[10px] space-y-2 text-xs"
          style={{
            background: 'var(--surface-1)',
            border: '1px solid var(--border-subtle)'
          }}
          onSubmit={e => {
            e.preventDefault();
            const group = String(new FormData(e.currentTarget).get('group') ?? '').trim();
            updateLabels({ ...labels, [groupTarget]: { group, pinned: false } });
            setGroupTarget('');
          }}
        >
          <div className="truncate text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {allPlaylists.find(p => p.uid === groupTarget)?.name}
          </div>
          <input
            autoFocus
            name="group"
            list={'playlist-groups-' + provider}
            maxLength={24}
            aria-label="分组名称"
            className="w-full px-2.5 h-7 rounded-[7px] outline-none text-[11.5px] focus:border-[var(--am-accent-border)] focus:shadow-[0_0_0_2px_var(--am-accent-soft)] transition-[border-color,box-shadow]"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--divider)',
              color: 'var(--text-primary)'
            }}
            placeholder="输入分组名，留空移出"
            defaultValue={labels[groupTarget]?.group ?? ''}
          />
          <datalist id={'playlist-groups-' + provider}>{groups.map(name => <option key={name} value={name} />)}</datalist>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setGroupTarget('')}
              className="qianli-press h-6 px-2.5 rounded-[6px] text-[11px] font-medium acrylic-hover cursor-pointer"
              style={{
                background: 'var(--surface-2)',
                color: 'var(--text-secondary)'
              }}
            >
              取消
            </button>
            <button
              type="submit"
              className="qianli-press h-6 px-2.5 rounded-[6px] text-[11px] font-semibold cursor-pointer"
              style={{
                background: 'var(--am-accent-soft)',
                border: '1px solid var(--am-accent-border)',
                color: 'var(--am-accent-text)'
              }}
            >
              保存分组
            </button>
          </div>
        </form>
      )}

      {/* 歌单封面列表 */}
      <div
        ref={playlistListRef}
        className={`pb-2 space-y-0.5 ${
          sidebarCollapsed ? 'px-2' : 'pl-3 pr-[7px]'
        }`}
      >
        {combinedPlaylists.length === 0 ? (
          !sidebarCollapsed ? (
            <div className="px-0 py-1.5 space-y-1.5">
              {!status.loggedIn ? (
                <button
                  type="button"
                  onClick={() => openAuthModal(provider)}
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
                      background: descriptor.badgeBg,
                      color: descriptor.badgeText
                    }}
                  >
                    {descriptor.shortName.slice(0,1)}
                  </span>
                  <span className="truncate">连接{descriptor.shortName}同步歌单</span>
                </button>
              ) : (
                <div className="px-2 py-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  {term ? '没有匹配的歌单' : '暂无可显示的歌单'}
                </div>
              )}
            </div>
          ) : null
        ) : (
          sections.map(key => {
            const rows = buckets.get(key);
            if (!rows?.length) return null;
            const hidden = !term && !editing && !sidebarCollapsed && closed.includes(key);
            return (
              <ViewTransition key={key} default="none" update="glaze-playlist-shift">
                <div>
                  {!sidebarCollapsed && (key || buckets.size > 1) && (
                    <button type="button" data-btn="ghost" className="flex w-full items-center gap-1 px-3 py-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer"
                      disabled={editing || !!term} aria-expanded={!hidden}
                      onClick={() => startTransition(() => setClosed(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]))}>
                      <ChevronDown size={12} className={`transition-transform duration-200 ${hidden ? '-rotate-90' : ''}`}/>
                      <span className="truncate">{key === '@pin' ? '置顶' : key.slice(1) || '未分组'}</span>
                      <span>{buckets.get(key)?.length}</span>
                    </button>
                  )}
                  {!hidden && (
                    <ViewTransition default="none" enter="glaze-disclosure-in" exit="glaze-disclosure-out">
                      <div className="space-y-0.5">
                        {rows.map(pl => {
                          const index = rowIndex.get(pl.uid)!;
                          const isActive = activeView === 'playlist' && activePlaylist?.uid === pl.uid;
                          const showImg = Boolean(pl.coverUrl) && !brokenCoverMap[pl.uid];
                          return (
                            <div key={pl.uid} data-playlist-row className="relative flex items-center"
                              onDragOver={(event) => {
                                if (!dragged) return;
                                event.preventDefault();
                                event.dataTransfer.dropEffect = 'move';
                                const list = playlistListRef.current?.closest<HTMLElement>('[data-playlist-scroll]');
                                if (!list) return;
                                const bounds = list.getBoundingClientRect();
                                if (event.clientY < bounds.top + 24) list.scrollTop -= 10;
                                else if (event.clientY > bounds.bottom - 24) list.scrollTop += 10;
                                const side = dropSide(event);
                                if (marker.current && marker.current !== event.currentTarget) marker.current.style.boxShadow = '';
                                marker.current = event.currentTarget;
                                marker.current.style.boxShadow = dragged === pl.uid ? '' :
                                  'inset 0 ' + (side === 'before' ? '2px' : '-2px') + ' var(--am-accent-text)';
                              }}
                              onDrop={(event) => {
                                if (!dragged) return;
                                event.preventDefault();
                                move(dragged, pl.uid, dropSide(event));
                                clearDrag();
                              }}
                            >

                              <button
                                type="button"
                                draggable={canSort && !term && !closed.length}
                                onDragStart={(event) => {
                                  event.dataTransfer.effectAllowed = 'move';
                                  event.dataTransfer.setData('application/x-qianli-playlist', pl.uid);
                                  setDragged(pl.uid);
                                }}
                                onKeyDown={(event) => {
                                  if (!canSort || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                                  event.preventDefault();
                                  step(index, event.key === 'ArrowUp' ? -1 : 1);
                                }}
                                onClick={() => { if (!editing) void selectPlaylist(pl); }}
                                data-active={isActive ? 'true' : 'false'}
                                aria-label={pl.name}
                                title={canSort ? pl.name + ' · 拖动或按 Alt + ↑/↓ 排序' : pl.name}
                                className={`qianli-nav-item qianli-ripple min-w-0 flex-1 rounded-[9px] flex items-center ${editing ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} ${dragged === pl.uid ? 'opacity-50' : ''} ${
                                  sidebarCollapsed ? 'justify-center py-1.5' : 'gap-2.5 pl-3 pr-2.5 py-1.5'
                                }`}
                              >
                                <div
                                  className={`relative shrink-0 overflow-hidden flex items-center justify-center ${
                                    sidebarCollapsed ? 'w-9 h-9 rounded-[8px]' : 'w-[26px] h-[26px] rounded-[6px]'
                                  }`}
                                  style={{
                                    background: 'var(--surface-2)',
                                    boxShadow: 'inset 0 0 0 1px var(--artwork-ring)'
                                  }}
                                >
                                  {showImg ? (
                                    <img
                                      loading="lazy" src={pl.coverUrl}
                                      draggable={false}
                                      alt={pl.name}
                                      onError={() =>
                                        setBrokenCoverMap((prev) => ({ ...prev, [pl.uid]: true }))
                                      }
                                      className="w-full h-full object-cover"
                                    />
                                  ) : pl.isLiked ? (
                                    <Heart className="w-3.5 h-3.5 fill-current" style={{ color: 'var(--heart-red)' }} />
                                  ) : (
                                    <Disc3 className="w-3.5 h-3.5 opacity-60" />
                                  )}
                                </div>

                                {!sidebarCollapsed && (
                                  <>
                                    <span className="am-sidebar-label-enter text-[12.5px] tracking-[-0.006em] truncate flex-1 text-left">
                                      {pl.name}
                                    </span>
                                    {!editing && pl.trackCount > 0 && (
                                      <span
                                        className="am-sidebar-label-enter text-[10.5px] tabular-nums shrink-0"
                                        style={{ color: 'var(--text-muted)' }}
                                      >
                                        {pl.trackCount}
                                      </span>
                                    )}
                                  </>
                                )}
                              </button>
                              {editing && <>
                                <button type="button" data-btn="icon" data-size="xs" title="设置分组" aria-label={'分组'+pl.name} className="p-1 acrylic-hover rounded-md cursor-pointer"
                                  onClick={() => setGroupTarget(groupTarget === pl.uid ? '' : pl.uid)}><Folder size={14}/></button>
                                <button type="button" data-btn="icon" data-size="xs" title={labels[pl.uid]?.pinned ? '取消置顶' : '置顶'}
                                  aria-label={(labels[pl.uid]?.pinned ? '取消置顶' : '置顶') + pl.name}
                                  className="p-1 acrylic-hover rounded-md cursor-pointer" onClick={() => updateLabels({ ...labels,
                                    [pl.uid]: { group: labels[pl.uid]?.group ?? '', pinned: !labels[pl.uid]?.pinned }
                                  })}><Pin size={14} fill={labels[pl.uid]?.pinned ? 'currentColor' : 'none'}/></button>
                              </>}
                              {editing && ([-1, 1] as const).map(direction => {
                                const label = direction === -1 ? '上移' : '下移';
                                const Icon = direction === -1 ? ChevronUp : ChevronDown;
                                return (
                                  <button key={direction} type="button" data-btn="icon" data-size="xs" title={label} aria-label={label + pl.name}
                                    disabled={!combinedPlaylists[index + direction]}
                                    onClick={() => step(index, direction)}
                                    className="w-6 h-7 rounded-md flex items-center justify-center acrylic-hover cursor-pointer text-[var(--text-secondary)] disabled:opacity-25 disabled:cursor-default">
                                    <Icon className="w-4 h-4" />
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })}
                      </div>
                    </ViewTransition>
                  )}
                </div>
              </ViewTransition>
            );
          })
        )}
      </div>


        </ViewTransition>
      )}
      <PlaylistEditorModal provider={provider}
        open={createModalOpen}
        mode="create"
        onClose={() => setCreateModalOpen(false)}
      />

    </section>
  );
}
