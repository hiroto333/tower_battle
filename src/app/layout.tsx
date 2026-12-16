import type { Metadata, Viewport } from "next";
import { Yusei_Magic } from "next/font/google";
import "./globals.css";

const marker = Yusei_Magic({ weight: "400", preload: false, variable: "--marker" });

export const metadata: Metadata = {
  title: "いとけんタワーバトル",
  description: "研究室メンバーのステッカーを交互に積む、オンライン対戦ゲーム",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f6faf8",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja" className={marker.variable}>
      <body>{children}</body>
    </html>
  );
}
