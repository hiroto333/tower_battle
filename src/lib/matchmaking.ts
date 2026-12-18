import { createId, joinRoom, type Member, type Room } from "./room";

export type Opponent = { matchId: string; peer: Member };

const OFFER_TIMEOUT = 4000;

/**
 * 待合室で相手を探す。待っている人のうち ID が一番小さい人が、
 * 次に小さい人へ申し込み、承諾されたら 2 人で専用の部屋に移る。
 */
export async function findOpponent(
  online: boolean,
  pool: string,
  me: Member,
  signal: AbortSignal,
): Promise<Opponent> {
  let room: Room | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<Opponent>((resolve, reject) => {
      let members: Member[] = [];
      let offer: Opponent | null = null;
      let done = false;
      const skipped = new Set<string>();
      const cancel = () => reject(new DOMException("cancelled", "AbortError"));
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });

      const propose = () => {
        if (done || offer || !room) return;
        const others = members.filter((m) => m.id !== me.id).sort((a, b) => (a.id < b.id ? -1 : 1));
        if (others.some((m) => m.id < me.id && !skipped.has(m.id))) return;
        const peer = others.find((m) => !skipped.has(m.id));
        if (!peer) return;
        offer = { matchId: createId(), peer };
        room
          .publish("offer", { to: peer.id, matchId: offer.matchId, name: me.name, crown: me.crown })
          .catch(reject);
        timer = setTimeout(() => {
          skipped.add(peer.id);
          offer = null;
          propose();
          // 応答がなかった相手も、しばらくしたらまた候補に戻す
          setTimeout(() => {
            skipped.delete(peer.id);
            propose();
          }, OFFER_TIMEOUT * 2);
        }, OFFER_TIMEOUT);
      };

      const joined = joinRoom(online, pool, me, {
        onMembers(list) {
          members = list;
          propose();
        },
        onMessage(from, type, data) {
          const d = data as { to?: string; matchId?: string; name?: string; crown?: unknown };
          if (done || d?.to !== me.id || !d.matchId) return;
          if (type === "offer") {
            done = true;
            const crown = Number(d.crown);
            const found = {
              matchId: d.matchId,
              peer: {
                id: from,
                name: String(d.name ?? ""),
                crown: Number.isSafeInteger(crown) && crown > 0 ? crown : undefined,
              },
            };
            // 入室が終わる前に申し込みが届くことがあるので、入室を待ってから返事をする
            joined
              .then((r) => r.publish("accept", { to: from, matchId: d.matchId }))
              .then(() => resolve(found), reject);
          } else if (type === "accept" && offer?.matchId === d.matchId) {
            done = true;
            resolve(offer);
          }
        },
      });
      joined.then((r) => {
        room = r;
        if (signal.aborted) r.close();
        else propose();
      }, reject);
    });
  } finally {
    clearTimeout(timer);
    (room as Room | null)?.close();
  }
}
