# いとけんタワーバトル

研究室メンバーのステッカーを交互に積み、自分のターンで落としたら負けになるオンライン対戦ゲームです。

## 動かす

```bash
npm install
npm run dev
```

http://localhost:3000 を開きます。`ABLY_API_KEY` がなくても、同じブラウザのタブを 2 つ開けば対戦を試せます。

## 写真を入れる

`assets/stickers/` に画像を入れ、`npm run dev` を起動し直します。

- **背景を透明にした PNG か WebP** を使います。輪郭がそのまま当たり判定になり、白いフチも自動で付きます。
- 背景つきの写真（JPG など）は四角いステッカーになります。
- iPhone では、写真アプリで人物を長押しすると切り抜けます。PNG で保存してください（HEIC は使えません）。
- ファイル名がゲーム内の名前になります（`いしだ.png` → 「いしだ」）。
- `いしだ@1.3.png` のように書くと 1.3 倍の大きさになります（0.5〜1.8）。
- 1 枚でも入れると、仮のステッカーは使われなくなります。

公開したサイトの写真は、URL を知っていれば誰でも見られます。写っている人の了解を取ってから入れてください。

## BGM を入れる

`assets/audio/` に次の名前で入れ、`npm run dev` を起動し直します。形式は mp3 / m4a / ogg / wav です。

| ファイル名 | 流れる場面 |
| --- | --- |
| `title.mp3` | タイトル画面 |
| `battle.mp3` | 対戦中 |
| `result.mp3` | 結果画面（なければ対戦中の曲が続く） |

## オンライン対戦を有効にする

1. [Ably](https://ably.com) で無料アカウントとアプリを作り、API キーをコピーします。キーの権限は「Publish」「Subscribe to messages」「Subscribe to presence」「Enter presence」の 4 つ、Resource restrictions は「None」にします。
2. `.env.example` を `.env.local` という名前でコピーし、`ABLY_API_KEY=` の後ろに貼ります。
3. `npm run dev` を起動し直します。

## Vercel にデプロイする

1. このフォルダを GitHub リポジトリに push します。写真が入るので、リポジトリは非公開をおすすめします。
2. Vercel の「Add New → Project」でそのリポジトリを選びます。設定は変更不要です。
3. Environment Variables に `ABLY_API_KEY` を追加して Deploy を押します。

写真や BGM を差し替えたときは、push すれば自動で反映されます。

## 調整する場所

| 内容 | ファイル |
| --- | --- |
| 重力、摩擦、台の幅 | `src/lib/physics.ts` |
| 制限時間 | `src/lib/match.ts` の `TURN_SECONDS` |
| ステッカーの大きさ、フチの太さ | `scripts/build-assets.mjs` |
