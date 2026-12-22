import type { Sticker } from "./assets";
import { STAGE_HALF, STAGE_THICK, type Pose, type Tower } from "./physics";

/** 画面に必ず収める物理世界の幅と高さ */
const MIN_WIDTH = 10;
const MIN_HEIGHT = 15;

export type Scene = {
  tower: Tower;
  /** 構えているステッカー */
  aim?: { sticker: number; pose: Pose; scale?: number };
  /** ここまでは画面に入れたい高さ */
  reach: number;
  /** 操作ボタンや表示に隠れる上下の幅（px） */
  inset: { top: number; bottom: number };
  /** 急がば回れモードなどの目標高さライン（m） */
  goalY?: number;
  /** 紙吹雪の経過秒数 */
  confetti?: number;
};

const CLOUDS = [
  { x: -0.36, y: 9.5, s: 1 },
  { x: 0.3, y: 5.2, s: 0.65 },
  { x: 0.34, y: 21, s: 1 },
  { x: -0.38, y: 25, s: 0.8 },
  { x: 0.2, y: 30, s: 0.7 },
  { x: -0.3, y: 35, s: 1.1 },
];
const CONFETTI = ["#ff7eb6", "#ffd84d", "#ffffff", "#5fd35f", "#ff9f43"];

export async function loadImages(stickers: Sticker[]) {
  const images = stickers.map((s) => {
    const img = new Image();
    img.src = s.src;
    return img;
  });
  await Promise.all(images.map((img) => img.decode()));
  return images;
}

/** 画面の大きさと解像度に canvas を合わせる */
export function fitCanvas(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const { clientWidth: width, clientHeight: height } = canvas;
  const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { width, height };
}

export class Renderer {
  private top: number | null = null;
  private scale = 1;
  private width = 0;
  private height = 0;

  constructor(
    private ctx: CanvasRenderingContext2D,
    private stickers: Sticker[],
    private images: HTMLImageElement[],
  ) {}

  private x = (v: number) => this.width / 2 + v * this.scale;
  private y = (v: number) => (this.top! - v) * this.scale;

  /** 画面上の x 座標を物理世界の x に直す */
  toWorldX(px: number) {
    return (px - this.width / 2) / this.scale;
  }

  draw({ tower, aim, reach, inset, goalY, confetti }: Scene, width: number, height: number, dt: number) {
    const resized = width !== this.width || height !== this.height;
    this.width = width;
    this.height = height;
    this.scale = Math.min(width / MIN_WIDTH, height / MIN_HEIGHT);
    const rest = (height - inset.bottom) / this.scale;
    const target = Math.max(rest, reach + inset.top / this.scale);
    this.top =
      this.top === null || resized ? target : this.top + (target - this.top) * Math.min(1, dt * 4);

    this.ctx.clearRect(0, 0, width, height);
    this.sun();
    this.clouds(rest);
    if (goalY !== undefined) this.goalLine(goalY);
    this.ground(tower);
    tower.poses().forEach((pose, i) => this.sticker(tower.pieces[i].sticker, pose, tower.pieces[i].scale));
    if (aim) this.sticker(aim.sticker, aim.pose, aim.scale ?? 1);
    if (confetti !== undefined) this.confetti(confetti);
  }

  private sun() {
    const { ctx } = this;
    const r = Math.max(34, Math.min(70, Math.min(this.width, this.height) * 0.09));
    ctx.save();
    ctx.translate(this.width - r * 1.35, r * 1.45);
    ctx.fillStyle = "#ffd95e";
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 12; i++) {
      ctx.rotate(Math.PI / 6);
      ctx.beginPath();
      ctx.roundRect(r * 1.2, -r * 0.085, r * (i % 2 ? 0.22 : 0.36), r * 0.17, r * 0.08);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 雲はタワーよりゆっくり流れ、登っていく感じを出す */
  private clouds(rest: number) {
    const { ctx } = this;
    const lift = (this.top! - rest) * 0.6;
    ctx.fillStyle = "#fff";
    for (const c of CLOUDS) {
      const x = this.width * (0.5 + c.x);
      const y = (rest + lift - c.y) * this.scale;
      const u = c.s * Math.min(this.scale, 46);
      if (y < -u * 2 || y > this.height + u * 2) continue;
      ctx.beginPath();
      ctx.ellipse(x, y, u * 1.7, u * 0.55, 0, 0, Math.PI * 2);
      ctx.ellipse(x - u * 0.45, y - u * 0.4, u * 0.75, u * 0.6, 0, 0, Math.PI * 2);
      ctx.ellipse(x + u * 0.5, y - u * 0.28, u * 0.6, u * 0.45, 0, 0, Math.PI * 2);
      ctx.fill("nonzero");
    }
  }

  private goalLine(goalY: number) {
    const { ctx } = this;
    const py = this.y(goalY);
    if (py < -20 || py > this.height + 20) return;
    ctx.save();
    ctx.strokeStyle = "#fff04d";
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(this.width, py);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#fff04d";
    ctx.strokeStyle = "#0b6f9c";
    ctx.lineWidth = 4;
    ctx.font = "bold 14px sans-serif";
    const text = `GOAL ${goalY.toFixed(0)}m`;
    ctx.strokeText(text, 10, py - 8);
    ctx.fillText(text, 10, py - 8);
    ctx.restore();
  }

  private ground(tower: Tower) {
    const { ctx, x, y } = this;
    if (tower.stage) {
      for (const poly of tower.stage.polys) {
        ctx.fillStyle = "#1f9d3a";
        ctx.beginPath();
        poly.forEach(([px, py], i) => {
          if (i === 0) ctx.moveTo(x(px), y(py));
          else ctx.lineTo(x(px), y(py));
        });
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "#4cc95c";
        ctx.lineWidth = Math.max(3, this.scale * 0.12);
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % poly.length];
          // 反時計回りポリゴンの上向きエッジ（b.x < a.x）を芝のハイライトにする
          if (b[0] < a[0]) {
            ctx.moveTo(x(a[0]), y(a[1]));
            ctx.lineTo(x(b[0]), y(b[1]));
          }
        }
        ctx.stroke();
      }
      return;
    }
    const teeth = 11;
    const step = (STAGE_HALF * 2) / teeth;
    ctx.fillStyle = "#1f9d3a";
    ctx.beginPath();
    ctx.moveTo(x(-STAGE_HALF), y(0));
    ctx.lineTo(x(STAGE_HALF), y(0));
    for (let i = teeth; i > 0; i--) {
      const right = -STAGE_HALF + step * i;
      ctx.lineTo(x(right - step * 0.12), y(-STAGE_THICK * 0.55));
      ctx.lineTo(x(right - step * 0.5), y(-STAGE_THICK - [0.1, 0.4, 0.2][i % 3]));
      ctx.lineTo(x(right - step * 0.88), y(-STAGE_THICK * 0.55));
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#4cc95c";
    ctx.fillRect(x(-STAGE_HALF), y(0), STAGE_HALF * 2 * this.scale, this.scale * 0.13);
  }

  private sticker(index: number, [px, py, a]: Pose, pieceScale = 1) {
    const { ctx, scale } = this;
    const s = this.stickers[index];
    const k = scale * pieceScale;
    ctx.save();
    ctx.translate(this.x(px), this.y(py));
    ctx.rotate(-a);
    ctx.drawImage(this.images[index], -s.cx * k, -s.cy * k, s.w * k, s.h * k);
    ctx.restore();
  }

  private confetti(time: number) {
    const { ctx } = this;
    const random = (i: number) => Math.abs(Math.sin(i * 127.1) * 43758.5) % 1;
    for (let i = 0; i < 90; i++) {
      const y = (time * (0.16 + random(i) * 0.14) - random(i + 200) * 0.9) * this.height;
      if (y < -20 || y > this.height) continue;
      ctx.save();
      ctx.translate(random(i + 100) * this.width + Math.sin(time * 2 + i) * 14, y);
      ctx.rotate(time * (1 + random(i + 300) * 3) + i);
      ctx.fillStyle = CONFETTI[i % CONFETTI.length];
      ctx.fillRect(-5, -4, 10, 8);
      ctx.restore();
    }
  }
}
