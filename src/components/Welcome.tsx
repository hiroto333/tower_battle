"use client";

import { useState } from "react";
import { transferAccount } from "@/lib/wallet";

type Props = {
  onDone: () => void;
  onTransferred: (name: string) => void;
};

/**
 * ホーム画面のアイコンから初めて開いたときに出す。
 * iPhone では Safari とデータが別なので、引き継ぎコードを入れれば続きから遊べることを伝える。
 */
export default function Welcome({ onDone, onTransferred }: Props) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError("");
    const result = await transferAccount(code);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onTransferred(result.name);
    onDone();
  }

  return (
    <form className="card welcome" onSubmit={submit}>
      <h2>ブラウザで遊んでいましたか？</h2>
      <p className="hint">
        ホーム画面のアプリは、Safari とデータが別になっています。ブラウザで開いたときの「データ引き継ぎ」に出る引き継ぎコードを入れると、コイン・スタンプ・記録を続きから使えます。
      </p>
      <label>
        引き継ぎコード
        <input value={code} maxLength={12} placeholder="例：ABCD-EFGH" onChange={(e) => setCode(e.target.value)} />
      </label>
      <button className="small" disabled={busy || !code.trim()}>
        {busy ? "引き継ぎ中…" : "このコードで続きから遊ぶ"}
      </button>
      {error && (
        <p className="note" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="plain" onClick={onDone}>
        はじめて遊ぶ
      </button>
    </form>
  );
}
