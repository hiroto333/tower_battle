import { defaultChaosRules, sanitizeChaosRules, type ChaosRules } from "./chaos";
import { createId, joinRoom, type Member, type Room } from "./room";

export type ChaosStart = { matchId: string; players: Member[]; rules: ChaosRules };

export type ChaosLobby = {
  setRules(rules: ChaosRules): void;
  start(): Promise<ChaosStart | null>;
  close(): void;
};

type Callbacks = {
  onMembers(members: Member[], hostId: string, full: boolean): void;
  onRules(rules: ChaosRules): void;
  onStart(payload: ChaosStart): void;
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

/**
 * ハチャメチャ・タワーバトル用の 1 対 1 合言葉ロビー。
 * 2 人揃ったら、ホストが特殊ルールのオン／オフを設定してゲームを開始する。
 */
export async function joinChaosLobby(
  online: boolean,
  code: string,
  me: Member,
  callbacks: Callbacks,
): Promise<ChaosLobby> {
  let latest: Member[] = [me];
  let rules: ChaosRules = defaultChaosRules();
  let started = false;
  let room: Room | null = null;

  const notify = (list: Member[]) => {
    const all = dedupeAndSort(list, me);
    const seated = all.slice(0, 2);
    const full = !seated.some((m) => m.id === me.id);
    latest = seated;
    const hostId = seated[0]?.id ?? me.id;
    callbacks.onMembers(seated, hostId, full);
    if (hostId === me.id && room && !started) {
      room.publish("rules", { rules }).catch(() => {});
    }
  };

  room = await joinRoom(online, `chaos-${encodeURIComponent(code)}`, me, {
    onMembers(list) {
      if (!started) notify(list);
    },
    onMessage(_from, type, data) {
      if (started) return;
      const d = (data ?? {}) as { matchId?: unknown; players?: unknown; rules?: unknown };
      if (type === "rules" && d.rules) {
        rules = sanitizeChaosRules(d.rules);
        callbacks.onRules(rules);
        return;
      }
      if (type !== "start") return;
      if (typeof d.matchId !== "string" || !Array.isArray(d.players) || d.players.length !== 2) return;
      const players = d.players as Member[];
      if (!players.some((p) => p.id === me.id)) return;
      started = true;
      callbacks.onStart({
        matchId: d.matchId,
        players,
        rules: sanitizeChaosRules(d.rules),
      });
    },
  });

  notify(latest);

  return {
    setRules(next: ChaosRules) {
      if (started || !room) return;
      if (latest[0]?.id !== me.id) return;
      rules = { ...next };
      callbacks.onRules(rules);
      room.publish("rules", { rules }).catch(() => {});
    },
    async start() {
      if (started || !room) return null;
      if (latest[0]?.id !== me.id || latest.length < 2) return null;
      started = true;
      const payload: ChaosStart = { matchId: createId(), players: latest, rules };
      await room.publish("start", payload);
      return payload;
    },
    close() {
      started = true;
      room?.close();
    },
  };
}
