"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { stickers } from "@/lib/assets";
import { RACE_GOAL_HEIGHT } from "@/lib/cpu-battle";
import type { MultiSplitBattleEngine, MultiSplitView } from "@/lib/multi-split-battle";
import { radiusOf } from "@/lib/physics";
import { fitCanvas, loadImages, Renderer } from "@/lib/render";
import { playTrack } from "@/lib/sound";
import { useDesktop } from "@/lib/useDesktop";
import { ExitIcon, RotateIcon } from "./icons";

const PLAYER_INSET = {
  mobile: { top: 90, bottom: 130 },
  desktop: { top: 76, bottom: 110 },
};
const MINI_INSET = { top: 34, bottom: 18 };

type Props = {
  battle: MultiSplitBattleEngine;
  onExit: () => void;
  soundButton: ReactNode;
};

function gridColumns(otherCount: number): number {
  if (otherCount <= 1) return 1;
  if (otherCount <= 4) return 2;
  if (otherCount <= 9) return 3;
  return 4;
}

export default function MultiSplitBattle({ battle, onExit, soundButton }: Props) {
  const playerCanvasRef = useRef<HTMLCanvasElement>(null);
  const miniCanvasRefs = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const [view, setView] = useState<MultiSplitView>(() => battle.view());
  const desktop = useDesktop();
  const desktopRef = useRef(desktop);
  useEffect(() => {
    desktopRef.current = desktop;
  }, [desktop]);

  useEffect(() => {
    const pCanvas = playerCanvasRef.current!;
    const pCtx = pCanvas.getContext("2d")!;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let pRenderer: Renderer | null = null;
    const miniRenderers = new Map<string, Renderer>();
    let loadedImages: HTMLImageElement[] | null = null;
    let last = performance.now();
    let wonAt: number | null = null;
    let shown = "";

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      battle.update(now);
      const next = battle.view();
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const inset = desktopRef.current ? PLAYER_INSET.desktop : PLAYER_INSET.mobile;
      wonAt = next.result?.outcome === "win" ? (wonAt ?? now) : null;
      const confetti = wonAt !== null && !calm ? (now - wonAt) / 1000 : undefined;

      const pSize = fitCanvas(pCanvas, pCtx);
      const pSticker = battle.playerSticker();
      pRenderer!.draw(
        {
          tower: battle.player.tower,
          aim:
            !next.player.eliminated && battle.player.phase === "aim"
              ? { sticker: pSticker, pose: [battle.player.aimX, battle.player.spawnY, battle.player.aimAngle] }
              : undefined,
          reach: Math.max(
            battle.player.spawnY + radiusOf(stickers[pSticker]),
            next.goalY ? next.goalY + 1 : 0,
          ),
          inset,
          goalY: next.goalY,
          confetti,
        },
        pSize.width,
        pSize.height,
        dt,
      );

      if (loadedImages) {
        for (const lane of battle.others) {
          const canvas = miniCanvasRefs.current.get(lane.member.id);
          if (!canvas) continue;
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          let r = miniRenderers.get(lane.member.id);
          if (!r) {
            r = new Renderer(ctx, stickers, loadedImages);
            miniRenderers.set(lane.member.id, r);
          }
          const size = fitCanvas(canvas, ctx);
          const s = battle.stickerFor(lane);
          r.draw(
            {
              tower: lane.tower,
              aim:
                !lane.eliminated && !lane.left && lane.phase === "aim"
                  ? { sticker: s, pose: [lane.aimX, lane.spawnY, lane.aimAngle] }
                  : undefined,
              reach: Math.max(lane.spawnY + radiusOf(stickers[s]), next.goalY ? next.goalY + 1 : 0),
              inset: MINI_INSET,
              goalY: next.goalY,
            },
            size.width,
            size.height,
            dt,
          );
        }
      }

      const key = JSON.stringify(next);
      if (key !== shown) {
        shown = key;
        setView(next);
      }
    };

    let active = true;
    loadImages(stickers).then((images) => {
      if (!active) return;
      loadedImages = images;
      pRenderer = new Renderer(pCtx, stickers, images);
      frame = requestAnimationFrame(loop);
    });

    let dragging = false;
    const move = (e: PointerEvent) => {
      if (pRenderer) battle.moveTo(pRenderer.toWorldX(e.clientX - pCanvas.getBoundingClientRect().left));
    };
    const down = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      if (e.button === 2) return battle.rotate();
      if (e.button !== 0) return;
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
      battle.drop();
    };
    const cancel = () => {
      dragging = false;
    };
    const menu = (e: Event) => e.preventDefault();
    let wheeledAt = 0;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (Math.abs(e.deltaY) < 4 || e.timeStamp - wheeledAt < 200) return;
      wheeledAt = e.timeStamp;
      battle.rotate(e.deltaY > 0 ? 1 : -1);
    };
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
      if (e.key === "ArrowLeft") battle.moveTo(battle.player.aimX - 0.2);
      else if (e.key === "ArrowRight") battle.moveTo(battle.player.aimX + 0.2);
      else if ((e.key === "ArrowUp" || e.key.toLowerCase() === "r") && !e.metaKey && !e.ctrlKey) {
        if (!e.repeat) battle.rotate();
      } else if (e.key === "ArrowDown") {
        if (!e.repeat) battle.rotate(-1);
      } else if (e.key === " " || e.key === "Enter") {
        if (!e.repeat) battle.drop();
      } else return;
      e.preventDefault();
    };

    pCanvas.addEventListener("pointerdown", down);
    pCanvas.addEventListener("pointermove", drag);
    pCanvas.addEventListener("pointerup", up);
    pCanvas.addEventListener("pointercancel", cancel);
    pCanvas.addEventListener("contextmenu", menu);
    pCanvas.addEventListener("wheel", wheel, { passive: false });
    addEventListener("keydown", key);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      pCanvas.removeEventListener("pointerdown", down);
      pCanvas.removeEventListener("pointermove", drag);
      pCanvas.removeEventListener("pointerup", up);
      pCanvas.removeEventListener("pointercancel", cancel);
      pCanvas.removeEventListener("contextmenu", menu);
      pCanvas.removeEventListener("wheel", wheel);
      removeEventListener("keydown", key);
    };
  }, [battle]);

  const over = view.result !== null;
  useEffect(() => playTrack(over ? "result" : "battle"), [over]);

  const isRace = view.mode === "race";
  const cols = gridColumns(view.others.length);

  return (
    <main className={`battle split-battle multi-split ${desktop ? "desktop" : "mobile"}`}>
      <div className="split-grid">
        <section className="lane player-lane">
          <canvas
            ref={playerCanvasRef}
            className={`field ${view.player.canAct ? "can-act" : ""}`}
          />
          <header className="lane-hud">
            <span className="lane-name">
              {battle.me.name}
              {battle.me.crown && (
                <b className="crown-tag">👑{battle.me.crown > 1 ? `×${battle.me.crown}` : ""}</b>
              )}
            </span>
            <span className="lane-metric">
              {isRace
                ? `${view.player.height.toFixed(1)} / ${RACE_GOAL_HEIGHT}m`
                : `${view.player.count} 個・${view.player.height.toFixed(1)}m`}
            </span>
          </header>
          {!over && view.player.eliminated && <p className="lane-status">脱落しました（観戦中）</p>}
          {!over && !view.player.eliminated && view.player.phase === "wait" && (
            <p className="lane-status">他のメンバーの結果を待っています…</p>
          )}
          {!over && !view.player.eliminated && (
            <div className="lane-rotate">
              <button
                className="rotate"
                disabled={!view.player.canAct}
                onPointerDown={(e) => e.button === 0 && battle.rotate()}
                onClick={(e) => e.detail === 0 && battle.rotate()}
              >
                回転
                <RotateIcon />
              </button>
            </div>
          )}
        </section>

        <section className="lane multi-others" style={{ ["--cols" as string]: cols }}>
          {view.others.map((o) => (
            <div
              key={o.member.id}
              className={`mini-lane ${o.eliminated || o.left ? "out" : ""}`}
            >
              <canvas
                ref={(el) => {
                  if (el) miniCanvasRefs.current.set(o.member.id, el);
                  else miniCanvasRefs.current.delete(o.member.id);
                }}
                className="field"
              />
              <header className="mini-hud">
                <span className="mini-name">
                  {o.member.name}
                  {o.member.crown ? " 👑" : ""}
                </span>
                <span className="mini-metric">
                  {isRace ? `${o.height.toFixed(1)}m` : `${o.count}個`}
                </span>
              </header>
              {o.left ? (
                <p className="mini-status">退出</p>
              ) : o.eliminated ? (
                <p className="mini-status">脱落</p>
              ) : !over && o.phase === "wait" ? (
                <p className="mini-status ok">クリア</p>
              ) : null}
            </div>
          ))}
        </section>
      </div>

      <div className="corner">
        <button
          className="round quit"
          aria-label="対戦をやめる"
          title="やめる"
          onClick={() => {
            if (over || confirm("対戦から抜けますか？")) onExit();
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
            <span className="stage-chip">地形：{view.stageLabel}</span>
            {isRace ? (
              <span className="mode-chip">乱戦・急がば回れ {view.elapsed.toFixed(1)}s</span>
            ) : (
              <span className="mode-chip">
                乱戦・耐久 {battle.player.turn + 1}手目（残 {view.aliveCount}/{view.totalCount}人）
              </span>
            )}
          </>
        )}
      </div>

      {view.intro && !over && (
        <div className="intro">
          <p className="versus">
            みんなで乱戦（{battle.players.length} 人）
            <br />
            {isRace ? `急がば回れ（目標 ${RACE_GOAL_HEIGHT}m）` : "耐久モード"}
          </p>
          <p>地形：{view.stageLabel}</p>
        </div>
      )}

      {view.result && <MultiSplitResultPanel battle={battle} view={view} onExit={onExit} />}
    </main>
  );
}

function MultiSplitResultPanel({
  battle,
  view,
  onExit,
}: {
  battle: MultiSplitBattleEngine;
  view: MultiSplitView;
  onExit: () => void;
}) {
  const { outcome, detail } = view.result!;
  const heading = { win: "優勝！", lose: "負け…", draw: "引き分け", aborted: "通信エラー" }[outcome];
  const canRematch = battle.canRematch();
  return (
    <section className={`result ${outcome === "draw" ? "done" : outcome}`}>
      <div className="result-text">
        <h2>{heading}</h2>
        <p>{detail}</p>
        <p>
          あなたの記録：{view.player.count} 個・{view.player.height.toFixed(1)} m（地形：{view.stageLabel}）
        </p>
        {view.reward > 0 && (
          <p className="reward">
            <span className="coins">
              <i />+{view.reward}
            </span>
          </p>
        )}
        {canRematch && view.rematch.ready > 0 && (
          <p>
            再戦待ち：{view.rematch.ready} / {view.rematch.total} 人
          </p>
        )}
      </div>
      <div className="result-actions">
        {canRematch && (
          <button className="big" onClick={() => battle.rematch()} disabled={view.rematch.mine}>
            {view.rematch.mine
              ? `待っています… (${view.rematch.ready}/${view.rematch.total})`
              : "もう一度（別の地形）"}
          </button>
        )}
        <button className="plain" onClick={onExit}>
          タイトルに戻る
        </button>
      </div>
    </section>
  );
}
