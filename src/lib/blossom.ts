// 画像の置き場所（Blossom、BUD-02・BUD-03・BUD-11）。絵文字の画像は、自分の置き場所のリスト（kind:10063）の先頭から順に、
// なければ初期の置き場所に送る。送るのは「追加」を押したときだけ（flow.publish）。DOM に触れない。

import type { Event, EventTemplate } from 'nostr-tools'

/** 自分のリストがないときの置き場所（オーナーに確かめるまでの初期値、2026-12-22）。 */
export const DEFAULT_SERVERS = ['https://blossom.primal.net', 'https://nostr.download']

export type Sign = (t: EventTemplate) => Promise<Event>
export type Fetch = (input: string, init: RequestInit) => Promise<Response>

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Base64url（パディングなし）。 */
export function base64url(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 送り先の1つだけに使える、その画像だけの許可（kind:24242）。5分で切れる。 */
export function uploadAuth(server: string, sha256: string, at = Math.floor(Date.now() / 1000)): EventTemplate {
  return {
    kind: 24242,
    created_at: at,
    content: '絵文字の画像を送る',
    tags: [
      ['t', 'upload'],
      ['x', sha256],
      ['server', new URL(server).hostname.toLowerCase()],
      ['expiration', String(at + 300)],
    ],
  }
}

export interface Uploaded {
  url: string
  sha256: string
  server: string
}

/** 返ってきた記述を確かめる：同じハッシュで、https: の URL。 */
export function checkDescriptor(v: unknown, sha256: string): string | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (o.sha256 !== sha256 || typeof o.url !== 'string') return null
  try {
    const u = new URL(o.url)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}

/** 先頭の置き場所から順に送り、最初に受け取ったところの URL を返す。どこにも届かなければ投げる。 */
export async function upload(
  bytes: Uint8Array,
  type: string,
  servers: string[],
  sign: Sign,
  fetchFn: Fetch = (i, init) => fetch(i, init),
): Promise<Uploaded> {
  const sha256 = await sha256Hex(bytes)
  for (const server of servers) {
    try {
      const auth = await sign(uploadAuth(server, sha256))
      const res = await fetchFn(`${server}/upload`, {
        method: 'PUT',
        headers: {
          Authorization: `Nostr ${base64url(JSON.stringify(auth))}`,
          'Content-Type': type,
          'X-SHA-256': sha256,
        },
        body: bytes as BodyInit,
        referrerPolicy: 'no-referrer',
      })
      if (!res.ok) continue
      const url = checkDescriptor(await res.json(), sha256)
      if (url) return { url, sha256, server }
    } catch (e) {
      // Face ID を自分で閉じたときは、ほかの置き場所を試さない
      const name = (e as { name?: string })?.name
      if (name === 'NotAllowedError' || name === 'AbortError') throw e
    }
  }
  throw new Error('not uploaded')
}
