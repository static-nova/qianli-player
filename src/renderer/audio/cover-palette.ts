import type { ProviderId } from '@shared/types';

const FALLBACK_COLORS: Record<ProviderId, [string, string]> = {
  netease: ['#fb7185', '#6366f1'],
  qishui: ['#22d3ee', '#38bdf8']
};

export async function extractAmbientColors(
  coverUrl: string,
  provider: ProviderId = 'netease'
): Promise<[string, string]> {
  if (!coverUrl || typeof document === 'undefined' || typeof Image === 'undefined') {
    return FALLBACK_COLORS[provider];
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(FALLBACK_COLORS[provider]);
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let r1 = 0, g1 = 0, b1 = 0, c1 = 0;
        let r2 = 0, g2 = 0, b2 = 0, c2 = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (i < data.length / 2) {
            r1 += r; g1 += g; b1 += b; c1++;
          } else {
            r2 += r; g2 += g; b2 += b; c2++;
          }
        }
        const rgb1 = `rgb(${Math.round(r1 / Math.max(1, c1))}, ${Math.round(g1 / Math.max(1, c1))}, ${Math.round(b1 / Math.max(1, c1))})`;
        const rgb2 = `rgb(${Math.round(r2 / Math.max(1, c2))}, ${Math.round(g2 / Math.max(1, c2))}, ${Math.round(b2 / Math.max(1, c2))})`;
        resolve([rgb1, rgb2]);
      } catch {
        resolve(FALLBACK_COLORS[provider]);
      }
    };
    img.onerror = () => resolve(FALLBACK_COLORS[provider]);
    img.src = coverUrl;
  });
}
