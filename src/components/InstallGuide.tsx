"use client";

import type { ReactNode } from "react";
import { AddSquareIcon, MenuDotsIcon, ShareIcon } from "./icons";

type Props = {
  platform: "ios" | "android";
  onClose: () => void;
};

const STEPS: Record<Props["platform"], ReactNode[]> = {
  ios: [
    <>
      画面の下にある共有ボタン <ShareIcon /> を押します（見つからないときは「…」の中にあります）
    </>,
    <>
      メニューを下に動かして「ホーム画面に追加」 <AddSquareIcon /> を押します
    </>,
    <>右上の「追加」を押します</>,
  ],
  android: [
    <>
      右上のメニュー <MenuDotsIcon /> を押します
    </>,
    <>「ホーム画面に追加」か「アプリをインストール」を押します</>,
    <>「インストール」か「追加」を押します</>,
  ],
};

/** ホーム画面に置く手順。iPhone はボタンから直接追加できないので、手順を見せる */
export default function InstallGuide({ platform, onClose }: Props) {
  return (
    <section className="card install-guide">
      <h2>ホーム画面に追加</h2>
      <p className="hint">アイコンからすぐ開けて、ブラウザの枠のない全画面で遊べます。</p>
      <ol>
        {STEPS[platform].map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      <p className="hint">
        {platform === "ios"
          ? "Safari で開いているときの手順です。"
          : "Chrome で開いているときの手順です。ほかのブラウザでも、メニューに同じ項目があります。"}
      </p>
      <button type="button" className="plain" onClick={onClose}>
        もどる
      </button>
    </section>
  );
}
