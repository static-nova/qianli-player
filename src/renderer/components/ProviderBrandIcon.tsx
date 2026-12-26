import { useId } from 'react';
import type { OnlineProviderId } from '@shared/types';

interface ProviderBrandIconProps {
  provider: OnlineProviderId;
  size?: number;
  className?: string;
}

const NETEASE_SPIRAL_PATH =
  'M 14.98 5.72 C 14.82 5.04 14.28 4.76 13.68 4.76 C 13.02 4.76 12.54 5.47 12.74 6.22 L 13.98 10.87 C 14.36 12.31 13.38 13.92 12.22 13.92 C 11.04 13.92 10.16 12.98 10.16 11.78 C 10.16 10.02 11.46 8.72 13.12 8.72 C 15.62 8.72 17.56 10.28 17.56 12.36 C 17.56 15.36 15.07 17.80 12.00 17.80 C 8.91 17.80 6.40 15.29 6.40 12.20 A 5.60 5.60 0 0 1 9.42 7.23';

const QQ_NOTE_PATH =
  'M 9.1 5.0 C 11.7 5.0 14.3 4.6 16.5 3.6 C 15.8 6.0 14.3 7.6 12.2 8.4 L 15.4 14.4 C 16.6 16.3 15.6 19.0 12.6 19.6 C 9.8 20.2 7.6 18.5 7.7 16.2 C 7.8 14.0 10.0 12.7 12.7 13.3 L 9.1 5.0 Z';

/**
 * 网易云音乐与 QQ 音乐的等径内联矢量品牌图标（r=10.8，零外链）。
 */
export function ProviderBrandIcon({ provider, size = 18, className = '' }: ProviderBrandIconProps) {
  const uid = useId().replace(/:/g, '');

  if (provider === 'netease') {
    const bgId = `pb-ne-bg-${uid}`;
    const glowId = `pb-ne-glow-${uid}`;
    const rimId = `pb-ne-rim-${uid}`;
    const glyphId = `pb-ne-glyph-${uid}`;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        shapeRendering="geometricPrecision"
        className={`shrink-0 pointer-events-none block ${className}`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={bgId} x1="4" y1="2.2" x2="20" y2="21.8" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FF4D4A" />
            <stop offset="48%" stopColor="#F01E2E" />
            <stop offset="100%" stopColor="#C40A1D" />
          </linearGradient>
          <radialGradient id={glowId} cx="8.6" cy="6.4" r="10.4" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
            <stop offset="45%" stopColor="#FF9E99" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={rimId} x1="6" y1="1.5" x2="18" y2="22.5" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.38" />
            <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#5C000A" stopOpacity="0.32" />
          </linearGradient>
          <linearGradient id={glyphId} x1="12" y1="4.5" x2="12" y2="18.2" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#FFF1F2" />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r="10.8" fill={`url(#${bgId})`} />
        <circle cx="12" cy="12" r="10.8" fill={`url(#${glowId})`} />
        <circle
          cx="12"
          cy="12"
          r="8.45"
          stroke="#FFFFFF"
          strokeOpacity="0.085"
          strokeWidth="0.45"
        />
        <circle
          cx="12"
          cy="12"
          r="10.52"
          stroke={`url(#${rimId})`}
          strokeWidth="0.56"
        />
        <path
          d={NETEASE_SPIRAL_PATH}
          transform="translate(0 0.46)"
          stroke="#7A000C"
          strokeOpacity="0.24"
          strokeWidth="1.62"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={NETEASE_SPIRAL_PATH}
          stroke={`url(#${glyphId})`}
          strokeWidth="1.54"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  const bgId = `pb-qq-bg-${uid}`;
  const noteId = `pb-qq-note-${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`shrink-0 pointer-events-none block ${className}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFED33" />
          <stop offset="100%" stopColor="#FFCA00" />
        </linearGradient>
        <linearGradient id={noteId} x1="7" y1="3" x2="17" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1CE8BF" />
          <stop offset="52%" stopColor="#1ED280" />
          <stop offset="100%" stopColor="#14BE62" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="10.8" fill={`url(#${bgId})`} />
      <g transform="translate(0 0.5)">
        <path d={QQ_NOTE_PATH} fill="#D99B00" opacity="0.22" />
      </g>
      <path d={QQ_NOTE_PATH} fill={`url(#${noteId})`} />
    </svg>
  );
}
