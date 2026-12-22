---
name: untrusted-content
description: ほかの人が書いたものとAIの返事を、HTMLとしてではなくテキストとして描画している。
severity: high
references:
  - foundation.family
  - flow.see
---

投稿、メッセージ、予定、名前、AIの返事を画面に出す箇所をすべて確認する。
`innerHTML`、`insertAdjacentHTML`、`outerHTML` で差し込んでいれば指摘する。返事の中のURLをリンクにしていれば指摘する。
