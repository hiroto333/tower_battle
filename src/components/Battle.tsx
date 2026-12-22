"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { stamps, stickers } from "@/lib/assets";
import type { Match, View } from "@/lib/match";
import { radiusOf } from "@/lib/physics";
import { fitCanvas, loadImages, Renderer } from "@/lib/render";
import { useBest } from "@/lib/records";
import { playTrack } from "@/lib/sound";
import { useDesktop } from "@/lib/useDesktop";
import { useWallet } from "@/lib/wallet";
import { ExitIcon, RotateIcon, StampIcon } from "./icons";

const REASON = {
  fell: { win: "相手のターンで落ちました", lose: "あなたのターンで落ちました" },
  left: { win: "相手が退出しました", lose: "" },
  connection: { win: "相手の接続が切れました", lose: "接続が切れていたため負けになりました" },
};
const INSET = {
  mobile: { top: 110, bottom: 225 },
  desktop: { top: 60, bottom: 150 },
};

type Props = { match: Match; onExit: () => void; soundButton: ReactNode };

export default function Battle({ match, onExit, soundButton }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<View>(() => match.view());
  const [error, setError] = useState(false);
  const [picking, setPicking] = useState(false);
  const desktop = useDesktop();
  const desktopRef = useRef(desktop);
  useEffect(() => {
    desktopRef.current = desktop;
  }, [desktop]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let renderer: Renderer | null = null;
    let last = performance.now();
    let wonAt: number | null = null;
    let shown = "";

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      match.update(now);
      const next = match.view();
      const { width, height } = fitCanvas(canvas, ctx);
      const sticker = match.currentSticker();
      wonAt = next.result?.outcome === "win" ? (wonAt ?? now) : null;
      renderer!.draw(
        {
          tower: match.tower,
          aim:
            next.phase === "aim"
              ? {
                  sticker,
                  pose: [match.aimX, match.spawnY, match.aimAngle],
                  scale: match.currentScale(),
                }
              : undefined,
          reach: match.spawnY + radiusOf(stickers[sticker]) * match.currentScale(),
          inset: desktopRef.current ? INSET.desktop : INSET.mobile,
          confetti: wonAt !== null && !calm ? (now - wonAt) / 1000 : undefined,
        },
        width,
        height,
        Math.min(0.1, Math.max(0, (now - last) / 1000)),
      );
      last = now;
      const key = JSON.stringify(next);
      if (key !== shown) {
        shown = key;
        setView(next);
      }
    };
    let active = true;
    loadImages(stickers).then(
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
      if (!e.isPrimary) return;
      if (e.button === 2) return match.rotate();
      if (e.button !== 0) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      move(e);
    };
    const drag = (e: PointerEvent) => {
      if (e.isPrimary && (dragging || e.pointerType === "mouse")) move(e);
    };
    const up = (e: PointerEvent) => {
      if (!dragging || !e.isPrimary || e.button !== 0) return;
      dragging = false;
      match.drop();
    };
    const cancel = () => {
      dragging = false;
    };
    const menu = (e: Event) => e.preventDefault();
    let wheeledAt = 0;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      // トラックパッドの細かい連続入力で回りすぎないようにする
      if (Math.abs(e.deltaY) < 4 || e.timeStamp - wheeledAt < 200) return;
      wheeledAt = e.timeStamp;
      match.rotate(e.deltaY > 0 ? 1 : -1);
    };
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.target instanceof HTMLButtonElement && (e.key === " " || e.key === "Enter")) return;
      if (e.key === "ArrowLeft") match.moveTo(match.aimX - 0.2);
      else if (e.key === "ArrowRight") match.moveTo(match.aimX + 0.2);
      else if ((e.key === "ArrowUp" || e.key.toLowerCase() === "r") && !e.metaKey && !e.ctrlKey) {
        if (!e.repeat) match.rotate();
      } else if (e.key === "ArrowDown") {
        if (!e.repeat) match.rotate(-1);
      } else if (e.key === " " || e.key === "Enter") {
        if (!e.repeat) match.drop();
      } else return;
      e.preventDefault();
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", drag);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", cancel);
    canvas.addEventListener("contextmenu", menu);
    canvas.addEventListener("wheel", wheel, { passive: false });
    addEventListener("keydown", key);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", drag);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", cancel);
      canvas.removeEventListener("contextmenu", menu);
      canvas.removeEventListener("wheel", wheel);
      removeEventListener("keydown", key);
    };
  }, [match]);

  const over = view.result !== null;
  useEffect(() => playTrack(over ? "result" : "battle"), [over]);

  const solo = match.isSolo();
  const offline = match.isOffline();
  const brawl = match.isBrawl();
  const peerName = match.peer?.name ?? "";
  const turnText = error
    ? "ステッカーを読み込めませんでした。再読み込みしてください"
    : !view.online
      ? "再接続しています…"
      : solo
        ? "1人で遊ぶ"
        : view.mine
          ? "あなたの番"
          : `${view.currentPlayer.name}の番`;
  const timer = view.phase === "aim" && !view.intro && (
    <span className={`timer ${view.seconds <= 10 ? "hurry" : ""}`}>{view.seconds}</span>
  );
  const canAct = !over && view.mine && view.phase === "aim";
  const rotate = (
    <button
      className="rotate"
      disabled={!canAct}
      // 片方の指で動かしながら、もう片方の指でも押せるように pointerdown で反応する
      onPointerDown={(e) => e.button === 0 && match.rotate()}
      onClick={(e) => e.detail === 0 && match.rotate()}
    >
      回転
      <RotateIcon />
    </button>
  );
  const stampButton = !offline && stamps.length > 0 && (
    <button
      className="round stamp-button"
      aria-label="スタンプを送る"
      title="スタンプ"
      aria-expanded={picking}
      onClick={() => setPicking(!picking)}
    >
      <StampIcon />
    </button>
  );
  const quit = (
    <button
      className="round quit"
      aria-label="対戦をやめる"
      title="やめる"
      onClick={() => {
        const message = brawl ? "対戦から抜けますか？" : "対戦をやめますか？ 相手の勝ちになります";
        if (over || offline || confirm(message)) onExit();
      }}
    >
      <ExitIcon />
    </button>
  );

  return (
    <main
      className={`battle ${desktop ? "desktop" : "mobile"}`}
      data-phase={view.phase}
      data-mine={view.mine}
      data-turn={view.turn}
    >
      <canvas ref={canvasRef} className={`field ${canAct ? "can-act" : ""}`} />

      {desktop ? (
        <>
          <aside className="side left">
            {!solo && (
              <ul className={`players ${brawl ? "brawl" : ""}`}>
                {brawl ? (
                  view.players.map((p, i) => (
                    <li
                      key={p.id}
                      className={`${p.current && !over ? "active" : ""} ${!p.active ? "left" : ""}`}
                    >
                      <span className="player-order">{i + 1}</span>
                      <span className="player-name">
                        {p.name}
                        {p.crown && (
                          <b className="crown-tag" title={`CPU撃破 ${p.crown} 回`}>
                            👑{p.crown > 1 ? `×${p.crown}` : ""}
                          </b>
                        )}
                      </span>
                      {p.me && <b className="player-tag">あなた</b>}
                      {!over && p.next && p.active && <b className="player-tag next">つぎ</b>}
                      {!p.active && <b className="player-tag">退出</b>}
                    </li>
                  ))
                ) : (
                  <>
                    <li className={view.mine && !over ? "active" : ""}>
                      <small>あなた</small>
                      {match.me.name}
                      {match.me.crown && (
                        <b className="crown-tag" title={`CPU撃破 ${match.me.crown} 回`}>
                          👑{match.me.crown > 1 ? `×${match.me.crown}` : ""}
                        </b>
                      )}
                    </li>
                    <li className={!view.mine && !over ? "active" : ""}>
                      <small>相手</small>
                      {peerName}
                      {match.peer?.crown && (
                        <b className="crown-tag" title={`CPU撃破 ${match.peer.crown} 回`}>
                          👑{match.peer.crown > 1 ? `×${match.peer.crown}` : ""}
                        </b>
                      )}
                    </li>
                  </>
                )}
              </ul>
            )}
            <p className="stats">
              <span>
                <b>{view.count}</b> 個
              </span>
              <span>
                <b>{view.height.toFixed(1)}</b> m
              </span>
            </p>
            {view.chaosLabels.length > 0 && (
              <div className="chaos-chips">
                {view.chaosLabels.map((label) => (
                  <span key={label} className="chaos-chip">
                    {label}
                  </span>
                ))}
              </div>
            )}
          </aside>
          {!over && (
            <p className="turn" role="status">
              {turnText}
              {timer}
              <small>{view.sticker}</small>
            </p>
          )}
          {!over && (
            <aside className="side right">
              {rotate}
              <dl className="keys">
                <dt>動かす</dt>
                <dd>マウス / ← →</dd>
                <dt>落とす</dt>
                <dd>クリック / スペース</dd>
                <dt>回す</dt>
                <dd>右クリック / ホイール / R</dd>
              </dl>
            </aside>
          )}
          <div className="corner">
            {quit}
            {soundButton}
            {stampButton}
          </div>
        </>
      ) : (
        <>
          <p className="stats">
            <span>{view.sticker}</span>
            <b>{view.count}</b>
          </p>
          {!over && (
            <p className="turn" role="status">
              {turnText}
              {timer}
              {brawl && view.nextPlayer && (
                <small className="next-up">
                  つぎ：{view.nextPlayer.id === match.me.id ? "あなた" : view.nextPlayer.name}
                </small>
              )}
            </p>
          )}
          {!over && (
            <div className="controls">
              {quit}
              {stampButton}
              {soundButton}
              {rotate}
            </div>
          )}
        </>
      )}

      {view.intro && !over && (
        <div className="intro">
          {brawl ? (
            <>
              <p className="versus">みんなで乱戦（{match.players.length} 人）</p>
              <p>{view.mine ? "あなたが 1 番手！" : `あなたは ${view.myOrder} 番手`}</p>
            </>
          ) : (
            <>
              {!solo && (
                <p className="versus">
                  {match.me.crown ? "👑 " : ""}
                  {match.me.name} <small>VS</small> {match.peer?.crown ? "👑 " : ""}
                  {peerName}
                </p>
              )}
              <p>{solo ? "スタート" : view.mine ? "あなたが先攻" : "あなたは後攻"}</p>
            </>
          )}
        </div>
      )}

      {view.result && (
        <ResultPanel match={match} view={view} onExit={onExit} stampButton={!desktop && stampButton} />
      )}

      <Reactions stamps={view.stamps} />
      {picking && (
        <StampPicker
          onPick={(name) => {
            match.sendStamp(name);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </main>
  );
}

function Reactions({ stamps: shown }: { stamps: View["stamps"] }) {
  return (["mine", "peer"] as const).map((who) => {
    const reaction = shown[who];
    const stamp = stamps.find((s) => s.name === reaction?.name);
    if (!reaction || !stamp) return null;
    return (
      <div key={`${who}-${reaction.at}`} className={`reaction ${who}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={stamp.src}
          alt={`${who === "mine" ? "あなた" : (reaction.sender ?? "相手")}のスタンプ「${stamp.name}」`}
        />
        {reaction.sender && <span className="reaction-sender">{reaction.sender}</span>}
      </div>
    );
  });
}

function StampPicker({ onPick, onClose }: { onPick: (name: string) => void; onClose: () => void }) {
  const wallet = useWallet();
  const owned = stamps.filter((s) => wallet.stamps[s.name]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <section className="picker" aria-label="送るスタンプを選ぶ">
      {owned.length ? (
        <div className="picker-grid">
          {owned.map((s) => (
            <button key={s.name} onClick={() => onPick(s.name)} aria-label={s.name} title={s.name}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.src} alt="" />
            </button>
          ))}
        </div>
      ) : (
        <p>まだスタンプを持っていません。タイトルの「スタンプガチャ」で手に入ります。</p>
      )}
      <button className="plain" onClick={onClose}>
        とじる
      </button>
    </section>
  );
}

type ResultProps = { match: Match; view: View; onExit: () => void; stampButton: ReactNode };

function ResultPanel({ match, view, onExit, stampButton }: ResultProps) {
  const { outcome, reason, loser } = view.result!;
  const solo = match.isSolo();
  const brawl = match.isBrawl();
  const best = useBest();
  // 終わった時点で記録は保存済みなので、自己ベストと同じなら今回が最高
  const topRecord = solo && best !== null && best.count === view.count && best.height === view.height;
  const heading = { win: "勝ち！", lose: "負け…", done: "崩れた！", aborted: "通信エラー" }[outcome];
  const detail =
    outcome === "win" && reason === "fell" && brawl && loser
      ? `${loser}のターンで落ちました`
      : outcome === "win" && brawl && reason === "left"
        ? "他のメンバーが退出しました"
        : outcome === "win" && brawl && reason === "connection"
          ? "他のメンバーの接続が切れました"
          : outcome === "win" || outcome === "lose"
            ? REASON[reason][outcome]
            : outcome === "aborted"
              ? "サーバーとの接続が切れました"
              : "";
  const canRematch = match.canRematch();
  return (
    <section className={`result ${outcome}`}>
      <div className="result-text">
        <h2>{heading}</h2>
        {detail && <p>{detail}</p>}
        <p>
          {view.count} 個、{view.height.toFixed(1)} m
        </p>
        {topRecord ? (
          <p className="best-mark">自己ベスト！</p>
        ) : (
          solo &&
          best && (
            <p className="best-line">
              自己ベスト {best.count} 個、{best.height.toFixed(1)} m
            </p>
          )
        )}
        {view.reward > 0 && (
          <p className="reward">
            <span className="coins">
              <i />+{view.reward}
            </span>
          </p>
        )}
        {solo && view.reward === 0 && <p className="solo-coins">積んだ数だけコインがもらえます</p>}
        {!solo && !brawl && view.rematch.peer && !view.rematch.mine && <p>相手が再戦を希望しています</p>}
        {brawl && canRematch && view.rematch.ready > 0 && (
          <p>
            再戦待ち：{view.rematch.ready} / {view.rematch.total} 人
          </p>
        )}
      </div>
      <div className="result-actions">
        {stampButton}
        {canRematch && (
          <button className="big" onClick={() => match.requestRematch()} disabled={view.rematch.mine}>
            {view.rematch.mine
              ? brawl
                ? `待っています… (${view.rematch.ready}/${view.rematch.total})`
                : "相手を待っています…"
              : "もう一度"}
          </button>
        )}
        <button className="plain" onClick={onExit}>
          タイトルに戻る
        </button>
      </div>
    </section>
  );
}
