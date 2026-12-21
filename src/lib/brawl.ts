import { createId, joinRoom, type Member, type Room } from "./room";

export const MIN_BRAWL_PLAYERS = 2;
export const MAX_BRAWL_PLAYERS = 15;

export type BrawlMode = "classic" | "race" | "endurance";
export type BrawlStart = { matchId: string; players: Member[]; mode: BrawlMode };

export type BrawlLobby = {
  setMode(mode: BrawlMode): void;
  start(): Promise<BrawlStart | null>;
  close(): void;
};

type Callbacks = {
  onMembers(members: Member[], hostId: string, full: boolean): void;
  onMode(mode: BrawlMode): void;
  onStart(payload: BrawlStart): void;
};

const MODES = new Set<BrawlMode>(["classic", "race", "endurance"]);

function isMode(v: unknown): v is BrawlMode {
  return typeof v === "string" && MODES.has(v as BrawlMode);
}

function dedupeAndSort(list: Member[], me: Member): Member[] {
  const map = new Map<string, Member>();
  map.set(me.id, me);
  for (const m of list) {
    if (m.id) {
      map.set(m.id, {
        id: m.id,
        name: m.name || "名無し",
        crown: typeof m.crown === "number" && m.crown > 0 ? m.crown : undefined,
      });
    }
  }
  return [...map.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function isMemberList(v: unknown): v is Member[] {
  return (
    Array.isArray(v) &&
    v.length >= MIN_BRAWL_PLAYERS &&
    v.length <= MAX_BRAWL_PLAYERS &&
    v.every((m) => m && typeof m.id === "string" && typeof m.name === "string")
  );
}

/**
 * 乱戦モード用の合言葉ロビーに参加する。
 * 最大 15 人まで入室でき、ホスト（ID 最小）がルールを選んで「対戦を始める」を押すと全員同時に試合部屋へ移る。
 */
export async function joinBrawlLobby(
  online: boolean,
  code: string,
  me: Member,
  callbacks: Callbacks,
): Promise<BrawlLobby> {
  let latest: Member[] = [me];
  let mode: BrawlMode = "classic";
  let started = false;
  let room: Room | null = null;

  const notify = (list: Member[]) => {
    const all = dedupeAndSort(list, me);
    const seated = all.slice(0, MAX_BRAWL_PLAYERS);
    const full = !seated.some((m) => m.id === me.id);
    latest = seated;
    const hostId = seated[0]?.id ?? me.id;
    callbacks.onMembers(seated, hostId, full);
    // 新しく入った人にも現在選択中のルールを同期する
    if (hostId === me.id && room && !started) {
      room.publish("mode", { mode }).catch(() => {});
    }
  };

  room = await joinRoom(online, `brawl-${encodeURIComponent(code)}`, me, {
    onMembers(list) {
      if (!started) notify(list);
    },
    onMessage(_from, type, data) {
      if (started) return;
      const d = (data ?? {}) as { matchId?: unknown; players?: unknown; mode?: unknown };
      if (type === "mode" && isMode(d.mode)) {
        mode = d.mode;
        callbacks.onMode(mode);
        return;
      }
      if (type !== "start") return;
      if (typeof d.matchId !== "string" || !isMemberList(d.players)) return;
      if (!d.players.some((p) => p.id === me.id)) return;
      const chosen: BrawlMode = isMode(d.mode) ? d.mode : "classic";
      started = true;
      callbacks.onStart({ matchId: d.matchId, players: d.players, mode: chosen });
    },
  });

  // ローカル（BroadcastChannel）で 1 人目のときも即座に自分の存在を反映する
  notify(latest);

  return {
    setMode(next: BrawlMode) {
      if (started || !room) return;
      if (latest[0]?.id !== me.id) return;
      mode = next;
      callbacks.onMode(mode);
      room.publish("mode", { mode }).catch(() => {});
    },
    async start() {
      if (started || !room) return null;
      const hostId = latest[0]?.id;
      if (hostId !== me.id || latest.length < MIN_BRAWL_PLAYERS) return null;
      started = true;
      const payload: BrawlStart = { matchId: createId(), players: latest, mode };
      await room.publish("start", payload);
      return payload;
    },
    close() {
      started = true;
      room?.close();
    },
  };
}
