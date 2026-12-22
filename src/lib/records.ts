import { useSyncExternalStore } from "react";
import { isBetter, parseBest, type Best } from "./record-rules";
import { authHeaders, initAccount, isSynced } from "./wallet";

export type { Best };
export type RankingEntry = Best & { rank: number; name: string; me: boolean };
export type Ranking = {
  top: RankingEntry[];
  me: (Best & { rank: number }) | null;
  total: number;
};
/** みんなの記録を見られないとき：unavailable はデータベースが未設定か準備前、error は通信の失敗 */
export type RankingState = Ranking | "unavailable" | "error";

/** 自分の最高記録。データベースがなくても見られるよう、ブラウザにも置く */
const KEY = "itoken-best";
const listeners = new Set<() => void>();
let cache: { raw: string | null; best: Best | null } = { raw: null, best: null };

function read(): Best | null {
  const raw = localStorage.getItem(KEY);
  if (raw !== cache.raw) {
    let best: Best | null = null;
    try {
      const data = JSON.parse(raw ?? "null");
      best = parseBest(data?.count, data?.height);
    } catch {}
    cache = { raw, best };
  }
  return cache.best;
}

function write(best: Best) {
  const raw = JSON.stringify(best);
  localStorage.setItem(KEY, raw);
  cache = { raw, best };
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

export const useBest = () => useSyncExternalStore(subscribe, read, () => null);

/** 送った結果、サーバーのほうが良い記録を持っていれば（別の端末で出した記録など）手元に写す */
async function send(best: Best) {
  const res = await fetch("/api/player/record", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(best),
    cache: "no-store",
  });
  if (!res.ok) return;
  const data = (await res.json()) as { best?: Best };
  const server = data.best && parseBest(data.best.count, data.best.height);
  if (server && isBetter(server, read())) write(server);
}

/** 「1人で遊ぶ」が終わったときに呼ぶ。自己ベストを超えていれば保存して送る */
export function recordSolo(count: number, height: number) {
  const best = parseBest(count, height);
  if (!best || !isBetter(best, read())) return;
  write(best);
  if (isSynced()) void send(best).catch(() => {});
}

export async function fetchRanking(): Promise<RankingState> {
  try {
    await initAccount();
    // データベースが使えるようになる前に出した記録も、ここで送っておく
    const local = read();
    if (local && isSynced()) await send(local).catch(() => {});
    const res = await fetch("/api/ranking", { headers: authHeaders(), cache: "no-store" });
    if (res.status === 503) return "unavailable";
    if (!res.ok) return "error";
    const data = (await res.json()) as Ranking;
    if (data.me && isBetter(data.me, read())) write({ count: data.me.count, height: data.me.height });
    return data;
  } catch {
    return "error";
  }
}

// ---- いとけんゲーム（スイカゲーム風）ランキング ----

export type ItokenRankingEntry = { rank: number; name: string; score: number; me: boolean };
export type ItokenRanking = {
  top: ItokenRankingEntry[];
  me: { rank: number; score: number } | null;
  total: number;
};
export type ItokenRankingState = ItokenRanking | "unavailable" | "error";

const ITOKEN_KEY = "itoken-suika-best";
const itokenListeners = new Set<() => void>();
let itokenCache: { raw: string | null; best: number } = { raw: null, best: 0 };

function readItokenBest(): number {
  const raw = localStorage.getItem(ITOKEN_KEY);
  if (raw !== itokenCache.raw) {
    const n = Number(raw);
    itokenCache = { raw, best: Number.isSafeInteger(n) && n > 0 ? n : 0 };
  }
  return itokenCache.best;
}

function writeItokenBest(score: number) {
  const raw = String(score);
  localStorage.setItem(ITOKEN_KEY, raw);
  itokenCache = { raw, best: score };
  itokenListeners.forEach((f) => f());
}

function subscribeItoken(onChange: () => void) {
  itokenListeners.add(onChange);
  addEventListener("storage", onChange);
  return () => {
    itokenListeners.delete(onChange);
    removeEventListener("storage", onChange);
  };
}

export const useItokenBest = () => useSyncExternalStore(subscribeItoken, readItokenBest, () => 0);

async function sendItokenBest(score: number) {
  const res = await fetch("/api/player/itoken-record", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ score }),
    cache: "no-store",
  });
  if (!res.ok) return;
  const data = (await res.json()) as { score?: number };
  if (typeof data.score === "number" && data.score > readItokenBest()) {
    writeItokenBest(data.score);
  }
}

/** いとけんゲームのスコアを更新・送信する */
export function recordItokenScore(score: number) {
  if (!Number.isSafeInteger(score) || score <= 0) return;
  if (score > readItokenBest()) writeItokenBest(score);
  if (isSynced()) void sendItokenBest(score).catch(() => {});
}

export async function fetchItokenRanking(): Promise<ItokenRankingState> {
  try {
    await initAccount();
    const local = readItokenBest();
    if (local > 0 && isSynced()) await sendItokenBest(local).catch(() => {});
    const res = await fetch("/api/itoken-ranking", { headers: authHeaders(), cache: "no-store" });
    if (res.status === 503) return "unavailable";
    if (!res.ok) return "error";
    const data = (await res.json()) as ItokenRanking;
    if (data.me && data.me.score > readItokenBest()) writeItokenBest(data.me.score);
    return data;
  } catch {
    return "error";
  }
}
