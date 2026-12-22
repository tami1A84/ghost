// 参加依頼受信者を選ぶ（pattern.editor）。フォローの中から名前で探す。npub・nprofile・確認済みアドレスでも足せる。
// DOM に触れない。

import { decode } from 'nostr-tools/nip19'
import { displayName, type ProfileLike } from './format'

const HEX64 = /^[0-9a-f]{64}$/

/** npub・nprofile・16進の公開鍵（nostr: が前についていてもよい）。読めなければ null。 */
export function pubkeyFromText(text: string): string | null {
  const v = text.trim().replace(/^nostr:/i, '')
  if (HEX64.test(v.toLowerCase())) return v.toLowerCase()
  if (!/^(npub|nprofile)1[02-9ac-hj-np-z]+$/i.test(v)) return null
  try {
    const r = decode(v.toLowerCase())
    if (r.type === 'npub') return r.data
    if (r.type === 'nprofile') return r.data.pubkey
  } catch {
    /* 読めない */
  }
  return null
}

/** name@domain の形だけ（小文字に直す）。だめなら null。 */
export function parseAddress(text: string): { name: string; domain: string } | null {
  const v = text.trim().toLowerCase()
  if (v.length > 254) return null
  const m = /^([a-z0-9._-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(v)
  return m ? { name: m[1]!, domain: m[2]! } : null
}

/** アドレス（NIP-05）から公開鍵を引く。確かめられなければ null。 */
export async function resolveAddress(text: string, fetchFn: typeof fetch = fetch): Promise<string | null> {
  const a = parseAddress(text)
  if (!a) return null
  try {
    const res = await fetchFn(`https://${a.domain}/.well-known/nostr.json?name=${encodeURIComponent(a.name)}`, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { names?: Record<string, unknown> }
    const pk = data?.names?.[a.name]
    return typeof pk === 'string' && HEX64.test(pk.toLowerCase()) ? pk.toLowerCase() : null
  } catch {
    return null
  }
}

/** kind:3 の p タグ（重ねない、並びのとおり）。 */
export function followsOf(e: { tags: string[][] } | null): string[] {
  const out: string[] = []
  for (const t of e?.tags ?? []) if (t[0] === 'p' && t[1] && HEX64.test(t[1]) && !out.includes(t[1])) out.push(t[1])
  return out
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase()

/** 名前で探す（表示名・名前・アドレスの前方一致を先に、含むものを後に）。選んだ人は除く。 */
export function searchPeople(
  q: string,
  candidates: string[],
  names: Map<string, ProfileLike>,
  exclude: Set<string>,
  limit = 8,
): string[] {
  const k = norm(q.trim())
  if (!k) return []
  const head: string[] = []
  const inside: string[] = []
  for (const pk of candidates) {
    if (exclude.has(pk)) continue
    const p = names.get(pk)
    const words = [displayName(pk, p), p?.name ?? '', p?.display_name ?? '', p?.nip05 ?? ''].map(norm).filter(Boolean)
    if (words.some((w) => w.startsWith(k))) head.push(pk)
    else if (words.some((w) => w.includes(k))) inside.push(pk)
    if (head.length >= limit) break
  }
  return [...head, ...inside].slice(0, limit)
}
