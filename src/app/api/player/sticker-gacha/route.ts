import {
  findPlayerIdByRequest,
  getSupabase,
  notConfiguredResponse,
  pullStickerGachaOnServer,
  unauthorizedResponse,
} from "@/lib/server/player-db";

export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const pulled = await pullStickerGachaOnServer(sb, playerId);
    if (pulled.status === "not_ready") {
      return Response.json({ error: "STICKER_GACHA_NOT_READY" }, { status: 503 });
    }
    if (pulled.status === "insufficient") {
      return Response.json({ error: "INSUFFICIENT_COINS" }, { status: 409 });
    }

    return Response.json(
      { sticker: pulled.sticker, isNew: pulled.isNew, snapshot: pulled.snapshot },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("POST /api/player/sticker-gacha failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
