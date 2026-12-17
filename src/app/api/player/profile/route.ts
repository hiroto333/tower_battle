import {
  findPlayerIdByRequest,
  getSupabase,
  notConfiguredResponse,
  sanitizeName,
  unauthorizedResponse,
} from "@/lib/server/player-db";

export async function PATCH(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const body = (await request.json().catch(() => ({}))) as { name?: unknown };
    const name = sanitizeName(body?.name);

    const { error } = await sb
      .from("players")
      .update({ name, updated_at: new Date().toISOString() })
      .eq("id", playerId);
    if (error) throw new Error(error.message);

    return Response.json({ name }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("PATCH /api/player/profile failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
