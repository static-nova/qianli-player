import { Disc3, Heart, Loader2, RefreshCw, Search } from 'lucide-react';
import type { ProviderId, UnifiedPlaylist } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { useUiStore } from '@renderer/stores/ui-store';

interface SidebarProps {
  onOpenSearch: () => void;
}

const PROVIDER_META: Record<
  ProviderId,
  { name: string; short: string; badgeBg: string; badgeText: string }
> = {
  netease: {
    name: '网易云音乐',
    short: '云',
    badgeBg: 'var(--badge-netease-bg)',
    badgeText: 'var(--badge-netease-text)'
  },
  qishui: {
    name: '汽水音乐',
    short: '汽',
    badgeBg: 'var(--badge-qishui-bg)',
    badgeText: 'var(--badge-qishui-text)'
  }
};

function sortPlaylistsLikedFirst(list: UnifiedPlaylist[]): UnifiedPlaylist[] {
  return [...list].sort((a, b) => Number(Boolean(b.isLiked)) - Number(Boolean(a.isLiked)));
}

export function Sidebar({ onOpenSearch }: SidebarProps) {
  const statuses = useAuthStore((s) => s.statuses);
  const playlists = useLibraryStore((s) => s.playlists);
  const loadingPlaylists = useLibraryStore((s) => s.loadingPlaylists);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);
  const fetchPlaylists = useLibraryStore((s) => s.fetchPlaylists);
  const activeView = useUiStore((s) => s.activeView);
  const openAuthModal = useUiStore((s) => s.openAuthModal);

  const providers: ProviderId[] = ['netease', 'qishui'];

  return (
    <aside
      className="w-[232px] shrink-0 h-full flex flex-col relative z-10"
      style={{
        background: 'var(--sidebar-bg)',
        borderRight: '1px solid var(--divider)'
      }}
    >
      {/* 聚合搜索入口 */}
      <div className="p-3 pb-2 shrink-0">
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full h-9 px-3 rounded-xl flex items-center justify-between transition-colors cursor-pointer"
          style={{
            background: activeView === 'search' ? 'var(--surface-2)' : 'var(--surface-1)',
            border: '1px solid var(--divider)',
            color: activeView === 'search' ? 'var(--text-primary)' : 'var(--text-secondary)'
          }}
        >
          <span className="flex items-center gap-2 text-[12.5px]">
            <Search className="w-3.5 h-3.5" />
            <span>聚合搜索 / 分享链</span>
          </span>
          <kbd
            className="text-[10px] px-1.5 py-0.5 rounded-md font-sans"
            style={{
              background: 'var(--pill-bg)',
              color: 'var(--text-muted)'
            }}
          >
            Ctrl K
          </kbd>
        </button>
      </div>

      {/* 双平台账号状态卡 */}
      <div className="px-3 pb-3 flex flex-col gap-1.5 shrink-0">
        {providers.map((provider) => {
          const status = statuses[provider];
          const meta = PROVIDER_META[provider];
          const isHealthy = status.loggedIn && !status.expired;
          const dotColor = isHealthy
            ? '#34d399'
            : status.expired
              ? '#fbbf24'
              : 'var(--text-muted)';

          return (
            <button
              key={provider}
              type="button"
              onClick={() => openAuthModal(provider)}
              className="w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left transition-colors hover:opacity-95 cursor-pointer"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--divider)'
              }}
            >
              <div className="relative shrink-0">
                {status.avatarUrl && status.loggedIn ? (
                  <img
                    src={status.avatarUrl}
                    alt={status.nickname ?? meta.name}
                    className="w-7 h-7 rounded-full object-cover"
                  />
                ) : (
                  <div
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold"
                    style={{ background: meta.badgeBg, color: meta.badgeText }}
                  >
                    {meta.short}
                  </div>
                )}
                <span
                  className="w-2 h-2 rounded-full absolute -bottom-0.5 -right-0.5 ring-2 ring-black/20"
                  style={{ background: dotColor }}
                />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span
                    className="text-[12px] font-medium truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {status.loggedIn ? status.nickname || meta.name : meta.name}
                  </span>
                  {status.vipLabel && isHealthy && (
                    <span
                      className="text-[9px] px-1 py-[1px] rounded font-medium shrink-0"
                      style={{ background: meta.badgeBg, color: meta.badgeText }}
                    >
                      {status.vipLabel}
                    </span>
                  )}
                </div>
                <div
                  className="text-[10.5px] truncate"
                  style={{ color: status.expired ? '#f59e0b' : 'var(--text-muted)' }}
                >
                  {isHealthy ? '已连接 · 管理账号' : status.expired ? '登录已过期 · 重登' : '未连接 · 点击登录'}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* 歌单分组导航树（底部为悬浮 Dock 留足安全边距） */}
      <div
        className="flex-1 min-h-0 overflow-y-auto thin-scroll px-2.5 pt-2 pb-[106px] space-y-4"
        style={{ borderTop: '1px solid var(--divider)' }}
      >
        {providers.map((provider) => {
          const meta = PROVIDER_META[provider];
          const status = statuses[provider];
          const isLoading = loadingPlaylists[provider];
          const rawList = status.loggedIn ? playlists[provider] : [];
          const sortedList = sortPlaylistsLikedFirst(rawList);

          return (
            <section key={provider} className="space-y-1">
              <div className="px-2 py-1 flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span
                    className="w-4 h-4 rounded-[5px] inline-flex items-center justify-center text-[10px] font-semibold"
                    style={{ background: meta.badgeBg, color: meta.badgeText }}
                  >
                    {meta.short}
                  </span>
                  <span
                    className="text-[11px] font-medium tracking-wide"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {meta.name}
                  </span>
                </div>

                {status.loggedIn && (
                  <button
                    type="button"
                    onClick={() => void fetchPlaylists(provider)}
                    disabled={isLoading}
                    title={`刷新${meta.name}歌单`}
                    className="p-1 rounded-md transition-colors hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {isLoading ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                  </button>
                )}
              </div>

              {!status.loggedIn ? (
                <button
                  type="button"
                  onClick={() => openAuthModal(provider)}
                  className="w-full px-2.5 py-2 rounded-lg text-left text-[11.5px] transition-colors hover:bg-white/5 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  连接{meta.name}同步歌单…
                </button>
              ) : sortedList.length === 0 && !isLoading ? (
                <div className="px-2.5 py-1.5 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  暂无歌单
                </div>
              ) : (
                <div className="space-y-0.5">
                  {sortedList.map((pl) => {
                    const isActive =
                      activeView === 'playlist' && activePlaylist?.uid === pl.uid;
                    return (
                      <button
                        key={pl.uid}
                        type="button"
                        onClick={() => void selectPlaylist(pl)}
                        className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-left transition-colors cursor-pointer"
                        style={{
                          background: isActive ? 'var(--surface-2)' : 'transparent',
                          color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)'
                        }}
                      >
                        {pl.isLiked ? (
                          <Heart
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: meta.badgeText }}
                          />
                        ) : (
                          <Disc3 className="w-3.5 h-3.5 shrink-0 opacity-60" />
                        )}
                        <span className="text-[12.5px] truncate flex-1">{pl.name}</span>
                        {pl.trackCount > 0 && (
                          <span
                            className="text-[10.5px] tabular-nums shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {pl.trackCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </aside>
  );
}
