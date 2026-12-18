import type { Sticker } from "./assets";
import { CpuPlanner, type CpuDecision, type CpuMode, type FrozenPiece } from "./cpu";
import type { MatchEvents, Sound } from "./match";
import { createRandomStage, spawnHeight, STEP, Tower, type StageShape } from "./physics";
import type { Member } from "./room";

export const RACE_GOAL_HEIGHT = 10;
const AIM_LIMIT = 4.6;
const INTRO_MS = 1800;

export type CpuBattleOutcome = "win" | "lose" | "draw";
export type CpuBattleResult = {
  outcome: CpuBattleOutcome;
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
};

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * 画面 2 分割・同じランダム床で行う CPU 戦エンジン。
 * - race（急がば回れ）：何度落としても OK、先に 10m 到達した方が勝ち
 * - endurance（耐久）：1 手ずつ同じ個数を積み、先に落とした方が負け
 */
export class CpuBattleEngine {
  readonly mode: CpuMode;
  readonly me: Member;
  stage!: StageShape;
  player!: LaneState;
  cpu!: LaneState;

  private round = 0;
  private startAt = 0;
  private lastTick = 0;
  private elapsed = 0;
  private result: CpuBattleResult | null = null;
  private reward = 0;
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
  ) {
    this.me = me;
    this.mode = mode;
    this.begin();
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
    this.elapsed = 0;
    this.result = null;
    this.reward = 0;
    this.prepareCpuTurn();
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
  }

  rematch() {
    if (!this.result) return;
    this.round++;
    this.begin();
  }

  // ---- 更新ループ ----

  update(now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - (this.lastTick || now)) / 1000));
    this.lastTick = now;
    if (this.result) return;

    const started = performance.now() >= this.startAt;
    if (started) this.elapsed += dt;

    // CPU の思考と操作（イントロ中から裏で先読み計算を開始しておく）
    if (this.cpu.phase === "aim") {
      this.updateCpuAim(dt, started);
    }

    if (!started) return;

    if (this.player.phase === "fall") {
      this.stepLane(this.player, true, dt);
    }
    if (this.result) return;

    if (this.cpu.phase === "fall") {
      this.stepLane(this.cpu, false, dt);
    }
    if (this.result) return;

    // 耐久モード：両者のその手が終わったら勝敗判定または次ターンへ
    if (this.mode === "endurance") {
      const pDone = this.player.phase === "wait" || this.player.phase === "fell";
      const cDone = this.cpu.phase === "wait" || this.cpu.phase === "fell";
      if (pDone && cDone) {
        if (this.player.phase === "wait" && this.cpu.phase === "wait") {
          this.resetLaneForNextTurn(this.player);
          this.resetLaneForNextTurn(this.cpu);
          this.prepareCpuTurn();
        } else if (this.player.phase === "wait" && this.cpu.phase === "fell") {
          this.finish({ outcome: "win", detail: `${this.player.turn + 1} 手目で CPU が崩れました` });
        } else if (this.player.phase === "fell" && this.cpu.phase === "wait") {
          this.finish({ outcome: "lose", detail: `${this.player.turn + 1} 手目で崩れました` });
        } else {
          this.finish({ outcome: "draw", detail: `${this.player.turn + 1} 手目で同時に崩れました` });
        }
      }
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
          this.finish(
            isPlayer
              ? { outcome: "win", detail: `${sec} 秒で ${RACE_GOAL_HEIGHT}m 到達！` }
              : { outcome: "lose", detail: `CPU が ${sec} 秒で先に ${RACE_GOAL_HEIGHT}m 到達しました` },
          );
          return;
        }
        this.resetLaneForNextTurn(lane);
        if (!isPlayer) this.prepareCpuTurn();
        return;
      }

      // 耐久モード
      const state = lane.tower.step();
      if (isPlayer && !beforeLanded && lane.tower.landed) this.events.onSound("land");
      if (state === "moving") continue;

      if (state === "fell") {
        lane.phase = "fell";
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
      return;
    }
  }

  private finish(result: CpuBattleResult) {
    if (this.result) return;
    this.result = result;
    const count = Math.max(this.player.tower.pieces.length, this.player.turn);
    if (result.outcome === "win" || result.outcome === "lose") {
      const height = Math.round(this.player.topY * 10) / 10;
      this.reward = this.events.onFinish({ outcome: result.outcome, reason: "fell" }, count, height);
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
    };
  }
}
