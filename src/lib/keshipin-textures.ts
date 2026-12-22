import type { StageTheme } from "./keshipin-stages";

export type TabletopPatterns = {
  floorBg: CanvasPattern | null;
  themes: Record<StageTheme, CanvasPattern | null>;
};

/** 決定論的な 2D ハッシュノイズ（0..1） */
function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** 周期 tileW × tileH でシームレスにつながる Value Noise */
function seamlessNoise(x: number, y: number, periodX: number, periodY: number, seed: number): number {
  const gx = (x / periodX) * 1;
  const gy = (y / periodY) * 1;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = smooth(gx - ix);
  const fy = smooth(gy - iy);

  const wrapX = (v: number, mod: number) => ((v % mod) + mod) % mod;
  const modX = Math.max(1, Math.round(periodX));
  const modY = Math.max(1, Math.round(periodY));

  const x0 = wrapX(ix, modX);
  const x1 = wrapX(ix + 1, modX);
  const y0 = wrapX(iy, modY);
  const y1 = wrapX(iy + 1, modY);

  const n00 = hash2(x0, y0, seed);
  const n10 = hash2(x1, y0, seed);
  const n01 = hash2(x0, y1, seed);
  const n11 = hash2(x1, y1, seed);

  return lerp(lerp(n00, n10, fx), lerp(n01, n11, fx), fy);
}

function fbm(
  u: number,
  v: number,
  freqX: number,
  freqY: number,
  octaves: number,
  seed: number,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = freqX;
  let fy = freqY;
  for (let i = 0; i < octaves; i++) {
    sum += amp * seamlessNoise(u * fx, v * fy, fx, fy, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : n | 0;
}

/** 1) 天然オーク寄木デスク（微細導管・年輪・板目シーム入り） */
function createOakWoodCanvas(): HTMLCanvasElement {
  const size = 384;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const plankCount = 4;
  const plankW = size / plankCount;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const plankIdx = Math.floor(x / plankW);
      const localX = (x % plankW) / plankW;
      const u = x / size;
      const v = (y / size + plankIdx * 0.37) % 1;

      // 縦方向に引き伸ばした木目ファイバー＋年輪うねり
      const warp = fbm(u + plankIdx * 0.21, v, 6, 3, 3, 101 + plankIdx * 17);
      const ringVal = (localX * 3.2 + warp * 2.1) * Math.PI * 2;
      const rings = Math.sin(ringVal) * 0.5 + 0.5;
      const fineFiber = fbm(u, v, 48, 6, 2, 303 + plankIdx * 13);
      const pores = hash2(x, y >> 2, 709) < 0.06 ? -11 : 0;

      // 板ごとの微妙な色味差（リアルな無垢集成材感）
      const plankTone = ((plankIdx * 53) % 3 - 1) * 6;

      const shade = rings * 16 + fineFiber * 14 - 14 + plankTone + pores;
      let r = 208 + shade * 1.05;
      let g = 161 + shade * 0.88;
      let b = 106 + shade * 0.68;

      // 板の継ぎ目（マイクロベベル陰影）
      const px = x % plankW;
      if (px === 0) {
        r -= 32;
        g -= 28;
        b -= 22;
      } else if (px === 1) {
        r += 14;
        g += 12;
        b += 9;
      }

      const idx = (y * size + x) * 4;
      d[idx] = clampByte(r);
      d[idx + 1] = clampByte(g);
      d[idx + 2] = clampByte(b);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** 2) カッティングマット（日本の工作マット風ディープティール＋精密メモリ線＋マット粒子） */
function createCuttingMatCanvas(): HTMLCanvasElement {
  const size = 320;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const macro = fbm(u, v, 5, 5, 3, 505) * 10 - 5;
      const grain = (hash2(x, y, 811) - 0.5) * 8;
      const idx = (y * size + x) * 4;
      d[idx] = clampByte(24 + macro + grain * 0.6);
      d[idx + 1] = clampByte(98 + macro * 1.1 + grain);
      d[idx + 2] = clampByte(88 + macro + grain * 0.8);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // 精密な白緑のカッティングマット方眼目盛り
  const cell = 64;
  const sub = 16;
  ctx.strokeStyle = "rgba(209, 250, 229, 0.11)";
  ctx.lineWidth = 1;
  for (let p = 0; p < size; p += sub) {
    ctx.beginPath();
    ctx.moveTo(p + 0.5, 0);
    ctx.lineTo(p + 0.5, size);
    ctx.moveTo(0, p + 0.5);
    ctx.lineTo(size, p + 0.5);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(236, 253, 245, 0.26)";
  ctx.lineWidth = 1.25;
  for (let p = 0; p < size; p += cell) {
    ctx.beginPath();
    ctx.moveTo(p + 0.5, 0);
    ctx.lineTo(p + 0.5, size);
    ctx.moveTo(0, p + 0.5);
    ctx.lineTo(size, p + 0.5);
    ctx.stroke();
  }

  return canvas;
}

/** 3) 高級ビリヤード／カジノクロス（織り目フェルト質感） */
function createFeltCanvas(): HTMLCanvasElement {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const nap = fbm(u, v, 10, 10, 3, 919) * 14 - 7;
      // 綾織りクロス微細パターン
      const weave = ((x + y) & 1 ? 2.5 : -2.5) + ((x - y) & 2 ? 1.8 : -1.8);
      const wool = (hash2(x, y, 991) - 0.5) * 9;
      const s = nap + weave + wool;
      const idx = (y * size + x) * 4;
      d[idx] = clampByte(24 + s * 0.6);
      d[idx + 1] = clampByte(72 + s * 0.85);
      d[idx + 2] = clampByte(118 + s * 1.1);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** 4) 大理石ストーンタイル（鉱脈マーブル＆タイル目地） */
function createMarbleStoneCanvas(): HTMLCanvasElement {
  const size = 384;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const tile = size / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const turb = fbm(u, v, 6, 6, 4, 1201);
      const veinRaw = Math.abs(Math.sin((u * 2.5 + v * 1.8 + turb * 2.2) * Math.PI));
      const vein = Math.pow(1 - veinRaw, 5) * -34;
      const fleck = (hash2(x, y, 1307) - 0.5) * 7;
      const base = 222 + (turb - 0.5) * 20 + vein + fleck;

      let r = base + 3;
      let g = base + 1;
      let b = base - 4;

      // 大判石タイルの目地（面取りベベル）
      const tx = x % tile;
      const ty = y % tile;
      if (tx === 0 || ty === 0) {
        r -= 40;
        g -= 38;
        b -= 35;
      } else if (tx === 1 || ty === 1) {
        r += 14;
        g += 14;
        b += 14;
      }

      const idx = (y * size + x) * 4;
      d[idx] = clampByte(r);
      d[idx + 1] = clampByte(g);
      d[idx + 2] = clampByte(b);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** 背景フロア：暗いダークウォールナットの床板（机の下の空間に奥行きを出す） */
function createDarkFloorBgCanvas(): HTMLCanvasElement {
  const size = 320;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const plankH = size / 4;

  for (let y = 0; y < size; y++) {
    const pIdx = Math.floor(y / plankH);
    for (let x = 0; x < size; x++) {
      const u = (x / size + pIdx * 0.31) % 1;
      const v = y / size;
      const grain = fbm(u, v, 5, 28, 3, 1601 + pIdx * 19) * 10 - 5;
      let r = 22 + grain * 0.9;
      let g = 25 + grain * 0.9;
      let b = 34 + grain * 1.1;
      if (y % plankH === 0) {
        r -= 8;
        g -= 8;
        b -= 10;
      }
      const idx = (y * size + x) * 4;
      d[idx] = clampByte(r);
      d[idx + 1] = clampByte(g);
      d[idx + 2] = clampByte(b);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

let cachedPatterns: TabletopPatterns | null = null;

export function getTabletopPatterns(ctx: CanvasRenderingContext2D): TabletopPatterns {
  if (cachedPatterns) return cachedPatterns;
  const oak = createOakWoodCanvas();
  const mat = createCuttingMatCanvas();
  const felt = createFeltCanvas();
  const stone = createMarbleStoneCanvas();
  const floor = createDarkFloorBgCanvas();

  cachedPatterns = {
    floorBg: ctx.createPattern(floor, "repeat"),
    themes: {
      oak: ctx.createPattern(oak, "repeat"),
      mat: ctx.createPattern(mat, "repeat"),
      felt: ctx.createPattern(felt, "repeat"),
      stone: ctx.createPattern(stone, "repeat"),
    },
  };
  return cachedPatterns;
}
