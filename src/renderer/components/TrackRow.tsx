import { hasProviderCapability, PROVIDER_META } from '@shared/providers';
import { memo, useState, type MouseEvent } from 'react';
import { FolderPlus, Heart, Music2, Play, Plus } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { formatDuration } from '@renderer/utils/format';
import { canOpenDetail, useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';

interface TrackRowProps {
  track: UnifiedTrack;
  index: number;
  selected?: boolean;
  onSelectRow?: (index: number, range: boolean) => void;
  isCurrent: boolean;
  isPlaying: boolean;
  isLiked?: boolean;
  metaLabel?: string;
  hideAlbumColumn?: boolean;
  onOpenAlbum?: (track: UnifiedTrack) => void;
  onPlay: (track: UnifiedTrack) => void;
  onEnqueue: (track: UnifiedTrack) => void;
  onToggleLike?: (track: UnifiedTrack) => void;
  onCollect?: (track: UnifiedTrack, e: MouseEvent<HTMLButtonElement>) => void;
  onContextMenu?: (track: UnifiedTrack, e: MouseEvent<HTMLDivElement>) => void;
}

export const TrackRow = memo(function TrackRow({
  track,
  index,
  selected, onSelectRow,
  isCurrent,
  isPlaying,
  isLiked = false,
  metaLabel,
  hideAlbumColumn = false,
  onOpenAlbum,
  onPlay,
  onEnqueue,
  onToggleLike,
  onCollect,
  onContextMenu
}: TrackRowProps) {
  const [brokenCoverUrl, setBrokenCoverUrl] = useState<string | null>(null);
  const missing = usePlayerStore(s => s.missingLocalUid === track.uid);
  const showCover = Boolean(track.coverUrl) && brokenCoverUrl !== track.coverUrl;
  const meta = PROVIDER_META[track.provider];
  const albumName = track.album?.trim() ?? '';
  const albumId = track.albumId?.trim() ?? '';
  const canOpenAlbum = albumName && canOpenDetail(track.provider, 'album', albumId);
  const isAlbumClickable = canOpenAlbum && selected === undefined;

  const handleAlbumClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (onSelectRow && (selected !== undefined || e.ctrlKey || e.metaKey || e.shiftKey)) {
      return;
    }
    e.stopPropagation();
    if (onOpenAlbum) {
      onOpenAlbum(track);
      return;
    }
    void useLibraryStore.getState().openAlbum(albumId, track.provider);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      data-current={isCurrent ? 'true' : 'false'}
      aria-pressed={selected}
      style={
        selected
          ? {
              background: 'var(--am-accent-soft)',
              boxShadow: 'inset 0 0 0 1px var(--am-accent-border)'
            }
          : undefined
      }
      onClick={e => {
        if (onSelectRow && (selected !== undefined || e.ctrlKey || e.metaKey || e.shiftKey)) {
          onSelectRow(index, e.shiftKey);
        } else onPlay(track);
      }}
      onContextMenu={(e) => {
        if (!onContextMenu) return;
        e.preventDefault();
        onContextMenu(track, e);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (onSelectRow && selected !== undefined) onSelectRow(index, e.shiftKey);
          else onPlay(track);
        }
      }}
      className={`qianli-press-row am-track-zebra qianli-ripple group h-[52px] flex items-center gap-3 px-3 rounded-[8px] cursor-pointer ${
        !track.playable ? 'opacity-50' : ''
      }`}
    >
      {/* 序号 / 播放动效 */}
      <div className="w-7 shrink-0 flex items-center justify-center">
        {selected !== undefined ? (
          <input
            type="checkbox"
            readOnly
            checked={selected}
            aria-label={'选择' + track.title}
            className="am-checkbox pointer-events-none"
          />
        ) : isCurrent && isPlaying ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              usePlayerStore.getState().togglePlay();
            }}
            title="暂停"
            aria-label={`暂停 ${track.title}`}
            className="qianli-press-icon w-7 h-7 rounded-[7px] flex items-center justify-center cursor-pointer"
          >
            <span className="flex items-end gap-[2.5px] h-3.5" aria-hidden="true">
              <span
                className="w-[2.5px] h-full rounded-full eq-bar-1"
                style={{ background: 'var(--am-accent)' }}
              />
              <span
                className="w-[2.5px] h-full rounded-full eq-bar-2"
                style={{ background: 'var(--am-accent)' }}
              />
              <span
                className="w-[2.5px] h-full rounded-full eq-bar-3"
                style={{ background: 'var(--am-accent)' }}
              />
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              if (isCurrent) {
                e.stopPropagation();
                usePlayerStore.getState().togglePlay();
              }
            }}
            title={isCurrent ? '继续播放' : '播放'}
            aria-label={isCurrent ? `继续播放 ${track.title}` : `播放 ${track.title}`}
            data-btn="icon"
            className="glaze-hover-swap qianli-press-icon w-7 h-7 rounded-[7px] flex items-center justify-center cursor-pointer"
          >
            <span
              className={`text-[12px] tabular-nums ${
                isCurrent ? 'font-semibold' : ''
              }`}
              style={{ color: isCurrent ? 'var(--am-accent-text)' : 'var(--text-muted)' }}
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <Play
              className="w-3.5 h-3.5 fill-current"
              style={{ color: 'var(--am-accent)' }}
            />
          </button>
        )}
      </div>

      {/* 封面缩略图（Apple Music 6px 紧凑圆角与细内描边） */}
      <div
        className="w-10 h-10 rounded-[6px] overflow-hidden shrink-0 flex items-center justify-center"
        style={{
          background: 'var(--surface-1)',
          boxShadow: 'inset 0 0 0 1px var(--artwork-ring)'
        }}
      >
        {showCover ? (
          <img
            src={track.coverUrl}
            alt={track.title}
            loading="lazy"
            onError={() => setBrokenCoverUrl(track.coverUrl)}
            className="w-full h-full object-cover"
          />
        ) : (
          <Music2 className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
        )}
      </div>

      {/* 曲名、微徽章与歌手 */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`text-[13px] tracking-[-0.006em] truncate ${
              isCurrent ? 'font-semibold' : 'font-medium'
            }`}
            style={{ color: isCurrent ? 'var(--am-accent-text)' : 'var(--text-primary)' }}
          >
            {track.title}
          </span>

          <span
              className="text-[9.5px] px-1.5 py-[1px] rounded-[5px] font-medium shrink-0"
              style={{
                background: meta.badgeBg,
                color: meta.badgeText
              }}
            >
              {meta.shortName}
            </span>

          {track.isPreviewOnly && (
            <span
              className="text-[9.5px] px-1.5 py-[1px] rounded-[5px] font-medium shrink-0"
              style={{
                background: 'var(--badge-preview-bg)',
                color: 'var(--badge-preview-text)'
              }}
            >
              试听
            </span>
          )}

          {!track.playable && (
            <span
              className="text-[9.5px] px-1.5 py-[1px] rounded-[5px] shrink-0"
              style={{
                background: 'var(--pill-bg)',
                color: 'var(--text-muted)'
              }}
            >
              暂无版权
            </span>
          )}
        </div>

        <div
          className="flex items-center min-w-0 text-[11.5px] mt-0.5"
          style={{ color: 'var(--text-secondary)' }}
        >
          {missing && <button type="button" data-btn="ghost" className="mr-2 shrink-0 underline cursor-pointer"
            onClick={e => { e.stopPropagation(); void useLibraryStore.getState().rescanLocalLibrary(); }}>文件不可用 · 重新扫描</button>}
          <span className="truncate">{track.artists.join(' / ') || '未知歌手'}{track.localFolderName && ' · ' + track.localFolderName}</span>
          {!hideAlbumColumn && albumName ? (
            <span className="md:hidden inline-flex items-center min-w-0 shrink">
              <span className="mx-1 shrink-0" aria-hidden="true">·</span>
              {isAlbumClickable ? (
                <button
                  type="button"
                  data-btn="ghost"
                  data-album-trigger="inline"
                  onClick={handleAlbumClick}
                  title={`打开专辑 · ${albumName}`}
                  aria-label={`打开专辑 ${albumName}`}
                  className="truncate text-left rounded-[4px] hover:underline hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {albumName}
                </button>
              ) : (
                <span className="truncate">{albumName}</span>
              )}
            </span>
          ) : null}
        </div>
      </div>

      {/* 宽屏独立专辑列（贴近 Apple Music macOS 表格列结构） */}
      {!hideAlbumColumn && (
        <div
          className="hidden md:flex items-center w-[26%] lg:w-[28%] shrink-0 text-[12px] pr-2 min-w-0"
          style={{ color: 'var(--text-secondary)' }}
        >
          {isAlbumClickable ? (
            <button
              type="button"
              data-btn="ghost"
              data-album-trigger="column"
              onClick={handleAlbumClick}
              title={`打开专辑 · ${albumName}`}
              aria-label={`打开专辑 ${albumName}`}
              className="max-w-full truncate text-left py-1 rounded-[4px] hover:underline hover:text-[var(--text-primary)] cursor-pointer"
            >
              {albumName}
            </button>
          ) : (
            <span className="truncate" title={albumName || undefined}>
              {albumName || '—'}
            </span>
          )}
        </div>
      )}

      {/* 行内操作区：红心喜欢、收藏到歌单（仅在线曲目）、加入播放队列 */}
      <div className="flex items-center gap-0.5 shrink-0">
        {hasProviderCapability(track.provider, 'library.toggleLike') && onToggleLike && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleLike(track);
            }}
            title={isLiked ? '取消喜欢' : '喜欢'}
            aria-label={isLiked ? `取消喜欢 ${track.title}` : `喜欢 ${track.title}`}
            aria-pressed={isLiked}
            data-btn="icon"
            className={`qianli-press-icon qianli-ripple w-7 h-7 rounded-[7px] flex items-center justify-center acrylic-hover shrink-0 cursor-pointer ${
              isLiked ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
            }`}
            style={{ color: isLiked ? 'var(--heart-red)' : 'var(--text-secondary)' }}
          >
            <Heart
              className={`w-3.5 h-3.5 ${isLiked ? 'fill-current qianli-heart-pop' : ''}`}
              strokeWidth={1.85}
            />
          </button>
        )}

        {hasProviderCapability(track.provider, 'library.addToPlaylist') && onCollect && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCollect(track, e);
            }}
            title="收藏到歌单"
            aria-label={`将 ${track.title} 收藏到歌单`}
            data-btn="icon"
            className="qianli-press-icon qianli-ripple w-7 h-7 rounded-[7px] flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 acrylic-hover shrink-0 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEnqueue(track);
          }}
          title="加入播放队列"
          aria-label={`将 ${track.title} 加入播放队列`}
          data-btn="icon"
          className="qianli-press-icon qianli-ripple w-7 h-7 rounded-[7px] flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 acrylic-hover shrink-0 cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 时长与可选元标签 */}
      {metaLabel && (
        <span
          className="hidden sm:inline-block text-[11px] tabular-nums shrink-0"
          style={{ color: 'var(--text-muted)' }}
        >
          {metaLabel}
        </span>
      )}

      <span
        className="w-11 text-right text-[12px] tabular-nums shrink-0"
        style={{ color: 'var(--text-muted)' }}
      >
        {formatDuration(track.durationMs)}
      </span>
    </div>
  );
});
