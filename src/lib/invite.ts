// 招待状（flow.publish）。中身は NIP-52 の予定（kind:31923・31922）そのもの。カレンダーでも同じ予定として読める。
// このアプリらしさは2つだけ：便箋（NIP-32 のラベル）と、招待する人（p タグ）。DOM に触れない。

import type { Event, EventTemplate } from 'nostr-tools'
import {
  buildEvent,
  parseRsvp,
  newer,
  RSVP,
  type CalEvent,
  type Draft,
  type Rsvp,
  type RsvpStatus,
} from './nip52'

/** 便箋のラベルの名前空間（NIP-32）。招待状のアプリで作った予定の目印も兼ねる。 */
export const LABEL_NS = 'xyz.atwig.invitation'

/** 便箋。色はアイコンから（foundation.color）。順番は選ぶ画面の並び。 */
export const STATIONERY = ['paper', 'clay', 'wax', 'night'] as const
export type Stationery = (typeof STATIONERY)[number]
export const STATIONERY_LABEL: Record<Stationery, string> = {
  paper: '生成り',
  clay: '煉瓦',
  wax: '封蝋',
  night: '紺',
}

export function stationeryOf(ev: Pick<CalEvent, 'tags'>): Stationery {
  const v = ev.tags.find((t) => t[0] === 'l' && t[2] === LABEL_NS)?.[1]
  return (STATIONERY as readonly string[]).includes(v ?? '') ? (v as Stationery) : 'paper'
}

/** このアプリで作った招待状か（自分の予定のうち、招待状だけを並べるため）。 */
export function isInvitation(ev: Pick<CalEvent, 'tags'>): boolean {
  return ev.tags.some((t) => t[0] === 'L' && t[1] === LABEL_NS)
}

/** 予定から、そのまま書き直すための下書き。 */
export function draftOf(ev: CalEvent): Draft {
  return ev.allDay
    ? { title: ev.title, location: ev.location ?? '', content: ev.content, allDay: true, startDate: ev.startDate, endDate: ev.endDate }
    : { title: ev.title, location: ev.location ?? '', content: ev.content, allDay: false, start: ev.start, end: ev.end, tzid: ev.tzid }
}

const isLabel = (t: string[]) => (t[0] === 'L' && t[1] === LABEL_NS) || (t[0] === 'l' && t[2] === LABEL_NS)

/**
 * 招待状のテンプレート。予定はカレンダーと同じ buildEvent で組み（知らないタグは残す）、
 * 便箋のラベルを差し替え、invitees を渡したときは p タグを（残る人のタグはそのまま）、links を渡したときは r タグを差し替える。
 */
export function buildInvitation(
  draft: Draft,
  stationery: Stationery,
  prev?: CalEvent,
  invitees?: string[],
  now?: number,
  links?: string[],
): EventTemplate {
  const t = buildEvent(draft, prev, now)
  let tags = t.tags.filter((x) => !isLabel(x))
  if (links) tags = [...tags.filter((x) => x[0] !== 'r'), ...links.map((u) => ['r', u])]
  if (invitees) {
    const keep = new Set(invitees)
    const kept = tags.filter((x) => x[0] === 'p' && keep.has(x[1] ?? ''))
    const have = new Set(kept.map((x) => x[1]))
    tags = [
      ...tags.filter((x) => x[0] !== 'p'),
      ...kept,
      ...invitees.filter((pk) => !have.has(pk)).map((pk) => ['p', pk]),
    ]
  }
  tags.push(['L', LABEL_NS], ['l', stationery, LABEL_NS])
  return { ...t, tags }
}

export interface Guest {
  pubkey: string
  status: RsvpStatus | null
}

/** 出欠を人ごとの最新にまとめる。招待した人で、まだ答えていない人は status: null。主催者は数えない。 */
export function guestList(ev: CalEvent, rsvps: Event[]): Guest[] {
  const latest = new Map<string, Rsvp & { pubkey: string }>()
  for (const e of rsvps) {
    if (e.kind !== RSVP || e.pubkey === ev.pubkey) continue
    const r = parseRsvp(e)
    if (!r || r.coord !== ev.coord) continue
    const cur = latest.get(e.pubkey)
    if (!cur || newer(r, cur)) latest.set(e.pubkey, { ...r, pubkey: e.pubkey })
  }
  const out: Guest[] = [...latest.values()].map((r) => ({ pubkey: r.pubkey, status: r.status }))
  for (const p of ev.participants) if (p.pubkey !== ev.pubkey && !latest.has(p.pubkey)) out.push({ pubkey: p.pubkey, status: null })
  return out
}

export function countBy(guests: Guest[]): Record<RsvpStatus | 'none', number> {
  const c = { accepted: 0, tentative: 0, declined: 0, none: 0 }
  for (const g of guests) c[g.status ?? 'none']++
  return c
}

/** View Transitions の名前（座標から短く作る）。 */
export function transitionName(coord: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < coord.length; i++) h = Math.imul(h ^ coord.charCodeAt(i), 0x01000193)
  return `inv-${(h >>> 0).toString(36)}`
}
