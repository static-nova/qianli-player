import { hasProviderCapability, isOnlineProviderId, PROVIDER_META } from '@shared/providers';
import { getTrackShareUrl } from '@shared/share-url';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import {
  ChevronRight,
  Copy,
  Disc3,
  FolderPlus,
  Heart,
  Link2,
  ListPlus,
  ListStart,
  Play,
  Trash2,
  UserRound,
  X
} from 'lucide-react';
import type { UnifiedPlaylist, UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { canOpenDetail, useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';
import { copyTextToClipboard } from '@renderer/utils/clipboard';

export interface TrackContextMenuPayload {
  track: UnifiedTrack;
  x: number;
  y: number;
  /** full: 完整右键菜单；collect: 仅弹出收藏到歌单面板 */
  mode?: 'full' | 'collect';
  onPlay?: (track: UnifiedTrack) => void;
  onViewArtist?: (artistName: string, track: UnifiedTrack) => void;
  onViewAlbum?: (albumName: string, track: UnifiedTrack) => void;
  onRemoveFromPlaylist?: (track: UnifiedTrack) => void;
  onRemoveFromQueue?: (track: UnifiedTrack) => void;
}

interface TrackContextMenuStore {
  menu: TrackContextMenuPayload | null;
  openMenu(payload: TrackContextMenuPayload): void;
  closeMenu(): void;
}

export const useTrackContextMenuStore = create<TrackContextMenuStore>((set) => ({
  menu: null,
  openMenu(menu) {
    set({ menu });
  },
  closeMenu() {
    set({ menu: null });
  }
}));

export function openTrackContextMenu(payload: TrackContextMenuPayload): void {
  useTrackContextMenuStore.getState().openMenu(payload);
}

export function closeTrackContextMenu(): void {
  useTrackContextMenuStore.getState().closeMenu();
}

const VIEWPORT_PADDING = 8;
const SUBMENU_WIDTH = 228;

interface TrackContextMenuProps {
  /** 可选受控模式：未传时自动读取全局右键菜单状态 */
  payload?: TrackContextMenuPayload | null;
  onClose?: () => void;
}

export function TrackContextMenu({ payload, onClose }: TrackContextMenuProps = {}) {
  const storeMenu = useTrackContextMenuStore((s) => s.menu);
  const closeStoreMenu = useTrackContextMenuStore((s) => s.closeMenu);

  const isControlled = payload !== undefined;
  const currentMenu = isControlled ? payload : storeMenu;
  const lastMenu = useRef(currentMenu);
  const presence = usePresence(Boolean(currentMenu), 140);
  useLayoutEffect(() => {
    if (currentMenu || !presence.rendered) lastMenu.current = currentMenu;
  }, [currentMenu, presence.rendered]);
  const handleClose = isControlled ? (onClose ?? (() => {})) : closeStoreMenu;

  const authStatuses = useAuthStore((s) => s.statuses);
  const playlists = useLibraryStore((s) => s.playlists);
  const likedIds = useLibraryStore((s) => s.likedIds);
  const toggleLikeTrack = useLibraryStore((s) => s.toggleLikeTrack);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const openArtist = useLibraryStore((s) => s.openArtist);
  const openAlbum = useLibraryStore((s) => s.openAlbum);

  const playTrack = usePlayerStore((s) => s.playTrack);
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [submenuFlipLeft, setSubmenuFlipLeft] = useState(false);
  const [submenuFlipUp, setSubmenuFlipUp] = useState(false);
  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});

  const submenu = usePresence(Boolean(currentMenu && submenuOpen), 130);

  useEffect(() => {
    setSubmenuOpen(false);
  }, [currentMenu]);

  // 动态防溢出窗口边缘定位
  useLayoutEffect(() => {
    if (!currentMenu) return;
    const el = menuRef.current;
    const width = el?.offsetWidth || (currentMenu.mode === 'collect' ? 236 : 212);
    const height = el?.offsetHeight || (currentMenu.mode === 'collect' ? 240 : 340);
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const clampedLeft = Math.max(
      VIEWPORT_PADDING,
      Math.min(currentMenu.x, vw - width - VIEWPORT_PADDING)
    );
    const clampedTop = Math.max(
      VIEWPORT_PADDING,
      Math.min(currentMenu.y, vh - height - VIEWPORT_PADDING)
    );

    setPosition({ left: clampedLeft, top: clampedTop });
    setSubmenuFlipLeft(clampedLeft + width + SUBMENU_WIDTH + 14 > vw);
    setSubmenuFlipUp(clampedTop + height / 2 > vh / 2);
  }, [currentMenu, presence.rendered]);

  // 点击外部、滚动、窗口失焦/缩放或 Escape 时自动关闭
  useEffect(() => {
    if (!currentMenu) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && !menuRef.current.contains(target)) {
        handleClose();
      }
    };
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) {
        return;
      }
      handleClose();
    };
    const onWindowChange = () => handleClose();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onWindowChange);
    window.addEventListener('blur', onWindowChange);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onWindowChange);
      window.removeEventListener('blur', onWindowChange);
      document.removeEventListener('keydown', onKeyDown);
      if (submenuCloseTimerRef.current) {
        clearTimeout(submenuCloseTimerRef.current);
        submenuCloseTimerRef.current = null;
      }
    };
  }, [currentMenu, handleClose]);

  const activeMenu = currentMenu ?? lastMenu.current;
  if (!presence.rendered || !activeMenu) return null;
  const origin = {
    '--menu-ox': `${activeMenu.x - position.left}px`,
    '--menu-oy': `${activeMenu.y - position.top}px`
  };


  const { track } = activeMenu;
  const isLocal = track.provider === 'local';
  const onlineProvider = isOnlineProviderId(track.provider) ? track.provider : null;
  const canLike = hasProviderCapability(track.provider, 'library.toggleLike');
  const canCollect = hasProviderCapability(track.provider, 'library.addToPlaylist');
  const canRemove = activeMenu.onRemoveFromPlaylist && hasProviderCapability(track.provider, 'library.removeFromPlaylist');
  const shareUrl = getTrackShareUrl(track.provider, track.id);
  const meta = PROVIDER_META[track.provider];
  const isLiked = onlineProvider ? (likedIds[onlineProvider] ?? []).includes(track.id) : false;
  const providerStatus = onlineProvider ? authStatuses[onlineProvider] : null;
  const providerLoggedIn = Boolean(providerStatus?.loggedIn && !providerStatus?.expired);
  const writablePlaylists: UnifiedPlaylist[] = onlineProvider
    ? (playlists[onlineProvider] ?? []).filter((pl) => pl.provider === onlineProvider && pl.isMine && !pl.isLiked)
    : [];
  const primaryArtist = track.artists.find((a) => a.trim().length > 0)?.trim() ?? '';
  const albumName = track.album?.trim() ?? '';

  const openSubmenu = () => {
    if (submenuCloseTimerRef.current) {
      clearTimeout(submenuCloseTimerRef.current);
      submenuCloseTimerRef.current = null;
    }
    setSubmenuOpen(true);
  };

  const scheduleCloseSubmenu = () => {
    if (submenuCloseTimerRef.current) clearTimeout(submenuCloseTimerRef.current);
    submenuCloseTimerRef.current = setTimeout(() => {
      setSubmenuOpen(false);
    }, 120);
  };

  const handlePlay = () => {
    handleClose();
    if (activeMenu.onPlay) activeMenu.onPlay(track);
    else void playTrack(track);
  };

  const handlePlayNext = () => {
    handleClose();
    playNextInQueue(track);
  };

  const handleEnqueue = () => {
    handleClose();
    addToQueue(track);
  };

  const handleToggleLike = () => {
    handleClose();
    void toggleLikeTrack(track);
  };

  const handleCollectTo = (playlist: UnifiedPlaylist) => {
    handleClose();
    void addTrackToPlaylist(playlist, track);
  };

  const handleViewArtist = () => {
    const artistId = track.artistIds?.[0];
    if (!canOpenDetail(track.provider, 'artist', artistId)) return;
    handleClose();
    if (activeMenu.onViewArtist) {
      activeMenu.onViewArtist(primaryArtist, track);
    } else if (artistId) {
      setQueueOpen(false);
      void openArtist(artistId, track.provider);
    }
  };

  const handleViewAlbum = () => {
    const albumId = track.albumId;
    if (!canOpenDetail(track.provider, 'album', albumId)) return;
    handleClose();
    if (activeMenu.onViewAlbum) {
      activeMenu.onViewAlbum(albumName, track);
    } else if (albumId) {
      setQueueOpen(false);
      void openAlbum(albumId, track.provider);
    }
  };

  const handleCopyTitle = async () => {
    handleClose();
    const ok = await copyTextToClipboard(track.title);
    showToast(ok ? `已复制歌名 · ${track.title}` : '复制失败，请稍后重试');
  };

  const handleCopyLink = async () => {
    handleClose();
    const ok = await copyTextToClipboard(shareUrl);
    showToast(ok ? `已复制${meta.shortName}歌曲链接` : '复制失败，请稍后重试');
  };

  const renderPlaylistList = () => {
    if (!providerLoggedIn) {
      return (
        <div className="p-3.5 text-center space-y-2.5">
          <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            请先登录{meta.shortName}账号后再收藏到歌单
          </p>
          <button
            type="button"
            onClick={() => {
              handleClose();
              if (onlineProvider) openAuthModal(onlineProvider);
            }}
            data-ripple="accent"
            className="qianli-press qianli-ripple h-7 px-3.5 rounded-lg text-[11.5px] font-medium cursor-pointer"
            style={{
              background: 'var(--accent-btn-bg)',
              color: 'var(--accent-btn-text)'
            }}
          >
            立即登录
          </button>
        </div>
      );
    }

    if (writablePlaylists.length === 0) {
      return (
        <div className="p-3.5 text-center text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
          暂无可写入的自建歌单
        </div>
      );
    }

    return (
      <div className="max-h-[min(260px,55vh)] overflow-y-auto thin-scroll p-1 space-y-0.5">
        {writablePlaylists.map((pl) => (
          <button
            key={pl.uid}
            type="button"
            role="menuitem"
            onClick={() => handleCollectTo(pl)}
            className="qianli-press-row qianli-ripple w-full px-2 py-1.5 rounded-lg flex items-center gap-2 text-left cursor-pointer"
          >
            <div
              className="w-7 h-7 rounded-md overflow-hidden shrink-0 flex items-center justify-center"
              style={{ background: 'var(--surface-2)' }}
            >
              {pl.coverUrl && !brokenCovers[pl.uid] ? (
                <img
                  src={pl.coverUrl}
                  alt=""
                  onError={() =>
                    setBrokenCovers((prev) => (prev[pl.uid] ? prev : { ...prev, [pl.uid]: true }))
                  }
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3 className="w-3.5 h-3.5 opacity-55" style={{ color: 'var(--text-secondary)' }} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                {pl.name}
              </div>
              <div className="text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {pl.trackCount} 首
              </div>
            </div>
          </button>
        ))}
      </div>
    );
  };

  if (activeMenu.mode === 'collect') {
    if (!canCollect) return null;
    return (
      <div
        ref={menuRef}
        inert={!currentMenu}
        data-state={presence.stateAttr}
        role="menu"
        aria-label={`收藏 ${track.title} 到歌单`}
        onContextMenu={(e) => e.preventDefault()}
        className="fixed z-[60] w-[236px] rounded-[13px] overflow-hidden am-glass-vibrancy glaze-menu-panel"
        style={{
          ...origin, left: position.left,
          top: position.top,
          background: 'var(--modal-bg)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
        }}
      >
        <div
          className="px-3 py-2 flex items-center justify-between gap-2 text-[12px] font-semibold"
          style={{
            color: 'var(--text-primary)',
            borderBottom: '1px solid var(--divider)'
          }}
        >
          <span className="truncate">收藏到歌单</span>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭"
            className="qianli-press-icon w-5 h-5 rounded-md flex items-center justify-center acrylic-hover cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        {renderPlaylistList()}
      </div>
    );
  }

  return (
    <div
      ref={menuRef}
      inert={!currentMenu}
      data-state={presence.stateAttr}
      role="menu"
      aria-label={`${track.title} 操作菜单`}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[60] w-[214px] rounded-[13px] p-1.5 am-glass-vibrancy glaze-menu-panel"
      style={{
        ...origin, left: position.left,
        top: position.top,
        background: 'var(--modal-bg)',
        border: '1px solid var(--dock-border)',
        boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
      }}
    >
      {/* 曲目标题摘要 */}
      <div
        className="px-2.5 py-1.5 mb-1"
        style={{ borderBottom: '1px solid var(--divider)' }}
      >
        <div className="text-[12px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
          {track.title}
        </div>
        <div className="text-[10.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
          {track.artists.join(' / ') || '未知歌手'}
        </div>
      </div>

      {/* 播控分组 */}
      <div className="space-y-0.5">
        <button
          type="button"
          role="menuitem"
          onClick={handlePlay}
          className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          <Play className="w-3.5 h-3.5 shrink-0 fill-current" style={{ color: 'var(--text-secondary)' }} />
          <span>立即播放</span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={handlePlayNext}
          className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          <ListStart className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
          <span>下一首播放</span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={handleEnqueue}
          className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          <ListPlus className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
          <span>加入队尾</span>
        </button>
      </div>

      {(canLike || canCollect || canRemove || activeMenu.onRemoveFromQueue) && (
        <>
          <div className="my-1" style={{ borderTop: '1px solid var(--divider)' }} />

          {/* 喜欢与歌单收藏分组（本地曲目隐藏在线专属能力） */}
          <div className="space-y-0.5">
            {canLike && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleToggleLike}
                  className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Heart
                    className={`w-3.5 h-3.5 shrink-0 ${isLiked ? 'fill-current' : ''}`}
                    style={{ color: isLiked ? 'var(--heart-red)' : 'var(--text-secondary)' }}
                  />
                  <span>{isLiked ? '取消喜欢' : '喜欢'}</span>
                </button>
            )}
            {canCollect && (
                <div
                  className="relative"
                  onMouseEnter={openSubmenu}
                  onMouseLeave={scheduleCloseSubmenu}
                >
                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={submenuOpen}
                    onClick={() => setSubmenuOpen((v) => !v)}
                    className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[12px] cursor-pointer"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <FolderPlus className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                      <span className="truncate">收藏到歌单</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  </button>

                  {submenu.rendered && (
                    <div
                      role="menu"
                      aria-label="选择目标歌单"
                      inert={!submenuOpen || !currentMenu}
                      data-state={submenu.stateAttr}
                      data-side={submenuFlipLeft ? 'left' : 'right'}
                      onMouseEnter={openSubmenu}
                      onMouseLeave={scheduleCloseSubmenu}
                      className={`absolute w-[228px] rounded-[13px] overflow-hidden am-glass-vibrancy glaze-menu-panel ${
                        submenuFlipUp ? 'bottom-0' : 'top-0'
                      } ${submenuFlipLeft ? 'right-full mr-1.5' : 'left-full ml-1.5'}`}
                      style={{
                        transformOrigin: `${submenuFlipLeft ? 'right' : 'left'} ${submenuFlipUp ? 'bottom' : 'top'}`,
                        background: 'var(--modal-bg)',
                        border: '1px solid var(--dock-border)',
                        boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
                      }}
                    >
                      {renderPlaylistList()}
                    </div>
                  )}
                </div>
            )}

            {canRemove && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const fn = activeMenu.onRemoveFromPlaylist;
                  handleClose();
                  fn?.(track);
                }}
                className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
                style={{ color: 'var(--heart-red)' }}
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>从歌单移除</span>
              </button>
            )}

            {activeMenu.onRemoveFromQueue && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const fn = activeMenu.onRemoveFromQueue;
                  handleClose();
                  fn?.(track);
                }}
                className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
                style={{ color: 'var(--heart-red)' }}
              >
                <X className="w-3.5 h-3.5 shrink-0" />
                <span>从播放列表移除</span>
              </button>
            )}
          </div>
        </>
      )}

      {!isLocal && (
        <>
          <div className="my-1" style={{ borderTop: '1px solid var(--divider)' }} />

          {/* 歌手 / 专辑跳转分组 */}
          <div className="space-y-0.5">
            <button
              type="button"
              role="menuitem"
              disabled={!canOpenDetail(track.provider, 'artist', track.artistIds?.[0])}
              onClick={handleViewArtist}
              className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{ color: 'var(--text-primary)' }}
            >
              <UserRound className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
              <span className="truncate">查看歌手</span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={!canOpenDetail(track.provider, 'album', track.albumId)}
              onClick={handleViewAlbum}
              className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{ color: 'var(--text-primary)' }}
            >
              <Disc3 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
              <span className="truncate">查看专辑</span>
            </button>
          </div>
        </>
      )}

      <div className="my-1" style={{ borderTop: '1px solid var(--divider)' }} />

      {/* 复制信息分组 */}
      <div className="space-y-0.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => void handleCopyTitle()}
          className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          <Copy className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
          <span>复制歌名</span>
        </button>

        {shareUrl && (
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleCopyLink()}
            className="qianli-press-row qianli-ripple w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12px] cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
            <span>复制{meta.shortName}链接</span>
          </button>
        )}
      </div>
    </div>
  );
}
