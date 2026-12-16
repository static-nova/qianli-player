import { useState } from 'react';
import { Music2, Play, Plus } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';

interface TrackRowProps {
  track: UnifiedTrack;
  index: number;
  isCurrent: boolean;
  isPlaying: boolean;
  onPlay: () => void;
  onEnqueue: () => void;
  showSourceBadge?: boolean;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function TrackRow({
  track,
  index,
  isCurrent,
  isPlaying,
  onPlay,
  onEnqueue,
  showSourceBadge = true
}: TrackRowProps) {
  const [imgError, setImgError] = useState(false);
  const isNetease = track.provider === 'netease';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onPlay}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay();
        }
      }}
      className={`group flex items-center gap-3 px-3 py-2 rounded-xl transition-colors cursor-pointer ${
        !track.playable ? 'opacity-50' : ''
      }`}
      style={{
        background: isCurrent ? 'var(--surface-2)' : undefined
      }}
      onMouseEnter={(e) => {
        if (!isCurrent) e.currentTarget.style.background = 'var(--surface-hover)';
      }}
      onMouseLeave={(e) => {
        if (!isCurrent) e.currentTarget.style.background = 'transparent';
      }}
    >
      {/* 序号 / 播放动效 */}
      <div className="w-7 shrink-0 flex items-center justify-center">
        {isCurrent && isPlaying ? (
          <div className="flex items-end gap-[2.5px] h-3.5" aria-label="正在播放">
            <span
              className="w-[2.5px] h-full rounded-full eq-bar-1"
              style={{ background: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)' }}
            />
            <span
              className="w-[2.5px] h-full rounded-full eq-bar-2"
              style={{ background: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)' }}
            />
            <span
              className="w-[2.5px] h-full rounded-full eq-bar-3"
              style={{ background: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)' }}
            />
          </div>
        ) : (
          <>
            <span
              className={`text-[12px] tabular-nums group-hover:hidden ${
                isCurrent ? 'font-semibold' : ''
              }`}
              style={{ color: isCurrent ? 'var(--text-primary)' : 'var(--text-muted)' }}
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <Play
              className="w-3.5 h-3.5 hidden group-hover:block fill-current"
              style={{ color: 'var(--text-primary)' }}
            />
          </>
        )}
      </div>

      {/* 封面缩略图 */}
      <div
        className="w-9 h-9 rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
        style={{ background: 'var(--surface-1)' }}
      >
        {track.coverUrl && !imgError ? (
          <img
            src={track.coverUrl}
            alt={track.title}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <Music2 className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
        )}
      </div>

      {/* 曲名、微徽章与歌手专辑 */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="text-[13.5px] font-medium truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            {track.title}
          </span>

          {showSourceBadge && (
            <span
              className="text-[10px] px-1.5 py-[1px] rounded-md font-medium shrink-0"
              style={{
                background: isNetease ? 'var(--badge-netease-bg)' : 'var(--badge-qishui-bg)',
                color: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)'
              }}
            >
              {isNetease ? '网易云' : '汽水'}
            </span>
          )}

          {track.isPreviewOnly && (
            <span
              className="text-[10px] px-1.5 py-[1px] rounded-md font-medium shrink-0"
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
              className="text-[10px] px-1.5 py-[1px] rounded-md shrink-0"
              style={{
                background: 'var(--pill-bg)',
                color: 'var(--text-muted)'
              }}
            >
              暂无版权
            </span>
          )}
        </div>

        <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
          {track.artists.join(' / ') || '未知歌手'}
          {track.album ? ` · ${track.album}` : ''}
        </div>
      </div>

      {/* 悬浮加入队列按钮 */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onEnqueue();
        }}
        title="加入混排队列"
        aria-label={`将 ${track.title} 加入混排队列`}
        className="w-7 h-7 rounded-lg flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity acrylic-hover shrink-0 cursor-pointer"
        style={{ color: 'var(--text-secondary)' }}
      >
        <Plus className="w-3.5 h-3.5" />
      </button>

      {/* 时长 */}
      <span
        className="w-11 text-right text-[12px] tabular-nums shrink-0"
        style={{ color: 'var(--text-muted)' }}
      >
        {formatDuration(track.durationMs)}
      </span>
    </div>
  );
}
