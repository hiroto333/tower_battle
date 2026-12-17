import { isBetter, parseBest } from "@/lib/record-rules";
import {
  findPlayerIdByRequest,
  getSupabase,
  isMissingColumn,
  notConfiguredResponse,
  rankingNotReadyResponse,
  unauthorizedResponse,
} from "@/lib/server/player-db";

/** 「1人で遊ぶ」の記録を送る。今までの最高を超えたときだけ書き換える */
export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const body = (await request.json().catch(() => ({}))) as { count?: unknown; height?: unknown };
    const record = parseBest(body?.count, body?.height);
    if (!record) return Response.json({ error: "INVALID_PAYLOAD" }, { status: 400 });

    const { data, error } = await sb
      .from("players")
      .select("best_count, best_height")
      .eq("id", playerId)
      .maybeSingle();
    if (isMissingColumn(error)) return rankingNotReadyResponse();
    if (error) throw new Error(error.message);
    if (!data) return unauthorizedResponse();

    const row = data as { best_count: number; best_height: number };
    const current = { count: row.best_count, height: Math.round(row.best_height * 10) / 10 };
    if (!isBetter(record, current)) {
      return Response.json({ updated: false, best: current }, { headers: { "Cache-Control": "no-store" } });
    }

    const now = new Date().toISOString();
    const { error: updateError } = await sb
      .from("players")
      .update({ best_count: record.count, best_height: record.height, best_at: now, updated_at: now })
      .eq("id", playerId);
    if (updateError) throw new Error(updateError.message);

    return Response.json({ updated: true, best: record }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("POST /api/player/record failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
