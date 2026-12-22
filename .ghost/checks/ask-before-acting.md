---
name: ask-before-acting
description: 見せる前と、する前に、必ず人が押している。キーはヘッダーのほかに出ない。
severity: high
references:
  - flow.see
  - flow.act
  - flow.key
---

`sign(`・`publish(`・`plan.run(` を呼ぶ道筋が、確認のボタンを押したあとだけにあるかを確かめる。
`Agent.gate` で、`look` のほかの道具が `'allow'` を返していれば指摘する。連絡先・メッセージ・写真の `closed` が `false` なら指摘する。
APIキーが、URL、本文、oi-kit、ログ、リレーへ渡っていれば指摘する。
