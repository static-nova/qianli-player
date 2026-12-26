import { prefersReducedMotion } from '@renderer/utils/view-transition';
import { useEffect, useState, type CSSProperties } from 'react';

interface CrossfadeImageProps {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  style?: CSSProperties;
  durationMs?: number;
  onError?: () => void;
}

/**
 * 双层叠化图片组件：切换封面或流光底图时保留上一张画面直至新图解码就绪，
 * 再平滑淡入覆盖，消除切歌瞬间的硬切与空白闪烁。
 */
export function CrossfadeImage({
  src,
  alt,
  className = 'relative w-full h-full',
  imgClassName = 'w-full h-full object-cover scale-[1.016]',
  style,
  durationMs = 420,
  onError
}: CrossfadeImageProps) {
  const [displayedSrc, setDisplayedSrc] = useState(src);
  const [incomingSrc, setIncomingSrc] = useState<string | null>(null);
  const [incomingReady, setIncomingReady] = useState(false);

  useEffect(() => {
    if (!src) {
      setDisplayedSrc('');
      setIncomingSrc(null);
      setIncomingReady(false);
      return;
    }
    if (!displayedSrc || prefersReducedMotion()) {
      setDisplayedSrc(src);
      setIncomingSrc(null);
      setIncomingReady(false);
      return;
    }
    if (src === displayedSrc) {
      setIncomingSrc(null);
      setIncomingReady(false);
      return;
    }
    setIncomingSrc(src);
    setIncomingReady(false);
  }, [src, displayedSrc]);

  useEffect(() => {
    if (!incomingSrc || !incomingReady) return;
    const timer = window.setTimeout(() => {
      setDisplayedSrc(incomingSrc);
      setIncomingSrc(null);
      setIncomingReady(false);
    }, durationMs + 40);
    return () => window.clearTimeout(timer);
  }, [incomingSrc, incomingReady, durationMs]);

  return (
    <div className={className} style={style}>
      {displayedSrc && (
        <img
          src={displayedSrc}
          alt={alt}
          decoding="async"
          onError={() => {
            if (!incomingSrc) onError?.();
          }}
          className={`absolute inset-0 ${imgClassName}`}
        />
      )}
      {incomingSrc && (
        <img
          key={incomingSrc}
          src={incomingSrc}
          alt={alt}
          decoding="async"
          onLoad={() => setIncomingReady(true)}
          onError={() => {
            setIncomingSrc(null);
            setIncomingReady(false);
            onError?.();
          }}
          className={`absolute inset-0 ${imgClassName}`}
          style={{
            opacity: incomingReady ? 1 : 0,
            transition: `opacity ${durationMs}ms var(--ease-apple-sheet)`
          }}
        />
      )}
    </div>
  );
}
