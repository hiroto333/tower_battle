"use client";

import { useEffect, useRef, useState } from "react";
import { stickers, type Sticker } from "@/lib/assets";
import { playSound } from "@/lib/sound";
import {
  hasSticker,
  pullStickerAsync,
  starterStickerName,
  STICKER_GACHA_COST,
  useWallet,
} from "@/lib/wallet";

const SHAKE_MS = 900;

export default function StickerGacha({ onClose }: { onClose: () => void }) {
  const wallet = useWallet();
  const [rolling, setRolling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prize, setPrize] = useState<{ sticker: Sticker; isNew: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!stickers.length) {
    return (
      <section className="card">
        <h2>ステッカーガチャ</h2>
        <p>ステッカーを準備しています。</p>
        <button className="plain" onClick={onClose}>
          もどる
        </button>
      </section>
    );
  }

  const starter = starterStickerName();

  const roll = async () => {
    if (rolling || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await pullStickerAsync();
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

  // 演出中は当たったばかりのステッカーをまだ一覧に出さない
  const ownedCount = (name: string) => {
    const base = wallet.stickers[name] ?? (name === starter ? 1 : 0);
    if (rolling && prize?.sticker.name === name) {
      return Math.max(name === starter ? 1 : 0, base - 1);
    }
    return base;
  };
  const isUnlocked = (name: string) => {
    if (rolling && prize?.isNew && prize.sticker.name === name) return false;
    return hasSticker(wallet, name);
  };

  const unlockedTotal = stickers.filter((s) => isUnlocked(s.name)).length;
  const short = wallet.coins < STICKER_GACHA_COST;

  return (
    <section className="card gacha">
      <div className="gacha-draw">
        <h2>ステッカーガチャ</h2>
        <p className="hint">けしピンバトルで使えるステッカーを解放しよう！</p>
        <div className="prize" aria-live="polite">
          {prize && !rolling ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={prize.sticker.src} alt="" />
              <p>
                {prize.sticker.name}
                {prize.isNew && <b>解放！</b>}
              </p>
            </>
          ) : (
            <div className={`capsule ${rolling ? "rolling" : ""}`} />
          )}
        </div>
        <button className="big" onClick={roll} disabled={rolling || busy || short}>
          {busy ? "通信中…" : `${STICKER_GACHA_COST} コインで引く`}
        </button>
        {error && (
          <p className="note" role="alert">
            {error}
          </p>
        )}
        {short && !rolling && !busy && (
          <p className="hint">コインが足りません。対戦や1人プレイでもらえます。</p>
        )}
        <p className="hint">未解放のステッカーが出やすくなっています（所持コイン：{wallet.coins}）</p>
      </div>

      <div className="gacha-owned">
        <h3>
          {unlockedTotal} / {stickers.length} 種類 解放済み
        </h3>
        <ul className="collection">
          {stickers.map((s) => {
            const unlocked = isUnlocked(s.name);
            const count = ownedCount(s.name);
            return (
              <li key={s.name} className={!unlocked ? "unknown" : ""}>
                {!unlocked ? (
                  <span aria-label="未解放のステッカー">？</span>
                ) : (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.src} alt={s.name} title={s.name} />
                    {s.name === starter && count <= 1 ? (
                      <small>初期</small>
                    ) : count > 1 ? (
                      <small>×{count}</small>
                    ) : null}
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
