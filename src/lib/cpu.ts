import type { Sticker } from "./assets";
import { spawnHeight, STAGE_HALF, Tower, type Pose } from "./physics";

export type FrozenPiece = { sticker: number; pose: Pose };
export type CpuDecision = { x: number; steps: number; angle: number };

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
  opponentSurvivals: number;
  opponentTests: number;
  pruned: boolean;
};

const AIM_LIMIT = 4.6;
const ROTATION_STEPS = 8;
/** 第 1 段階：粗探索の横位置サンプル数（15 × 8 = 120 通り） */
const X_SAMPLES = 15;
/** 第 2 段階：通常時のズームイン対象数と刻み幅 */
const ZOOM_TOP_COUNT = 4;
const ZOOM_OFFSETS = [-0.24, -0.18, -0.12, -0.06, 0.06, 0.12, 0.18, 0.24];
/** 第 2 段階：全滅（絶望盤面）時の必死の精密探索 */
const DESPERATE_ZOOM_COUNT = 6;
const DESPERATE_OFFSETS = [-0.3, -0.25, -0.2, -0.15, -0.1, -0.05, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3];
/** 第 3 段階：ガチ 2 手先読みの対象数と全 8 角度 × 9 横位置（72 通り） */
const TOP_FOR_LOOKAHEAD = 5;
const OPP_ANGLES = [0, 1, 2, 3, 4, 5, 6, 7];
const OPP_X_SAMPLES = 9;
/** 終盤でピースが増えても待たせすぎないための総思考時間上限（ms） */
const MAX_THINK_MS = 2400;

function cloneTower(stickers: Sticker[], frozen: FrozenPiece[]): Tower {
  const t = new Tower(stickers);
  for (const item of frozen) t.add(item.sticker, item.pose);
  if (frozen.length) t.freeze(frozen.map((item) => item.pose));
  return t;
}

function towerHorizontalBounds(stickers: Sticker[], frozen: FrozenPiece[]): [number, number] {
  if (!frozen.length) return [-STAGE_HALF, STAGE_HALF];
  const t = cloneTower(stickers, frozen);
  let minX = -STAGE_HALF;
  let maxX = STAGE_HALF;
  for (const { sticker, body } of t.pieces) {
    for (const poly of stickers[sticker].polys) {
      for (const [x, y] of poly) {
        const wx = body.getWorldPoint({ x, y }).x;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
      }
    }
  }
  return [Math.max(-AIM_LIMIT, minX - 0.75), Math.min(AIM_LIMIT, maxX + 0.75)];
}

/**
 * 1 次評価関数：
 * - 安定して静止する（既存ピースのズレが少ない）
 * - 上部に「平らな面」を残さず、尖らせ・斜め面を上に向ける（相手が滑って落ちる）
 * - 高く細く積み、端へのオーバーハング（せり出し・引っ掛け）で相手の置き場を奪う
 */
function scoreStage1(
  stickers: Sticker[],
  tower: Tower,
  before: FrozenPiece[],
  after: Pose[],
  x: number,
  simTime: number,
): { score: number; top: number } {
  const top = tower.top();

  // 既存ピースがどれだけ動いたか
  let drift = 0;
  for (let i = 0; i < before.length; i++) {
    const [bx, by, ba] = before[i].pose;
    const [ax, ay, aa] = after[i] ?? [bx, by, ba];
    drift += Math.hypot(ax - bx, ay - by) + Math.abs(aa - ba) * 0.4;
  }

  let topMinX = Infinity;
  let topMaxX = -Infinity;
  let flatTopLen = 0;
  let maxOverhang = 0;
  const band = Math.max(0, top - 1.4);

  for (let idx = 0; idx < tower.pieces.length; idx++) {
    const { sticker, body } = tower.pieces[idx];
    const isNew = idx === tower.pieces.length - 1;
    for (const poly of stickers[sticker].polys) {
      const world = poly.map(([px, py]) => body.getWorldPoint({ x: px, y: py }));
      for (let i = 0; i < world.length; i++) {
        const a = world[i];
        const b = world[(i + 1) % world.length];
        if (isNew) {
          maxOverhang = Math.max(maxOverhang, Math.abs(a.x) - STAGE_HALF * 0.85);
        }
        if (a.y >= band) {
          if (a.x < topMinX) topMinX = a.x;
          if (a.x > topMaxX) topMaxX = a.x;
        }
        // 上部帯域にある「ほぼ水平な上向きエッジ」の長さを加算（平らな足場があるほど減点）
        if (a.y >= band || b.y >= band) {
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const len = Math.hypot(ex, ey);
          // 反時計回りポリゴンの外向き法線 (ey, -ex) が上向き（-ex > 0 つまり ex < 0）かつ水平に近い辺
          if (len > 0.05 && ex < 0 && Math.abs(ey) / len < 0.28) {
            flatTopLen += len;
          }
        }
      }
    }
  }

  const topWidth = Number.isFinite(topMinX) ? Math.max(0.2, topMaxX - topMinX) : STAGE_HALF * 2;
  const heightBonus = top * 1.5;
  const narrowTopBonus = (4.8 - Math.min(4.8, topWidth)) * 2.1;
  const sharpTopPenalty = flatTopLen * 2.4;
  const overhangBonus = Math.max(0, maxOverhang) * 2.2;
  const edgeAttackBonus = Math.min(STAGE_HALF, Math.abs(x)) * 0.55;
  const stabilityPenalty = drift * 2.0 + simTime * 0.35;

  return {
    top,
    score: heightBonus + narrowTopBonus + overhangBonus + edgeAttackBonus - sharpTopPenalty - stabilityPenalty,
  };
}

function buildCoarseCandidates(minX: number, maxX: number): Candidate[] {
  const xs: number[] = [];
  for (let i = 0; i < X_SAMPLES; i++) {
    const ratio = i / (X_SAMPLES - 1);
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
 * 3 段階・物理シミュレーション最強 CPU：
 * 1. 粗探索（15 × 8 = 120 通り）
 * 2. ミリ単位の精密ズームイン探索（有望手周辺 or 絶望盤面の生還探索）
 * 3. 全 8 角度 × 9 点（72 通り）のガチ 2 手先読み（枝刈り＋完全詰み即決）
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
  private bestOppRate = Infinity;
  private decision: CpuDecision | null = null;
  private spawnY: number;

  constructor(
    private stickers: Sticker[],
    private frozen: FrozenPiece[],
    private currentSticker: number,
    private nextSticker: number,
    topY: number,
  ) {
    this.spawnY = spawnHeight(topY, stickers[currentSticker]);
    const [minX, maxX] = towerHorizontalBounds(stickers, frozen);
    this.coarseQueue = buildCoarseCandidates(minX, maxX);
  }

  get result(): CpuDecision | null {
    return this.decision;
  }

  /** 指定ミリ秒（デフォルト 11ms）だけ探索を進め、完了したら最善手を返す */
  work(budgetMs = 11): CpuDecision | null {
    if (this.decision) return this.decision;
    const now = performance.now();
    const deadline = now + budgetMs;

    // 時間上限に達したら、これまでの最善手で即決（ただし粗探索は最低限完了させる）
    if (this.phase === "lookahead" && now - this.startedAt > MAX_THINK_MS) {
      return this.finalize();
    }

    // 第 1 段階：粗探索
    if (this.phase === "coarse") {
      while (this.coarseIndex < this.coarseQueue.length) {
        this.evaluateStage1(this.coarseQueue[this.coarseIndex++]);
        if (performance.now() >= deadline) return null;
      }
      this.prepareZoomPhase();
      this.phase = "zoom";
    }

    // 第 2 段階：ミリ単位の精密ズームイン探索
    if (this.phase === "zoom") {
      while (this.zoomIndex < this.zoomQueue.length) {
        this.evaluateStage1(this.zoomQueue[this.zoomIndex++]);
        if (performance.now() >= deadline) return null;
      }
      if (!this.prepareLookaheadPhase()) return this.decision;
      this.phase = "lookahead";
    }

    // 第 3 段階：全 8 角度 × 9 点（72 通り）のガチ 2 手先読み＋枝刈り＋完全詰み即決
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
          const t = cloneTower(this.stickers, afterFrozen);
          const oppSpawnY = spawnHeight(item.top, this.stickers[this.nextSticker]);
          t.add(this.nextSticker, [test.x, oppSpawnY, test.angle]);
          let state: "moving" | "settled" | "fell" = "moving";
          for (let step = 0; step < 210 && state === "moving"; step++) state = t.step();
          item.opponentTests++;
          if (state === "settled") item.opponentSurvivals++;

          // 枝刈り：すでに最善手より相手の生存率が高くなることが確定したら打ち切る
          const totalCases = this.lookaheadCases.length;
          if (item.opponentSurvivals / totalCases > this.bestOppRate + 0.08) {
            item.pruned = true;
            this.lookaheadSubIndex = totalCases;
          }
        }

        if (this.lookaheadSubIndex >= this.lookaheadCases.length) {
          if (!item.pruned && item.opponentTests > 0) {
            const rate = item.opponentSurvivals / item.opponentTests;
            if (rate < this.bestOppRate) this.bestOppRate = rate;
            // 完全詰み（相手が 72 通り中 0 通りしか乗らない）を発見したら即決！
            if (item.opponentSurvivals === 0) {
              this.phase = "done";
              this.decision = { x: item.x, steps: item.steps, angle: item.angle };
              return this.decision;
            }
          }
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

  private evaluateStage1(cand: Candidate) {
    const key = `${cand.steps}:${cand.x.toFixed(3)}`;
    if (this.testedKeys.has(key)) return;
    this.testedKeys.add(key);

    const t = cloneTower(this.stickers, this.frozen);
    t.add(this.currentSticker, [cand.x, this.spawnY, cand.angle]);
    let state: "moving" | "settled" | "fell" = "moving";
    for (let step = 0; step < 360 && state === "moving"; step++) {
      state = t.step();
    }
    const poses = t.poses();
    const settled = state === "settled";
    const { score, top } = settled
      ? scoreStage1(this.stickers, t, this.frozen, poses, cand.x, t.simTime)
      : { score: -Infinity, top: 0 };

    this.evaluated.push({
      ...cand,
      settled,
      simTime: t.simTime,
      poses,
      top,
      stage1Score: score,
      opponentSurvivals: 0,
      opponentTests: 0,
      pruned: false,
    });
  }

  private prepareZoomPhase() {
    const survivors = this.evaluated.filter((e) => e.settled).sort((a, b) => b.stage1Score - a.stage1Score);
    if (survivors.length > 0) {
      // 有望手の周辺を 0.06m 刻みで精密探索して、さらに凶悪な引っ掛け・尖らせを掘る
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
      // 粗探索で全滅した絶望盤面：一番長く耐えた候補の周囲を 0.05m 刻みで必死に探索！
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
      // 精密探索でも 1 つも乗らなかった場合は一番長く耐えた手を選ぶ
      const best = [...this.evaluated].sort((a, b) => b.simTime - a.simTime)[0];
      this.phase = "done";
      this.decision = best
        ? { x: best.x, steps: best.steps, angle: best.angle }
        : { x: 0, steps: 0, angle: 0 };
      return false;
    }

    const picked: Evaluated[] = [];
    for (const s of survivors) {
      if (picked.every((p) => Math.abs(p.x - s.x) > 0.25 || p.steps !== s.steps)) {
        picked.push(s);
        if (picked.length >= TOP_FOR_LOOKAHEAD) break;
      }
    }
    this.finalists = picked.length ? picked : survivors.slice(0, TOP_FOR_LOOKAHEAD);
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
    const [minX, maxX] = towerHorizontalBounds(this.stickers, afterFrozen);
    const cases: { x: number; angle: number }[] = [];
    // 外側や中央をバランスよく試して早期に相手の生存手を検出しやすくする
    const xs: number[] = [];
    for (let i = 0; i < OPP_X_SAMPLES; i++) {
      const ratio = i / (OPP_X_SAMPLES - 1);
      xs.push(minX + (maxX - minX) * ratio);
    }
    for (const s of OPP_ANGLES) {
      const angle = -(s * Math.PI) / 4;
      for (const x of xs) cases.push({ x, angle });
    }
    this.lookaheadCases = cases;
  }

  private finalize(): CpuDecision {
    this.phase = "done";
    const tested = this.finalists.filter((f) => f.opponentTests > 0 && !f.pruned);
    const pool = tested.length ? tested : this.finalists;
    const best = [...pool].sort((a, b) => {
      const rateA = a.opponentTests ? a.opponentSurvivals / a.opponentTests : 1;
      const rateB = b.opponentTests ? b.opponentSurvivals / b.opponentTests : 1;
      // 相手の生存率の低さを最優先（重み 60）、僅差なら 1 次評価が高い手を選ぶ
      const scoreA = (1 - rateA) * 60 + a.stage1Score;
      const scoreB = (1 - rateB) * 60 + b.stage1Score;
      return scoreB - scoreA;
    })[0];
    this.decision = { x: best.x, steps: best.steps, angle: best.angle };
    return this.decision;
  }
}
