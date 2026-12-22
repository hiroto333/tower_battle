import type { Sticker } from "./assets";
import { radiusOf } from "./physics";

export type KeshiPart = {
  /** stickers 配列のインデックス */
  sticker: number;
  /** 合成エディタ座標（m、+Y 上向き） */
  x: number;
  y: number;
  /** 回転角（rad、反時計回り正） */
  a: number;
};

export type KeshiFighter = KeshiPart[];

export const MAX_FUSION_PARTS = 12;
export const FUSION_ARENA_HALF = 4.0;
const CONTACT_TOLERANCE = 0.08;
const FIGHTER_KEY = "itoken-keshi-fighter-v1";

export function keshipinScaleFor(sticker: Sticker): number {
  const r = radiusOf(sticker);
  const targetR = 0.95 + Math.min(1, Math.max(0, (r - 0.7) / 1.4)) * 0.45;
  return targetR / Math.max(0.25, r);
}

export function keshipinRadiusFor(sticker: Sticker): number {
  return radiusOf(sticker) * keshipinScaleFor(sticker);
}

export function singleFighter(stickerIndex: number): KeshiFighter {
  return [{ sticker: stickerIndex, x: 0, y: 0, a: 0 }];
}

type Pt = [number, number];

/** パーツ 1 枚分のワールド変換済みポリゴン一覧 */
export function partPolygons(part: KeshiPart, stickers: Sticker[]): Pt[][] {
  const sticker = stickers[part.sticker % stickers.length];
  if (!sticker) return [];
  const scale = keshipinScaleFor(sticker);
  const cos = Math.cos(part.a);
  const sin = Math.sin(part.a);
  return sticker.polys.map((poly) =>
    poly.map(([px, py]) => {
      const sx = px * scale;
      const sy = py * scale;
      return [part.x + sx * cos - sy * sin, part.y + sx * sin + sy * cos] as Pt;
    }),
  );
}

/** 2 つの凸多角形が接触（または CONTACT_TOLERANCE 以内に近接）しているかを SAT で判定 */
function convexPolysTouch(polyA: Pt[], polyB: Pt[], pad = CONTACT_TOLERANCE): boolean {
  const checkAxes = (p1: Pt[], p2: Pt[]) => {
    for (let i = 0; i < p1.length; i++) {
      const [x1, y1] = p1[i];
      const [x2, y2] = p1[(i + 1) % p1.length];
      const ex = x2 - x1;
      const ey = y2 - y1;
      const len = Math.hypot(ex, ey);
      if (len < 1e-6) continue;
      const nx = -ey / len;
      const ny = ex / len;

      let minA = Infinity;
      let maxA = -Infinity;
      for (const [x, y] of p1) {
        const d = x * nx + y * ny;
        if (d < minA) minA = d;
        if (d > maxA) maxA = d;
      }

      let minB = Infinity;
      let maxB = -Infinity;
      for (const [x, y] of p2) {
        const d = x * nx + y * ny;
        if (d < minB) minB = d;
        if (d > maxB) maxB = d;
      }

      if (maxA + pad < minB || maxB + pad < minA) return false;
    }
    return true;
  };
  return checkAxes(polyA, polyB) && checkAxes(polyB, polyA);
}

/** 2 つのパーツのどこかしらが接触しているか */
export function partsTouch(a: KeshiPart, b: KeshiPart, stickers: Sticker[]): boolean {
  const sa = stickers[a.sticker % stickers.length];
  const sb = stickers[b.sticker % stickers.length];
  if (!sa || !sb) return false;
  const maxDist = keshipinRadiusFor(sa) + keshipinRadiusFor(sb) + CONTACT_TOLERANCE * 2;
  if (Math.hypot(a.x - b.x, a.y - b.y) > maxDist) return false;

  const polysA = partPolygons(a, stickers);
  const polysB = partPolygons(b, stickers);
  for (const pa of polysA) {
    for (const pb of polysB) {
      if (convexPolysTouch(pa, pb)) return true;
    }
  }
  return false;
}

/**
 * 全パーツが 1 つの塊としてつながっているか判定する。
 * connectedIndices はパーツ 0（先頭）とつながっているインデックス集合。
 */
export function checkConnectivity(
  parts: KeshiPart[],
  stickers: Sticker[],
): { connected: boolean; connectedSet: Set<number> } {
  const connectedSet = new Set<number>();
  if (parts.length === 0) return { connected: false, connectedSet };
  if (parts.length === 1) {
    connectedSet.add(0);
    return { connected: true, connectedSet };
  }

  const queue: number[] = [0];
  connectedSet.add(0);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (let next = 0; next < parts.length; next++) {
      if (connectedSet.has(next)) continue;
      if (partsTouch(parts[cur], parts[next], stickers)) {
        connectedSet.add(next);
        queue.push(next);
      }
    }
  }

  return { connected: connectedSet.size === parts.length, connectedSet };
}

/** 中心を (0, 0) に揃えた正規化済みファイターを返す */
export function normalizeFighter(parts: KeshiPart[], stickers: Sticker[]): KeshiFighter {
  if (parts.length === 0) return singleFighter(0);
  if (parts.length === 1) {
    return [{ sticker: parts[0].sticker, x: 0, y: 0, a: parts[0].a }];
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of parts) {
    const s = stickers[p.sticker % stickers.length];
    const r = s ? keshipinRadiusFor(s) : 1;
    minX = Math.min(minX, p.x - r);
    maxX = Math.max(maxX, p.x + r);
    minY = Math.min(minY, p.y - r);
    maxY = Math.max(maxY, p.y + r);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return parts.map((p) => ({
    sticker: p.sticker,
    x: Math.round((p.x - cx) * 1000) / 1000,
    y: Math.round((p.y - cy) * 1000) / 1000,
    a: Math.round(p.a * 1000) / 1000,
  }));
}

/** ファイター全体の外接半径（ドラッグ判定・リング描画用） */
export function fighterRadius(parts: KeshiFighter, stickers: Sticker[]): number {
  let maxR = 0.8;
  for (const p of parts) {
    const s = stickers[p.sticker % stickers.length];
    if (!s) continue;
    const d = Math.hypot(p.x, p.y) + keshipinRadiusFor(s);
    if (d > maxR) maxR = d;
  }
  return maxR;
}

/** ファイターの目安ステータス（重さ・回転・枚数） */
export function fighterStats(parts: KeshiFighter, stickers: Sticker[]): { weight: number; spin: number } {
  let totalArea = 0;
  let maxDist = 0.5;
  for (const p of parts) {
    const sticker = stickers[p.sticker % stickers.length];
    if (!sticker) continue;
    const scale = keshipinScaleFor(sticker);
    let area = 0;
    for (const poly of sticker.polys) {
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i];
        const [x2, y2] = poly[(i + 1) % poly.length];
        area += (x1 * y2 - x2 * y1) * 0.5;
      }
    }
    totalArea += Math.abs(area) * scale * scale;
    maxDist = Math.max(maxDist, Math.hypot(p.x, p.y) + keshipinRadiusFor(sticker));
  }
  const weight = Math.max(1, Math.min(5, Math.round(1 + (totalArea / 7.5) * 4)));
  const spin = Math.max(1, Math.min(5, Math.round(1.5 + maxDist * 1.1)));
  return { weight, spin };
}

/** ネットワークや localStorage から受け取ったファイター定義を検証・正規化する */
export function sanitizeFighter(raw: unknown, stickerCount: number): KeshiFighter | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FUSION_PARTS) return null;
  const out: KeshiPart[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const p = item as Record<string, unknown>;
    const sticker = Number(p.sticker);
    const x = Number(p.x);
    const y = Number(p.y);
    const a = Number(p.a);
    if (
      !Number.isSafeInteger(sticker) ||
      sticker < 0 ||
      sticker >= stickerCount ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(a) ||
      Math.abs(x) > 10 ||
      Math.abs(y) > 10
    ) {
      return null;
    }
    out.push({ sticker, x, y, a });
  }
  return out;
}

export function loadSavedFighter(
  stickers: Sticker[],
  isUnlocked: (name: string) => boolean,
): KeshiFighter | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = JSON.parse(localStorage.getItem(FIGHTER_KEY) ?? "null");
    const parsed = sanitizeFighter(raw, stickers.length);
    if (!parsed) return null;
    if (!parsed.every((p) => stickers[p.sticker] && isUnlocked(stickers[p.sticker].name))) {
      return null;
    }
    if (!checkConnectivity(parsed, stickers).connected) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveCustomFighter(fighter: KeshiFighter) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(FIGHTER_KEY, JSON.stringify(fighter));
}
