"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { stickers } from "@/lib/assets";
import {
  checkConnectivity,
  fighterStats,
  FUSION_ARENA_HALF,
  keshipinRadiusFor,
  keshipinScaleFor,
  MAX_FUSION_PARTS,
  normalizeFighter,
  partsTouch,
  singleFighter,
  type KeshiFighter,
  type KeshiPart,
} from "@/lib/keshipin-craft";
import { fitCanvas, loadImages } from "@/lib/render";
import { playSound } from "@/lib/sound";
import { hasSticker, useWallet } from "@/lib/wallet";

const ROT_STEP = (Math.PI * 15) / 180;

export default function KeshiFusion({
  initial,
  onSave,
  onClose,
}: {
  initial: KeshiFighter;
  onSave: (fighter: KeshiFighter) => void;
  onClose: () => void;
}) {
  const wallet = useWallet();
  const [parts, setParts] = useState<KeshiPart[]>(() =>
    initial.length > 0 ? initial.map((p) => ({ ...p })) : singleFighter(0),
  );
  const [selected, setSelected] = useState<number>(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imagesRef = useRef<HTMLImageElement[]>([]);
  const [imagesReady, setImagesReady] = useState(false);
  const dragRef = useRef<{ index: number; offsetX: number; offsetY: number } | null>(null);
  const transformRef = useRef<{ cx: number; cy: number; scale: number }>({ cx: 0, cy: 0, scale: 1 });

  const connectivity = useMemo(() => checkConnectivity(parts, stickers), [parts]);
  const stats = useMemo(() => fighterStats(normalizeFighter(parts, stickers), stickers), [parts]);

  useEffect(() => {
    let alive = true;
    void loadImages(stickers).then((loaded) => {
      if (!alive) return;
      imagesRef.current = loaded;
      setImagesReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const { width, height } = fitCanvas(canvas, ctx);
    const scale = Math.min(width, height) / (FUSION_ARENA_HALF * 2 + 1.4);
    const cx = width / 2;
    const cy = height / 2;
    transformRef.current = { cx, cy, scale };

    // ダーク設計図（ブループリントカッティングマット）背景
    const bg = ctx.createRadialGradient(cx, cy, scale * 0.5, cx, cy, Math.max(width, height) * 0.72);
    bg.addColorStop(0, "#1e293b");
    bg.addColorStop(1, "#0f172a");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = "rgba(56, 189, 248, 0.12)";
    ctx.lineWidth = 1;
    const step = scale * 0.8;
    for (let x = cx % step; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = cy % step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // ガイド同心円
    ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
    ctx.beginPath();
    ctx.arc(cx, cy, scale * 2.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, scale * 3.8, 0, Math.PI * 2);
    ctx.stroke();

    // 接触しているパーツ同士の結合リンク線を描画
    if (parts.length > 1) {
      ctx.save();
      ctx.strokeStyle = "rgba(52, 211, 153, 0.55)";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([4, 4]);
      for (let i = 0; i < parts.length; i++) {
        for (let j = i + 1; j < parts.length; j++) {
          if (partsTouch(parts[i], parts[j], stickers)) {
            ctx.beginPath();
            ctx.moveTo(cx + parts[i].x * scale, cy - parts[i].y * scale);
            ctx.lineTo(cx + parts[j].x * scale, cy - parts[j].y * scale);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    const images = imagesRef.current;
    parts.forEach((p, idx) => {
      const s = stickers[p.sticker % stickers.length];
      const img = images[p.sticker % images.length];
      if (!s) return;
      const sx = cx + p.x * scale;
      const sy = cy - p.y * scale;
      const r = keshipinRadiusFor(s) * scale;
      const drawScale = keshipinScaleFor(s) * scale;
      const isConnected = connectivity.connectedSet.has(idx);
      const isSel = idx === selected;

      ctx.save();
      ctx.translate(sx, sy);

      if (!isConnected) {
        ctx.strokeStyle = "#f87171";
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.04, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (isSel) {
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.04, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (img && imagesReady) {
        ctx.rotate(-p.a);
        ctx.shadowColor = isSel ? "rgba(56, 189, 248, 0.55)" : "rgba(0, 0, 0, 0.45)";
        ctx.shadowBlur = isSel ? 14 : 8;
        ctx.shadowOffsetY = isSel ? 0 : 4;
        ctx.drawImage(
          img,
          -s.cx * drawScale,
          -s.cy * drawScale,
          s.w * drawScale,
          s.h * drawScale,
        );
      }
      ctx.restore();
    });

    // 合成全体の重心マーカー（回転軸の目安）
    if (parts.length > 0) {
      const avgX = parts.reduce((acc, p) => acc + p.x, 0) / parts.length;
      const avgY = parts.reduce((acc, p) => acc + p.y, 0) / parts.length;
      const gx = cx + avgX * scale;
      const gy = cy - avgY * scale;
      ctx.save();
      ctx.strokeStyle = "#fbbf24";
      ctx.fillStyle = "#fbbf24";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(gx, gy, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(gx - 9, gy);
      ctx.lineTo(gx + 9, gy);
      ctx.moveTo(gx, gy - 9);
      ctx.lineTo(gx, gy + 9);
      ctx.stroke();
      ctx.restore();
    }
  }, [parts, selected, connectivity, imagesReady]);

  const toWorld = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { cx, cy, scale } = transformRef.current;
    return [(e.clientX - rect.left - cx) / scale, (cy - (e.clientY - rect.top)) / scale];
  };

  const clampCoord = (v: number) => Math.max(-FUSION_ARENA_HALF, Math.min(FUSION_ARENA_HALF, v));

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [wx, wy] = toWorld(e);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      const s = stickers[p.sticker % stickers.length];
      const r = s ? keshipinRadiusFor(s) : 1;
      if (Math.hypot(wx - p.x, wy - p.y) <= r * 1.12) {
        setSelected(i);
        dragRef.current = { index: i, offsetX: p.x - wx, offsetY: p.y - wy };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const [wx, wy] = toWorld(e);
    const nx = clampCoord(wx + d.offsetX);
    const ny = clampCoord(wy + d.offsetY);
    setParts((prev) => prev.map((p, i) => (i === d.index ? { ...p, x: nx, y: ny } : p)));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
  };

  const addSticker = (stickerIdx: number, baseAngle?: number) => {
    if (parts.length >= MAX_FUSION_PARTS) return;
    const anchor = parts[selected] ?? parts[parts.length - 1];
    const sNew = stickers[stickerIdx];
    const sAnchor = anchor ? stickers[anchor.sticker % stickers.length] : null;
    const dist = sNew && sAnchor ? (keshipinRadiusFor(sNew) + keshipinRadiusFor(sAnchor)) * 0.62 : 1.05;
    const angle = (parts.length * 1.15) % (Math.PI * 2);
    const nx = anchor ? clampCoord(anchor.x + Math.cos(angle) * dist) : 0;
    const ny = anchor ? clampCoord(anchor.y + Math.sin(angle) * dist) : 0;
    const nextIdx = parts.length;
    setParts((prev) => [...prev, { sticker: stickerIdx, x: nx, y: ny, a: baseAngle ?? 0 }]);
    setSelected(nextIdx);
    playSound("land");
  };

  const duplicateSelected = () => {
    const cur = parts[selected];
    if (!cur || parts.length >= MAX_FUSION_PARTS) return;
    addSticker(cur.sticker, cur.a);
  };

  const rotateSelected = (delta: number) => {
    if (selected < 0 || selected >= parts.length) return;
    setParts((prev) => prev.map((p, i) => (i === selected ? { ...p, a: p.a + delta } : p)));
    playSound("rotate");
  };

  const removeSelected = () => {
    if (parts.length <= 1 || selected < 0 || selected >= parts.length) return;
    setParts((prev) => prev.filter((_, i) => i !== selected));
    setSelected((s) => Math.max(0, s - 1));
  };

  const handleSave = () => {
    if (!connectivity.connected || parts.length === 0) return;
    onSave(normalizeFighter(parts, stickers));
  };

  return (
    <section className="card keshi-fusion">
      <div className="fusion-head">
        <div>
          <h2>ステッカー合成工房</h2>
          <small className="fusion-sub">十印が重心・どこか接触していれば合体OK！</small>
        </div>
        <span className="fusion-badge">
          {parts.length} / {MAX_FUSION_PARTS} 枚
        </span>
      </div>

      <div className={`fusion-status-bar ${connectivity.connected ? "ok" : "ng"}`}>
        <span>
          {connectivity.connected ? "✅ 全パーツ結合OK" : "⚠️ 離れているパーツを接触させてください"}
        </span>
        <small>
          重さ{"★".repeat(stats.weight)} ・ 回転{"★".repeat(stats.spin)}
        </small>
      </div>

      <div className="fusion-stage-wrap">
        <canvas
          ref={canvasRef}
          className="fusion-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
        />
      </div>

      <div className="fusion-tools five">
        <button type="button" className="small" onClick={() => rotateSelected(ROT_STEP)}>
          ↺ 左回転
        </button>
        <button type="button" className="small" onClick={() => rotateSelected(-ROT_STEP)}>
          ↻ 右回転
        </button>
        <button
          type="button"
          className="small"
          disabled={parts.length >= MAX_FUSION_PARTS}
          onClick={duplicateSelected}
        >
          複製
        </button>
        <button type="button" className="small" disabled={parts.length <= 1} onClick={removeSelected}>
          削除
        </button>
        <button
          type="button"
          className="small"
          disabled={parts.length <= 1}
          onClick={() => {
            setParts((prev) => [prev[0] ? { ...prev[0], x: 0, y: 0, a: 0 } : singleFighter(0)[0]]);
            setSelected(0);
          }}
        >
          初期化
        </button>
      </div>

      <div className="keshi-picker fusion-palette">
        {stickers.map((s, idx) => {
          const unlocked = hasSticker(wallet, s.name);
          return (
            <button
              key={s.name}
              type="button"
              className={`keshi-pick ${!unlocked ? "locked" : ""}`}
              disabled={!unlocked || parts.length >= MAX_FUSION_PARTS}
              onClick={() => addSticker(idx)}
              title={unlocked ? `${s.name} を追加` : "ステッカーガチャで解放"}
            >
              {unlocked ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={s.src} alt={s.name} />
              ) : (
                <span className="keshi-lock">🔒</span>
              )}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        className="big"
        disabled={!connectivity.connected || parts.length === 0}
        onClick={handleSave}
      >
        この合体機を装備する
      </button>
      <button type="button" className="plain" onClick={onClose}>
        もどる
      </button>
    </section>
  );
}
