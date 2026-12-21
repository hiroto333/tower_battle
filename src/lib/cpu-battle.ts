import type { Sticker } from "./assets";
import { CpuPlanner, type CpuDecision, type CpuMode, type FrozenPiece } from "./cpu";
import type { MatchEvents, Sound } from "./match";
import { createRandomStage, spawnHeight, STEP, Tower, type Pose, type StageShape } from "./physics";
import type { Member, Room } from "./room";

export const RACE_GOAL_HEIGHT = 10;
const AIM_LIMIT = 4.6;
const INTRO_MS = 1800;
const SEND_INTERVAL = 90;
const LEAVE_GRACE = 10_000;

export type CpuBattleOutcome = "win" | "lose" | "draw" | "aborted";
export type CpuBattleResult = {
  outcome: CpuBattleOutcome;
  reason: "fell" | "left" | "connection";
  detail: string;
};

type LanePhase = "aim" | "fall" | "wait" | "fell";

export type LaneState = {
  tower: Tower;
  frozen: FrozenPiece[];
  phase: LanePhase;
  turn: number;
  aimX: number;
  aimAngle: number;
  spawnY: number;
  topY: number;
  carry: number;
};

export type CpuBattleView = {
  mode: CpuMode;
  online: boolean;
  connected: boolean;
  opponent: Member;
  stageLabel: string;
  goalY: number | undefined;
  intro: boolean;
  elapsed: number;
  player: {
    phase: LanePhase;
    sticker: string;
    height: number;
    count: number;
    canAct: boolean;
  };
  cpu: {
    phase: LanePhase;
    sticker: string;
    height: number;
    count: number;
  };
  result: CpuBattleResult | null;
  reward: number;
  rematch: { mine: boolean; peer: boolean };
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

const CPU_OPPONENT: Member = { id: "__cpu__", name: "CPU" };

/**
 * 画面 2 分割・同じランダム床で行う対戦エンジン（CPU 戦 / オンライン 1 対 1 共通）。
 * - race（急がば回れ）：何度落としても OK、先に 10m 到達した方が勝ち
 * - endurance（耐久）：1 手ずつ同じ個数を積み、先に落とした方が負け
 */
export class CpuBattleEngine {
  readonly mode: CpuMode;
  readonly me: Member;
  readonly peer: Member | null;
  stage!: StageShape;
  player!: LaneState;
  cpu!: LaneState;

  private round = 0;
  private startAt = 0;
  private lastTick = 0;
  private lastSent = 0;
  private elapsed = 0;
  private result: CpuBattleResult | null = null;
  private reward = 0;
  private rematchState = { mine: false, peer: false };
  private peerGoneAt: number | null = null;
  private offlineAt: number | null = null;
  private remoteTurnOutcome: { turn: number; status: "wait" | "fell" } | null = null;
  private cpuPlanner: CpuPlanner | null = null;
  private cpuDecision: CpuDecision | null = null;
  private cpuStepsLeft = 0;
  private cpuRotateDir: 1 | -1 = 1;
  private cpuRotateTimer = 0;
  private cpuDropWait = 0;

  constructor(
    private stickers: Sticker[],
    readonly matchId: string,
    me: Member,
    mode: CpuMode,
    private events: MatchEvents,
    peer: Member | null = null,
    private room: Room | null = null,
  ) {
    this.me = me;
    this.mode = mode;
    this.peer = peer;
    this.begin();
  }

  isOnlineMatch() {
    return this.peer !== null && this.room !== null;
  }

  get opponent(): Member {
    return this.peer ?? CPU_OPPONENT;
  }

  private stickerAt(turn: number) {
    return hash(`${this.matchId}/${this.round}/${turn}`) % this.stickers.length;
  }

  playerSticker() {
    return this.stickerAt(this.player.turn);
  }

  cpuSticker() {
    return this.stickerAt(this.cpu.turn);
  }

  private createLane(): LaneState {
    const tower = new Tower(this.stickers, this.stage);
    const topY = tower.top();
    return {
      tower,
      frozen: [],
      phase: "aim",
      turn: 0,
      aimX: 0,
      aimAngle: 0,
      spawnY: spawnHeight(topY, this.stickers[this.stickerAt(0)]),
      topY,
      carry: 0,
    };
  }

  private begin() {
    this.stage = createRandomStage(hash(`${this.matchId}/stage/${this.round}`));
    this.player = this.createLane();
    this.cpu = this.createLane();
    this.startAt = performance.now() + INTRO_MS;
    this.lastTick = 0;
    this.lastSent = 0;
    this.elapsed = 0;
    this.result = null;
    this.reward = 0;
    this.rematchState = { mine: false, peer: false };
    this.remoteTurnOutcome = null;
    if (!this.isOnlineMatch()) this.prepareCpuTurn();
  }

  private prepareCpuTurn() {
    this.cpuDecision = null;
    this.cpuStepsLeft = 0;
    this.cpuRotateTimer = 0;
    this.cpuDropWait = 0;
    this.cpuPlanner = new CpuPlanner(
      this.mode,
      this.stickers,
      this.stage,
      this.cpu.frozen,
      this.cpuSticker(),
      this.stickerAt(this.cpu.turn + 1),
      this.cpu.topY,
      RACE_GOAL_HEIGHT,
    );
  }

  private resetLaneForNextTurn(lane: LaneState) {
    lane.turn++;
    lane.phase = "aim";
    lane.aimX = 0;
    lane.aimAngle = 0;
    lane.topY = lane.tower.top();
    lane.spawnY = spawnHeight(lane.topY, this.stickers[this.stickerAt(lane.turn)]);
  }

  private canAct() {
    return !this.result && this.player.phase === "aim" && performance.now() >= this.startAt;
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
    this.sendState();
  }

  rematch() {
    if (!this.result) return;
    if (!this.isOnlineMatch()) {
      this.round++;
      this.begin();
      return;
    }
    if (this.rematchState.mine) return;
    this.rematchState.mine = true;
    this.send("rematch", { round: this.round });
    this.tryRematch();
  }

  leave() {
    if (this.isOnlineMatch()) {
      this.send("bye");
      this.room?.close();
    }
  }

  canRematch() {
    if (!this.isOnlineMatch()) return true;
    return this.result?.reason === "fell" && this.peerGoneAt === null;
  }

  // ---- 通信（オンライン 2 分割戦） ----

  private send(type: string, data?: unknown) {
    this.room?.publish(type, data).catch(() => {});
  }

  private sendState() {
    if (!this.isOnlineMatch()) return;
    const poses = this.player.tower.poses();
    const packet: StatePacket = {
      round: this.round,
      turn: this.player.turn,
      phase: this.player.phase,
      aimX: this.player.aimX,
      aimAngle: this.player.aimAngle,
      spawnY: this.player.spawnY,
      topY: this.player.topY,
      pieces: this.player.tower.pieces.map((pc, i) => ({
        s: pc.sticker,
        p: poses[i] ?? [0, 0, 0],
      })),
    };
    this.send("state", packet);
  }

  onMembers(members: Member[]) {
    if (!this.peer) return;
    const here = members.some((m) => m.id === this.peer!.id);
    this.peerGoneAt = here ? null : (this.peerGoneAt ?? performance.now());
  }

  receive(from: string, type: string, data: unknown) {
    if (!this.peer || from !== this.peer.id) return;
    this.peerGoneAt = null;
    const d = (data ?? {}) as Record<string, unknown>;

    if (type === "bye") {
      this.peerGoneAt = -Infinity;
      return this.finish({ outcome: "win", reason: "left", detail: `${this.peer.name}が退出しました` });
    }
    if (d.round !== this.round) return;

    if (type === "rematch") {
      this.rematchState.peer = true;
      return this.tryRematch();
    }
    if (this.result) return;

    if (type === "goal" && this.mode === "race") {
      const sec = typeof d.elapsed === "number" ? d.elapsed.toFixed(1) : this.elapsed.toFixed(1);
      return this.finish({
        outcome: "lose",
        reason: "fell",
        detail: `${this.peer.name}が ${sec} 秒で先に ${RACE_GOAL_HEIGHT}m 到達しました`,
      });
    }

    if (type === "turn_result" && this.mode === "endurance") {
      const turn = Number(d.turn);
      const status = d.status;
      if (Number.isSafeInteger(turn) && (status === "wait" || status === "fell")) {
        this.remoteTurnOutcome = { turn, status };
        if (turn === this.cpu.turn) this.cpu.phase = status;
        this.resolveEnduranceTurn();
      }
      return;
    }

    if (type === "state") {
      this.applyRemoteState(d as Partial<StatePacket>);
    }
  }

  private applyRemoteState(s: Partial<StatePacket>) {
    if (typeof s.turn === "number" && Number.isSafeInteger(s.turn)) this.cpu.turn = s.turn;
    if (s.phase === "aim" || s.phase === "fall" || s.phase === "wait" || s.phase === "fell") {
      this.cpu.phase = s.phase;
    }
    if (typeof s.aimX === "number" && Number.isFinite(s.aimX)) this.cpu.aimX = s.aimX;
    if (typeof s.aimAngle === "number" && Number.isFinite(s.aimAngle)) this.cpu.aimAngle = s.aimAngle;
    if (typeof s.spawnY === "number" && Number.isFinite(s.spawnY)) this.cpu.spawnY = s.spawnY;
    if (typeof s.topY === "number" && Number.isFinite(s.topY)) this.cpu.topY = s.topY;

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
        valid.length === this.cpu.tower.pieces.length &&
        valid.every((item, i) => this.cpu.tower.pieces[i].sticker === item.s);
      if (!sameShape) {
        const nextTower = new Tower(this.stickers, this.stage);
        for (const item of valid) nextTower.add(item.s, item.p);
        this.cpu.tower = nextTower;
      }
      this.cpu.tower.setPoses(valid.map((item) => item.p));
    }
  }

  private tryRematch() {
    if (!this.rematchState.mine || !this.rematchState.peer) return;
    this.round++;
    this.begin();
  }

  private checkConnection() {
    const now = performance.now();
    if (!this.room?.connected()) {
      this.offlineAt ??= now;
      if (now - this.offlineAt > 60_000) {
        this.finish({ outcome: "aborted", reason: "connection", detail: "サーバーとの接続が切れました" });
      }
      return;
    }
    this.offlineAt = null;
    if (this.peerGoneAt !== null && now - this.peerGoneAt > LEAVE_GRACE) {
      this.finish({
        outcome: "win",
        reason: "connection",
        detail: `${this.opponent.name}の接続が切れました`,
      });
    }
  }

  // ---- 更新ループ ----

  update(now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - (this.lastTick || now)) / 1000));
    this.lastTick = now;
    if (this.result) return;

    if (this.isOnlineMatch()) {
      this.checkConnection();
      if (this.result) return;
    }

    const started = performance.now() >= this.startAt;
    if (started) this.elapsed += dt;

    // CPU 戦のときだけ CPU の思考・操作を回す
    if (!this.isOnlineMatch() && this.cpu.phase === "aim") {
      this.updateCpuAim(dt, started);
    }

    if (!started) return;

    if (this.player.phase === "fall") {
      this.stepLane(this.player, true, dt);
    }
    if (this.result) return;

    if (!this.isOnlineMatch() && this.cpu.phase === "fall") {
      this.stepLane(this.cpu, false, dt);
    }
    if (this.result) return;

    // オンライン戦：自分のレーン状態を定期的に相手へ配信
    if (this.isOnlineMatch() && now - this.lastSent >= SEND_INTERVAL) {
      this.lastSent = now;
      this.sendState();
    }

    if (this.mode === "endurance") {
      this.resolveEnduranceTurn();
    }
  }

  private resolveEnduranceTurn() {
    if (this.result) return;
    const pStatus = this.player.phase === "wait" || this.player.phase === "fell" ? this.player.phase : null;
    if (!pStatus) return;

    const cStatus = this.isOnlineMatch()
      ? this.remoteTurnOutcome?.turn === this.player.turn
        ? this.remoteTurnOutcome.status
        : null
      : this.cpu.phase === "wait" || this.cpu.phase === "fell"
        ? this.cpu.phase
        : null;

    if (!cStatus) return;

    const oppName = this.opponent.name;
    if (pStatus === "wait" && cStatus === "wait") {
      this.resetLaneForNextTurn(this.player);
      if (!this.isOnlineMatch()) {
        this.resetLaneForNextTurn(this.cpu);
        this.prepareCpuTurn();
      } else {
        this.remoteTurnOutcome = null;
        this.sendState();
      }
    } else if (pStatus === "wait" && cStatus === "fell") {
      this.finish({ outcome: "win", reason: "fell", detail: `${this.player.turn + 1} 手目で ${oppName} が崩れました` });
    } else if (pStatus === "fell" && cStatus === "wait") {
      this.finish({ outcome: "lose", reason: "fell", detail: `${this.player.turn + 1} 手目で崩れました` });
    } else {
      this.finish({ outcome: "draw", reason: "fell", detail: `${this.player.turn + 1} 手目で同時に崩れました` });
    }
  }

  private updateCpuAim(dt: number, started: boolean) {
    if (!this.cpuDecision && this.cpuPlanner) {
      const decided = this.cpuPlanner.work(8);
      if (decided) {
        this.cpuDecision = decided;
        if (decided.steps <= 4) {
          this.cpuStepsLeft = decided.steps;
          this.cpuRotateDir = 1;
        } else {
          this.cpuStepsLeft = 8 - decided.steps;
          this.cpuRotateDir = -1;
        }
        this.cpuRotateTimer = this.mode === "race" ? 0.08 : 0.11;
        this.cpuDropWait = this.mode === "race" ? 0.12 : 0.16;
      }
    }
    if (!started || !this.cpuDecision) return;

    if (this.cpuStepsLeft > 0) {
      this.cpuRotateTimer -= dt;
      if (this.cpuRotateTimer <= 0) {
        this.cpu.aimAngle -= (this.cpuRotateDir * Math.PI) / 4;
        this.cpuStepsLeft--;
        this.cpuRotateTimer = this.mode === "race" ? 0.08 : 0.1;
      }
    }

    const dx = this.cpuDecision.x - this.cpu.aimX;
    const speed = this.mode === "race" ? 8.5 : 6.5;
    if (Math.abs(dx) <= speed * dt) this.cpu.aimX = this.cpuDecision.x;
    else this.cpu.aimX += Math.sign(dx) * speed * dt;

    if (this.cpuStepsLeft === 0 && this.cpu.aimX === this.cpuDecision.x) {
      this.cpuDropWait -= dt;
      if (this.cpuDropWait <= 0) {
        this.cpu.aimX = this.cpuDecision.x;
        this.cpu.aimAngle = this.cpuDecision.angle;
        this.cpu.tower.add(this.cpuSticker(), [this.cpu.aimX, this.cpu.spawnY, this.cpu.aimAngle]);
        this.cpu.phase = "fall";
        this.cpu.carry = 0;
      }
    }
  }

  private stepLane(lane: LaneState, isPlayer: boolean, dt: number) {
    lane.carry += dt;
    while (lane.carry >= STEP) {
      lane.carry -= STEP;
      const beforeLanded = lane.tower.landed;

      if (this.mode === "race") {
        const { state } = lane.tower.stepRace();
        if (isPlayer && !beforeLanded && lane.tower.landed) this.events.onSound("land");
        if (state === "moving") continue;

        const poses = lane.tower.poses();
        lane.tower.freeze(poses);
        lane.frozen = lane.tower.pieces.map((p, i) => ({
          sticker: p.sticker,
          pose: poses[i] ?? [0, 0, 0],
        }));
        lane.topY = lane.tower.top();

        if (lane.topY >= RACE_GOAL_HEIGHT) {
          const sec = this.elapsed.toFixed(1);
          if (isPlayer) {
            this.sendState();
            this.send("goal", { round: this.round, elapsed: this.elapsed });
            this.finish({ outcome: "win", reason: "fell", detail: `${sec} 秒で ${RACE_GOAL_HEIGHT}m 到達！` });
          } else {
            this.finish({
              outcome: "lose",
              reason: "fell",
              detail: `${this.opponent.name}が ${sec} 秒で先に ${RACE_GOAL_HEIGHT}m 到達しました`,
            });
          }
          return;
        }
        this.resetLaneForNextTurn(lane);
        if (isPlayer) this.sendState();
        else this.prepareCpuTurn();
        return;
      }

      // 耐久モード
      const state = lane.tower.step();
      if (isPlayer && !beforeLanded && lane.tower.landed) this.events.onSound("land");
      if (state === "moving") continue;

      if (state === "fell") {
        lane.phase = "fell";
        if (isPlayer && this.isOnlineMatch()) {
          this.sendState();
          this.send("turn_result", { round: this.round, turn: lane.turn, status: "fell" });
        }
        return;
      }
      const poses = lane.tower.poses();
      lane.tower.freeze(poses);
      lane.frozen = lane.tower.pieces.map((p, i) => ({
        sticker: p.sticker,
        pose: poses[i] ?? [0, 0, 0],
      }));
      lane.topY = lane.tower.top();
      lane.phase = "wait";
      if (isPlayer && this.isOnlineMatch()) {
        this.sendState();
        this.send("turn_result", { round: this.round, turn: lane.turn, status: "wait" });
      }
      return;
    }
  }

  private finish(result: CpuBattleResult) {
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

  view(): CpuBattleView {
    const now = performance.now();
    return {
      mode: this.mode,
      online: this.isOnlineMatch(),
      connected: !this.isOnlineMatch() || !!this.room?.connected(),
      opponent: this.opponent,
      stageLabel: this.stage.label,
      goalY: this.mode === "race" ? RACE_GOAL_HEIGHT : undefined,
      intro: now < this.startAt,
      elapsed: Math.floor(this.elapsed * 10) / 10,
      player: {
        phase: this.player.phase,
        sticker: this.stickers[this.playerSticker()].name,
        height: Math.round(this.player.topY * 10) / 10,
        count: this.player.tower.pieces.length,
        canAct: this.canAct(),
      },
      cpu: {
        phase: this.cpu.phase,
        sticker: this.stickers[this.cpuSticker()].name,
        height: Math.round(this.cpu.topY * 10) / 10,
        count: this.cpu.tower.pieces.length,
      },
      result: this.result,
      reward: this.reward,
      rematch: { ...this.rematchState },
    };
  }
}
