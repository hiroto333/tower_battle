import { createHash, randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  stamps as allStamps,
  stickers as allStickers,
  type Rarity,
  type Stamp,
  type Sticker,
} from "@/lib/assets";
import {
  FIRST_COINS,
  GACHA_COST,
  STICKER_GACHA_COST,
  odds,
  starterStickerName,
} from "@/lib/wallet-rules";

export type PlayerSnapshot = {
  name: string;
  coins: number;
  cpuWins: number;
  stamps: Record<string, number>;
  stickers: Record<string, number>;
  day?: string;
  transferCode: string;
};

type PlayerRow = {
  id: string;
  transfer_code: string;
  name: string;
  coins: number;
  cpu_wins: number;
  daily_day: string | null;
};

type StampRow = {
  stamp_name: string;
  count: number;
};

type StickerRow = {
  sticker_name: string;
  count: number;
};

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_MIGRATED_COINS = 100_000;
const MAX_MIGRATED_STAMP_COUNT = 9_999;

let cachedClient: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  if (!cachedClient) {
    cachedClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedClient;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateToken(): string {
  return randomBytes(24).toString("base64url");
}

export function generateTransferCode(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function normalizeTransferCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const cleaned = input
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (cleaned.length !== 8) return null;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

export function sanitizeName(input: unknown): string {
  return typeof input === "string" ? input.trim().slice(0, 12) : "";
}

export function sanitizeDay(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  return /^\d{4}-\d{1,2}-\d{1,2}$/.test(input) ? input : undefined;
}

export function readBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length >= 16 && token.length <= 200 ? token : null;
}

export async function findPlayerIdByRequest(sb: SupabaseClient, request: Request): Promise<string | null> {
  const token = readBearerToken(request);
  if (!token) return null;
  const { data } = await sb
    .from("player_tokens")
    .select("player_id")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  return (data as { player_id: string } | null)?.player_id ?? null;
}

export async function issueToken(sb: SupabaseClient, playerId: string): Promise<string> {
  const token = generateToken();
  const { error } = await sb.from("player_tokens").insert({
    token_hash: hashToken(token),
    player_id: playerId,
  });
  if (error) throw new Error(error.message);
  return token;
}

export async function loadPlayerSnapshot(sb: SupabaseClient, playerId: string): Promise<PlayerSnapshot | null> {
  const [
    { data: player, error: pErr },
    { data: stampRows, error: sErr },
    { data: stickerRows, error: kErr },
  ] = await Promise.all([
    sb
      .from("players")
      .select("id, transfer_code, name, coins, cpu_wins, daily_day")
      .eq("id", playerId)
      .maybeSingle(),
    sb.from("player_stamps").select("stamp_name, count").eq("player_id", playerId),
    sb.from("player_stickers").select("sticker_name, count").eq("player_id", playerId),
  ]);
  if (pErr) throw new Error(pErr.message);
  if (sErr) throw new Error(sErr.message);
  if (kErr && !isMissingTable(kErr)) throw new Error(kErr.message);
  const row = player as PlayerRow | null;
  if (!row) return null;
  const stampMap: Record<string, number> = {};
  for (const s of (stampRows ?? []) as StampRow[]) {
    if (s.count > 0) stampMap[s.stamp_name] = s.count;
  }
  const stickerMap: Record<string, number> = {};
  for (const s of (stickerRows ?? []) as StickerRow[]) {
    if (s.count > 0) stickerMap[s.sticker_name] = s.count;
  }
  return {
    name: row.name,
    coins: row.coins,
    cpuWins: row.cpu_wins ?? 0,
    stamps: stampMap,
    stickers: stickerMap,
    day: row.daily_day ?? undefined,
    transferCode: row.transfer_code,
  };
}

export type InitialMigration = {
  name?: unknown;
  coins?: unknown;
  cpuWins?: unknown;
  stamps?: unknown;
  stickers?: unknown;
  day?: unknown;
};

export async function createPlayer(
  sb: SupabaseClient,
  initial?: InitialMigration,
): Promise<{ playerId: string; token: string; snapshot: PlayerSnapshot }> {
  const name = sanitizeName(initial?.name);
  const rawCoins = Number(initial?.coins);
  const coins =
    Number.isSafeInteger(rawCoins) && rawCoins >= 0 && rawCoins <= MAX_MIGRATED_COINS
      ? rawCoins
      : FIRST_COINS;
  const rawCpuWins = Number(initial?.cpuWins);
  const cpuWins =
    Number.isSafeInteger(rawCpuWins) && rawCpuWins >= 0 && rawCpuWins <= MAX_MIGRATED_STAMP_COUNT
      ? rawCpuWins
      : 0;
  const day = sanitizeDay(initial?.day) ?? null;

  let playerRow: PlayerRow | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const transferCode = generateTransferCode();
    const { data, error } = await sb
      .from("players")
      .insert({
        transfer_code: transferCode,
        name,
        coins,
        cpu_wins: cpuWins,
        daily_day: day,
      })
      .select("id, transfer_code, name, coins, cpu_wins, daily_day")
      .single();
    if (!error && data) {
      playerRow = data as PlayerRow;
      break;
    }
    if (error?.code !== "23505") throw new Error(error?.message ?? "failed to create player");
  }
  if (!playerRow) throw new Error("failed to allocate transfer_code");

  const validNames = new Set(allStamps.map((s) => s.name));
  const migratedStamps: Record<string, number> = {};
  if (initial?.stamps && typeof initial.stamps === "object" && !Array.isArray(initial.stamps)) {
    for (const [k, v] of Object.entries(initial.stamps as Record<string, unknown>)) {
      const n = Number(v);
      if (validNames.has(k) && Number.isSafeInteger(n) && n > 0 && n <= MAX_MIGRATED_STAMP_COUNT) {
        migratedStamps[k] = n;
      }
    }
  }
  const stampEntries = Object.entries(migratedStamps);
  if (stampEntries.length > 0) {
    const { error } = await sb.from("player_stamps").insert(
      stampEntries.map(([stamp_name, count]) => ({
        player_id: playerRow.id,
        stamp_name,
        count,
      })),
    );
    if (error) throw new Error(error.message);
  }

  const validStickerNames = new Set(allStickers.map((s) => s.name));
  const migratedStickers: Record<string, number> = {};
  if (initial?.stickers && typeof initial.stickers === "object" && !Array.isArray(initial.stickers)) {
    for (const [k, v] of Object.entries(initial.stickers as Record<string, unknown>)) {
      const n = Number(v);
      if (validStickerNames.has(k) && Number.isSafeInteger(n) && n > 0 && n <= MAX_MIGRATED_STAMP_COUNT) {
        migratedStickers[k] = n;
      }
    }
  }
  const stickerEntries = Object.entries(migratedStickers);
  if (stickerEntries.length > 0) {
    const { error } = await sb.from("player_stickers").insert(
      stickerEntries.map(([sticker_name, count]) => ({
        player_id: playerRow.id,
        sticker_name,
        count,
      })),
    );
    if (error && !isMissingTable(error)) throw new Error(error.message);
  }

  const token = await issueToken(sb, playerRow.id);
  return {
    playerId: playerRow.id,
    token,
    snapshot: {
      name: playerRow.name,
      coins: playerRow.coins,
      cpuWins: playerRow.cpu_wins ?? 0,
      stamps: migratedStamps,
      stickers: migratedStickers,
      day: playerRow.daily_day ?? undefined,
      transferCode: playerRow.transfer_code,
    },
  };
}

export async function pullGachaOnServer(
  sb: SupabaseClient,
  playerId: string,
): Promise<{ stamp: Stamp; isNew: boolean; snapshot: PlayerSnapshot } | null> {
  if (!allStamps.length) return null;
  const current = await loadPlayerSnapshot(sb, playerId);
  if (!current || current.coins < GACHA_COST) return null;

  let roll = Math.random() * 100;
  const table = odds();
  const rarity: Rarity = (table.find(([, chance]) => (roll -= chance) < 0) ?? table[0])[0];
  const pool = allStamps.filter((s) => s.rarity === rarity);
  const stamp = pool[Math.floor(Math.random() * pool.length)];

  // コイン残高を確認しつつ更新（同時連打でのマイナス残高を防止）
  const { data: updated, error: coinErr } = await sb
    .from("players")
    .update({ coins: current.coins - GACHA_COST, updated_at: new Date().toISOString() })
    .eq("id", playerId)
    .gte("coins", GACHA_COST)
    .select("coins")
    .maybeSingle();
  if (coinErr) throw new Error(coinErr.message);
  if (!updated) return null;

  const prevCount = current.stamps[stamp.name] ?? 0;
  const nextCount = prevCount + 1;
  const { error: stampErr } = await sb.from("player_stamps").upsert(
    {
      player_id: playerId,
      stamp_name: stamp.name,
      count: nextCount,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "player_id,stamp_name" },
  );
  if (stampErr) throw new Error(stampErr.message);

  const snapshot: PlayerSnapshot = {
    ...current,
    coins: (updated as { coins: number }).coins,
    stamps: { ...current.stamps, [stamp.name]: nextCount },
  };
  return { stamp, isNew: prevCount === 0, snapshot };
}

export async function pullStickerGachaOnServer(
  sb: SupabaseClient,
  playerId: string,
): Promise<
  | { status: "ok"; sticker: Sticker; isNew: boolean; snapshot: PlayerSnapshot }
  | { status: "insufficient" }
  | { status: "not_ready" }
> {
  if (!allStickers.length) return { status: "insufficient" };
  const current = await loadPlayerSnapshot(sb, playerId);
  if (!current || current.coins < STICKER_GACHA_COST) return { status: "insufficient" };

  const starter = starterStickerName();
  const isOwned = (name: string) => name === starter || (current.stickers[name] ?? 0) > 0;
  const unowned = allStickers.filter((s) => !isOwned(s.name));
  const pool = unowned.length > 0 && Math.random() < 0.75 ? unowned : allStickers;
  const sticker = pool[Math.floor(Math.random() * pool.length)];

  // テーブル未作成の場合はコインを引く前に弾く
  const { error: probeErr } = await sb
    .from("player_stickers")
    .select("sticker_name")
    .eq("player_id", playerId)
    .limit(1);
  if (probeErr) {
    if (isMissingTable(probeErr)) return { status: "not_ready" };
    throw new Error(probeErr.message);
  }

  const { data: updated, error: coinErr } = await sb
    .from("players")
    .update({ coins: current.coins - STICKER_GACHA_COST, updated_at: new Date().toISOString() })
    .eq("id", playerId)
    .gte("coins", STICKER_GACHA_COST)
    .select("coins")
    .maybeSingle();
  if (coinErr) throw new Error(coinErr.message);
  if (!updated) return { status: "insufficient" };

  const wasOwned = isOwned(sticker.name);
  const prevCount = current.stickers[sticker.name] ?? (sticker.name === starter ? 1 : 0);
  const nextCount = prevCount + 1;
  const { error: stickerErr } = await sb.from("player_stickers").upsert(
    {
      player_id: playerId,
      sticker_name: sticker.name,
      count: nextCount,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "player_id,sticker_name" },
  );
  if (stickerErr) throw new Error(stickerErr.message);

  const snapshot: PlayerSnapshot = {
    ...current,
    coins: (updated as { coins: number }).coins,
    stickers: { ...current.stickers, [sticker.name]: nextCount },
  };
  return { status: "ok", sticker, isNew: !wasOwned, snapshot };
}

export function notConfiguredResponse() {
  return Response.json({ error: "SUPABASE_NOT_CONFIGURED" }, { status: 503 });
}

export function unauthorizedResponse() {
  return Response.json({ error: "UNAUTHORIZED" }, { status: 401 });
}

/** ランキング用の列をまだ足していない（supabase/schema.sql を流し直していない）とき */
export function isMissingColumn(error: { code?: string } | null | undefined): boolean {
  return error?.code === "42703" || error?.code === "PGRST204";
}

/** 新規テーブルをまだ作っていない（supabase/schema.sql を流し直していない）とき */
export function isMissingTable(error: { code?: string } | null | undefined): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

export function rankingNotReadyResponse() {
  return Response.json({ error: "RANKING_NOT_READY" }, { status: 503 });
}
