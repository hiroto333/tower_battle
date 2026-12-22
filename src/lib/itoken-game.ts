import { Body, Box, Polygon, Vec2, World } from "planck";
import type { Sticker } from "./assets";
import type { MatchEvents, Sound } from "./match";
import { radiusOf, STEP } from "./physics";
import { recordItokenScore } from "./records";
import type { Member, Room } from "./room";

export const BOX_HALF = 3.8;
export const BOX_HEIGHT = 8.2;
export const DEADLINE_Y = 7.15;
export const DROP_Y = 7.65;

const INTRO_MS = 600;
const DROP_COOLDOWN = 0.45;
const OVERFLOW_LIMIT = 1.5;
const INITIAL_DROP_SECONDS = 10;
const MIN_DROP_SECONDS = 2;
const DROP_DECAY_PER_TURN = 0.14;
const SEND_INTERVAL = 120;
const LEAVE_GRACE = 10_000;
const BEST_KEY = "itoken-suika-best";

export type ItokenOutcome = "win" | "lose" | "draw" | "done" | "aborted";
export type ItokenResult = {
  outcome: ItokenOutcome;
  reason: "fell" | "left" | "connection";
  detail: string;
};

export type BallSnapshot = {
  l: number;
  x: number;
  y: number;
  a: number;
};

export type ItokenLaneView = {
  score: number;
  currentLevel: number;
  nextLevels: [number, number, number];
  aimX: number;
  canDrop: boolean;
  dropTimeLeft: number;
  dropTimeLimit: number;
  overflowRatio: number;
  status: "playing" | "overflow" | "won";
  balls: BallSnapshot[];
};

export type ItokenGameView = {
  online: boolean;
  connected: boolean;
  opponent: Member | null;
  intro: boolean;
  levelCount: number;
  maxLevel: number;
  bestScore: number;
  isNewBest: boolean;
  reachedMax: boolean;
  player: ItokenLaneView;
  other: ItokenLaneView | null;
  result: ItokenResult | null;
  reward: number;
  rematch: { mine: boolean; peer: boolean };
};

type Piece = {
  id: number;
  level: number;
  scale: number;
  body: Body;
  age: number;
  merged: boolean;
};

type RemotePacket = {
  round: number;
  score: number;
  currentLevel: number;
  nextLevel: number;
  aimX: number;
  overflowRatio: number;
  status: "playing" | "overflow" | "won";
  balls: BallSnapshot[];
};

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

export function radiusForLevel(level: number, levelCount: number): number {
  const max = Math.max(1, levelCount - 1);
  const t = Math.max(0, Math.min(1, level / max));
  return Math.round((0.62 + (1.85 - 0.62) * Math.pow(t, 1.18)) * 1000) / 1000;
}

export function scaleForLevel(sticker: Sticker, level: number, levelCount: number): number {
  const targetR = radiusForLevel(level, levelCount);
  // 細長いステッカーが極端に小さくならないよう、外接半径と面積相当半径の中間を基準にする
  const visualR = (radiusOf(sticker) + Math.sqrt(sticker.w * sticker.h) * 0.55) / 2;
  return targetR / Math.max(0.2, visualR);
}

export function mergeScore(newLevel: number): number {
  return (newLevel * (newLevel + 1)) / 2;
}

function readBestScore(): number {
  if (typeof localStorage === "undefined") return 0;
  const n = Number(localStorage.getItem(BEST_KEY));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function writeBestScore(score: number) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(BEST_KEY, String(score));
}

function dropLimitFor(dropIndex: number): number {
  return Math.max(MIN_DROP_SECONDS, Math.round((INITIAL_DROP_SECONDS - dropIndex * DROP_DECAY_PER_TURN) * 10) / 10);
}

class StickerBox {
  readonly world: World;
  readonly pieces: Piece[] = [];
  score = 0;
  dropIndex = 0;
  aimX = 0;
  cooldown = 0;
  dropTimeLimit = INITIAL_DROP_SECONDS;
  dropTimeLeft = INITIAL_DROP_SECONDS;
  overflowTimer = 0;
  reachedMax = false;
  status: "playing" | "overflow" | "won" = "playing";
  private nextId = 1;
  private pendingMerges: [Piece, Piece][] = [];
  private bodyMap = new Map<Body, Piece>();

  constructor(
    private stickers: Sticker[],
    readonly levelCount: number,
    private stopOnMax: boolean,
    private sequence: (index: number) => number,
    private onMerge?: (newLevel: number) => void,
    private onAutoDrop?: () => void,
  ) {
    this.world = new World({ gravity: { x: 0, y: -15 }, allowSleep: false });
    const walls = this.world.createBody();
    const thick = 0.5;
    walls.createFixture({
      shape: new Box(BOX_HALF + thick, thick / 2, new Vec2(0, -thick / 2)),
      friction: 0.45,
    });
    walls.createFixture({
      shape: new Box(thick / 2, BOX_HEIGHT, new Vec2(-BOX_HALF - thick / 2, BOX_HEIGHT / 2)),
      friction: 0.35,
    });
    walls.createFixture({
      shape: new Box(thick / 2, BOX_HEIGHT, new Vec2(BOX_HALF + thick / 2, BOX_HEIGHT / 2)),
      friction: 0.35,
    });

    this.world.on("begin-contact", (contact) => {
      const a = this.bodyMap.get(contact.getFixtureA().getBody());
      const b = this.bodyMap.get(contact.getFixtureB().getBody());
      if (!a || !b || a.merged || b.merged) return;
      if (a.level === b.level && a.level < this.levelCount - 1) {
        this.pendingMerges.push([a, b]);
      }
    });
  }

  get currentLevel() {
    return this.sequence(this.dropIndex);
  }

  get nextLevels(): [number, number, number] {
    return [
      this.sequence(this.dropIndex + 1),
      this.sequence(this.dropIndex + 2),
      this.sequence(this.dropIndex + 3),
    ];
  }

  clampX(x: number, level = this.currentLevel) {
    const r = radiusForLevel(level, this.levelCount);
    const limit = Math.max(0.2, BOX_HALF - r * 0.85 - 0.05);
    return Math.max(-limit, Math.min(limit, x));
  }

  drop() {
    if (this.status !== "playing" || this.cooldown > 0) return false;
    const level = this.currentLevel;
    const x = this.clampX(this.aimX, level);
    this.spawn(level, x, DROP_Y, 0);
    this.dropIndex++;
    this.cooldown = DROP_COOLDOWN;
    this.dropTimeLimit = dropLimitFor(this.dropIndex);
    this.dropTimeLeft = this.dropTimeLimit;
    this.aimX = this.clampX(this.aimX, this.currentLevel);
    return true;
  }

  private spawn(level: number, x: number, y: number, angle: number): Piece {
    const sticker = this.stickers[level % this.stickers.length];
    const scale = scaleForLevel(sticker, level, this.levelCount);
    const body = this.world.createBody({
      type: "dynamic",
      position: { x, y },
      angle,
      linearDamping: 0.25,
      angularDamping: 0.9,
    });
    for (const poly of sticker.polys) {
      body.createFixture({
        shape: new Polygon(poly.map(([px, py]) => new Vec2(px * scale, py * scale))),
        density: 1,
        friction: 0.45,
        restitution: 0.1,
      });
    }
    const piece: Piece = { id: this.nextId++, level, scale, body, age: 0, merged: false };
    this.pieces.push(piece);
    this.bodyMap.set(body, piece);
    return piece;
  }

  step() {
    if (this.status !== "playing") return;
    if (this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - STEP);
    } else {
      this.dropTimeLeft = Math.max(0, this.dropTimeLeft - STEP);
      if (this.dropTimeLeft <= 0) {
        if (this.drop()) this.onAutoDrop?.();
      }
    }
    this.world.step(STEP, 10, 8);

    const merges = this.pendingMerges;
    this.pendingMerges = [];
    for (const [a, b] of merges) {
      if (a.merged || b.merged) continue;
      a.merged = true;
      b.merged = true;
      const pa = a.body.getPosition();
      const pb = b.body.getPosition();
      const nextLevel = a.level + 1;
      this.removePiece(a);
      this.removePiece(b);
      const mx = this.clampX((pa.x + pb.x) / 2, nextLevel);
      const my = Math.max(radiusForLevel(nextLevel, this.levelCount) * 0.7, (pa.y + pb.y) / 2);
      this.spawn(nextLevel, mx, my, 0);
      this.score += mergeScore(nextLevel);
      this.onMerge?.(nextLevel);
      if (nextLevel >= this.levelCount - 1) {
        this.reachedMax = true;
        if (this.stopOnMax) {
          this.status = "won";
          return;
        }
      }
    }

    // 容量オーバー判定（実際のステッカー頂点の上端がデッドラインを超え続けたらアウト）
    let over = false;
    for (const piece of this.pieces) {
      piece.age += STEP;
      if (piece.age < 1.0) continue;
      const sticker = this.stickers[piece.level % this.stickers.length];
      let highest = -Infinity;
      for (const poly of sticker.polys) {
        for (const [px, py] of poly) {
          const wy = piece.body.getWorldPoint({ x: px * piece.scale, y: py * piece.scale }).y;
          if (wy > highest) highest = wy;
        }
      }
      if (highest > DEADLINE_Y) {
        over = true;
        break;
      }
    }
    this.overflowTimer = over ? this.overflowTimer + STEP : 0;
    if (this.overflowTimer >= OVERFLOW_LIMIT) {
      this.status = "overflow";
    }
  }

  private removePiece(piece: Piece) {
    this.bodyMap.delete(piece.body);
    this.world.destroyBody(piece.body);
    const idx = this.pieces.indexOf(piece);
    if (idx >= 0) this.pieces.splice(idx, 1);
  }

  snapshot(): BallSnapshot[] {
    return this.pieces.map((p) => {
      const pos = p.body.getPosition();
      return {
        l: p.level,
        x: Math.round(pos.x * 1000) / 1000,
        y: Math.round(pos.y * 1000) / 1000,
        a: Math.round(p.body.getAngle() * 1000) / 1000,
      };
    });
  }
}

/**
 * スイカゲーム風「いとけんゲーム」エンジン（1 人ハイスコア挑戦 / 友達とオンライン 1 対 1）。
 * 本来のステッカーの輪郭そのままのサイズ進化＆合体パズル。
 */
export class ItokenGameEngine {
  readonly levelCount: number;
  readonly peer: Member | null;

  private round = 0;
  private startAt = 0;
  private lastTick = 0;
  private lastSent = 0;
  private carry = 0;
  private playerBox!: StickerBox;
  private bestScore = 0;
  private isNewBest = false;
  private remoteState: ItokenLaneView = {
    score: 0,
    currentLevel: 0,
    nextLevels: [0, 0, 0],
    aimX: 0,
    canDrop: false,
    dropTimeLeft: INITIAL_DROP_SECONDS,
    dropTimeLimit: INITIAL_DROP_SECONDS,
    overflowRatio: 0,
    status: "playing",
    balls: [],
  };
  private result: ItokenResult | null = null;
  private reward = 0;
  private rematchState = { mine: false, peer: false };
  private peerGoneAt: number | null = null;
  private offlineAt: number | null = null;

  constructor(
    readonly stickers: Sticker[],
    readonly matchId: string,
    readonly me: Member,
    private events: MatchEvents,
    peer: Member | null = null,
    private room: Room | null = null,
  ) {
    this.peer = peer;
    this.levelCount = Math.min(11, Math.max(2, stickers.length));
    this.bestScore = readBestScore();
    this.begin();
  }

  isOnlineMatch() {
    return this.peer !== null && this.room !== null;
  }

  private sequence = (index: number) => {
    const dropPool = Math.min(5, Math.max(1, this.levelCount - 1));
    return hash(`${this.matchId}/itoken/${this.round}/${index}`) % dropPool;
  };

  private begin() {
    this.result = null;
    this.reward = 0;
    this.isNewBest = false;
    this.rematchState = { mine: false, peer: false };
    this.startAt = performance.now() + INTRO_MS;
    this.lastTick = 0;
    this.lastSent = 0;
    this.carry = 0;

    this.playerBox = new StickerBox(
      this.stickers,
      this.levelCount,
      this.isOnlineMatch(),
      this.sequence,
      (newLevel) => {
        if (!this.isOnlineMatch() && this.playerBox.score > this.bestScore) {
          this.bestScore = this.playerBox.score;
          this.isNewBest = true;
          writeBestScore(this.bestScore);
        }
        this.events.onSound(newLevel >= this.levelCount - 1 ? "win" : "gacha");
      },
      () => {
        this.events.onSound("drop");
        this.sendState();
      },
    );

    if (this.isOnlineMatch()) {
      this.remoteState = {
        score: 0,
        currentLevel: this.sequence(0),
        nextLevels: [this.sequence(1), this.sequence(2), this.sequence(3)],
        aimX: 0,
        canDrop: false,
        dropTimeLeft: INITIAL_DROP_SECONDS,
        dropTimeLimit: INITIAL_DROP_SECONDS,
        overflowRatio: 0,
        status: "playing",
        balls: [],
      };
    }
  }

  // ---- 操作 ----

  moveTo(x: number) {
    if (this.result || this.playerBox.status !== "playing") return;
    this.playerBox.aimX = this.playerBox.clampX(x);
  }

  drop() {
    if (this.result || performance.now() < this.startAt) return;
    if (this.playerBox.drop()) {
      this.events.onSound("drop");
      this.sendState();
    }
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

  // ---- 通信 ----

  private send(type: string, data?: unknown) {
    this.room?.publish(type, data).catch(() => {});
  }

  private sendState() {
    if (!this.isOnlineMatch()) return;
    const packet: RemotePacket = {
      round: this.round,
      score: this.playerBox.score,
      currentLevel: this.playerBox.currentLevel,
      nextLevel: this.playerBox.nextLevels[0],
      aimX: Math.round(this.playerBox.aimX * 100) / 100,
      overflowRatio: Math.min(1, this.playerBox.overflowTimer / OVERFLOW_LIMIT),
      status: this.playerBox.status,
      balls: this.playerBox.snapshot(),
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
    const d = (data ?? {}) as Partial<RemotePacket>;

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

    if (type === "state") {
      this.remoteState = {
        score: typeof d.score === "number" ? d.score : this.remoteState.score,
        currentLevel: typeof d.currentLevel === "number" ? d.currentLevel : this.remoteState.currentLevel,
        nextLevels: [
          typeof d.nextLevel === "number" ? d.nextLevel : this.remoteState.nextLevels[0],
          0,
          0,
        ],
        aimX: typeof d.aimX === "number" ? d.aimX : this.remoteState.aimX,
        canDrop: false,
        dropTimeLeft: INITIAL_DROP_SECONDS,
        dropTimeLimit: INITIAL_DROP_SECONDS,
        overflowRatio: typeof d.overflowRatio === "number" ? d.overflowRatio : 0,
        status: d.status === "won" || d.status === "overflow" ? d.status : "playing",
        balls: Array.isArray(d.balls) ? d.balls : this.remoteState.balls,
      };
      this.checkOutcome();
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
        detail: `${this.peer?.name ?? "相手"}の接続が切れました`,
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

    if (performance.now() < this.startAt) return;

    this.carry += dt;
    while (this.carry >= STEP) {
      this.carry -= STEP;
      const prevStatus = this.playerBox.status;
      this.playerBox.step();
      if (prevStatus !== this.playerBox.status) this.sendState();
      this.checkOutcome();
      if (this.result) return;
    }

    if (this.isOnlineMatch() && now - this.lastSent >= SEND_INTERVAL) {
      this.lastSent = now;
      this.sendState();
    }
  }

  private checkOutcome() {
    if (this.result) return;
    const myStatus = this.playerBox.status;
    const myScore = this.playerBox.score;
    const maxName = this.stickers[this.levelCount - 1]?.name ?? "最大ステッカー";

    if (!this.isOnlineMatch()) {
      if (myStatus === "overflow") {
        if (myScore > this.bestScore) {
          this.bestScore = myScore;
          this.isNewBest = true;
          writeBestScore(this.bestScore);
        }
        recordItokenScore(myScore);
        this.finish({
          outcome: "done",
          reason: "fell",
          detail: this.playerBox.reachedMax
            ? `「${maxName}」達成！最終スコア ${myScore} 点`
            : `容量オーバー！スコア ${myScore} 点`,
        });
      }
      return;
    }

    const oppName = this.peer?.name ?? "相手";
    const oppStatus = this.remoteState.status;
    const oppScore = this.remoteState.score;

    if (myStatus === "won") {
      this.sendState();
      return this.finish({
        outcome: "win",
        reason: "fell",
        detail: `最終進化「${maxName}」を先に完成！`,
      });
    }
    if (oppStatus === "won") {
      return this.finish({
        outcome: "lose",
        reason: "fell",
        detail: `${oppName}が先に「${maxName}」を完成させました`,
      });
    }

    if (myStatus === "overflow" && oppStatus === "playing" && oppScore > myScore) {
      return this.finish({
        outcome: "lose",
        reason: "fell",
        detail: `容量オーバー（${myScore} 点 vs ${oppScore} 点）`,
      });
    }
    if (oppStatus === "overflow" && myStatus === "playing" && myScore > oppScore) {
      this.sendState();
      return this.finish({
        outcome: "win",
        reason: "fell",
        detail: `${oppName}が容量オーバー＆スコアリード（${myScore} 点 vs ${oppScore} 点）！`,
      });
    }

    if (myStatus === "overflow" && oppStatus === "overflow") {
      if (myScore > oppScore) {
        return this.finish({
          outcome: "win",
          reason: "fell",
          detail: `スコア勝負で勝利！（${myScore} 点 vs ${oppScore} 点）`,
        });
      }
      if (myScore < oppScore) {
        return this.finish({
          outcome: "lose",
          reason: "fell",
          detail: `スコア勝負で敗北…（${myScore} 点 vs ${oppScore} 点）`,
        });
      }
      return this.finish({
        outcome: "draw",
        reason: "fell",
        detail: `同点で引き分け！（${myScore} 点）`,
      });
    }
  }

  private finish(result: ItokenResult) {
    if (this.result) return;
    this.result = result;
    if (result.outcome === "win" || result.outcome === "lose") {
      this.reward = this.events.onFinish(
        { outcome: result.outcome, reason: result.reason },
        Math.max(2, this.playerBox.dropIndex),
        this.playerBox.score,
      );
    } else {
      this.reward = 0;
    }
    const sound: Sound = result.outcome === "win" || this.isNewBest ? "win" : "lose";
    this.events.onSound(sound);
  }

  view(): ItokenGameView {
    const now = performance.now();
    return {
      online: this.isOnlineMatch(),
      connected: !this.isOnlineMatch() || !!this.room?.connected(),
      opponent: this.peer,
      intro: now < this.startAt,
      levelCount: this.levelCount,
      maxLevel: this.levelCount - 1,
      bestScore: this.bestScore,
      isNewBest: this.isNewBest,
      reachedMax: this.playerBox.reachedMax,
      player: {
        score: this.playerBox.score,
        currentLevel: this.playerBox.currentLevel,
        nextLevels: this.playerBox.nextLevels,
        aimX: this.playerBox.aimX,
        canDrop:
          !this.result &&
          now >= this.startAt &&
          this.playerBox.status === "playing" &&
          this.playerBox.cooldown <= 0,
        dropTimeLeft: Math.round(this.playerBox.dropTimeLeft * 10) / 10,
        dropTimeLimit: this.playerBox.dropTimeLimit,
        overflowRatio: Math.min(1, this.playerBox.overflowTimer / OVERFLOW_LIMIT),
        status: this.playerBox.status,
        balls: this.playerBox.snapshot(),
      },
      other: this.isOnlineMatch() ? this.remoteState : null,
      result: this.result,
      reward: this.reward,
      rematch: { ...this.rematchState },
    };
  }
}
