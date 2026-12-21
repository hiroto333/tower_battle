"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { stickers } from "@/lib/assets";
import { RACE_GOAL_HEIGHT, type CpuBattleEngine, type CpuBattleView } from "@/lib/cpu-battle";
import { radiusOf } from "@/lib/physics";
import { fitCanvas, loadImages, Renderer } from "@/lib/render";
import { playTrack } from "@/lib/sound";
import { useDesktop } from "@/lib/useDesktop";
import { useWallet } from "@/lib/wallet";
import { ExitIcon, RotateIcon } from "./icons";

const INSET = {
  mobile: { top: 90, bottom: 130 },
  desktop: { top: 76, bottom: 110 },
};

type Props = {
  battle: CpuBattleEngine;
  onExit: () => void;
  soundButton: ReactNode;
};

export default function CpuBattle({ battle, onExit, soundButton }: Props) {
  const playerCanvasRef = useRef<HTMLCanvasElement>(null);
  const cpuCanvasRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<CpuBattleView>(() => battle.view());
  const desktop = useDesktop();
  const desktopRef = useRef(desktop);
  useEffect(() => {
    desktopRef.current = desktop;
  }, [desktop]);

  useEffect(() => {
    const pCanvas = playerCanvasRef.current!;
    const cCanvas = cpuCanvasRef.current!;
    const pCtx = pCanvas.getContext("2d")!;
    const cCtx = cCanvas.getContext("2d")!;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let pRenderer: Renderer | null = null;
    let cRenderer: Renderer | null = null;
    let last = performance.now();
    let wonAt: number | null = null;
    let shown = "";

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      battle.update(now);
      const next = battle.view();
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const inset = desktopRef.current ? INSET.desktop : INSET.mobile;
      wonAt = next.result?.outcome === "win" ? (wonAt ?? now) : null;
      const confetti = wonAt !== null && !calm ? (now - wonAt) / 1000 : undefined;

      const pSize = fitCanvas(pCanvas, pCtx);
      const pSticker = battle.playerSticker();
      pRenderer!.draw(
        {
          tower: battle.player.tower,
          aim:
            battle.player.phase === "aim"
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

      const cSize = fitCanvas(cCanvas, cCtx);
      const cSticker = battle.cpuSticker();
      cRenderer!.draw(
        {
          tower: battle.cpu.tower,
          aim:
            battle.cpu.phase === "aim"
              ? { sticker: cSticker, pose: [battle.cpu.aimX, battle.cpu.spawnY, battle.cpu.aimAngle] }
              : undefined,
          reach: Math.max(
            battle.cpu.spawnY + radiusOf(stickers[cSticker]),
            next.goalY ? next.goalY + 1 : 0,
          ),
          inset,
          goalY: next.goalY,
        },
        cSize.width,
        cSize.height,
        dt,
      );

      const key = JSON.stringify(next);
      if (key !== shown) {
        shown = key;
        setView(next);
      }
    };

    let active = true;
    loadImages(stickers).then((images) => {
      if (!active) return;
      pRenderer = new Renderer(pCtx, stickers, images);
      cRenderer = new Renderer(cCtx, stickers, images);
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
  const oppName = view.opponent.name;

  return (
    <main className={`battle split-battle ${desktop ? "desktop" : "mobile"}`}>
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
          {!over && view.player.phase === "wait" && (
            <p className="lane-status">{oppName} の結果を待っています…</p>
          )}
          {!over && (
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

        <section className="lane cpu-lane">
          <canvas ref={cpuCanvasRef} className="field" />
          <header className="lane-hud">
            <span className="lane-name">
              {oppName}
              {view.opponent.crown && (
                <b className="crown-tag">
                  👑{view.opponent.crown > 1 ? `×${view.opponent.crown}` : ""}
                </b>
              )}
            </span>
            <span className="lane-metric">
              {isRace
                ? `${view.cpu.height.toFixed(1)} / ${RACE_GOAL_HEIGHT}m`
                : `${view.cpu.count} 個・${view.cpu.height.toFixed(1)}m`}
            </span>
          </header>
          {!over && view.cpu.phase === "wait" && <p className="lane-status">{oppName} クリア済み</p>}
        </section>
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
            <span className="stage-chip">地形：{view.stageLabel}</span>
            {isRace ? (
              <span className="mode-chip">急がば回れ {view.elapsed.toFixed(1)}s</span>
            ) : (
              <span className="mode-chip">耐久 {battle.player.turn + 1} 手目</span>
            )}
          </>
        )}
      </div>

      {view.intro && !over && (
        <div className="intro">
          <p className="versus">
            {view.online
              ? `${battle.me.name} VS ${oppName}`
              : isRace
                ? `急がば回れ（目標 ${RACE_GOAL_HEIGHT}m）`
                : "耐久モード"}
          </p>
          <p>地形：{view.stageLabel}</p>
        </div>
      )}

      {view.result && <CpuResultPanel battle={battle} view={view} onExit={onExit} />}
    </main>
  );
}

function CpuResultPanel({
  battle,
  view,
  onExit,
}: {
  battle: CpuBattleEngine;
  view: CpuBattleView;
  onExit: () => void;
}) {
  const wallet = useWallet();
  const { outcome, detail } = view.result!;
  const heading = { win: "勝ち！", lose: "負け…", draw: "引き分け", aborted: "通信エラー" }[outcome];
  const canRematch = battle.canRematch();
  return (
    <section className={`result ${outcome === "draw" ? "done" : outcome}`}>
      <div className="result-text">
        <h2>{heading}</h2>
        <p>{detail}</p>
        <p>
          あなた {view.player.height.toFixed(1)} m / {view.opponent.name} {view.cpu.height.toFixed(1)} m（地形：
          {view.stageLabel}）
        </p>
        {!view.online && outcome === "win" && (
          <p className="cpu-victory-badge">
            👑 CPU撃破！{wallet.cpuWins > 1 ? `（通算 ${wallet.cpuWins} 勝）` : "王冠バッジ獲得！"}
          </p>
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
          <button className="big" onClick={() => battle.rematch()} disabled={view.rematch.mine}>
            {view.rematch.mine ? "相手を待っています…" : "もう一度（別の地形）"}
          </button>
        )}
        <button className="plain" onClick={onExit}>
          タイトルに戻る
        </button>
      </div>
    </section>
  );
}
