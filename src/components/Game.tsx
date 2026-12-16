"use client";

import { useEffect, useRef, useState } from "react";
import { stickers } from "@/lib/assets";
import { Match } from "@/lib/match";
import { findOpponent } from "@/lib/matchmaking";
import { createId, isOnline, joinRoom, type Member, type Room } from "@/lib/room";
import { initSound, isMuted, playSound, playTrack, setMuted } from "@/lib/sound";
import Battle from "./Battle";

const NAME_KEY = "itoken-name";
const JOIN_TIMEOUT = 12_000;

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
  match = new Match(stickers, matchId, me, peer, room, playSound);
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
  const [copied, setCopied] = useState(false);
  const search = useRef<AbortController | null>(null);

  useEffect(() => {
    const stop = initSound();
    // ブラウザにしかない情報なので、最初の表示のあとで反映する
    /* eslint-disable react-hooks/set-state-in-effect */
    setMutedState(isMuted());
    setName(localStorage.getItem(NAME_KEY) ?? "");
    setCode(new URLSearchParams(location.search).get("room") ?? "");
    /* eslint-enable react-hooks/set-state-in-effect */
    playTrack("title");
    isOnline().then(setOnline, () => {});
    return () => {
      stop();
      search.current?.abort();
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

  const sound = (
    <button
      className="sound"
      aria-pressed={!muted}
      onClick={() => {
        setMuted(!muted);
        setMutedState(!muted);
      }}
    >
      音 {muted ? "オフ" : "オン"}
    </button>
  );

  if (match)
    return (
      <div className="app">
        <Battle match={match} onExit={exit} />
        {sound}
      </div>
    );

  const cleanCode = code.normalize("NFKC").trim().slice(0, 20);
  return (
    <div className="app">
      {sound}
      <main className="title">
        <h1>
          <span>いとけん</span>
          タワーバトル
        </h1>

        {waiting ? (
          <section className="panel" aria-live="polite">
            <h2>{waiting.code ? `合言葉「${waiting.code}」で待っています` : "対戦相手を探しています"}</h2>
            <p>{waiting.code ? "相手が同じ合言葉を入れると始まります。" : "見つかるとすぐに始まります。"}</p>
            {waiting.code && (
              <button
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
            <button onClick={cancel}>やめる</button>
          </section>
        ) : (
          <section className="panel">
            <label>
              なまえ
              <input value={name} maxLength={12} placeholder="名無し" onChange={(e) => setName(e.target.value)} />
            </label>
            <button className="primary" onClick={() => start(null)}>
              だれかと対戦
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (cleanCode) void start(cleanCode);
              }}
            >
              <label>
                合言葉
                <input value={code} maxLength={20} placeholder="例：ゼミ室" onChange={(e) => setCode(e.target.value)} />
              </label>
              <button disabled={!cleanCode}>友達と対戦</button>
            </form>
            <button onClick={() => setMatch(new Match(stickers, createId(), player(), null, null, playSound))}>
              ひとりで練習
            </button>
            {error && <p className="error">{error}</p>}
            {online === false && (
              <p className="notice">
                オンライン対戦は準備中です。今は同じブラウザの別タブとだけ対戦できます（ABLY_API_KEY が未設定）。
              </p>
            )}
          </section>
        )}

        <div className="pile" aria-hidden="true">
          {stickers.slice(0, 5).map((s) => (
            // 変換済みの小さな画像なので next/image は使わない
            // eslint-disable-next-line @next/next/no-img-element
            <img key={s.src} src={s.src} alt="" />
          ))}
        </div>
      </main>
    </div>
  );
}
