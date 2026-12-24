---
name: ask-before-acting
description: 見せる前と、する前に、必ず人が決めている。キーはヘッダーのほかに出ない。
severity: high
references:
  - flow.see
  - flow.act
  - flow.key
---

`sign(`・`publish(`・`plan.run(` を呼ぶ道筋が、確認のボタンか、最後まで読み上げた確認への声の「はい」のあとだけにあるかを確かめる。
`live.ts` のできごと（`heard`・`said`・`asked`）から、`decide(` や `agent.answer(` へ届く道筋があれば指摘する。確認を出す前に `live.hold()` を待っていなければ指摘する。`speechSynthesis` を使っていれば指摘する。`read.ts` か `Live.recite()` が、読んだ文を比べずに、または音が鳴り終わる前に `'end'` を返していれば指摘する（Gemini は比べる文字が返らない）。
`liveSession()` に道具（`tools`）や `responses` の任せ方があれば指摘する。
`acts.ts` の `plan()` の中（`run` の外）で送っていれば指摘する。`readId` を、読み上げが `'end'` で終わる前や、`danger`・`choose`・`look` のときに入れていれば指摘する。
消す・外す・リレーを変える計画に `danger` がなければ指摘する。
`Agent.gate` で、`look` のほかの道具が `'allow'` を返していれば指摘する。連絡先・メッセージ・写真の `closed` が `false` なら指摘する。
APIキーが、URL、本文、oi-kit、ログ、リレーへ渡っていれば指摘する。
