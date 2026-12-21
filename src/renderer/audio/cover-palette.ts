const FALLBACK_COLORS: [string, string] = ['#38bdf8', '#0284c7'];
const EXTRACT_TIMEOUT_MS = 5000;

function toHexChannel(value: number): string {
  const clamped = Math.min(255, Math.max(0, Math.round(value)));
  return clamped.toString(16).padStart(2, '0');
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${toHexChannel(r)}${toHexChannel(g)}${toHexChannel(b)}`;
}

/**
 * 为网易云与 QQ 音乐图片追加独立尺寸/参数，避免命中页面普通 <img> 的非 CORS 缓存条目导致 canvas 污染/加载失败
 */
function buildCorsSafeCoverUrl(coverUrl: string): string {
  try {
    const parsed = new URL(coverUrl);
    if (parsed.hostname.endsWith('music.126.net')) {
      parsed.searchParams.set('param', '120y120');
      return parsed.toString();
    }
    if (parsed.hostname.endsWith('gtimg.cn') || parsed.hostname.endsWith('qpic.cn')) {
      if (parsed.pathname.includes('R300x300')) {
        parsed.pathname = parsed.pathname.replace('R300x300', 'R150x150');
        return parsed.toString();
      }
      parsed.searchParams.set('cors', '1');
      return parsed.toString();
    }
    return coverUrl;
  } catch {
    return coverUrl;
  }
}

export async function extractAmbientColors(
  coverUrl: string,
  signal?: AbortSignal
): Promise<[string, string]> {
  if (
    !coverUrl ||
    signal?.aborted ||
    typeof document === 'undefined' ||
    typeof Image === 'undefined'
  ) {
    return FALLBACK_COLORS;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (colors: [string, string]) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', onAbort);
      img.onload = null;
      img.onerror = null;
      img.src = '';
      resolve(colors);
    };

    const onAbort = () => finish(FALLBACK_COLORS);
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(FALLBACK_COLORS), EXTRACT_TIMEOUT_MS);

    img.onload = () => {
      if (settled || signal?.aborted) {
        finish(FALLBACK_COLORS);
        return;
      }
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(FALLBACK_COLORS);
          return;
        }
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let r1 = 0;
        let g1 = 0;
        let b1 = 0;
        let c1 = 0;
        let r2 = 0;
        let g2 = 0;
        let b2 = 0;
        let c2 = 0;
        const half = data.length / 2;

        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 32) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          if (i < half) {
            r1 += r;
            g1 += g;
            b1 += b;
            c1++;
          } else {
            r2 += r;
            g2 += g;
            b2 += b;
            c2++;
          }
        }

        if (c1 === 0 && c2 === 0) {
          finish(FALLBACK_COLORS);
          return;
        }

        const hex1 =
          c1 > 0 ? rgbToHex(r1 / c1, g1 / c1, b1 / c1) : rgbToHex(r2 / c2, g2 / c2, b2 / c2);
        const hex2 =
          c2 > 0 ? rgbToHex(r2 / c2, g2 / c2, b2 / c2) : rgbToHex(r1 / c1, g1 / c1, b1 / c1);
        finish([hex1, hex2]);
      } catch {
        finish(FALLBACK_COLORS);
      }
    };

    img.onerror = () => finish(FALLBACK_COLORS);
    img.src = buildCorsSafeCoverUrl(coverUrl);
  });
}
