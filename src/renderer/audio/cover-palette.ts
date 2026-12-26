const FALLBACK_COLORS: [string, string] = ['#38bdf8', '#0284c7'];
const EXTRACT_TIMEOUT_MS = 5000;
const MAX_PALETTE_CACHE = 64;

export interface CoverColorProfile {
  /** 主色调（#rrggbb） */
  primary: string;
  /** 辅助色调或层次对比色（#rrggbb） */
  secondary: string;
  /** 高饱和度视觉焦点强调色（#rrggbb） */
  accent: string;
  /** 彩色像素占比（0..1） */
  chromaticRatio: number;
  /** 全图平均感知 RGB 色度（0..1），用于区分真实彩色封面与暗部噪声/局部肤色 */
  meanChroma?: number;
}

export interface ImmersiveOverlayTokens {
  stageC1: string;
  stageC2: string;
  stageC3: string;
  stageBase: string;
  cssVars: Record<string, string>;
}

const paletteCache = new Map<string, [string, string]>();
const inFlightPalettes = new Map<string, Promise<[string, string]>>();
const profileCache = new Map<string, CoverColorProfile>();
const inFlightProfiles = new Map<string, Promise<CoverColorProfile | null>>();
let sharedCanvas: HTMLCanvasElement | null = null;
let sharedCtx: CanvasRenderingContext2D | null = null;

function getSharedContext(): CanvasRenderingContext2D | null {
  if (sharedCtx) return sharedCtx;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 24;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  sharedCanvas = canvas;
  sharedCtx = ctx;
  return ctx;
}

/** 供测试或内存回收重置封面取色缓存。 */
export function clearAmbientColorCache(): void {
  paletteCache.clear();
  inFlightPalettes.clear();
  profileCache.clear();
  inFlightProfiles.clear();
  sharedCanvas = null;
  sharedCtx = null;
}

function getCachedEntry<T>(cache: Map<string, T>, url: string): T | null {
  const hit = cache.get(url);
  if (hit === undefined) return null;
  cache.delete(url);
  cache.set(url, hit);
  return hit;
}

function setCachedEntry<T>(cache: Map<string, T>, url: string, value: T): void {
  cache.delete(url);
  cache.set(url, value);
  while (cache.size > MAX_PALETTE_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function getCachedPalette(url: string): [string, string] | null {
  return getCachedEntry(paletteCache, url);
}

function setCachedPalette(url: string, colors: [string, string]): void {
  setCachedEntry(paletteCache, url, colors);
}

function toHexChannel(value: number): string {
  const clamped = Math.min(255, Math.max(0, Math.round(value)));
  return clamped.toString(16).padStart(2, '0');
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${toHexChannel(r)}${toHexChannel(g)}${toHexChannel(b)}`;
}

export function parseHexColor(
  hex: string,
  fallback: [number, number, number]
): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return fallback;
  const num = Number.parseInt(m[1], 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h * 360, s, l];
}

export function hslToHex(h: number, s: number, l: number): string {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sc = Math.min(1, Math.max(0, s));
  const lc = Math.min(1, Math.max(0, l));
  const toHex = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  if (sc === 0) {
    const g = toHex(lc);
    return `#${g}${g}${g}`;
  }
  const q = lc < 0.5 ? lc * (1 + sc) : lc + sc - lc * sc;
  const p = 2 * lc - q;
  const hue2rgb = (t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return `#${toHex(hue2rgb(hn + 1 / 3))}${toHex(hue2rgb(hn))}${toHex(hue2rgb(hn - 1 / 3))}`;
}

export function hslaString(h: number, s: number, l: number, alpha: number): string {
  const hn = Math.round(((h % 360) + 360) % 360);
  const sn = Math.round(Math.min(1, Math.max(0, s)) * 100);
  const ln = Math.round(Math.min(1, Math.max(0, l)) * 100);
  return `hsla(${hn}, ${sn}%, ${ln}%, ${alpha})`;
}

/** 感知 RGB 色度 `(max - min) / 255`，避免暗部像素在 HSL 中虚高饱和度误触发取色。 */
function rgbChroma(r: number, g: number, b: number): number {
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
}

/** 返回两个色相角之间的最短有向差值（-180..180）。 */
function shortestHueDelta(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

/**
 * 为网易云、QQ 音乐及本地代理封面追加独立尺寸/参数，避免命中页面普通 <img> 的非 CORS 缓存条目导致 canvas 污染/加载失败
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
    if (parsed.hostname === '127.0.0.1' && parsed.pathname.startsWith('/cover/')) {
      parsed.searchParams.set('cors', '1');
      return parsed.toString();
    }
    return coverUrl;
  } catch {
    return coverUrl;
  }
}

/**
 * 基于感知 RGB 色度加权色相分桶从 RGBA 像素提取封面色彩档案，避免暗部噪声、小面积肤色及白底封面均值化发灰。
 */
export function sampleCoverProfileFromRgba(data: Uint8ClampedArray): CoverColorProfile | null {
  const half = data.length / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  let c1 = 0;
  let r2 = 0;
  let g2 = 0;
  let b2 = 0;
  let c2 = 0;
  let chromaticCount = 0;
  let chromaSum = 0;

  const bucketCount = 12;
  const bucketWeight = new Float64Array(bucketCount);
  const bucketChromaSum = new Float64Array(bucketCount);
  const bucketR = new Float64Array(bucketCount);
  const bucketG = new Float64Array(bucketCount);
  const bucketB = new Float64Array(bucketCount);
  const vividWeight = new Float64Array(bucketCount);
  const vividR = new Float64Array(bucketCount);
  const vividG = new Float64Array(bucketCount);
  const vividB = new Float64Array(bucketCount);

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

    const chroma = rgbChroma(r, g, b);
    chromaSum += chroma;
    const [h, s, l] = rgbToHsl(r, g, b);
    if (chroma >= 0.11 && l >= 0.10 && l <= 0.90) {
      chromaticCount++;
    }
    if (chroma >= 0.09 && l >= 0.08 && l <= 0.92) {
      const bucket = Math.floor((((h % 360) + 360) % 360) / 30) % bucketCount;
      const w = Math.max(
        0.02,
        Math.pow(chroma, 1.3) * (0.4 + s * 0.6) * (1 - Math.min(0.8, Math.abs(l - 0.48) * 1.35))
      );
      const vw = w * (0.4 + s);
      bucketWeight[bucket] += w;
      bucketChromaSum[bucket] += chroma * w;
      bucketR[bucket] += r * w;
      bucketG[bucket] += g * w;
      bucketB[bucket] += b * w;
      vividWeight[bucket] += vw;
      vividR[bucket] += r * vw;
      vividG[bucket] += g * vw;
      vividB[bucket] += b * vw;
    }
  }

  const totalCount = c1 + c2;
  if (totalCount === 0) return null;

  const topHex =
    c1 > 0 ? rgbToHex(r1 / c1, g1 / c1, b1 / c1) : rgbToHex(r2 / c2, g2 / c2, b2 / c2);
  const botHex =
    c2 > 0 ? rgbToHex(r2 / c2, g2 / c2, b2 / c2) : rgbToHex(r1 / c1, g1 / c1, b1 / c1);
  const midHex = rgbToHex((r1 + r2) / totalCount, (g1 + g2) / totalCount, (b1 + b2) / totalCount);
  const chromaticRatio = chromaticCount / totalCount;
  const meanChroma = chromaSum / totalCount;

  const scores = new Float64Array(bucketCount);
  for (let b = 0; b < bucketCount; b++) {
    scores[b] =
      bucketWeight[b] +
      0.28 * (bucketWeight[(b + bucketCount - 1) % bucketCount] + bucketWeight[(b + 1) % bucketCount]);
  }

  let primaryBucket = 0;
  for (let b = 1; b < bucketCount; b++) {
    if (scores[b] > scores[primaryBucket]) primaryBucket = b;
  }

  // 黑白/暗调/低彩度封面：仅保留极轻微同色系倾向，绝不拼凑互补色撞色
  if (chromaticRatio < 0.08 || meanChroma < 0.045) {
    if (bucketWeight[primaryBucket] > 0) {
      const pw = bucketWeight[primaryBucket];
      const [hRaw, sRaw, lRaw] = rgbToHsl(
        bucketR[primaryBucket] / pw,
        bucketG[primaryBucket] / pw,
        bucketB[primaryBucket] / pw
      );
      const subtleSat = Math.min(0.16, sRaw * 0.35);
      const subtleL = Math.min(0.42, Math.max(0.18, lRaw * 0.72 + 0.10));
      const subtlePrimary = hslToHex(hRaw, subtleSat, subtleL);
      const subtleSecondary = hslToHex(
        (hRaw + 14) % 360,
        Math.min(0.14, subtleSat * 0.85),
        Math.max(0.14, subtleL - 0.06)
      );
      return {
        primary: subtlePrimary,
        secondary: subtleSecondary,
        accent: subtlePrimary,
        chromaticRatio,
        meanChroma
      };
    }
    return {
      primary: topHex,
      secondary: botHex,
      accent: midHex,
      chromaticRatio,
      meanChroma
    };
  }

  const primaryMin = bucketWeight[primaryBucket] * 0.18;
  let prW = 0;
  let prR = 0;
  let prG = 0;
  let prB = 0;
  for (const offset of [-1, 0, 1]) {
    const idx = (primaryBucket + offset + bucketCount) % bucketCount;
    if (offset === 0 || bucketWeight[idx] >= primaryMin) {
      prW += bucketWeight[idx];
      prR += bucketR[idx];
      prG += bucketG[idx];
      prB += bucketB[idx];
    }
  }
  const primary = prW > 0 ? rgbToHex(prR / prW, prG / prW, prB / prW) : topHex;

  // 辅助色须具备明确共主地位与足够色度，避免微弱背景冷烟与暖肤色对冲
  let secondaryBucket = -1;
  const secondaryMin = bucketWeight[primaryBucket] * 0.28;
  for (let b = 0; b < bucketCount; b++) {
    const dist = Math.min(
      (b - primaryBucket + bucketCount) % bucketCount,
      (primaryBucket - b + bucketCount) % bucketCount
    );
    if (dist < 2 || bucketWeight[b] < secondaryMin) continue;
    const avgChroma = bucketChromaSum[b] / bucketWeight[b];
    if (avgChroma < 0.22) continue;
    if (secondaryBucket < 0 || scores[b] > scores[secondaryBucket]) {
      secondaryBucket = b;
    }
  }

  let secondary: string;
  if (secondaryBucket >= 0 && bucketWeight[secondaryBucket] > 0) {
    const sw = bucketWeight[secondaryBucket];
    secondary = rgbToHex(
      bucketR[secondaryBucket] / sw,
      bucketG[secondaryBucket] / sw,
      bucketB[secondaryBucket] / sw
    );
  } else {
    const [pr, pg, pb] = parseHexColor(primary, [56, 189, 248]);
    const [hP, sP, lP] = rgbToHsl(pr, pg, pb);
    secondary = hslToHex(
      (hP + 20) % 360,
      Math.min(0.86, sP * 0.90),
      Math.min(0.68, Math.max(0.18, lP * 0.78))
    );
  }

  let accentBucket = 0;
  for (let b = 1; b < bucketCount; b++) {
    if (vividWeight[b] > vividWeight[accentBucket]) accentBucket = b;
  }
  const accent =
    vividWeight[accentBucket] > 0
      ? rgbToHex(
          vividR[accentBucket] / vividWeight[accentBucket],
          vividG[accentBucket] / vividWeight[accentBucket],
          vividB[accentBucket] / vividWeight[accentBucket]
        )
      : primary;

  return { primary, secondary, accent, chromaticRatio, meanChroma };
}

/** 将双色均值对转换为封面色彩档案（供档案尚未返回或取色失败时平滑回退）。 */
export function createCoverProfileFromPair(colors: [string, string]): CoverColorProfile {
  const [r1, g1, b1] = parseHexColor(colors[0], [56, 189, 248]);
  const [r2, g2, b2] = parseHexColor(colors[1], [99, 102, 241]);
  const [, s1] = rgbToHsl(r1, g1, b1);
  const [, s2] = rgbToHsl(r2, g2, b2);
  const c1 = rgbChroma(r1, g1, b1);
  const c2 = rgbChroma(r2, g2, b2);
  const maxC = Math.max(c1, c2);
  return {
    primary: colors[0],
    secondary: colors[1],
    accent: s1 >= s2 ? colors[0] : colors[1],
    chromaticRatio: maxC > 0.08 ? 0.5 : 0,
    meanChroma: maxC * 0.6
  };
}

/** 感知提亮并收拢色相跨度，生成同色系和谐的三段流光色，避免棕青撞色与暗部泥浊。 */
export function deriveImmersiveStagePalette(
  colors: [string, string],
  isDark: boolean,
  accentHex?: string
): [string, string, string] {
  const [r1, g1, b1] = parseHexColor(colors[0], [56, 189, 248]);
  const [r2, g2, b2] = parseHexColor(colors[1], [99, 102, 241]);
  const [h1, s1, lA] = rgbToHsl(r1, g1, b1);
  const [h2, s2, lB] = rgbToHsl(r2, g2, b2);
  const c1 = rgbChroma(r1, g1, b1);
  const c2 = rgbChroma(r2, g2, b2);

  const e1 = Math.min(1, Math.max(0, (c1 - 0.035) / 0.28));
  const e2 = Math.min(1, Math.max(0, (c2 - 0.035) / 0.28));

  // 中低彩度棕/橄榄色段抑制浑浊感，并略微向柔和暖琥珀偏移
  const mudZone = h1 >= 14 && h1 <= 68 ? Math.sin(((h1 - 14) / 54) * Math.PI) : 0;
  const h1Out = h1 >= 14 && h1 < 45 ? (h1 - 5 * mudZone + 360) % 360 : h1;
  const mudDamp = 1 - 0.36 * mudZone * (1 - e1 * 0.45);

  // 色相和谐收拢：弱辅助色与大跨度互补色自动回归邻近色域
  const delta12 = shortestHueDelta(h1Out, h2);
  const absDelta = Math.abs(delta12);
  let h2Out: number;
  let e2Eff: number;
  if (c2 < 0.15 || (absDelta > 62 && c2 < c1 * 0.6)) {
    h2Out = (h1Out + (delta12 >= 0 ? 22 : -22) + 360) % 360;
    e2Eff = e1 * 0.82;
  } else if (absDelta > 82) {
    h2Out = (h1Out + Math.sign(delta12 || 1) * Math.min(82, absDelta * 0.62) + 360) % 360;
    e2Eff = e2;
  } else {
    h2Out = h2;
    e2Eff = e2;
  }

  const bridgeDelta = shortestHueDelta(h1Out, h2Out);
  let h3Out: number;
  if (Math.abs(bridgeDelta) >= 30) {
    h3Out = (h1Out + bridgeDelta * 0.5 + 360) % 360;
  } else if (accentHex) {
    const [ra, ga, ba] = parseHexColor(accentHex, [r1, g1, b1]);
    const [hA] = rgbToHsl(ra, ga, ba);
    const accDelta = shortestHueDelta(h1Out, hA);
    h3Out =
      rgbChroma(ra, ga, ba) > 0.12 && Math.abs(accDelta) <= 48
        ? (h1Out + accDelta * 0.65 + 360) % 360
        : (h1Out + 24) % 360;
  } else {
    h3Out = (h1Out + 24) % 360;
  }
  // 非暖色系避免过渡色落入 32°..58° 橄榄灰绿区
  if ((h1Out < 14 || h1Out > 68) && h3Out >= 32 && h3Out <= 58) {
    h3Out = (h1Out + 22) % 360;
  }

  if (isDark) {
    const s1Out = Math.min(0.80, (0.04 + e1 * (0.28 + s1 * 0.48)) * mudDamp);
    const s2Out = Math.min(0.76, (0.03 + e2Eff * (0.24 + Math.max(s2, s1 * 0.7) * 0.46)) * mudDamp);
    const l1 = Math.min(0.46, Math.max(0.29, lA * 0.34 + 0.25));
    const l2 = Math.min(0.42, Math.max(0.26, lB * 0.32 + 0.23));
    const s3Out = Math.min(0.74, (s1Out + s2Out) * 0.48);
    const l3 = Math.min(0.40, Math.max(0.24, (l1 + l2) * 0.46));
    return [hslToHex(h1Out, s1Out, l1), hslToHex(h2Out, s2Out, l2), hslToHex(h3Out, s3Out, l3)];
  }

  const lightMudDamp = 1 - 0.22 * mudZone;
  const s1Out = Math.min(0.74, (0.03 + e1 * (0.30 + s1 * 0.42)) * lightMudDamp);
  const s2Out = Math.min(0.70, (0.03 + e2Eff * (0.26 + Math.max(s2, s1 * 0.7) * 0.40)) * lightMudDamp);
  const l1 = Math.min(0.80, Math.max(0.66, lA * 0.18 + 0.64));
  const l2 = Math.min(0.83, Math.max(0.70, lB * 0.18 + 0.67));
  const s3Out = Math.min(0.68, (s1Out + s2Out) * 0.48);
  return [hslToHex(h1Out, s1Out, l1), hslToHex(h2Out, s2Out, l2), hslToHex(h3Out, s3Out, 0.75)];
}

/** 基于封面色彩档案生成 Apple Music 风格深/浅双模沉浸式 CSS 变量表（光学中性前景 + 协调氛围底色）。 */
export function deriveImmersiveOverlayTokens(
  profile: CoverColorProfile,
  isDark: boolean
): ImmersiveOverlayTokens {
  const [stageC1, stageC2, stageC3] = deriveImmersiveStagePalette(
    [profile.primary, profile.secondary],
    isDark,
    profile.accent
  );

  const [rp, gp, bp] = parseHexColor(profile.primary, [56, 189, 248]);
  const [rs, gs, bs] = parseHexColor(profile.secondary, [99, 102, 241]);
  const [ra, ga, ba] = parseHexColor(profile.accent, [rp, gp, bp]);
  const [hP] = rgbToHsl(rp, gp, bp);
  const [h3] = rgbToHsl(ra, ga, ba);
  const cP = rgbChroma(rp, gp, bp);
  const cS = rgbChroma(rs, gs, bs);
  const cA = rgbChroma(ra, ga, ba);

  const meanChroma = profile.meanChroma ?? Math.max(cP, cS) * 0.6;
  const energy = Math.min(1, Math.max(0, (meanChroma - 0.03) / 0.22));
  const isChromatic = energy > 0.08 && profile.chromaticRatio >= 0.08;
  const hA = cA >= Math.max(cP, cS) * 0.7 && cA > 0.10 ? h3 : hP;

  if (isDark) {
    const stageBase = isChromatic
      ? hslToHex(hP, Math.min(0.38, 0.10 + energy * 0.28), 0.075)
      : '#0b0d12';
    const meshSat = (1.05 + energy * 0.38).toFixed(2);
    const scrimLinear = isChromatic
      ? `linear-gradient(98deg, ${hslaString(hP, 0.24, 0.05, 0.08)} 0%, ${hslaString(hP, 0.24, 0.05, 0.26)} 52%, ${hslaString(hP, 0.22, 0.04, 0.46)} 100%)`
      : 'linear-gradient(98deg, rgba(10, 12, 16, 0.08) 0%, rgba(10, 12, 16, 0.26) 52%, rgba(8, 10, 14, 0.46) 100%)';
    const scrimRadial = isChromatic
      ? `radial-gradient(ellipse 88% 82% at 22% 48%, transparent 0%, ${hslaString(hP, 0.24, 0.04, 0.32)} 100%)`
      : 'radial-gradient(ellipse 88% 82% at 22% 48%, transparent 0%, rgba(8, 10, 14, 0.32) 100%)';
    const accent = isChromatic
      ? hslToHex(hA, Math.min(0.62, 0.24 + energy * 0.38), 0.76)
      : '#e2e8f0';

    const cssVars: Record<string, string> = {
      '--am-stage-c1': stageC1,
      '--am-stage-c2': stageC2,
      '--am-stage-c3': stageC3,
      '--am-stage-base': stageBase,
      '--am-mesh-sat': meshSat,
      '--am-mesh-bright': '0.66',
      '--am-scrim-linear': scrimLinear,
      '--am-scrim-radial': scrimRadial,
      '--text-primary': '#ffffff',
      '--am-ink-primary': '#ffffff',
      '--text-secondary': 'rgba(255, 255, 255, 0.72)',
      '--am-ink-secondary': 'rgba(255, 255, 255, 0.72)',
      '--text-muted': 'rgba(255, 255, 255, 0.48)',
      '--am-ink-muted': 'rgba(255, 255, 255, 0.48)',
      '--am-karaoke-unfilled': 'rgba(255, 255, 255, 0.33)',
      '--am-badge-ink': 'rgba(255, 255, 255, 0.84)',
      '--am-lyric-glow': '0 2px 24px rgba(0, 0, 0, 0.28), 0 0 22px rgba(255, 255, 255, 0.14)',
      '--am-dot-glow': '0 0 12px rgba(255, 255, 255, 0.38)',
      '--am-accent': accent,
      '--am-accent-hover': accent,
      '--am-accent-text': accent,
      '--am-accent-soft': 'rgba(255, 255, 255, 0.12)',
      '--am-accent-border': 'rgba(255, 255, 255, 0.22)',
      '--focus-ring': 'rgba(255, 255, 255, 0.24)',
      '--accent-btn-bg': 'rgba(255, 255, 255, 0.95)',
      '--accent-btn-text': '#111318',
      '--am-play-shadow': '0 14px 32px rgba(0, 0, 0, 0.38)',
      '--am-track-bg': 'rgba(255, 255, 255, 0.18)',
      '--am-track-fill': 'rgba(255, 255, 255, 0.92)',
      '--pill-bg': 'rgba(255, 255, 255, 0.085)',
      '--pill-active-bg': 'rgba(255, 255, 255, 0.17)',
      '--pill-active-text': '#ffffff',
      '--btn-hover': 'rgba(255, 255, 255, 0.095)',
      '--btn-press': 'rgba(255, 255, 255, 0.16)',
      '--btn-press-overlay': 'rgba(255, 255, 255, 0.14)',
      '--ripple-color': 'rgba(255, 255, 255, 0.18)',
      '--ripple-color-primary': 'rgba(15, 23, 42, 0.22)',
      '--ripple-color-accent': 'rgba(15, 23, 42, 0.22)',
      '--divider': 'rgba(255, 255, 255, 0.10)',
      '--am-surface-border': 'rgba(255, 255, 255, 0.11)',
      '--am-row-hover': 'rgba(255, 255, 255, 0.08)',
      '--am-row-active': 'rgba(255, 255, 255, 0.13)',
      '--am-queue-bg': 'rgba(18, 20, 26, 0.48)',
      '--am-queue-border': 'rgba(255, 255, 255, 0.12)',
      '--am-queue-shadow': '0 22px 54px rgba(0, 0, 0, 0.30), inset 0 1px 0 rgba(255, 255, 255, 0.10)',
      '--popover-bg': 'linear-gradient(180deg, rgba(32, 34, 42, 0.90) 0%, rgba(20, 22, 28, 0.94) 100%)',
      '--popover-border': 'rgba(255, 255, 255, 0.14)',
      '--am-grabber-bg': 'rgba(255, 255, 255, 0.28)',
      '--am-grabber-hover-bg': 'rgba(255, 255, 255, 0.72)'
    };

    return { stageC1, stageC2, stageC3, stageBase, cssVars };
  }

  const stageBase = isChromatic
    ? hslToHex(hP, Math.min(0.36, 0.10 + energy * 0.26), 0.94)
    : '#f3f4f7';
  const meshSat = (1.04 + energy * 0.28).toFixed(2);
  const scrimLinear = isChromatic
    ? `linear-gradient(98deg, ${hslaString(hP, 0.28, 0.96, 0.10)} 0%, ${hslaString(hP, 0.26, 0.95, 0.26)} 52%, ${hslaString(hP, 0.24, 0.94, 0.40)} 100%)`
    : 'linear-gradient(98deg, rgba(255, 255, 255, 0.10) 0%, rgba(246, 247, 250, 0.26) 52%, rgba(242, 244, 248, 0.40) 100%)';
  const scrimRadial = isChromatic
    ? `radial-gradient(ellipse 88% 82% at 22% 48%, rgba(255, 255, 255, 0.14) 0%, ${hslaString(hP, 0.24, 0.92, 0.24)} 100%)`
    : 'radial-gradient(ellipse 88% 82% at 22% 48%, rgba(255, 255, 255, 0.14) 0%, rgba(232, 236, 244, 0.24) 100%)';

  const inkPrimary = hslToHex(hP, isChromatic ? 0.16 : 0.06, 0.13);
  const inkSecondary = isChromatic ? hslaString(hP, 0.16, 0.16, 0.72) : 'rgba(18, 22, 30, 0.72)';
  const inkMuted = isChromatic ? hslaString(hP, 0.14, 0.20, 0.50) : 'rgba(18, 22, 30, 0.50)';
  const karaokeUnfilled = isChromatic ? hslaString(hP, 0.16, 0.18, 0.30) : 'rgba(18, 22, 30, 0.28)';
  const badgeInk = isChromatic ? hslaString(hP, 0.18, 0.15, 0.82) : 'rgba(18, 22, 30, 0.80)';
  const accent = isChromatic
    ? hslToHex(hA, Math.min(0.56, 0.20 + energy * 0.36), 0.38)
    : '#334155';
  const playBtnBg = hslToHex(hP, isChromatic ? 0.18 : 0.08, 0.15);
  const trackFill = hslToHex(hP, isChromatic ? 0.18 : 0.08, 0.16);

  const cssVars: Record<string, string> = {
    '--am-stage-c1': stageC1,
    '--am-stage-c2': stageC2,
    '--am-stage-c3': stageC3,
    '--am-stage-base': stageBase,
    '--am-mesh-sat': meshSat,
    '--am-mesh-bright': '1.22',
    '--am-scrim-linear': scrimLinear,
    '--am-scrim-radial': scrimRadial,
    '--text-primary': inkPrimary,
    '--am-ink-primary': inkPrimary,
    '--text-secondary': inkSecondary,
    '--am-ink-secondary': inkSecondary,
    '--text-muted': inkMuted,
    '--am-ink-muted': inkMuted,
    '--am-karaoke-unfilled': karaokeUnfilled,
    '--am-badge-ink': badgeInk,
    '--am-lyric-glow': '0 2px 16px rgba(15, 23, 42, 0.07)',
    '--am-dot-glow': '0 0 8px rgba(15, 23, 42, 0.12)',
    '--am-accent': accent,
    '--am-accent-hover': accent,
    '--am-accent-text': accent,
    '--am-accent-soft': 'rgba(15, 23, 42, 0.07)',
    '--am-accent-border': 'rgba(15, 23, 42, 0.16)',
    '--focus-ring': 'rgba(15, 23, 42, 0.18)',
    '--accent-btn-bg': playBtnBg,
    '--accent-btn-text': '#ffffff',
    '--am-play-shadow': '0 12px 24px rgba(15, 23, 42, 0.16)',
    '--am-track-bg': isChromatic ? hslaString(hP, 0.18, 0.18, 0.14) : 'rgba(15, 23, 42, 0.13)',
    '--am-track-fill': trackFill,
    '--pill-bg': 'rgba(255, 255, 255, 0.46)',
    '--pill-active-bg': 'rgba(255, 255, 255, 0.76)',
    '--pill-active-text': inkPrimary,
    '--btn-hover': 'rgba(15, 23, 42, 0.055)',
    '--btn-press': 'rgba(15, 23, 42, 0.10)',
    '--btn-press-overlay': 'rgba(15, 23, 42, 0.09)',
    '--ripple-color': 'rgba(15, 23, 42, 0.11)',
    '--ripple-color-primary': 'rgba(255, 255, 255, 0.30)',
    '--ripple-color-accent': 'rgba(255, 255, 255, 0.30)',
    '--divider': 'rgba(15, 23, 42, 0.08)',
    '--am-surface-border': 'rgba(15, 23, 42, 0.08)',
    '--am-row-hover': 'rgba(15, 23, 42, 0.05)',
    '--am-row-active': 'rgba(15, 23, 42, 0.09)',
    '--am-queue-bg': 'rgba(255, 255, 255, 0.58)',
    '--am-queue-border': 'rgba(255, 255, 255, 0.82)',
    '--am-queue-shadow': '0 18px 44px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.92)',
    '--popover-bg': 'linear-gradient(180deg, rgba(255, 255, 255, 0.92) 0%, rgba(246, 248, 252, 0.95) 100%)',
    '--popover-border': 'rgba(15, 23, 42, 0.09)',
    '--am-grabber-bg': 'rgba(18, 23, 34, 0.22)',
    '--am-grabber-hover-bg': 'rgba(18, 23, 34, 0.58)'
  };

  return { stageC1, stageC2, stageC3, stageBase, cssVars };
}

function loadAndSampleRgba<T>(
  corsUrl: string,
  parser: (data: Uint8ClampedArray) => T,
  cache: Map<string, Exclude<T, null>>,
  fallback: T
): Promise<T> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: T, cacheable = false) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      img.onload = null;
      img.onerror = null;
      img.src = '';
      if (cacheable && result !== null) {
        setCachedEntry(cache, corsUrl, result as Exclude<T, null>);
      }
      resolve(result);
    };

    timer = setTimeout(() => finish(fallback, false), EXTRACT_TIMEOUT_MS);

    img.onload = () => {
      if (settled) return;
      try {
        const ctx = getSharedContext();
        if (!ctx || !sharedCanvas) {
          finish(fallback, false);
          return;
        }
        if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, 24, 24);
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        const parsed = parser(data);
        if (parsed === null) {
          finish(fallback, false);
          return;
        }
        finish(parsed, true);
      } catch {
        finish(fallback, false);
      }
    };

    img.onerror = () => finish(fallback, false);
    img.src = corsUrl;
  });
}

function parseAmbientPairFromRgba(data: Uint8ClampedArray): [string, string] | null {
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

  if (c1 === 0 && c2 === 0) return null;
  const hex1 =
    c1 > 0 ? rgbToHex(r1 / c1, g1 / c1, b1 / c1) : rgbToHex(r2 / c2, g2 / c2, b2 / c2);
  const hex2 =
    c2 > 0 ? rgbToHex(r2 / c2, g2 / c2, b2 / c2) : rgbToHex(r1 / c1, g1 / c1, b1 / c1);
  return [hex1, hex2];
}

function loadAndExtract(corsUrl: string): Promise<[string, string]> {
  return loadAndSampleRgba<[string, string] | null>(
    corsUrl,
    parseAmbientPairFromRgba,
    paletteCache,
    FALLBACK_COLORS
  ).then((res) => res ?? FALLBACK_COLORS);
}

/** 异步提取封面色度加权色彩档案；失败或取消时返回 null，交由调用方回退至双色氛围值。 */
export async function extractCoverColorProfile(
  coverUrl: string,
  signal?: AbortSignal
): Promise<CoverColorProfile | null> {
  if (
    !coverUrl ||
    signal?.aborted ||
    typeof document === 'undefined' ||
    typeof Image === 'undefined'
  ) {
    return null;
  }

  const corsUrl = buildCorsSafeCoverUrl(coverUrl);
  const cached = getCachedEntry(profileCache, corsUrl);
  if (cached) return cached;

  let inflight = inFlightProfiles.get(corsUrl);
  if (!inflight) {
    inflight = loadAndSampleRgba<CoverColorProfile | null>(
      corsUrl,
      sampleCoverProfileFromRgba,
      profileCache,
      null
    ).finally(() => {
      inFlightProfiles.delete(corsUrl);
    });
    inFlightProfiles.set(corsUrl, inflight);
  }

  if (!signal) return inflight;
  return new Promise((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    void inflight.then((profile) => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? null : profile);
    });
  });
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

  const corsUrl = buildCorsSafeCoverUrl(coverUrl);
  const cached = getCachedPalette(corsUrl);
  if (cached) return cached;

  let inflight = inFlightPalettes.get(corsUrl);
  if (!inflight) {
    inflight = loadAndExtract(corsUrl).finally(() => {
      inFlightPalettes.delete(corsUrl);
    });
    inFlightPalettes.set(corsUrl, inflight);
  }

  if (!signal) return inflight;
  return new Promise((resolve) => {
    const onAbort = () => resolve(FALLBACK_COLORS);
    signal.addEventListener('abort', onAbort, { once: true });
    void inflight.then((colors) => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? FALLBACK_COLORS : colors);
    });
  });
}
