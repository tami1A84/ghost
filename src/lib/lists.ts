// リレーのリスト（flow.publish）。読み取り（タグ → 行）と、保存（行 → タグ）。
// 保存のときは、このアプリが扱わないタグを残し、リレーの部分だけを差し替える。

import { relayUrl } from './format'

export type ListKind = 10002 | 10050 | 10007

export interface ListMeta {
  kind: ListKind
  title: string
  /** リレーの画面の中の欄の見出し。 */
  section?: string
  /** リレーを表すタグの名前。 */
  tag: 'r' | 'relay'
  icon: 'arrows' | 'bubble' | 'search'
}

export const LISTS: ListMeta[] = [
  { kind: 10002, title: 'リレー', section: '読み・書き', tag: 'r', icon: 'arrows' },
  { kind: 10050, title: 'メッセージ', section: 'メッセージの受信用', tag: 'relay', icon: 'bubble' },
  { kind: 10007, title: '検索', section: '検索', tag: 'relay', icon: 'search' },
]

/** リレーの画面（#/relays）にまとめるリスト。順も画面の順。 */
export const RELAY_SCREEN: ListKind[] = [10002, 10050, 10007]

export function listMeta(kind: number): ListMeta | undefined {
  return LISTS.find((l) => l.kind === kind)
}

export interface Entry {
  url: string
  read: boolean
  write: boolean
}

export interface ListEventLike {
  kind: number
  tags: string[][]
  content: string
  created_at: number
}

/** タグ → 行。重複は先のものに、10002 の印はまとめる。 */
export function parseList(kind: ListKind, event: ListEventLike | null): Entry[] {
  if (!event) return []
  const meta = listMeta(kind)!
  const out: Entry[] = []
  for (const t of event.tags) {
    if (t[0] !== meta.tag) continue
    const url = relayUrl(t[1])
    if (!url) continue
    let read = true
    let write = true
    if (kind === 10002) {
      if (t[2] === 'read') write = false
      else if (t[2] === 'write') read = false
    }
    const cur = out.find((e) => e.url === url)
    if (cur) {
      cur.read ||= read
      cur.write ||= write
    } else out.push({ url, read, write })
  }
  return out
}

/** 行 → タグ。元のイベントの、リレー以外のタグ（と content）を残す。 */
export function buildListTags(kind: ListKind, entries: Entry[], base: ListEventLike | null): string[][] {
  const meta = listMeta(kind)!
  const kept = (base?.tags ?? []).filter((t) => t[0] !== meta.tag)
  const relays = entries.map((e) => {
    if (kind !== 10002 || (e.read && e.write)) return [meta.tag, e.url]
    return [meta.tag, e.url, e.read ? 'read' : 'write']
  })
  return [...relays, ...kept]
}

export function sameEntries(a: Entry[], b: Entry[]): boolean {
  return (
    a.length === b.length && a.every((e, i) => e.url === b[i]!.url && e.read === b[i]!.read && e.write === b[i]!.write)
  )
}

/** リレーのカードの要約：読み・書き・受信用（foundation.voice）。 */
export function relaySummary(nip65: Entry[], inbox: Entry[]): string {
  const parts: string[] = []
  if (nip65.length) parts.push(summary(10002, nip65))
  if (inbox.length) parts.push(summary(10050, inbox))
  return parts.length ? parts.join('・') : '未設定'
}

/** カードの要約（foundation.voice）。 */
export function summary(kind: ListKind, entries: Entry[]): string {
  if (!entries.length) return '未設定'
  if (kind === 10002) {
    const r = entries.filter((e) => e.read).length
    const w = entries.filter((e) => e.write).length
    return `読み ${r}・書き ${w}`
  }
  if (kind === 10050) return `受信用 ${entries.length}`
  return `${entries.length}件`
}

export function markLabel(e: Entry): string {
  return e.read && e.write ? '読み書き' : e.read ? '読み' : '書き'
}

/** NIP-09 の削除の依頼（kind:5）の中身。自分のイベントだけ、`e` と `k` を1件ずつ。 */
export function deletionTemplate(
  me: string,
  events: { id: string; kind: number; pubkey: string }[],
  now = Math.floor(Date.now() / 1000),
) {
  const mine = events.filter((e) => e.pubkey === me && /^[0-9a-f]{64}$/.test(e.id)).slice(0, 100)
  const kinds = [...new Set(mine.map((e) => e.kind))]
  return {
    kind: 5,
    created_at: now,
    content: '',
    tags: [...mine.map((e) => ['e', e.id]), ...kinds.map((k) => ['k', String(k)])],
  }
}
