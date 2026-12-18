// 通信の土台。ABLY_API_KEY があれば Ably、なければ同じブラウザのタブ同士でつなぐ。
import type { PresenceMessage, PubSubClient } from "@ably/pubsub-device";

export type Member = { id: string; name: string; crown?: number };
export type Handlers = {
  onMessage(from: string, type: string, data: unknown): void;
  onMembers(members: Member[]): void;
};
export interface Room {
  publish(type: string, data?: unknown): Promise<void>;
  connected(): boolean;
  close(): void;
}

export function createId() {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("");
}

export async function isOnline(): Promise<boolean> {
  const res = await fetch("/api/ably-token?clientId=status-check", { cache: "no-store" });
  if (res.status === 503) return false;
  if (!res.ok) throw new Error("通信サーバーに接続できませんでした");
  return true;
}

const CONNECT_TIMEOUT = 12_000;
let client: PubSubClient | null = null;

/**
 * Ably に名乗る端末の ID。月間ユーザー数で数えられるので、毎回作り直さず使い回す。
 * 対戦での区別には Member.id を使うため、同じ端末のタブ同士でも対戦できる。
 */
function deviceId() {
  const key = "itoken-device";
  const id = localStorage.getItem(key) ?? createId();
  localStorage.setItem(key, id);
  return id;
}

async function ablyClient(): Promise<PubSubClient> {
  const { createClient } = await import("@ably/pubsub-device");
  if (client) return client;
  const id = deviceId();
  client = createClient({
    authUrl: "/api/ably-token",
    authParams: { clientId: id },
    clientId: id,
    echoMessages: false,
  });
  return client;
}

/** キーの間違いや回線の問題でつながらないとき、待ち続けずにエラーにする */
async function waitConnected(realtime: PubSubClient) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Ably connection timed out")), CONNECT_TIMEOUT);
  });
  try {
    await Promise.race([realtime.connection.whenState("connected"), timeout]);
  } catch (e) {
    if (client === realtime) client = null;
    realtime.close();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** チャンネルごとの、前の入室が片付くのを待つための印 */
const occupied = new Map<string, Promise<void>>();

/**
 * 同じ部屋への入室は 1 つずつ行う。やめた直後に入り直したとき、
 * 前の退室処理が新しい入室まで取り消してしまうのを防ぐ。
 */
async function joinAbly(name: string, me: Member, handlers: Handlers): Promise<Room> {
  const before = occupied.get(name);
  let release = () => {};
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  occupied.set(name, mine);
  const done = () => {
    if (occupied.get(name) === mine) occupied.delete(name);
    release();
  };
  await before;
  try {
    return await enterAbly(name, me, handlers, done);
  } catch (e) {
    done();
    throw e;
  }
}

async function enterAbly(name: string, me: Member, handlers: Handlers, onClosed: () => void): Promise<Room> {
  const realtime = await ablyClient();
  await waitConnected(realtime);
  const channel = realtime.channels.get(`itoken:${name}`);
  let open = true;
  const refresh = async () => {
    const list: PresenceMessage[] = await channel.presence.get();
    if (open)
      handlers.onMembers(
        list.map((m) => {
          const crown = Number(m.data?.crown);
          return {
            id: String(m.data?.id),
            name: String(m.data?.name ?? ""),
            crown: Number.isSafeInteger(crown) && crown > 0 ? crown : undefined,
          };
        }),
      );
  };
  const onPresence = () => void refresh().catch(() => {});
  await channel.subscribe((m) => {
    if (open && m.data?.from) handlers.onMessage(m.data.from, m.name ?? "", m.data.data);
  });
  await channel.presence.subscribe(onPresence);
  await channel.presence.enter(me);
  onPresence();
  return {
    publish: async (type, data) => {
      await channel.publish(type, { from: me.id, data });
    },
    connected: () => realtime.connection.state === "connected",
    close() {
      open = false;
      channel.unsubscribe();
      channel.presence.unsubscribe();
      channel.presence
        .leave()
        .then(() => channel.detach())
        .catch(() => {})
        .finally(onClosed);
    },
  };
}

type LocalPacket =
  | { kind: "join" | "here" | "leave"; member: Member }
  | { kind: "message"; member: Member; type: string; data: unknown };

async function joinLocal(name: string, me: Member, handlers: Handlers): Promise<Room> {
  const bus = new BroadcastChannel(`itoken:${name}`);
  const members = new Map([[me.id, me]]);
  const send = (p: LocalPacket) => bus.postMessage(p);
  const leave = () => send({ kind: "leave", member: me });
  bus.onmessage = ({ data: p }: MessageEvent<LocalPacket>) => {
    if (p.kind === "message") return handlers.onMessage(p.member.id, p.type, p.data);
    if (p.kind === "leave") members.delete(p.member.id);
    else members.set(p.member.id, p.member);
    if (p.kind === "join") send({ kind: "here", member: me });
    handlers.onMembers([...members.values()]);
  };
  addEventListener("pagehide", leave);
  send({ kind: "join", member: me });
  return {
    publish: async (type, data) => send({ kind: "message", member: me, type, data }),
    connected: () => true,
    close() {
      removeEventListener("pagehide", leave);
      leave();
      bus.close();
    },
  };
}

export function joinRoom(online: boolean, name: string, me: Member, handlers: Handlers) {
  return (online ? joinAbly : joinLocal)(name, me, handlers);
}
