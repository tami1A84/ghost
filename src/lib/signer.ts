// パスキーのほかの、隠した入り口（flow.signin の「隠した入り口」。オーナーの依頼、2026-12-27）。
// NIP-07 の拡張機能と、Nostr Login（NIP-46 の署名アプリ）。@twig の家族で同じ文（共通部品のコピー、foundation.family）。
// 秘密鍵は、拡張機能か署名アプリの中にあり、このアプリには来ない。署名・暗号化・復号を、1つずつ頼む。
// nostr-login のライブラリは使わない（よそのページを iframe とポップアップで開くため、CSP を緩めることになる）。

import { NosskeyManager, type NostrEvent, type NostrKeyInfo } from 'nosskey-sdk'
import { BunkerSigner, parseBunkerInput } from 'nostr-tools/nip46'
import type { WindowNostr } from 'nostr-tools/nip07'
import { SimplePool } from 'nostr-tools/pool'
import { generateSecretKey, verifyEvent, type Event } from 'nostr-tools/pure'
import { bytesToHex, hexToBytes } from 'nostr-tools/utils'

export const SIGNER_TEXT = {
  noExtension: 'このブラウザに、NIP-07の拡張機能が見つかりません。',
  badAddress: '接続先が正しくありません。',
  otherAccount: '拡張機能のアカウントが、サインインしたときと違います。',
  signExtension: '拡張機能が署名しませんでした。もう一度お試しください。',
  signApp: '署名アプリが署名しませんでした。もう一度お試しください。',
  silent: '署名アプリから返事がありません。署名アプリを開いてから、もう一度お試しください。',
  noCipher: 'この拡張機能では、暗号化したものを扱えません。',
  notSealed: '暗号化できませんでした。もう一度お試しください。',
  notOpened: '暗号化したものを開けませんでした。',
}

type Saved =
  | { type: 'nip07'; pubkey: string }
  /** client は、この端末と署名アプリのあいだの通信だけに使う鍵。人の秘密鍵ではない */
  | { type: 'nip46'; pubkey: string; client: string; remote: string; relays: string[] }

const SLOT = 'atwig:signer'
const HEX64 = /^[0-9a-f]{64}$/
/** 署名アプリの返事を待つ時間（スマートフォンを手に取って、許可を押すまで） */
const WAIT_MS = 45_000

let saved: Saved | null = load()
let remote: BunkerSigner | null = null

function load(): Saved | null {
  try {
    const v = JSON.parse(localStorage.getItem(SLOT) ?? 'null') as Saved | null
    if (!v || !HEX64.test(v.pubkey)) return null
    if (v.type === 'nip07') return { type: 'nip07', pubkey: v.pubkey }
    if (v.type !== 'nip46' || !HEX64.test(v.client) || !HEX64.test(v.remote) || !Array.isArray(v.relays)) return null
    const relays = v.relays.filter(isRelay)
    return relays.length ? { type: 'nip46', pubkey: v.pubkey, client: v.client, remote: v.remote, relays } : null
  } catch {
    return null
  }
}

function isRelay(v: unknown): v is string {
  try {
    const u = new URL(String(v))
    return typeof v === 'string' && v.length <= 256 && u.protocol === 'wss:' && !u.username && !u.password
  } catch {
    return false
  }
}

function keep(next: Saved): string {
  saved = next
  strikes = 0
  shut = false
  try {
    localStorage.setItem(SLOT, JSON.stringify(next))
  } catch {
    /* 残せなければ、開き直したときに、もう一度サインインする */
  }
  return next.pubkey
}

/** 隠した入り口から入っているときの、自分の公開鍵。パスキーで入っているときは null。 */
export const otherPubkey = (): string | null => saved?.pubkey ?? null

export function forgetOther() {
  saved = null
  void remote?.close()
  remote = null
  try {
    localStorage.removeItem(SLOT)
  } catch {
    /* 消せなくても、この起動のあいだは使わない */
  }
}

// ── 伝える ─────────────────────────────
// うまくいかなかった理由は、ここから1文で伝える。呼んだ側には「自分でやめた」（AbortError）として返し、同じことを2度言わない。

let tell: (text: string) => void = () => {}
let openPage: (url: string) => void = () => {}
/** 画面の側で、理由の1文と、署名アプリの確認のページを出す（src/ui/other-signin.ts）。 */
export function watchSigner(on: { tell: (text: string) => void; openPage: (url: string) => void }) {
  tell = on.tell
  openPage = on.openPage
}

const stopped = () => new DOMException('signer', 'AbortError')
function stop(text: string): never {
  tell(text)
  throw stopped()
}

/** 開けなかった。rest が true なら、この起動のあいだは、もう頼まない（1通ごとに確認が出続けないように）。 */
export class CannotOpen extends Error {
  constructor(readonly rest: boolean) {
    super('cannot open')
    this.name = 'CannotOpen'
  }
}

type Reason = 'silent' | 'refused' | 'other'
function reasonOf(e: unknown): Reason {
  const text = String((e as Error | null)?.message ?? e)
  // nostr-tools の nip46：返事がない、リレーに送れない、窓が閉じた
  if (/^nostr-tools\/nip46: (timeout|failed to send|subscription|signer was closed)|not open anymore/.test(text)) return 'silent'
  return /den(y|ied)|reject|clos|cancel|refus|abort|not (allowed|authorized)|unauthori|permission/i.test(text) ? 'refused' : 'other'
}

// ── NIP-07 の拡張機能 ───────────────────────

/** 拡張機能は、ページより少し遅れて入ることがある。 */
async function findExtension(): Promise<WindowNostr | null> {
  for (let i = 0; ; i++) {
    const n = (window as { nostr?: WindowNostr }).nostr
    if (typeof n?.signEvent === 'function') return n
    if (i === 10) return null
    await new Promise((r) => setTimeout(r, 100))
  }
}

// 確認の窓が重なると取りこぼす拡張機能があるので、1つずつ頼む
let turn: Promise<unknown> = Promise.resolve()
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = turn.then(job)
  turn = run.catch(() => {})
  return run
}

/** 拡張機能で入る。失敗は1文の Error（message をそのまま出せる）。 */
export async function signInWithExtension(): Promise<string> {
  const n = await findExtension()
  if (!n) throw new Error(SIGNER_TEXT.noExtension)
  const pubkey = String(await n.getPublicKey()).toLowerCase()
  if (!HEX64.test(pubkey)) throw new Error('bad pubkey')
  return keep({ type: 'nip07', pubkey })
}

/** 前に拡張機能で入っていた人を、そのまま引き継ぐ（リレー）。 */
export function resumeExtension(pubkey: unknown) {
  if (typeof pubkey === 'string' && HEX64.test(pubkey)) keep({ type: 'nip07', pubkey })
}

// ── Nostr Login（NIP-46） ──────────────────────

/** 頼むことの一覧（NIP-46 の perms）。アプリごとの種類は、鍵を作るとき（keys.ts）に渡す。 */
let perms: string[] = []
let appName = ''

function connectTo(client: string, pubkey: string, relays: string[]): BunkerSigner {
  return BunkerSigner.fromBunker(
    hexToBytes(client),
    { pubkey, relays, secret: null },
    {
      pool: new SimplePool({ enablePing: true, enableReconnect: true }),
      timeout: WAIT_MS,
      onauth: (url) => {
        if (/^https:\/\//.test(url)) openPage(url)
      },
    },
  )
}

/** 署名アプリの接続先（bunker:// か name@example.com）で入る。 */
export async function signInWithApp(input: string): Promise<string> {
  const to = await parseBunkerInput(input.trim())
  const relays = [...new Set(to?.relays ?? [])].filter(isRelay).slice(0, 5)
  if (!to || !HEX64.test(to.pubkey) || !relays.length) throw new Error(SIGNER_TEXT.badAddress)
  const client = bytesToHex(generateSecretKey())
  const signer = connectTo(client, to.pubkey, relays)
  try {
    await signer.sendRequest('connect', [to.pubkey, to.secret ?? '', perms.join(','), JSON.stringify({ name: appName, url: location.origin })])
    // 接続先の鍵と、人の鍵は、違うことがある
    const pubkey = String(await signer.getPublicKey()).toLowerCase()
    if (!HEX64.test(pubkey)) throw new Error('bad pubkey')
    remote = signer
    return keep({ type: 'nip46', pubkey, client, remote: to.pubkey, relays })
  } catch (e) {
    void signer.close()
    throw reasonOf(e) === 'silent' ? new Error(SIGNER_TEXT.silent) : e
  }
}

async function viaApp<T>(s: Extract<Saved, { type: 'nip46' }>, job: (r: BunkerSigner) => Promise<T>): Promise<T> {
  remote ??= connectTo(s.client, s.remote, s.relays)
  const used = remote
  try {
    return await job(used)
  } catch (e) {
    // 返事がなければ、次はつなぎ直す（スマートフォンが眠っていたあと、など）
    if (reasonOf(e) === 'silent' && remote === used) {
      void used.close()
      remote = null
    }
    throw e
  }
}

// ── 頼む ──────────────────────────────

type Template = { kind: number; created_at: number; tags: string[][]; content: string }

async function signOther(s: Saved, e: NostrEvent): Promise<Event> {
  const t: Template = { kind: e.kind, created_at: e.created_at ?? Math.floor(Date.now() / 1000), tags: e.tags ?? [], content: e.content }
  let signed: Event
  try {
    if (s.type === 'nip07') {
      const n = await findExtension()
      if (!n) stop(SIGNER_TEXT.noExtension)
      signed = await inTurn(() => n.signEvent(structuredClone(t)))
    } else signed = await viaApp(s, (r) => r.signEvent(t))
  } catch (err) {
    if (err instanceof DOMException && err.message === 'signer') throw err
    stop(s.type === 'nip07' ? SIGNER_TEXT.signExtension : reasonOf(err) === 'silent' ? SIGNER_TEXT.silent : SIGNER_TEXT.signApp)
  }
  if (signed?.pubkey !== s.pubkey) stop(s.type === 'nip07' ? SIGNER_TEXT.otherAccount : SIGNER_TEXT.signApp)
  // 頼んだものと違うものは使わない
  const same = signed.kind === t.kind && signed.content === t.content && signed.created_at === t.created_at && JSON.stringify(signed.tags) === JSON.stringify(t.tags)
  if (!same || !verifyEvent(signed)) throw new Error('bad signature')
  return signed
}

type Cipher = 'nip44' | 'nip04'

/** 暗号化・復号を頼む。扱えない拡張機能なら null。 */
async function cipher(s: Saved, way: Cipher, act: 'encrypt' | 'decrypt', peer: string, text: string): Promise<string | null> {
  if (s.type === 'nip07') {
    const n = await findExtension()
    const box = n?.[way]
    if (typeof box?.[act] !== 'function') return null
    return inTurn(() => box[act](peer, text))
  }
  return viaApp(s, (r) =>
    way === 'nip44' ? (act === 'encrypt' ? r.nip44Encrypt(peer, text) : r.nip44Decrypt(peer, text)) : act === 'encrypt' ? r.nip04Encrypt(peer, text) : r.nip04Decrypt(peer, text),
  )
}

async function seal(s: Saved, way: Cipher, peer: string, text: string): Promise<string> {
  let out: string | null
  try {
    out = await cipher(s, way, 'encrypt', peer, text)
  } catch (e) {
    stop(reasonOf(e) === 'silent' ? SIGNER_TEXT.silent : SIGNER_TEXT.notSealed)
  }
  return typeof out === 'string' ? out : stop(SIGNER_TEXT.noCipher)
}

let strikes = 0
let shut = false

/**
 * 開くのは、押していないとき（起動のとき、新しく届いたとき）にも頼む。断られても、1通ごとに聞き続けない：
 * 1回目は、次に画面に触れたときにやり直す（パスキーを閉じたときと同じ）。続けて2回断られたら、1文で伝えて、この起動のあいだは頼まない。
 * 中身が壊れているだけなら、その1つを飛ばす。飛ばすのが続くときも、断られたのと見分けられないので、やめる。
 */
async function unseal(s: Saved, way: Cipher, peer: string, payload: string): Promise<string> {
  if (shut) throw new CannotOpen(true)
  let out: string | null
  try {
    out = await cipher(s, way, 'decrypt', peer, payload)
  } catch (e) {
    const reason = reasonOf(e)
    strikes += reason === 'other' ? 1 : 3
    if (strikes < 6) throw reason === 'other' ? new CannotOpen(false) : stopped()
    shut = true
    tell(reason === 'silent' ? SIGNER_TEXT.silent : SIGNER_TEXT.notOpened)
    throw new CannotOpen(true)
  }
  if (typeof out !== 'string') {
    shut = true
    tell(SIGNER_TEXT.noCipher)
    throw new CannotOpen(true)
  }
  strikes = 0
  return out
}

/**
 * 鍵を使う口。隠した入り口から入っているときは、拡張機能か署名アプリに頼む。
 * パスキーで入っているときは、NosskeyManager のまま（何も変わらない）。
 */
export class Keys extends NosskeyManager {
  constructor(options: ConstructorParameters<typeof NosskeyManager>[0], app: { name: string; kinds: number[] }) {
    super(options)
    appName = app.name
    perms = [...app.kinds.map((k) => `sign_event:${k}`), 'nip44_encrypt', 'nip44_decrypt', 'nip04_decrypt']
  }
  override getCurrentKeyInfo(): NostrKeyInfo | null {
    return saved ? null : super.getCurrentKeyInfo()
  }
  /** パスキーの鍵に替えたら、隠した入り口のほうは忘れる。 */
  override setCurrentKeyInfo(info: NostrKeyInfo) {
    if (saved) forgetOther()
    super.setCurrentKeyInfo(info)
  }
  override clearCurrentKeyInfo() {
    if (saved) forgetOther()
    super.clearCurrentKeyInfo()
  }
  override async getPublicKey(): Promise<string> {
    return saved ? saved.pubkey : super.getPublicKey()
  }
  override async signEvent(e: NostrEvent): Promise<NostrEvent> {
    return saved ? signOther(saved, e) : super.signEvent(e)
  }
  override async nip44Encrypt(peer: string, text: string): Promise<string> {
    return saved ? seal(saved, 'nip44', peer, text) : super.nip44Encrypt(peer, text)
  }
  override async nip44Decrypt(peer: string, payload: string): Promise<string> {
    return saved ? unseal(saved, 'nip44', peer, payload) : super.nip44Decrypt(peer, payload)
  }
  override async nip04Encrypt(peer: string, text: string): Promise<string> {
    return saved ? seal(saved, 'nip04', peer, text) : super.nip04Encrypt(peer, text)
  }
  override async nip04Decrypt(peer: string, payload: string): Promise<string> {
    return saved ? unseal(saved, 'nip04', peer, payload) : super.nip04Decrypt(peer, payload)
  }
}
