import type { NextConfig } from "next";

// 公開のたびに変わる値。開いたままの画面が古くなったかを見分ける（src/lib/update.ts）。
// 手元では時刻を使う。設定ファイルが何度読まれても同じ値になるよう、最初の値を環境変数に残す
const version = (process.env.APP_VERSION ??= process.env.VERCEL_GIT_COMMIT_SHA ?? `local-${Date.now()}`);

const nextConfig: NextConfig = {
  serverExternalPackages: ["@ably/pubsub-server"],
  env: { APP_VERSION: version },
};

export default nextConfig;
