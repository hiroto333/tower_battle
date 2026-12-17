import { useEffect, useRef } from "react";

/** この画面を作ったときの版 */
const CURRENT = process.env.APP_VERSION;
const CHECK_INTERVAL = 5 * 60_000;
/** 読み込み直したのに古いままだったとき、同じ版のために何度も読み込み直さないよう覚えておく */
const RELOADED_KEY = "itoken-reloaded-for";

async function latestVersion(): Promise<string | null> {
  try {
    const res = await fetch("/api/version", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === "string" ? data.version : null;
  } catch {
    return null;
  }
}

/**
 * 新しい版が公開されていたら、読み込み直して最新にする。
 * ホーム画面に置いたアプリは閉じないかぎり開きっぱなしなので、画面に戻ってきたときと数分ごとに確かめる。
 * 対戦中などに読み込み直すと困るので、idle（タイトル画面で何もしていない）のときだけ読み込み直す。
 */
export function useAutoUpdate(idle: boolean) {
  const idleRef = useRef(idle);
  const newer = useRef<string | null>(null);

  const reloadIfIdle = () => {
    const target = newer.current;
    if (!target || !idleRef.current) return;
    // 名前などを入力している途中なら、次の機会にする
    if (document.activeElement instanceof HTMLInputElement) return;
    if (sessionStorage.getItem(RELOADED_KEY) === target) return;
    sessionStorage.setItem(RELOADED_KEY, target);
    location.reload();
  };
  const reloadRef = useRef(reloadIfIdle);

  useEffect(() => {
    idleRef.current = idle;
    reloadRef.current = reloadIfIdle;
    if (idle) reloadIfIdle();
  });

  useEffect(() => {
    let active = true;
    const check = async () => {
      if (document.hidden) return;
      const latest = await latestVersion();
      if (!active || !latest || latest === CURRENT) return;
      newer.current = latest;
      reloadRef.current();
    };
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    void check();
    const timer = setInterval(check, CHECK_INTERVAL);
    document.addEventListener("visibilitychange", onVisible);
    addEventListener("focus", onVisible);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      removeEventListener("focus", onVisible);
    };
  }, []);
}
