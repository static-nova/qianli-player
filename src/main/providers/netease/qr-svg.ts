/**
 * 零依赖 ISO/IEC 18004 字节模式 QR Code SVG Data URL 编码器（支持 Version 1–6，纠错等级 L，最多 134 UTF-8 字节）。
 * 专用于替代重型 qrcode + @neteasecloudmusicapienhanced/api 依赖，生成清晰矢量登录二维码。
 */

interface QrVersionSpec {
  version: number;
  size: number;
  maxBytes: number;
  dataCodewordsPerBlock: number;
  ecCodewordsPerBlock: number;
  numBlocks: number;
  alignmentCoords: readonly number[];
}

const VERSION_SPECS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, maxBytes: 17, dataCodewordsPerBlock: 19, ecCodewordsPerBlock: 7, numBlocks: 1, alignmentCoords: [] },
  { version: 2, size: 25, maxBytes: 32, dataCodewordsPerBlock: 34, ecCodewordsPerBlock: 10, numBlocks: 1, alignmentCoords: [6, 18] },
  { version: 3, size: 29, maxBytes: 53, dataCodewordsPerBlock: 55, ecCodewordsPerBlock: 15, numBlocks: 1, alignmentCoords: [6, 22] },
  { version: 4, size: 33, maxBytes: 78, dataCodewordsPerBlock: 80, ecCodewordsPerBlock: 20, numBlocks: 1, alignmentCoords: [6, 26] },
  { version: 5, size: 37, maxBytes: 106, dataCodewordsPerBlock: 108, ecCodewordsPerBlock: 26, numBlocks: 1, alignmentCoords: [6, 30] },
  { version: 6, size: 41, maxBytes: 134, dataCodewordsPerBlock: 68, ecCodewordsPerBlock: 18, numBlocks: 2, alignmentCoords: [6, 34] }
];

// GF(256) 指数/对数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeRsEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function pickVersion(byteLength: number): QrVersionSpec {
  for (const spec of VERSION_SPECS) {
    if (byteLength <= spec.maxBytes) return spec;
  }
  throw new RangeError(`QR payload too long (${byteLength} bytes; max 134 bytes)`);
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const totalData = spec.dataCodewordsPerBlock * spec.numBlocks;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit length (for Versions 1-9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }

  const maxBits = totalData * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(totalData);
  const dataByteCount = bits.length / 8;
  for (let i = 0; i < dataByteCount; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | bits[i * 8 + j];
    }
    out[i] = b;
  }
  const padBytes = [0xec, 0x11];
  for (let i = dataByteCount; i < totalData; i++) {
    out[i] = padBytes[(i - dataByteCount) & 1];
  }
  return out;
}

function interleaveWithEcc(data: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.numBlocks; b++) {
    const start = b * spec.dataCodewordsPerBlock;
    const block = data.subarray(start, start + spec.dataCodewordsPerBlock);
    dataBlocks.push(block);
    ecBlocks.push(computeRsEcc(block, spec.ecCodewordsPerBlock));
  }
  const result = new Uint8Array(
    (spec.dataCodewordsPerBlock + spec.ecCodewordsPerBlock) * spec.numBlocks
  );
  let idx = 0;
  for (let i = 0; i < spec.dataCodewordsPerBlock; i++) {
    for (let b = 0; b < spec.numBlocks; b++) result[idx++] = dataBlocks[b][i];
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (let b = 0; b < spec.numBlocks; b++) result[idx++] = ecBlocks[b][i];
  }
  return result;
}

function computeFormatBits(mask: number): number {
  // ECC level L = 01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function createBaseMatrix(spec: QrVersionSpec): { modules: Uint8Array; isFunction: Uint8Array } {
  const { size } = spec;
  const modules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);
  const setFunc = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = y * size + x;
    modules[idx] = dark ? 1 : 0;
    isFunction[idx] = 1;
  };

  const drawFinder = (ox: number, oy: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const inBox = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const dark =
          inBox &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        setFunc(ox + dx, oy + dy, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(size - 7, 0);
  drawFinder(0, size - 7);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    setFunc(i, 6, dark);
    setFunc(6, i, dark);
  }

  // Alignment patterns (skip corners overlapping finder patterns)
  const coords = spec.alignmentCoords;
  for (let r = 0; r < coords.length; r++) {
    for (let c = 0; c < coords.length; c++) {
      if ((r === 0 && c === 0) || (r === 0 && c === coords.length - 1) || (r === coords.length - 1 && c === 0)) {
        continue;
      }
      const cx = coords[c];
      const cy = coords[r];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunc(cx + dx, cy + dy, dist !== 1);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(size - 1 - i, 8, false);
    if (i < 7) setFunc(8, size - 1 - i, false);
  }
  setFunc(8, size - 8, true);

  return { modules, isFunction };
}

function writeFormatInfo(modules: Uint8Array, size: number, mask: number): void {
  const bits = computeFormatBits(mask);
  const set = (x: number, y: number, bitIdx: number) => {
    modules[y * size + x] = (bits >>> bitIdx) & 1;
  };
  for (let i = 0; i <= 5; i++) set(8, i, i);
  set(8, 7, 6);
  set(8, 8, 7);
  set(7, 8, 8);
  for (let i = 9; i < 15; i++) set(14 - i, 8, i);

  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, i);
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, i);
  modules[(size - 8) * size + 8] = 1;
}

function applyMaskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return false;
  }
}

function penaltyScore(modules: Uint8Array, size: number): number {
  let score = 0;
  // Rule 1: horizontal & vertical runs >= 5
  for (let r = 0; r < size; r++) {
    let runColor = modules[r * size];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const val = modules[r * size + c];
      if (val === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = val;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const val = modules[r * size + c];
      if (val === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = val;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r * size + c];
      if (v === modules[r * size + c + 1] && v === modules[(r + 1) * size + c] && v === modules[(r + 1) * size + c + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: dark ratio balance
  let dark = 0;
  for (let i = 0; i < modules.length; i++) dark += modules[i];
  const pct = Math.floor((Math.abs(dark * 20 - modules.length * 10) + modules.length - 1) / modules.length);
  score += Math.max(0, pct - 1) * 10;
  return score;
}

export function encodeQrMatrix(text: string): { size: number; modules: Uint8Array } {
  const bytes = Buffer.from(text, 'utf8');
  const spec = pickVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const codewords = interleaveWithEcc(dataCodewords, spec);
  const { size } = spec;
  const { modules: base, isFunction } = createBaseMatrix(spec);

  // Place data bits in upward/downward zigzag 2-column strips
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const idx = y * size + x;
        if (isFunction[idx]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        base[idx] = bit;
      }
    }
  }

  // Pick lowest-penalty mask among 0..7
  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(base);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        if (!isFunction[idx] && applyMaskBit(mask, x, y)) {
          candidate[idx] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, size, mask);
    const sc = penaltyScore(candidate, size);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestModules = candidate;
    }
  }
  void bestMask;
  return { size, modules: bestModules };
}

export function renderQrSvgDataUrl(text: string, margin = 3): string {
  const { size, modules } = encodeQrMatrix(text);
  const viewSize = size + margin * 2;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y * size + x]) {
        d += `M${x + margin},${y + margin}h1v1h-1z`;
      }
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<path d="${d}" fill="#111827"/>` +
    `</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}
