import {
  findPlayerIdByRequest,
  getSupabase,
  notConfiguredResponse,
  pullGachaOnServer,
  unauthorizedResponse,
} from "@/lib/server/player-db";

export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const pulled = await pullGachaOnServer(sb, playerId);
    if (!pulled) return Response.json({ error: "INSUFFICIENT_COINS" }, { status: 409 });

    return Response.json(pulled, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("POST /api/player/gacha failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
