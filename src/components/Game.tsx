"use client";

import { useEffect, useRef, useState } from "react";
import { stickers } from "@/lib/assets";
import { Match, type MatchEvents } from "@/lib/match";
import { findOpponent } from "@/lib/matchmaking";
import { createId, isOnline, joinRoom, type Member, type Room } from "@/lib/room";
import { initSound, isMuted, playSound, playTrack, setMuted } from "@/lib/sound";
import { useDesktop } from "@/lib/useDesktop";
import { claimDaily, earn, LOADING, rewardFor, useWallet } from "@/lib/wallet";
import Battle from "./Battle";
import Gacha from "./Gacha";
import { PlayIcon, SoundIcon } from "./icons";
import TitleStage from "./TitleStage";

/** home → versus（だれと対戦するか）→ friend（合言葉）、home → gacha */
type Screen = "home" | "versus" | "friend" | "gacha";

const NAME_KEY = "itoken-name";
const JOIN_TIMEOUT = 12_000;

const online1v1: MatchEvents = {
  onSound: playSound,
  onFinish(result, count) {
    const coins = rewardFor(result, count);
    earn(coins);
    return coins;
  },
};
const practice: MatchEvents = { onSound: playSound, onFinish: () => 0 };

/** 二人とも専用の部屋に入ったら対戦を始める。相手が来なければ null */
async function openMatch(online: boolean, matchId: string, me: Member, peer: Member, signal: AbortSignal) {
  let match: Match | null = null;
  let room: Room | null = null;
  let members: Member[] = [];
  const early: [string, string, unknown][] = [];
  let arrived = () => {};
  const ready = new Promise<boolean>((resolve) => {
    arrived = () => resolve(true);
    setTimeout(() => resolve(false), JOIN_TIMEOUT);
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });
  room = await joinRoom(online, `match-${matchId}`, me, {
    onMembers(list) {
      members = list;
      match?.onMembers(list);
      if (list.some((m) => m.id === peer.id)) arrived();
    },
    onMessage(from, type, data) {
      if (match) return match.receive(from, type, data);
      early.push([from, type, data]);
      if (from === peer.id) arrived();
    },
  });
  if (!(await ready) || signal.aborted) {
    room.close();
    return null;
  }
  match = new Match(stickers, matchId, me, peer, room, online1v1);
  match.onMembers(members);
  for (const m of early) match.receive(...m);
  return match;
}

export default function Game() {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [muted, setMutedState] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);
  const [waiting, setWaiting] = useState<{ code: string | null } | null>(null);
  const [match, setMatch] = useState<Match | null>(null);
  const [error, setError] = useState("");
  const [screen, setScreen] = useState<Screen>("home");
  const wallet = useWallet();
  const [bonus, setBonus] = useState(0);
  const desktop = useDesktop();
  const [copied, setCopied] = useState(false);
  const search = useRef<AbortController | null>(null);

  useEffect(() => {
    const stop = initSound();
    // ブラウザにしかない情報なので、最初の表示のあとで反映する
    /* eslint-disable react-hooks/set-state-in-effect */
    setMutedState(isMuted());
    setName(localStorage.getItem(NAME_KEY) ?? "");
    const invited = new URLSearchParams(location.search).get("room") ?? "";
    setCode(invited);
    if (invited) setScreen("friend");
    /* eslint-enable react-hooks/set-state-in-effect */
    playTrack("title");
    isOnline().then(setOnline, () => {});
    return () => {
      stop();
      search.current?.abort();
    };
  }, []);

  // 開いたときと、日付をまたいで画面に戻ってきたときに、その日のコインを渡す
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const claim = () => {
      if (document.hidden) return;
      const coins = claimDaily();
      if (!coins) return;
      setBonus(coins);
      timer = setTimeout(() => setBonus(0), 6000);
    };
    claim();
    document.addEventListener("visibilitychange", claim);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", claim);
    };
  }, []);

  const player = (): Member => {
    const trimmed = name.trim().slice(0, 12);
    localStorage.setItem(NAME_KEY, trimmed);
    return { id: createId(), name: trimmed || "名無し" };
  };

  async function start(roomCode: string | null) {
    search.current?.abort();
    const controller = new AbortController();
    search.current = controller;
    const { signal } = controller;
    setError("");
    setCopied(false);
    setWaiting({ code: roomCode });
    try {
      const me = player();
      const useAbly = await isOnline();
      setOnline(useAbly);
      const pool = roomCode ? `code-${encodeURIComponent(roomCode)}` : "lobby";
      while (!signal.aborted) {
        const { matchId, peer } = await findOpponent(useAbly, pool, me, signal);
        const found = await openMatch(useAbly, matchId, me, peer, signal);
        if (!found) continue;
        setMatch(found);
        setWaiting(null);
        return;
      }
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      controller.abort();
      setWaiting(null);
      setError("通信サーバーに接続できませんでした。少し待ってからもう一度試してください");
    }
  }

  function cancel() {
    search.current?.abort();
    setWaiting(null);
  }

  function exit() {
    match?.leave();
    setMatch(null);
    playTrack("title");
  }

  const soundButton = (
    <button
      className="round sound"
      aria-label={muted ? "音を出す" : "音を消す"}
      title={muted ? "音を出す" : "音を消す"}
      onClick={() => {
        setMuted(!muted);
        setMutedState(!muted);
      }}
    >
      <SoundIcon muted={muted} />
    </button>
  );

  if (match) return <Battle match={match} onExit={exit} soundButton={soundButton} />;

  const cleanCode = code.normalize("NFKC").trim().slice(0, 20);
  return (
    <main className={`title ${desktop ? "desktop" : "mobile"} ${screen === "gacha" ? "gacha-open" : ""}`}>
      <TitleStage desktop={desktop} />
      <div className="corner">
        {soundButton}
        {wallet !== LOADING && (
          <p className="coins" aria-label={`${wallet.coins} コイン`}>
            <i />
            {wallet.coins}
            {bonus > 0 && (
              <b className="bonus" role="status">
                今日の +{bonus}
              </b>
            )}
          </p>
        )}
      </div>

      <div className="menu">
        {screen !== "gacha" && (
          <h1>
            <span>いとけん</span>
            <span>タワーバトル</span>
          </h1>
        )}

        {waiting ? (
          <section className="card" aria-live="polite">
            <h2>{waiting.code ? `合言葉「${waiting.code}」で待っています` : "対戦相手を探しています"}</h2>
            <p>{waiting.code ? "相手が同じ合言葉を入れると始まります。" : "見つかるとすぐに始まります。"}</p>
            {waiting.code && (
              <button
                className="small"
                onClick={async () => {
                  const url = `${location.origin}/?room=${encodeURIComponent(waiting.code!)}`;
                  try {
                    await navigator.clipboard.writeText(url);
                    setCopied(true);
                  } catch {
                    prompt("このリンクを相手に送ってください", url);
                  }
                }}
              >
                {copied ? "コピーしました" : "招待リンクをコピー"}
              </button>
            )}
            <button className="plain" onClick={cancel}>
              やめる
            </button>
          </section>
        ) : screen === "gacha" ? (
          <Gacha onClose={() => setScreen("home")} />
        ) : screen === "versus" ? (
          <section className="card">
            <h2>だれと対戦する？</h2>
            <button className="choice" onClick={() => start(null)}>
              だれかと
              <small>今待っている人と自動でつながる</small>
            </button>
            <button className="choice" onClick={() => setScreen("friend")}>
              友達と
              <small>同じ合言葉を入れた人とつながる</small>
            </button>
            <button className="plain" onClick={() => setScreen("home")}>
              もどる
            </button>
          </section>
        ) : screen === "friend" ? (
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              if (cleanCode) void start(cleanCode);
            }}
          >
            <label>
              なまえ
              <input value={name} maxLength={12} placeholder="名無し" onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              合言葉
              <input value={code} maxLength={20} placeholder="例：ゼミ室" onChange={(e) => setCode(e.target.value)} />
            </label>
            <button className="small" disabled={!cleanCode}>
              部屋に入る
            </button>
            <button type="button" className="plain" onClick={() => setScreen("versus")}>
              もどる
            </button>
          </form>
        ) : (
          <section className="home">
            <label className="name">
              なまえ
              <input value={name} maxLength={12} placeholder="名無し" onChange={(e) => setName(e.target.value)} />
            </label>
            <button className="play" onClick={() => setScreen("versus")}>
              <span>
                <PlayIcon />
              </span>
              対戦
            </button>
            <div className="more">
              <button
                className="small"
                onClick={() => setMatch(new Match(stickers, createId(), player(), null, null, practice))}
              >
                1人で遊ぶ
              </button>
              <button className="small" onClick={() => setScreen("gacha")}>
                スタンプガチャ
              </button>
            </div>
          </section>
        )}
        {error && (
          <p className="note" role="alert">
            {error}
          </p>
        )}
        {online === false && (
          <p className="note">
            オンライン対戦は準備中です。今は同じブラウザの別タブとだけ対戦できます（ABLY_API_KEY が未設定）。
          </p>
        )}
      </div>
    </main>
  );
}
