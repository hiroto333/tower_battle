import type { Sticker } from "./assets";
import type { CpuMode } from "./cpu";
import { RACE_GOAL_HEIGHT } from "./cpu-battle";
import type { MatchEvents, Sound } from "./match";
import { createRandomStage, spawnHeight, STEP, Tower, type Pose, type StageShape } from "./physics";
import type { Member, Room } from "./room";

const AIM_LIMIT = 4.6;
const INTRO_MS = 2000;
const SEND_INTERVAL = 180;
const LEAVE_GRACE = 10_000;

export type MultiSplitOutcome = "win" | "lose" | "draw" | "aborted";
export type MultiSplitResult = {
  outcome: MultiSplitOutcome;
  reason: "fell" | "left" | "connection";
  detail: string;
};

type LanePhase = "aim" | "fall" | "wait" | "fell";

export type LocalLane = {
  tower: Tower;
  phase: LanePhase;
  turn: number;
  aimX: number;
  aimAngle: number;
  spawnY: number;
  topY: number;
  carry: number;
};

export type RemoteLane = {
  member: Member;
  tower: Tower;
  phase: LanePhase;
  turn: number;
  aimX: number;
  aimAngle: number;
  spawnY: number;
  topY: number;
  eliminated: boolean;
  left: boolean;
};

export type RemoteLaneView = {
  member: Member;
  phase: LanePhase;
  height: number;
  count: number;
  eliminated: boolean;
  left: boolean;
};

export type MultiSplitView = {
  mode: CpuMode;
  connected: boolean;
  stageLabel: string;
  goalY: number | undefined;
  intro: boolean;
  elapsed: number;
  aliveCount: number;
  totalCount: number;
  player: {
    phase: LanePhase;
    sticker: string;
    height: number;
    count: number;
    canAct: boolean;
    eliminated: boolean;
  };
  others: RemoteLaneView[];
  result: MultiSplitResult | null;
  reward: number;
  rematch: { mine: boolean; ready: number; total: number };
};

type RemotePiece = { s: number; p: Pose };
type StatePacket = {
  round: number;
  turn: number;
  phase: LanePhase;
  aimX: number;
  aimAngle: number;
  spawnY: number;
  topY: number;
  pieces: RemotePiece[];
};

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

const isPose = (v: unknown): v is Pose =>
  Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

function normalizePlayers(me: Member, players: Member[]): Member[] {
  const map = new Map<string, Member>();
  map.set(me.id, me);
  for (const p of players) map.set(p.id, p);
  return [...map.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * みんなで乱戦（最大 15 人）用の同時進行バトルエンジン。
 * 各自の端末が自分のレーンを物理演算し、他の全員の観戦グリッドへ状態を配信する。
 * - race（急がば回れ）：全員同時・何度落としても OK・最初に 10m 到達した 1 人が優勝
 * - endurance（耐久）：1 手ずつ同じステッカーを積み、落ちた人から脱落・最後の 1 人が優勝
 */
export class MultiSplitBattleEngine {
  readonly players: Member[];
  readonly mode: CpuMode;
  stage!: StageShape;
  player!: LocalLane;
  others: RemoteLane[] = [];

  private round = 0;
  private startAt = 0;
  private lastTick = 0;
  private lastSent = 0;
  private lastSentKey = "";
  private elapsed = 0;
  private result: MultiSplitResult | null = null;
  private reward = 0;
  private leftIds = new Set<string>();
  private eliminatedIds = new Set<string>();
  private turnOutcomes = new Map<string, { turn: number; status: "wait" | "fell" }>();
  private rematchIds = new Set<string>();
  private goneAt = new Map<string, number>();
  private offlineAt: number | null = null;

  constructor(
    private stickers: Sticker[],
    readonly matchId: string,
    readonly me: Member,
    players: Member[],
    mode: CpuMode,
    private room: Room,
    private events: MatchEvents,
  ) {
    this.players = normalizePlayers(me, players);
    this.mode = mode;
    this.begin();
  }

  private stickerAt(turn: number) {
    return hash(`${this.matchId}/${this.round}/${turn}`) % this.stickers.length;
  }

  playerSticker() {
    return this.stickerAt(this.player.turn);
  }

  stickerFor(lane: RemoteLane) {
    return this.stickerAt(lane.turn);
  }

  private activePlayers() {
    return this.players.filter((p) => !this.leftIds.has(p.id));
  }

  private alivePlayers() {
    return this.players.filter((p) => !this.leftIds.has(p.id) && !this.eliminatedIds.has(p.id));
  }

  private begin() {
    this.stage = createRandomStage(hash(`${this.matchId}/stage/${this.round}`));
    this.eliminatedIds.clear();
    this.turnOutcomes.clear();
    this.rematchIds.clear();
    this.result = null;
    this.reward = 0;
    this.elapsed = 0;
    this.lastTick = 0;
    this.lastSent = 0;
    this.lastSentKey = "";
    this.startAt = performance.now() + INTRO_MS;

    const myTower = new Tower(this.stickers, this.stage);
    const topY = myTower.top();
    this.player = {
      tower: myTower,
      phase: "aim",
      turn: 0,
      aimX: 0,
      aimAngle: 0,
      spawnY: spawnHeight(topY, this.stickers[this.stickerAt(0)]),
      topY,
      carry: 0,
    };

    this.others = this.players
      .filter((p) => p.id !== this.me.id)
      .map((member) => {
        const tower = new Tower(this.stickers, this.stage);
        const tTop = tower.top();
        return {
          member,
          tower,
          phase: "aim" as LanePhase,
          turn: 0,
          aimX: 0,
          aimAngle: 0,
          spawnY: spawnHeight(tTop, this.stickers[this.stickerAt(0)]),
          topY: tTop,
          eliminated: false,
          left: this.leftIds.has(member.id),
        };
      });
  }

  private resetPlayerForNextTurn() {
    this.player.turn++;
    this.player.phase = "aim";
    this.player.aimX = 0;
    this.player.aimAngle = 0;
    this.player.topY = this.player.tower.top();
    this.player.spawnY = spawnHeight(this.player.topY, this.stickers[this.stickerAt(this.player.turn)]);
  }

  private canAct() {
    return (
      !this.result &&
      !this.eliminatedIds.has(this.me.id) &&
      this.player.phase === "aim" &&
      performance.now() >= this.startAt
    );
  }

  // ---- プレイヤー操作 ----

  moveTo(x: number) {
    if (!this.canAct()) return;
    this.player.aimX = Math.max(-AIM_LIMIT, Math.min(AIM_LIMIT, x));
  }

  rotate(direction: 1 | -1 = 1) {
    if (!this.canAct()) return;
    this.player.aimAngle -= (direction * Math.PI) / 4;
    this.events.onSound("rotate");
  }

  drop() {
    if (!this.canAct()) return;
    this.player.tower.add(this.playerSticker(), [
      this.player.aimX,
      this.player.spawnY,
      this.player.aimAngle,
    ]);
    this.player.phase = "fall";
    this.player.carry = 0;
    this.events.onSound("drop");
    this.sendState(true);
  }

  rematch() {
    if (!this.result || this.rematchIds.has(this.me.id)) return;
    this.rematchIds.add(this.me.id);
    this.send("rematch", { round: this.round });
    this.tryRematch();
  }

  leave() {
    this.send("bye");
    this.room.close();
  }

  canRematch() {
    return this.result?.reason === "fell" && this.activePlayers().length >= 2;
  }

  // ---- 通信 ----

  private send(type: string, data?: unknown) {
    this.room.publish(type, data).catch(() => {});
  }

  private sendState(force = false) {
    const poses = this.player.tower.poses();
    const packet: StatePacket = {
      round: this.round,
      turn: this.player.turn,
      phase: this.player.phase,
      aimX: Math.round(this.player.aimX * 100) / 100,
      aimAngle: Math.round(this.player.aimAngle * 100) / 100,
      spawnY: Math.round(this.player.spawnY * 100) / 100,
      topY: Math.round(this.player.topY * 100) / 100,
      pieces: this.player.tower.pieces.map((pc, i) => ({
        s: pc.sticker,
        p: poses[i] ?? [0, 0, 0],
      })),
    };
    const key = JSON.stringify(packet);
    if (!force && key === this.lastSentKey) return;
    this.lastSentKey = key;
    this.send("state", packet);
  }

  onMembers(members: Member[]) {
    const here = new Set(members.map((m) => m.id));
    const now = performance.now();
    for (const p of this.players) {
      if (p.id === this.me.id || this.leftIds.has(p.id)) continue;
      if (here.has(p.id)) this.goneAt.delete(p.id);
      else if (!this.goneAt.has(p.id)) this.goneAt.set(p.id, now);
    }
  }

  receive(from: string, type: string, data: unknown) {
    const lane = this.others.find((o) => o.member.id === from);
    if (!lane) return;
    this.goneAt.delete(from);
    const d = (data ?? {}) as Record<string, unknown>;

    if (type === "bye") {
      this.markLeft(from, "left");
      return;
    }
    if (d.round !== this.round) return;

    if (type === "rematch") {
      if (!this.leftIds.has(from)) this.rematchIds.add(from);
      this.tryRematch();
      return;
    }
    if (this.result) return;

    if (type === "goal" && this.mode === "race") {
      const sec = typeof d.elapsed === "number" ? d.elapsed.toFixed(1) : this.elapsed.toFixed(1);
      this.finish({
        outcome: "lose",
        reason: "fell",
        detail: `${lane.member.name}が ${sec} 秒で先に ${RACE_GOAL_HEIGHT}m 到達！`,
      });
      return;
    }

    if (type === "turn_result" && this.mode === "endurance") {
      const turn = Number(d.turn);
      const status = d.status;
      if (Number.isSafeInteger(turn) && (status === "wait" || status === "fell")) {
        this.turnOutcomes.set(from, { turn, status });
        if (turn === lane.turn) lane.phase = status;
        this.resolveEnduranceTurn();
      }
      return;
    }

    if (type === "state") {
      this.applyRemoteState(lane, d as Partial<StatePacket>);
    }
  }

  private applyRemoteState(lane: RemoteLane, s: Partial<StatePacket>) {
    if (typeof s.turn === "number" && Number.isSafeInteger(s.turn)) lane.turn = s.turn;
    if (s.phase === "aim" || s.phase === "fall" || s.phase === "wait" || s.phase === "fell") {
      lane.phase = s.phase;
    }
    if (typeof s.aimX === "number" && Number.isFinite(s.aimX)) lane.aimX = s.aimX;
    if (typeof s.aimAngle === "number" && Number.isFinite(s.aimAngle)) lane.aimAngle = s.aimAngle;
    if (typeof s.spawnY === "number" && Number.isFinite(s.spawnY)) lane.spawnY = s.spawnY;
    if (typeof s.topY === "number" && Number.isFinite(s.topY)) lane.topY = s.topY;

    if (Array.isArray(s.pieces)) {
      const valid = s.pieces.filter(
        (item): item is RemotePiece =>
          item !== null &&
          typeof item === "object" &&
          Number.isSafeInteger(item.s) &&
          item.s >= 0 &&
          item.s < this.stickers.length &&
          isPose(item.p),
      );
      const sameShape =
        valid.length === lane.tower.pieces.length &&
        valid.every((item, i) => lane.tower.pieces[i].sticker === item.s);
      if (!sameShape) {
        const nextTower = new Tower(this.stickers, this.stage);
        for (const item of valid) nextTower.add(item.s, item.p);
        lane.tower = nextTower;
      }
      lane.tower.setPoses(valid.map((item) => item.p));
    }
  }

  private markLeft(id: string, reason: "left" | "connection") {
    if (id === this.me.id || this.leftIds.has(id)) return;
    this.leftIds.add(id);
    this.goneAt.delete(id);
    this.rematchIds.delete(id);
    const lane = this.others.find((o) => o.member.id === id);
    if (lane) lane.left = true;

    if (this.result) {
      this.tryRematch();
      return;
    }
    const active = this.activePlayers();
    if (active.length <= 1) {
      this.finish({
        outcome: "win",
        reason,
        detail: reason === "left" ? "他のメンバーが退出しました" : "他のメンバーの接続が切れました",
      });
      return;
    }
    if (this.mode === "endurance") {
      this.resolveEnduranceTurn();
    }
  }

  private tryRematch() {
    if (!this.result) return;
    const active = this.activePlayers();
    if (active.length < 2) return;
    if (!active.every((p) => this.rematchIds.has(p.id))) return;
    this.round++;
    this.begin();
  }

  private checkConnection() {
    const now = performance.now();
    if (!this.room.connected()) {
      this.offlineAt ??= now;
      if (now - this.offlineAt > 60_000) {
        this.finish({ outcome: "aborted", reason: "connection", detail: "サーバーとの接続が切れました" });
      }
      return;
    }
    this.offlineAt = null;
    for (const [id, since] of [...this.goneAt.entries()]) {
      if (now - since > LEAVE_GRACE) {
        this.markLeft(id, "connection");
        if (this.result) return;
      }
    }
  }

  // ---- 更新ループ ----

  update(now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - (this.lastTick || now)) / 1000));
    this.lastTick = now;
    if (this.result) return;

    this.checkConnection();
    if (this.result) return;

    const started = performance.now() >= this.startAt;
    if (!started) return;
    this.elapsed += dt;

    if (!this.eliminatedIds.has(this.me.id) && this.player.phase === "fall") {
      this.stepPlayer(dt);
    }
    if (this.result) return;

    if (!this.eliminatedIds.has(this.me.id) && now - this.lastSent >= SEND_INTERVAL) {
      this.lastSent = now;
      this.sendState();
    }

    if (this.mode === "endurance") {
      this.resolveEnduranceTurn();
    }
  }

  private stepPlayer(dt: number) {
    this.player.carry += dt;
    while (this.player.carry >= STEP) {
      this.player.carry -= STEP;
      const beforeLanded = this.player.tower.landed;

      if (this.mode === "race") {
        const { state } = this.player.tower.stepRace();
        if (!beforeLanded && this.player.tower.landed) this.events.onSound("land");
        if (state === "moving") continue;

        const poses = this.player.tower.poses();
        this.player.tower.freeze(poses);
        this.player.topY = this.player.tower.top();

        if (this.player.topY >= RACE_GOAL_HEIGHT) {
          const sec = this.elapsed.toFixed(1);
          this.sendState(true);
          this.send("goal", { round: this.round, elapsed: this.elapsed });
          this.finish({
            outcome: "win",
            reason: "fell",
            detail: `${sec} 秒で一番に ${RACE_GOAL_HEIGHT}m 到達！`,
          });
          return;
        }
        this.resetPlayerForNextTurn();
        this.sendState(true);
        return;
      }

      // 耐久モード
      const state = this.player.tower.step();
      if (!beforeLanded && this.player.tower.landed) this.events.onSound("land");
      if (state === "moving") continue;

      if (state === "fell") {
        this.player.phase = "fell";
        this.turnOutcomes.set(this.me.id, { turn: this.player.turn, status: "fell" });
        this.sendState(true);
        this.send("turn_result", { round: this.round, turn: this.player.turn, status: "fell" });
        return;
      }
      const poses = this.player.tower.poses();
      this.player.tower.freeze(poses);
      this.player.topY = this.player.tower.top();
      this.player.phase = "wait";
      this.turnOutcomes.set(this.me.id, { turn: this.player.turn, status: "wait" });
      this.sendState(true);
      this.send("turn_result", { round: this.round, turn: this.player.turn, status: "wait" });
      return;
    }
  }

  private resolveEnduranceTurn() {
    if (this.result) return;
    const alive = this.alivePlayers();
    if (alive.length <= 1) {
      const winner = alive[0];
      if (!winner) return;
      this.finish({
        outcome: winner.id === this.me.id ? "win" : "lose",
        reason: "fell",
        detail: winner.id === this.me.id ? "最後まで生き残りました！" : `${winner.name} が優勝しました`,
      });
      return;
    }

    const currentTurn = this.player.turn;
    // 生存者全員がこのターンの結果を出したか確認
    const allDone = alive.every((p) => this.turnOutcomes.get(p.id)?.turn === currentTurn);
    if (!allDone) return;

    const survived = alive.filter((p) => this.turnOutcomes.get(p.id)?.status === "wait");
    const fell = alive.filter((p) => this.turnOutcomes.get(p.id)?.status === "fell");

    if (survived.length === 0) {
      // 最終ターンで残っていた全員が同時落下 → そのターンまで残っていた人は引き分け、以前の脱落者は負け
      const wasAlive = !this.eliminatedIds.has(this.me.id);
      this.finish({
        outcome: wasAlive ? "draw" : "lose",
        reason: "fell",
        detail: `${currentTurn + 1} 手目で残りの全員が同時に崩れました`,
      });
      return;
    }

    for (const p of fell) {
      this.eliminatedIds.add(p.id);
      const lane = this.others.find((o) => o.member.id === p.id);
      if (lane) lane.eliminated = true;
    }

    if (survived.length === 1) {
      const winner = survived[0];
      this.finish({
        outcome: winner.id === this.me.id ? "win" : "lose",
        reason: "fell",
        detail:
          winner.id === this.me.id
            ? `${currentTurn + 1} 手目で最後まで生き残りました！`
            : `${winner.name} が ${currentTurn + 1} 手目で優勝しました`,
      });
      return;
    }

    // 2 人以上生き残ったので次のターンへ（脱落者は観戦のまま turn だけ同期）
    this.turnOutcomes.clear();
    if (!this.eliminatedIds.has(this.me.id)) {
      this.resetPlayerForNextTurn();
      this.sendState(true);
    } else {
      this.player.turn++;
    }
  }

  private finish(result: MultiSplitResult) {
    if (this.result) return;
    this.result = result;
    const count = Math.max(this.player.tower.pieces.length, this.player.turn);
    if (result.outcome === "win" || result.outcome === "lose") {
      const height = Math.round(this.player.topY * 10) / 10;
      this.reward = this.events.onFinish({ outcome: result.outcome, reason: result.reason }, count, height);
    } else {
      this.reward = 0;
    }
    const sound: Sound = result.outcome === "win" ? "win" : "lose";
    this.events.onSound(sound);
  }

  view(): MultiSplitView {
    const now = performance.now();
    const active = this.activePlayers();
    const alive = this.alivePlayers();
    return {
      mode: this.mode,
      connected: this.room.connected(),
      stageLabel: this.stage.label,
      goalY: this.mode === "race" ? RACE_GOAL_HEIGHT : undefined,
      intro: now < this.startAt,
      elapsed: Math.floor(this.elapsed * 10) / 10,
      aliveCount: alive.length,
      totalCount: active.length,
      player: {
        phase: this.player.phase,
        sticker: this.stickers[this.playerSticker()].name,
        height: Math.round(this.player.topY * 10) / 10,
        count: this.player.tower.pieces.length,
        canAct: this.canAct(),
        eliminated: this.eliminatedIds.has(this.me.id),
      },
      others: this.others.map((o) => ({
        member: o.member,
        phase: o.phase,
        height: Math.round(o.topY * 10) / 10,
        count: o.tower.pieces.length,
        eliminated: o.eliminated,
        left: o.left,
      })),
      result: this.result,
      reward: this.reward,
      rematch: {
        mine: this.rematchIds.has(this.me.id),
        ready: active.filter((p) => this.rematchIds.has(p.id)).length,
        total: active.length,
      },
    };
  }
}
