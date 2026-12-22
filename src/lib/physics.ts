import { Body, Box, Polygon, Vec2, World } from "planck";
import type { Sticker } from "./assets";
import type { ChaosRules } from "./chaos";

export const STAGE_HALF = 3.1;
export const STAGE_THICK = 0.45;
export const STEP = 1 / 60;
/** これより下に落ちたら負け */
const FALL_Y = -5;
/** 高い所から落としても衝撃が強くなりすぎないようにする */
const MAX_FALL_SPEED = 7.5;
/** 動きが収まらなくても、この秒数で次の手番に進む */
const MAX_SIM = 12;

/** x, y, 角度 */
export type Pose = [number, number, number];
export type Piece = { sticker: number; body: Body; scale: number };

/** 凸ポリゴン（反時計回り）の集合で表す床の形状 */
export type StageShape = {
  id: string;
  label: string;
  /** 物理フィクスチャと描画の両方に使う凸ポリゴン配列 */
  polys: [number, number][][];
  /** CPU 探索の基準となる左右の端 */
  minX: number;
  maxX: number;
};

const round = (n: number) => Math.round(n * 1e4) / 1e4;

function rectPoly(x1: number, y1: number, x2: number, y2: number): [number, number][] {
  return [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
}

/** CPU 戦用のランダムな床形状をシードから決定論的に生成する */
export function createRandomStage(seed: number): StageShape {
  const kind = Math.abs(seed) % 6;
  const flip = Math.abs(Math.floor(seed / 6)) % 2 === 0 ? 1 : -1;

  if (kind === 0) {
    // 広い台
    const half = 4.2;
    return {
      id: "wide",
      label: "広い台",
      polys: [rectPoly(-half, -STAGE_THICK, half, 0)],
      minX: -half,
      maxX: half,
    };
  }
  if (kind === 1) {
    // ななめ坂（端にほんの小さなストッパー付き）
    const half = 3.0;
    const tilt = 0.48 * flip;
    const lowX = flip > 0 ? -half : half;
    const stopA = Math.min(lowX, lowX + (flip > 0 ? 0.35 : -0.35));
    const stopB = Math.max(lowX, lowX + (flip > 0 ? 0.35 : -0.35));
    const lowY = -Math.abs(tilt);
    return {
      id: "slope",
      label: "ななめ坂",
      polys: [
        [
          [-half, -STAGE_THICK - 0.5],
          [half, -STAGE_THICK - 0.5],
          [half, tilt],
          [-half, -tilt],
        ],
        rectPoly(stopA, lowY, stopB, lowY + 0.32),
      ],
      minX: -half,
      maxX: half,
    };
  }
  if (kind === 2) {
    // V字の谷
    const half = 3.1;
    const rim = 0.6;
    const bot = -STAGE_THICK - 0.35;
    return {
      id: "valley",
      label: "V字の谷",
      polys: [
        [
          [-half, bot],
          [0, bot],
          [0, 0],
          [-half, rim],
        ],
        [
          [0, bot],
          [half, bot],
          [half, rim],
          [0, 0],
        ],
      ],
      minX: -half,
      maxX: half,
    };
  }
  if (kind === 3) {
    // 山なり（屋根型）
    const half = 3.1;
    const peak = 0.55;
    const bot = -STAGE_THICK - 0.25;
    return {
      id: "peak",
      label: "山なり",
      polys: [
        [
          [-half, bot],
          [0, bot],
          [0, peak],
          [-half, 0],
        ],
        [
          [0, bot],
          [half, bot],
          [half, 0],
          [0, peak],
        ],
      ],
      minX: -half,
      maxX: half,
    };
  }
  if (kind === 4) {
    // だんさ（左右で高さが違う 2 段）
    const half = 3.0;
    const leftTop = flip > 0 ? 0.55 : 0;
    const rightTop = flip > 0 ? 0 : 0.55;
    return {
      id: "steps",
      label: "だんさ",
      polys: [
        rectPoly(-half, -STAGE_THICK, 0.05, leftTop),
        rectPoly(-0.05, -STAGE_THICK, half, rightTop),
      ],
      minX: -half,
      maxX: half,
    };
  }
  // 離れ小島（中央に隙間がある 2 つの台）
  const outer = 3.15;
  const gap = 0.65;
  return {
    id: "twin",
    label: "離れ小島",
    polys: [
      rectPoly(-outer, -STAGE_THICK, -gap, 0),
      rectPoly(gap, -STAGE_THICK, outer, 0),
    ],
    minX: -outer,
    maxX: outer,
  };
}

export class Tower {
  readonly pieces: Piece[] = [];
  readonly stage: StageShape | null;
  readonly chaos: ChaosRules | null;
  simTime = 0;
  landed = false;
  private world: World;
  private calm = 0;
  private droppedAny = false;
  private quakeTimer = 0;

  constructor(
    private stickers: Sticker[],
    stage: StageShape | null = null,
    chaos: ChaosRules | null = null,
  ) {
    this.stage = stage;
    this.chaos = chaos;
    const gravityY =
      chaos?.heavyGravity && !chaos?.lowGravity
        ? -26
        : chaos?.lowGravity && !chaos?.heavyGravity
          ? -4.6
          : -13;
    this.world = new World({ gravity: { x: 0, y: gravityY }, allowSleep: true });
    const stageFriction = chaos?.slippery ? 0.04 : 0.9;
    const body = this.world.createBody();
    if (stage) {
      for (const poly of stage.polys) {
        body.createFixture({
          shape: new Polygon(poly.map(([px, py]) => new Vec2(px, py))),
          friction: stageFriction,
        });
      }
    } else {
      body.createFixture({
        shape: new Box(STAGE_HALF, STAGE_THICK / 2, new Vec2(0, -STAGE_THICK / 2)),
        friction: stageFriction,
      });
    }
    this.world.on("begin-contact", () => {
      this.landed = true;
    });
  }

  add(sticker: number, [x, y, a]: Pose, scale = 1) {
    const body = this.world.createBody({
      type: "dynamic",
      position: { x, y },
      angle: a,
      angularDamping: this.chaos?.bouncy ? 1.2 : 4,
    });
    const friction = this.chaos?.slippery ? 0.04 : 1;
    const restitution = this.chaos?.bouncy ? 0.68 : 0;
    for (const poly of this.stickers[sticker].polys)
      body.createFixture({
        shape: new Polygon(poly.map(([px, py]) => new Vec2(px * scale, py * scale))),
        density: 1,
        friction,
        restitution,
      });
    this.pieces.push({ sticker, body, scale });
    this.simTime = 0;
    this.calm = 0;
    this.landed = false;
    this.droppedAny = false;
    this.quakeTimer = 0.7;
  }

  /** 1 ステップ進める。決着がついたら結果を返す */
  step(): "moving" | "settled" | "fell" {
    const maxSpeed = this.chaos?.heavyGravity ? MAX_FALL_SPEED * 1.7 : MAX_FALL_SPEED;
    if (!this.landed) {
      const body = this.pieces.at(-1)?.body;
      const v = body?.getLinearVelocity();
      if (body && v && v.y < -maxSpeed) body.setLinearVelocity({ x: v.x, y: -maxSpeed });
    }
    if (this.chaos?.quake) {
      this.quakeTimer -= STEP;
      if (this.quakeTimer <= 0) {
        this.quakeTimer = 0.65;
        const dir = Math.sin(this.simTime * 19.7 + this.pieces.length * 3.1) >= 0 ? 1 : -1;
        for (const { body } of this.pieces) {
          body.setAwake(true);
          body.applyLinearImpulse(new Vec2(dir * body.getMass() * 1.45, 0), body.getWorldCenter(), true);
        }
      }
    }
    this.world.step(STEP, 10, 8);
    this.simTime += STEP;
    let still = true;
    for (const { body } of this.pieces) {
      if (body.getPosition().y < FALL_Y) return "fell";
      if (!body.isAwake()) continue;
      if (body.getLinearVelocity().length() > 0.06 || Math.abs(body.getAngularVelocity()) > 0.06)
        still = false;
    }
    this.calm = still && this.landed ? this.calm + STEP : 0;
    return this.calm > 0.45 || this.simTime > MAX_SIM ? "settled" : "moving";
  }

  /**
   * 急がば回れモード用：落ちたピースだけを取り除いて続行する。
   * 残りのピースがすべて静止するか、全ピースが落ちたら "settled" を返す。
   */
  stepRace(): { state: "moving" | "settled"; dropped: number } {
    if (!this.landed) {
      const body = this.pieces.at(-1)?.body;
      const v = body?.getLinearVelocity();
      if (body && v && v.y < -MAX_FALL_SPEED) body.setLinearVelocity({ x: v.x, y: -MAX_FALL_SPEED });
    }
    this.world.step(STEP, 10, 8);
    this.simTime += STEP;

    let dropped = 0;
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      if (this.pieces[i].body.getPosition().y < FALL_Y) {
        this.world.destroyBody(this.pieces[i].body);
        this.pieces.splice(i, 1);
        dropped++;
      }
    }
    if (dropped > 0) this.droppedAny = true;
    if (!this.pieces.length) return { state: "settled", dropped };

    let still = true;
    for (const { body } of this.pieces) {
      if (!body.isAwake()) continue;
      if (body.getLinearVelocity().length() > 0.06 || Math.abs(body.getAngularVelocity()) > 0.06)
        still = false;
    }
    // 台にもタワーにも触れず外へ捨てた場合は、落ちきった瞬間に即次のステッカーへ進む
    if (!this.landed && this.droppedAny && still) {
      return { state: "settled", dropped };
    }
    this.calm = still && (this.landed || this.droppedAny) ? this.calm + STEP : 0;
    const done = this.calm > 0.4 || this.simTime > MAX_SIM;
    return { state: done ? "settled" : "moving", dropped };
  }

  poses(): Pose[] {
    return this.pieces.map(({ body }) => {
      const p = body.getPosition();
      return [round(p.x), round(p.y), round(body.getAngle())];
    });
  }

  setPoses(poses: Pose[]) {
    poses.forEach(([x, y, a], i) => this.pieces[i]?.body.setTransform({ x, y }, a));
  }

  /** 手番の終わりに全員同じ状態でそろえて固定する */
  freeze(poses: Pose[]) {
    this.setPoses(poses);
    for (const { body } of this.pieces) {
      body.setLinearVelocity({ x: 0, y: 0 });
      body.setAngularVelocity(0);
      body.setAwake(false);
    }
  }

  top(): number {
    let top = 0;
    if (this.stage) {
      for (const poly of this.stage.polys) {
        for (const [, y] of poly) top = Math.max(top, y);
      }
    }
    for (const { sticker, body, scale } of this.pieces)
      for (const poly of this.stickers[sticker].polys)
        for (const [x, y] of poly) top = Math.max(top, body.getWorldPoint({ x: x * scale, y: y * scale }).y);
    return top;
  }
}

/** 落とし始める高さ。タワーとの間を広めに空ける */
export function spawnHeight(top: number, s: Sticker, scale = 1): number {
  return Math.max(7, top + 4) + radiusOf(s) * scale;
}

export function radiusOf(s: Sticker): number {
  return Math.max(...s.polys.flat().map(([x, y]) => Math.hypot(x, y)));
}
