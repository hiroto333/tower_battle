import type { Result } from "@/lib/match";
import {
  findPlayerIdByRequest,
  getSupabase,
  loadPlayerSnapshot,
  notConfiguredResponse,
  unauthorizedResponse,
} from "@/lib/server/player-db";
import { rewardFor } from "@/lib/wallet-rules";

const OUTCOMES = new Set(["win", "lose", "done", "aborted"]);
const REASONS = new Set(["fell", "left", "connection"]);

export async function POST(request: Request) {
  const sb = getSupabase();
  if (!sb) return notConfiguredResponse();

  try {
    const playerId = await findPlayerIdByRequest(sb, request);
    if (!playerId) return unauthorizedResponse();

    const body = (await request.json().catch(() => ({}))) as {
      result?: { outcome?: unknown; reason?: unknown };
      count?: unknown;
      mode?: unknown;
    };
    const outcome = body?.result?.outcome;
    const reason = body?.result?.reason;
    const count = Number(body?.count);
    const isCpuWin = body?.mode === "cpu" && outcome === "win";
    if (
      typeof outcome !== "string" ||
      !OUTCOMES.has(outcome) ||
      typeof reason !== "string" ||
      !REASONS.has(reason) ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      return Response.json({ error: "INVALID_PAYLOAD" }, { status: 400 });
    }

    const earned = rewardFor({ outcome, reason } as Result, count);
    const current = await loadPlayerSnapshot(sb, playerId);
    if (!current) return unauthorizedResponse();

    if (earned <= 0 && !isCpuWin) {
      return Response.json({ earned: 0, snapshot: current }, { headers: { "Cache-Control": "no-store" } });
    }

    const nextCoins = current.coins + earned;
    const nextCpuWins = current.cpuWins + (isCpuWin ? 1 : 0);
    const { error } = await sb
      .from("players")
      .update({
        coins: nextCoins,
        cpu_wins: nextCpuWins,
        updated_at: new Date().toISOString(),
      })
      .eq("id", playerId);
    if (error) throw new Error(error.message);

    return Response.json(
      { earned, snapshot: { ...current, coins: nextCoins, cpuWins: nextCpuWins } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("POST /api/player/reward failed:", e);
    return Response.json({ error: "DB_ERROR" }, { status: 500 });
  }
}
