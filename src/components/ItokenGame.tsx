"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { stickers, type Sticker } from "@/lib/assets";
import {
  BOX_HALF,
  BOX_HEIGHT,
  DEADLINE_Y,
  DROP_Y,
  scaleForLevel,
  type ItokenGameEngine,
  type ItokenGameView,
  type ItokenLaneView,
} from "@/lib/itoken-game";
import { fitCanvas, loadImages } from "@/lib/render";
import { playTrack } from "@/lib/sound";
import { useDesktop } from "@/lib/useDesktop";
import { ExitIcon } from "./icons";

type Props = {
  game: ItokenGameEngine;
  onExit: () => void;
  soundButton: ReactNode;
};

type BoxTransform = {
  scale: number;
  cx: number;
  baseY: number;
};

function computeTransform(width: number, height: number, topInset: number, bottomInset: number): BoxTransform {
  const usableW = Math.max(80, width - 12);
  const usableH = Math.max(120, height - topInset - bottomInset);
  const worldW = BOX_HALF * 2 + 0.35;
  const worldH = BOX_HEIGHT + 0.9;
  const scale = Math.min(usableW / worldW, usableH / worldH);
  const cx = width / 2;
  const baseY = height - bottomInset - 6;
  return { scale, cx, baseY };
}

/** 丸枠なしで、本来のステッカーの形のままサイズを拡大・縮小して描画する */
function drawStickerPiece(
  ctx: CanvasRenderingContext2D,
  stickerList: Sticker[],
  images: HTMLImageElement[],
  tr: BoxTransform,
  level: number,
  levelCount: number,
  wx: number,
  wy: number,
  angle: number,
) {
  const idx = level % stickerList.length;
  const st = stickerList[idx];
  const img = images[idx];
  if (!st || !img) return;
  const pieceScale = scaleForLevel(st, level, levelCount);
  const k = tr.scale * pieceScale;
  const px = tr.cx + wx * tr.scale;
  const py = tr.baseY - wy * tr.scale;

  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(-angle);
  ctx.drawImage(img, -st.cx * k, -st.cy * k, st.w * k, st.h * k);
  ctx.restore();
}

function drawSuikaLane(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  images: HTMLImageElement[],
  lane: ItokenLaneView,
  levelCount: number,
  topInset: number,
  bottomInset: number,
  isPlayer: boolean,
): BoxTransform {
  ctx.clearRect(0, 0, width, height);
  const tr = computeTransform(width, height, topInset, bottomInset);
  const left = tr.cx - BOX_HALF * tr.scale;
  const right = tr.cx + BOX_HALF * tr.scale;
  const top = tr.baseY - BOX_HEIGHT * tr.scale;
  const deadY = tr.baseY - DEADLINE_Y * tr.scale;

  // 箱の背景
  ctx.fillStyle = "rgba(255, 250, 232, 0.88)";
  ctx.fillRect(left, top, right - left, tr.baseY - top);

  // デッドライン（警戒線）
  ctx.save();
  ctx.strokeStyle = lane.overflowRatio > 0 ? "#ff3b5c" : "rgba(255, 59, 92, 0.55)";
  ctx.lineWidth = lane.overflowRatio > 0 ? 3.5 : 2;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(left, deadY);
  ctx.lineTo(right, deadY);
  ctx.stroke();
  ctx.restore();

  // 構えているステッカーの落下ガイド線＋プレビュー
  if (lane.status === "playing") {
    const aimPx = tr.cx + lane.aimX * tr.scale;
    const aimPy = tr.baseY - DROP_Y * tr.scale;
    if (isPlayer) {
      ctx.save();
      ctx.strokeStyle = "rgba(23, 65, 90, 0.25)";
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(aimPx, aimPy);
      ctx.lineTo(aimPx, tr.baseY);
      ctx.stroke();
      ctx.restore();
    }
    drawStickerPiece(ctx, stickers, images, tr, lane.currentLevel, levelCount, lane.aimX, DROP_Y, 0);
  }

  // 箱の中のステッカー
  for (const b of lane.balls) {
    drawStickerPiece(ctx, stickers, images, tr, b.l, levelCount, b.x, b.y, b.a);
  }

  // 箱の枠線（U字）
  ctx.save();
  ctx.strokeStyle = "#b96a00";
  ctx.lineWidth = Math.max(4, tr.scale * 0.14);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(left, top);
  ctx.lineTo(left, tr.baseY);
  ctx.lineTo(right, tr.baseY);
  ctx.lineTo(right, top);
  ctx.stroke();
  ctx.restore();

  return tr;
}

export default function ItokenGame({ game, onExit, soundButton }: Props) {
  const playerCanvasRef = useRef<HTMLCanvasElement>(null);
  const otherCanvasRef = useRef<HTMLCanvasElement>(null);
  const evoBarRef = useRef<HTMLElement>(null);
  const [view, setView] = useState<ItokenGameView>(() => game.view());
  const desktop = useDesktop();
  const desktopRef = useRef(desktop);
  useEffect(() => {
    desktopRef.current = desktop;
  }, [desktop]);

  useEffect(() => {
    const pCanvas = playerCanvasRef.current!;
    const pCtx = pCanvas.getContext("2d")!;
    let frame = 0;
    let images: HTMLImageElement[] | null = null;
    let playerTr: BoxTransform = { scale: 40, cx: 200, baseY: 400 };
    let shown = "";

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      game.update(now);
      const next = game.view();
      const topInset = desktopRef.current ? 96 : 114;
      const evoRect = evoBarRef.current?.getBoundingClientRect();
      const pRect = pCanvas.getBoundingClientRect();
      const measuredBottom = evoRect ? pRect.bottom - evoRect.top + 14 : 0;
      const bottomInset = Math.max(desktopRef.current ? 78 : 96, measuredBottom);

      if (images) {
        const pSize = fitCanvas(pCanvas, pCtx);
        playerTr = drawSuikaLane(
          pCtx,
          pSize.width,
          pSize.height,
          images,
          next.player,
          next.levelCount,
          topInset,
          bottomInset,
          true,
        );
        const oCanvas = otherCanvasRef.current;
        if (next.other && oCanvas) {
          const oCtx = oCanvas.getContext("2d");
          if (oCtx) {
            const oSize = fitCanvas(oCanvas, oCtx);
            drawSuikaLane(
              oCtx,
              oSize.width,
              oSize.height,
              images,
              next.other,
              next.levelCount,
              topInset,
              bottomInset,
              false,
            );
          }
        }
      }

      const key = JSON.stringify({
        ...next,
        player: { ...next.player, balls: next.player.balls.length },
        other: next.other ? { ...next.other, balls: next.other.balls.length } : null,
      });
      if (key !== shown) {
        shown = key;
        setView(next);
      }
    };

    let active = true;
    loadImages(stickers).then((loaded) => {
      if (!active) return;
      images = loaded;
      frame = requestAnimationFrame(loop);
    });

    let dragging = false;
    const move = (e: PointerEvent) => {
      const rect = pCanvas.getBoundingClientRect();
      const wx = (e.clientX - rect.left - playerTr.cx) / playerTr.scale;
      game.moveTo(wx);
    };
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      dragging = true;
      pCanvas.setPointerCapture(e.pointerId);
      move(e);
    };
    const drag = (e: PointerEvent) => {
      if (e.isPrimary && (dragging || e.pointerType === "mouse")) move(e);
    };
    const up = (e: PointerEvent) => {
      if (!dragging || !e.isPrimary || e.button !== 0) return;
      dragging = false;
      game.drop();
    };
    const cancel = () => {
      dragging = false;
    };
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
      const cur = game.view().player.aimX;
      if (e.key === "ArrowLeft") game.moveTo(cur - 0.25);
      else if (e.key === "ArrowRight") game.moveTo(cur + 0.25);
      else if (e.key === " " || e.key === "Enter") {
        if (!e.repeat) game.drop();
      } else return;
      e.preventDefault();
    };

    pCanvas.addEventListener("pointerdown", down);
    pCanvas.addEventListener("pointermove", drag);
    pCanvas.addEventListener("pointerup", up);
    pCanvas.addEventListener("pointercancel", cancel);
    addEventListener("keydown", key);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      pCanvas.removeEventListener("pointerdown", down);
      pCanvas.removeEventListener("pointermove", drag);
      pCanvas.removeEventListener("pointerup", up);
      pCanvas.removeEventListener("pointercancel", cancel);
      removeEventListener("keydown", key);
    };
  }, [game]);

  const over = view.result !== null;
  useEffect(() => playTrack(over ? "result" : "battle"), [over]);

  const nextStickers = view.player.nextLevels.map((lvl) => stickers[lvl % stickers.length]);
  const goalSticker = stickers[view.maxLevel % stickers.length];
  const dropRatio =
    view.player.dropTimeLimit > 0
      ? Math.max(0, Math.min(1, view.player.dropTimeLeft / view.player.dropTimeLimit))
      : 1;
  const hurry = view.player.dropTimeLeft <= 2.5;

  return (
    <main className={`battle split-battle itoken-battle ${desktop ? "desktop" : "mobile"}`}>
      <div className={`split-grid ${view.online ? "" : "solo-grid"}`}>
        <section className="lane player-lane">
          <canvas
            ref={playerCanvasRef}
            className={`field ${view.player.canDrop ? "can-act" : ""}`}
          />
          <header className="lane-hud itoken-hud">
            <div className="itoken-hud-row">
              <span className="lane-name">
                {game.me.name}
                {game.me.crown && (
                  <b className="crown-tag">👑{game.me.crown > 1 ? `×${game.me.crown}` : ""}</b>
                )}
              </span>
              <span className="lane-metric">
                {view.player.score} 点{!view.online && view.bestScore > 0 ? `（BEST ${view.bestScore}）` : ""}
              </span>
              {!over && view.player.status === "playing" && (
                <span className={`drop-timer ${hurry ? "hurry" : ""}`} aria-label="落下までの残り時間">
                  <b>{view.player.dropTimeLeft.toFixed(1)}s</b>
                  <span className="drop-timer-bar">
                    <i style={{ width: `${Math.round(dropRatio * 100)}%` }} />
                  </span>
                </span>
              )}
            </div>
            <div className="next-queue" aria-label="次の 3 手">
              <span className="next-label">NEXT</span>
              {nextStickers.map(
                (st, idx) =>
                  st && (
                    <span key={`${idx}-${st.name}`} className={`next-slot ${idx === 0 ? "first" : ""}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={st.src} alt={st.name} title={`${idx + 1}手先: ${st.name}`} />
                    </span>
                  ),
              )}
            </div>
          </header>
          {!over && view.online && view.player.status === "overflow" && (
            <p className="lane-status">容量オーバー！相手の結果を待っています…</p>
          )}
        </section>

        {view.online && view.other && view.opponent && (
          <section className="lane cpu-lane">
            <canvas ref={otherCanvasRef} className="field" />
            <header className="lane-hud">
              <span className="lane-name">
                {view.opponent.name}
                {view.opponent.crown && (
                  <b className="crown-tag">
                    👑{view.opponent.crown > 1 ? `×${view.opponent.crown}` : ""}
                  </b>
                )}
              </span>
              <span className="lane-metric">{view.other.score} 点</span>
            </header>
            {!over && view.other.status === "overflow" && (
              <p className="lane-status">{view.opponent.name} が容量オーバー！</p>
            )}
          </section>
        )}
      </div>

      <div className="corner">
        <button
          className="round quit"
          aria-label="対戦をやめる"
          title="やめる"
          onClick={() => {
            if (over || !view.online || confirm("対戦をやめますか？ 相手の勝ちになります")) onExit();
          }}
        >
          <ExitIcon />
        </button>
        {soundButton}
      </div>

      <div className="split-banner" role="status">
        {!view.connected ? (
          <span className="mode-chip">再接続しています…</span>
        ) : (
          <>
            <span className="mode-chip">いとけんゲーム</span>
            {goalSticker && <span className="stage-chip">最大：{goalSticker.name}</span>}
          </>
        )}
      </div>

      {/* 下部：進化順バー（小 → 大 がひと目で分かるサイズ＆矢印表示） */}
      <footer ref={evoBarRef} className="evo-bar" aria-label="進化の順番（小から大）">
        <span className="evo-edge">小</span>
        {stickers.slice(0, view.levelCount).map((s, i) => {
          const t = view.levelCount > 1 ? i / (view.levelCount - 1) : 1;
          const sizePx = Math.round(20 + t * 20);
          return (
            <span key={s.name} className="evo-step">
              {i > 0 && <span className="evo-arrow" aria-hidden="true">›</span>}
              <span
                className={`evo-item ${i === view.maxLevel ? "goal" : ""}`}
                style={{ width: sizePx, height: sizePx }}
                title={`${i + 1}. ${s.name}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={s.src} alt={s.name} />
              </span>
            </span>
          );
        })}
        <span className="evo-edge goal">大</span>
      </footer>

      {view.intro && !over && (
        <div className="intro">
          {view.online && view.opponent ? (
            <p className="versus">
              {game.me.name} <small>VS</small> {view.opponent.name}
            </p>
          ) : (
            <p className="versus">いとけんゲーム</p>
          )}
          <p>同じステッカーを合体させよう！</p>
        </div>
      )}

      {view.result && <ItokenResultPanel game={game} view={view} onExit={onExit} />}
    </main>
  );
}

function ItokenResultPanel({
  game,
  view,
  onExit,
}: {
  game: ItokenGameEngine;
  view: ItokenGameView;
  onExit: () => void;
}) {
  const { outcome, detail } = view.result!;
  const heading = {
    win: "勝ち！",
    lose: "負け…",
    draw: "引き分け",
    done: "終了！",
    aborted: "通信エラー",
  }[outcome];
  const canRematch = game.canRematch();
  return (
    <section className={`result ${outcome === "draw" ? "done" : outcome}`}>
      <div className="result-text">
        <h2>{heading}</h2>
        <p>{detail}</p>
        {view.online && view.other && view.opponent ? (
          <p>
            あなた {view.player.score} 点 / {view.opponent.name} {view.other.score} 点
          </p>
        ) : (
          <>
            <p>
              スコア {view.player.score} 点（自己ベスト {view.bestScore} 点）
            </p>
            {view.isNewBest && <p className="cpu-victory-badge">👑 自己ベスト更新！</p>}
          </>
        )}
        {view.reward > 0 && (
          <p className="reward">
            <span className="coins">
              <i />+{view.reward}
            </span>
          </p>
        )}
        {view.online && view.rematch.peer && !view.rematch.mine && <p>相手が再戦を希望しています</p>}
      </div>
      <div className="result-actions">
        {canRematch && (
          <button className="big" onClick={() => game.rematch()} disabled={view.rematch.mine}>
            {view.rematch.mine ? "相手を待っています…" : "もう一度"}
          </button>
        )}
        <button className="plain" onClick={onExit}>
          タイトルに戻る
        </button>
      </div>
    </section>
  );
}
