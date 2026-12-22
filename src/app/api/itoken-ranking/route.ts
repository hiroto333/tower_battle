import { RANKING_SIZE } from "@/lib/record-rules";
import {
  findPlayerIdByRequest,
  getSupabase,
  isMissingColumn,
  notConfiguredResponse,
  rankingNotReadyResponse,
} from "@/lib/server/player-db";

type Row = { id: string; name: string; itoken_best_score: number };

/** いとけんゲームの上位スコアと自分の順位を返す */
export async function GET(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const [top, total, myId] = await Promise.all([
      sb
        .from("players")
        .select("id, name, itoken_best_score")
        .gt("itoken_best_score", 0)
        .order("itoken_best_score", { ascending: false })
        .order("itoken_best_at", { ascending: true })
        .limit(RANKING_SIZE),
      sb.from("players").select("id", { count: "exact", head: true }).gt("itoken_best_score", 0),
      findPlayerIdByRequest(sb, request),
    ]);
    if (isMissingColumn(top.error) || isMissingColumn(total.error)) return rankingNotReadyResponse();
    if (top.error) throw new Error(top.error.message);
    if (total.error) throw new Error(total.error.message);

    const rows = (top.data ?? []) as Row[];
    const entries = rows.map((r) => ({
      name: r.name || "名無し",
      score: r.itoken_best_score,
      me: r.id === myId,
      rank: 0,
    }));
    entries.forEach((e, i) => {
      const prev = entries[i - 1];
      e.rank = prev && prev.score === e.score ? prev.rank : i + 1;
    });

    let me: { rank: number; score: number } | null = null;
    const listed = entries.find((e) => e.me);
    if (listed) {
      me = { rank: listed.rank, score: listed.score };
    } else if (myId) {
      const { data, error } = await sb
        .from("players")
        .select("itoken_best_score")
        .eq("id", myId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const mine = data as { itoken_best_score: number } | null;
      if (mine && mine.itoken_best_score > 0) {
        const { count, error: rankError } = await sb
          .from("players")
          .select("id", { count: "exact", head: true })
          .gt("itoken_best_score", mine.itoken_best_score);
        if (rankError) throw new Error(rankError.message);
        me = { rank: (count ?? 0) + 1, score: mine.itoken_best_score };
      }
    }

    return Response.json(
      { top: entries, me, total: total.count ?? entries.length },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("GET /api/itoken-ranking failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
