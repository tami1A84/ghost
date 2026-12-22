# ゴースト

@twig の8つのアプリ（連絡先・メッセージ・ポスト・リレー・カレンダー・写真・招待状・絵文字）に、声で話しかけられるAIです。
iPhone の Safari（ホーム画面の Web アプリ）向け。[oi-kit](https://www.oi-kit.org) をブラウザの中で動かします。

（デザインガイドの道具 [block/ghost](https://github.com/block/ghost) とは別のものです）

## キーとデータの行き先

- **AIのキー**：使う人が自分の OpenAI か Gemini の APIキーを入れます。キーはその端末のブラウザの中だけに、自分の Nostr の鍵で暗号化して置きます。@twig のサーバーはありません。
- **通信**：声と、AIに見せるものは、ブラウザから AIの会社へ直接送られます。
- **見せるもの**：連絡先・メッセージ・写真は、「見せる」を押すまで送りません。写真はアルバムの名前と枚数だけです。
- **すること**：メッセージ、投稿、予定、招待状の返事は、画面で中身を見て押したときだけ送ります。声の「はい」では送りません。

キーを開いているあいだは、このページのコードがキーを使えます。ですから、外のスクリプトは読み込まず、つなぐ先は CSP でリレーと2社だけに絞っています。

## 動かす

```sh
npm ci
npm run dev      # http://localhost:5173 （パスキーは localhost で作れます）
npm test
npm run build    # dist/
npm run engine   # engine/ を変えたときだけ。Rust、wasm32-unknown-unknown、wasm-bindgen-cli 0.2.130 が要ります
```

`src/engine/` に書き出したものをコミットしてあるので、Vercel に Rust は要りません。

## 置き場所

`ghost.atwig.xyz`（パスキーの rpId は家族で共通の `atwig.xyz`）。Vercel の設定は `vercel.json` にあります。
ほかの場所でパスキーを使うときは、ビルドの環境変数 `VITE_PASSKEY_HOSTS` に足します。

## 構成

- `engine/` — oi-kit の状態機械を wasm にする Rust。会話、道具の呼び出し、確認で止める段。
- `src/lib/agent.ts` — AIの道具と決まり。見せてよいか・してよいかの判断。
- `src/lib/twig.ts` — 8つのアプリの中身をリレーから読む。4つの「する」。
- `src/lib/ai.ts` — AIの会社との通信と、キーの保存。
- `src/lib/voice.ts` — 録音、話し終わり、読み上げ。
- `src/ui/stage.ts`・`wave.ts` — 舞台と波形。`settings.ts` — 設定とキー。
- `public/icons/` — `.ghost/materials/app-icon-source.jpg`（オーナーの粘土の絵）から `python3 scripts/build-icons.py` で書き出したアイコン。

## ライセンス

[The Unlicense](LICENSE)（パブリックドメイン）。oi-kit は Apache-2.0 です（`engine/NOTICE.md`）。
