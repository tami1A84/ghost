// 鍵はパスキーが守る（flow.signin）。方式は @twig の家族と同じ Nosskey（共通部品のコピー、foundation.family）。
// 秘密鍵をアプリのコードへ取り出さない。署名は NosskeyManager に任せる。

import { NosskeyManager, type NostrKeyInfo } from 'nosskey-sdk'
import type { Event, EventTemplate } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'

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

export const keys = new NosskeyManager({
  cacheOptions: { enabled: true, timeoutMs: 60 * 1000 },
  storageOptions: { enabled: true },
  prfOptions: {
    rpId: rpIdFor(location.hostname),
    userVerification: 'required',
    residentKey: 'required',
    requireResidentKey: true,
  },
})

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
  return keys.getCurrentKeyInfo()?.pubkey ?? null
}

/** 自分宛てに暗号化したものを開いているあいだの目印。Face ID は一度に1つしか出せないので、署名はその終わりを待つ。 */
let opening: Promise<unknown> | null = null

/** 自分宛てに暗号化したもの（ブロックの一覧）を開く。ほかのアプリの古い書き方（NIP-04）も読む。 */
export async function openOwn(payload: string): Promise<string> {
  const me = currentPubkey()
  if (!me) throw new Error('no key')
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
  if (opening) await opening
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
}
