import {
  findPlayerIdByRequest,
  getSupabase,
  isMissingColumn,
  notConfiguredResponse,
  rankingNotReadyResponse,
  unauthorizedResponse,
} from "@/lib/server/player-db";

const MAX_SCORE = 999_999;

/** いとけんゲームの最高スコアを送る。今までの最高を超えたときだけ書き換える */
export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const body = (await request.json().catch(() => ({}))) as { score?: unknown };
    const score = Number(body?.score);
    if (!Number.isSafeInteger(score) || score <= 0 || score > MAX_SCORE) {
      return Response.json({ error: "INVALID_PAYLOAD" }, { status: 400 });
    }

    const { data, error } = await sb
      .from("players")
      .select("itoken_best_score")
      .eq("id", playerId)
      .maybeSingle();
    if (isMissingColumn(error)) return rankingNotReadyResponse();
    if (error) throw new Error(error.message);
    if (!data) return unauthorizedResponse();

    const current = Number((data as { itoken_best_score: number }).itoken_best_score) || 0;
    if (score <= current) {
      return Response.json({ updated: false, score: current }, { headers: { "Cache-Control": "no-store" } });
    }

    const now = new Date().toISOString();
    const { error: updateError } = await sb
      .from("players")
      .update({ itoken_best_score: score, itoken_best_at: now, updated_at: now })
      .eq("id", playerId);
    if (updateError) throw new Error(updateError.message);

    return Response.json({ updated: true, score }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("POST /api/player/itoken-record failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
