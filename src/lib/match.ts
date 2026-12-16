import type { Sticker } from "./assets";
import { spawnHeight, STEP, Tower, type Pose } from "./physics";
import type { Member, Room } from "./room";

export const TURN_SECONDS = 30;
const AIM_LIMIT = 4.6;
const INTRO_MS = 2200;
const SEND_INTERVAL = 80;
/** 相手側の映像は少し遅らせて再生し、通信の揺れを吸収する */
const PLAYBACK_DELAY = 0.18;
const LEAVE_GRACE = 10_000;
const STAMP_SHOWN = 3000;
export const STAMP_COOLDOWN = 1200;
const SILENCE_LIMIT = (TURN_SECONDS + 20) * 1000;

export type Result = {
  outcome: "win" | "lose" | "done" | "aborted";
  reason: "fell" | "left" | "connection";
};
export type Reaction = { name: string; at: number };
export type MatchEvents = {
  onSound(sound: Sound): void;
  /** 1 戦の決着ごとに 1 回だけ呼ばれ、もらえるコインを返す */
  onFinish(result: Result, count: number): number;
};
export type View = {
  phase: "aim" | "fall" | "over";
  turn: number;
  mine: boolean;
  sticker: string;
  seconds: number;
  height: number;
  count: number;
  intro: boolean;
  online: boolean;
  result: Result | null;
  reward: number;
  stamps: { mine: Reaction | null; peer: Reaction | null };
  rematch: { mine: boolean; peer: boolean };
};
export type Sound = "rotate" | "drop" | "land" | "win" | "lose" | "stamp" | "gacha";

type Frame = { s: number; poses: Pose[]; landed: boolean; end?: "settled" | "fell" };
type Aim = { round: number; turn: number; x: number; y: number; a: number };

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

const isPoses = (v: unknown): v is Pose[] =>
  Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));

/**
 * 1 対 1 の対戦（peer が null ならひとり練習）。
 * 手番の人の端末だけが物理演算をし、相手には結果の座標を送る。
 * こうすると、端末ごとの計算のずれで勝敗が食い違うことがない。
 */
export class Match {
  tower: Tower;
  phase: View["phase"] = "aim";
  aimX = 0;
  aimAngle = 0;
  spawnY = 0;

  private round = 0;
  private turn = 0;
  private result: Result | null = null;
  private reward = 0;
  private stamps: View["stamps"] = { mine: null, peer: null };
  private rematch = { mine: false, peer: false };
  private turnStart = 0;
  private lastTick = 0;
  private lastSent = 0;
  private lastHeard = performance.now();
  private peerGoneAt: number | null = null;
  private offlineAt: number | null = null;
  private carry = 0;
  private frames: Frame[] = [];
  private playback = 0;
  private playLanded = false;
  private topY = 0;

  constructor(
    private stickers: Sticker[],
    readonly matchId: string,
    readonly me: Member,
    readonly peer: Member | null,
    private room: Room | null,
    private events: MatchEvents,
  ) {
    this.tower = new Tower(stickers);
    this.begin();
  }

  private begin() {
    this.tower = new Tower(this.stickers);
    this.turn = 0;
    this.result = null;
    this.reward = 0;
    this.rematch = { mine: false, peer: false };
    this.topY = 0;
    this.startTurn(performance.now() + INTRO_MS);
  }

  private startTurn(at: number) {
    this.phase = "aim";
    this.turnStart = at;
    this.lastHeard = performance.now();
    this.aimX = 0;
    this.aimAngle = 0;
    this.frames = [];
    this.topY = this.tower.top();
    this.spawnY = spawnHeight(this.topY, this.stickers[this.currentSticker()]);
  }

  currentSticker() {
    return hash(`${this.matchId}/${this.round}/${this.turn}`) % this.stickers.length;
  }

  isMine() {
    if (!this.peer) return true;
    const first = (hash(this.matchId) + this.round) % 2;
    const myIndex = this.me.id < this.peer.id ? 0 : 1;
    return (this.turn + first) % 2 === myIndex;
  }

  private canAct() {
    return this.phase === "aim" && this.isMine() && performance.now() >= this.turnStart;
  }

  // ---- 操作 ----

  moveTo(x: number) {
    if (!this.canAct()) return;
    this.aimX = Math.max(-AIM_LIMIT, Math.min(AIM_LIMIT, x));
  }

  rotate(direction: 1 | -1 = 1) {
    if (!this.canAct()) return;
    this.aimAngle -= (direction * Math.PI) / 4;
    this.events.onSound("rotate");
  }

  drop() {
    if (!this.canAct()) return;
    const aim = this.aim();
    this.send("drop", aim);
    this.release(aim);
  }

  sendStamp(name: string) {
    const now = performance.now();
    if (!this.peer || (this.stamps.mine && now - this.stamps.mine.at < STAMP_COOLDOWN)) return;
    this.stamps.mine = { name, at: now };
    this.send("stamp", { name });
    this.events.onSound("stamp");
  }

  requestRematch() {
    if (!this.result || this.rematch.mine) return;
    if (!this.peer) {
      this.round++;
      return this.begin();
    }
    this.rematch.mine = true;
    this.send("rematch", { round: this.round });
    this.tryRematch();
  }

  leave() {
    this.send("bye");
    this.room?.close();
  }

  // ---- 通信 ----

  private send(type: string, data?: unknown) {
    this.room?.publish(type, data).catch(() => {});
  }

  private aim(): Aim {
    return { round: this.round, turn: this.turn, x: this.aimX, y: this.spawnY, a: this.aimAngle };
  }

  onMembers(members: Member[]) {
    if (!this.peer) return;
    const here = members.some((m) => m.id === this.peer!.id);
    this.peerGoneAt = here ? null : (this.peerGoneAt ?? performance.now());
  }

  receive(from: string, type: string, data: unknown) {
    if (from !== this.peer?.id) return;
    this.lastHeard = performance.now();
    this.peerGoneAt = null;
    const d = (data ?? {}) as Partial<Aim & { s: number; poses: Pose[]; landed: boolean; end: Frame["end"] }>;

    if (type === "bye") {
      this.peerGoneAt = -Infinity;
      return this.finish({ outcome: "win", reason: "left" });
    }
    if (type === "stamp") {
      const { name } = (data ?? {}) as { name?: unknown };
      const now = performance.now();
      const tooFast = this.stamps.peer && now - this.stamps.peer.at < STAMP_COOLDOWN / 2;
      if (typeof name !== "string" || tooFast) return;
      this.stamps.peer = { name, at: now };
      return this.events.onSound("stamp");
    }
    if (d.round !== this.round) return;
    if (type === "rematch") {
      this.rematch.peer = true;
      return this.tryRematch();
    }
    if (type === "claim") return this.finish({ outcome: "lose", reason: "connection" });
    if (d.turn !== this.turn || this.isMine() || this.phase === "over") return;

    if (type === "frame") {
      if (isPoses(d.poses) && Number.isFinite(d.s))
        this.frames.push({ s: d.s!, poses: d.poses, landed: !!d.landed, end: d.end });
      return;
    }
    if (this.phase !== "aim" || ![d.x, d.y, d.a].every(Number.isFinite)) return;
    if (type === "aim") {
      this.aimX = d.x!;
      this.aimAngle = d.a!;
    } else if (type === "drop") this.release(d as Aim);
  }

  private tryRematch() {
    if (!this.rematch.mine || !this.rematch.peer) return;
    this.round++;
    this.begin();
  }

  // ---- 進行 ----

  private release({ x, y, a }: Aim) {
    this.tower.add(this.currentSticker(), [x, y, a]);
    this.phase = "fall";
    this.carry = 0;
    this.playback = -PLAYBACK_DELAY;
    this.playLanded = false;
    this.frames = [{ s: 0, poses: this.tower.poses(), landed: false }];
    this.events.onSound("drop");
  }

  private finish(result: Result) {
    if (this.result) return;
    this.result = result;
    this.phase = "over";
    this.reward = this.events.onFinish(result, this.turn);
    this.events.onSound(result.outcome === "win" ? "win" : "lose");
  }

  private endTurn(end: "settled" | "fell", poses: Pose[]) {
    if (end === "fell") {
      const outcome = !this.peer ? "done" : this.isMine() ? "lose" : "win";
      return this.finish({ outcome, reason: "fell" });
    }
    this.tower.freeze(poses);
    this.turn++;
    this.startTurn(performance.now());
  }

  update(now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - (this.lastTick || now)) / 1000));
    this.lastTick = now;
    if (this.phase === "over") return;
    if (this.peer) this.checkConnection();
    if ((this.phase as View["phase"]) === "over") return;

    if (this.phase === "aim") {
      if (!this.canAct()) return;
      if (performance.now() - this.turnStart > TURN_SECONDS * 1000) return this.drop();
      if (now - this.lastSent > SEND_INTERVAL) {
        this.lastSent = now;
        this.sendAim();
      }
      return;
    }
    if (this.isMine()) this.simulate(dt, now);
    else this.replay(dt);
  }

  private sentAim = "";
  private sendAim() {
    const aim = this.aim();
    const key = JSON.stringify(aim);
    if (key === this.sentAim) return;
    this.sentAim = key;
    this.send("aim", aim);
  }

  private simulate(dt: number, now: number) {
    this.carry += dt;
    while (this.carry >= STEP) {
      this.carry -= STEP;
      const before = this.tower.landed;
      const state = this.tower.step();
      if (!before && this.tower.landed) this.events.onSound("land");
      if (state === "moving") continue;
      const poses = this.tower.poses();
      this.sendFrame(poses, state);
      return this.endTurn(state, poses);
    }
    if (now - this.lastSent > SEND_INTERVAL) {
      this.lastSent = now;
      this.sendFrame(this.tower.poses());
    }
  }

  private sendFrame(poses: Pose[], end?: Frame["end"]) {
    if (!this.room) return;
    const { simTime: s, landed } = this.tower;
    this.send("frame", { round: this.round, turn: this.turn, s, poses, landed, end });
  }

  private replay(dt: number) {
    const last = this.frames[this.frames.length - 1];
    this.playback = Math.min(this.playback + dt, last.s);
    while (this.frames.length > 1 && this.frames[1].s <= this.playback) this.frames.shift();
    const [a, b] = this.frames;
    if (a.landed && !this.playLanded) {
      this.playLanded = true;
      this.events.onSound("land");
    }
    if (a.end) return this.endTurn(a.end, a.poses);
    if (!b) return this.tower.setPoses(a.poses);
    const t = Math.max(0, (this.playback - a.s) / (b.s - a.s || 1));
    this.tower.setPoses(
      a.poses.map((p, i) => p.map((v, k) => v + ((b.poses[i]?.[k] ?? v) - v) * t) as Pose),
    );
  }

  private checkConnection() {
    const now = performance.now();
    if (!this.room?.connected()) {
      this.offlineAt ??= now;
      this.lastHeard = now;
      if (now - this.offlineAt > 60_000) this.finish({ outcome: "aborted", reason: "connection" });
      return;
    }
    this.offlineAt = null;
    const gone = this.peerGoneAt !== null && now - this.peerGoneAt > LEAVE_GRACE;
    // 自分の手番中は相手から何も届かないのが普通なので、相手の手番だけ沈黙を見る
    const silent = !this.isMine() && now - Math.max(this.lastHeard, this.turnStart) > SILENCE_LIMIT;
    if (!gone && !silent) return;
    this.send("claim", { round: this.round });
    this.finish({ outcome: "win", reason: "connection" });
  }

  top() {
    return this.topY;
  }

  view(): View {
    const now = performance.now();
    const recent = (r: Reaction | null) => (r && now - r.at < STAMP_SHOWN ? r : null);
    return {
      phase: this.phase,
      turn: this.turn,
      mine: this.isMine(),
      sticker: this.stickers[this.currentSticker()].name,
      seconds: Math.ceil(Math.max(0, Math.min(TURN_SECONDS, TURN_SECONDS - (now - this.turnStart) / 1000))),
      height: Math.round(this.topY * 10) / 10,
      count: this.turn,
      intro: now < this.turnStart && this.turn === 0,
      online: !this.peer || !!this.room?.connected(),
      result: this.result,
      reward: this.reward,
      stamps: { mine: recent(this.stamps.mine), peer: recent(this.stamps.peer) },
      rematch: { ...this.rematch },
    };
  }

  peerLeft() {
    return this.peerGoneAt !== null;
  }
}
