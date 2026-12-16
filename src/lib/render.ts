import type { Sticker } from "./assets";
import { VIEW_WIDTH, type Match } from "./match";
import { STAGE_HALF, STAGE_THICK, type Pose } from "./physics";

const INK = "#1d2b53";

export class Renderer {
  private top: number | null = null;
  private scale = 1;

  constructor(
    private ctx: CanvasRenderingContext2D,
    private stickers: Sticker[],
    private images: HTMLImageElement[],
  ) {}

  /** 画面上の x 座標を物理世界の x に直す */
  toWorldX(px: number) {
    return px / this.scale - VIEW_WIDTH / 2;
  }

  draw(match: Match, width: number, height: number, dt: number) {
    const { ctx } = this;
    this.scale = width / VIEW_WIDTH;
    const rows = height / this.scale;
    const target = Math.max(rows - 4, match.spawnY + 3.6);
    this.top = this.top === null ? target : this.top + (target - this.top) * Math.min(1, dt * 4);
    const y = (v: number) => (this.top! - v) * this.scale;
    const x = (v: number) => (v + VIEW_WIDTH / 2) * this.scale;

    ctx.clearRect(0, 0, width, height);
    this.grid(width, rows, y);
    this.bench(x, y, height);

    match.tower.poses().forEach((pose, i) => this.sticker(match.tower.pieces[i].sticker, pose, x, y));

    if (match.phase === "aim") {
      ctx.strokeStyle = match.isMine() ? "rgb(214 58 70 / .5)" : "rgb(37 99 200 / .5)";
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 7]);
      ctx.beginPath();
      ctx.moveTo(x(match.aimX), y(match.spawnY));
      ctx.lineTo(x(match.aimX), y(0));
      ctx.stroke();
      ctx.setLineDash([]);
      this.sticker(match.currentSticker(), [match.aimX, match.spawnY, match.aimAngle], x, y);
    }
  }

  private grid(width: number, rows: number, y: (v: number) => number) {
    const { ctx, scale } = this;
    const from = Math.floor(this.top! - rows);
    for (let v = from; v <= this.top!; v++) {
      const major = v % 5 === 0;
      ctx.strokeStyle = major ? "#9fc9c4" : "#d3e6e2";
      ctx.lineWidth = major ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(0, y(v));
      ctx.lineTo(width, y(v));
      ctx.stroke();
      if (major && v > 0 && y(v) > 150) {
        ctx.fillStyle = "#4f8580";
        ctx.font = `${Math.round(scale * 0.36)}px sans-serif`;
        ctx.fillText(`${v} m`, 8, y(v) - 5);
      }
    }
    ctx.strokeStyle = "#d3e6e2";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < VIEW_WIDTH; i++) {
      ctx.moveTo(i * scale, 0);
      ctx.lineTo(i * scale, rows * scale);
    }
    ctx.stroke();
  }

  private bench(x: (v: number) => number, y: (v: number) => number, height: number) {
    const { ctx, scale } = this;
    if (y(0) > height) return;
    ctx.lineWidth = 3;
    ctx.strokeStyle = INK;
    ctx.fillStyle = "#b9c4cf";
    for (const side of [-1, 1]) {
      const left = x(side * (STAGE_HALF - 0.5) - 0.14);
      ctx.fillRect(left, y(-STAGE_THICK), scale * 0.28, height);
      ctx.strokeRect(left, y(-STAGE_THICK), scale * 0.28, height);
    }
    ctx.fillStyle = "#e9b872";
    ctx.fillRect(x(-STAGE_HALF), y(0), STAGE_HALF * 2 * scale, STAGE_THICK * scale);
    ctx.strokeRect(x(-STAGE_HALF), y(0), STAGE_HALF * 2 * scale, STAGE_THICK * scale);
  }

  private sticker(index: number, [px, py, a]: Pose, x: (v: number) => number, y: (v: number) => number) {
    const { ctx, scale } = this;
    const s = this.stickers[index];
    ctx.save();
    ctx.shadowColor = "rgb(29 43 83 / .35)";
    ctx.shadowBlur = 5;
    ctx.shadowOffsetY = 2;
    ctx.translate(x(px), y(py));
    ctx.rotate(-a);
    ctx.drawImage(this.images[index], -s.cx * scale, -s.cy * scale, s.w * scale, s.h * scale);
    ctx.restore();
  }
}
