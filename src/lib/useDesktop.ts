import { useSyncExternalStore } from "react";

// 幅だけでなくマウスの有無も見て、大きなタブレットにはスマホ用の画面を出す
const QUERY = "(min-width: 900px) and (min-height: 480px) and (hover: hover) and (pointer: fine)";

function subscribe(onChange: () => void) {
  const media = matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useDesktop() {
  return useSyncExternalStore(
    subscribe,
    () => matchMedia(QUERY).matches,
    () => false,
  );
}
