// NIP-17 / NIP-59 の包み方と開き方（flow.send, flow.receive）。
//
// 包み：kind:14（署名しない rumor）→ seal kind:13（自分の鍵で署名、tags は空）
//      → gift wrap kind:1059（使い捨ての鍵で署名、p は相手だけ）
// 自分の鍵による暗号化・復号・署名は、すべて Signer（= NosskeyManager）を通す。
// 秘密鍵をアプリのコードへ取り出さない。使い捨ての鍵だけはここで作り、使ったら捨てる。

import { finalizeEvent, generateSecretKey, getEventHash, verifyEvent, type Event } from 'nostr-tools/pure'
import { v2 as nip44 } from 'nostr-tools/nip44'

export const KIND_CHAT = 14
export const KIND_FILE = 15
export const KIND_SEAL = 13
export const KIND_WRAP = 1059
export const KIND_REACTION = 7
export const KIND_DELETION = 5

/** 自分の鍵を持つもの。NosskeyManager がこの形を満たす。 */
export interface Signer {
  getPublicKey(): Promise<string>
  nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string>
  nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string>
  signEvent(event: { kind: number; content: string; tags: string[][]; created_at: number }): Promise<{
    id?: string
    pubkey?: string
    sig?: string
    kind: number
    content: string
    tags?: string[][]
    created_at?: number
  }>
}

export interface Rumor {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
}

const TWO_DAYS = 2 * 24 * 60 * 60
const MAX_PAYLOAD = 128 * 1024

const now = () => Math.floor(Date.now() / 1000)

/** seal と gift wrap の時刻：今から最大2日前までの乱数。 */
export function randomPast(base = now()): number {
  const r = new Uint32Array(1)
  crypto.getRandomValues(r)
  return base - (r[0]! % TWO_DAYS)
}

export function makeRumor(
  pubkey: string,
  kind: number,
  content: string,
  tags: string[][],
  created_at = now(),
): Rumor {
  const base = { pubkey, created_at, kind, tags, content }
  return { ...base, id: getEventHash(base) }
}

/** rumor を1人宛てに seal して gift wrap する。recipient は相手か自分。 */
export async function wrapFor(signer: Signer, rumor: Rumor, recipient: string): Promise<Event> {
  const sealContent = await signer.nip44Encrypt(recipient, JSON.stringify(rumor))
  const seal = await signer.signEvent({
    kind: KIND_SEAL,
    content: sealContent,
    tags: [],
    created_at: randomPast(),
  })
  if (!seal.id || !seal.sig || !seal.pubkey) throw new Error('seal was not signed')

  const ephemeral = generateSecretKey()
  try {
    const key = nip44.utils.getConversationKey(ephemeral, recipient)
    const content = nip44.encrypt(JSON.stringify(seal), key)
    return finalizeEvent(
      { kind: KIND_WRAP, content, tags: [['p', recipient]], created_at: randomPast() },
      ephemeral,
    )
  } finally {
    ephemeral.fill(0)
  }
}

export type Unwrapped = { rumor: Rumor; wrapId: string }

/**
 * 包みを開いて確かめる。どこかで合わなければ null（表示しない）。
 * 順：wrap の署名 → 復号 → seal の署名 → seal の復号 → rumor.pubkey と seal.pubkey の一致。
 * isBlocked が seal の差出人で true を返したら、rumor を開かずに捨てる。
 */
export async function unwrap(
  signer: Signer,
  wrap: Event,
  me: string,
  isBlocked: (pubkey: string) => boolean = () => false,
): Promise<Unwrapped | 'blocked' | null> {
  if (wrap.kind !== KIND_WRAP) return null
  if (!wrap.tags.some((t) => t[0] === 'p' && t[1] === me)) return null
  if (wrap.content.length > MAX_PAYLOAD) return null
  if (!verifyEvent(wrap)) return null

  let seal: Event
  try {
    seal = JSON.parse(await signer.nip44Decrypt(wrap.pubkey, wrap.content))
  } catch (e) {
    if (isUserCancel(e)) throw e
    return null
  }
  if (!seal || seal.kind !== KIND_SEAL || typeof seal.content !== 'string') return null
  if (seal.content.length > MAX_PAYLOAD) return null
  if (!verifyEvent(seal)) return null
  if (isBlocked(seal.pubkey)) return 'blocked'

  let rumor: Rumor
  try {
    rumor = JSON.parse(await signer.nip44Decrypt(seal.pubkey, seal.content))
  } catch (e) {
    if (isUserCancel(e)) throw e
    return null
  }
  if (!isRumor(rumor)) return null
  if (rumor.pubkey !== seal.pubkey) return null
  const id = getEventHash(rumor)
  if (rumor.id !== id) return null
  if ('sig' in rumor) return null // kind:14 に署名はない
  return { rumor, wrapId: wrap.id }
}

function isRumor(r: unknown): r is Rumor {
  if (!r || typeof r !== 'object') return false
  const o = r as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    typeof o.pubkey === 'string' &&
    /^[0-9a-f]{64}$/.test(o.pubkey) &&
    typeof o.created_at === 'number' &&
    typeof o.kind === 'number' &&
    typeof o.content === 'string' &&
    Array.isArray(o.tags) &&
    o.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string'))
  )
}

/** Face ID を閉じた・ユーザーの操作が要る、などは「失敗」ではなく後でやり直す。 */
export function isUserCancel(e: unknown): boolean {
  return e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')
}

/** 会話の相手：自分が送った写しなら p タグの相手、そうでなければ差出人。 */
export function peerOf(rumor: Rumor, me: string): string | null {
  if (rumor.pubkey !== me) return rumor.pubkey
  const p = rumor.tags.find((t) => t[0] === 'p' && t[1] && t[1] !== me)?.[1]
  if (p) return p
  // 自分宛てのメモ（p が自分だけ）は扱わない（1対1の会話だけを作る）
  return null
}
