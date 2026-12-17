/** 「1人で遊ぶ」の記録。積めた数と、そのときの高さ（m） */
export type Best = { count: number; height: number };

/** 書き換えた記録をはじくための上限。普通に遊んで届く値よりずっと大きくしてある */
const MAX_COUNT = 300;
const MAX_HEIGHT = 300;

/** ランキングに出す人数 */
export const RANKING_SIZE = 20;

/** 積めた数が多いほうが上。同じなら高いほうが上 */
export function isBetter(a: Best, b: Best | null): boolean {
  if (!b) return a.count > 0;
  return a.count > b.count || (a.count === b.count && a.height > b.height);
}

/** 届いた値を記録として使える形にする。おかしな値なら null */
export function parseBest(count: unknown, height: unknown): Best | null {
  const c = Number(count);
  const h = Number(height);
  if (!Number.isSafeInteger(c) || c < 1 || c > MAX_COUNT) return null;
  if (!Number.isFinite(h) || h < 0 || h > MAX_HEIGHT) return null;
  return { count: c, height: Math.round(h * 10) / 10 };
}
