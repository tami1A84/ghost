// NIP-52 の予定（kind:31922 終日、31923 時刻つき）、出欠（31925）、カレンダー（31924）、削除（kind:5、NIP-09）。
// 受け取ったイベントは形・署名・種類を確かめてから使う（flow.publish）。DOM に触れない：api/ics.ts も使う。

import type { Event, EventTemplate } from 'nostr-tools'
import { getEventHash, verifyEvent } from 'nostr-tools/pure'
import { addDaysUTC, dTags, parseKey } from './dates'
import { cleanBody, httpsOnly, oneLine } from './format'

export const DATE_EVENT = 31922
export const TIME_EVENT = 31923
export const CALENDAR = 31924
export const RSVP = 31925
export const DELETION = 5
export const EVENT_KINDS = [DATE_EVENT, TIME_EVENT]

export type RsvpStatus = 'accepted' | 'tentative' | 'declined'

export interface Participant {
  pubkey: string
  role?: string
}

/** 添付ファイル（imeta タグ、NIP-92 の形。URL は r タグにも入れ、ほかのアプリでも開けるようにする）。 */
export interface Attachment {
  url: string
  name: string
  mime?: string
  size?: number
  sha256?: string
}

export interface CalEvent {
  coord: string // kind:pubkey:d
  id: string
  pubkey: string
  kind: typeof DATE_EVENT | typeof TIME_EVENT
  d: string
  title: string
  summary?: string
  content: string
  location?: string
  allDay: boolean
  /** 終日：'YYYY-MM-DD'、終わりは含まない */
  startDate?: string
  endDate?: string
  /** 時刻つき：Unix 秒、終わりは含まない（ないときは一瞬） */
  start?: number
  end?: number
  tzid?: string
  participants: Participant[]
  /** 添付ファイル以外のリンク（r タグ） */
  links: string[]
  attachments: Attachment[]
  created_at: number
  /** 編集するときに残すための元のタグ */
  tags: string[][]
}

const HEX64 = /^[0-9a-f]{64}$/

/** 形と署名を確かめる。 */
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

const tag = (tags: string[][], name: string) => tags.find((t) => t[0] === name)?.[1]

/** imeta タグ（"url https://…" のような「名前 値」の並び）を読む。https の url がなければ null。 */
export function parseImeta(t: string[]): Attachment | null {
  if (t[0] !== 'imeta') return null
  const f = new Map<string, string>()
  for (const part of t.slice(1)) {
    const i = part.indexOf(' ')
    if (i > 0 && !f.has(part.slice(0, i))) f.set(part.slice(0, i), part.slice(i + 1))
  }
  const url = httpsOnly(f.get('url'))
  if (!url) return null
  const size = Number(f.get('size'))
  const mime = f.get('m')
  const x = f.get('x')
  return {
    url,
    name: fileNameOf(f.get('alt'), url),
    mime: mime && /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : undefined,
    size: Number.isSafeInteger(size) && size > 0 ? size : undefined,
    sha256: x && HEX64.test(x) ? x : undefined,
  }
}

/** 見せる名前：alt（1行、80文字まで）。なければ URL の最後の部分。 */
export function fileNameOf(alt: string | undefined, url: string): string {
  const a = oneLine(alt ?? '', 80)
  if (a) return a
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '')
    return oneLine(last, 80) || '添付ファイル'
  } catch {
    return '添付ファイル'
  }
}

export function imetaTag(a: Attachment): string[] {
  const t = ['imeta', `url ${a.url}`]
  if (a.mime) t.push(`m ${a.mime}`)
  if (a.sha256) t.push(`x ${a.sha256}`)
  if (a.size) t.push(`size ${a.size}`)
  t.push(`alt ${oneLine(a.name, 80) || '添付ファイル'}`)
  return t
}

export function coordOf(kind: number, pubkey: string, d: string): string {
  return `${kind}:${pubkey}:${d}`
}

export function parseCoord(a: string): { kind: number; pubkey: string; d: string } | null {
  const m = /^(\d+):([0-9a-f]{64}):(.*)$/s.exec(a)
  if (!m) return null
  return { kind: Number(m[1]), pubkey: m[2]!, d: m[3]! }
}

/** 予定を読む。必須の項目が欠けていれば null。 */
export function parseCalendarEvent(e: Event): CalEvent | null {
  if (e.kind !== DATE_EVENT && e.kind !== TIME_EVENT) return null
  const d = tag(e.tags, 'd')
  if (d === undefined || d.length > 256) return null
  const title = oneLine(tag(e.tags, 'title') ?? tag(e.tags, 'name') ?? '')
  if (!title) return null
  const rawStart = tag(e.tags, 'start')
  const rawEnd = tag(e.tags, 'end')
  const base = {
    coord: coordOf(e.kind, e.pubkey, d),
    id: e.id,
    pubkey: e.pubkey,
    kind: e.kind as CalEvent['kind'],
    d,
    title,
    summary: oneLine(tag(e.tags, 'summary') ?? '', 200) || undefined,
    content: cleanBody(e.content),
    location:
      e.tags
        .filter((t) => t[0] === 'location' && t[1])
        .map((t) => oneLine(t[1]!, 200))
        .filter(Boolean)
        .join(' / ') || undefined,
    participants: e.tags
      .filter((t) => t[0] === 'p' && HEX64.test(t[1] ?? ''))
      .map((t) => ({ pubkey: t[1]!, role: t[3] ? oneLine(t[3], 40) || undefined : undefined }))
      .filter((p, i, a) => a.findIndex((x) => x.pubkey === p.pubkey) === i)
      .slice(0, 100),
    ...linksAndAttachments(e.tags),
    created_at: e.created_at,
    tags: e.tags,
  }
  if (e.kind === DATE_EVENT) {
    if (!rawStart || !parseKey(rawStart)) return null
    const endDate = rawEnd && parseKey(rawEnd) && rawEnd > rawStart ? rawEnd : addDaysUTC(rawStart, 1)
    return { ...base, allDay: true, startDate: rawStart, endDate }
  }
  if (!rawStart || !/^\d{1,11}$/.test(rawStart)) return null
  const start = Number(rawStart)
  const endN = rawEnd && /^\d{1,11}$/.test(rawEnd) ? Number(rawEnd) : undefined
  const end = endN !== undefined && endN > start ? endN : undefined
  const tzid = tag(e.tags, 'start_tzid')
  return { ...base, allDay: false, start, end, tzid: tzid && tzid.length < 64 ? tzid : undefined }
}

function linksAndAttachments(tags: string[][]): { links: string[]; attachments: Attachment[] } {
  const attachments = tags
    .map(parseImeta)
    .filter((a): a is Attachment => !!a)
    .filter((a, i, all) => all.findIndex((b) => b.url === a.url) === i)
    .slice(0, 20)
  const files = new Set(attachments.map((a) => a.url))
  const links = tags
    .filter((t) => t[0] === 'r')
    .map((t) => httpsOnly(t[1]))
    .filter((x): x is string => !!x && !files.has(x))
    .filter((x, i, all) => all.indexOf(x) === i)
    .slice(0, 10)
  return { links, attachments }
}

/** いちばん新しいもの（created_at、同じなら id の小さいほう、NIP-01）。 */
export function newer(a: { created_at: number; id: string }, b: { created_at: number; id: string }): boolean {
  return a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id)
}

/** 作者自身の kind:5 で消されたか。座標なら、その削除より前の版を消す（NIP-09）。 */
export interface Deletions {
  ids: Set<string>
  coords: Map<string, number>
}

export function emptyDeletions(): Deletions {
  return { ids: new Set(), coords: new Map() }
}

export function addDeletion(dels: Deletions, e: Event) {
  if (e.kind !== DELETION) return
  for (const t of e.tags) {
    if (t[0] === 'e' && t[1]) dels.ids.add(`${e.pubkey}:${t[1]}`)
    if (t[0] === 'a' && t[1]) {
      const c = parseCoord(t[1])
      if (!c || c.pubkey !== e.pubkey) continue
      dels.coords.set(t[1], Math.max(dels.coords.get(t[1]) ?? 0, e.created_at))
    }
  }
}

export function isDeleted(dels: Deletions, ev: { id: string; pubkey: string; coord: string; created_at: number }): boolean {
  if (dels.ids.has(`${ev.pubkey}:${ev.id}`)) return true
  const at = dels.coords.get(ev.coord)
  return at !== undefined && ev.created_at <= at
}

export interface Rsvp {
  coord: string
  status: RsvpStatus
  id: string
  created_at: number
  d: string
}

export function parseRsvp(e: Event): Rsvp | null {
  if (e.kind !== RSVP) return null
  const coord = tag(e.tags, 'a')
  const status = tag(e.tags, 'status')
  const d = tag(e.tags, 'd') ?? ''
  if (!coord || !parseCoord(coord)) return null
  if (status !== 'accepted' && status !== 'tentative' && status !== 'declined') return null
  return { coord, status, id: e.id, created_at: e.created_at, d }
}

/** 予定の集まり：座標ごとの最新、削除を当てたもの。 */
export function collect(events: Event[], dels: Deletions): Map<string, CalEvent> {
  const out = new Map<string, CalEvent>()
  for (const e of events) {
    const ev = parseCalendarEvent(e)
    if (!ev) continue
    const cur = out.get(ev.coord)
    if (!cur || newer(ev, cur)) out.set(ev.coord, ev)
  }
  for (const [k, ev] of out) if (isDeleted(dels, ev)) out.delete(k)
  return out
}

/** 1人の出欠：予定の座標ごとの最新。 */
export function latestRsvps(events: Event[], pubkey: string): Map<string, Rsvp> {
  const out = new Map<string, Rsvp>()
  for (const e of events) {
    if (e.pubkey !== pubkey) continue
    const r = parseRsvp(e)
    if (!r) continue
    const cur = out.get(r.coord)
    if (!cur || newer(r, cur)) out.set(r.coord, r)
  }
  return out
}

// ── 書く（flow.publish） ─────────────────────────

export interface Draft {
  title: string
  location: string
  content: string
  allDay: boolean
  startDate?: string
  endDate?: string // 含まない
  start?: number
  end?: number
  tzid?: string
  /** 参加依頼受信者。編集では元の p タグ（リレーの手がかり・役割）を残す */
  participants?: string[]
  /** URL の欄（1つ）。元の予定のほかのリンクは残す */
  url?: string
  attachments?: Attachment[]
}

const KNOWN = new Set(['d', 'title', 'name', 'start', 'end', 'start_tzid', 'end_tzid', 'D', 'location', 'p', 'r', 'imeta'])

export function randomId(): string {
  const b = crypto.getRandomValues(new Uint8Array(12))
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

/**
 * 予定のテンプレート。編集なら元のタグから始め、変えたところだけ差し替える（知らないタグは残す）。
 * 終日と時刻つきを切り替えたときは kind が変わるので、元の予定は別に削除を依頼する。
 */
export function buildEvent(draft: Draft, prev?: CalEvent, now = Math.floor(Date.now() / 1000)): EventTemplate {
  const kind = draft.allDay ? DATE_EVENT : TIME_EVENT
  const d = prev?.d ?? randomId()
  const kept = (prev?.tags ?? []).filter((t) => !KNOWN.has(t[0] ?? ''))
  const tags: string[][] = [['d', d], ['title', oneLine(draft.title)]]
  if (draft.allDay) {
    tags.push(['start', draft.startDate!])
    if (draft.endDate && draft.endDate > addDaysUTC(draft.startDate!, 1)) tags.push(['end', draft.endDate])
  } else {
    tags.push(['start', String(draft.start)])
    if (draft.end && draft.end > draft.start!) tags.push(['end', String(draft.end)])
    if (draft.tzid) tags.push(['start_tzid', draft.tzid])
    for (const x of dTags(draft.start!, draft.end)) tags.push(['D', x])
  }
  const loc = oneLine(draft.location, 200)
  if (loc) tags.push(['location', loc])
  tags.push(...peopleTags(draft, prev), ...linkTags(draft, prev))
  return { kind, created_at: Math.max(now, (prev?.created_at ?? 0) + 1), tags: [...tags, ...kept], content: cleanBody(draft.content) }
}

const HEX = (pk: string) => HEX64.test(pk)

/** p タグ：選んだ人だけ。元の予定にいた人は、元のタグのまま（リレーの手がかり・役割を残す）。 */
function peopleTags(draft: Draft, prev?: CalEvent): string[][] {
  const old = new Map<string, string[]>()
  for (const t of prev?.tags ?? []) if (t[0] === 'p' && t[1] && HEX(t[1]) && !old.has(t[1])) old.set(t[1], t)
  const chosen = draft.participants ?? [...old.keys()]
  return [...new Set(chosen.filter(HEX))].slice(0, 100).map((pk) => old.get(pk) ?? ['p', pk])
}

/** r と imeta：URL の欄を先頭に、元のほかのリンク、添付ファイル（imeta と r の両方）。 */
function linkTags(draft: Draft, prev?: CalEvent): string[][] {
  const files = (draft.attachments ?? prev?.attachments ?? []).filter((a) => httpsOnly(a.url)).slice(0, 20)
  const fileUrls = new Set(files.map((a) => a.url))
  const first = httpsOnly(draft.url ?? prev?.links[0] ?? '')
  const rest = (prev?.links ?? []).slice(1)
  const links = [...new Set([first, ...rest].filter((x): x is string => !!x && !fileUrls.has(x)))].slice(0, 10)
  return [...links.map((u) => ['r', u]), ...files.flatMap((a) => [imetaTag(a), ['r', a.url]])]
}

/** 出欠。d は予定の座標から決め、答え直すと置き換わる。 */
export async function buildRsvp(ev: CalEvent, status: RsvpStatus, now = Math.floor(Date.now() / 1000)): Promise<EventTemplate> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ev.coord))
  const d = [...new Uint8Array(digest)].slice(0, 16).map((x) => x.toString(16).padStart(2, '0')).join('')
  const tags: string[][] = [
    ['d', d],
    ['a', ev.coord],
    ['e', ev.id],
    ['p', ev.pubkey],
    ['status', status],
  ]
  if (status !== 'declined') tags.push(['fb', 'busy'])
  return { kind: RSVP, created_at: now, tags, content: '' }
}

/** 削除の依頼（自分の予定だけ）。 */
export function buildDeletion(ev: CalEvent, now = Math.floor(Date.now() / 1000)): EventTemplate {
  return { kind: DELETION, created_at: now, tags: [['a', ev.coord], ['e', ev.id], ['k', String(ev.kind)]], content: '' }
}

// ── 並べる ─────────────────────────────

/** 予定がローカルの日 [dayStartSec, dayStartSec+86400) にかかるか。終日は日付で比べる。 */
export function occursOn(ev: CalEvent, dateKey: string, dayStartSec: number, nextDayStartSec: number): boolean {
  if (ev.allDay) return ev.startDate! <= dateKey && dateKey < ev.endDate!
  const s = ev.start!
  const e = ev.end ?? s
  if (e === s) return s >= dayStartSec && s < nextDayStartSec
  return s < nextDayStartSec && e > dayStartSec
}

/** 並べる順：終日が先、次に始まりの早い順、同じなら名前。 */
export function compareEvents(a: CalEvent, b: CalEvent): number {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1
  if (a.allDay) return a.startDate!.localeCompare(b.startDate!) || a.title.localeCompare(b.title, 'ja')
  return a.start! - b.start! || (b.end ?? b.start!) - (a.end ?? a.start!) || a.title.localeCompare(b.title, 'ja')
}

/** 予定の終わり（Unix 秒、ローカルの日付で比べるときの目安）。 */
export function endsAt(ev: CalEvent): number {
  if (ev.allDay) {
    const p = parseKey(ev.endDate!)!
    return Math.floor(new Date(p.y, p.m - 1, p.d).getTime() / 1000)
  }
  return ev.end ?? ev.start!
}
