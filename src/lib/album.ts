// 共有アルバムの鍵と、参加の知らせ（flow.share）。
//
// アルバムごとに、新しい Nostr の鍵を1組作る。メンバーはその秘密鍵を持ち、アルバムの中身は、
// その鍵どうしの NIP-44 の会話の鍵で暗号化する（アルバムの公開鍵を知っているだけでは読めない）。
// 秘密鍵は、NIP-59 の gift wrap でメンバー1人ずつに届ける（「メッセージ」と同じ包み方）。
// gift wrap の外側には p（相手）と k（30078）だけを付ける。「写真」は k が 30078 の包みだけを開き、ほかの包み（DM）には触れない。

import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure'
import { v2 as nip44 } from 'nostr-tools/nip44'
import { fromHex, toHex } from './crypto'
import { APP, KIND_APP } from './photos'

export const KIND_SEAL = 13
export const KIND_WRAP = 1059
const TWO_DAYS = 2 * 24 * 60 * 60
const MAX_PAYLOAD = 64 * 1024
const HEX64 = /^[0-9a-f]{64}$/

/** 自分の鍵を持つもの。NosskeyManager がこの形を満たす。 */
export interface Signer {
  nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string>
  nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string>
  signEvent(event: { kind: number; content: string; tags: string[][]; created_at: number; pubkey?: string }): Promise<unknown>
}

export interface AlbumKeys {
  pk: string
  sk: string
  /** アルバムの中身を暗号化する会話の鍵 */
  ck: Uint8Array
}

export function albumKeys(skHex: string): AlbumKeys {
  const sk = fromHex(skHex)
  const pk = getPublicKey(sk)
  return { pk, sk: skHex, ck: nip44.utils.getConversationKey(sk, pk) }
}

export function newAlbum(): AlbumKeys {
  const sk = generateSecretKey()
  try {
    return albumKeys(toHex(sk))
  } finally {
    sk.fill(0)
  }
}

export const sealForAlbum = (a: AlbumKeys, text: string) => nip44.encrypt(text, a.ck)
export const openForAlbum = (a: AlbumKeys, payload: string) => nip44.decrypt(payload, a.ck)

const now = () => Math.floor(Date.now() / 1000)
function randomPast(base = now()): number {
  const r = new Uint32Array(1)
  crypto.getRandomValues(r)
  return base - (r[0]! % TWO_DAYS)
}

export interface Invite {
  album: string
  sk: string
  owner: string
  /** 送られたときのアルバムの名前（参加する前の表示だけに使う） */
  name: string
  at: number
}

export const inviteD = (album: string) => `${APP}:invite:${album}`

/** 参加の知らせを、1人宛てに包む（rumor kind:30078 → seal kind:13 → gift wrap kind:1059）。 */
export async function wrapInvite(signer: Signer, me: string, a: AlbumKeys, name: string, to: string): Promise<Event> {
  const base = {
    pubkey: me,
    created_at: now(),
    kind: KIND_APP,
    tags: [
      ['d', inviteD(a.pk)],
      ['p', to],
    ],
    content: JSON.stringify({ sk: a.sk, owner: me, name }),
  }
  const rumor = { ...base, id: getEventHash(base) }
  const seal = (await signer.signEvent({
    kind: KIND_SEAL,
    content: await signer.nip44Encrypt(to, JSON.stringify(rumor)),
    tags: [],
    created_at: randomPast(),
    pubkey: me,
  })) as Event
  if (!seal.id || !seal.sig || seal.pubkey !== me) throw new Error('seal was not signed')
  const ephemeral = generateSecretKey()
  try {
    const key = nip44.utils.getConversationKey(ephemeral, to)
    return finalizeEvent(
      {
        kind: KIND_WRAP,
        content: nip44.encrypt(JSON.stringify(seal), key),
        tags: [
          ['p', to],
          ['k', String(KIND_APP)],
        ],
        created_at: randomPast(),
      },
      ephemeral,
    )
  } finally {
    ephemeral.fill(0)
  }
}

/**
 * 参加の知らせを開いて確かめる。どこかで合わなければ null。
 * 順：wrap の署名 → 復号 → seal の署名 → seal の復号 → rumor と seal の作者の一致 → 中身の秘密鍵とアルバムの公開鍵の一致。
 */
export async function unwrapInvite(signer: Signer, wrap: Event, me: string): Promise<Invite | null> {
  if (wrap.kind !== KIND_WRAP || wrap.content.length > MAX_PAYLOAD) return null
  if (!wrap.tags.some((t) => t[0] === 'p' && t[1] === me)) return null
  if (!wrap.tags.some((t) => t[0] === 'k' && t[1] === String(KIND_APP))) return null
  if (!verifyEvent(wrap)) return null
  let seal: Event
  try {
    seal = JSON.parse(await signer.nip44Decrypt(wrap.pubkey, wrap.content))
  } catch (e) {
    if (isUserCancel(e)) throw e
    return null
  }
  if (!seal || seal.kind !== KIND_SEAL || typeof seal.content !== 'string' || seal.content.length > MAX_PAYLOAD) return null
  if (!verifyEvent(seal)) return null
  let rumor: { id?: unknown; pubkey?: unknown; created_at?: unknown; kind?: unknown; tags?: unknown; content?: unknown }
  try {
    rumor = JSON.parse(await signer.nip44Decrypt(seal.pubkey, seal.content))
  } catch (e) {
    if (isUserCancel(e)) throw e
    return null
  }
  if (!rumor || rumor.kind !== KIND_APP || rumor.pubkey !== seal.pubkey || typeof rumor.content !== 'string') return null
  if (typeof rumor.created_at !== 'number' || !Array.isArray(rumor.tags)) return null
  const tags = rumor.tags as string[][]
  if (getEventHash(rumor as Parameters<typeof getEventHash>[0]) !== rumor.id) return null
  const d = tags.find((t) => t[0] === 'd')?.[1] ?? ''
  if (!tags.some((t) => t[0] === 'p' && t[1] === me)) return null
  let body: { sk?: unknown; owner?: unknown; name?: unknown }
  try {
    body = JSON.parse(rumor.content)
  } catch {
    return null
  }
  if (typeof body.sk !== 'string' || !HEX64.test(body.sk) || body.owner !== seal.pubkey) return null
  const a = albumKeys(body.sk)
  if (d !== inviteD(a.pk)) return null
  return { album: a.pk, sk: body.sk, owner: seal.pubkey, name: typeof body.name === 'string' ? body.name.slice(0, 400) : '', at: rumor.created_at }
}

export function isUserCancel(e: unknown): boolean {
  const name = (e as { name?: string })?.name
  return name === 'NotAllowedError' || name === 'AbortError'
}
