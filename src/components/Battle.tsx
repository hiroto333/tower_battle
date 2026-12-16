"use client";

import { useEffect, useRef, useState } from "react";
import { stickers } from "@/lib/assets";
import type { Match, View } from "@/lib/match";
import { Renderer } from "@/lib/render";
import { playTrack } from "@/lib/sound";

async function loadImages() {
  const images = stickers.map((s) => {
    const img = new Image();
    img.src = s.src;
    return img;
  });
  await Promise.all(images.map((img) => img.decode()));
  return images;
}

const REASON = {
  fell: { win: "相手のターンで落ちました", lose: "あなたのターンで落ちました" },
  left: { win: "相手が退出しました", lose: "" },
  connection: { win: "相手の接続が切れました", lose: "接続が切れていたため負けになりました" },
};

export default function Battle({ match, onExit }: { match: Match; onExit: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<View>(() => match.view());
  const [error, setError] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    let frame = 0;
    let renderer: Renderer | null = null;
    let last = performance.now();
    let shown = "";

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      match.update(now);
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const { clientWidth: w, clientHeight: h } = canvas;
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      renderer!.draw(match, w, h, Math.min(0.1, (now - last) / 1000));
      last = now;
      const next = match.view();
      const key = JSON.stringify(next);
      if (key !== shown) {
        shown = key;
        setView(next);
      }
    };
    let active = true;
    loadImages().then(
      (images) => {
        if (!active) return;
        renderer = new Renderer(ctx, stickers, images);
        frame = requestAnimationFrame(loop);
      },
      () => active && setError(true),
    );

    let dragging = false;
    const move = (e: PointerEvent) => {
      if (renderer) match.moveTo(renderer.toWorldX(e.clientX - canvas.getBoundingClientRect().left));
    };
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      move(e);
    };
    const drag = (e: PointerEvent) => {
      if (e.isPrimary && (dragging || e.pointerType === "mouse")) move(e);
    };
    const up = (e: PointerEvent) => {
      if (!dragging || !e.isPrimary) return;
      dragging = false;
      match.drop();
    };
    const cancel = () => (dragging = false);
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
      if (e.key === "ArrowLeft") match.moveTo(match.aimX - 0.2);
      else if (e.key === "ArrowRight") match.moveTo(match.aimX + 0.2);
      else if ((e.key === "ArrowUp" || e.key === "r") && !e.repeat) match.rotate();
      else if ((e.key === " " || e.key === "Enter") && !e.repeat) match.drop();
      else return;
      e.preventDefault();
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", drag);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", cancel);
    addEventListener("keydown", key);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", drag);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", cancel);
      removeEventListener("keydown", key);
    };
  }, [match]);

  const over = view.result !== null;
  useEffect(() => playTrack(over ? "result" : "battle"), [over]);

  const solo = !match.peer;
  const peerName = match.peer?.name ?? "";
  const { result } = view;
  const title =
    result && { win: "勝ち！", lose: "負け…", done: "崩れた！", aborted: "通信エラー" }[result.outcome];
  const detail =
    result?.outcome === "win" || result?.outcome === "lose"
      ? REASON[result.reason][result.outcome]
      : result?.outcome === "aborted"
        ? "サーバーとの接続が切れました"
        : "";

  return (
    <main className="battle" data-phase={view.phase} data-mine={view.mine} data-turn={view.turn}>
      <canvas ref={canvasRef} className="field" />

      <header className="hud">
        {solo ? (
          <p className="player me active">ひとり練習</p>
        ) : (
          <>
            <p className={`player me ${view.mine && !over ? "active" : ""}`}>{match.me.name}</p>
            <p className={`player peer ${!view.mine && !over ? "active" : ""}`}>{peerName}</p>
          </>
        )}
        <p className="stats">
          <b>{view.height.toFixed(1)}</b> m<span>{view.count} 個</span>
        </p>
      </header>

      {!over && (
        <p className="status" role="status">
          {error
            ? "ステッカーを読み込めませんでした。ページを再読み込みしてください"
            : !view.online
              ? "再接続しています…"
              : view.phase === "fall"
                ? `${view.sticker}、落下中`
                : view.mine
                  ? `${view.sticker}をドラッグして、離すと落とす`
                  : `${peerName}さんが${view.sticker}を構えています`}
          {view.phase === "aim" && !view.intro && (
            <b className={view.seconds <= 10 ? "hurry" : ""}>{view.seconds}</b>
          )}
        </p>
      )}

      {!over && view.mine && view.phase === "aim" && (
        <button className="rotate" onClick={() => match.rotate()} aria-label="45度回転する">
          <svg viewBox="0 0 48 48" aria-hidden="true">
            <path d="M39 24a15 15 0 1 1-5-11.2M35 4v10H25" />
          </svg>
          回転
        </button>
      )}

      {view.intro && !over && (
        <div className="intro">
          <p>{solo ? "練習スタート" : view.mine ? "あなたが先攻" : "あなたは後攻"}</p>
        </div>
      )}

      {result && (
        <section className={`result ${result.outcome}`}>
          <h2>{title}</h2>
          <p>{detail}</p>
          <p className="record">
            高さ {view.height.toFixed(1)} m、{view.count} 個
          </p>
          {(solo || (result.reason === "fell" && !match.peerLeft())) && (
            <button className="primary" onClick={() => match.requestRematch()} disabled={view.rematch.mine}>
              {view.rematch.mine ? "相手を待っています…" : "もう一度"}
            </button>
          )}
          {!solo && view.rematch.peer && !view.rematch.mine && <p>相手が再戦を希望しています</p>}
          <button onClick={onExit}>タイトルに戻る</button>
        </section>
      )}

      {!over && (
        <button
          className="quit"
          onClick={() => {
            if (solo || confirm("対戦をやめますか？ 相手の勝ちになります")) onExit();
          }}
        >
          やめる
        </button>
      )}
    </main>
  );
}
