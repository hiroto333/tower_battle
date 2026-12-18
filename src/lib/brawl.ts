import { createId, joinRoom, type Member, type Room } from "./room";

export const MIN_BRAWL_PLAYERS = 2;
export const MAX_BRAWL_PLAYERS = 15;

export type BrawlStart = { matchId: string; players: Member[] };

export type BrawlLobby = {
  start(): Promise<BrawlStart | null>;
  close(): void;
};

type Callbacks = {
  onMembers(members: Member[], hostId: string, full: boolean): void;
  onStart(payload: BrawlStart): void;
};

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
 * 最大 15 人まで入室でき、ホスト（ID 最小）が「対戦を始める」を押すと全員同時に試合部屋へ移る。
 */
export async function joinBrawlLobby(
  online: boolean,
  code: string,
  me: Member,
  callbacks: Callbacks,
): Promise<BrawlLobby> {
  let latest: Member[] = [me];
  let started = false;
  let room: Room | null = null;

  const notify = (list: Member[]) => {
    const all = dedupeAndSort(list, me);
    const seated = all.slice(0, MAX_BRAWL_PLAYERS);
    const full = !seated.some((m) => m.id === me.id);
    latest = seated;
    const hostId = seated[0]?.id ?? me.id;
    callbacks.onMembers(seated, hostId, full);
  };

  room = await joinRoom(online, `brawl-${encodeURIComponent(code)}`, me, {
    onMembers(list) {
      if (!started) notify(list);
    },
    onMessage(_from, type, data) {
      if (started || type !== "start") return;
      const d = (data ?? {}) as { matchId?: unknown; players?: unknown };
      if (typeof d.matchId !== "string" || !isMemberList(d.players)) return;
      if (!d.players.some((p) => p.id === me.id)) return;
      started = true;
      callbacks.onStart({ matchId: d.matchId, players: d.players });
    },
  });

  // ローカル（BroadcastChannel）で 1 人目のときも即座に自分の存在を反映する
  notify(latest);

  return {
    async start() {
      if (started || !room) return null;
      const hostId = latest[0]?.id;
      if (hostId !== me.id || latest.length < MIN_BRAWL_PLAYERS) return null;
      started = true;
      const payload: BrawlStart = { matchId: createId(), players: latest };
      await room.publish("start", payload);
      return payload;
    },
    close() {
      started = true;
      room?.close();
    },
  };
}
