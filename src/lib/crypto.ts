// 写真のファイルの暗号化（flow.upload）。サーバーに置くのは、端末で暗号化したバイト列だけ。
// 1枚ごとに新しい鍵（AES-256-GCM）と nonce を作る。鍵は、その写真の記録（NIP-44 で暗号化）の中にだけ入れる。

export function toB64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) throw new Error('bad hex')
  return new Uint8Array(hex.match(/../g)?.map((b) => parseInt(b, 16)) ?? [])
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)))
}

export interface Sealed {
  /** 暗号化したバイト列（サーバーに置くもの） */
  bytes: Uint8Array
  /** 暗号化したバイト列の SHA-256（Blossom の名前） */
  x: string
  key: string
  iv: string
}

/** 暗号化する。鍵と nonce は毎回新しく作る。 */
export async function seal(plain: Uint8Array): Promise<Sealed> {
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const bytes = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain as BufferSource))
  const out = { bytes, x: await sha256Hex(bytes), key: toB64(raw), iv: toB64(iv) }
  raw.fill(0)
  return out
}

/** 復号する。鍵が違う・中身が書き換えられていれば、例外になる（GCM の検証）。 */
export async function open(cipher: Uint8Array, keyB64: string, ivB64: string): Promise<Uint8Array> {
  const raw = fromB64(keyB64)
  if (raw.length !== 32) throw new Error('bad key')
  const iv = fromB64(ivB64)
  if (iv.length !== 12) throw new Error('bad iv')
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['decrypt'])
  raw.fill(0)
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, cipher as BufferSource))
}

/** 記録の id や d タグに使う乱数（16バイトの hex）。 */
export function randomId(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)))
}
