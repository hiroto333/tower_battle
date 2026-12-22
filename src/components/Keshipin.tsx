"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { stickers } from "@/lib/assets";
import {
  fighterRadius,
  KESHI_STAGES,
  keshipinScaleFor,
  MAX_PULL,
  WIN_ROUNDS,
  type KeshiImpact,
  type KeshipinEngine,
  type KeshiPieceSnap,
  type KeshiStage,
  type KeshiView,
} from "@/lib/keshipin";
import type { StageTheme } from "@/lib/keshipin-stages";
import { getTabletopPatterns } from "@/lib/keshipin-textures";
import { STEP } from "@/lib/physics";
import { fitCanvas, loadImages } from "@/lib/render";
import { playTrack } from "@/lib/sound";
import SoundControl from "./SoundControl";

type Transform = { cx: number; cy: number; scale: number; flip: boolean };

type Spark = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
};

type Shockwave = {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  maxR: number;
  color: string;
};

type PopText = {
  x: number;
  y: number;
  text: string;
  life: number;
  maxLife: number;
  color: string;
};

type TrailPoint = {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  r: number;
  isMine: boolean;
};

type ThemePalette = {
  frameOuter: string;
  frameInner: string;
  cliffTop: string;
  cliffBottom: string;
  inlayLine: string;
  pitWall: string;
  pitRim: string;
};

const THEME_PALETTES: Record<StageTheme, ThemePalette> = {
  oak: {
    frameOuter: "#4a2a12",
    frameInner: "#c89654",
    cliffTop: "#3d210d",
    cliffBottom: "#221106",
    inlayLine: "rgba(74, 42, 18, 0.22)",
    pitWall: "#361d0b",
    pitRim: "#b45309",
  },
  mat: {
    frameOuter: "#1e293b",
    frameInner: "#64748b",
    cliffTop: "#0f172a",
    cliffBottom: "#070b14",
    inlayLine: "rgba(236, 253, 245, 0.28)",
    pitWall: "#0f172a",
    pitRim: "#38bdf8",
  },
  felt: {
    frameOuter: "#4c1d12",
    frameInner: "#d4af37",
    cliffTop: "#36120a",
    cliffBottom: "#1c0804",
    inlayLine: "rgba(253, 224, 71, 0.24)",
    pitWall: "#2e1009",
    pitRim: "#eab308",
  },
  stone: {
    frameOuter: "#334155",
    frameInner: "#94a3b8",
    cliffTop: "#1e293b",
    cliffBottom: "#0f172a",
    inlayLine: "rgba(51, 65, 85, 0.22)",
    pitWall: "#1e293b",
    pitRim: "#f59e0b",
  },
};

const CLASH_WORDS = ["バシッ!", "ドゴッ!", "ガツン!", "スマッシュ!"];

type BoardCache = {
  key: string;
  canvas: HTMLCanvasElement;
};

function computeTransform(width: number, height: number, stage: KeshiStage, flip: boolean): Transform {
  const topInset = 82;
  const bottomInset = 76;
  const usableW = Math.max(160, width - 22);
  const usableH = Math.max(200, height - topInset - bottomInset);
  const worldW = stage.halfW * 2 + 2.4;
  const worldH = stage.halfH * 2 + 2.9;
  const scale = Math.min(usableW / worldW, usableH / worldH);
  const cx = width / 2;
  const cy = topInset + usableH / 2 - 4;
  return { cx, cy, scale, flip };
}

function worldToScreen(wx: number, wy: number, t: Transform): [number, number] {
  const vx = t.flip ? -wx : wx;
  const vy = t.flip ? -wy : wy;
  return [t.cx + vx * t.scale, t.cy - vy * t.scale];
}

function screenToWorld(sx: number, sy: number, t: Transform): [number, number] {
  const vx = (sx - t.cx) / t.scale;
  const vy = (t.cy - sy) / t.scale;
  return t.flip ? [-vx, -vy] : [vx, vy];
}

function drawStar(ctx: CanvasRenderingContext2D, rOuter: number, rInner: number, points = 4) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = (Math.PI * i) / points - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/**
 * 複数の島・橋・落とし穴を「完全な1枚の統合シルエット」として合成するマスクキャンバスを作成。
 * これにより橋と島の接合部に不自然な継ぎ目や二重の影が一切出なくなる。
 */
function buildSilhouetteMask(
  pixelW: number,
  pixelH: number,
  ratio: number,
  stage: KeshiStage,
  t: Transform,
  expandPx: number,
): HTMLCanvasElement {
  const mask = document.createElement("canvas");
  mask.width = pixelW;
  mask.height = pixelH;
  const mctx = mask.getContext("2d")!;
  mctx.scale(ratio, ratio);

  const cornerR = Math.max(4, t.scale * 0.24) + Math.max(0, expandPx);
  mctx.fillStyle = "#ffffff";
  for (const f of stage.floors) {
    const [fx, fy] = worldToScreen(f.x, f.y, t);
    const w = f.hw * 2 * t.scale + expandPx * 2;
    const h = f.hh * 2 * t.scale + expandPx * 2;
    mctx.beginPath();
    mctx.roundRect(fx - w / 2, fy - h / 2, w, h, cornerR);
    mctx.fill();
  }

  if (stage.holes) {
    mctx.globalCompositeOperation = "destination-out";
    const holeExpand = -expandPx;
    const holeR = Math.max(3, t.scale * 0.2 + holeExpand);
    for (const h of stage.holes) {
      const [hx, hy] = worldToScreen(h.x, h.y, t);
      const w = Math.max(4, h.hw * 2 * t.scale + holeExpand * 2);
      const d = Math.max(4, h.hh * 2 * t.scale + holeExpand * 2);
      mctx.beginPath();
      mctx.roundRect(hx - w / 2, hy - d / 2, w, d, holeR);
      mctx.fill();
    }
    mctx.globalCompositeOperation = "source-over";
  }

  return mask;
}

/** マスクの形に切り抜いて塗り・テクスチャを描くオフスクリーンレイヤ生成 */
function createMaskedLayer(
  mask: HTMLCanvasElement,
  ratio: number,
  paint: (lctx: CanvasRenderingContext2D, w: number, h: number) => void,
): HTMLCanvasElement {
  const layer = document.createElement("canvas");
  layer.width = mask.width;
  layer.height = mask.height;
  const lctx = layer.getContext("2d")!;
  lctx.drawImage(mask, 0, 0);
  lctx.globalCompositeOperation = "source-in";
  lctx.save();
  lctx.scale(ratio, ratio);
  paint(lctx, mask.width / ratio, mask.height / ratio);
  lctx.restore();
  lctx.globalCompositeOperation = "source-over";
  return layer;
}

/** 静的ブロック障害物（アクリル定規・立体MONO消しゴム・面取りハードウッド）を高精細描画 */
function drawStaticBlocks(ctx: CanvasRenderingContext2D, stage: KeshiStage, t: Transform) {
  for (const obs of stage.obstacles) {
    if (obs.kind !== "block") continue;
    const [ox, oy] = worldToScreen(obs.x, obs.y, t);
    const viewAngle = t.flip ? obs.angle + Math.PI : obs.angle;
    const w = obs.hw * 2 * t.scale;
    const h = obs.hh * 2 * t.scale;
    const depth = Math.max(3, t.scale * 0.16);

    // 1) 接地アンビエントオクルージョン影（回転後オフセット）
    ctx.save();
    ctx.translate(ox, oy + depth + 2);
    ctx.rotate(-viewAngle);
    ctx.fillStyle = "rgba(0, 0, 0, 0.36)";
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, 4);
    ctx.fill();
    ctx.restore();

    if (obs.label === "ruler") {
      // アクリル定規の厚み側面
      ctx.save();
      ctx.translate(ox, oy + depth * 0.65);
      ctx.rotate(-viewAngle);
      ctx.fillStyle = "rgba(3, 105, 161, 0.62)";
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 3.5);
      ctx.fill();
      ctx.restore();

      // 透明感のあるブルーアクリル天面
      ctx.save();
      ctx.translate(ox, oy);
      ctx.rotate(-viewAngle);
      const rg = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
      rg.addColorStop(0, "rgba(224, 242, 254, 0.86)");
      rg.addColorStop(0.45, "rgba(125, 211, 252, 0.72)");
      rg.addColorStop(0.55, "rgba(240, 249, 255, 0.9)");
      rg.addColorStop(1, "rgba(56, 189, 248, 0.76)");
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 3.5);
      ctx.fill();

      // ガラス面取りハイライト枠
      ctx.strokeStyle = "rgba(255, 255, 255, 0.82)";
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // 精密ミリ目盛り
      ctx.strokeStyle = "rgba(12, 74, 110, 0.82)";
      ctx.lineWidth = 1;
      const horizontal = w >= h;
      const span = horizontal ? w : h;
      const ticks = Math.max(8, Math.floor(span / 6));
      for (let i = 1; i < ticks; i++) {
        const p = -span / 2 + (span / ticks) * i;
        const len = i % 5 === 0 ? 8.5 : i % 2 === 0 ? 5.5 : 3.5;
        ctx.beginPath();
        if (horizontal) {
          ctx.moveTo(p, -h / 2);
          ctx.lineTo(p, -h / 2 + len);
        } else {
          ctx.moveTo(-w / 2, p);
          ctx.lineTo(-w / 2 + len, p);
        }
        ctx.stroke();
      }
      ctx.restore();
    } else if (obs.label === "eraser") {
      // 立体 MONO 風消しゴム（側面厚み＋白ゴム質感＋紙スリーブ）
      ctx.save();
      ctx.translate(ox, oy + depth);
      ctx.rotate(-viewAngle);
      ctx.fillStyle = "#cbd5e1";
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 4);
      ctx.fill();
      const sw0 = w * 0.68;
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(-sw0 / 2, -h / 2, sw0, h);
      ctx.restore();

      ctx.save();
      ctx.translate(ox, oy);
      ctx.rotate(-viewAngle);
      const eg = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
      eg.addColorStop(0, "#ffffff");
      eg.addColorStop(1, "#e2e8f0");
      ctx.fillStyle = eg;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 4);
      ctx.fill();

      // 青・白・黒の紙スリーブ
      const sw = w * 0.68;
      ctx.save();
      ctx.beginPath();
      ctx.rect(-sw / 2, -h / 2, sw, h);
      ctx.clip();
      ctx.fillStyle = "#1d4ed8";
      ctx.fillRect(-sw / 2, -h / 2, sw, h * 0.36);
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(-sw / 2, -h / 2 + h * 0.36, sw, h * 0.28);
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(-sw / 2, -h / 2 + h * 0.64, sw, h * 0.36);
      // スリーブ端の影
      ctx.strokeStyle = "rgba(15, 23, 42, 0.3)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-sw / 2, -h / 2, sw, h);
      ctx.restore();

      ctx.strokeStyle = "rgba(100, 116, 139, 0.45)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 4);
      ctx.stroke();
      ctx.restore();
    } else {
      // 真鍮リベット付きハードウッドバンパーブロック
      ctx.save();
      ctx.translate(ox, oy + depth);
      ctx.rotate(-viewAngle);
      ctx.fillStyle = "#3b1d0a";
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 4);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(ox, oy);
      ctx.rotate(-viewAngle);
      const wg = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
      wg.addColorStop(0, "#a16207");
      wg.addColorStop(0.5, "#78350f");
      wg.addColorStop(1, "#5c2409");
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 4);
      ctx.fill();

      ctx.strokeStyle = "rgba(253, 230, 138, 0.45)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // 両端の真鍮ピン装飾
      const pinOffset = Math.max(0, w / 2 - Math.min(w * 0.2, 10));
      for (const sgn of [-1, 1]) {
        ctx.fillStyle = "#facc15";
        ctx.beginPath();
        ctx.arc(sgn * pinOffset, 0, Math.min(2.6, h * 0.24), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}

/** ステージ全体の背景・立体ボード・材質テクスチャ・照明を 1 枚のオフスクリーンキャンバスに焼き込む */
function buildBoardCache(
  width: number,
  height: number,
  ratio: number,
  stage: KeshiStage,
  t: Transform,
): HTMLCanvasElement {
  const pixelW = Math.max(1, Math.round(width * ratio));
  const pixelH = Math.max(1, Math.round(height * ratio));
  const out = document.createElement("canvas");
  out.width = pixelW;
  out.height = pixelH;
  const ctx = out.getContext("2d")!;
  const patterns = getTabletopPatterns(ctx);
  const theme: StageTheme = stage.theme && stage.theme in THEME_PALETTES ? stage.theme : "oak";
  const pal = THEME_PALETTES[theme];

  ctx.save();
  ctx.scale(ratio, ratio);

  // 1) 背景：スタジオダークウッドの床板＋周辺減光スポットライト
  if (patterns.floorBg) {
    ctx.fillStyle = patterns.floorBg;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.fillStyle = "#111622";
    ctx.fillRect(0, 0, width, height);
  }

  const roomVignette = ctx.createRadialGradient(
    t.cx,
    t.cy - height * 0.08,
    t.scale * 3,
    t.cx,
    t.cy,
    Math.max(width, height) * 0.78,
  );
  roomVignette.addColorStop(0, "rgba(255, 244, 214, 0.06)");
  roomVignette.addColorStop(0.55, "rgba(8, 12, 22, 0.42)");
  roomVignette.addColorStop(1, "rgba(3, 5, 12, 0.84)");
  ctx.fillStyle = roomVignette;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  // 統合シルエットマスク（外枠用 +5px、内枠用 +2px、天面用 0px）
  const outerFrameMask = buildSilhouetteMask(pixelW, pixelH, ratio, stage, t, 5);
  const innerTrimMask = buildSilhouetteMask(pixelW, pixelH, ratio, stage, t, 1.8);
  const topSurfaceMask = buildSilhouetteMask(pixelW, pixelH, ratio, stage, t, 0);

  const extrudePx = Math.max(9, Math.min(18, t.scale * 0.5)) * ratio;

  // 2) 統合ドロップシャドウ（重なりムラが一切ない1枚のソフトな落ち影）
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.82)";
  ctx.shadowBlur = 30 * ratio;
  ctx.shadowOffsetY = 14 * ratio;
  ctx.drawImage(outerFrameMask, 0, extrudePx);
  ctx.restore();

  // 3) 3D 押し出し側面壁（厚み層）
  const cliffLayer = createMaskedLayer(outerFrameMask, ratio, (lctx, w, h) => {
    const cg = lctx.createLinearGradient(0, t.cy - stage.halfH * t.scale, 0, t.cy + stage.halfH * t.scale);
    cg.addColorStop(0, pal.cliffTop);
    cg.addColorStop(1, pal.cliffBottom);
    lctx.fillStyle = cg;
    lctx.fillRect(0, 0, w, h);
  });
  for (let dy = Math.ceil(extrudePx); dy >= 2; dy -= 2) {
    ctx.drawImage(cliffLayer, 0, dy);
  }

  // 4) 外周ハードウッド／メタル額縁リム
  const outerLayer = createMaskedLayer(outerFrameMask, ratio, (lctx, w, h) => {
    const fg = lctx.createLinearGradient(0, 0, w, h);
    fg.addColorStop(0, pal.frameOuter);
    fg.addColorStop(0.5, pal.cliffTop);
    fg.addColorStop(1, pal.frameOuter);
    lctx.fillStyle = fg;
    lctx.fillRect(0, 0, w, h);
  });
  ctx.drawImage(outerLayer, 0, 0);

  // 5) 内側ブラス／シルバー装飾トリムライン
  const innerTrimLayer = createMaskedLayer(innerTrimMask, ratio, (lctx, w, h) => {
    lctx.fillStyle = pal.frameInner;
    lctx.fillRect(0, 0, w, h);
  });
  ctx.drawImage(innerTrimLayer, 0, 0);

  // 6) 高精細プロシージャル天板サーフェス＋スタジオ照明＋コートインレイ
  const surfaceLayer = createMaskedLayer(topSurfaceMask, ratio, (lctx, w, h) => {
    const pat = patterns.themes[theme];
    if (pat) {
      // ワールド座標スケールに合わせてテクスチャ密度を調整
      const patScale = Math.max(0.45, Math.min(1.15, t.scale / 34));
      if (typeof DOMMatrix !== "undefined" && pat.setTransform) {
        pat.setTransform(new DOMMatrix().translate(t.cx, t.cy).scale(patScale, patScale));
      }
      lctx.fillStyle = pat;
      lctx.fillRect(0, 0, w, h);
    } else {
      lctx.fillStyle = "#c89f6c";
      lctx.fillRect(0, 0, w, h);
    }

    const minX = t.cx - stage.halfW * t.scale;
    const maxX = t.cx + stage.halfW * t.scale;
    const minY = t.cy - stage.halfH * t.scale;
    const maxY = t.cy + stage.halfH * t.scale;

    // 控えめで上品な象嵌（インレイ）コートライン
    lctx.save();
    lctx.strokeStyle = pal.inlayLine;
    lctx.lineWidth = 1.4;
    lctx.beginPath();
    lctx.moveTo(minX, t.cy);
    lctx.lineTo(maxX, t.cy);
    lctx.stroke();

    lctx.beginPath();
    lctx.arc(t.cx, t.cy, t.scale * 1.55, 0, Math.PI * 2);
    lctx.stroke();

    for (const sp of stage.spawns) {
      const [sx, sy] = worldToScreen(sp[0], sp[1], t);
      lctx.beginPath();
      lctx.arc(sx, sy, t.scale * 0.95, 0, Math.PI * 2);
      lctx.stroke();
    }
    lctx.restore();

    // 天上スタジオランプ照明（上部中央がほんのり暖かく、四隅がしっとり締まる陰影）
    const light = lctx.createRadialGradient(
      t.cx,
      minY + (maxY - minY) * 0.28,
      t.scale * 1.5,
      t.cx,
      t.cy,
      Math.max(stage.halfW, stage.halfH) * t.scale * 1.32,
    );
    light.addColorStop(0, "rgba(255, 250, 235, 0.16)");
    light.addColorStop(0.55, "rgba(255, 255, 255, 0)");
    light.addColorStop(1, "rgba(8, 12, 22, 0.34)");
    lctx.fillStyle = light;
    lctx.fillRect(0, 0, w, h);

    // サテンニス仕上げの斜めスペキュラ反射帯
    const specular = lctx.createLinearGradient(minX, minY, maxX, maxY);
    specular.addColorStop(0, "rgba(255, 255, 255, 0.08)");
    specular.addColorStop(0.32, "rgba(255, 255, 255, 0)");
    specular.addColorStop(0.48, "rgba(255, 255, 255, 0.06)");
    specular.addColorStop(0.64, "rgba(255, 255, 255, 0)");
    specular.addColorStop(1, "rgba(0, 0, 0, 0.1)");
    lctx.fillStyle = specular;
    lctx.fillRect(0, 0, w, h);
  });
  ctx.drawImage(surfaceLayer, 0, 0);

  // 7) 落とし穴の内壁・面取り縁と、静的ブロック障害物の焼き込み
  ctx.save();
  ctx.scale(ratio, ratio);
  if (stage.holes) {
    const holeR = Math.max(3, t.scale * 0.2);
    const extrudeLogical = extrudePx / ratio;
    for (const h of stage.holes) {
      const [hx, hy] = worldToScreen(h.x, h.y, t);
      const w = h.hw * 2 * t.scale;
      const d = h.hh * 2 * t.scale;
      const left = hx - w / 2;
      const top = hy - d / 2;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(left, top, w, d, holeR);
      ctx.clip();

      // 穴の奥の暗がり＋上縁の断面厚み壁
      ctx.fillStyle = "rgba(4, 7, 15, 0.72)";
      ctx.fillRect(left, top, w, d);

      const wallG = ctx.createLinearGradient(0, top, 0, top + extrudeLogical);
      wallG.addColorStop(0, pal.pitWall);
      wallG.addColorStop(1, "#090d16");
      ctx.fillStyle = wallG;
      ctx.fillRect(left - 2, top, w + 4, extrudeLogical);
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = pal.pitRim;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(left - 0.5, top - 0.5, w + 1, d + 1, holeR);
      ctx.stroke();
      ctx.restore();
    }
  }

  drawStaticBlocks(ctx, stage, t);
  ctx.restore();

  return out;
}

/** 動的要素：メタルベゼル＆ガラスドーム質感のピンボールバンパー */
function drawDynamicBumpers(
  ctx: CanvasRenderingContext2D,
  stage: KeshiStage,
  t: Transform,
  bumperFlash: Map<number, number>,
  nowSec: number,
) {
  stage.obstacles.forEach((obs, idx) => {
    if (obs.kind !== "bumper") return;
    const [ox, oy] = worldToScreen(obs.x, obs.y, t);
    const hitAt = bumperFlash.get(idx) ?? -10;
    const elapsed = nowSec - hitAt;
    const isFlashing = elapsed >= 0 && elapsed < 0.22;
    const pop = isFlashing ? 1 + Math.sin((elapsed / 0.22) * Math.PI) * 0.25 : 1;
    const r = obs.r * t.scale * pop;

    ctx.save();
    ctx.translate(ox, oy);

    // 接地AO影
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    ctx.beginPath();
    ctx.arc(0, Math.max(3, r * 0.14), r * 1.04, 0, Math.PI * 2);
    ctx.fill();

    if (isFlashing) {
      ctx.shadowColor = "rgba(250, 204, 21, 0.9)";
      ctx.shadowBlur = 20;
    }

    // 削り出しブラッシュドメタル外輪
    const metal = ctx.createLinearGradient(-r, -r, r, r);
    metal.addColorStop(0, "#f8fafc");
    metal.addColorStop(0.35, "#94a3b8");
    metal.addColorStop(0.7, "#e2e8f0");
    metal.addColorStop(1, "#475569");
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    // 彫り込み溝リング
    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.84, 0, Math.PI * 2);
    ctx.fill();

    // ジュエルコア
    const jewel = ctx.createRadialGradient(-r * 0.22, -r * 0.24, r * 0.06, 0, 0, r * 0.78);
    if (elapsed >= 0 && elapsed < 0.12) {
      jewel.addColorStop(0, "#ffffff");
      jewel.addColorStop(0.6, "#7dd3fc");
      jewel.addColorStop(1, "#0284c7");
    } else {
      jewel.addColorStop(0, "#fef08a");
      jewel.addColorStop(0.55, "#f59e0b");
      jewel.addColorStop(1, "#991b1b");
    }
    ctx.fillStyle = jewel;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
    ctx.fill();

    // 中央エンブレム＋ガラスドームのスペキュラ光沢
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    drawStar(ctx, r * 0.38, r * 0.15, 4);
    ctx.fill();

    ctx.fillStyle = "rgba(255, 255, 255, 0.34)";
    ctx.beginPath();
    ctx.ellipse(-r * 0.22, -r * 0.28, r * 0.34, r * 0.17, -0.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  });
}

function drawSpinWind(
  ctx: CanvasRenderingContext2D,
  piece: KeshiPieceSnap,
  t: Transform,
  nowSec: number,
) {
  if (!piece?.parts?.length || piece.fallen || Math.abs(piece.va) < 3.5) return;
  const [sx, sy] = worldToScreen(piece.x, piece.y, t);
  const r = fighterRadius(piece.parts, stickers) * t.scale;
  const intensity = Math.min(1, (Math.abs(piece.va) - 3.5) / 14);
  const ccw = piece.va > 0;
  const baseRot = nowSec * (ccw ? -12 : 12);

  ctx.save();
  ctx.translate(sx, sy);
  ctx.strokeStyle = `rgba(224, 242, 254, ${0.22 + intensity * 0.36})`;
  ctx.lineWidth = 2 + intensity * 1.5;
  ctx.lineCap = "round";
  for (let k = 0; k < 2; k++) {
    const start = baseRot + k * Math.PI;
    ctx.beginPath();
    ctx.arc(0, 0, r * (0.95 + k * 0.12), start, start + 1.05);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPiece(
  ctx: CanvasRenderingContext2D,
  piece: KeshiPieceSnap,
  images: HTMLImageElement[],
  t: Transform,
  highlight: boolean,
  pulse: number,
) {
  if (!piece?.parts?.length) return;

  const [sx, sy] = worldToScreen(piece.x, piece.y, t);
  const fallShrink = piece.fallen ? Math.max(0.15, 1 - piece.fallProgress * 0.85) : 1;
  const alpha = piece.fallen ? Math.max(0, 1 - piece.fallProgress * 1.05) : 1;
  const viewAngle = t.flip ? piece.a + Math.PI : piece.a;
  const fallSpin = piece.fallen ? piece.fallProgress * 5 : 0;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(sx, sy);
  ctx.rotate(-(viewAngle + fallSpin));

  if (!piece.fallen) {
    if (highlight) {
      ctx.shadowColor = `rgba(56, 189, 248, ${0.65 + Math.sin(pulse * 5) * 0.25})`;
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 0;
    } else {
      ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
      ctx.shadowBlur = 9;
      ctx.shadowOffsetY = 5;
    }
  }

  for (const part of piece.parts) {
    const sticker = stickers[part.sticker % stickers.length];
    const img = images[part.sticker % images.length];
    if (!sticker || !img) continue;
    const partDrawScale = keshipinScaleFor(sticker) * t.scale * fallShrink;
    ctx.save();
    ctx.translate(part.x * t.scale * fallShrink, -part.y * t.scale * fallShrink);
    ctx.rotate(-part.a);
    ctx.drawImage(
      img,
      -sticker.cx * partDrawScale,
      -sticker.cy * partDrawScale,
      sticker.w * partDrawScale,
      sticker.h * partDrawScale,
    );
    ctx.restore();
  }
  ctx.restore();
}

function drawDragGuide(ctx: CanvasRenderingContext2D, view: KeshiView, t: Transform) {
  const drag = view.drag;
  if (!drag) return;
  const myPiece = view.pieces[view.mySlot];
  const [gx, gy] = worldToScreen(drag.grabX, drag.grabY, t);
  const [cx, cy] = worldToScreen(drag.curX, drag.curY, t);

  const hue = Math.round(135 - drag.power * 130);
  const color = `hsl(${hue}, 92%, 56%)`;

  // 予測カーブ軌道（円は描かず、先細りドット列のみ）
  if (drag.power > 0.05) {
    let sx = myPiece.x;
    let sy = myPiece.y;
    let vx = drag.ix * 0.22;
    let vy = drag.iy * 0.22;
    const w = drag.spin * 0.13;
    ctx.save();
    for (let i = 0; i < 16; i++) {
      const dt = 0.042;
      const ax = -w * vy * 0.16;
      const ay = w * vx * 0.16;
      vx = (vx + ax * dt) * 0.93;
      vy = (vy + ay * dt) * 0.93;
      sx += vx * dt;
      sy += vy * dt;
      const [tx, ty] = worldToScreen(sx, sy, t);
      const fade = 1 - i / 17;
      ctx.fillStyle = color;
      ctx.globalAlpha = fade * 0.88;
      ctx.beginPath();
      ctx.arc(tx, ty, 2.2 + fade * 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(gx, gy);
  ctx.lineTo(cx, cy);
  ctx.stroke();

  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(gx, gy);
  ctx.lineTo(cx, cy);
  ctx.stroke();

  if (drag.power > 0.05) {
    const len = drag.power * MAX_PULL * 0.68;
    const im = Math.max(0.001, Math.hypot(drag.ix, drag.iy));
    const txW = drag.grabX + (drag.ix / im) * len;
    const tyW = drag.grabY + (drag.iy / im) * len;
    const [ax, ay] = worldToScreen(txW, tyW, t);

    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(gx, gy);
    ctx.lineTo(ax, ay);
    ctx.stroke();

    const ang = Math.atan2(ay - gy, ax - gx);
    const head = 14;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax - head * Math.cos(ang - 0.46), ay - head * Math.sin(ang - 0.46));
    ctx.lineTo(ax - head * Math.cos(ang + 0.46), ay - head * Math.sin(ang + 0.46));
    ctx.closePath();
    ctx.fill();
  }

  ctx.shadowColor = "transparent";
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(gx, gy, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export default function Keshipin({
  engine,
  onExit,
}: {
  engine: KeshipinEngine;
  onExit: () => void;
}) {
  const view = useSyncExternalStore(engine.subscribe, engine.getView, engine.getView);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const transformRef = useRef<Transform>({ cx: 0, cy: 0, scale: 1, flip: false });
  const boardCacheRef = useRef<BoardCache | null>(null);
  const viewRef = useRef(view);
  const [ready, setReady] = useState(false);

  const seenImpactsRef = useRef<Set<number>>(new Set());
  const sparksRef = useRef<Spark[]>([]);
  const wavesRef = useRef<Shockwave[]>([]);
  const popsRef = useRef<PopText[]>([]);
  const trailsRef = useRef<TrailPoint[]>([]);
  const bumperFlashRef = useRef<Map<number, number>>(new Map());
  const shakeRef = useRef<number>(0);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    playTrack(view.result ? "result" : "battle");
  }, [view.result]);

  useEffect(() => {
    let alive = true;
    let raf = 0;
    let images: HTMLImageElement[] = [];

    const spawnImpactVfx = (imp: KeshiImpact, nowSec: number) => {
      const count = imp.kind === "clash" ? 20 : imp.kind === "bumper" ? 15 : 10;
      const palette =
        imp.kind === "clash"
          ? ["#fde047", "#fb923c", "#ffffff", "#f43f5e"]
          : imp.kind === "bumper"
            ? ["#38bdf8", "#fde047", "#ffffff"]
            : ["#ffffff", "#cbd5e1", "#fde047"];

      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
        const speed = (3.0 + Math.random() * 7.2) * (0.55 + imp.strength * 0.75);
        sparksRef.current.push({
          x: imp.x,
          y: imp.y,
          vx: Math.cos(ang) * speed,
          vy: Math.sin(ang) * speed,
          life: 0,
          maxLife: 0.25 + Math.random() * 0.22,
          size: (imp.kind === "clash" ? 4.8 : 3.4) + Math.random() * 2.5,
          color: palette[i % palette.length],
        });
      }

      wavesRef.current.push({
        x: imp.x,
        y: imp.y,
        life: 0,
        maxLife: imp.kind === "clash" ? 0.36 : 0.26,
        maxR: (imp.kind === "clash" ? 2.7 : 1.8) * (0.65 + imp.strength * 0.6),
        color: imp.kind === "clash" ? "#fde047" : imp.kind === "bumper" ? "#38bdf8" : "#ffffff",
      });

      if (imp.kind === "bumper" && imp.bumperIdx !== undefined) {
        bumperFlashRef.current.set(imp.bumperIdx, nowSec);
      }

      if (imp.kind === "clash" || (imp.kind === "bumper" && imp.strength > 0.45)) {
        const word = imp.kind === "bumper" ? "ビヨーン!" : CLASH_WORDS[imp.id % CLASH_WORDS.length];
        popsRef.current.push({
          x: imp.x,
          y: imp.y,
          text: word,
          life: 0,
          maxLife: 0.58,
          color: imp.kind === "bumper" ? "#38bdf8" : "#fde047",
        });
      }

      const shakeGain = imp.kind === "clash" ? 14 : imp.kind === "bumper" ? 9.5 : 4.5;
      shakeRef.current = Math.min(18, Math.max(shakeRef.current, shakeGain * (0.5 + imp.strength * 0.7)));
    };

    void loadImages(stickers).then((loaded) => {
      if (!alive) return;
      images = loaded;
      setReady(true);

      let last = performance.now();
      let acc = 0;
      let pulse = 0;
      let trailTick = 0;

      const loop = (now: number) => {
        if (!alive) return;
        const dt = Math.min(0.05, (now - last) / 1000);
        const nowSec = now / 1000;
        last = now;
        acc += dt;
        pulse += dt;
        trailTick += dt;

        while (acc >= STEP) {
          engine.step();
          acc -= STEP;
        }

        const v = viewRef.current;
        const activeStage = v.stage ?? KESHI_STAGES[0];
        const impacts = v.impacts ?? [];
        for (const imp of impacts) {
          if (!seenImpactsRef.current.has(imp.id)) {
            seenImpactsRef.current.add(imp.id);
            spawnImpactVfx(imp, nowSec);
          }
        }
        if (seenImpactsRef.current.size > 64) {
          seenImpactsRef.current = new Set(impacts.map((i) => i.id));
        }

        if (v.phase === "moving" && trailTick >= 0.024) {
          trailTick = 0;
          [0, 1].forEach((slot) => {
            const p = v.pieces[slot];
            if (!p || p.fallen || !p.parts?.length) return;
            const speed = Math.hypot(p.vx, p.vy);
            if (speed > 2.4) {
              trailsRef.current.push({
                x: p.x,
                y: p.y,
                life: 0,
                maxLife: 0.22,
                r: Math.min(1.1, fighterRadius(p.parts, stickers) * 0.45),
                isMine: slot === v.mySlot,
              });
            }
          });
        }

        shakeRef.current = Math.max(0, shakeRef.current - dt * 55);
        trailsRef.current = trailsRef.current.filter((tr) => {
          tr.life += dt;
          return tr.life < tr.maxLife;
        });
        sparksRef.current = sparksRef.current.filter((s) => {
          s.life += dt;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          s.vx *= 0.92;
          s.vy *= 0.92;
          return s.life < s.maxLife;
        });
        wavesRef.current = wavesRef.current.filter((w) => {
          w.life += dt;
          return w.life < w.maxLife;
        });
        popsRef.current = popsRef.current.filter((p) => {
          p.life += dt;
          return p.life < p.maxLife;
        });

        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (canvas && ctx) {
          const { width, height } = fitCanvas(canvas, ctx);
          const ratio = Math.min(devicePixelRatio || 1, 2);
          const flip = v.mySlot === 1;
          const t = computeTransform(width, height, activeStage, flip);
          transformRef.current = t;

          const cacheKey = `${width}x${height}@${ratio}:${activeStage.id}:${activeStage.theme ?? "oak"}:${flip ? 1 : 0}`;
          if (!boardCacheRef.current || boardCacheRef.current.key !== cacheKey) {
            boardCacheRef.current = {
              key: cacheKey,
              canvas: buildBoardCache(width, height, ratio, activeStage, t),
            };
          }

          ctx.save();
          if (shakeRef.current > 0.2) {
            const sx = (Math.random() - 0.5) * 2 * shakeRef.current;
            const sy = (Math.random() - 0.5) * 2 * shakeRef.current;
            ctx.translate(sx, sy);
          }

          // 高精細テクスチャ焼き込み済みのステージボードをブリット
          ctx.drawImage(boardCacheRef.current.canvas, 0, 0, width, height);
          drawDynamicBumpers(ctx, activeStage, t, bumperFlashRef.current, nowSec);

          for (const tr of trailsRef.current) {
            const p = tr.life / tr.maxLife;
            const [tx, ty] = worldToScreen(tr.x, tr.y, t);
            ctx.save();
            ctx.globalAlpha = (1 - p) * 0.28;
            ctx.fillStyle = tr.isMine ? "#38bdf8" : "#fb7185";
            ctx.beginPath();
            ctx.arc(tx, ty, tr.r * t.scale * (1 - p * 0.55), 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          const oppSlot: 0 | 1 = v.mySlot === 0 ? 1 : 0;
          drawSpinWind(ctx, v.pieces[oppSlot], t, nowSec);
          drawPiece(ctx, v.pieces[oppSlot], images, t, false, pulse);

          drawSpinWind(ctx, v.pieces[v.mySlot], t, nowSec);
          drawPiece(
            ctx,
            v.pieces[v.mySlot],
            images,
            t,
            v.phase === "aim" && v.turn === v.mySlot && !v.drag,
            pulse,
          );
          drawDragGuide(ctx, v, t);

          for (const w of wavesRef.current) {
            const p = w.life / w.maxLife;
            const [wx, wy] = worldToScreen(w.x, w.y, t);
            ctx.save();
            ctx.globalAlpha = Math.max(0, 1 - p);
            ctx.strokeStyle = w.color;
            ctx.lineWidth = Math.max(1.5, (1 - p) * 6);
            ctx.beginPath();
            ctx.arc(wx, wy, w.maxR * t.scale * (0.2 + p * 0.8), 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          for (const s of sparksRef.current) {
            const p = s.life / s.maxLife;
            const [sx, sy] = worldToScreen(s.x, s.y, t);
            ctx.save();
            ctx.globalAlpha = Math.max(0, 1 - p);
            ctx.fillStyle = s.color;
            ctx.beginPath();
            ctx.arc(sx, sy, s.size * (1 - p * 0.5), 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          for (const pop of popsRef.current) {
            const p = pop.life / pop.maxLife;
            const [px, py] = worldToScreen(pop.x, pop.y, t);
            const popScale = p < 0.2 ? 0.65 + (p / 0.2) * 0.6 : 1.25 - ((p - 0.2) / 0.8) * 0.2;
            ctx.save();
            ctx.globalAlpha = Math.max(0, 1 - Math.pow(p, 1.8));
            ctx.translate(px, py - p * 32);
            ctx.scale(popScale, popScale);
            ctx.font = "900 23px 'Mochiy Pop One', sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.lineWidth = 5;
            ctx.strokeStyle = "#0f172a";
            ctx.strokeText(pop.text, 0, 0);
            ctx.fillStyle = pop.color;
            ctx.fillText(pop.text, 0, 0);
            ctx.restore();
          }

          ctx.restore();
        }

        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [engine]);

  const toWorld = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return screenToWorld(e.clientX - rect.left, e.clientY - rect.top, transformRef.current);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [wx, wy] = toWorld(e);
    if (engine.beginDrag(wx, wy)) {
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!viewRef.current.drag) return;
    const [wx, wy] = toWorld(e);
    engine.moveDrag(wx, wy);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    engine.endDrag();
  };

  const mySlot = view.mySlot;
  const oppSlot: 0 | 1 = mySlot === 0 ? 1 : 0;
  const me = view.players[mySlot];
  const opp = view.players[oppSlot];
  const myScore = view.scores[mySlot];
  const oppScore = view.scores[oppSlot];
  const isMyTurn = view.phase === "aim" && view.turn === mySlot;
  const myLeadSticker = stickers[view.pieces[mySlot]?.parts?.[0]?.sticker ?? 0];
  const oppLeadSticker = stickers[view.pieces[oppSlot]?.parts?.[0]?.sticker ?? 0];
  const stageName = view.stage?.name ?? KESHI_STAGES[0].name;

  const spinPct = view.drag ? Math.min(100, Math.round((Math.abs(view.drag.spin) / 70) * 100)) : 0;
  const spinLabel =
    view.drag && view.drag.power > 0.05
      ? Math.abs(view.drag.spin) < 8
        ? "ストレート"
        : view.drag.spin > 0
          ? `↺ 左スピン ${spinPct}%`
          : `右スピン ${spinPct}% ↻`
      : "ストレート";

  return (
    <main className="battle keshi-battle">
      <canvas
        ref={canvasRef}
        className="keshi-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => engine.cancelDrag()}
      />

      <header className="keshi-hud">
        <div className="keshi-vs-board">
          <div className={`keshi-side mine ${view.turn === mySlot && view.phase === "aim" ? "active" : ""}`}>
            {myLeadSticker && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img className="keshi-avatar" src={myLeadSticker.src} alt="" />
            )}
            <div className="keshi-side-meta">
              <span className="keshi-name">{me.name}</span>
              <span className="keshi-dots" aria-label={`${myScore}勝`}>
                {Array.from({ length: WIN_ROUNDS }, (_, i) => (
                  <i key={i} className={i < myScore ? "filled mine" : ""} />
                ))}
              </span>
            </div>
          </div>

          <div className="keshi-stage-pill">
            <b>ROUND {view.round}</b>
            <small>{stageName}</small>
          </div>

          <div className={`keshi-side opp ${view.turn === oppSlot && view.phase === "aim" ? "active" : ""}`}>
            <div className="keshi-side-meta right">
              <span className="keshi-name">{opp.name}</span>
              <span className="keshi-dots" aria-label={`${oppScore}勝`}>
                {Array.from({ length: WIN_ROUNDS }, (_, i) => (
                  <i key={i} className={i < oppScore ? "filled opp" : ""} />
                ))}
              </span>
            </div>
            {oppLeadSticker && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img className="keshi-avatar" src={oppLeadSticker.src} alt="" />
            )}
          </div>
        </div>

        <div className="keshi-actions">
          <SoundControl />
          <button className="hud-exit" onClick={onExit} title="やめる" aria-label="やめる">
            ✕
          </button>
        </div>
      </header>

      {!ready && (
        <div className="keshi-banner">
          <span>準備中…</span>
        </div>
      )}

      {ready && view.banner && !view.result && (
        <div className="keshi-banner" aria-live="polite">
          <span>{view.banner}</span>
        </div>
      )}

      {!view.connected && view.online && !view.result && (
        <div className="keshi-notice">相手の再接続を待っています…</div>
      )}

      {!view.result && (
        <footer className="keshi-footer">
          {view.drag ? (
            <div className="keshi-shot-hud">
              <div className="keshi-power-meter">
                <span>POWER</span>
                <div className="keshi-power-track">
                  <i style={{ width: `${Math.round(view.drag.power * 100)}%` }} />
                </div>
                <b>{Math.round(view.drag.power * 100)}%</b>
              </div>
              <span
                className={`keshi-spin-chip ${
                  Math.abs(view.drag.spin) < 8 ? "" : view.drag.spin > 0 ? "ccw" : "cw"
                }`}
              >
                {spinLabel}
              </span>
            </div>
          ) : isMyTurn ? (
            <div className="keshi-tip mine">
              <span>あなたの番！ステッカーを引っ張って発射</span>
              {view.turnTimeLeft !== null && <b>{view.turnTimeLeft}s</b>}
            </div>
          ) : view.phase === "moving" ? (
            <div className="keshi-tip">
              <span>弾き合い中…</span>
            </div>
          ) : (
            <div className="keshi-tip opp">
              <span>{view.cpuThinking ? "CPU がコースを計算中…" : `${opp.name} が狙っています…`}</span>
            </div>
          )}
        </footer>
      )}

      {view.result && (
        <div className="overlay">
          <section className={`result keshi-result-card ${view.result.outcome}`}>
            <span className="keshi-result-tag">
              {view.result.outcome === "win" ? "VICTORY" : "DEFEAT"}
            </span>
            <h2>{view.result.outcome === "win" ? "勝利！" : "敗北…"}</h2>

            <div className="keshi-final-score">
              <div className="keshi-final-side">
                {myLeadSticker && (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={myLeadSticker.src} alt="" />
                )}
                <span>{me.name}</span>
              </div>
              <strong className="keshi-score-num">
                {myScore} - {oppScore}
              </strong>
              <div className="keshi-final-side">
                {oppLeadSticker && (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={oppLeadSticker.src} alt="" />
                )}
                <span>{opp.name}</span>
              </div>
            </div>

            {view.reward > 0 && <p className="reward">🪙 ＋{view.reward} コイン獲得！</p>}
            <div className="result-actions">
              <button
                className="big"
                disabled={view.online && view.rematch.mine}
                onClick={() => engine.requestRematch()}
              >
                {view.online && view.rematch.mine
                  ? "相手の応答待ち…"
                  : view.online && view.rematch.peer
                    ? "もう1回（相手が待っています）"
                    : "もう1戦する"}
              </button>
              <button className="plain" onClick={onExit}>
                ロビーへもどる
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
