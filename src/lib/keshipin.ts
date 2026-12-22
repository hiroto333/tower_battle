import { Body, Box, Circle, Polygon, Vec2, World } from "planck";
import type { Sticker } from "./assets";
import {
  fighterRadius,
  fighterStats,
  keshipinRadiusFor,
  keshipinScaleFor,
  normalizeFighter,
  partPolygons,
  sanitizeFighter,
  singleFighter,
  type KeshiFighter,
  type KeshiPart,
} from "./keshipin-craft";
import {
  floorSafetyMargin,
  isOffStage,
  KESHI_STAGES,
  stageByIndex,
  type KeshiStage,
} from "./keshipin-stages";
import type { MatchEvents } from "./match";
import { STEP } from "./physics";
import type { Member, Room } from "./room";

export {
  fighterRadius,
  fighterStats,
  keshipinRadiusFor,
  keshipinScaleFor,
  KESHI_STAGES,
  normalizeFighter,
  singleFighter,
  stageByIndex,
  type KeshiFighter,
  type KeshiPart,
  type KeshiStage,
};

export const WIN_ROUNDS = 2;
export const MAX_PULL = 5.4;
export const MIN_PULL = 0.25;
export const POWER_SCALE = 14.5;
export const SPIN_GAIN = 2.5;

const INTRO_MS = 600;
const ROUND_BANNER_MS = 1400;
const CPU_THINK_MS = 680;
const FALL_DURATION = 0.55;
/** 狭い隙間を高速で飛び越えたり角をかすめたりした時に即落ちしない滞空猶予（秒） */
const FALL_AIR_LIMIT = 0.12;
const MAGNUS_CURVE = 0.22;
const LINEAR_DAMPING = 1.95;
const ANGULAR_DAMPING = 2.0;
const SETTLE_LIN = 0.14;
const SETTLE_ANG = 0.22;
const SETTLE_FRAMES = 14;
const SEND_INTERVAL = 50;
const LEAVE_GRACE = 10_000;
const TURN_TIMEOUT_SEC = 20;

export const KESHI_CPU_MEMBER: Member = { id: "keshi-cpu", name: "CPU" };

export type KeshiOutcome = "win" | "lose" | "aborted";
export type KeshiResult = {
  outcome: KeshiOutcome;
  reason: "fell" | "left" | "connection";
  detail: string;
};

export type KeshiImpactKind = "clash" | "bumper" | "wall";

export type KeshiImpact = {
  id: number;
  x: number;
  y: number;
  /** 0..1 の衝突強度 */
  strength: number;
  kind: KeshiImpactKind;
  bumperIdx?: number;
};

export type KeshiPieceSnap = {
  parts: KeshiFighter;
  x: number;
  y: number;
  a: number;
  vx: number;
  vy: number;
  va: number;
  fallen: boolean;
  fallProgress: number;
};

export type KeshiDrag = {
  grabX: number;
  grabY: number;
  curX: number;
  curY: number;
  rx: number;
  ry: number;
  power: number;
  spin: number;
  ix: number;
  iy: number;
};

export type KeshiPhase = "intro" | "aim" | "moving" | "round-over" | "finished";

export type KeshiView = {
  online: boolean;
  connected: boolean;
  mySlot: 0 | 1;
  players: [Member, Member];
  stageIndex: number;
  stage: KeshiStage;
  round: number;
  scores: [number, number];
  turn: 0 | 1;
  phase: KeshiPhase;
  pieces: [KeshiPieceSnap, KeshiPieceSnap];
  drag: KeshiDrag | null;
  banner: string | null;
  turnTimeLeft: number | null;
  cpuThinking: boolean;
  impacts: KeshiImpact[];
  result: KeshiResult | null;
  reward: number;
  rematch: { mine: boolean; peer: boolean };
};

type SyncPacket = {
  matchRound: number;
  stageIndex: number;
  round: number;
  scores: [number, number];
  turn: 0 | 1;
  phase: KeshiPhase;
  pieces: [KeshiPieceSnap, KeshiPieceSnap];
  banner: string | null;
  impacts: KeshiImpact[];
  winner: 0 | 1 | null;
};

type BodyMeta =
  | { kind: "piece"; slot: 0 | 1 }
  | { kind: "bumper"; idx: number }
  | { kind: "wall" };

function powerBoostFor(parts: KeshiFighter): number {
  return Math.pow(Math.max(1, parts.length), 0.28);
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0);
}

function addStageObstacles(world: World, stage: KeshiStage, metaMap?: Map<Body, BodyMeta>) {
  stage.obstacles.forEach((obs, idx) => {
    if (obs.kind === "block") {
      const b = world.createBody({
        type: "static",
        position: { x: obs.x, y: obs.y },
        angle: obs.angle,
      });
      b.createFixture({
        shape: new Box(obs.hw, obs.hh),
        friction: 0.3,
        restitution: 0.7,
      });
      metaMap?.set(b, { kind: "wall" });
    } else {
      const b = world.createBody({
        type: "static",
        position: { x: obs.x, y: obs.y },
      });
      b.createFixture({
        shape: new Circle(obs.r),
        friction: 0.1,
        restitution: 1.45,
      });
      metaMap?.set(b, { kind: "bumper", idx });
    }
  });
}

function spawnDeskBody(
  world: World,
  stickers: Sticker[],
  fighter: KeshiFighter,
  x: number,
  y: number,
  angle: number,
): Body {
  const body = world.createBody({
    type: "dynamic",
    position: { x, y },
    angle,
    linearDamping: LINEAR_DAMPING,
    angularDamping: ANGULAR_DAMPING,
  });
  const density = 1.0 / Math.pow(Math.max(1, fighter.length), 0.35);
  for (const part of fighter) {
    const polys = partPolygons(part, stickers);
    for (const poly of polys) {
      if (poly.length < 3) continue;
      body.createFixture({
        shape: new Polygon(poly.map(([px, py]) => new Vec2(px, py))),
        density,
        friction: 0.4,
        restitution: 0.62,
      });
    }
  }
  return body;
}

function applyMagnus(body: Body) {
  const v = body.getLinearVelocity();
  const w = body.getAngularVelocity();
  const speed = Math.hypot(v.x, v.y);
  if (speed < 0.25 || Math.abs(w) < 0.25) return;
  const fx = -w * v.y * MAGNUS_CURVE * body.getMass();
  const fy = w * v.x * MAGNUS_CURVE * body.getMass();
  body.applyForceToCenter(new Vec2(fx, fy), true);
}

function applyShotToBody(body: Body, rx: number, ry: number, ix: number, iy: number) {
  body.applyLinearImpulse(new Vec2(ix, iy), body.getWorldCenter(), true);
  const torque = (rx * iy - ry * ix) * SPIN_GAIN;
  body.applyAngularImpulse(torque, true);
}

/**
 * ステッカー（単体・合体機）が床に支えられているか判定する。
 * 重心が縁猶予内にあればセーフ、さらに外れていてもパーツや外周接地点の 40% 以上が床に残っていれば橋渡し・引っ掛かりで耐える。
 */
function isFighterUnsupported(
  stage: KeshiStage,
  body: Body,
  fighter: KeshiFighter,
  stickers: Sticker[],
): boolean {
  const center = body.getWorldCenter();
  if (!isOffStage(stage, center.x, center.y)) return false;

  const pos = body.getPosition();
  const ang = body.getAngle();
  const cos = Math.cos(ang);
  const sin = Math.sin(ang);
  const r = Math.min(1.25, fighterRadius(fighter, stickers) * 0.52);

  let supported = 0;
  let total = 4 + fighter.length;

  const cardinals: [number, number][] = [
    [r, 0],
    [-r, 0],
    [0, r],
    [0, -r],
  ];
  for (const [ox, oy] of cardinals) {
    if (!isOffStage(stage, center.x + ox, center.y + oy, 0.22)) {
      supported++;
    }
  }
  for (const p of fighter) {
    const wx = pos.x + p.x * cos - p.y * sin;
    const wy = pos.y + p.x * sin + p.y * cos;
    if (!isOffStage(stage, wx, wy, 0.28)) {
      supported++;
    }
  }
  if (total <= 0) total = 1;
  return supported / total < 0.4;
}

/** 滞空時間を進めて落下確定したかを返す（高速滑走中は狭い隙間をスキム通過できる） */
function advanceFallAirTime(currentAir: number, body: Body, unsupported: boolean): number {
  if (!unsupported) return 0;
  const v = body.getLinearVelocity();
  const speed = Math.hypot(v.x, v.y);
  const rate = speed < 1.6 ? 2.4 : speed < 4.0 ? 1.4 : 1.0;
  return currentAir + STEP * rate;
}

type CpuShot = { rx: number; ry: number; ix: number; iy: number };

/** 1 発の候補を本番と完全同一の物理減衰・停止条件まで進めて評価する */
function evaluateCpuCandidate(
  stickers: Sticker[],
  stage: KeshiStage,
  p0: KeshiPieceSnap,
  p1: KeshiPieceSnap,
  c: CpuShot,
): number {
  const world = new World({ gravity: { x: 0, y: 0 }, allowSleep: false });
  addStageObstacles(world, stage);
  const b0 = spawnDeskBody(world, stickers, p0.parts, p0.x, p0.y, p0.a);
  const b1 = spawnDeskBody(world, stickers, p1.parts, p1.x, p1.y, p1.a);
  applyShotToBody(b1, c.rx, c.ry, c.ix, c.iy);

  let p0FellStep = -1;
  let p1FellStep = -1;
  let air0 = 0;
  let air1 = 0;
  let hitPlayer = false;
  let minDistToPlayer = Infinity;
  let calm = 0;

  world.on("begin-contact", (contact) => {
    const fa = contact.getFixtureA().getBody();
    const fb = contact.getFixtureB().getBody();
    if ((fa === b0 && fb === b1) || (fa === b1 && fb === b0)) {
      hitPlayer = true;
    }
  });

  // 本番で完全に止まるまで（最大 4.2 秒 = 252 step）しっかりシミュレートし、滑り落ち自滅を防ぐ
  for (let step = 0; step < 252; step++) {
    if (p0FellStep < 0) applyMagnus(b0);
    if (p1FellStep < 0) applyMagnus(b1);
    world.step(STEP, 8, 6);

    const pos0 = b0.getWorldCenter();
    const pos1 = b1.getWorldCenter();
    if (p0FellStep < 0) {
      air0 = advanceFallAirTime(air0, b0, isFighterUnsupported(stage, b0, p0.parts, stickers));
      if (air0 >= FALL_AIR_LIMIT) p0FellStep = step;
    }
    if (p1FellStep < 0) {
      air1 = advanceFallAirTime(air1, b1, isFighterUnsupported(stage, b1, p1.parts, stickers));
      if (air1 >= FALL_AIR_LIMIT) p1FellStep = step;
    }
    if (p0FellStep >= 0 && p1FellStep >= 0) break;

    if (p0FellStep < 0 && p1FellStep < 0) {
      const d = Math.hypot(pos0.x - pos1.x, pos0.y - pos1.y);
      if (d < minDistToPlayer) minDistToPlayer = d;
    }

    const v0 = b0.getLinearVelocity();
    const v1 = b1.getLinearVelocity();
    const still0 =
      p0FellStep >= 0 ||
      (Math.hypot(v0.x, v0.y) < SETTLE_LIN && Math.abs(b0.getAngularVelocity()) < SETTLE_ANG);
    const still1 =
      p1FellStep >= 0 ||
      (Math.hypot(v1.x, v1.y) < SETTLE_LIN && Math.abs(b1.getAngularVelocity()) < SETTLE_ANG);
    if (still0 && still1) {
      calm++;
      if (calm >= 8) break;
    } else {
      calm = 0;
    }
  }

  const p0Fell = p0FellStep >= 0;
  const p1Fell = p1FellStep >= 0;

  if (p0Fell && !p1Fell) {
    // 自分が生き残り相手を落とした（最短手・自分が崖から遠いほど高評価）
    const pos1 = b1.getWorldCenter();
    const safe1 = floorSafetyMargin(stage, pos1.x, pos1.y);
    return 10_000 - p0FellStep * 3 + safe1 * 180;
  }
  if (p0Fell && p1Fell) {
    // 相打ちはやり直しになるので、自分が追い詰められている時以外の優先度は下げる
    return -120;
  }
  if (p1Fell) {
    // 自滅は絶対回避（遅く落ちる方がまだマシ）
    return -10_000 + p1FellStep;
  }

  const pos0 = b0.getWorldCenter();
  const pos1 = b1.getWorldCenter();
  const safe0 = floorSafetyMargin(stage, pos0.x, pos0.y);
  const safe1 = floorSafetyMargin(stage, pos1.x, pos1.y);
  const beforeSafe0 = floorSafetyMargin(stage, p0.x, p0.y);
  const pushedToCliff = (beforeSafe0 - safe0) * 180;

  // 相手を崖際に追い詰め（safe0 が小さいほど良い）、自分は安全な場所（safe1 が大きいほど良い）を確保する
  let score =
    (2.5 - safe0) * 165 +
    pushedToCliff +
    Math.min(2.0, safe1) * 115 +
    (hitPlayer ? 95 : 0);

  // 自分の停止位置が崖っぷち（0.55m 未満）なら誤差で落ちないよう強く減点
  if (safe1 < 0.55) {
    score -= (0.55 - safe1) * 900;
  }

  // 離れ小島などで直接当てられない場合は、相手との距離を詰めつつ安全な橋・中州に進出する手を評価
  const distBefore = Math.hypot(p0.x - p1.x, p0.y - p1.y);
  const distAfter = Math.hypot(pos0.x - pos1.x, pos0.y - pos1.y);
  score += (distBefore - distAfter) * 18;
  if (!hitPlayer) {
    score -= Math.min(12, minDistToPlayer) * 3;
  }

  return score;
}

/** CPU のショット候補を「狙撃・カーブ・バンパー反射・橋渡り」の2段階探索で選ぶ */
function chooseCpuShot(
  stickers: Sticker[],
  stage: KeshiStage,
  p0: KeshiPieceSnap,
  p1: KeshiPieceSnap,
): CpuShot {
  const r1 = fighterRadius(p1.parts, stickers);
  const boost = powerBoostFor(p1.parts);
  const baseAngle = Math.atan2(p0.y - p1.y, p0.x - p1.x);

  type Param = { angle: number; power: number; spin: number };
  const params: Param[] = [];

  // 1) プレイヤー方向への直接狙撃＆強スピンカーブ（中央の穴や障害物を巻いて当てる）
  const angleDeltas = [-0.62, -0.42, -0.26, -0.14, -0.06, 0, 0.06, 0.14, 0.26, 0.42, 0.62];
  for (const da of angleDeltas) {
    for (const power of [0.52, 0.76, 0.98]) {
      params.push({ angle: baseAngle + da, power, spin: 0 });
      if (Math.abs(da) >= 0.12 || Math.abs(da) < 0.01) {
        params.push({ angle: baseAngle + da, power, spin: 0.88 });
        params.push({ angle: baseAngle + da, power, spin: -0.88 });
      }
    }
  }

  // 2) 離れ小島の橋・各フロア中心への中継移動ショット（無理な直線自滅を避けて橋を渡る）
  for (const f of stage.floors) {
    const d = Math.hypot(f.x - p1.x, f.y - p1.y);
    if (d < 1.2) continue;
    const ang = Math.atan2(f.y - p1.y, f.x - p1.x);
    for (const power of [0.36, 0.58, 0.82]) {
      params.push({ angle: ang, power, spin: 0 });
    }
  }

  // 3) バンパー・定規を使ったバンクショット
  for (const obs of stage.obstacles) {
    const ang = Math.atan2(obs.y - p1.y, obs.x - p1.x);
    params.push({ angle: ang, power: 0.72, spin: 0 });
    params.push({ angle: ang, power: 0.96, spin: 0.65 });
  }

  // 4) 全方位セーフティ探索（崖際からの緊急回避＆思わぬ反射角の発見）
  for (let i = 0; i < 16; i++) {
    const ang = (Math.PI * 2 * i) / 16;
    params.push({ angle: ang, power: 0.62, spin: 0 });
  }

  const toShot = ({ angle, power, spin }: Param): CpuShot => {
    const aux = Math.cos(angle);
    const auy = Math.sin(angle);
    const apx = -auy;
    const apy = aux;
    const mag = MAX_PULL * Math.max(0.15, Math.min(1, power)) * POWER_SCALE * boost;
    const clampedSpin = Math.max(-0.95, Math.min(0.95, spin));
    return {
      rx: apx * r1 * clampedSpin,
      ry: apy * r1 * clampedSpin,
      ix: aux * mag,
      iy: auy * mag,
    };
  };

  // 第 1 パス：粗探索で上位 4 件を抽出
  const scored: { param: Param; shot: CpuShot; score: number }[] = [];
  for (const param of params) {
    const shot = toShot(param);
    const score = evaluateCpuCandidate(stickers, stage, p0, p1, shot);
    scored.push({ param, shot, score });
  }
  scored.sort((a, b) => b.score - a.score);

  let best = scored[0];

  // 第 2 パス：上位 4 候補の周辺を角度・パワー・回転で精密チューニング
  const topSeeds = scored.slice(0, 4);
  for (const seed of topSeeds) {
    for (const dAng of [-0.09, -0.04, 0.04, 0.09]) {
      for (const dPow of [-0.08, 0, 0.08]) {
        const refined: Param = {
          angle: seed.param.angle + dAng,
          power: Math.max(0.2, Math.min(1, seed.param.power + dPow)),
          spin: seed.param.spin,
        };
        const shot = toShot(refined);
        const score = evaluateCpuCandidate(stickers, stage, p0, p1, shot);
        if (score > best.score) {
          best = { param: refined, shot, score };
        }
      }
    }
  }

  return best.shot;
}

/** CPU 用のファイター構成（プレイヤーが合体機なら CPU も対抗して合体機を組む） */
function buildCpuFighter(stickers: Sticker[], playerFighter: KeshiFighter): KeshiFighter {
  if (stickers.length === 0) return singleFighter(0);
  const targetParts = Math.min(4, Math.max(1, playerFighter.length > 1 ? playerFighter.length : Math.random() < 0.45 ? 2 : 1));
  const usedLead = playerFighter[0]?.sticker ?? 0;
  const pickIdx = (offset: number) =>
    stickers.length > 1
      ? (usedLead + 1 + ((offset + Math.floor(Math.random() * (stickers.length - 1))) % (stickers.length - 1))) %
        stickers.length
      : 0;

  const parts: KeshiPart[] = [{ sticker: pickIdx(0), x: 0, y: 0, a: 0 }];
  for (let i = 1; i < targetParts; i++) {
    const idx = pickIdx(i * 3);
    const anchor = parts[0];
    const r0 = keshipinRadiusFor(stickers[anchor.sticker]);
    const ri = keshipinRadiusFor(stickers[idx]);
    const dist = (r0 + ri) * 0.58;
    const ang = ((Math.PI * 2) / Math.max(2, targetParts - 1)) * (i - 1);
    parts.push({
      sticker: idx,
      x: Math.cos(ang) * dist,
      y: Math.sin(ang) * dist,
      a: ang * 0.5,
    });
  }
  return normalizeFighter(parts, stickers);
}

export class KeshipinEngine {
  readonly online: boolean;
  readonly mySlot: 0 | 1;
  readonly players: [Member, Member];

  private world: World;
  private bodies: [Body, Body];
  private fighters: [KeshiFighter, KeshiFighter];
  private stageIndex: number;
  private seedBase: string;
  private fallen: [boolean, boolean] = [false, false];
  private fallProgress: [number, number] = [0, 0];
  private airTime: [number, number] = [0, 0];
  private round = 1;
  private matchRound = 1;
  private scores: [number, number] = [0, 0];
  private turn: 0 | 1 = 0;
  private phase: KeshiPhase = "intro";
  private drag: KeshiDrag | null = null;
  private banner: string | null = null;
  private turnTimeLeft: number | null = null;
  private cpuThinking = false;
  private result: KeshiResult | null = null;
  private reward = 0;
  private rematch = { mine: false, peer: false };
  private connected = true;

  private impacts: KeshiImpact[] = [];
  private nextImpactId = 1;
  private lastImpactAt = 0;

  private listeners = new Set<() => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private leaveTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private settleCount = 0;
  private lastSentAt = 0;
  private cachedView: KeshiView;

  constructor(
    private stickers: Sticker[],
    private me: Member,
    myFighter: KeshiFighter,
    private events: MatchEvents,
    private peer: Member | null = null,
    private room: Room | null = null,
  ) {
    const normalizedMine = normalizeFighter(myFighter, stickers);
    this.online = room !== null && peer !== null;
    if (this.online && peer) {
      const sorted: [Member, Member] =
        me.id.localeCompare(peer.id) <= 0 ? [me, peer] : [peer, me];
      this.players = sorted;
      this.mySlot = sorted[0].id === me.id ? 0 : 1;
      this.fighters = [normalizedMine, normalizedMine];
      this.fighters[this.mySlot] = normalizedMine;
      this.seedBase = `${sorted[0].id}:${sorted[1].id}`;
    } else {
      this.players = [me, KESHI_CPU_MEMBER];
      this.mySlot = 0;
      this.fighters = [normalizedMine, buildCpuFighter(stickers, normalizedMine)];
      this.seedBase = `${Date.now()}:${Math.random()}`;
    }

    this.stageIndex = this.pickStageIndex(this.matchRound, this.round);
    const { world, bodies } = this.createRoundWorld();
    this.world = world;
    this.bodies = bodies;
    this.cachedView = this.buildView();

    if (this.online) {
      void this.room?.publish("pick", { fighter: normalizedMine }).catch(() => {});
    }
    this.startIntro();
  }

  private pickStageIndex(matchRound: number, round: number): number {
    return hashSeed(`${this.seedBase}:m${matchRound}:r${round}`) % KESHI_STAGES.length;
  }

  private get stage(): KeshiStage {
    return stageByIndex(this.stageIndex);
  }

  private recordImpact(x: number, y: number, strength: number, kind: KeshiImpactKind, bumperIdx?: number) {
    const now = performance.now();
    if (kind !== "clash" && now - this.lastImpactAt < 45) return;
    this.lastImpactAt = now;
    const item: KeshiImpact = {
      id: this.nextImpactId++,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      strength: Math.max(0.15, Math.min(1, Math.round(strength * 100) / 100)),
      kind,
      bumperIdx,
    };
    this.impacts = [...this.impacts.slice(-7), item];
    if (kind === "bumper") {
      this.events.onSound("rotate");
    } else {
      this.events.onSound("land");
    }
  }

  private createRoundWorld(): { world: World; bodies: [Body, Body] } {
    const world = new World({ gravity: { x: 0, y: 0 }, allowSleep: false });
    const stage = this.stage;
    const metaMap = new Map<Body, BodyMeta>();
    addStageObstacles(world, stage, metaMap);

    const [s0, s1] = stage.spawns;
    const b0 = spawnDeskBody(world, this.stickers, this.fighters[0], s0[0], s0[1], 0);
    const b1 = spawnDeskBody(world, this.stickers, this.fighters[1], s1[0], s1[1], Math.PI);
    metaMap.set(b0, { kind: "piece", slot: 0 });
    metaMap.set(b1, { kind: "piece", slot: 1 });

    world.on("begin-contact", (contact) => {
      const ba = contact.getFixtureA().getBody();
      const bb = contact.getFixtureB().getBody();
      const ma = metaMap.get(ba);
      const mb = metaMap.get(bb);
      if (!ma || !mb) return;

      const va = ba.getLinearVelocity();
      const vb = bb.getLinearVelocity();
      const relSpeed = Math.hypot(va.x - vb.x, va.y - vb.y);
      if (relSpeed < 0.8) return;

      const pa = ba.getWorldCenter();
      const pb = bb.getWorldCenter();
      let cx = (pa.x + pb.x) / 2;
      let cy = (pa.y + pb.y) / 2;
      const wm = contact.getWorldManifold(null);
      if (wm && wm.points && wm.points.length > 0 && wm.points[0]) {
        cx = wm.points[0].x;
        cy = wm.points[0].y;
      }

      const strength = Math.min(1, relSpeed / 16);
      if (ma.kind === "piece" && mb.kind === "piece") {
        this.recordImpact(cx, cy, Math.max(0.35, strength), "clash");
      } else if (ma.kind === "bumper" || mb.kind === "bumper") {
        const bIdx = ma.kind === "bumper" ? ma.idx : (mb as { kind: "bumper"; idx: number }).idx;
        this.recordImpact(cx, cy, Math.max(0.45, strength), "bumper", bIdx);
      } else {
        this.recordImpact(cx, cy, strength * 0.85, "wall");
      }
    });

    return { world, bodies: [b0, b1] };
  }

  private schedule(fn: () => void, ms: number) {
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (!this.closed) fn();
    }, ms);
    this.timers.add(id);
  }

  private clearTimers() {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }

  private startIntro() {
    this.phase = "intro";
    this.banner = `R${this.round}・${this.stage.name}`;
    this.drag = null;
    this.cpuThinking = false;
    this.emit();
    this.schedule(() => {
      if (this.result) return;
      this.phase = "aim";
      this.banner = null;
      this.turnTimeLeft = this.online ? TURN_TIMEOUT_SEC : null;
      this.emit();
      this.maybeTriggerCpu();
    }, INTRO_MS);
  }

  private resetForNextRound(startingTurn: 0 | 1, newStage = true) {
    this.fallen = [false, false];
    this.fallProgress = [0, 0];
    this.airTime = [0, 0];
    this.settleCount = 0;
    this.turn = startingTurn;
    this.impacts = [];
    if (newStage) {
      this.stageIndex = this.pickStageIndex(this.matchRound, this.round);
    }
    const { world, bodies } = this.createRoundWorld();
    this.world = world;
    this.bodies = bodies;
    this.startIntro();
  }

  get isMyTurn(): boolean {
    return this.phase === "aim" && this.turn === this.mySlot && !this.result;
  }

  beginDrag(worldX: number, worldY: number): boolean {
    if (!this.isMyTurn) return false;
    const body = this.bodies[this.mySlot];
    const center = body.getWorldCenter();
    const fighter = this.fighters[this.mySlot];
    const r = fighterRadius(fighter, this.stickers);
    const dx = worldX - center.x;
    const dy = worldY - center.y;
    const dist = Math.hypot(dx, dy);
    if (dist > r * 1.45 + 1.2) return false;

    const maxOffset = Math.max(0.6, r * 0.95);
    const scale = dist > maxOffset && dist > 0.001 ? maxOffset / dist : 1;
    const rx = dx * scale;
    const ry = dy * scale;
    const grabX = center.x + rx;
    const grabY = center.y + ry;
    this.drag = {
      grabX,
      grabY,
      curX: worldX,
      curY: worldY,
      rx,
      ry,
      power: 0,
      spin: 0,
      ix: 0,
      iy: 0,
    };
    this.emit();
    return true;
  }

  moveDrag(worldX: number, worldY: number) {
    if (!this.drag || !this.isMyTurn) return;
    const pullX = this.drag.grabX - worldX;
    const pullY = this.drag.grabY - worldY;
    const dist = Math.hypot(pullX, pullY);
    const clamped = Math.min(MAX_PULL, dist);
    const ux = dist > 0.001 ? pullX / dist : 0;
    const uy = dist > 0.001 ? pullY / dist : 0;
    const boost = powerBoostFor(this.fighters[this.mySlot]);
    const ix = ux * clamped * POWER_SCALE * boost;
    const iy = uy * clamped * POWER_SCALE * boost;
    const spin = (this.drag.rx * iy - this.drag.ry * ix) * SPIN_GAIN;
    this.drag = {
      ...this.drag,
      curX: worldX,
      curY: worldY,
      power: clamped / MAX_PULL,
      spin,
      ix,
      iy,
    };
    this.emit();
  }

  endDrag() {
    if (!this.drag) return;
    const d = this.drag;
    this.drag = null;
    const dist = Math.hypot(d.grabX - d.curX, d.grabY - d.curY);
    if (!this.isMyTurn || dist < MIN_PULL) {
      this.emit();
      return;
    }
    this.fireShot(this.mySlot, d.rx, d.ry, d.ix, d.iy);
  }

  cancelDrag() {
    if (!this.drag) return;
    this.drag = null;
    this.emit();
  }

  private fireShot(slot: 0 | 1, rx: number, ry: number, ix: number, iy: number) {
    this.phase = "moving";
    this.settleCount = 0;
    this.turnTimeLeft = null;
    this.cpuThinking = false;
    applyShotToBody(this.bodies[slot], rx, ry, ix, iy);
    this.events.onSound("drop");
    this.emit();
    this.sendSync(true);
  }

  private maybeTriggerCpu() {
    if (this.online || this.phase !== "aim" || this.turn !== 1 || this.result) return;
    this.cpuThinking = true;
    this.emit();
    this.schedule(() => {
      if (this.phase !== "aim" || this.turn !== 1 || this.result) return;
      const snaps = this.snapshotPieces();
      const shot = chooseCpuShot(this.stickers, this.stage, snaps[0], snaps[1]);
      this.fireShot(1, shot.rx, shot.ry, shot.ix, shot.iy);
    }, CPU_THINK_MS);
  }

  step() {
    if (this.closed || this.result) return;

    if (this.online && this.phase === "aim" && this.turn === this.mySlot && this.turnTimeLeft !== null) {
      this.turnTimeLeft = Math.max(0, this.turnTimeLeft - STEP);
      if (this.turnTimeLeft <= 0) {
        this.drag = null;
        this.turn = this.turn === 0 ? 1 : 0;
        this.turnTimeLeft = null;
        this.emit();
        this.sendSync(true);
      } else {
        this.emit();
      }
      return;
    }

    if (this.phase !== "moving") return;
    if (this.online && this.turn !== this.mySlot) return;

    for (let i = 0; i < 2; i++) {
      if (!this.fallen[i]) applyMagnus(this.bodies[i]);
    }
    this.world.step(STEP, 10, 8);

    const stage = this.stage;
    for (let i = 0; i < 2; i++) {
      const b = this.bodies[i];
      if (!this.fallen[i]) {
        const unsupported = isFighterUnsupported(stage, b, this.fighters[i], this.stickers);
        this.airTime[i] = advanceFallAirTime(this.airTime[i], b, unsupported);
        if (this.airTime[i] >= FALL_AIR_LIMIT) {
          this.fallen[i] = true;
          this.events.onSound("lose");
        }
      }
      if (this.fallen[i]) {
        this.fallProgress[i] = Math.min(1, this.fallProgress[i] + STEP / FALL_DURATION);
      }
    }

    const bothFallDone =
      (!this.fallen[0] || this.fallProgress[0] >= 1) &&
      (!this.fallen[1] || this.fallProgress[1] >= 1);

    const still = [0, 1].every((i) => {
      if (this.fallen[i]) return this.fallProgress[i] >= 1;
      const v = this.bodies[i].getLinearVelocity();
      return (
        Math.hypot(v.x, v.y) < SETTLE_LIN &&
        Math.abs(this.bodies[i].getAngularVelocity()) < SETTLE_ANG
      );
    });

    if (still && bothFallDone) {
      this.settleCount++;
    } else {
      this.settleCount = 0;
    }

    if (this.settleCount >= SETTLE_FRAMES) {
      this.resolveTurn();
      return;
    }

    this.emit();
    this.sendSync(false);
  }

  private resolveTurn() {
    const [f0, f1] = this.fallen;
    if (!f0 && !f1) {
      this.turn = this.turn === 0 ? 1 : 0;
      this.phase = "aim";
      this.turnTimeLeft = this.online && this.turn === this.mySlot ? TURN_TIMEOUT_SEC : null;
      this.emit();
      this.sendSync(true);
      this.maybeTriggerCpu();
      return;
    }

    this.phase = "round-over";
    let roundWinner: 0 | 1 | null = null;
    if (f0 && f1) {
      this.banner = "同時落下！やり直し";
    } else if (f1) {
      roundWinner = 0;
      this.scores = [this.scores[0] + 1, this.scores[1]];
      this.banner = `${this.players[0].name} が1本先取！`;
      if (this.scores[0] >= WIN_ROUNDS) this.banner = `${this.players[0].name} の勝ち！`;
    } else {
      roundWinner = 1;
      this.scores = [this.scores[0], this.scores[1] + 1];
      this.banner = `${this.players[1].name} が1本先取！`;
      if (this.scores[1] >= WIN_ROUNDS) this.banner = `${this.players[1].name} の勝ち！`;
    }

    if (this.scores[0] >= WIN_ROUNDS || this.scores[1] >= WIN_ROUNDS) {
      const winner: 0 | 1 = this.scores[0] >= WIN_ROUNDS ? 0 : 1;
      this.sendSync(true, winner);
      this.finishMatch(winner);
      return;
    }

    this.emit();
    this.sendSync(true);

    const nextRound = roundWinner !== null ? this.round + 1 : this.round;
    const nextStarter: 0 | 1 =
      roundWinner !== null ? (roundWinner === 0 ? 1 : 0) : this.turn === 0 ? 1 : 0;

    this.schedule(() => {
      if (this.result) return;
      this.round = nextRound;
      this.resetForNextRound(nextStarter, roundWinner !== null);
      this.sendSync(true);
    }, ROUND_BANNER_MS);
  }

  private finishMatch(winner: 0 | 1) {
    if (this.result) return;
    this.phase = "finished";
    const won = winner === this.mySlot;
    const scoreText = `${this.scores[this.mySlot]} - ${this.scores[this.mySlot === 0 ? 1 : 0]}`;
    this.result = {
      outcome: won ? "win" : "lose",
      reason: "fell",
      detail: won ? `${scoreText} で勝利！` : `${scoreText} で敗北…`,
    };
    this.reward = this.events.onFinish(
      { outcome: won ? "win" : "lose", reason: "fell" },
      this.scores[0] + this.scores[1] + 2,
      0,
    );
    this.events.onSound(won ? "win" : "lose");
    this.emit();
  }

  private sendSync(force: boolean, winner: 0 | 1 | null = null) {
    if (!this.online || !this.room) return;
    const now = performance.now();
    if (!force && now - this.lastSentAt < SEND_INTERVAL) return;
    this.lastSentAt = now;
    const packet: SyncPacket = {
      matchRound: this.matchRound,
      stageIndex: this.stageIndex,
      round: this.round,
      scores: this.scores,
      turn: this.turn,
      phase: this.phase,
      pieces: this.snapshotPieces(),
      banner: this.banner,
      impacts: this.impacts,
      winner,
    };
    void this.room.publish("state", packet).catch(() => {});
  }

  onMembers(members: Member[]) {
    if (!this.online || !this.peer || this.result) return;
    const here = members.some((m) => m.id === this.peer!.id);
    if (here) {
      if (this.leaveTimer) {
        clearTimeout(this.leaveTimer);
        this.leaveTimer = null;
      }
      if (!this.connected) {
        this.connected = true;
        this.emit();
      }
      void this.room?.publish("pick", { fighter: this.fighters[this.mySlot] }).catch(() => {});
    } else if (!this.leaveTimer) {
      this.connected = false;
      this.emit();
      this.leaveTimer = setTimeout(() => {
        if (this.result || this.closed) return;
        this.phase = "finished";
        this.result = {
          outcome: "win",
          reason: "left",
          detail: "相手が退出しました",
        };
        this.reward = this.events.onFinish(
          { outcome: "win", reason: "left" },
          this.scores[0] + this.scores[1],
          0,
        );
        this.events.onSound("win");
        this.emit();
      }, LEAVE_GRACE);
    }
  }

  receive(from: string, type: string, data: unknown) {
    if (!this.online || !this.peer || from !== this.peer.id || this.closed) return;

    if (type === "pick") {
      const payload = data as { fighter?: unknown; sticker?: unknown } | null;
      let nextFighter = sanitizeFighter(payload?.fighter, this.stickers.length);
      if (!nextFighter) {
        const idx = Number(payload?.sticker);
        if (Number.isSafeInteger(idx) && idx >= 0 && idx < this.stickers.length) {
          nextFighter = singleFighter(idx);
        }
      }
      if (nextFighter) {
        const peerSlot: 0 | 1 = this.mySlot === 0 ? 1 : 0;
        const normalized = normalizeFighter(nextFighter, this.stickers);
        if (JSON.stringify(this.fighters[peerSlot]) !== JSON.stringify(normalized)) {
          this.fighters[peerSlot] = normalized;
          if (
            this.phase === "intro" ||
            (this.phase === "aim" && this.round === 1 && this.scores[0] === 0 && this.scores[1] === 0)
          ) {
            const { world, bodies } = this.createRoundWorld();
            this.world = world;
            this.bodies = bodies;
          }
          this.emit();
        }
      }
      return;
    }

    if (type === "rematch") {
      this.rematch = { ...this.rematch, peer: true };
      if (this.rematch.mine) this.restartMatch();
      else this.emit();
      return;
    }

    if (type === "state") {
      const p = data as SyncPacket;
      if (!p || typeof p.round !== "number" || !Array.isArray(p.pieces) || p.pieces.length !== 2) return;
      if (p.matchRound < this.matchRound) return;

      const stageChanged = typeof p.stageIndex === "number" && p.stageIndex !== this.stageIndex;
      if (stageChanged) {
        this.stageIndex = p.stageIndex;
        const { world, bodies } = this.createRoundWorld();
        this.world = world;
        this.bodies = bodies;
      }

      this.round = p.round;
      this.scores = p.scores;
      this.turn = p.turn;
      this.phase = p.phase;
      this.banner = p.banner;
      if (Array.isArray(p.impacts)) {
        this.impacts = p.impacts;
      }
      this.turnTimeLeft = this.phase === "aim" && this.turn === this.mySlot ? TURN_TIMEOUT_SEC : null;

      for (let i = 0; i < 2; i++) {
        const snap = p.pieces[i];
        const b = this.bodies[i];
        b.setPosition(new Vec2(snap.x, snap.y));
        b.setAngle(snap.a);
        b.setLinearVelocity(new Vec2(snap.vx, snap.vy));
        b.setAngularVelocity(snap.va);
        this.fallen[i] = snap.fallen;
        this.fallProgress[i] = snap.fallProgress;
      }

      if (p.winner !== null) {
        this.finishMatch(p.winner);
        return;
      }
      this.emit();
    }
  }

  requestRematch() {
    if (!this.result) return;
    if (!this.online) {
      this.restartMatch();
      return;
    }
    this.rematch = { ...this.rematch, mine: true };
    void this.room?.publish("rematch", {}).catch(() => {});
    if (this.rematch.peer) this.restartMatch();
    else this.emit();
  }

  private restartMatch() {
    this.clearTimers();
    this.matchRound++;
    this.round = 1;
    this.scores = [0, 0];
    this.result = null;
    this.reward = 0;
    this.rematch = { mine: false, peer: false };
    this.drag = null;
    if (!this.online) {
      this.fighters = [this.fighters[0], buildCpuFighter(this.stickers, this.fighters[0])];
    }
    const starter: 0 | 1 = this.matchRound % 2 === 1 ? 0 : 1;
    this.resetForNextRound(starter, true);
    if (this.online && this.mySlot === 0) {
      this.sendSync(true);
    }
  }

  private snapshotPieces(): [KeshiPieceSnap, KeshiPieceSnap] {
    return [0, 1].map((i) => {
      const b = this.bodies[i];
      const pos = b.getPosition();
      const vel = b.getLinearVelocity();
      return {
        parts: this.fighters[i],
        x: Math.round(pos.x * 1000) / 1000,
        y: Math.round(pos.y * 1000) / 1000,
        a: Math.round(b.getAngle() * 1000) / 1000,
        vx: Math.round(vel.x * 100) / 100,
        vy: Math.round(vel.y * 100) / 100,
        va: Math.round(b.getAngularVelocity() * 100) / 100,
        fallen: this.fallen[i],
        fallProgress: Math.round(this.fallProgress[i] * 100) / 100,
      };
    }) as [KeshiPieceSnap, KeshiPieceSnap];
  }

  private buildView(): KeshiView {
    return {
      online: this.online,
      connected: this.connected,
      mySlot: this.mySlot,
      players: this.players,
      stageIndex: this.stageIndex,
      stage: this.stage,
      round: this.round,
      scores: this.scores,
      turn: this.turn,
      phase: this.phase,
      pieces: this.snapshotPieces(),
      drag: this.drag,
      banner: this.banner,
      turnTimeLeft: this.turnTimeLeft !== null ? Math.ceil(this.turnTimeLeft) : null,
      cpuThinking: this.cpuThinking,
      impacts: this.impacts,
      result: this.result,
      reward: this.reward,
      rematch: this.rematch,
    };
  }

  private emit() {
    this.cachedView = this.buildView();
    this.listeners.forEach((f) => f());
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getView = (): KeshiView => this.cachedView;

  close() {
    this.closed = true;
    this.clearTimers();
    if (this.leaveTimer) clearTimeout(this.leaveTimer);
    this.room?.close();
  }
}
