import { useSyncExternalStore } from "react";
import { stamps, type Rarity, type Stamp } from "./assets";
import type { Result } from "./match";

export const FIRST_COINS = 100;
export const DAILY_COINS = 10;
export const GACHA_COST = 10;
const WIN_COINS = 10;
const LOSE_COINS = 3;
/** レア度ごとの出やすさ。画像がないレア度は抽選から外れる */
const WEIGHTS: Record<Rarity, number> = { N: 70, R: 25, SR: 5 };

/** 持っているコインと、スタンプ名ごとの枚数、最後に毎日のコインをもらった日。各自のブラウザに保存する */
export type Wallet = { coins: number; stamps: Record<string, number>; day?: string };

const KEY = "itoken-wallet";
const INITIAL: Wallet = { coins: FIRST_COINS, stamps: {} };
/** 保存先を読み終わるまでの仮の値。枚数として表示しない */
export const LOADING: Wallet = { coins: 0, stamps: {} };
const listeners = new Set<() => void>();
let cache: { raw: string | null; wallet: Wallet } = { raw: null, wallet: INITIAL };

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

function parse(raw: string | null): Wallet {
  try {
    const data = JSON.parse(raw ?? "null");
    if (!isCount(data?.coins)) return INITIAL;
    const owned = Object.entries(data.stamps ?? {}).filter((e): e is [string, number] => isCount(e[1]));
    return {
      coins: data.coins,
      stamps: Object.fromEntries(owned),
      day: typeof data.day === "string" ? data.day : undefined,
    };
  } catch {
    return INITIAL;
  }
}

/** 別のタブで変わっているかもしれないので、毎回保存先を見る */
function read(): Wallet {
  const raw = localStorage.getItem(KEY);
  if (raw !== cache.raw) cache = { raw, wallet: parse(raw) };
  return cache.wallet;
}

function write(wallet: Wallet) {
  localStorage.setItem(KEY, JSON.stringify(wallet));
  listeners.forEach((f) => f());
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    removeEventListener("storage", onChange);
  };
}

export const useWallet = () => useSyncExternalStore(subscribe, read, () => LOADING);

export function earn(coins: number) {
  if (coins <= 0) return;
  const wallet = read();
  write({ ...wallet, coins: wallet.coins + coins });
}

/**
 * その日はじめて開いたときのコインを受け取り、もらえた枚数を返す。
 * はじめて遊ぶ日は、最初のコインだけを渡す。
 */
export function claimDaily(): number {
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join("-");
  const wallet = read();
  if (wallet.day === day) return 0;
  const coins = wallet === INITIAL ? 0 : DAILY_COINS;
  write({ ...wallet, coins: wallet.coins + coins, day });
  return coins;
}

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

/** 1 回引いて保存まで済ませる。コイン不足なら null */
export function pull(): { stamp: Stamp; isNew: boolean } | null {
  const wallet = read();
  if (wallet.coins < GACHA_COST || !stamps.length) return null;
  let roll = Math.random() * 100;
  const table = odds();
  const rarity = (table.find(([, chance]) => (roll -= chance) < 0) ?? table[0])[0];
  const pool = stamps.filter((s) => s.rarity === rarity);
  const stamp = pool[Math.floor(Math.random() * pool.length)];
  const count = wallet.stamps[stamp.name] ?? 0;
  write({
    ...wallet,
    coins: wallet.coins - GACHA_COST,
    stamps: { ...wallet.stamps, [stamp.name]: count + 1 },
  });
  return { stamp, isNew: count === 0 };
}
