"use client";

import { useEffect, useState } from "react";
import {
  fetchItokenRanking,
  fetchRanking,
  useBest,
  useItokenBest,
  type ItokenRankingState,
  type RankingState,
} from "@/lib/records";

export type RankingTab = "tower" | "itoken";

type Props = {
  initialTab?: RankingTab;
  onClose: () => void;
  onPlayTower: () => void;
  onPlayItoken: () => void;
};

export default function Ranking({ initialTab = "tower", onClose, onPlayTower, onPlayItoken }: Props) {
  const [tab, setTab] = useState<RankingTab>(initialTab);
  const best = useBest();
  const itokenBest = useItokenBest();
  const [ranking, setRanking] = useState<RankingState | null>(null);
  const [itokenRanking, setItokenRanking] = useState<ItokenRankingState | null>(null);

  useEffect(() => {
    let active = true;
    void fetchRanking().then((r) => {
      if (active) setRanking(r);
    });
    void fetchItokenRanking().then((r) => {
      if (active) setItokenRanking(r);
    });
    return () => {
      active = false;
    };
  }, []);

  const towerList = ranking && typeof ranking === "object" ? ranking : null;
  const itokenList = itokenRanking && typeof itokenRanking === "object" ? itokenRanking : null;

  return (
    <section className="card ranking">
      <h2>ランキング</h2>
      <div className="ranking-tabs" role="tablist" aria-label="ランキングの種類">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "tower"}
          className={`ranking-tab ${tab === "tower" ? "active" : ""}`}
          onClick={() => setTab("tower")}
        >
          タワーバトル
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "itoken"}
          className={`ranking-tab ${tab === "itoken" ? "active" : ""}`}
          onClick={() => setTab("itoken")}
        >
          いとけんゲーム
        </button>
      </div>

      {tab === "tower" ? (
        <>
          <p className="hint">「ひとりで積み上げ」で積めた数の記録です。同じ数なら高いほうが上になります。</p>

          <div className="my-best">
            <span className="my-best-label">じぶんの最高</span>
            {best ? (
              <>
                <strong>
                  {best.count}
                  <small> 個</small>
                </strong>
                <span>{best.height.toFixed(1)} m</span>
                {towerList?.me && (
                  <b>
                    {towerList.me.rank} 位<small> / {towerList.total} 人</small>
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

          <button type="button" className="small" onClick={onPlayTower}>
            記録に挑戦する
          </button>
        </>
      ) : (
        <>
          <p className="hint">「いとけんゲーム（1 人で遊ぶ）」のハイスコアランキングです。</p>

          <div className="my-best">
            <span className="my-best-label">じぶんの最高</span>
            {itokenBest > 0 ? (
              <>
                <strong>
                  {itokenBest}
                  <small> 点</small>
                </strong>
                {itokenList?.me && (
                  <b>
                    {itokenList.me.rank} 位<small> / {itokenList.total} 人</small>
                  </b>
                )}
              </>
            ) : (
              <span className="hint">まだ記録がありません</span>
            )}
          </div>

          {itokenRanking === null ? (
            <p className="hint">読み込んでいます…</p>
          ) : itokenRanking === "unavailable" ? (
            <p className="hint">みんなのランキングは、データベースの準備ができると見られます。</p>
          ) : itokenRanking === "error" ? (
            <p className="hint">ランキングを読み込めませんでした。少し待ってから開き直してください。</p>
          ) : itokenRanking.top.length === 0 ? (
            <p className="hint">まだだれも記録を出していません。</p>
          ) : (
            <ol className="ranking-list">
              {itokenRanking.top.map((e, i) => (
                <li key={i} className={e.me ? "me" : ""} data-rank={e.rank <= 3 ? e.rank : undefined}>
                  <span className="rank">{e.rank}</span>
                  <span className="who">{e.name}</span>
                  <span className="score">
                    {e.score}
                    <small> 点</small>
                  </span>
                </li>
              ))}
            </ol>
          )}

          <button type="button" className="small" onClick={onPlayItoken}>
            いとけんゲームで挑戦する
          </button>
        </>
      )}

      <button type="button" className="plain" onClick={onClose}>
        もどる
      </button>
    </section>
  );
}
