"use client";

import { useState } from "react";
import { transferAccount, useAccount } from "@/lib/wallet";

type Props = {
  onClose: () => void;
  onTransferred: (name: string) => void;
};

export default function AccountPanel({ onClose, onTransferred }: Props) {
  const account = useAccount();
  const [copied, setCopied] = useState(false);
  const [inputCode, setInputCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function copyCode() {
    if (!account.transferCode) return;
    try {
      await navigator.clipboard.writeText(account.transferCode);
      setCopied(true);
    } catch {
      prompt("この引き継ぎコードを控えてください", account.transferCode);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!inputCode.trim() || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    const result = await transferAccount(inputCode);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onTransferred(result.name);
    setInputCode("");
    setMessage("データを引き継ぎました！コインとスタンプを同期しています。");
  }

  return (
    <section className="card account-panel">
      <h2>データ引き継ぎ</h2>
      {account.status === "synced" && account.transferCode ? (
        <>
          <div className="transfer-box">
            <p className="hint">あなたの引き継ぎコード</p>
            <p className="transfer-code">{account.transferCode}</p>
            <button type="button" className="small" onClick={copyCode}>
              {copied ? "コピーしました" : "コードをコピー"}
            </button>
          </div>
          <p className="hint">
            別のスマホや PC でこのコードを入力すると、名前・コイン・スタンプを共有できます。
          </p>
          <form className="transfer-form" onSubmit={submit}>
            <label>
              別の端末から引き継ぐ
              <input
                value={inputCode}
                maxLength={12}
                placeholder="例：ABCD-EFGH"
                onChange={(e) => setInputCode(e.target.value)}
              />
            </label>
            <button className="small" disabled={busy || !inputCode.trim()}>
              {busy ? "引き継ぎ中…" : "このコードで引き継ぐ"}
            </button>
          </form>
        </>
      ) : account.status === "loading" ? (
        <p className="hint">アカウント情報を読み込んでいます…</p>
      ) : (
        <p className="hint">
          現在はブラウザ内にデータを保存しています（データベース未接続のため、別端末への引き継ぎは利用できません）。
        </p>
      )}
      {message && (
        <p className="note" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="note" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="plain" onClick={onClose}>
        もどる
      </button>
    </section>
  );
}
