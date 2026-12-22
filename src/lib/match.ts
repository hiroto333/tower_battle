import type { Sticker } from "./assets";
import { activeChaosLabels, type ChaosRules } from "./chaos";
import { spawnHeight, STAGE_HALF, STEP, Tower, type Pose } from "./physics";
import type { Member, Room } from "./room";

export const CHAOS_CPU_ID = "__cpu__";
export const CHAOS_CPU_MEMBER: Member = { id: CHAOS_CPU_ID, name: "CPU" };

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
  /** 崩した人の名前（主に乱戦時の表示用） */
  loser?: string;
};
export type Reaction = { name: string; at: number; sender?: string };
export type MatchEvents = {
  onSound(sound: Sound): void;
  /** 1 戦の決着ごとに 1 回だけ呼ばれ、もらえるコインを返す。height は崩れる前の塔の高さ（m） */
  onFinish(result: Result, count: number, height: number): number;
};
export type PlayerView = {
  id: string;
  name: string;
  crown?: number;
  active: boolean;
  current: boolean;
  next: boolean;
  me: boolean;
};
export type View = {
  phase: "aim" | "fall" | "over";
  turn: number;
  mine: boolean;
  currentPlayer: Member;
  nextPlayer: Member | null;
  myOrder: number;
  players: PlayerView[];
  sticker: string;
  seconds: number;
  height: number;
  count: number;
  intro: boolean;
  online: boolean;
  chaosLabels: string[];
  result: Result | null;
  reward: number;
  stamps: { mine: Reaction | null; peer: Reaction | null };
  rematch: { mine: boolean; peer: boolean; ready: number; total: number };
};
export type Sound = "rotate" | "drop" | "land" | "win" | "lose" | "stamp" | "gacha";

type Frame = { s: number; poses: Pose[]; landed: boolean; end?: "settled" | "fell" };
type Aim = { round: number; turn: number; x: number; y: number; a: number };
type FrozenPiece = { sticker: number; pose: Pose; scale: number };

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

const isPoses = (v: unknown): v is Pose[] =>
  Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));

function normalizePlayers(me: Member, players: Member[]): Member[] {
  const map = new Map<string, Member>();
  map.set(me.id, me);
  for (const p of players) map.set(p.id, p);
  return [...map.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function shuffleOrder(players: Member[], matchId: string, round: number): Member[] {
  if (players.length <= 1) return [...players];
  if (players.length === 2) {
    const first = (hash(matchId) + round) % 2;
    return first === 0 ? [players[0], players[1]] : [players[1], players[0]];
  }
  const list = [...players];
  for (let i = list.length - 1; i > 0; i--) {
    const j = hash(`${matchId}/${round}/order/${i}`) % (i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * 1 人練習・1 対 1・多人数乱戦（最大 15 人）の共通対戦ロジック。
 * 手番の人の端末だけが物理演算をし、他の全員に結果の座標を送る。
 * こうすると、端末ごとの計算のずれで勝敗が食い違うことがない。
 */
export class Match {
  readonly players: Member[];
  tower: Tower;
  phase: View["phase"] = "aim";
  aimX = 0;
  aimAngle = 0;
  spawnY = 0;

  private round = 0;
  private turn = 0;
  private placedCount = 0;
  private order: Member[] = [];
  private cursor = 0;
  private leftIds = new Set<string>();
  private frozenPieces: FrozenPiece[] = [];
  private result: Result | null = null;
  private reward = 0;
  private stamps: View["stamps"] = { mine: null, peer: null };
  private stampAt = new Map<string, number>();
  private rematchIds = new Set<string>();
  private turnStart = 0;
  private lastTick = 0;
  private lastSent = 0;
  private lastHeard = performance.now();
  private goneAt = new Map<string, number>();
  private offlineAt: number | null = null;
  private carry = 0;
  private frames: Frame[] = [];
  private playback = 0;
  private playLanded = false;
  private topY = 0;
  private cpuTarget: { x: number; steps: number; angle: number } | null = null;
  private cpuStepsLeft = 0;
  private cpuRotateDir: 1 | -1 = 1;
  private cpuRotateTimer = 0;
  private cpuDropWait = 0;
  private cpuThinkWait = 0;

  constructor(
    private stickers: Sticker[],
    readonly matchId: string,
    readonly me: Member,
    players: Member[],
    private room: Room | null,
    private events: MatchEvents,
    readonly chaos: ChaosRules | null = null,
  ) {
    this.players = normalizePlayers(me, players);
    this.tower = new Tower(stickers, null, chaos);
    this.begin();
  }

  /** 1 対 1 の相手。ソロや 3 人以上の乱戦では null */
  get peer(): Member | null {
    if (this.players.length !== 2) return null;
    return this.players.find((p) => p.id !== this.me.id) ?? null;
  }

  isSolo() {
    return this.players.length <= 1;
  }

  isCpu() {
    return this.room === null && this.players.some((p) => p.id === CHAOS_CPU_ID);
  }

  isOffline() {
    return this.room === null;
  }

  isBrawl() {
    return this.players.length > 2;
  }

  private isCpuTurn() {
    return this.isCpu() && this.currentPlayer().id === CHAOS_CPU_ID;
  }

  private turnSeconds() {
    return this.chaos?.speedTurn ? 10 : TURN_SECONDS;
  }

  currentScale() {
    if (!this.chaos?.chaosSize) return 1;
    const h = hash(`${this.matchId}/${this.round}/${this.turn}/scale`) % 1000;
    return Math.round((0.65 + (h / 1000) * 0.9) * 100) / 100;
  }

  private activePlayers() {
    return this.order.filter((p) => !this.leftIds.has(p.id));
  }

  private findNextActiveCursor(from: number): number {
    for (let i = 0; i < this.order.length; i++) {
      const idx = (from + i) % this.order.length;
      if (!this.leftIds.has(this.order[idx].id)) return idx;
    }
    return 0;
  }

  currentPlayer(): Member {
    return this.order[this.cursor] ?? this.me;
  }

  private nextPlayer(): Member | null {
    const active = this.activePlayers();
    if (active.length <= 1) return null;
    const nextIdx = this.findNextActiveCursor((this.cursor + 1) % this.order.length);
    return this.order[nextIdx] ?? null;
  }

  private begin() {
    this.tower = new Tower(this.stickers, null, this.chaos);
    this.frozenPieces = [];
    this.turn = 0;
    this.placedCount = 0;
    this.result = null;
    this.reward = 0;
    this.rematchIds.clear();
    this.topY = 0;
    this.order = shuffleOrder(this.players, this.matchId, this.round);
    this.cursor = this.findNextActiveCursor(0);
    this.startTurn(performance.now() + INTRO_MS);
  }

  private startTurn(at: number) {
    this.phase = "aim";
    this.turnStart = at;
    this.lastHeard = performance.now();
    this.aimX = 0;
    this.aimAngle = 0;
    this.sentAim = "";
    this.frames = [];
    this.topY = this.tower.top();
    this.spawnY = spawnHeight(this.topY, this.stickers[this.currentSticker()], this.currentScale());
    this.cpuTarget = null;
    this.cpuStepsLeft = 0;
    this.cpuRotateTimer = 0;
    this.cpuDropWait = 0;
    this.cpuThinkWait = 0.25;
  }

  currentSticker() {
    return hash(`${this.matchId}/${this.round}/${this.turn}`) % this.stickers.length;
  }

  isMine() {
    return this.currentPlayer().id === this.me.id;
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
    if (this.isOffline() || (this.stamps.mine && now - this.stamps.mine.at < STAMP_COOLDOWN)) return;
    this.stamps.mine = { name, at: now };
    this.send("stamp", { name });
    this.events.onSound("stamp");
  }

  requestRematch() {
    if (!this.result || this.rematchIds.has(this.me.id)) return;
    if (this.isOffline()) {
      this.round++;
      return this.begin();
    }
    this.rematchIds.add(this.me.id);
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
    if (this.isSolo()) return;
    const here = new Set(members.map((m) => m.id));
    const now = performance.now();
    for (const p of this.players) {
      if (p.id === this.me.id || this.leftIds.has(p.id)) continue;
      if (here.has(p.id)) this.goneAt.delete(p.id);
      else if (!this.goneAt.has(p.id)) this.goneAt.set(p.id, now);
    }
  }

  receive(from: string, type: string, data: unknown) {
    const sender = this.players.find((p) => p.id === from);
    if (!sender || from === this.me.id) return;
    const now = performance.now();
    this.goneAt.delete(from);
    if (from === this.currentPlayer().id) this.lastHeard = now;

    const d = (data ?? {}) as Partial<
      Aim & { s: number; poses: Pose[]; landed: boolean; end: Frame["end"]; skipId: string }
    >;

    if (type === "bye") {
      return this.markLeft(from, "left");
    }
    if (type === "stamp") {
      const { name } = (data ?? {}) as { name?: unknown };
      const last = this.stampAt.get(from) ?? 0;
      if (typeof name !== "string" || now - last < STAMP_COOLDOWN / 2) return;
      this.stampAt.set(from, now);
      this.stamps.peer = { name, at: now, sender: this.isBrawl() ? sender.name : undefined };
      return this.events.onSound("stamp");
    }
    if (d.round !== this.round) return;
    if (type === "rematch") {
      if (!this.leftIds.has(from)) this.rematchIds.add(from);
      return this.tryRematch();
    }
    if (type === "claim") {
      if (!this.isBrawl()) return this.finish({ outcome: "lose", reason: "connection" });
      return;
    }
    if (type === "skip") {
      if (
        this.phase !== "over" &&
        d.turn === this.turn &&
        typeof d.skipId === "string" &&
        d.skipId !== this.me.id
      ) {
        this.markLeft(d.skipId, "connection");
      }
      return;
    }

    if (from !== this.currentPlayer().id || d.turn !== this.turn || this.isMine() || this.phase === "over")
      return;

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

  private markLeft(id: string, reason: "left" | "connection") {
    if (id === this.me.id || this.leftIds.has(id)) return;
    this.leftIds.add(id);
    this.goneAt.delete(id);
    this.rematchIds.delete(id);

    if (this.phase === "over") {
      this.tryRematch();
      return;
    }

    const active = this.activePlayers();
    if (active.length <= 1) {
      return this.finish({ outcome: "win", reason });
    }

    if (this.currentPlayer().id === id) {
      // 落下中に抜けた場合は直前の確定状態に復元してから次の人のターンへ進む
      if (this.phase === "fall") this.restoreFrozenTower();
      this.turn++;
      this.cursor = this.findNextActiveCursor((this.cursor + 1) % this.order.length);
      this.startTurn(performance.now());
    }
  }

  private restoreFrozenTower() {
    this.tower = new Tower(this.stickers, null, this.chaos);
    for (const item of this.frozenPieces) this.tower.add(item.sticker, item.pose, item.scale);
    if (this.frozenPieces.length) this.tower.freeze(this.frozenPieces.map((item) => item.pose));
  }

  private tryRematch() {
    if (!this.result) return;
    const active = this.activePlayers();
    if (active.length < 2) return;
    if (!active.every((p) => this.rematchIds.has(p.id))) return;
    this.round++;
    this.begin();
  }

  // ---- 進行 ----

  private release({ x, y, a }: Aim) {
    this.tower.add(this.currentSticker(), [x, y, a], this.currentScale());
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
    this.reward = this.events.onFinish(result, this.placedCount, Math.round(this.topY * 10) / 10);
    this.events.onSound(result.outcome === "win" ? "win" : "lose");
  }

  private endTurn(end: "settled" | "fell", poses: Pose[]) {
    if (end === "fell") {
      const loser = this.currentPlayer();
      const outcome = this.isSolo() ? "done" : this.isMine() ? "lose" : "win";
      return this.finish({ outcome, reason: "fell", loser: loser.name });
    }
    this.tower.freeze(poses);
    this.frozenPieces = this.tower.pieces.map((p, i) => ({
      sticker: p.sticker,
      pose: poses[i] ?? [0, 0, 0],
      scale: p.scale,
    }));
    this.placedCount++;
    this.turn++;
    this.cursor = this.findNextActiveCursor((this.cursor + 1) % this.order.length);
    this.startTurn(performance.now());
  }

  update(now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - (this.lastTick || now)) / 1000));
    this.lastTick = now;
    if (this.phase === "over") return;
    if (!this.isOffline()) this.checkConnection();
    if ((this.phase as View["phase"]) === "over") return;

    if (this.phase === "aim") {
      if (this.isCpuTurn()) {
        this.updateCpuAim(dt);
        return;
      }
      if (!this.canAct()) return;
      if (performance.now() - this.turnStart > this.turnSeconds() * 1000) return this.drop();
      if (now - this.lastSent > SEND_INTERVAL) {
        this.lastSent = now;
        this.sendAim();
      }
      return;
    }
    if (this.isMine() || this.isCpuTurn()) this.simulate(dt, now);
    else this.replay(dt);
  }

  private pickChaosCpuMove(): { x: number; steps: number; angle: number } {
    const sticker = this.currentSticker();
    const scale = this.currentScale();
    let best: { x: number; steps: number; angle: number; score: number } | null = null;
    let fallback: { x: number; steps: number; angle: number; time: number } | null = null;

    for (let steps = 0; steps < 8; steps++) {
      const angle = -(steps * Math.PI) / 4;
      for (let i = 0; i < 11; i++) {
        const x = Math.round((-STAGE_HALF + (STAGE_HALF * 2 * i) / 10) * 100) / 100;
        const t = new Tower(this.stickers, null, this.chaos);
        for (const f of this.frozenPieces) t.add(f.sticker, f.pose, f.scale);
        if (this.frozenPieces.length) t.freeze(this.frozenPieces.map((f) => f.pose));
        t.add(sticker, [x, this.spawnY, angle], scale);
        let st: "moving" | "settled" | "fell" = "moving";
        for (let step = 0; step < 300 && st === "moving"; step++) st = t.step();
        if (st === "settled") {
          const score = t.top() * 1.3 + Math.abs(x) * 0.4 - t.simTime * 0.5;
          if (!best || score > best.score) best = { x, steps, angle, score };
        } else if (!fallback || t.simTime > fallback.time) {
          fallback = { x, steps, angle, time: t.simTime };
        }
      }
    }
    if (best) return { x: best.x, steps: best.steps, angle: best.angle };
    if (fallback) return { x: fallback.x, steps: fallback.steps, angle: fallback.angle };
    return { x: 0, steps: 0, angle: 0 };
  }

  private updateCpuAim(dt: number) {
    if (performance.now() < this.turnStart) return;
    if (!this.cpuTarget) {
      this.cpuThinkWait -= dt;
      if (this.cpuThinkWait > 0) return;
      const move = this.pickChaosCpuMove();
      this.cpuTarget = move;
      if (move.steps <= 4) {
        this.cpuStepsLeft = move.steps;
        this.cpuRotateDir = 1;
      } else {
        this.cpuStepsLeft = 8 - move.steps;
        this.cpuRotateDir = -1;
      }
      this.cpuRotateTimer = 0.1;
      this.cpuDropWait = 0.18;
    }

    if (this.cpuStepsLeft > 0) {
      this.cpuRotateTimer -= dt;
      if (this.cpuRotateTimer <= 0) {
        this.aimAngle -= (this.cpuRotateDir * Math.PI) / 4;
        this.cpuStepsLeft--;
        this.cpuRotateTimer = 0.1;
        this.events.onSound("rotate");
      }
    }
    const dx = this.cpuTarget.x - this.aimX;
    const maxMove = 6.5 * dt;
    if (Math.abs(dx) <= maxMove) this.aimX = this.cpuTarget.x;
    else this.aimX += Math.sign(dx) * maxMove;

    if (this.cpuStepsLeft === 0 && this.aimX === this.cpuTarget.x) {
      this.cpuDropWait -= dt;
      if (this.cpuDropWait <= 0) {
        this.aimX = this.cpuTarget.x;
        this.aimAngle = this.cpuTarget.angle;
        this.release(this.aim());
      }
    }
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

    if (!this.isBrawl()) {
      const peer = this.peer;
      if (!peer) return;
      const goneSince = this.goneAt.get(peer.id);
      const gone = goneSince !== undefined && now - goneSince > LEAVE_GRACE;
      // 自分の手番中は相手から何も届かないのが普通なので、相手の手番だけ沈黙を見る
      const silent = !this.isMine() && now - Math.max(this.lastHeard, this.turnStart) > SILENCE_LIMIT;
      if (!gone && !silent) return;
      this.send("claim", { round: this.round });
      this.finish({ outcome: "win", reason: "connection" });
      return;
    }

    // 乱戦モード：離脱した人を検出し、手番中の人が沈黙したらスキップする
    const current = this.currentPlayer();
    const active = this.activePlayers();
    const leader = active
      .filter((p) => p.id !== current.id)
      .sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    const isLeader = leader?.id === this.me.id;

    for (const [id, since] of [...this.goneAt.entries()]) {
      const elapsed = now - since;
      if (elapsed > LEAVE_GRACE && (isLeader || elapsed > LEAVE_GRACE + 2500)) {
        if (isLeader) this.send("skip", { round: this.round, turn: this.turn, skipId: id });
        this.markLeft(id, "connection");
        if ((this.phase as View["phase"]) === "over") return;
      }
    }

    const silent = !this.isMine() && now - Math.max(this.lastHeard, this.turnStart) > SILENCE_LIMIT;
    if (silent && isLeader) {
      this.send("skip", { round: this.round, turn: this.turn, skipId: current.id });
      this.markLeft(current.id, "connection");
    }
  }

  top() {
    return this.topY;
  }

  view(): View {
    const now = performance.now();
    const recent = (r: Reaction | null) => (r && now - r.at < STAMP_SHOWN ? r : null);
    const current = this.currentPlayer();
    const next = this.nextPlayer();
    const active = this.activePlayers();
    const myOrder = Math.max(1, this.order.findIndex((p) => p.id === this.me.id) + 1);
    const mineRematch = this.rematchIds.has(this.me.id);
    const peerRematch = active.some((p) => p.id !== this.me.id && this.rematchIds.has(p.id));

    return {
      phase: this.phase,
      turn: this.turn,
      mine: this.isMine(),
      currentPlayer: current,
      nextPlayer: next,
      myOrder,
      players: this.order.map((p) => ({
        id: p.id,
        name: p.name,
        crown: p.crown,
        active: !this.leftIds.has(p.id),
        current: p.id === current.id,
        next: next !== null && p.id === next.id,
        me: p.id === this.me.id,
      })),
      sticker: this.stickers[this.currentSticker()].name,
      seconds: Math.ceil(
        Math.max(0, Math.min(this.turnSeconds(), this.turnSeconds() - (now - this.turnStart) / 1000)),
      ),
      height: Math.round(this.topY * 10) / 10,
      count: this.placedCount,
      intro: now < this.turnStart && this.turn === 0,
      online: this.isOffline() || !!this.room?.connected(),
      chaosLabels: activeChaosLabels(this.chaos),
      result: this.result,
      reward: this.reward,
      stamps: { mine: recent(this.stamps.mine), peer: recent(this.stamps.peer) },
      rematch: {
        mine: mineRematch,
        peer: peerRematch,
        ready: active.filter((p) => this.rematchIds.has(p.id)).length,
        total: active.length,
      },
    };
  }

  canRematch() {
    if (this.isOffline()) return true;
    return this.result?.reason === "fell" && this.activePlayers().length >= 2;
  }
}
