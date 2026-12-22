// 「写真」の記録（kind:30078）を読む。読むのはアルバムの名前と枚数だけで、写真そのものは開かない。
// 形は tami1A84/photo の src/lib/records.ts と album.ts に合わせる。

import type { Event } from 'nostr-tools'
import { v2 as nip44 } from 'nostr-tools/nip44'
import { getPublicKey } from 'nostr-tools/pure'

export const KIND_APP = 30078
const APP = 'photo.atwig.xyz'
const HEX64 = /^[0-9a-f]{64}$/

const dOf = (e: Event) => e.tags.find((t) => t[0] === 'd')?.[1] ?? ''
const isDeleted = (e: Event) => e.tags.some((t) => t[0] === 'deleted') || !e.content

export function libraryCount(mine: Event[]): number {
  return new Set(mine.filter((e) => dOf(e).startsWith(`${APP}:lib:`) && !isDeleted(e)).map(dOf)).size
}

export function keyRecords(mine: Event[]): Event[] {
  return mine.filter((e) => dOf(e).startsWith(`${APP}:key:`) && !isDeleted(e))
}

export interface Album {
  pk: string
  owner: string
  d: string
  open(payload: string): string
}

/** 復号したアルバムの鍵。形が違えば null。 */
export function albumOf(json: string): Album | null {
  try {
    const o = JSON.parse(json) as { sk?: unknown; owner?: unknown }
    if (typeof o.sk !== 'string' || !HEX64.test(o.sk) || typeof o.owner !== 'string' || !HEX64.test(o.owner)) return null
    const sk = new Uint8Array(o.sk.match(/../g)!.map((b) => parseInt(b, 16)))
    const pk = getPublicKey(sk)
    const ck = nip44.utils.getConversationKey(sk, pk)
    sk.fill(0)
    return { pk, owner: o.owner, d: `${APP}:album:${pk}`, open: (p) => nip44.decrypt(p, ck) }
  } catch {
    return null
  }
}

export function albumName(json: string): string | null {
  try {
    const name = (JSON.parse(json) as { name?: unknown }).name
    return typeof name === 'string' && name.length <= 400 ? name : null
  } catch {
    return null
  }
}

export function sharedCount(events: Event[], album: string): number {
  return new Set(events.filter((e) => dOf(e).startsWith(`${APP}:shared:${album}:`) && !isDeleted(e)).map((e) => `${e.pubkey}:${dOf(e)}`)).size
}
