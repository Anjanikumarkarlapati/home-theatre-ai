/**
 * Pure TypeScript ISO/IEC 18004 QR Code generator (Byte mode, Error Correction Level L, Versions 1–8).
 * Zero external dependencies, zero third-party network calls.
 * Supports up to 192 UTF-8 bytes — plenty for HTTPS `/remote/?code=XXXXXX` URLs.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewordsPerBlock: number;
  blocks: number;
  alignmentCenters: number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level L, single-block versions 1–5 + 2-block versions 6–8)
const VERSION_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewordsPerBlock: 7, blocks: 1, alignmentCenters: [] },
  { version: 2, size: 25, dataCodewords: 34, ecCodewordsPerBlock: 10, blocks: 1, alignmentCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecCodewordsPerBlock: 15, blocks: 1, alignmentCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecCodewordsPerBlock: 20, blocks: 1, alignmentCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecCodewordsPerBlock: 26, blocks: 1, alignmentCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecCodewordsPerBlock: 18, blocks: 2, alignmentCenters: [6, 34] },
  { version: 7, size: 45, dataCodewords: 156, ecCodewordsPerBlock: 20, blocks: 2, alignmentCenters: [6, 22, 38] },
  { version: 8, size: 49, dataCodewords: 194, ecCodewordsPerBlock: 24, blocks: 2, alignmentCenters: [6, 24, 42] },
];

// GF(256) arithmetic with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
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
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array<ArrayBufferLike> = new Uint8Array([1]);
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

function rsComputeEc(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j++) {
      rem[j] = rem[j + 1];
    }
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function encodeUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text);
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

function buildCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for versions 1–9)
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }

  const totalDataBits = spec.dataCodewords * 8;
  const terminatorLen = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < terminatorLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataCodewords);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data[idx++] = b;
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (idx < spec.dataCodewords) {
    data[idx++] = padBytes[padIdx % 2];
    padIdx++;
  }

  // Split into RS blocks & interleave
  const blockDataLen = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.subarray(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecCodewordsPerBlock));
  }

  const out: number[] = [];
  for (let i = 0; i < blockDataLen; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      out.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      out.push(ecBlocks[b][i]);
    }
  }
  return new Uint8Array(out);
}

// Precomputed BCH(15,5) format bits for Level L (01) and masks 0..7, XORed with 0x5412
const FORMAT_BITS_L = [
  0x77c4, // mask 0
  0x72f3, // mask 1
  0x7daa, // mask 2
  0x789d, // mask 3
  0x662f, // mask 4
  0x6318, // mask 5
  0x6c41, // mask 6
  0x6976, // mask 7
];

// Version information bits (18-bit Golay) for versions 7 and 8
const VERSION_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
};

function placeFunctionPatterns(spec: QrVersionSpec): {
  modules: Uint8Array[];
  isFunction: Uint8Array[];
} {
  const n = spec.size;
  const modules = Array.from({ length: n }, () => new Uint8Array(n));
  const isFunction = Array.from({ length: n }, () => new Uint8Array(n));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    modules[r][c] = dark ? 1 : 0;
    isFunction[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = spec.alignmentCenters;
  for (const cr of centers) {
    for (const cc of centers) {
      if ((cr === 6 && cc === 6) || (cr === 6 && cc === n - 7) || (cr === n - 7 && cc === 6)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info strips + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = n - 8; i < n; i++) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  setFunc(n - 8, 8, true);

  // Version info blocks (versions >= 7)
  const vBits = VERSION_BITS[spec.version];
  if (vBits !== undefined) {
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  return { modules, isFunction };
}

function drawFormatBits(modules: Uint8Array[], mask: number): void {
  const n = modules.length;
  const bits = FORMAT_BITS_L[mask];
  // Around top-left finder
  for (let i = 0; i <= 5; i++) modules[8][i] = (bits >> (14 - i)) & 1;
  modules[8][7] = (bits >> 8) & 1;
  modules[8][8] = (bits >> 7) & 1;
  modules[7][8] = (bits >> 6) & 1;
  for (let i = 9; i < 15; i++) modules[14 - i][8] = (bits >> (14 - i)) & 1;

  // Bottom-left and top-right strips
  for (let i = 0; i < 8; i++) modules[8][n - 1 - i] = (bits >> i) & 1;
  for (let i = 8; i < 15; i++) modules[n - 15 + i][8] = (bits >> i) & 1;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function scorePenalty(modules: Uint8Array[]): number {
  const n = modules.length;
  let penalty = 0;
  // Rule 1: horizontal/vertical runs >= 5
  for (let r = 0; r < n; r++) {
    let runH = 1;
    let runV = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r][c] === modules[r][c - 1]) {
        runH++;
        if (runH === 5) penalty += 3;
        else if (runH > 5) penalty += 1;
      } else {
        runH = 1;
      }
      if (modules[c][r] === modules[c - 1][r]) {
        runV++;
        if (runV === 5) penalty += 3;
        else if (runV > 5) penalty += 1;
      } else {
        runV = 1;
      }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  return penalty;
}

export interface QrMatrixResult {
  size: number;
  version: number;
  modules: boolean[][];
}

/**
 * Generates a scannable QR code boolean matrix for the provided UTF-8 text.
 * Truncates safely if input exceeds Version 8 capacity (192 bytes).
 */
export function generateQrMatrix(text: string): QrMatrixResult {
  const rawBytes = encodeUtf8(text.trim() || "https://example.com");
  const capped = rawBytes.length > 192 ? rawBytes.subarray(0, 192) : rawBytes;
  const spec =
    VERSION_SPECS.find((s) => capped.length <= s.dataCodewords - 2) ??
    VERSION_SPECS[VERSION_SPECS.length - 1];

  const codewords = buildCodewords(capped, spec);
  const { modules: base, isFunction } = placeFunctionPatterns(spec);
  const n = spec.size;

  // Zigzag placement
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((n - 1 - right) >> 1) % 2 === 0;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let colOff = 0; colOff < 2; colOff++) {
        const c = right - colOff;
        if (isFunction[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        base[r][c] = bit;
      }
    }
  }

  // Evaluate masks 0..7 and pick lowest penalty
  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid: Uint8Array[] = base;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row) => new Uint8Array(row));
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!isFunction[r][c] && maskBit(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    drawFormatBits(candidate, mask);
    const pen = scorePenalty(candidate);
    if (pen < bestScore) {
      bestScore = pen;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  void bestMask;
  return {
    size: n,
    version: spec.version,
    modules: bestGrid.map((row) => Array.from(row, (v) => v === 1)),
  };
}

/**
 * Converts a QR matrix into a single compact SVG `<path d="...">` string with quiet zone offset.
 */
export function qrMatrixToSvgPath(matrix: QrMatrixResult, quietZone = 2): string {
  const parts: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    const row = matrix.modules[r];
    for (let c = 0; c < matrix.size; c++) {
      if (row[c]) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return parts.join("");
}
