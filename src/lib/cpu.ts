import type { Sticker } from "./assets";
import { spawnHeight, STAGE_HALF, Tower, type Pose, type StageShape } from "./physics";

export type FrozenPiece = { sticker: number; pose: Pose };
export type CpuDecision = { x: number; steps: number; angle: number };
export type CpuMode = "race" | "endurance";

type Candidate = {
  x: number;
  steps: number;
  angle: number;
};

type Evaluated = Candidate & {
  settled: boolean;
  simTime: number;
  poses: Pose[];
  top: number;
  stage1Score: number;
  nextSurvivals: number;
  nextTests: number;
};

const AIM_LIMIT = 4.6;
const ROTATION_STEPS = 8;
const RACE_X_SAMPLES = 13;
const ENDURANCE_X_SAMPLES = 15;
const ZOOM_TOP_COUNT = 4;
const ZOOM_OFFSETS = [-0.24, -0.18, -0.12, -0.06, 0.06, 0.12, 0.18, 0.24];
const DESPERATE_ZOOM_COUNT = 6;
const DESPERATE_OFFSETS = [-0.3, -0.25, -0.2, -0.15, -0.1, -0.05, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3];
/** 耐久モードの 2 手先読み：自分の次の手番が最も安定する手を選ぶ */
const ENDURANCE_LOOKAHEAD_TOP = 5;
const NEXT_ANGLES = [0, 2, 4, 6];
const NEXT_X_SAMPLES = 7;
const MAX_THINK_MS_RACE = 900;
const MAX_THINK_MS_ENDURANCE = 2000;

function cloneTower(stickers: Sticker[], frozen: FrozenPiece[], stage: StageShape | null): Tower {
  const t = new Tower(stickers, stage);
  for (const item of frozen) t.add(item.sticker, item.pose);
  if (frozen.length) t.freeze(frozen.map((item) => item.pose));
  return t;
}

function towerHorizontalBounds(
  stickers: Sticker[],
  frozen: FrozenPiece[],
  stage: StageShape | null,
): [number, number] {
  let minX = stage ? stage.minX : -STAGE_HALF;
  let maxX = stage ? stage.maxX : STAGE_HALF;
  if (!frozen.length) return [Math.max(-AIM_LIMIT, minX), Math.min(AIM_LIMIT, maxX)];
  const t = cloneTower(stickers, frozen, stage);
  for (const { sticker, body } of t.pieces) {
    for (const poly of stickers[sticker].polys) {
      for (const [x, y] of poly) {
        const wx = body.getWorldPoint({ x, y }).x;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
      }
    }
  }
  return [Math.max(-AIM_LIMIT, minX - 0.55), Math.min(AIM_LIMIT, maxX + 0.55)];
}

/** モード別の 1 次評価関数 */
function scoreStage1(
  mode: CpuMode,
  stickers: Sticker[],
  tower: Tower,
  before: FrozenPiece[],
  after: Pose[],
  x: number,
  simTime: number,
  goalY: number,
): { score: number; top: number } {
  const top = tower.top();

  let drift = 0;
  for (let i = 0; i < before.length; i++) {
    const [bx, by, ba] = before[i].pose;
    const [ax, ay, aa] = after[i] ?? [bx, by, ba];
    drift += Math.hypot(ax - bx, ay - by) + Math.abs(aa - ba) * 0.4;
  }

  if (mode === "race") {
    // 急がば回れ：ゴール到達なら即大ボーナス、それ以外は「高さ最大・静止最速・崩れない」を優先
    const goalBonus = top >= goalY ? 1000 : 0;
    const centerBonus = -Math.abs(x) * 0.15;
    return {
      top,
      score: goalBonus + top * 4.2 - simTime * 1.1 - drift * 2.4 + centerBonus,
    };
  }

  // 耐久モード：平らで広い安定した足場を保ち、中央寄りで絶対に崩れない構造を作る
  let flatTopLen = 0;
  let topMinX = Infinity;
  let topMaxX = -Infinity;
  const band = Math.max(0, top - 1.4);

  for (const { sticker, body } of tower.pieces) {
    for (const poly of stickers[sticker].polys) {
      const world = poly.map(([px, py]) => body.getWorldPoint({ x: px, y: py }));
      for (let i = 0; i < world.length; i++) {
        const a = world[i];
        const b = world[(i + 1) % world.length];
        if (a.y >= band) {
          if (a.x < topMinX) topMinX = a.x;
          if (a.x > topMaxX) topMaxX = a.x;
        }
        if (a.y >= band || b.y >= band) {
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const len = Math.hypot(ex, ey);
          if (len > 0.05 && ex < 0 && Math.abs(ey) / len < 0.28) {
            flatTopLen += len;
          }
        }
      }
    }
  }

  const topWidth = Number.isFinite(topMinX) ? Math.max(0.2, topMaxX - topMinX) : 0;
  // 低く・広く・平らに・ズレなく積むほど耐久力が最大化される
  const lowHeightBonus = -top * 0.9;
  const wideStableBonus = Math.min(5.0, topWidth) * 1.2 + flatTopLen * 1.8;
  const centerBonus = -Math.abs(x) * 0.45;
  const stabilityPenalty = drift * 3.5 + simTime * 1.2;

  return {
    top,
    score: lowHeightBonus + wideStableBonus + centerBonus - stabilityPenalty,
  };
}

function buildCoarseCandidates(minX: number, maxX: number, samples: number): Candidate[] {
  const xs: number[] = [];
  for (let i = 0; i < samples; i++) {
    const ratio = i / (samples - 1);
    xs.push(Math.round((minX + (maxX - minX) * ratio) * 100) / 100);
  }
  const out: Candidate[] = [];
  for (let steps = 0; steps < ROTATION_STEPS; steps++) {
    const angle = -(steps * Math.PI) / 4;
    for (const x of xs) out.push({ x, steps, angle });
  }
  return out;
}

function clampX(x: number) {
  return Math.round(Math.max(-AIM_LIMIT, Math.min(AIM_LIMIT, x)) * 1000) / 1000;
}

/**
 * ランダム地形対応・2 モード専用最強 CPU：
 * - race（急がば回れ）：10m ゴール即決＋最高速・最高到達点探索
 * - endurance（耐久）：3 段階探索（粗探索 → ミリ単位ズームイン → 自分の次手番の生存率最大化）
 */
export class CpuPlanner {
  private startedAt = performance.now();
  private phase: "coarse" | "zoom" | "lookahead" | "done" = "coarse";
  private coarseQueue: Candidate[];
  private coarseIndex = 0;
  private zoomQueue: Candidate[] = [];
  private zoomIndex = 0;
  private evaluated: Evaluated[] = [];
  private testedKeys = new Set<string>();
  private finalists: Evaluated[] = [];
  private lookaheadIndex = 0;
  private lookaheadSubIndex = 0;
  private lookaheadCases: { x: number; angle: number }[] = [];
  private decision: CpuDecision | null = null;
  private spawnY: number;

  constructor(
    private mode: CpuMode,
    private stickers: Sticker[],
    private stage: StageShape | null,
    private frozen: FrozenPiece[],
    private currentSticker: number,
    private nextSticker: number,
    topY: number,
    private goalY = 10,
  ) {
    this.spawnY = spawnHeight(topY, stickers[currentSticker]);
    const [minX, maxX] = towerHorizontalBounds(stickers, frozen, stage);
    const samples = mode === "race" ? RACE_X_SAMPLES : ENDURANCE_X_SAMPLES;
    this.coarseQueue = buildCoarseCandidates(minX, maxX, samples);
  }

  get result(): CpuDecision | null {
    return this.decision;
  }

  work(budgetMs = 10): CpuDecision | null {
    if (this.decision) return this.decision;
    const now = performance.now();
    const deadline = now + budgetMs;
    const maxThink = this.mode === "race" ? MAX_THINK_MS_RACE : MAX_THINK_MS_ENDURANCE;

    if (this.phase !== "coarse" && now - this.startedAt > maxThink) {
      return this.finalize();
    }

    if (this.phase === "coarse") {
      while (this.coarseIndex < this.coarseQueue.length) {
        const ev = this.evaluateStage1(this.coarseQueue[this.coarseIndex++]);
        // 急がば回れモード：10m に到達して静止する手を見つけたら即決！
        if (this.mode === "race" && ev?.settled && ev.top >= this.goalY) {
          this.phase = "done";
          this.decision = { x: ev.x, steps: ev.steps, angle: ev.angle };
          return this.decision;
        }
        if (performance.now() >= deadline) return null;
      }
      this.prepareZoomPhase();
      this.phase = "zoom";
    }

    if (this.phase === "zoom") {
      while (this.zoomIndex < this.zoomQueue.length) {
        const ev = this.evaluateStage1(this.zoomQueue[this.zoomIndex++]);
        if (this.mode === "race" && ev?.settled && ev.top >= this.goalY) {
          this.phase = "done";
          this.decision = { x: ev.x, steps: ev.steps, angle: ev.angle };
          return this.decision;
        }
        if (performance.now() >= deadline) return null;
      }
      if (this.mode === "race") return this.finalize();
      if (!this.prepareLookaheadPhase()) return this.decision;
      this.phase = "lookahead";
    }

    // 耐久モードの第 3 段階：自分の次の手番が最も生き残りやすい土台を選ぶ
    if (this.phase === "lookahead") {
      while (this.lookaheadIndex < this.finalists.length) {
        const item = this.finalists[this.lookaheadIndex];
        const test = this.lookaheadCases[this.lookaheadSubIndex++];
        if (test) {
          const afterFrozen: FrozenPiece[] = [
            ...this.frozen.map((f, i) => ({ sticker: f.sticker, pose: item.poses[i] ?? f.pose })),
            {
              sticker: this.currentSticker,
              pose: item.poses[this.frozen.length] ?? [item.x, this.spawnY, item.angle],
            },
          ];
          const t = cloneTower(this.stickers, afterFrozen, this.stage);
          const nextSpawnY = spawnHeight(item.top, this.stickers[this.nextSticker]);
          t.add(this.nextSticker, [test.x, nextSpawnY, test.angle]);
          let state: "moving" | "settled" | "fell" = "moving";
          for (let step = 0; step < 210 && state === "moving"; step++) state = t.step();
          item.nextTests++;
          if (state === "settled") item.nextSurvivals++;
        }

        if (this.lookaheadSubIndex >= this.lookaheadCases.length) {
          this.lookaheadIndex++;
          this.lookaheadSubIndex = 0;
          if (this.lookaheadIndex < this.finalists.length) this.prepareLookaheadCases();
        }
        if (performance.now() >= deadline) return null;
      }
      return this.finalize();
    }

    return this.decision;
  }

  private evaluateStage1(cand: Candidate): Evaluated | null {
    const key = `${cand.steps}:${cand.x.toFixed(3)}`;
    if (this.testedKeys.has(key)) return null;
    this.testedKeys.add(key);

    const t = cloneTower(this.stickers, this.frozen, this.stage);
    t.add(this.currentSticker, [cand.x, this.spawnY, cand.angle]);
    let state: "moving" | "settled" | "fell" = "moving";
    const maxSteps = this.mode === "race" ? 280 : 360;
    for (let step = 0; step < maxSteps && state === "moving"; step++) {
      state = t.step();
    }
    const poses = t.poses();
    const settled = state === "settled";
    const { score, top } = settled
      ? scoreStage1(this.mode, this.stickers, t, this.frozen, poses, cand.x, t.simTime, this.goalY)
      : { score: -Infinity, top: 0 };

    const ev: Evaluated = {
      ...cand,
      settled,
      simTime: t.simTime,
      poses,
      top,
      stage1Score: score,
      nextSurvivals: 0,
      nextTests: 0,
    };
    this.evaluated.push(ev);
    return ev;
  }

  private prepareZoomPhase() {
    const survivors = this.evaluated.filter((e) => e.settled).sort((a, b) => b.stage1Score - a.stage1Score);
    if (survivors.length > 0) {
      const seeds: Evaluated[] = [];
      for (const s of survivors) {
        if (seeds.every((p) => Math.abs(p.x - s.x) > 0.35 || p.steps !== s.steps)) {
          seeds.push(s);
          if (seeds.length >= ZOOM_TOP_COUNT) break;
        }
      }
      for (const seed of seeds) {
        for (const dx of ZOOM_OFFSETS) {
          this.zoomQueue.push({ x: clampX(seed.x + dx), steps: seed.steps, angle: seed.angle });
        }
      }
    } else {
      // 全滅時は一番長く耐えた候補の周囲を 0.05m 刻みで必死に探索
      const seeds = [...this.evaluated].sort((a, b) => b.simTime - a.simTime).slice(0, DESPERATE_ZOOM_COUNT);
      for (const seed of seeds) {
        for (const dx of DESPERATE_OFFSETS) {
          this.zoomQueue.push({ x: clampX(seed.x + dx), steps: seed.steps, angle: seed.angle });
        }
      }
    }
  }

  private prepareLookaheadPhase(): boolean {
    const survivors = this.evaluated.filter((e) => e.settled).sort((a, b) => b.stage1Score - a.stage1Score);
    if (!survivors.length) {
      this.finalize();
      return false;
    }
    const picked: Evaluated[] = [];
    for (const s of survivors) {
      if (picked.every((p) => Math.abs(p.x - s.x) > 0.25 || p.steps !== s.steps)) {
        picked.push(s);
        if (picked.length >= ENDURANCE_LOOKAHEAD_TOP) break;
      }
    }
    this.finalists = picked.length ? picked : survivors.slice(0, ENDURANCE_LOOKAHEAD_TOP);
    this.prepareLookaheadCases();
    return true;
  }

  private prepareLookaheadCases() {
    const item = this.finalists[this.lookaheadIndex];
    const afterFrozen: FrozenPiece[] = [
      ...this.frozen.map((f, i) => ({ sticker: f.sticker, pose: item.poses[i] ?? f.pose })),
      {
        sticker: this.currentSticker,
        pose: item.poses[this.frozen.length] ?? [item.x, this.spawnY, item.angle],
      },
    ];
    const [minX, maxX] = towerHorizontalBounds(this.stickers, afterFrozen, this.stage);
    const xs: number[] = [];
    for (let i = 0; i < NEXT_X_SAMPLES; i++) {
      xs.push(minX + (maxX - minX) * (i / (NEXT_X_SAMPLES - 1)));
    }
    const cases: { x: number; angle: number }[] = [];
    for (const s of NEXT_ANGLES) {
      const angle = -(s * Math.PI) / 4;
      for (const x of xs) cases.push({ x, angle });
    }
    this.lookaheadCases = cases;
  }

  private finalize(): CpuDecision {
    this.phase = "done";
    const survivors = this.evaluated.filter((e) => e.settled);
    if (!survivors.length) {
      const best = [...this.evaluated].sort((a, b) => b.simTime - a.simTime)[0];
      this.decision = best
        ? { x: best.x, steps: best.steps, angle: best.angle }
        : { x: 0, steps: 0, angle: 0 };
      return this.decision;
    }

    if (this.mode === "endurance" && this.finalists.length) {
      const best = [...this.finalists].sort((a, b) => {
        const rateA = a.nextTests ? a.nextSurvivals / a.nextTests : 0;
        const rateB = b.nextTests ? b.nextSurvivals / b.nextTests : 0;
        // 耐久モードは「自分の次の手番が生き残る確率」を最優先！
        const scoreA = rateA * 40 + a.stage1Score;
        const scoreB = rateB * 40 + b.stage1Score;
        return scoreB - scoreA;
      })[0];
      this.decision = { x: best.x, steps: best.steps, angle: best.angle };
      return this.decision;
    }

    const best = survivors.sort((a, b) => b.stage1Score - a.stage1Score)[0];
    this.decision = { x: best.x, steps: best.steps, angle: best.angle };
    return this.decision;
  }
}
