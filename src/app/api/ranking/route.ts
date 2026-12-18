import { RANKING_SIZE } from "@/lib/record-rules";
import {
  findPlayerIdByRequest,
  getSupabase,
  isMissingColumn,
  notConfiguredResponse,
  rankingNotReadyResponse,
} from "@/lib/server/player-db";

type Row = { id: string; name: string; best_count: number; best_height: number };

const round = (h: number) => Math.round(h * 10) / 10;

/** 上位の記録と、送ってきた人の順位を返す。名前と記録だけを出し、ID は出さない */
export async function GET(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const [top, total, myId] = await Promise.all([
      sb
        .from("players")
        .select("id, name, best_count, best_height")
        .gt("best_count", 0)
        .order("best_count", { ascending: false })
        .order("best_height", { ascending: false })
        .order("best_at", { ascending: true })
        .limit(RANKING_SIZE),
      sb.from("players").select("id", { count: "exact", head: true }).gt("best_count", 0),
      findPlayerIdByRequest(sb, request),
    ]);
    if (isMissingColumn(top.error) || isMissingColumn(total.error)) return rankingNotReadyResponse();
    if (top.error) throw new Error(top.error.message);
    if (total.error) throw new Error(total.error.message);

    // 記録がまったく同じ人は同じ順位にする
    const rows = (top.data ?? []) as Row[];
    const entries = rows.map((r) => ({
      name: r.name || "名無し",
      count: r.best_count,
      height: round(r.best_height),
      me: r.id === myId,
      rank: 0,
    }));
    entries.forEach((e, i) => {
      const prev = entries[i - 1];
      e.rank = prev && prev.count === e.count && prev.height === e.height ? prev.rank : i + 1;
    });

    let me: { rank: number; count: number; height: number } | null = null;
    const listed = entries.find((e) => e.me);
    if (listed) {
      me = { rank: listed.rank, count: listed.count, height: listed.height };
    } else if (myId) {
      const { data, error } = await sb
        .from("players")
        .select("best_count, best_height")
        .eq("id", myId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const mine = data as { best_count: number; best_height: number } | null;
      if (mine && mine.best_count > 0) {
        const { count, error: rankError } = await sb
          .from("players")
          .select("id", { count: "exact", head: true })
          .or(
            `best_count.gt.${mine.best_count},and(best_count.eq.${mine.best_count},best_height.gt.${mine.best_height})`,
          );
        if (rankError) throw new Error(rankError.message);
        me = { rank: (count ?? 0) + 1, count: mine.best_count, height: round(mine.best_height) };
      }
    }

    return Response.json(
      { top: entries, me, total: total.count ?? entries.length },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("GET /api/ranking failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
