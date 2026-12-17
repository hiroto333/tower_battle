import type { MetadataRoute } from "next";

/** ホーム画面に追加したときの名前・アイコン・色。アイコンは scripts/build-assets.mjs が作る */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "いとけんタワーバトル",
    short_name: "いとけんタワー",
    description: "研究室メンバーのステッカーを交互に積む、オンライン対戦ゲーム",
    lang: "ja",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#27bdf2",
    theme_color: "#27bdf2",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
