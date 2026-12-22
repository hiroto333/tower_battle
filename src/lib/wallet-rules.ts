import { stamps, stickers, type Rarity } from "./assets";
import type { Result } from "./match";

export const FIRST_COINS = 100;
export const DAILY_COINS = 10;
export const GACHA_COST = 10;
export const STICKER_GACHA_COST = 10;
const WIN_COINS = 10;
const LOSE_COINS = 3;

/** けしピンバトルで最初から使える初期ステッカー名 */
export function starterStickerName(): string | null {
  return stickers[0]?.name ?? null;
}

/** 「1人で遊ぶ」1 回でもらえるコイン。積めた数と同じだけ渡す */
export function soloRewardFor(count: number): number {
  return Math.max(0, Math.floor(count));
}

/** レア度ごとの出やすさ。画像がないレア度は抽選から外れる */
const WEIGHTS: Record<Rarity, number> = { N: 70, R: 25, SR: 5 };

/** 始まってすぐ退出してコインを稼げないよう、落ちて決着した対戦か、2 手以上進んだ対戦だけを数える */
export function rewardFor({ outcome, reason }: Result, count: number): number {
  if (reason !== "fell" && count < 2) return 0;
  if (outcome === "win") return WIN_COINS;
  return outcome === "lose" && reason === "fell" ? LOSE_COINS : 0;
}

/** レア度ごとの確率（%） */
export function odds(): [Rarity, number][] {
  const present = (Object.keys(WEIGHTS) as Rarity[]).filter((r) => stamps.some((s) => s.rarity === r));
  const total = present.reduce((sum, r) => sum + WEIGHTS[r], 0);
  return present.map((r) => [r, (WEIGHTS[r] / total) * 100]);
}
