import { useSyncExternalStore } from "react";
import { stamps, stickers as allStickers, type Stamp, type Sticker } from "./assets";
import type { Result } from "./match";
import {
  DAILY_COINS,
  FIRST_COINS,
  GACHA_COST,
  STICKER_GACHA_COST,
  odds,
  rewardFor,
  soloRewardFor,
  starterStickerName,
} from "./wallet-rules";

export {
  DAILY_COINS,
  FIRST_COINS,
  GACHA_COST,
  STICKER_GACHA_COST,
  odds,
  rewardFor,
  soloRewardFor,
  starterStickerName,
};

/** 持っているコイン、最強CPU撃破数、スタンプ・ステッカー所持枚数、最後に毎日のコインをもらった日 */
export type Wallet = {
  coins: number;
  cpuWins: number;
  stamps: Record<string, number>;
  stickers: Record<string, number>;
  day?: string;
};
export type AccountStatus = "loading" | "synced" | "local";
export type AccountInfo = { status: AccountStatus; transferCode: string | null };

type PlayerSnapshot = Omit<Wallet, "stickers"> & {
  stickers?: Record<string, number>;
  name?: string;
  transferCode?: string;
  token?: string;
};

const KEY = "itoken-wallet";
const NAME_KEY = "itoken-name";
const TOKEN_KEY = "itoken-account-token";
const CODE_KEY = "itoken-transfer-code";
const INITIAL: Wallet = { coins: FIRST_COINS, cpuWins: 0, stamps: {}, stickers: {} };
/** 保存先を読み終わるまでの仮の値。枚数として表示しない */
export const LOADING: Wallet = { coins: 0, cpuWins: 0, stamps: {}, stickers: {} };
const INITIAL_ACCOUNT: AccountInfo = { status: "loading", transferCode: null };

const listeners = new Set<() => void>();
const accountListeners = new Set<() => void>();
let cache: { raw: string | null; wallet: Wallet } = { raw: null, wallet: INITIAL };
let accountState: AccountInfo = INITIAL_ACCOUNT;
let initPromise: Promise<AccountInfo> | null = null;

let fresh: boolean | null = null;

/**
 * このブラウザで初めて開いたか（アカウントもコインもまだない）。最初に調べたときの答えを覚えておく。
 * iPhone ではホーム画面に追加したアプリと Safari でデータが別なので、追加したアプリは最初これが true になる。
 */
export function isFreshBrowser(): boolean {
  fresh ??= localStorage.getItem(TOKEN_KEY) === null && localStorage.getItem(KEY) === null;
  return fresh;
}

// 何かを保存する前に調べておく
if (typeof window !== "undefined") isFreshBrowser();

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

function todayString() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].join("-");
}

function parse(raw: string | null): Wallet {
  try {
    const data = JSON.parse(raw ?? "null");
    if (!isCount(data?.coins)) return INITIAL;
    const owned = Object.entries(data.stamps ?? {}).filter((e): e is [string, number] => isCount(e[1]));
    const ownedStickers = Object.entries(data.stickers ?? {}).filter(
      (e): e is [string, number] => isCount(e[1]),
    );
    return {
      coins: data.coins,
      cpuWins: isCount(data.cpuWins) ? data.cpuWins : 0,
      stamps: Object.fromEntries(owned),
      stickers: Object.fromEntries(ownedStickers),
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
  const raw = JSON.stringify(wallet);
  localStorage.setItem(KEY, raw);
  cache = { raw, wallet };
  listeners.forEach((f) => f());
}

function setAccount(next: AccountInfo) {
  accountState = next;
  accountListeners.forEach((f) => f());
}

function applySnapshot(data: PlayerSnapshot) {
  const prev = read();
  write({
    coins: isCount(data.coins) ? data.coins : FIRST_COINS,
    cpuWins: isCount(data.cpuWins) ? data.cpuWins : 0,
    stamps: data.stamps ?? {},
    stickers: data.stickers ?? prev.stickers,
    day: typeof data.day === "string" ? data.day : undefined,
  });
  if (typeof data.token === "string" && data.token) {
    localStorage.setItem(TOKEN_KEY, data.token);
  }
  if (typeof data.transferCode === "string" && data.transferCode) {
    localStorage.setItem(CODE_KEY, data.transferCode);
    setAccount({ status: "synced", transferCode: data.transferCode });
  }
}

export function authHeaders(): HeadersInit {
  const token = localStorage.getItem(TOKEN_KEY);
  return token
    ? { "Content-Type": "application/json", Authorization: `Bearer ${token}` }
    : { "Content-Type": "application/json" };
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    removeEventListener("storage", onChange);
  };
}

function subscribeAccount(onChange: () => void) {
  accountListeners.add(onChange);
  return () => {
    accountListeners.delete(onChange);
  };
}

export const useWallet = () => useSyncExternalStore(subscribe, read, () => LOADING);
export const useAccount = () =>
  useSyncExternalStore(subscribeAccount, () => accountState, () => INITIAL_ACCOUNT);

/** 起動時に Supabase アカウントを同期する（初回は既存のブラウザ保存を自動移行） */
export async function initAccount(onNameSync?: (name: string) => void): Promise<AccountInfo> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const existingToken = localStorage.getItem(TOKEN_KEY);
      const localWallet = read();
      const localName = localStorage.getItem(NAME_KEY) ?? "";
      const hasLocalWallet = localStorage.getItem(KEY) !== null;
      const body = existingToken
        ? {}
        : {
            initial: {
              name: localName,
              coins: hasLocalWallet ? localWallet.coins : FIRST_COINS,
              cpuWins: hasLocalWallet ? localWallet.cpuWins : 0,
              stamps: hasLocalWallet ? localWallet.stamps : {},
              stickers: hasLocalWallet ? localWallet.stickers : {},
              day: hasLocalWallet ? localWallet.day : undefined,
            },
          };

      const res = await fetch("/api/player/session", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(body),
        cache: "no-store",
      });
      if (res.status === 503) {
        const info: AccountInfo = { status: "local", transferCode: null };
        setAccount(info);
        return info;
      }
      if (!res.ok) throw new Error(`session failed: ${res.status}`);
      const data = (await res.json()) as PlayerSnapshot;
      applySnapshot(data);
      if (typeof data.name === "string" && data.name) {
        localStorage.setItem(NAME_KEY, data.name);
        onNameSync?.(data.name);
      }
      return accountState;
    } catch {
      const cachedCode = localStorage.getItem(CODE_KEY);
      const info: AccountInfo = {
        status: cachedCode ? "synced" : "local",
        transferCode: cachedCode,
      };
      setAccount(info);
      return info;
    }
  })();
  return initPromise;
}

/** データベースのアカウントとつながっているか */
export function isSynced(): boolean {
  return accountState.status === "synced" && !!localStorage.getItem(TOKEN_KEY);
}

export function earn(coins: number) {
  if (coins <= 0) return;
  const wallet = read();
  write({ ...wallet, coins: wallet.coins + coins });
}

export function getCpuWins(): number {
  return read().cpuWins;
}

/** 対戦終了時のコインと最強 CPU 撃破数を即時反映し、DB 接続時はサーバー側にも保存する */
export function earnMatchReward(
  result: Result,
  count: number,
  mode: "online" | "cpu" = "online",
): number {
  const coins = rewardFor(result, count);
  const isCpuWin = mode === "cpu" && result.outcome === "win";
  if (coins <= 0 && !isCpuWin) return 0;
  const wallet = read();
  write({
    ...wallet,
    coins: wallet.coins + coins,
    cpuWins: wallet.cpuWins + (isCpuWin ? 1 : 0),
  });
  if (accountState.status === "synced" && localStorage.getItem(TOKEN_KEY)) {
    void fetch("/api/player/reward", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ result, count, mode }),
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { snapshot?: PlayerSnapshot } | null) => {
        if (data?.snapshot) applySnapshot(data.snapshot);
      })
      .catch(() => {});
  }
  return coins;
}

/** 「1人で遊ぶ」が終わったときのコインをすぐ反映し、DB 接続時はサーバーにも保存する */
export function earnSoloReward(count: number): number {
  const coins = soloRewardFor(count);
  if (coins <= 0) return 0;
  earn(coins);
  if (accountState.status === "synced" && localStorage.getItem(TOKEN_KEY)) {
    void fetch("/api/player/solo", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ count }),
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { snapshot?: PlayerSnapshot } | null) => {
        if (data?.snapshot) applySnapshot(data.snapshot);
      })
      .catch(() => {});
  }
  return coins;
}

export function saveName(name: string) {
  const trimmed = name.trim().slice(0, 12);
  localStorage.setItem(NAME_KEY, trimmed);
  if (accountState.status === "synced" && localStorage.getItem(TOKEN_KEY)) {
    void fetch("/api/player/profile", {
      method: "PATCH",
      headers: authHeaders(),
      body: JSON.stringify({ name: trimmed }),
      cache: "no-store",
    }).catch(() => {});
  }
  return trimmed;
}

/**
 * その日はじめて開いたときのコインを受け取り、もらえた枚数を返す。
 * はじめて遊ぶ日は、最初のコインだけを渡す。
 */
export function claimDaily(): number {
  const day = todayString();
  const wallet = read();
  if (wallet.day === day) return 0;
  const coins = wallet === INITIAL ? 0 : DAILY_COINS;
  write({ ...wallet, coins: wallet.coins + coins, day });
  return coins;
}

export async function claimDailyAsync(): Promise<number> {
  const info = await initAccount();
  if (info.status !== "synced" || !localStorage.getItem(TOKEN_KEY)) {
    return claimDaily();
  }
  try {
    const res = await fetch("/api/player/daily", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ day: todayString() }),
      cache: "no-store",
    });
    if (!res.ok) return 0;
    const data = (await res.json()) as { earned?: number; snapshot?: PlayerSnapshot };
    if (data.snapshot) applySnapshot(data.snapshot);
    return typeof data.earned === "number" ? data.earned : 0;
  } catch {
    return 0;
  }
}

/** 1 回引いて保存まで済ませる（ローカル用）。コイン不足なら null */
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

/** サーバー（またはローカル）でガチャを 1 回引く */
export async function pullAsync(): Promise<{ stamp: Stamp; isNew: boolean } | null> {
  const info = await initAccount();
  if (info.status !== "synced" || !localStorage.getItem(TOKEN_KEY)) {
    return pull();
  }
  const res = await fetch("/api/player/gacha", {
    method: "POST",
    headers: authHeaders(),
    cache: "no-store",
  });
  if (res.status === 409) return null;
  if (!res.ok) throw new Error("ガチャの通信に失敗しました");
  const data = (await res.json()) as { stamp: Stamp; isNew: boolean; snapshot?: PlayerSnapshot };
  if (data.snapshot) applySnapshot(data.snapshot);
  return { stamp: data.stamp, isNew: data.isNew };
}

/** けしピンバトルでこのステッカーが解放済みか（初期ステッカーは常に解放済み） */
export function hasSticker(wallet: Wallet, name: string): boolean {
  if (name === starterStickerName()) return true;
  return (wallet.stickers[name] ?? 0) > 0;
}

/** ステッカーガチャを 1 回引く（ローカル用）。未解放を優先的に出しやすくする */
export function pullSticker(): { sticker: Sticker; isNew: boolean } | null {
  const wallet = read();
  if (wallet.coins < STICKER_GACHA_COST || !allStickers.length) return null;
  const unowned = allStickers.filter((s) => !hasSticker(wallet, s.name));
  const pool = unowned.length > 0 && Math.random() < 0.75 ? unowned : allStickers;
  const sticker = pool[Math.floor(Math.random() * pool.length)];
  const prevOwned = hasSticker(wallet, sticker.name);
  const count = wallet.stickers[sticker.name] ?? (sticker.name === starterStickerName() ? 1 : 0);
  write({
    ...wallet,
    coins: wallet.coins - STICKER_GACHA_COST,
    stickers: { ...wallet.stickers, [sticker.name]: count + 1 },
  });
  return { sticker, isNew: !prevOwned };
}

/** サーバー（またはローカル）でステッカーガチャを 1 回引く */
export async function pullStickerAsync(): Promise<{ sticker: Sticker; isNew: boolean } | null> {
  const info = await initAccount();
  if (info.status !== "synced" || !localStorage.getItem(TOKEN_KEY)) {
    return pullSticker();
  }
  const res = await fetch("/api/player/sticker-gacha", {
    method: "POST",
    headers: authHeaders(),
    cache: "no-store",
  });
  if (res.status === 409) return null;
  if (res.status === 503) return pullSticker();
  if (!res.ok) throw new Error("ガチャの通信に失敗しました");
  const data = (await res.json()) as { sticker: Sticker; isNew: boolean; snapshot?: PlayerSnapshot };
  if (data.snapshot) applySnapshot(data.snapshot);
  return { sticker: data.sticker, isNew: data.isNew };
}

/** 引き継ぎコードを使って別端末のアカウントに切り替える */
export async function transferAccount(
  code: string,
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  try {
    const res = await fetch("/api/player/transfer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as PlayerSnapshot & { error?: string };
    if (!res.ok) {
      return {
        ok: false,
        error:
          res.status === 503
            ? "データベースがまだ設定されていません"
            : data.error || "引き継ぎに失敗しました",
      };
    }
    applySnapshot(data);
    const nextName = typeof data.name === "string" ? data.name : "";
    localStorage.setItem(NAME_KEY, nextName);
    return { ok: true, name: nextName };
  } catch {
    return { ok: false, error: "通信に失敗しました。少し待ってからもう一度試してください" };
  }
}
