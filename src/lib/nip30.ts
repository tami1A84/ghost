// カスタム絵文字（NIP-30）と、絵文字のセット（kind:30030）・自分の絵文字リスト（kind:10030）（NIP-51）、
// 画像の置き場所のリスト（kind:10063、Blossom BUD-03）を読み書きする形。DOM に触れない（flow.publish）。

import type { Event, EventTemplate } from 'nostr-tools'
import { getEventHash, verifyEvent } from 'nostr-tools/pure'

export const EMOJI_SET = 30030
export const EMOJI_LIST = 10030
export const SERVER_LIST = 10063

/** このアプリでつくった絵文字を入れるセット。d は変えない。 */
export const APP_SET_D = 'atwig-emoji'
export const APP_SET_TITLE = '絵文字'

const HEX64 = /^[0-9a-f]{64}$/

export interface Emoji {
  shortcode: string
  url: string
}

export interface EmojiSet {
  d: string
  coord: string
  title: string
  emojis: Emoji[]
  event: Event
}

/** 受け取ったイベントは、使う前に形・id・署名を確かめる（foundation.family）。 */
export function isValidEvent(e: unknown): e is Event {
  if (!e || typeof e !== 'object') return false
  const o = e as Event
  if (typeof o.id !== 'string' || typeof o.pubkey !== 'string' || typeof o.sig !== 'string') return false
  if (!HEX64.test(o.pubkey) || !Number.isInteger(o.kind) || !Number.isInteger(o.created_at)) return false
  if (!Array.isArray(o.tags) || typeof o.content !== 'string') return false
  if (!o.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string'))) return false
  try {
    // id は自分で計算し直す（verifyEvent はオブジェクトに結果を覚えるので、写したものでも通ってしまう）
    if (getEventHash(o) !== o.id) return false
    return verifyEvent(o)
  } catch {
    return false
  }
}

/** いちばん新しいもの：created_at が大きいもの、同じなら id の小さいもの（NIP-01）。 */
export function newer(a: { created_at: number; id: string }, b: { created_at: number; id: string }): boolean {
  return a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id)
}

/** 名前（shortcode）：英数字・ハイフン・アンダースコアだけ（NIP-30）。長さは40文字まで。 */
export const SHORTCODE = /^[A-Za-z0-9_-]{1,40}$/

export function isShortcode(s: string): boolean {
  return SHORTCODE.test(s)
}

/** 入力を名前の形に寄せる：空白は _、使えない文字は落とす。 */
export function toShortcode(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 40)
}

/** 画像の URL は https: だけ。 */
export function imageUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2000) return null
  try {
    const u = new URL(v.trim())
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}

export function emojiOf(t: string[]): Emoji | null {
  if (t[0] !== 'emoji' || !t[1] || !isShortcode(t[1])) return null
  const url = imageUrl(t[2])
  return url ? { shortcode: t[1], url } : null
}

export function coordOf(kind: number, pubkey: string, d: string): string {
  return `${kind}:${pubkey}:${d}`
}

const tagValue = (tags: string[][], name: string) => tags.find((t) => t[0] === name)?.[1]

export function parseSet(e: Event): EmojiSet | null {
  if (e.kind !== EMOJI_SET) return null
  const d = tagValue(e.tags, 'd')
  if (d === undefined) return null
  const seen = new Set<string>()
  const emojis: Emoji[] = []
  for (const t of e.tags) {
    const em = emojiOf(t)
    if (em && !seen.has(em.shortcode)) (seen.add(em.shortcode), emojis.push(em))
  }
  const title = tagValue(e.tags, 'title') ?? tagValue(e.tags, 'name') ?? d
  return { d, coord: coordOf(EMOJI_SET, e.pubkey, d), title, emojis, event: e }
}

/** 自分のセット（d ごとにいちばん新しいもの）。このアプリのセットを先に、ほかは新しい順。 */
export function setsOf(events: Event[], me: string): EmojiSet[] {
  const best = new Map<string, Event>()
  for (const e of events) {
    if (e.kind !== EMOJI_SET || e.pubkey !== me) continue
    const d = tagValue(e.tags, 'd')
    if (d === undefined) continue
    const prev = best.get(d)
    if (!prev || newer(e, prev)) best.set(d, e)
  }
  return [...best.values()]
    .map(parseSet)
    .filter((s): s is EmojiSet => !!s)
    .sort((a, b) => (a.d === APP_SET_D ? -1 : b.d === APP_SET_D ? 1 : b.event.created_at - a.event.created_at))
}

export function newestOf(events: Event[], pubkey: string, kind: number): Event | null {
  let best: Event | null = null
  for (const e of events) if (e.pubkey === pubkey && e.kind === kind && (!best || newer(e, best))) best = e
  return best
}

/** kind:10030 に直接入っている絵文字（同じ名前は最初のもの）。 */
export function listedEmojis(list: Event | null): Emoji[] {
  const seen = new Set<string>()
  const out: Emoji[] = []
  for (const t of list?.tags ?? []) {
    const em = emojiOf(t)
    if (em && !seen.has(em.shortcode)) (seen.add(em.shortcode), out.push(em))
  }
  return out
}

export function parseCoord(coord: string): { kind: number; pubkey: string; d: string } | null {
  const m = /^(\d+):([0-9a-f]{64}):(.*)$/.exec(coord)
  return m ? { kind: Number(m[1]), pubkey: m[2]!, d: m[3]! } : null
}

/** 座標ごとに、いちばん新しいセット（作者は問わない。作者と座標が合うものだけ）。 */
export function setsByCoord(events: Event[], coords: Iterable<string>): EmojiSet[] {
  const want = new Set(coords)
  const best = new Map<string, Event>()
  for (const e of events) {
    if (e.kind !== EMOJI_SET) continue
    const d = tagValue(e.tags, 'd')
    if (d === undefined) continue
    const c = coordOf(EMOJI_SET, e.pubkey, d)
    if (!want.has(c)) continue
    const prev = best.get(c)
    if (!prev || newer(e, prev)) best.set(c, e)
  }
  return [...want].map((c) => best.get(c)).filter((e): e is Event => !!e).map(parseSet).filter((s): s is EmojiSet => !!s)
}

/** kind:10030 に入っているセットの座標。 */
export function listedSets(list: Event | null): Set<string> {
  return new Set((list?.tags ?? []).filter((t) => t[0] === 'a' && t[1]?.startsWith(`${EMOJI_SET}:`)).map((t) => t[1]!))
}

/** kind:10063 の置き場所（https: だけ、順番どおり）。 */
export function serversOf(e: Event | null): string[] {
  const out: string[] = []
  for (const t of e?.tags ?? []) {
    if (t[0] !== 'server') continue
    const u = imageUrl(t[1])
    if (u) out.push(u.replace(/\/+$/, ''))
  }
  return [...new Set(out)].slice(0, 6)
}

const now = () => Math.floor(Date.now() / 1000)

/**
 * セットに絵文字を足す。最新のセットのタグから始め、知らないタグは残す（foundation.family）。
 * 同じ名前がすでにあれば足さない（呼ぶ前に確かめる）。
 */
export function withEmoji(prev: Event | null, d: string, emoji: Emoji, created_at = now()): EventTemplate {
  const tags = prev ? prev.tags.map((t) => [...t]) : [['d', d], ['title', APP_SET_TITLE]]
  if (!tags.some((t) => t[0] === 'd')) tags.unshift(['d', d])
  if (tags.some((t) => t[0] === 'emoji' && t[1] === emoji.shortcode)) throw new Error('duplicate shortcode')
  tags.push(['emoji', emoji.shortcode, emoji.url])
  return { kind: EMOJI_SET, created_at: bump(prev, created_at), content: prev?.content ?? '', tags }
}

/** セットから絵文字を外す。ほかのタグは残す。 */
export function withoutEmoji(prev: Event, shortcode: string, created_at = now()): EventTemplate {
  const tags = prev.tags.filter((t) => !(t[0] === 'emoji' && t[1] === shortcode)).map((t) => [...t])
  return { kind: EMOJI_SET, created_at: bump(prev, created_at), content: prev.content, tags }
}

/** kind:10030 にセットを入れる・外す。ほかのタグ（ほかの人のセット、絵文字）は残す。 */
export function withListedSet(prev: Event | null, coord: string, on: boolean, created_at = now()): EventTemplate {
  const tags = (prev?.tags ?? []).filter((t) => !(t[0] === 'a' && t[1] === coord)).map((t) => [...t])
  if (on) tags.push(['a', coord])
  return { kind: EMOJI_LIST, created_at: bump(prev, created_at), content: prev?.content ?? '', tags }
}

/** kind:10030 から、直接入っている絵文字を外す。ほかのタグは残す。 */
export function withoutListedEmoji(prev: Event, shortcode: string, created_at = now()): EventTemplate {
  const tags = prev.tags.filter((t) => !(t[0] === 'emoji' && t[1] === shortcode)).map((t) => [...t])
  return { kind: EMOJI_LIST, created_at: bump(prev, created_at), content: prev.content, tags }
}

/** 置き換えられるイベントは、前の版より新しい時刻にする（同じ秒に2回押しても置き換わるように）。 */
function bump(prev: Event | null, t: number): number {
  return prev && prev.created_at >= t ? prev.created_at + 1 : t
}
