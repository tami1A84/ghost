# AGENTS.md

「ゴースト」は、@twig の8つのアプリに声で話しかけられるAIの Web アプリです（iPhone の Safari、ホーム画面 Web アプリ向け）。
@twig の家族のアプリです（https://github.com/tami1A84/-twig）。

名前が同じですが、`.ghost/` のガイドを読む道具（block/ghost、`@design-intelligence/ghost`）とは別のものです。
コードと文書で「ゴースト」はこのアプリ、「ghost のガイド」は `.ghost/` を指します。

- UI、コピー、キー、AIに見せるもの、送るものを変える前に、`.ghost/` のガイド（`brand.md` から）を読んでください。
- AIに見せる前の確認と、送る前の確認は外さないでください（`flow.see`、`flow.act`）。確認は oi-kit の承認の段で止めます。声の「はい」で進めるのは、最後まで読み上げた、消さない確認だけです。確認を読むのも聞くのもこのアプリで、GPT-Live には任せません（`flow.voice`）。
- APIキーは、AIの会社の API のヘッダーだけに入れます。コード、ログ、リレー、oi-kit に渡さないでください（`flow.key`）。
- アプリアイコンの元の絵は `.ghost/materials/app-icon-source.jpg` です。描き直さないでください。ホーム画面のアイコンは白い地を残さず、`.ghost/materials/app-icon-square.jpg`・`app-icon-maskable.jpg` から `python3 scripts/build-icons.py` で書き出します。
- 色・角丸・余白・時間の出どころは `.ghost/materials/tokens.css` だけです。
- `src/engine/` は `engine/`（Rust）から書き出したものです。直接直さず、`npm run engine` で作り直して、一緒にコミットしてください。
- 家族の共通部品のコピー（`src/lib/{keys,signer,dom,dates,feed,format,nip17,nip52,people,relays,unlock,keyboard,nip30,blossom,image,invite,albums,lists}.ts`、`src/ui/{signin,other-signin,common}.ts`）を直すときは、ほかのアプリのコピーも同じに直してください（`foundation.family`）。
- できることを足す、AIに渡す中身を増やす、送り先を変えるときは、実装する前に人間に確認してください。
- パソコン（マウスとキーボード）での画面は `.ghost/foundation.desktop.md`。9つのアプリで同じ決まり（前半）と、このアプリの分け方（最後の節）がある。舞台は1枚のまま、幅のあるウインドウではシートを中央に出し、`64em` 以上では線を横に寝かせる（位置の値は `tokens.css` と `src/ui/wave.ts` の `ACROSS` の両方にある）。Esc でやめ、/ で文字（`src/ui/stage.ts` の `onKey`）、キーは `src/lib/shortcuts.ts`。スタイルは `src/desktop.css` だけに書き、ぜんぶを `(hover: hover) and (pointer: fine)` の中に入れる。iPhone の画面は変えない（オーナーの依頼、2026-12-26）。
- `/corner` は、Omarchy の隅のダチョウから呼ぶ小窓（`src/lib/corner.ts`、`src/corner.css`、`foundation.desktop` の「隅の小窓」）。題のことばとキーは、tami1A84/-twig-pulgin と揃える。「これ」が指す画面を知るのは `src/lib/here.ts`（`flow.see`）。答えの形は、メッセージとポストの here と揃える。
