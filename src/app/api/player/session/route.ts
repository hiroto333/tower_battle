import {
  createPlayer,
  findPlayerIdByRequest,
  getSupabase,
  loadPlayerSnapshot,
  notConfiguredResponse,
  type InitialMigration,
} from "@/lib/server/player-db";

export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const existingId = await findPlayerIdByRequest(sb, request);
    if (existingId) {
      const snapshot = await loadPlayerSnapshot(sb, existingId);
      if (snapshot) {
        return Response.json(snapshot, { headers: { "Cache-Control": "no-store" } });
      }
    }

    const body = (await request.json().catch(() => ({}))) as { initial?: InitialMigration };
    const created = await createPlayer(sb, body?.initial);
    return Response.json(
      { ...created.snapshot, token: created.token },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("POST /api/player/session failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
