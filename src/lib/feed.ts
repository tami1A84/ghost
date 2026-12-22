// 照会カレンダーの中身を集める（flow.subscribe）。問い合わせの方法は外から渡す：
// サーバー（api/ics.ts）は組み込みの WebSocket、テストは偽物。DOM に触れない。

import type { Event, Filter } from 'nostr-tools'
import {
  addDeletion,
  CALENDAR,
  collect,
  DELETION,
  emptyDeletions,
  EVENT_KINDS,
  isValidEvent,
  latestRsvps,
  newer,
  parseCoord,
  RSVP,
  type CalEvent,
} from './nip52'
import { displayName, relayUrl, type ProfileLike } from './format'

export type Query = (relays: string[], filters: Filter[], timeoutMs: number) => Promise<Event[]>

/** プロフィールと関係リストを探すアグリゲーター（オーナーの指定、foundation.family）。 */
export const AGGREGATORS = [
  'wss://directory.yabu.me',
  'wss://yabu.me',
  'wss://purplepag.es',
  'wss://user.kindpag.es',
  'wss://indexer.coracle.social',
]
/** 取れないときの代わり。 */
export const FALLBACK = 'wss://yabu.me'

const uniq = <T,>(xs: T[]) => [...new Set(xs)]

export function newestOf(events: Event[], pubkey: string, kind: number): Event | null {
  let best: Event | null = null
  for (const e of events) if (e.pubkey === pubkey && e.kind === kind && (!best || newer(e, best))) best = e
  return best
}

/** kind:10002 の読み込み用・書き込み用。 */
export function relayList(e: Event | null): { read: string[]; write: string[] } {
  const read: string[] = []
  const write: string[] = []
  for (const t of e?.tags ?? []) {
    if (t[0] !== 'r') continue
    const url = relayUrl(t[1])
    if (!url) continue
    if (t[2] !== 'write') read.push(url)
    if (t[2] !== 'read') write.push(url)
  }
  return { read: uniq(read).slice(0, 10), write: uniq(write).slice(0, 10) }
}

export function profileOf(e: Event | null): ProfileLike | null {
  if (!e) return null
  try {
    const v = JSON.parse(e.content)
    if (!v || typeof v !== 'object') return null
    const s = (x: unknown) => (typeof x === 'string' && x.length <= 1000 ? x : undefined)
    return { name: s(v.name), display_name: s(v.display_name), nip05: s(v.nip05) }
  } catch {
    return null
  }
}

const valid = (events: Event[]) => events.filter(isValidEvent)

export interface Feed {
  name: string
  events: CalEvent[]
  tentative: Set<string>
}

/** 座標の一覧から予定を取る（作者ごとにまとめて問い合わせる）。 */
export async function fetchByCoords(coords: string[], relays: string[], query: Query): Promise<CalEvent[]> {
  const byAuthor = new Map<string, { kinds: Set<number>; ds: Set<string> }>()
  for (const a of coords.slice(0, 500)) {
    const c = parseCoord(a)
    if (!c || !EVENT_KINDS.includes(c.kind)) continue
    const g = byAuthor.get(c.pubkey) ?? { kinds: new Set(), ds: new Set() }
    g.kinds.add(c.kind)
    g.ds.add(c.d)
    byAuthor.set(c.pubkey, g)
  }
  if (!byAuthor.size) return []
  const filters: Filter[] = []
  for (const [author, g] of byAuthor) {
    filters.push({ kinds: [...g.kinds], authors: [author], '#d': [...g.ds] })
    filters.push({ kinds: [DELETION], authors: [author], '#a': coords.filter((a) => a.includes(author)) })
  }
  const got = valid(await query(relays, filters, 5000))
  const dels = emptyDeletions()
  for (const e of got) addDeletion(dels, e)
  const wanted = new Set(coords)
  return [...collect(got, dels).values()].filter((ev) => wanted.has(ev.coord))
}

/** その人の照会カレンダー：自分で作った予定と、「参加」「未定」と答えた他人の予定。 */
export async function loadPersonFeed(pubkey: string, query: Query): Promise<Feed> {
  const meta = valid(await query(AGGREGATORS, [{ kinds: [0, 10002], authors: [pubkey] }], 4000))
  const rl = relayList(newestOf(meta, pubkey, 10002))
  const relays = uniq([...rl.write, ...rl.read, FALLBACK]).slice(0, 12)
  const name = displayName(pubkey, profileOf(newestOf(meta, pubkey, 0)))

  const mine = valid(
    await query(relays, [{ kinds: [...EVENT_KINDS, RSVP, DELETION], authors: [pubkey], limit: 1000 }], 6000),
  ).filter((e) => e.pubkey === pubkey)
  const dels = emptyDeletions()
  for (const e of mine) addDeletion(dels, e)
  const own = collect(mine, dels)

  const answers = latestRsvps(mine, pubkey)
  const tentative = new Set<string>()
  const wanted: string[] = []
  const hints: string[] = []
  for (const [coord, r] of answers) {
    if (r.status === 'declined' || own.has(coord)) continue
    wanted.push(coord)
    if (r.status === 'tentative') tentative.add(coord)
  }
  for (const e of mine) {
    if (e.kind !== RSVP) continue
    const hint = relayUrl(e.tags.find((t) => t[0] === 'a')?.[2])
    if (hint) hints.push(hint)
  }
  const others = wanted.length ? await fetchByCoords(wanted, uniq([...relays, ...hints]).slice(0, 16), query) : []
  return { name, events: [...own.values(), ...others], tentative }
}

/** naddr の照会：予定ならそれだけ、カレンダー（kind:31924）ならそこに並ぶ予定。 */
export async function loadAddrFeed(
  addr: { kind: number; pubkey: string; identifier: string; relays?: string[] },
  query: Query,
): Promise<Feed | null> {
  const hinted = (addr.relays ?? []).map(relayUrl).filter((x): x is string => !!x)
  let relays = uniq([...hinted, FALLBACK])
  if (!hinted.length) {
    const meta = valid(await query(AGGREGATORS, [{ kinds: [10002], authors: [addr.pubkey] }], 4000))
    const rl = relayList(newestOf(meta, addr.pubkey, 10002))
    relays = uniq([...rl.write, ...rl.read, FALLBACK]).slice(0, 12)
  }
  const coord = `${addr.kind}:${addr.pubkey}:${addr.identifier}`
  if (EVENT_KINDS.includes(addr.kind)) {
    const evs = await fetchByCoords([coord], relays, query)
    if (!evs.length) return null
    return { name: evs[0]!.title, events: evs, tentative: new Set() }
  }
  if (addr.kind !== CALENDAR) return null
  const got = valid(await query(relays, [{ kinds: [CALENDAR], authors: [addr.pubkey], '#d': [addr.identifier] }], 5000))
  let cal: Event | null = null
  for (const e of got) {
    if (e.kind !== CALENDAR || e.pubkey !== addr.pubkey) continue
    if (e.tags.find((t) => t[0] === 'd')?.[1] !== addr.identifier) continue
    if (!cal || newer(e, cal)) cal = e
  }
  if (!cal) return null
  const coords = cal.tags.filter((t) => t[0] === 'a' && t[1]).map((t) => t[1]!)
  const title = cal.tags.find((t) => t[0] === 'title')?.[1] ?? 'カレンダー'
  const evs = await fetchByCoords(coords, relays, query)
  return { name: title.slice(0, 120), events: evs, tentative: new Set() }
}
