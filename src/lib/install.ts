import { useSyncExternalStore } from "react";

/** Chrome（Android）が出す「インストールできます」の合図。標準の型にまだないので自分で書く */
type InstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/**
 * ios：共有メニューから追加する（ボタンで直接は追加できない）
 * android：インストール画面を出せるか、ブラウザのメニューから追加する
 * null：パソコンや、すでにホーム画面から開いているときは案内しない
 */
export type InstallState = { platform: "ios" | "android" | null; canPrompt: boolean };

const NONE: InstallState = { platform: null, canPrompt: false };
const listeners = new Set<() => void>();
let deferred: InstallPromptEvent | null = null;
let installed = false;
let cache: InstallState = NONE;

/** ホーム画面のアイコンから開いているか */
export function isStandalone(): boolean {
  return (
    matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function detect(): InstallState["platform"] {
  if (installed || isStandalone()) return null;
  const ua = navigator.userAgent;
  // iPad は Mac と同じ名乗りをするので、タッチできるかで見分ける
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  return null;
}

function read(): InstallState {
  const platform = detect();
  const canPrompt = platform === "android" && deferred !== null;
  if (platform !== cache.platform || canPrompt !== cache.canPrompt) cache = { platform, canPrompt };
  return cache;
}

const notify = () => listeners.forEach((f) => f());

// 合図は画面を描く前に来ることがあるので、読み込んだ時点で待ち受ける
if (typeof window !== "undefined") {
  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  addEventListener("appinstalled", () => {
    installed = true;
    deferred = null;
    notify();
  });
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export const useInstall = () => useSyncExternalStore(subscribe, read, () => NONE);

/** Android のインストール画面を出す。出せなかったら false */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  deferred = null;
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === "accepted") installed = true;
  notify();
  return true;
}
