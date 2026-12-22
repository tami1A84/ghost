// 文字の整え方：名前、頭文字、Nostr ID、リレーURL、リンク（foundation.family の「人の表し方」「リレー」）。
// DOM に触れないので、サーバー（api/ics.ts）と node のテストからも使える。

import { npubEncode } from 'nostr-tools/nip19'

const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' })

// 制御文字・双方向の制御文字・ゼロ幅文字
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
// eslint-disable-next-line no-control-regex
const INVISIBLE_KEEP_LINES = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

/** 1行にする。長さは書記素で数える。 */
export function oneLine(s: string, max = 120): string {
  const cleaned = s.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim()
  const parts = [...segmenter.segment(cleaned)].map((x) => x.segment)
  return parts.length > max ? parts.slice(0, max).join('') + '…' : cleaned
}

/** 本文：改行とタブは残し、ほかの見えない文字を除く。 */
export function cleanBody(s: string, max = 8000): string {
  const cleaned = s.replace(INVISIBLE_KEEP_LINES, '').replace(/\r\n?/g, '\n')
  const parts = [...segmenter.segment(cleaned)].map((x) => x.segment)
  return parts.length > max ? parts.slice(0, max).join('') + '…' : cleaned
}

export function npub(pubkey: string): string {
  return npubEncode(pubkey)
}

/** 省略した Nostr ID：npub1 を含めて先頭7文字、「…」、末尾4文字。 */
export function shortNpub(pubkey: string): string {
  const n = npubEncode(pubkey)
  return `${n.slice(0, 7)}…${n.slice(-4)}`
}

export interface ProfileLike {
  display_name?: string
  name?: string
  nip05?: string
  nip05Verified?: boolean
}

/** 名前の優先順位：display_name → name → 確認済みアドレスの@より前（_ は使わない）→ 省略した Nostr ID。 */
export function displayName(pubkey: string, p?: ProfileLike | null): string {
  for (const v of [p?.display_name, p?.name]) {
    if (typeof v === 'string') {
      const s = oneLine(v, 64)
      if (s) return s
    }
  }
  if (p?.nip05 && p.nip05Verified) {
    const local = oneLine(p.nip05.split('@')[0] ?? '', 64)
    if (local && local !== '_') return local
  }
  return shortNpub(pubkey)
}

export function initial(name: string): string {
  const first = segmenter.segment(name)[Symbol.iterator]().next()
  return first.done ? '' : first.value.segment
}

/** リレーURL：wss: だけ（ユーザー名・パスワード付き、256文字超は捨てる）。スキームがなければ wss:// を補い、末尾の / を除く。 */
export function relayUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let v = raw.trim()
  if (!v || v.length > 256) return null
  if (!/^[a-z]+:\/\//i.test(v)) v = `wss://${v}`
  let u: URL
  try {
    u = new URL(v)
  } catch {
    return null
  }
  if (u.protocol !== 'wss:' || u.username || u.password) return null
  return `wss://${u.host.toLowerCase()}${u.pathname}${u.search}`.replace(/\/+$/, '')
}

/** 画像とリンクの URL は https: だけ。 */
export function httpsOnly(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2000) return null
  try {
    const u = new URL(v.trim())
    return u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

/** 大きさの表示（1024 で割る。KB・MB）。 */
export function sizeText(n?: number): string {
  if (!n) return ''
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

/** URL の欄：https だけ。スキームがなければ https:// を補う。空なら ''、だめなら null。 */
export function urlFromField(v: string): string | null {
  const t = v.trim()
  if (!t) return ''
  return httpsOnly(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`)
}
