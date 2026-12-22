"use client";

import { useEffect, useMemo, useRef } from "react";
import { stickers } from "@/lib/assets";
import {
  fighterRadius,
  fighterStats,
  KESHI_STAGES,
  keshipinScaleFor,
  type KeshiFighter,
} from "@/lib/keshipin";
import { fitCanvas, loadImages } from "@/lib/render";
import { hasSticker, useWallet } from "@/lib/wallet";

export default function KeshipinLobby({
  activeFighter,
  onSelectSingle,
  onOpenFusion,
  onOpenGacha,
  onStartCpu,
  onStartFriend,
  onBack,
}: {
  activeFighter: KeshiFighter;
  onSelectSingle: (idx: number) => void;
  onOpenFusion: () => void;
  onOpenGacha: () => void;
  onStartCpu: () => void;
  onStartFriend: () => void;
  onBack: () => void;
}) {
  const wallet = useWallet();
  const previewRef = useRef<HTMLCanvasElement | null>(null);

  const isFused = activeFighter.length > 1;
  const leadSticker = stickers[activeFighter[0]?.sticker ?? 0];
  const stats = useMemo(() => fighterStats(activeFighter, stickers), [activeFighter]);
  const reachScore = useMemo(() => {
    const r = fighterRadius(activeFighter, stickers);
    return Math.max(1, Math.min(5, Math.round(1 + ((r - 0.9) / 2.6) * 4)));
  }, [activeFighter]);
  const unlockedCount = useMemo(
    () => stickers.filter((s) => hasSticker(wallet, s.name)).length,
    [wallet],
  );

  // 現在のファイター（単体／合体すべて）をライブ台座プレビュー描画
  useEffect(() => {
    let alive = true;
    let raf = 0;

    void loadImages(stickers).then((images) => {
      if (!alive) return;
      let t0 = performance.now();

      const render = (now: number) => {
        if (!alive) return;
        const elapsed = (now - t0) / 1000;
        const canvas = previewRef.current;
        const ctx = canvas?.getContext("2d");
        if (canvas && ctx) {
          const { width, height } = fitCanvas(canvas, ctx);
          const cx = width / 2;
          const cy = height / 2 + 2;

          ctx.clearRect(0, 0, width, height);

          // 木製ミニ台座
          const padR = Math.min(width, height) * 0.42;
          ctx.save();
          ctx.fillStyle = "rgba(15, 23, 42, 0.25)";
          ctx.beginPath();
          ctx.ellipse(cx, cy + padR * 0.62, padR * 0.88, padR * 0.26, 0, 0, Math.PI * 2);
          ctx.fill();

          const wood = ctx.createRadialGradient(cx - padR * 0.2, cy - padR * 0.2, 4, cx, cy, padR);
          wood.addColorStop(0, "#fae1b8");
          wood.addColorStop(0.75, "#e5b472");
          wood.addColorStop(1, "#b77938");
          ctx.fillStyle = wood;
          ctx.beginPath();
          ctx.arc(cx, cy, padR * 0.86, 0, Math.PI * 2);
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
          ctx.stroke();
          ctx.restore();

          // ファイター全体が気持ちよく収まるスケールを算出
          const boundR = Math.max(1.1, fighterRadius(activeFighter, stickers));
          const worldScale = (Math.min(width, height) * 0.37) / boundR;
          const hoverY = Math.sin(elapsed * 2.4) * 2.5;
          const sway = Math.sin(elapsed * 1.4) * 0.08;

          ctx.save();
          ctx.translate(cx, cy + hoverY);
          ctx.rotate(sway);
          ctx.shadowColor = "rgba(15, 23, 42, 0.35)";
          ctx.shadowBlur = 10;
          ctx.shadowOffsetY = 5;

          for (const part of activeFighter) {
            const s = stickers[part.sticker % stickers.length];
            const img = images[part.sticker % images.length];
            if (!s || !img) continue;
            const partScale = keshipinScaleFor(s) * worldScale;
            ctx.save();
            ctx.translate(part.x * worldScale, -part.y * worldScale);
            ctx.rotate(-part.a);
            ctx.drawImage(
              img,
              -s.cx * partScale,
              -s.cy * partScale,
              s.w * partScale,
              s.h * partScale,
            );
            ctx.restore();
          }
          ctx.restore();
        }
        raf = requestAnimationFrame(render);
      };
      t0 = performance.now();
      raf = requestAnimationFrame(render);
    });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [activeFighter]);

  return (
    <section className="card keshi-lobby">
      <div className="keshi-lobby-head">
        <div>
          <h2>けしピンバトル</h2>
          <p className="keshi-sub">端を引っ張ってスピン発射！全{KESHI_STAGES.length}種のランダム机で2本先取</p>
        </div>
        <span className="keshi-rule-pill">2本先取</span>
      </div>

      {/* 装備中ファイターのライブショーケース */}
      <div className="keshi-showcase">
        <div className="keshi-pedestal">
          <canvas ref={previewRef} className="keshi-preview-canvas" />
          <span className={`keshi-part-tag ${isFused ? "fused" : ""}`}>
            {isFused ? `${activeFighter.length}枚合体` : "単体"}
          </span>
        </div>

        <div className="keshi-specs">
          <div className="keshi-fighter-title">
            <b>{isFused ? `カスタム合体機` : (leadSticker?.name ?? "ステッカー")}</b>
          </div>

          <div className="keshi-stat-rows">
            <div className="keshi-stat-row">
              <span>重さ</span>
              <div className="keshi-bar">
                <i className="weight" style={{ width: `${stats.weight * 20}%` }} />
              </div>
              <em>{stats.weight}</em>
            </div>
            <div className="keshi-stat-row">
              <span>回転</span>
              <div className="keshi-bar">
                <i className="spin" style={{ width: `${stats.spin * 20}%` }} />
              </div>
              <em>{stats.spin}</em>
            </div>
            <div className="keshi-stat-row">
              <span>幅</span>
              <div className="keshi-bar">
                <i className="reach" style={{ width: `${reachScore * 20}%` }} />
              </div>
              <em>{reachScore}</em>
            </div>
          </div>
        </div>
      </div>

      {/* 合成工房 ＆ ガチャボタン */}
      <div className="keshi-craft-row">
        <button type="button" className="keshi-action-card craft" onClick={onOpenFusion}>
          <strong>ステッカー合成工房</strong>
          <small>無料・最大12枚まで自由合体！</small>
        </button>
        <button type="button" className="keshi-action-card gacha-link" onClick={onOpenGacha}>
          <strong>ステッカーガチャ</strong>
          <small>
            解放済み {unlockedCount} / {stickers.length} 種類
          </small>
        </button>
      </div>

      {/* ステッカーパレット */}
      <div className="keshi-deck-section">
        <div className="keshi-deck-head">
          <span>単体ステッカーを選ぶ</span>
          <small>{isFused ? "タップで単体機に切替" : "選択中"}</small>
        </div>
        <div className="keshi-picker" role="listbox" aria-label="使用するステッカー">
          {stickers.map((s, idx) => {
            const unlocked = hasSticker(wallet, s.name);
            const selected = !isFused && activeFighter[0]?.sticker === idx;
            return (
              <button
                key={s.name}
                type="button"
                role="option"
                aria-selected={selected}
                className={`keshi-pick ${selected ? "selected" : ""} ${!unlocked ? "locked" : ""}`}
                disabled={!unlocked}
                onClick={() => onSelectSingle(idx)}
                title={unlocked ? s.name : "ステッカーガチャで解放"}
              >
                {unlocked ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.src} alt={s.name} />
                    {selected && <b className="keshi-check">✓</b>}
                  </>
                ) : (
                  <span className="keshi-lock" aria-label="未解放">
                    🔒
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 対戦スタート */}
      <div className="keshi-mode-grid">
        <button type="button" className="keshi-battle-btn cpu" onClick={onStartCpu}>
          <div>
            <b>CPU バトル</b>
            <small>カーブ＆反射を使う戦略AIと勝負！</small>
          </div>
          <span className="keshi-go">PLAY ▶</span>
        </button>
        <button type="button" className="keshi-battle-btn friend" onClick={onStartFriend}>
          <div>
            <b>友達とオンライン対戦</b>
            <small>合言葉で友達とガチンコ弾き合い</small>
          </div>
          <span className="keshi-go">ROOM ▶</span>
        </button>
      </div>

      <button type="button" className="plain" onClick={onBack}>
        もどる
      </button>
    </section>
  );
}
