// 「写真」の記録（kind:30078）のうち、アルバムだけを読み書きする。写真そのものは開かない。
// 形は tami1A84/photo の src/lib/records.ts に合わせる。鍵と招待の包み方は album.ts（写真のコピー）。

import type { Event, EventTemplate } from 'nostr-tools'

export const KIND_APP = 30078
export const APP = 'photo.atwig.xyz'
const HEX64 = /^[0-9a-f]{64}$/

export const dOf = (e: Event) => e.tags.find((t) => t[0] === 'd')?.[1] ?? ''
const isDeleted = (e: Event) => e.tags.some((t) => t[0] === 'deleted') || !e.content

export function libraryCount(mine: Event[]): number {
  return new Set(mine.filter((e) => dOf(e).startsWith(`${APP}:lib:`) && !isDeleted(e)).map(dOf)).size
}

export function keyRecords(mine: Event[]): Event[] {
  return mine.filter((e) => dOf(e).startsWith(`${APP}:key:`) && !isDeleted(e))
}

export interface AlbumKey {
  sk: string
  owner: string
}

/** 復号したアルバムの鍵。形が違えば null。 */
export function parseAlbumKey(json: string): AlbumKey | null {
  try {
    const o = JSON.parse(json) as { sk?: unknown; owner?: unknown }
    if (typeof o.sk !== 'string' || !HEX64.test(o.sk) || typeof o.owner !== 'string' || !HEX64.test(o.owner)) return null
    return { sk: o.sk, owner: o.owner }
  } catch {
    return null
  }
}

export interface AlbumDef {
  name: string
  members: string[]
  hidden: string[]
}

export function parseAlbumDef(json: string): AlbumDef | null {
  try {
    const o = JSON.parse(json) as Record<string, unknown>
    if (!o || typeof o.name !== 'string' || o.name.length > 400) return null
    const members = Array.isArray(o.members) ? o.members.filter((m): m is string => typeof m === 'string' && HEX64.test(m)) : []
    const hidden = Array.isArray(o.hidden) ? o.hidden.filter((h): h is string => typeof h === 'string' && h.length <= 300) : []
    return { name: o.name, members: [...new Set(members)].slice(0, 200), hidden: hidden.slice(0, 5000) }
  } catch {
    return null
  }
}

export const albumD = (pk: string) => `${APP}:album:${pk}`

export function albumRecord(pk: string, content: string, now: number): EventTemplate {
  return { kind: KIND_APP, created_at: now, tags: [['d', albumD(pk)], ['p', pk]], content }
}
export function keyRecord(pk: string, content: string, now: number): EventTemplate {
  return { kind: KIND_APP, created_at: now, tags: [['d', `${APP}:key:${pk}`]], content }
}

export function sharedCount(events: Event[], album: string, members: string[]): number {
  const ok = new Set(members)
  return new Set(
    events.filter((e) => ok.has(e.pubkey) && dOf(e).startsWith(`${APP}:shared:${album}:`) && !isDeleted(e)).map((e) => `${e.pubkey}:${dOf(e)}`),
  ).size
}
