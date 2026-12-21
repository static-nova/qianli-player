import { hasProviderCapability, isOnlineProviderId } from '@shared/providers';
import { useEffect, useRef, useState } from 'react';
import { Disc3, Loader2, X } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';

const POPOVER_CLOSE_MS = 170;

/** Apple Music 风格添加到歌单图标（三道圆润横线 + 右下角加号，与底栏 1.7px 线宽等重） */
function DockPlaylistAddIcon() {
  return (
    <svg
      className="w-[16px] h-[16px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 7h12.5M4.5 12h12.5M4.5 17h7" />
      <path d="M17.2 13.8v6.4M14 17h6.4" />
    </svg>
  );
}

interface CollectPlaylistButtonProps {
  track: UnifiedTrack;
  align?: 'left' | 'right';
}

export function CollectPlaylistButton({
  track,
  align = 'left'
}: CollectPlaylistButtonProps) {
  const authStatuses = useAuthStore((s) => s.statuses);
  const playlists = useLibraryStore((s) => s.playlists);
  const collectingTrackUid = useLibraryStore((s) => s.collectingTrackUid);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const openAuthModal = useUiStore((s) => s.openAuthModal);

  const [open, setOpen] = useState(false);
  const { rendered: popoverRendered, stateAttr: popoverState } = usePresence(open, POPOVER_CLOSE_MS);
  const [brokenCoverMap, setBrokenCoverMap] = useState<Record<string, boolean>>({});
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpen(false);
  }, [track.uid]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (wrapRef.current && target && !wrapRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!isOnlineProviderId(track.provider) || !hasProviderCapability(track.provider, 'library.addToPlaylist')) {
    return null;
  }

  const onlineProvider = track.provider;
  const isCollecting = collectingTrackUid === track.uid;
  const providerStatus = authStatuses[onlineProvider];
  const providerLoggedIn = Boolean(providerStatus?.loggedIn && !providerStatus?.expired);
  const providerPlaylists = playlists[onlineProvider] ?? [];
  const list = providerPlaylists.filter((pl) => pl.provider === onlineProvider && pl.isMine && !pl.isLiked);

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        disabled={isCollecting}
        onClick={() => setOpen((v) => !v)}
        title="收藏到歌单"
        aria-label="收藏到歌单"
        aria-expanded={open}
        className="qianli-press-icon qianli-ripple w-8 h-8 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-50 cursor-pointer"
        style={{
          background: open ? 'var(--surface-2)' : 'transparent',
          color: open ? 'var(--am-accent-text)' : 'var(--text-secondary)'
        }}
      >
        {isCollecting ? (
          <Loader2 className="w-[15px] h-[15px] animate-spin" />
        ) : (
          <DockPlaylistAddIcon />
        )}
      </button>

      {popoverRendered && (
        <div
          data-state={popoverState}
          className={`am-popover am-glass-vibrancy absolute bottom-full mb-3 w-[256px] rounded-[14px] overflow-hidden z-30 ${
            align === 'left' ? 'left-0' : 'right-0'
          }`}
          style={{
            background: 'var(--modal-bg)',
            border: '1px solid var(--dock-border)',
            boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
          }}
        >
          <div
            className="px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold"
            style={{
              color: 'var(--text-primary)',
              borderBottom: '1px solid var(--divider)'
            }}
          >
            <span>收藏到歌单</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭歌单选择"
              className="qianli-press-icon qianli-ripple w-6 h-6 rounded-lg flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {!providerLoggedIn ? (
            <div className="p-4 text-center space-y-2.5">
              <p className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                请先登录账号后再收藏歌曲到歌单
              </p>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openAuthModal(onlineProvider);
                }}
                data-ripple="accent"
                className="qianli-press qianli-ripple h-8 px-4 rounded-xl text-[12px] font-medium cursor-pointer"
                style={{
                  background: 'var(--accent-btn-bg)',
                  color: 'var(--accent-btn-text)'
                }}
              >
                立即登录
              </button>
            </div>
          ) : list.length === 0 ? (
            <div className="p-4 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
              暂无可写入的自建歌单
            </div>
          ) : (
            <div className="max-h-[240px] overflow-y-auto thin-scroll p-1.5 space-y-0.5">
              {list.map((pl) => (
                <button
                  key={pl.uid}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    void addTrackToPlaylist(pl, track);
                  }}
                  className="qianli-press-row qianli-ripple w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer"
                >
                  <div
                    className="w-8 h-8 rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                    style={{ background: 'var(--surface-2)' }}
                  >
                    {pl.coverUrl && !brokenCoverMap[pl.uid] ? (
                      <img
                        src={pl.coverUrl}
                        alt=""
                        onError={() =>
                          setBrokenCoverMap((prev) =>
                            prev[pl.uid] ? prev : { ...prev, [pl.uid]: true }
                          )
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Disc3 className="w-4 h-4 opacity-50" style={{ color: 'var(--text-secondary)' }} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-[12.5px] font-medium truncate"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {pl.name}
                    </div>
                    <div className="text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {pl.trackCount} 首
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
