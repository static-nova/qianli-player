import { memo, useState } from 'react';
import { Disc3, Music2 } from 'lucide-react';

interface TrackArtworkProps {
  src?: string | null;
  alt: string;
  className?: string;
  imgClassName?: string;
  fallback?: 'music' | 'disc';
  iconClassName?: string;
  lazy?: boolean;
}

/**
 * 可复用封面图片组件：自带异步解码、懒加载与加载失败降级图标，
 * 避免每个视图维护独立的 brokenCovers 字典。
 */
export const TrackArtwork = memo(function TrackArtwork({
  src,
  alt,
  className = 'w-full h-full flex items-center justify-center',
  imgClassName = 'w-full h-full object-cover scale-[1.016]',
  fallback = 'music',
  iconClassName = 'w-4 h-4 opacity-45',
  lazy = true
}: TrackArtworkProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const validSrc = src && failedSrc !== src ? src : '';

  if (!validSrc) {
    return (
      <div className={className} style={{ background: 'var(--surface-2)' }}>
        {fallback === 'disc' ? (
          <Disc3 className={iconClassName} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
        ) : (
          <Music2 className={iconClassName} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
        )}
      </div>
    );
  }

  return (
    <img
      src={validSrc}
      alt={alt}
      loading={lazy ? 'lazy' : 'eager'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(validSrc)}
      className={imgClassName}
    />
  );
});
