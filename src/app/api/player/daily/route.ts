import {
  findPlayerIdByRequest,
  getSupabase,
  loadPlayerSnapshot,
  notConfiguredResponse,
  sanitizeDay,
  unauthorizedResponse,
} from "@/lib/server/player-db";
import { DAILY_COINS } from "@/lib/wallet-rules";

export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const body = (await request.json().catch(() => ({}))) as { day?: unknown };
    const day = sanitizeDay(body?.day);
    if (!day) return Response.json({ error: "INVALID_DAY" }, { status: 400 });

    const current = await loadPlayerSnapshot(sb, playerId);
    if (!current) return unauthorizedResponse();

    if (current.day === day) {
      return Response.json({ earned: 0, snapshot: current }, { headers: { "Cache-Control": "no-store" } });
    }

    // はじめて遊ぶ日は最初のコインだけを渡す（既存ロジックと同一）
    const earned = current.day ? DAILY_COINS : 0;
    const nextCoins = current.coins + earned;
    const { error } = await sb
      .from("players")
      .update({ coins: nextCoins, daily_day: day, updated_at: new Date().toISOString() })
      .eq("id", playerId);
    if (error) throw new Error(error.message);

    return Response.json(
      { earned, snapshot: { ...current, coins: nextCoins, day } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("POST /api/player/daily failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
