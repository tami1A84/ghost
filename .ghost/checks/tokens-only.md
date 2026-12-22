---
name: tokens-only
description: 色、角丸、余白、時間は、tokens.cssのカスタムプロパティだけで指定されている。
severity: medium
references:
  - pattern.stage
---

変更されたスタイル（`tokens.css` 以外）から、16進数・`rgb()`・`hsl()` の色の直書き、トークンにない `border-radius`、
5段の余白にない `margin`／`padding`／`gap`、トークンにないアニメーションの時間やイージング、`px` のフォントサイズを探して指摘する。
