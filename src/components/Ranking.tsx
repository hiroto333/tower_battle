"use client";

import { useEffect, useState } from "react";
import { fetchRanking, useBest, type RankingState } from "@/lib/records";

type Props = {
  onClose: () => void;
  onPlay: () => void;
};

export default function Ranking({ onClose, onPlay }: Props) {
  const best = useBest();
  const [ranking, setRanking] = useState<RankingState | null>(null);

  useEffect(() => {
    let active = true;
    void fetchRanking().then((r) => {
      if (active) setRanking(r);
    });
    return () => {
      active = false;
    };
  }, []);

  const list = ranking && typeof ranking === "object" ? ranking : null;

  return (
    <section className="card ranking">
      <h2>ランキング</h2>
      <p className="hint">「1人で遊ぶ」で積めた数の記録です。同じ数なら高いほうが上になります。</p>

      <div className="my-best">
        <span className="my-best-label">じぶんの最高</span>
        {best ? (
          <>
            <strong>
              {best.count}
              <small> 個</small>
            </strong>
            <span>{best.height.toFixed(1)} m</span>
            {list?.me && (
              <b>
                {list.me.rank} 位<small> / {list.total} 人</small>
              </b>
            )}
          </>
        ) : (
          <span className="hint">まだ記録がありません</span>
        )}
      </div>

      {ranking === null ? (
        <p className="hint">読み込んでいます…</p>
      ) : ranking === "unavailable" ? (
        <p className="hint">みんなのランキングは、データベースの準備ができると見られます。</p>
      ) : ranking === "error" ? (
        <p className="hint">ランキングを読み込めませんでした。少し待ってから開き直してください。</p>
      ) : ranking.top.length === 0 ? (
        <p className="hint">まだだれも記録を出していません。</p>
      ) : (
        <ol className="ranking-list">
          {ranking.top.map((e, i) => (
            <li key={i} className={e.me ? "me" : ""} data-rank={e.rank <= 3 ? e.rank : undefined}>
              <span className="rank">{e.rank}</span>
              <span className="who">{e.name}</span>
              <span className="score">
                {e.count}
                <small> 個</small>
                <small className="height">{e.height.toFixed(1)} m</small>
              </span>
            </li>
          ))}
        </ol>
      )}

      <button type="button" className="small" onClick={onPlay}>
        記録に挑戦する
      </button>
      <button type="button" className="plain" onClick={onClose}>
        もどる
      </button>
    </section>
  );
}
