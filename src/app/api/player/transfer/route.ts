import {
  getSupabase,
  issueToken,
  loadPlayerSnapshot,
  normalizeTransferCode,
  notConfiguredResponse,
} from "@/lib/server/player-db";

export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const body = (await request.json().catch(() => ({}))) as { code?: unknown };
    const code = normalizeTransferCode(body?.code);
    if (!code) {
      return Response.json({ error: "引き継ぎコードの形式が正しくありません" }, { status: 400 });
    }

    const { data, error } = await sb
      .from("players")
      .select("id")
      .eq("transfer_code", code)
      .maybeSingle();
    if (error) throw new Error(error.message);

    const playerId = (data as { id: string } | null)?.id;
    if (!playerId) {
      return Response.json({ error: "引き継ぎコードが見つかりませんでした" }, { status: 404 });
    }

    const [token, snapshot] = await Promise.all([
      issueToken(sb, playerId),
      loadPlayerSnapshot(sb, playerId),
    ]);
    if (!snapshot) {
      return Response.json({ error: "引き継ぎコードが見つかりませんでした" }, { status: 404 });
    }

    return Response.json({ ...snapshot, token }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("POST /api/player/transfer failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
