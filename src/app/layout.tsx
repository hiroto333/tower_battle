import type { Metadata, Viewport } from "next";
import { Mochiy_Pop_One } from "next/font/google";
import "./globals.css";

const pop = Mochiy_Pop_One({ weight: "400", preload: false, variable: "--pop" });

export const metadata: Metadata = {
  title: "いとけんタワーバトル",
  description: "研究室メンバーのステッカーを交互に積む、オンライン対戦ゲーム",
  robots: { index: false, follow: false },
  icons: {
    icon: { url: "/icons/icon-192.png", type: "image/png", sizes: "192x192" },
    apple: { url: "/icons/apple-icon.png", sizes: "180x180" },
  },
  // iPhone でホーム画面から開いたとき、ブラウザの枠を出さずに全画面で表示する
  appleWebApp: { title: "いとけんタワー", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#27bdf2",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja" className={pop.variable}>
      <body>{children}</body>
    </html>
  );
}
