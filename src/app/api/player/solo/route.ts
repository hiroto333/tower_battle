import {
  findPlayerIdByRequest,
  getSupabase,
  loadPlayerSnapshot,
  notConfiguredResponse,
  unauthorizedResponse,
} from "@/lib/server/player-db";
import { soloRewardFor } from "@/lib/wallet-rules";

/** 書き換えた結果をはじくための上限。普通に遊んで届く数よりずっと大きくしてある */
const MAX_COUNT = 300;

/** 「1人で遊ぶ」の結果から、積めた数だけコインを渡す */
export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const body = (await request.json().catch(() => ({}))) as { count?: unknown };
    const count = Number(body?.count);
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_COUNT) {
      return Response.json({ error: "INVALID_PAYLOAD" }, { status: 400 });
    }

    const current = await loadPlayerSnapshot(sb, playerId);
    if (!current) return unauthorizedResponse();

    const earned = soloRewardFor(count);
    const headers = { "Cache-Control": "no-store" };
    if (earned <= 0) return Response.json({ earned: 0, snapshot: current }, { headers });

    const nextCoins = current.coins + earned;
    const { error } = await sb
      .from("players")
      .update({ coins: nextCoins, updated_at: new Date().toISOString() })
      .eq("id", playerId);
    if (error) throw new Error(error.message);

    return Response.json({ earned, snapshot: { ...current, coins: nextCoins } }, { headers });
  } catch (e) {
    console.error("POST /api/player/solo failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
