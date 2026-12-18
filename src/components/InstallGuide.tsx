"use client";

import { useState, type ReactNode } from "react";
import { useAccount } from "@/lib/wallet";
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
  const account = useAccount();
  const [copied, setCopied] = useState(false);

  async function copyCode() {
    if (!account.transferCode) return;
    try {
      await navigator.clipboard.writeText(account.transferCode);
      setCopied(true);
    } catch {
      prompt("この引き継ぎコードを控えてください", account.transferCode);
    }
  }

  return (
    <section className="card install-guide">
      <h2>ホーム画面に追加</h2>
      <p className="hint">アイコンからすぐ開けて、ブラウザの枠のない全画面で遊べます。</p>
      <ol>
        {STEPS[platform].map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      {platform === "ios" && (
        <div className="transfer-box">
          <p className="hint">
            iPhone では、ホーム画面のアプリと Safari でデータが別になります。
            {account.transferCode
              ? "追加したアプリを開いたら、このコードを入れると今のコイン・スタンプ・記録で続きから遊べます。"
              : account.status === "loading"
                ? "引き継ぎコードを読み込んでいます…"
                : "今のコインやスタンプは、追加したアプリには移せません。"}
          </p>
          {account.transferCode && (
            <>
              <p className="transfer-code">{account.transferCode}</p>
              <button type="button" className="small" onClick={copyCode}>
                {copied ? "コピーしました" : "コードをコピー"}
              </button>
            </>
          )}
        </div>
      )}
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
