"use client";

import { useEffect, useRef, useState } from "react";
import { stamps, type Stamp } from "@/lib/assets";
import { playSound } from "@/lib/sound";
import { GACHA_COST, odds, pullAsync, useWallet } from "@/lib/wallet";

const SHAKE_MS = 900;

export default function Gacha({ onClose }: { onClose: () => void }) {
  const wallet = useWallet();
  const [rolling, setRolling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prize, setPrize] = useState<{ stamp: Stamp; isNew: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!stamps.length)
    return (
      <section className="card">
        <h2>スタンプガチャ</h2>
        <p>スタンプを準備しています。もう少し待ってください。</p>
        <button className="plain" onClick={onClose}>
          もどる
        </button>
      </section>
    );

  const roll = async () => {
    if (rolling || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await pullAsync();
      if (!result) return;
      setPrize(result);
      setRolling(true);
      playSound("rotate");
      timer.current = setTimeout(() => {
        setRolling(false);
        playSound("gacha");
      }, SHAKE_MS);
    } catch {
      setError("通信に失敗しました。少し待ってからもう一度試してください");
    } finally {
      setBusy(false);
    }
  };
  // 演出が終わるまでは、当たったスタンプを一覧に出さない
  const owned = (name: string) =>
    (wallet.stamps[name] ?? 0) - (rolling && prize?.stamp.name === name ? 1 : 0);
  const short = wallet.coins < GACHA_COST;

  return (
    <section className="card gacha">
      <div className="gacha-draw">
        <h2>スタンプガチャ</h2>
        <div className="prize" aria-live="polite">
          {prize && !rolling ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={prize.stamp.src} alt="" />
              <p>
                <span className={`rarity ${prize.stamp.rarity}`}>{prize.stamp.rarity}</span>
                {prize.stamp.name}
                {prize.isNew && <b>はじめて！</b>}
              </p>
            </>
          ) : (
            <div className={`capsule ${rolling ? "rolling" : ""}`} />
          )}
        </div>
        <button className="big" onClick={roll} disabled={rolling || busy || short}>
          {busy ? "通信中…" : `${GACHA_COST} コインで引く`}
        </button>
        {error && (
          <p className="note" role="alert">
            {error}
          </p>
        )}
        {short && !rolling && !busy && (
          <p className="hint">コインが足りません。オンライン対戦をするともらえます。</p>
        )}
        <p className="hint">
          {odds()
            .map(([rarity, chance]) => `${rarity} ${Math.round(chance)}%`)
            .join("、")}
        </p>
      </div>

      <div className="gacha-owned">
        <h3>
          {stamps.filter((s) => owned(s.name) > 0).length} / {stamps.length} 種類
        </h3>
        <ul className="collection">
          {stamps.map((s) => {
            const count = owned(s.name);
            return (
              <li key={s.name} className={count < 1 ? "unknown" : ""}>
                {count < 1 ? (
                  <span aria-label="まだ持っていないスタンプ">？</span>
                ) : (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.src} alt={s.name} title={s.name} />
                    {count > 1 && <small>×{count}</small>}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <button className="plain" onClick={onClose}>
        もどる
      </button>
    </section>
  );
}
