"use client";

import { useEffect, useRef, useState } from "react";
import { stickers } from "@/lib/assets";
import {
  joinBrawlLobby,
  MAX_BRAWL_PLAYERS,
  MIN_BRAWL_PLAYERS,
  type BrawlLobby,
  type BrawlStart,
} from "@/lib/brawl";
import { type CpuMode } from "@/lib/cpu";
import { CpuBattleEngine, RACE_GOAL_HEIGHT } from "@/lib/cpu-battle";
import { Match, type MatchEvents } from "@/lib/match";
import { isStandalone, promptInstall, useInstall } from "@/lib/install";
import { findOpponent } from "@/lib/matchmaking";
import { fetchRanking, recordSolo } from "@/lib/records";
import { createId, isOnline, joinRoom, type Member, type Room } from "@/lib/room";
import { initSound, playSound, playTrack } from "@/lib/sound";
import { useAutoUpdate } from "@/lib/update";
import { useDesktop } from "@/lib/useDesktop";
import {
  claimDailyAsync,
  earnMatchReward,
  earnSoloReward,
  getCpuWins,
  initAccount,
  isFreshBrowser,
  LOADING,
  saveName,
  useWallet,
} from "@/lib/wallet";
import AccountPanel from "./AccountPanel";
import Battle from "./Battle";
import CpuBattle from "./CpuBattle";
import Gacha from "./Gacha";
import InstallGuide from "./InstallGuide";
import Ranking from "./Ranking";
import { PlayIcon } from "./icons";
import SoundControl from "./SoundControl";
import TitleStage from "./TitleStage";
import Welcome from "./Welcome";

/** home → versus（だれと対戦するか）→ friend / brawl / cpu、home → gacha / ranking / account / install、ホーム画面から初めて開いたら welcome */
type Screen =
  | "home"
  | "versus"
  | "friend"
  | "brawl"
  | "cpu"
  | "gacha"
  | "ranking"
  | "account"
  | "install"
  | "welcome";

type BrawlWaiting = {
  code: string;
  me: Member;
  members: Member[];
  hostId: string;
  online: boolean;
  starting: boolean;
};

const NAME_KEY = "itoken-name";
/** ホーム画面から初めて開いたときの引き継ぎの案内を、もう見たか */
const WELCOME_KEY = "itoken-welcome-done";
const JOIN_TIMEOUT = 12_000;
const BRAWL_SETTLE_MS = 2_000;

const onlineMatchEvents: MatchEvents = {
  onSound: playSound,
  onFinish(result, count) {
    return earnMatchReward(result, count, "online");
  },
};
const cpuMatchEvents: MatchEvents = {
  onSound: playSound,
  onFinish(result, count) {
    return earnMatchReward(result, count, "cpu");
  },
};
const practice: MatchEvents = {
  onSound: playSound,
  onFinish(_result, count, height) {
    recordSolo(count, height);
    return earnSoloReward(count);
  },
};

/** 参加者が専用の部屋に集まったら対戦を始める。誰も来なければ null */
async function openMatch(
  online: boolean,
  matchId: string,
  me: Member,
  players: Member[],
  signal: AbortSignal,
) {
  let match: Match | null = null;
  let room: Room | null = null;
  let members: Member[] = [];
  const early: [string, string, unknown][] = [];
  const otherIds = new Set(players.filter((p) => p.id !== me.id).map((p) => p.id));
  const seen = new Set<string>();
  let resolveReady: (ok: boolean) => void = () => {};
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
    timeoutTimer = setTimeout(() => resolve(seen.size > 0), JOIN_TIMEOUT);
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });

  const markSeen = (id: string) => {
    if (!otherIds.has(id)) return;
    seen.add(id);
    if (seen.size >= otherIds.size) {
      resolveReady(true);
    } else if (!settleTimer && otherIds.size > 1) {
      // 3 人以上の乱戦は誰か 1 人でも揃ったら少し待ってから開始する
      settleTimer = setTimeout(() => resolveReady(true), BRAWL_SETTLE_MS);
    }
  };

  room = await joinRoom(online, `match-${matchId}`, me, {
    onMembers(list) {
      members = list;
      match?.onMembers(list);
      for (const m of list) markSeen(m.id);
    },
    onMessage(from, type, data) {
      if (match) return match.receive(from, type, data);
      early.push([from, type, data]);
      markSeen(from);
    },
  });

  const ok = await ready;
  clearTimeout(settleTimer);
  clearTimeout(timeoutTimer);
  if (!ok || signal.aborted) {
    room.close();
    return null;
  }
  match = new Match(stickers, matchId, me, players, room, onlineMatchEvents);
  match.onMembers(members);
  for (const m of early) match.receive(...m);
  return match;
}

export default function Game() {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [online, setOnline] = useState<boolean | null>(null);
  const [waiting, setWaiting] = useState<{ code: string | null } | null>(null);
  const [brawl, setBrawl] = useState<BrawlWaiting | null>(null);
  const [match, setMatch] = useState<Match | null>(null);
  const [cpuBattle, setCpuBattle] = useState<CpuBattleEngine | null>(null);
  const [error, setError] = useState("");
  const [screen, setScreen] = useState<Screen>("home");
  const wallet = useWallet();
  const [bonus, setBonus] = useState(0);
  const desktop = useDesktop();
  const install = useInstall();
  // 新しい版が出ていたら、タイトル画面で何もしていないときに読み込み直す
  useAutoUpdate(!match && !cpuBattle && !waiting && !brawl && screen === "home");
  const [copied, setCopied] = useState(false);
  const search = useRef<AbortController | null>(null);
  const lobby = useRef<BrawlLobby | null>(null);

  useEffect(() => {
    const stop = initSound();
    // ブラウザにしかない情報なので、最初の表示のあとで反映する
    /* eslint-disable react-hooks/set-state-in-effect */
    setName(localStorage.getItem(NAME_KEY) ?? "");
    const params = new URLSearchParams(location.search);
    const invitedBrawl = params.get("brawl") ?? "";
    const invitedRoom = params.get("room") ?? "";
    if (invitedBrawl) {
      setCode(invitedBrawl);
      setScreen("brawl");
    } else if (invitedRoom) {
      setCode(invitedRoom);
      setScreen("friend");
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    playTrack("title");
    isOnline().then(setOnline, () => {});
    const fresh = isFreshBrowser();
    void initAccount((syncedName) => setName(syncedName)).then((info) => {
      // ホーム画面のアイコンから初めて開いたら、ブラウザのデータを引き継げることを伝える
      if (!fresh || !isStandalone() || info.status !== "synced") return;
      if (localStorage.getItem(WELCOME_KEY) || invitedBrawl || invitedRoom) return;
      setScreen((s) => (s === "home" ? "welcome" : s));
    });
    return () => {
      stop();
      search.current?.abort();
      lobby.current?.close();
    };
  }, []);

  // 開いたときと、日付をまたいで画面に戻ってきたときに、その日のコインを渡す
  useEffect(() => {
    let active = true;
    const claim = () => {
      if (document.hidden) return;
      void claimDailyAsync().then((coins) => {
        if (active && coins) setBonus(coins);
      });
    };
    claim();
    document.addEventListener("visibilitychange", claim);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", claim);
    };
  }, []);
  useEffect(() => {
    if (!bonus) return;
    const timer = setTimeout(() => setBonus(0), 6000);
    return () => clearTimeout(timer);
  }, [bonus]);

  const player = (): Member => {
    const trimmed = saveName(name);
    const wins = getCpuWins();
    return {
      id: createId(),
      name: trimmed || "名無し",
      crown: wins > 0 ? wins : undefined,
    };
  };

  async function start(roomCode: string | null) {
    search.current?.abort();
    lobby.current?.close();
    lobby.current = null;
    setBrawl(null);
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
        const found = await openMatch(useAbly, matchId, me, [me, peer], signal);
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

  async function launchBrawl(useAbly: boolean, me: Member, payload: BrawlStart, signal: AbortSignal) {
    lobby.current?.close();
    lobby.current = null;
    setBrawl((prev) => (prev ? { ...prev, starting: true } : prev));
    try {
      const found = await openMatch(useAbly, payload.matchId, me, payload.players, signal);
      if (signal.aborted) return;
      if (!found) {
        setBrawl(null);
        setError("対戦部屋に入れませんでした。もう一度試してください");
        return;
      }
      setMatch(found);
      setBrawl(null);
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      setBrawl(null);
      setError("通信サーバーに接続できませんでした。少し待ってからもう一度試してください");
    }
  }

  async function enterBrawl(roomCode: string) {
    search.current?.abort();
    lobby.current?.close();
    lobby.current = null;
    const controller = new AbortController();
    search.current = controller;
    const { signal } = controller;
    setError("");
    setCopied(false);
    const me = player();
    setBrawl({ code: roomCode, me, members: [me], hostId: me.id, online: false, starting: false });
    try {
      const useAbly = await isOnline();
      if (signal.aborted) return;
      setOnline(useAbly);
      setBrawl((prev) => (prev ? { ...prev, online: useAbly } : prev));

      const joined = await joinBrawlLobby(useAbly, roomCode, me, {
        onMembers(members, hostId, full) {
          if (signal.aborted) return;
          if (full) {
            controller.abort();
            lobby.current?.close();
            lobby.current = null;
            setBrawl(null);
            setError(`この部屋は満員です（最大 ${MAX_BRAWL_PLAYERS} 人）`);
            return;
          }
          setBrawl((prev) => (prev ? { ...prev, members, hostId } : prev));
        },
        onStart(payload) {
          if (signal.aborted) return;
          void launchBrawl(useAbly, me, payload, signal);
        },
      });
      if (signal.aborted) {
        joined.close();
        return;
      }
      lobby.current = joined;
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      controller.abort();
      setBrawl(null);
      setError("通信サーバーに接続できませんでした。少し待ってからもう一度試してください");
    }
  }

  async function startBrawlMatch() {
    if (!brawl || !lobby.current || brawl.starting) return;
    const controller = search.current;
    if (!controller || controller.signal.aborted) return;
    setBrawl((prev) => (prev ? { ...prev, starting: true } : prev));
    try {
      const payload = await lobby.current.start();
      if (!payload) {
        setBrawl((prev) => (prev ? { ...prev, starting: false } : prev));
        return;
      }
      await launchBrawl(brawl.online, brawl.me, payload, controller.signal);
    } catch (e) {
      if (controller.signal.aborted) return;
      console.error(e);
      setBrawl(null);
      setError("対戦を開始できませんでした。もう一度試してください");
    }
  }

  /** Android でインストール画面を出せるならそれを出し、出せなければ手順を見せる */
  async function addToHome() {
    if (install.canPrompt && (await promptInstall())) return;
    setScreen("install");
  }

  /** 引き継いだら名前を入れ替え、自分の最高記録もサーバーから写しておく */
  function afterTransfer(nextName: string) {
    setName(nextName);
    void fetchRanking();
  }

  function playSolo() {
    setMatch(new Match(stickers, createId(), player(), [], null, practice));
  }

  function cancel() {
    search.current?.abort();
    lobby.current?.close();
    lobby.current = null;
    setWaiting(null);
    setBrawl(null);
  }

  function startCpu(mode: CpuMode) {
    const me = player();
    setCpuBattle(new CpuBattleEngine(stickers, createId(), me, mode, cpuMatchEvents));
  }

  function exit() {
    match?.leave();
    setMatch(null);
    setCpuBattle(null);
    playTrack("title");
  }

  async function copyInvite(param: "room" | "brawl", roomCode: string) {
    const url = `${location.origin}/?${param}=${encodeURIComponent(roomCode)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      prompt("このリンクを相手に送ってください", url);
    }
  }

  const soundButton = <SoundControl />;

  if (cpuBattle) return <CpuBattle battle={cpuBattle} onExit={exit} soundButton={soundButton} />;
  if (match) return <Battle match={match} onExit={exit} soundButton={soundButton} />;

  const cleanCode = code.normalize("NFKC").trim().slice(0, 20);
  const isBrawlHost = brawl !== null && brawl.hostId === brawl.me.id;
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
        {wallet !== LOADING && wallet.cpuWins > 0 && (
          <p className="crown-pill" title="CPU撃破数" aria-label={`CPU撃破 ${wallet.cpuWins} 回`}>
            👑 {wallet.cpuWins}
          </p>
        )}
      </div>

      <div className="menu">
        {screen !== "gacha" && screen !== "ranking" && (
          <h1>
            <span>いとけん</span>
            <span>タワーバトル</span>
          </h1>
        )}

        {brawl ? (
          <section className="card brawl-lobby" aria-live="polite">
            <div className="brawl-head">
              <h2>合言葉「{brawl.code}」</h2>
              <span className="brawl-count">
                {brawl.members.length} / {MAX_BRAWL_PLAYERS} 人
              </span>
            </div>
            <ul className="brawl-roster">
              {brawl.members.map((m) => (
                <li key={m.id} className={m.id === brawl.me.id ? "me" : ""}>
                  <span>
                    {m.name}
                    {m.crown && (
                      <b className="crown-tag" title={`CPU撃破 ${m.crown} 回`}>
                        👑{m.crown > 1 ? `×${m.crown}` : ""}
                      </b>
                    )}
                  </span>
                  {m.id === brawl.hostId && <b className="badge host">ホスト</b>}
                  {m.id === brawl.me.id && <b className="badge">あなた</b>}
                </li>
              ))}
            </ul>
            <button className="small" onClick={() => copyInvite("brawl", brawl.code)}>
              {copied ? "コピーしました" : "招待リンクをコピー"}
            </button>
            {isBrawlHost ? (
              <button
                className="big brawl-start"
                disabled={brawl.starting || brawl.members.length < MIN_BRAWL_PLAYERS}
                onClick={startBrawlMatch}
              >
                {brawl.starting
                  ? "準備しています…"
                  : brawl.members.length < MIN_BRAWL_PLAYERS
                    ? `あと ${MIN_BRAWL_PLAYERS - brawl.members.length} 人待っています`
                    : `${brawl.members.length} 人で対戦を始める`}
              </button>
            ) : (
              <p className="hint">
                {brawl.starting ? "対戦を始めています…" : "ホストが開始するのを待っています…"}
              </p>
            )}
            <button className="plain" onClick={cancel}>
              やめる
            </button>
          </section>
        ) : waiting ? (
          <section className="card" aria-live="polite">
            <h2>{waiting.code ? `合言葉「${waiting.code}」で待っています` : "対戦相手を探しています"}</h2>
            <p>{waiting.code ? "相手が同じ合言葉を入れると始まります。" : "見つかるとすぐに始まります。"}</p>
            {waiting.code && (
              <button className="small" onClick={() => copyInvite("room", waiting.code!)}>
                {copied ? "コピーしました" : "招待リンクをコピー"}
              </button>
            )}
            <button className="plain" onClick={cancel}>
              やめる
            </button>
          </section>
        ) : screen === "gacha" ? (
          <Gacha onClose={() => setScreen("home")} />
        ) : screen === "ranking" ? (
          <Ranking onClose={() => setScreen("home")} onPlay={playSolo} />
        ) : screen === "install" && install.platform ? (
          <InstallGuide platform={install.platform} onClose={() => setScreen("home")} />
        ) : screen === "account" ? (
          <AccountPanel onClose={() => setScreen("home")} onTransferred={afterTransfer} />
        ) : screen === "welcome" ? (
          <Welcome
            onTransferred={afterTransfer}
            onDone={() => {
              localStorage.setItem(WELCOME_KEY, "1");
              setScreen("home");
            }}
          />
        ) : screen === "versus" ? (
          <section className="card">
            <h2>だれと対戦する？</h2>
            <button className="choice" onClick={() => start(null)}>
              だれかと
              <small>今待っている人と自動でつながる</small>
            </button>
            <button className="choice" onClick={() => setScreen("friend")}>
              友達と（1対1）
              <small>同じ合言葉を入れた人とつながる</small>
            </button>
            <button className="choice" onClick={() => setScreen("brawl")}>
              みんなで乱戦（最大 {MAX_BRAWL_PLAYERS} 人）
              <small>同じ合言葉の部屋に集まって対戦</small>
            </button>
            <button className="choice" onClick={() => setScreen("cpu")}>
              CPU と対戦
              <small>ランダム地形・2 分割画面で CPU に挑む（撃破で 👑 獲得）</small>
            </button>
            <button className="plain" onClick={() => setScreen("home")}>
              もどる
            </button>
          </section>
        ) : screen === "cpu" ? (
          <section className="card">
            <h2>CPU 戦のルールを選ぶ</h2>
            <button className="choice" onClick={() => startCpu("race")}>
              急がば回れモード
              <small>何度落としても OK！先に {RACE_GOAL_HEIGHT}m に届いた方が勝ち</small>
            </button>
            <button className="choice" onClick={() => startCpu("endurance")}>
              耐久モード
              <small>1 手ずつ同じ個数を積み、落とさず耐え抜いた方が勝ち</small>
            </button>
            <button className="plain" onClick={() => setScreen("versus")}>
              もどる
            </button>
          </section>
        ) : screen === "friend" || screen === "brawl" ? (
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!cleanCode) return;
              if (screen === "brawl") void enterBrawl(cleanCode);
              else void start(cleanCode);
            }}
          >
            <h2>{screen === "brawl" ? `みんなで乱戦（最大 ${MAX_BRAWL_PLAYERS} 人）` : "友達と対戦"}</h2>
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
              <input
                value={name}
                maxLength={12}
                placeholder="名無し"
                onChange={(e) => setName(e.target.value)}
                onBlur={() => saveName(name)}
              />
            </label>
            <button className="play" onClick={() => setScreen("versus")}>
              <span>
                <PlayIcon />
              </span>
              対戦
            </button>
            <div className="more">
              <button className="small" onClick={playSolo}>
                1人で遊ぶ
              </button>
              <button className="small" onClick={() => setScreen("gacha")}>
                スタンプガチャ
              </button>
              <button className="small wide" onClick={() => setScreen("ranking")}>
                ランキング
              </button>
            </div>
            <div className="links">
              <button className="plain account-link" onClick={() => setScreen("account")}>
                データ引き継ぎ
              </button>
              {install.platform && (
                <button className="plain account-link" onClick={addToHome}>
                  ホーム画面に追加
                </button>
              )}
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
