import { Body, Box, Polygon, Vec2, World } from "planck";
import type { Sticker } from "./assets";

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
export type Piece = { sticker: number; body: Body };

const round = (n: number) => Math.round(n * 1e4) / 1e4;

export class Tower {
  readonly pieces: Piece[] = [];
  simTime = 0;
  landed = false;
  private world = new World({ gravity: { x: 0, y: -13 }, allowSleep: true });
  private calm = 0;

  constructor(private stickers: Sticker[]) {
    const stage = this.world.createBody();
    stage.createFixture({
      shape: new Box(STAGE_HALF, STAGE_THICK / 2, new Vec2(0, -STAGE_THICK / 2)),
      friction: 0.9,
    });
    this.world.on("begin-contact", () => {
      this.landed = true;
    });
  }

  add(sticker: number, [x, y, a]: Pose) {
    const body = this.world.createBody({
      type: "dynamic",
      position: { x, y },
      angle: a,
      angularDamping: 4,
    });
    for (const poly of this.stickers[sticker].polys)
      body.createFixture({
        shape: new Polygon(poly.map(([px, py]) => new Vec2(px, py))),
        density: 1,
        friction: 1,
        restitution: 0,
      });
    this.pieces.push({ sticker, body });
    this.simTime = 0;
    this.calm = 0;
    this.landed = false;
  }

  /** 1 ステップ進める。決着がついたら結果を返す */
  step(): "moving" | "settled" | "fell" {
    if (!this.landed) {
      const body = this.pieces.at(-1)?.body;
      const v = body?.getLinearVelocity();
      if (body && v && v.y < -MAX_FALL_SPEED) body.setLinearVelocity({ x: v.x, y: -MAX_FALL_SPEED });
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
    for (const { sticker, body } of this.pieces)
      for (const poly of this.stickers[sticker].polys)
        for (const [x, y] of poly) top = Math.max(top, body.getWorldPoint({ x, y }).y);
    return top;
  }
}

/** 落とし始める高さ。タワーとの間を広めに空ける */
export function spawnHeight(top: number, s: Sticker): number {
  return Math.max(7, top + 4) + radiusOf(s);
}

export function radiusOf(s: Sticker): number {
  return Math.max(...s.polys.flat().map(([x, y]) => Math.hypot(x, y)));
}
