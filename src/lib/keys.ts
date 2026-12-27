// 鍵はパスキーが守る（flow.signin）。方式は @twig の家族と同じ Nosskey（共通部品のコピー、foundation.family）。
// 秘密鍵をアプリのコードへ取り出さない。署名は NosskeyManager に任せる。

import type { NostrKeyInfo } from 'nosskey-sdk'
import type { Event, EventTemplate } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'
import { Keys, otherPubkey } from './signer'

/** 家族のパスキーの rpId（オーナーの決定、2026-12-21）。*.atwig.xyz なら atwig.xyz。 */
export const FAMILY_RP_ID = 'atwig.xyz'
/** このアプリの置き場所（@twig の foundation.newapps：<app>.atwig.xyz）。 */
export const FAMILY_HOST = 'ghost.atwig.xyz'

/** パスキーを作ってよい場所。ビルドの環境変数 VITE_PASSKEY_HOSTS（カンマ区切り）でも足せる。 */
export const PASSKEY_HOSTS = [
  'localhost',
  FAMILY_HOST,
  ...String(import.meta.env.VITE_PASSKEY_HOSTS ?? '')
    .split(',')
    .map((s: string) => s.trim().toLowerCase())
    .filter(Boolean),
]

export function rpIdFor(host: string): string {
  const h = host.toLowerCase()
  return h === FAMILY_RP_ID || h.endsWith(`.${FAMILY_RP_ID}`) ? FAMILY_RP_ID : h
}

export function passkeyHostAllowed(host = location.hostname): boolean {
  return PASSKEY_HOSTS.includes(host)
}

/** 鍵を使う口。隠した入り口（signer.ts）から入っているときは、拡張機能か署名アプリに頼む。kinds は、このアプリが署名する種類。 */
export const keys = new Keys(
  {
    cacheOptions: { enabled: true, timeoutMs: 60_000 },
    storageOptions: { enabled: true },
    prfOptions: {
      rpId: rpIdFor(location.hostname),
      userVerification: 'required',
      residentKey: 'required',
      requireResidentKey: true,
    },
  },
  { name: 'ゴースト', kinds: [0, 1, 3, 5, 7, 13, 1018, 1063, 1068, 10000, 10002, 10003, 10007, 10030, 10050, 24242, 30000, 30006, 30030, 30078, 31922, 31923, 31925] },
)

// ── ロックまで鍵を開けておく（隅の小窓だけ。オーナーの決定、2026-12-26「ロックまで1回にして」） ──
// 鍵は SDK のキャッシュ（メモリー）の中だけ。ディスクには残さない。
// 開けておくのは、ロックを見張っているとダチョウが知らせてきたあいだだけ。知らせがなければ、いつもの60秒（corner.ts）。

const CACHE_MS = 60_000
/** ロックの知らせがなくても、ここで捨てる */
const HOLD_MS = 12 * 3_600_000
/** スリープを見つけるために、時計を見る間隔 */
const LOOK_MS = 30_000

let holding = false
let warmUntil = 0
/** スリープのあいだ、performance.now() は進まず、Date.now() は進む。その差 */
let drift = 0
let lookedAt = 0
let looking: ReturnType<typeof setInterval> | undefined
let onHeld: () => void = () => {}

const now = () => ({ wall: Date.now(), drift: Date.now() - performance.now() })

/** 鍵を捨てる。SDK は、持っていた鍵を0で消す。 */
function drop() {
  keys.clearAllCachedKeys()
  warmUntil = 0
}
/** スリープしていたか、長く止まっていたら、鍵を捨てて、いつもの60秒に戻す。時計が戻ったときも同じ。 */
function look() {
  if (!holding) return
  const t = now()
  if (Math.abs(t.drift - drift) > 15_000 || Math.abs(t.wall - lookedAt) > 5 * 60_000) return letGo()
  lookedAt = t.wall
  if (warmUntil && t.wall >= warmUntil) (drop(), onHeld())
}
/** 開けておく。もう開けていれば、そのまま。 */
export function hold() {
  look()
  if (holding) return
  // 時間を変えると、SDK は前の鍵を捨てる
  keys.setCacheOptions({ enabled: true, timeoutMs: HOLD_MS })
  warmUntil = 0
  holding = true
  const t = now()
  drift = t.drift
  lookedAt = t.wall
  looking = setInterval(look, LOOK_MS)
  onHeld()
}
/** 鍵をすぐ捨てて、いつもの60秒に戻す。確認の途中でも、そのあと開いた鍵は60秒で消える。 */
export function letGo() {
  clearInterval(looking)
  holding = false
  drop()
  keys.setCacheOptions({ enabled: true, timeoutMs: CACHE_MS })
  onHeld()
}
/** 見張りのない「呼ぶ」。開けておいた鍵があれば捨てる。 */
export const unguarded = () => void (holding && letGo())
/** ロックまで開けておく鍵を、いま持っているか */
export const isHeld = () => holding && !otherPubkey() && isWarm()
/** 持っているかが変わったら知らせる */
export const watchHeld = (fn: () => void) => void (onHeld = fn)

/** 鍵がキャッシュにある見込みか（SDK のキャッシュより少し短く見る） */
export function isWarm(): boolean {
  // 隠した入り口（signer.ts）から入っているときは、先に開けておく鍵がない。頼むたびに、拡張機能か署名アプリが確かめる
  if (otherPubkey()) return true
  look()
  return Date.now() < warmUntil
}
/** 鍵を使えたあとに呼ぶ。SDK のキャッシュは、開いたときから数えるので、開けておくあいだは延ばさない。 */
export function markWarm() {
  if (!holding) warmUntil = Date.now() + 50_000
  else if (!isWarm()) {
    warmUntil = Date.now() + HOLD_MS - 60_000
    onHeld()
  }
}

/**
 * 起動時の確認は getClientCapabilities()。isPrfSupported() は使わない。
 * extension:prf が false と返ったときだけ「使えない」。返さない・取れないときは使える扱い（foundation.family）。
 * 指紋や顔認証のないPC（Linux など）は userVerifyingPlatformAuthenticator が false になる。スマートフォンやセキュリティキーのパスキーは使えるので、見ない。
 * http と IP アドレスの場所では使えない。
 */
export async function passkeysUsable(): Promise<boolean> {
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return false
  if (/^\d+\.\d+\.\d+\.\d+$/.test(location.hostname)) return false
  const PKC = (globalThis as { PublicKeyCredential?: { getClientCapabilities?: () => Promise<Record<string, boolean>> } })
    .PublicKeyCredential
  if (!PKC) return false
  if (!PKC.getClientCapabilities) return true
  try {
    const caps = await PKC.getClientCapabilities()
    return caps['extension:prf'] !== false
  } catch {
    return true
  }
}

export function currentPubkey(): string | null {
  return otherPubkey() ?? keys.getCurrentKeyInfo()?.pubkey ?? null
}

/** 自分宛てに暗号化したものを開いているあいだの目印。Face ID は一度に1つしか出せないので、署名はその終わりを待つ。 */
let opening: Promise<unknown> | null = null

/** 自分宛てに暗号化したもの（ブロックの一覧）を開く。ほかのアプリの古い書き方（NIP-04）も読む。 */
export async function openOwn(payload: string): Promise<string> {
  const me = currentPubkey()
  if (!me) throw new Error('no key')
  look()
  const running = payload.includes('?iv=') ? keys.nip04Decrypt(me, payload) : keys.nip44Decrypt(me, payload)
  const done = running.catch(() => {})
  opening = done
  void done.then(() => {
    if (opening === done) opening = null
  })
  return running
}

/** 署名（Face IDで確認）。作者が自分の鍵と違えば受け取らない。 */
export async function sign(template: EventTemplate): Promise<Event> {
  if (opening && !otherPubkey()) await opening
  look()
  const me = currentPubkey()
  if (!me) throw new Error('no key')
  const signed = (await keys.signEvent({ ...template, pubkey: me })) as Event
  if (signed.pubkey !== me || !verifyEvent(signed)) throw new Error('bad signature')
  return signed
}

/** 「パスキーで始める」：新しいパスキーと、その PRF から直接作る Nostr の鍵。 */
export async function startWithNewPasskey(): Promise<string> {
  const credentialId = await keys.createPasskey({
    rp: { name: 'ゴースト', id: rpIdFor(location.hostname) },
    user: { name: 'ゴースト', displayName: 'ゴースト' },
  })
  const info = await keys.createNostrKey(credentialId)
  keys.setCurrentKeyInfo(info)
  return info.pubkey
}

export type LoginResult =
  | { status: 'restored'; pubkey: string }
  | { status: 'ambiguous'; candidates: NostrKeyInfo[] }
  | { status: 'unknown'; credentialId: string }

export async function loginWithExistingPasskey(): Promise<LoginResult> {
  const r = await keys.loginWithPasskey()
  if (r.status === 'restored') {
    keys.setCurrentKeyInfo(r.keyInfo)
    return { status: 'restored', pubkey: r.keyInfo.pubkey }
  }
  if (r.status === 'ambiguous') return { status: 'ambiguous', candidates: r.candidates }
  return { status: 'unknown', credentialId: r.credentialId }
}

/**
 * バックアップのファイルの鍵で入る。入る前に、そのパスキーでこの鍵を開けることを確かめる（署名するだけで送らない）。
 * 同じパスキーにつながった別の鍵は、この端末の一覧から外す。
 */
export async function signInWithBackup(info: NostrKeyInfo): Promise<string> {
  const check = await keys.signEventWithKeyInfo(
    { kind: 20000, content: '', tags: [], created_at: Math.floor(Date.now() / 1000) },
    info,
  )
  if (check.pubkey !== info.pubkey || !verifyEvent(check as Event)) throw new Error('backup does not match passkey')
  for (const other of keys.findKeyInfosByCredentialId(info.credentialId)) {
    if (other.pubkey !== info.pubkey) keys.removeKeyInfo(other.pubkey, other.credentialId)
  }
  keys.setCurrentKeyInfo(info)
  return info.pubkey
}

export function useKeyInfo(info: NostrKeyInfo): string {
  keys.setCurrentKeyInfo(info)
  return info.pubkey
}

export async function deriveFromPasskey(credentialId: string): Promise<string> {
  const bytes = new Uint8Array(credentialId.match(/../g)!.map((b) => parseInt(b, 16)))
  const info = await keys.createNostrKey(bytes)
  keys.setCurrentKeyInfo(info)
  return info.pubkey
}

/** 既存の秘密鍵の取り込み（wrap モード）。バックアップを保存してから finishImport() で完了にする。 */
export async function importSecretKey(seckey: Uint8Array): Promise<NostrKeyInfo> {
  try {
    const credentialId = await keys.createPasskey({
      rp: { name: 'ゴースト', id: rpIdFor(location.hostname) },
      user: { name: 'ゴースト', displayName: 'ゴースト' },
    })
    return await keys.importNostrKey(seckey, credentialId)
  } finally {
    seckey.fill(0)
  }
}

export function finishImport(info: NostrKeyInfo): string {
  keys.setCurrentKeyInfo(info)
  return info.pubkey
}

export function isKeyInfo(v: unknown): v is NostrKeyInfo {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.credentialId === 'string' && typeof o.pubkey === 'string' && typeof o.salt === 'string'
}

export function backupCurrent(): NostrKeyInfo | null {
  return keys.backupKeyInfo()
}

/** サインアウト：clearCurrentKeyInfo()。clearStoredKeyInfo() は使わない。 */
export function signOut() {
  keys.clearCurrentKeyInfo()
  letGo()
}
