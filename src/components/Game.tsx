"use client";

import { useEffect, useRef, useState } from "react";
import { stickers } from "@/lib/assets";
import {
  joinBrawlLobby,
  MAX_BRAWL_PLAYERS,
  MIN_BRAWL_PLAYERS,
  type BrawlLobby,
  type BrawlMode,
  type BrawlStart,
} from "@/lib/brawl";
import { CHAOS_RULES, defaultChaosRules, type ChaosRules } from "@/lib/chaos";
import { joinChaosLobby, type ChaosLobby, type ChaosStart } from "@/lib/chaos-lobby";
import { type CpuMode } from "@/lib/cpu";
import { CpuBattleEngine, RACE_GOAL_HEIGHT } from "@/lib/cpu-battle";
import { ItokenGameEngine } from "@/lib/itoken-game";
import {
  KeshipinEngine,
  singleFighter,
  type KeshiFighter,
} from "@/lib/keshipin";
import { loadSavedFighter, saveCustomFighter } from "@/lib/keshipin-craft";
import { CHAOS_CPU_MEMBER, Match, type MatchEvents } from "@/lib/match";
import { isStandalone, promptInstall, useInstall } from "@/lib/install";
import { findOpponent } from "@/lib/matchmaking";
import { MultiSplitBattleEngine } from "@/lib/multi-split-battle";
import { fetchItokenRanking, fetchRanking, recordSolo } from "@/lib/records";
import { createId, isOnline, joinRoom, type Member, type Room } from "@/lib/room";
import { initSound, playSound, playTrack } from "@/lib/sound";
import { useAutoUpdate } from "@/lib/update";
import { useDesktop } from "@/lib/useDesktop";
import {
  claimDailyAsync,
  earnMatchReward,
  earnSoloReward,
  getCpuWins,
  hasSticker,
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
import ItokenGame from "./ItokenGame";
import KeshiFusion from "./KeshiFusion";
import Keshipin from "./Keshipin";
import KeshipinLobby from "./KeshipinLobby";
import MultiSplitBattle from "./MultiSplitBattle";
import Ranking, { type RankingTab } from "./Ranking";
import { PlayIcon } from "./icons";
import SoundControl from "./SoundControl";
import StickerGacha from "./StickerGacha";
import TitleStage from "./TitleStage";
import Welcome from "./Welcome";

/**
 * home → solo（1人で遊ぶ：ソロ / CPU急がば回れ / CPU耐久）
 * home → versus（誰かと遊ぶ：通常1v1 / 乱戦 / マルチ急がば回れ / マルチ耐久）
 * home → gacha / ranking / account / install、ホーム画面から初めて開いたら welcome
 */
type Screen =
  | "home"
  | "solo"
  | "versus"
  | "hachamecha"
  | "hachamecha-tower"
  | "hachamecha-itoken"
  | "hachamecha-keshipin"
  | "keshipin-fusion"
  | "sticker-gacha"
  | "chaos-cpu-setup"
  | "chaos-friend"
  | "itoken-friend"
  | "keshipin-friend"
  | "friend"
  | "brawl"
  | "race-multi"
  | "endurance-multi"
  | "race-friend"
  | "endurance-friend"
  | "gacha"
  | "ranking"
  | "account"
  | "install"
  | "welcome";

type MatchKind = "room" | "race" | "endurance" | "itoken" | "keshipin";

type ChaosWaiting = {
  code: string;
  me: Member;
  members: Member[];
  hostId: string;
  rules: ChaosRules;
  online: boolean;
  starting: boolean;
};

type BrawlWaiting = {
  code: string;
  me: Member;
  members: Member[];
  hostId: string;
  mode: BrawlMode;
  online: boolean;
  starting: boolean;
};

const NAME_KEY = "itoken-name";
/** ホーム画面から初めて開いたときの引き継ぎの案内を、もう見たか */
const WELCOME_KEY = "itoken-welcome-done";
const KESHI_STICKER_KEY = "itoken-keshi-sticker";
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
  chaos: ChaosRules | null = null,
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
  match = new Match(stickers, matchId, me, players, room, onlineMatchEvents, chaos);
  match.onMembers(members);
  for (const m of early) match.receive(...m);
  return match;
}

/** いとけんゲーム（オンライン 1 対 1）の部屋を開く */
async function openItokenMatch(
  online: boolean,
  matchId: string,
  me: Member,
  peer: Member,
  signal: AbortSignal,
) {
  let game: ItokenGameEngine | null = null;
  let room: Room | null = null;
  let members: Member[] = [];
  const early: [string, string, unknown][] = [];
  let resolveReady: (ok: boolean) => void = () => {};
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
    timeoutTimer = setTimeout(() => resolve(false), JOIN_TIMEOUT);
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });

  room = await joinRoom(online, `itoken-${matchId}`, me, {
    onMembers(list) {
      members = list;
      game?.onMembers(list);
      if (list.some((m) => m.id === peer.id)) resolveReady(true);
    },
    onMessage(from, type, data) {
      if (game) return game.receive(from, type, data);
      early.push([from, type, data]);
      if (from === peer.id) resolveReady(true);
    },
  });

  const ok = await ready;
  clearTimeout(timeoutTimer);
  if (!ok || signal.aborted) {
    room.close();
    return null;
  }
  game = new ItokenGameEngine(stickers, matchId, me, onlineMatchEvents, peer, room);
  game.onMembers(members);
  for (const m of early) game.receive(...m);
  return game;
}

/** けしピンバトル（オンライン 1 対 1）の部屋を開く */
async function openKeshipinMatch(
  online: boolean,
  matchId: string,
  me: Member,
  peer: Member,
  fighter: KeshiFighter,
  signal: AbortSignal,
) {
  let game: KeshipinEngine | null = null;
  let room: Room | null = null;
  let members: Member[] = [];
  const early: [string, string, unknown][] = [];
  let resolveReady: (ok: boolean) => void = () => {};
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
    timeoutTimer = setTimeout(() => resolve(false), JOIN_TIMEOUT);
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });

  room = await joinRoom(online, `keshipin-${matchId}`, me, {
    onMembers(list) {
      members = list;
      game?.onMembers(list);
      if (list.some((m) => m.id === peer.id)) resolveReady(true);
    },
    onMessage(from, type, data) {
      if (game) return game.receive(from, type, data);
      early.push([from, type, data]);
      if (from === peer.id) resolveReady(true);
    },
  });

  const ok = await ready;
  clearTimeout(timeoutTimer);
  if (!ok || signal.aborted) {
    room.close();
    return null;
  }
  game = new KeshipinEngine(stickers, me, fighter, onlineMatchEvents, peer, room);
  game.onMembers(members);
  for (const m of early) game.receive(...m);
  return game;
}

/** 2 分割オンライン戦（急がば回れ / 耐久）の部屋を開く */
async function openSplitMatch(
  online: boolean,
  matchId: string,
  me: Member,
  peer: Member,
  mode: CpuMode,
  signal: AbortSignal,
) {
  let battle: CpuBattleEngine | null = null;
  let room: Room | null = null;
  let members: Member[] = [];
  const early: [string, string, unknown][] = [];
  let resolveReady: (ok: boolean) => void = () => {};
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
    timeoutTimer = setTimeout(() => resolve(false), JOIN_TIMEOUT);
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });

  room = await joinRoom(online, `split-${mode}-${matchId}`, me, {
    onMembers(list) {
      members = list;
      battle?.onMembers(list);
      if (list.some((m) => m.id === peer.id)) resolveReady(true);
    },
    onMessage(from, type, data) {
      if (battle) return battle.receive(from, type, data);
      early.push([from, type, data]);
      if (from === peer.id) resolveReady(true);
    },
  });

  const ok = await ready;
  clearTimeout(timeoutTimer);
  if (!ok || signal.aborted) {
    room.close();
    return null;
  }
  battle = new CpuBattleEngine(stickers, matchId, me, mode, onlineMatchEvents, peer, room);
  battle.onMembers(members);
  for (const m of early) battle.receive(...m);
  return battle;
}

/** みんなで乱戦（3〜15 人）の 2 分割＋観戦グリッド部屋を開く */
async function openMultiSplitMatch(
  online: boolean,
  matchId: string,
  me: Member,
  players: Member[],
  mode: CpuMode,
  signal: AbortSignal,
) {
  let battle: MultiSplitBattleEngine | null = null;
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
      settleTimer = setTimeout(() => resolveReady(true), BRAWL_SETTLE_MS);
    }
  };

  room = await joinRoom(online, `brawl-${mode}-${matchId}`, me, {
    onMembers(list) {
      members = list;
      battle?.onMembers(list);
      for (const m of list) markSeen(m.id);
    },
    onMessage(from, type, data) {
      if (battle) return battle.receive(from, type, data);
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
  battle = new MultiSplitBattleEngine(stickers, matchId, me, players, mode, room, onlineMatchEvents);
  battle.onMembers(members);
  for (const m of early) battle.receive(...m);
  return battle;
}

export default function Game() {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [online, setOnline] = useState<boolean | null>(null);
  const [waiting, setWaiting] = useState<{ code: string | null; kind: MatchKind } | null>(null);
  const [brawl, setBrawl] = useState<BrawlWaiting | null>(null);
  const [chaosWaiting, setChaosWaiting] = useState<ChaosWaiting | null>(null);
  const [cpuChaosRules, setCpuChaosRules] = useState<ChaosRules>(() => defaultChaosRules());
  const [match, setMatch] = useState<Match | null>(null);
  const [cpuBattle, setCpuBattle] = useState<CpuBattleEngine | null>(null);
  const [multiSplitBattle, setMultiSplitBattle] = useState<MultiSplitBattleEngine | null>(null);
  const [itokenGame, setItokenGame] = useState<ItokenGameEngine | null>(null);
  const [keshipinGame, setKeshipinGame] = useState<KeshipinEngine | null>(null);
  const [keshiFighter, setKeshiFighter] = useState<KeshiFighter>(() => singleFighter(0));
  const [error, setError] = useState("");
  const [screen, setScreen] = useState<Screen>("home");
  const [rankingTab, setRankingTab] = useState<RankingTab>("tower");
  const wallet = useWallet();
  const [bonus, setBonus] = useState(0);
  const desktop = useDesktop();
  const install = useInstall();
  // 新しい版が出ていたら、タイトル画面で何もしていないときに読み込み直す
  useAutoUpdate(
    !match &&
      !cpuBattle &&
      !multiSplitBattle &&
      !itokenGame &&
      !keshipinGame &&
      !waiting &&
      !brawl &&
      !chaosWaiting &&
      screen === "home",
  );
  const [copied, setCopied] = useState(false);
  const search = useRef<AbortController | null>(null);
  const lobby = useRef<BrawlLobby | null>(null);
  const chaosLobby = useRef<ChaosLobby | null>(null);

  useEffect(() => {
    const stop = initSound();
    // ブラウザにしかない情報なので、最初の表示のあとで反映する
    /* eslint-disable react-hooks/set-state-in-effect */
    setName(localStorage.getItem(NAME_KEY) ?? "");
    const savedCustom = loadSavedFighter(stickers, () => true);
    if (savedCustom) {
      setKeshiFighter(savedCustom);
    } else {
      const savedKeshiName = localStorage.getItem(KESHI_STICKER_KEY) ?? "";
      const savedKeshiIdx = stickers.findIndex((s) => s.name === savedKeshiName);
      if (savedKeshiIdx >= 0) setKeshiFighter(singleFighter(savedKeshiIdx));
    }
    const params = new URLSearchParams(location.search);
    const invitedBrawl = params.get("brawl") ?? "";
    const invitedChaos = params.get("chaos") ?? "";
    const invitedItoken = params.get("itoken") ?? "";
    const invitedKeshipin = params.get("keshipin") ?? "";
    const invitedRace = params.get("race") ?? "";
    const invitedEndurance = params.get("endurance") ?? "";
    const invitedRoom = params.get("room") ?? "";
    if (invitedBrawl) {
      setCode(invitedBrawl);
      setScreen("brawl");
    } else if (invitedChaos) {
      setCode(invitedChaos);
      setScreen("chaos-friend");
    } else if (invitedItoken) {
      setCode(invitedItoken);
      setScreen("itoken-friend");
    } else if (invitedKeshipin) {
      setCode(invitedKeshipin);
      setScreen("keshipin-friend");
    } else if (invitedRace) {
      setCode(invitedRace);
      setScreen("race-friend");
    } else if (invitedEndurance) {
      setCode(invitedEndurance);
      setScreen("endurance-friend");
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
      if (
        localStorage.getItem(WELCOME_KEY) ||
        invitedBrawl ||
        invitedChaos ||
        invitedItoken ||
        invitedKeshipin ||
        invitedRace ||
        invitedEndurance ||
        invitedRoom
      )
        return;
      setScreen((s) => (s === "home" ? "welcome" : s));
    });
    return () => {
      stop();
      search.current?.abort();
      lobby.current?.close();
      chaosLobby.current?.close();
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

  const cleanName = name.trim().slice(0, 12);
  const hasValidName = cleanName.length > 0 && cleanName !== "名無し";

  const requirePlayer = (): Member | null => {
    const trimmed = saveName(name);
    if (!trimmed || trimmed === "名無し") {
      setError("なまえを入力してください（「名無し」は使えません）");
      return null;
    }
    const wins = getCpuWins();
    return {
      id: createId(),
      name: trimmed,
      crown: wins > 0 ? wins : undefined,
    };
  };

  async function start(roomCode: string | null, kind: MatchKind = "room") {
    const me = requirePlayer();
    if (!me) return;
    search.current?.abort();
    lobby.current?.close();
    lobby.current = null;
    setBrawl(null);
    const controller = new AbortController();
    search.current = controller;
    const { signal } = controller;
    setError("");
    setCopied(false);
    setWaiting({ code: roomCode, kind });
    try {
      const useAbly = await isOnline();
      setOnline(useAbly);
      const prefix = kind === "room" ? "" : `${kind}-`;
      const pool = roomCode ? `${prefix}code-${encodeURIComponent(roomCode)}` : `${prefix}lobby`;
      while (!signal.aborted) {
        const { matchId, peer } = await findOpponent(useAbly, pool, me, signal);
        if (kind === "room") {
          const found = await openMatch(useAbly, matchId, me, [me, peer], signal);
          if (!found) continue;
          setMatch(found);
          setWaiting(null);
          return;
        }
        if (kind === "itoken") {
          const found = await openItokenMatch(useAbly, matchId, me, peer, signal);
          if (!found) continue;
          setItokenGame(found);
          setWaiting(null);
          return;
        }
        if (kind === "keshipin") {
          const found = await openKeshipinMatch(
            useAbly,
            matchId,
            me,
            peer,
            getActiveKeshiFighter(),
            signal,
          );
          if (!found) continue;
          setKeshipinGame(found);
          setWaiting(null);
          return;
        }
        const found = await openSplitMatch(useAbly, matchId, me, peer, kind, signal);
        if (!found) continue;
        setCpuBattle(found);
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
      if (payload.mode === "classic") {
        const found = await openMatch(useAbly, payload.matchId, me, payload.players, signal);
        if (signal.aborted) return;
        if (!found) {
          setBrawl(null);
          setError("対戦部屋に入れませんでした。もう一度試してください");
          return;
        }
        setMatch(found);
        setBrawl(null);
        return;
      }

      const found = await openMultiSplitMatch(
        useAbly,
        payload.matchId,
        me,
        payload.players,
        payload.mode,
        signal,
      );
      if (signal.aborted) return;
      if (!found) {
        setBrawl(null);
        setError("対戦部屋に入れませんでした。もう一度試してください");
        return;
      }
      setMultiSplitBattle(found);
      setBrawl(null);
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      setBrawl(null);
      setError("通信サーバーに接続できませんでした。少し待ってからもう一度試してください");
    }
  }

  async function enterBrawl(roomCode: string) {
    const me = requirePlayer();
    if (!me) return;
    search.current?.abort();
    lobby.current?.close();
    lobby.current = null;
    const controller = new AbortController();
    search.current = controller;
    const { signal } = controller;
    setError("");
    setCopied(false);
    setBrawl({
      code: roomCode,
      me,
      members: [me],
      hostId: me.id,
      mode: "classic",
      online: false,
      starting: false,
    });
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
        onMode(mode) {
          if (signal.aborted) return;
          setBrawl((prev) => (prev ? { ...prev, mode } : prev));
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
    void fetchItokenRanking();
  }

  function playSolo() {
    const me = requirePlayer();
    if (!me) {
      setScreen("home");
      return;
    }
    setMatch(new Match(stickers, createId(), me, [], null, practice));
  }

  async function launchChaosMatch(
    useAbly: boolean,
    me: Member,
    payload: ChaosStart,
    signal: AbortSignal,
  ) {
    chaosLobby.current?.close();
    chaosLobby.current = null;
    setChaosWaiting((prev) => (prev ? { ...prev, starting: true } : prev));
    try {
      const found = await openMatch(useAbly, payload.matchId, me, payload.players, signal, payload.rules);
      if (signal.aborted) return;
      if (!found) {
        setChaosWaiting(null);
        setError("対戦部屋に入れませんでした。もう一度試してください");
        return;
      }
      setMatch(found);
      setChaosWaiting(null);
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      setChaosWaiting(null);
      setError("通信サーバーに接続できませんでした。少し待ってからもう一度試してください");
    }
  }

  async function enterChaos(roomCode: string) {
    const me = requirePlayer();
    if (!me) return;
    search.current?.abort();
    lobby.current?.close();
    lobby.current = null;
    chaosLobby.current?.close();
    chaosLobby.current = null;
    const controller = new AbortController();
    search.current = controller;
    const { signal } = controller;
    setError("");
    setCopied(false);
    setChaosWaiting({
      code: roomCode,
      me,
      members: [me],
      hostId: me.id,
      rules: defaultChaosRules(),
      online: false,
      starting: false,
    });
    try {
      const useAbly = await isOnline();
      if (signal.aborted) return;
      setOnline(useAbly);
      setChaosWaiting((prev) => (prev ? { ...prev, online: useAbly } : prev));

      const joined = await joinChaosLobby(useAbly, roomCode, me, {
        onMembers(members, hostId, full) {
          if (signal.aborted) return;
          if (full) {
            controller.abort();
            chaosLobby.current?.close();
            chaosLobby.current = null;
            setChaosWaiting(null);
            setError("この部屋はすでに 2 人揃っています");
            return;
          }
          setChaosWaiting((prev) => (prev ? { ...prev, members, hostId } : prev));
        },
        onRules(rules) {
          if (signal.aborted) return;
          setChaosWaiting((prev) => (prev ? { ...prev, rules } : prev));
        },
        onStart(payload) {
          if (signal.aborted) return;
          void launchChaosMatch(useAbly, me, payload, signal);
        },
      });
      if (signal.aborted) {
        joined.close();
        return;
      }
      chaosLobby.current = joined;
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      controller.abort();
      setChaosWaiting(null);
      setError("通信サーバーに接続できませんでした。少し待ってからもう一度試してください");
    }
  }

  async function startChaosRoomMatch() {
    if (!chaosWaiting || !chaosLobby.current || chaosWaiting.starting) return;
    const controller = search.current;
    if (!controller || controller.signal.aborted) return;
    setChaosWaiting((prev) => (prev ? { ...prev, starting: true } : prev));
    try {
      const payload = await chaosLobby.current.start();
      if (!payload) {
        setChaosWaiting((prev) => (prev ? { ...prev, starting: false } : prev));
        return;
      }
      await launchChaosMatch(chaosWaiting.online, chaosWaiting.me, payload, controller.signal);
    } catch (e) {
      if (controller.signal.aborted) return;
      console.error(e);
      setChaosWaiting(null);
      setError("対戦を開始できませんでした。もう一度試してください");
    }
  }

  function startChaosCpu() {
    const me = requirePlayer();
    if (!me) {
      setScreen("home");
      return;
    }
    setMatch(
      new Match(stickers, createId(), me, [me, CHAOS_CPU_MEMBER], null, onlineMatchEvents, cpuChaosRules),
    );
  }

  function startItokenSolo() {
    const me = requirePlayer();
    if (!me) {
      setScreen("home");
      return;
    }
    setItokenGame(new ItokenGameEngine(stickers, createId(), me, practice));
  }

  function getActiveKeshiFighter(): KeshiFighter {
    if (
      keshiFighter.length > 0 &&
      keshiFighter.every((p) => stickers[p.sticker] && hasSticker(wallet, stickers[p.sticker].name))
    ) {
      return keshiFighter;
    }
    return singleFighter(0);
  }

  function startKeshipinCpu() {
    const me = requirePlayer();
    if (!me) {
      setScreen("home");
      return;
    }
    setKeshipinGame(new KeshipinEngine(stickers, me, getActiveKeshiFighter(), onlineMatchEvents));
  }

  function selectKeshiSticker(idx: number) {
    const s = stickers[idx];
    if (!s || !hasSticker(wallet, s.name)) return;
    const next = singleFighter(idx);
    setKeshiFighter(next);
    saveCustomFighter(next);
    localStorage.setItem(KESHI_STICKER_KEY, s.name);
  }

  function saveFusedFighter(fighter: KeshiFighter) {
    setKeshiFighter(fighter);
    saveCustomFighter(fighter);
    setScreen("hachamecha-keshipin");
  }

  function cancel() {
    search.current?.abort();
    lobby.current?.close();
    lobby.current = null;
    chaosLobby.current?.close();
    chaosLobby.current = null;
    setWaiting(null);
    setBrawl(null);
    setChaosWaiting(null);
  }

  function startCpu(mode: CpuMode) {
    const me = requirePlayer();
    if (!me) {
      setScreen("home");
      return;
    }
    setCpuBattle(new CpuBattleEngine(stickers, createId(), me, mode, cpuMatchEvents));
  }

  function exit() {
    match?.leave();
    cpuBattle?.leave();
    multiSplitBattle?.leave();
    itokenGame?.leave();
    keshipinGame?.close();
    setMatch(null);
    setCpuBattle(null);
    setMultiSplitBattle(null);
    setItokenGame(null);
    setKeshipinGame(null);
    playTrack("title");
  }

  async function copyInvite(
    param: "room" | "brawl" | "race" | "endurance" | "chaos" | "itoken" | "keshipin",
    roomCode: string,
  ) {
    const url = `${location.origin}/?${param}=${encodeURIComponent(roomCode)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      prompt("このリンクを相手に送ってください", url);
    }
  }

  const soundButton = <SoundControl />;

  if (keshipinGame) return <Keshipin engine={keshipinGame} onExit={exit} />;
  if (itokenGame) return <ItokenGame game={itokenGame} onExit={exit} soundButton={soundButton} />;
  if (multiSplitBattle)
    return <MultiSplitBattle battle={multiSplitBattle} onExit={exit} soundButton={soundButton} />;
  if (cpuBattle) return <CpuBattle battle={cpuBattle} onExit={exit} soundButton={soundButton} />;
  if (match) return <Battle match={match} onExit={exit} soundButton={soundButton} />;

  const cleanCode = code.normalize("NFKC").trim().slice(0, 20);
  const isBrawlHost = brawl !== null && brawl.hostId === brawl.me.id;
  const isChaosHost = chaosWaiting !== null && chaosWaiting.hostId === chaosWaiting.me.id;
  return (
    <main
      className={`title ${desktop ? "desktop" : "mobile"} ${screen === "gacha" || screen === "sticker-gacha" ? "gacha-open" : ""}`}
    >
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
        {screen !== "gacha" &&
          screen !== "sticker-gacha" &&
          screen !== "hachamecha-keshipin" &&
          screen !== "keshipin-fusion" &&
          screen !== "ranking" && (
          <h1>
            <span>いとけん</span>
            <span>タワーバトル</span>
          </h1>
        )}

        {chaosWaiting ? (
          <section className="card chaos-lobby" aria-live="polite">
            <div className="brawl-head">
              <h2>ハチャメチャ「{chaosWaiting.code}」</h2>
              <span className="brawl-count">{chaosWaiting.members.length} / 2 人</span>
            </div>
            <ul className="brawl-roster">
              {chaosWaiting.members.map((m) => (
                <li key={m.id} className={m.id === chaosWaiting.me.id ? "me" : ""}>
                  <span>{m.name}</span>
                  {m.id === chaosWaiting.hostId && <b className="badge host">ホスト</b>}
                  {m.id === chaosWaiting.me.id && <b className="badge">あなた</b>}
                </li>
              ))}
            </ul>
            {chaosWaiting.members.length < 2 ? (
              <>
                <p className="hint">相手が同じ合言葉で入ると特殊ルールを選んで始められます。</p>
                <button className="small" onClick={() => copyInvite("chaos", chaosWaiting.code)}>
                  {copied ? "コピーしました" : "招待リンクをコピー"}
                </button>
              </>
            ) : (
              <>
                <div className="chaos-toggle-list">
                  <p className="hint">
                    {isChaosHost ? "特殊ルールをオン／オフして開始！" : "ホストが特殊ルールを選んでいます…"}
                  </p>
                  {CHAOS_RULES.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={`chaos-toggle ${chaosWaiting.rules[r.id] ? "on" : ""}`}
                      disabled={!isChaosHost || chaosWaiting.starting}
                      onClick={() =>
                        chaosLobby.current?.setRules({
                          ...chaosWaiting.rules,
                          [r.id]: !chaosWaiting.rules[r.id],
                        })
                      }
                    >
                      <span>
                        <b>{r.label}</b>
                        <small>{r.desc}</small>
                      </span>
                      <i className="toggle-pill">{chaosWaiting.rules[r.id] ? "ON" : "OFF"}</i>
                    </button>
                  ))}
                </div>
                {isChaosHost ? (
                  <button
                    className="big brawl-start"
                    disabled={chaosWaiting.starting}
                    onClick={startChaosRoomMatch}
                  >
                    {chaosWaiting.starting ? "準備しています…" : "対戦を始める"}
                  </button>
                ) : (
                  <p className="hint">
                    {chaosWaiting.starting ? "対戦を始めています…" : "ホストの開始を待っています…"}
                  </p>
                )}
              </>
            )}
            <button className="plain" onClick={cancel}>
              やめる
            </button>
          </section>
        ) : brawl ? (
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
            <div className="brawl-modes">
              <p className="hint">{isBrawlHost ? "ルールを選ぶ" : "選択中のルール"}</p>
              <div className="brawl-mode-list">
                {(
                  [
                    { id: "classic", label: "通常", desc: "1 つのタワーを交互に積む", pc: false },
                    {
                      id: "race",
                      label: "急がば回れ",
                      desc: `全員同時・先に ${RACE_GOAL_HEIGHT}m 到達`,
                      pc: true,
                    },
                    { id: "endurance", label: "耐久モード", desc: "全員同時・1 手ずつ脱落戦", pc: true },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`brawl-mode-btn ${brawl.mode === item.id ? "selected" : ""}`}
                    disabled={!isBrawlHost || brawl.starting}
                    onClick={() => lobby.current?.setMode(item.id)}
                  >
                    <span>
                      {item.label}
                      {item.pc && <b className="pc-badge">PC版推奨</b>}
                    </span>
                    <small>{item.desc}</small>
                  </button>
                ))}
              </div>
            </div>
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
            <h2>
              {waiting.kind === "race"
                ? "急がば回れ："
                : waiting.kind === "endurance"
                  ? "耐久："
                  : waiting.kind === "itoken"
                    ? "いとけんゲーム："
                    : waiting.kind === "keshipin"
                      ? "けしピンバトル："
                      : ""}
              {waiting.code ? `合言葉「${waiting.code}」で待っています` : "対戦相手を探しています"}
            </h2>
            <p>{waiting.code ? "相手が同じ合言葉を入れると始まります。" : "見つかるとすぐに始まります。"}</p>
            {waiting.code && (
              <button className="small" onClick={() => copyInvite(waiting.kind, waiting.code!)}>
                {copied ? "コピーしました" : "招待リンクをコピー"}
              </button>
            )}
            <button className="plain" onClick={cancel}>
              やめる
            </button>
          </section>
        ) : screen === "gacha" ? (
          <Gacha onClose={() => setScreen("home")} />
        ) : screen === "sticker-gacha" ? (
          <StickerGacha onClose={() => setScreen("hachamecha-keshipin")} />
        ) : screen === "keshipin-fusion" ? (
          <KeshiFusion
            initial={getActiveKeshiFighter()}
            onSave={saveFusedFighter}
            onClose={() => setScreen("hachamecha-keshipin")}
          />
        ) : screen === "ranking" ? (
          <Ranking
            initialTab={rankingTab}
            onClose={() => setScreen("home")}
            onPlayTower={playSolo}
            onPlayItoken={startItokenSolo}
          />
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
        ) : screen === "hachamecha" ? (
          <section className="card">
            <h2>ハチャメチャモード</h2>
            <button className="choice" onClick={() => setScreen("hachamecha-tower")}>
              いとけんタワーバトル（特殊ルール）
              <small>重力・氷の床・スーパーボール・地震など特殊ルールを自由にオン／オフ！</small>
            </button>
            <button className="choice" onClick={() => setScreen("hachamecha-itoken")}>
              いとけんゲーム
              <small>スイカゲーム風！同じステッカーを合体させて最大進化を目指せ！</small>
            </button>
            <button className="choice" onClick={() => setScreen("hachamecha-keshipin")}>
              けしピンバトル
              <small>ステッカーを引っ張って回転をかけて相手を机から落とせ！（2本先取）</small>
            </button>
            <button className="plain" onClick={() => setScreen("home")}>
              もどる
            </button>
          </section>
        ) : screen === "hachamecha-tower" ? (
          <section className="card">
            <h2>ハチャメチャ・タワーバトル</h2>
            <button className="choice" onClick={() => setScreen("chaos-friend")}>
              友達と対戦（合言葉）
              <small>2 人揃ってから特殊ルールをオン／オフしてスタート</small>
            </button>
            <button className="choice" onClick={() => setScreen("chaos-cpu-setup")}>
              CPU と対戦
              <small>特殊ルールを自由に組み合わせて CPU に挑む</small>
            </button>
            <button className="plain" onClick={() => setScreen("hachamecha")}>
              もどる
            </button>
          </section>
        ) : screen === "chaos-cpu-setup" ? (
          <section className="card chaos-lobby">
            <h2>特殊ルールを選ぶ（CPU戦）</h2>
            <div className="chaos-toggle-list">
              {CHAOS_RULES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`chaos-toggle ${cpuChaosRules[r.id] ? "on" : ""}`}
                  onClick={() =>
                    setCpuChaosRules((prev) => ({ ...prev, [r.id]: !prev[r.id] }))
                  }
                >
                  <span>
                    <b>{r.label}</b>
                    <small>{r.desc}</small>
                  </span>
                  <i className="toggle-pill">{cpuChaosRules[r.id] ? "ON" : "OFF"}</i>
                </button>
              ))}
            </div>
            <button className="big brawl-start" onClick={startChaosCpu}>
              対戦を始める
            </button>
            <button className="plain" onClick={() => setScreen("hachamecha-tower")}>
              もどる
            </button>
          </section>
        ) : screen === "hachamecha-itoken" ? (
          <section className="card">
            <h2>いとけんゲーム</h2>
            <button className="choice" onClick={startItokenSolo}>
              1 人で遊ぶ（ハイスコア挑戦）
              <small>同じステッカーを合体させて最高スコアを目指せ！</small>
            </button>
            <button className="choice" onClick={() => setScreen("itoken-friend")}>
              友達と対戦（合言葉）
              <small>最大ステッカー先取！オーバー時はスコア勝負</small>
            </button>
            <button
              className="small"
              onClick={() => {
                setRankingTab("itoken");
                setScreen("ranking");
              }}
            >
              いとけんゲームランキングを見る
            </button>
            <button className="plain" onClick={() => setScreen("hachamecha")}>
              もどる
            </button>
          </section>
        ) : screen === "hachamecha-keshipin" ? (
          <KeshipinLobby
            activeFighter={getActiveKeshiFighter()}
            onSelectSingle={selectKeshiSticker}
            onOpenFusion={() => setScreen("keshipin-fusion")}
            onOpenGacha={() => setScreen("sticker-gacha")}
            onStartCpu={startKeshipinCpu}
            onStartFriend={() => setScreen("keshipin-friend")}
            onBack={() => setScreen("hachamecha")}
          />
        ) : screen === "solo" ? (
          <section className="card">
            <h2>1人で遊ぶ</h2>
            <button className="choice" onClick={playSolo}>
              ひとりで積み上げ
              <small>何個積めるか挑戦！ランキング・コイン対応</small>
            </button>
            <button className="choice" onClick={() => startCpu("race")}>
              CPU 戦：急がば回れモード
              <small>ランダム地形・先に {RACE_GOAL_HEIGHT}m 到達で勝ち（撃破で 👑）</small>
            </button>
            <button className="choice" onClick={() => startCpu("endurance")}>
              CPU 戦：耐久モード
              <small>ランダム地形・落とさず耐え抜けば勝ち（撃破で 👑）</small>
            </button>
            <button className="plain" onClick={() => setScreen("home")}>
              もどる
            </button>
          </section>
        ) : screen === "versus" ? (
          <section className="card">
            <h2>誰かと遊ぶ</h2>
            <button className="choice" onClick={() => start(null, "room")}>
              だれかと（1対1）
              <small>今待っている人と交互に積んで対戦</small>
            </button>
            <button className="choice" onClick={() => setScreen("friend")}>
              友達と（1対1）
              <small>同じ合言葉を入れた人と対戦</small>
            </button>
            <button className="choice" onClick={() => setScreen("brawl")}>
              みんなで乱戦（最大 {MAX_BRAWL_PLAYERS} 人）
              <small>合言葉の部屋に集まって通常 / 急がば回れ / 耐久で対戦</small>
            </button>
            <button className="choice" onClick={() => setScreen("race-multi")}>
              急がば回れモード（2 分割）
              <small>何度落としても OK！先に {RACE_GOAL_HEIGHT}m 到達した方が勝ち</small>
            </button>
            <button className="choice" onClick={() => setScreen("endurance-multi")}>
              耐久モード（2 分割）
              <small>ランダム地形・1 手ずつ同じ個数を積んで耐久勝負</small>
            </button>
            <button className="plain" onClick={() => setScreen("home")}>
              もどる
            </button>
          </section>
        ) : screen === "race-multi" || screen === "endurance-multi" ? (
          <section className="card">
            <h2>{screen === "race-multi" ? "急がば回れモード（マルチ）" : "耐久モード（マルチ）"}</h2>
            <button
              className="choice"
              onClick={() => start(null, screen === "race-multi" ? "race" : "endurance")}
            >
              だれかと
              <small>今待っている人と自動でつながる</small>
            </button>
            <button
              className="choice"
              onClick={() => setScreen(screen === "race-multi" ? "race-friend" : "endurance-friend")}
            >
              友達と（合言葉）
              <small>同じ合言葉を入れた人とつながる</small>
            </button>
            <button className="plain" onClick={() => setScreen("versus")}>
              もどる
            </button>
          </section>
        ) : screen === "friend" ||
          screen === "brawl" ||
          screen === "chaos-friend" ||
          screen === "itoken-friend" ||
          screen === "keshipin-friend" ||
          screen === "race-friend" ||
          screen === "endurance-friend" ? (
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!cleanCode) return;
              if (screen === "brawl") void enterBrawl(cleanCode);
              else if (screen === "chaos-friend") void enterChaos(cleanCode);
              else if (screen === "itoken-friend") void start(cleanCode, "itoken");
              else if (screen === "keshipin-friend") void start(cleanCode, "keshipin");
              else if (screen === "race-friend") void start(cleanCode, "race");
              else if (screen === "endurance-friend") void start(cleanCode, "endurance");
              else void start(cleanCode, "room");
            }}
          >
            <h2>
              {screen === "brawl"
                ? `みんなで乱戦（最大 ${MAX_BRAWL_PLAYERS} 人）`
                : screen === "chaos-friend"
                  ? "ハチャメチャ・タワーバトル"
                  : screen === "itoken-friend"
                    ? "いとけんゲーム（友達と）"
                    : screen === "keshipin-friend"
                      ? "けしピンバトル（友達と）"
                      : screen === "race-friend"
                        ? "急がば回れ（友達と）"
                        : screen === "endurance-friend"
                          ? "耐久モード（友達と）"
                          : "友達と対戦"}
            </h2>
            <label>
              なまえ
              <input
                value={name}
                maxLength={12}
                placeholder="なまえを入力"
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError("");
                }}
              />
            </label>
            <label>
              合言葉
              <input value={code} maxLength={20} placeholder="例：ゼミ室" onChange={(e) => setCode(e.target.value)} />
            </label>
            {!hasValidName && (
              <p className="hint">なまえを入力すると部屋に入れます（「名無し」は使えません）</p>
            )}
            <button className="small" disabled={!cleanCode || !hasValidName}>
              部屋に入る
            </button>
            <button
              type="button"
              className="plain"
              onClick={() =>
                setScreen(
                  screen === "race-friend"
                    ? "race-multi"
                    : screen === "endurance-friend"
                      ? "endurance-multi"
                      : screen === "chaos-friend"
                        ? "hachamecha-tower"
                        : screen === "itoken-friend"
                          ? "hachamecha-itoken"
                          : screen === "keshipin-friend"
                            ? "hachamecha-keshipin"
                            : "versus",
                )
              }
            >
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
                placeholder="なまえを入力"
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError("");
                }}
                onBlur={() => saveName(name)}
              />
            </label>
            {!hasValidName && (
              <p className="note">なまえを入力すると遊べます（「名無し」は使えません）</p>
            )}
            <div className="play-pair">
              <button className="play" disabled={!hasValidName} onClick={() => setScreen("versus")}>
                <span>
                  <PlayIcon />
                </span>
                誰かと遊ぶ
              </button>
              <button className="play solo-play" disabled={!hasValidName} onClick={() => setScreen("solo")}>
                <span>
                  <PlayIcon />
                </span>
                1人で遊ぶ
              </button>
            </div>
            <button
              className="big hachamecha-btn"
              disabled={!hasValidName}
              onClick={() => setScreen("hachamecha")}
            >
              ハチャメチャモード
            </button>
            <div className="more">
              <button className="small" onClick={() => setScreen("gacha")}>
                スタンプガチャ
              </button>
              <button
                className="small"
                onClick={() => {
                  setRankingTab("tower");
                  setScreen("ranking");
                }}
              >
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
