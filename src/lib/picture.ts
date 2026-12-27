// 画像をつくって、置き場所（Blossom）へ送る（flow.act）。絵文字の描き方は image.ts、送り方は blossom.ts（絵文字のコピー）。
// つなぐ先を絞るため（vercel.json の CSP）、送るのは KNOWN の置き場所だけ。

import type { Event, EventTemplate } from 'nostr-tools'
import { DEFAULT_SERVERS, upload } from './blossom'
import { exportPng, letteringText, pictureFrom, START_VIEW } from './image'

/** 写真の初期値。先頭から試し、2つめは予備（ポスト・カレンダー・写真と同じ、オーナーの指定、2026-12-27） */
export const PHOTO_SERVERS = ['https://blossom.band', 'https://blossom.primal.net']
/** こちらから選ぶ置き場所 */
export const SERVERS = [...new Set([...DEFAULT_SERVERS, ...PHOTO_SERVERS])]
/** つないでよい置き場所（CSP と同じ）。前の初期値は、自分の一覧（kind:10063）に入れている人だけに使う */
export const KNOWN = [...SERVERS, 'https://blossoml3001.site']

/** 「文字」の色。値は tokens.css の --clay-*（絵文字と同じ）。 */
export const CLAY: Record<string, string> = { 黄色: '--clay-yellow', 空色: '--clay-sky', 赤: '--clay-heart', 桃色: '--clay-cheek', 墨: '--clay-ink' }

export interface Made {
  bytes: Uint8Array
  type: string
}
export interface Painter {
  /** 文字の絵文字（6文字まで）。描けるものがなければ null */
  letters(text: string, color: string): Promise<Made | null>
  /** 写真を、絵文字の正方形にする */
  square(file: Blob): Promise<Made>
  /** 写真を描き直す（EXIF と位置情報を消す） */
  photo(file: Blob): Promise<Made>
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
const MAX_SIDE = 2048

export const painter: Painter = {
  async letters(text, color) {
    const t = letteringText(text)
    if (!t) return null
    const bytes = await exportPng({ kind: 'text', text: t, color: css(CLAY[color] ?? CLAY['黄色']!) }, START_VIEW, css('--font-rounded'), css('--clay-outline'))
    return { bytes, type: 'image/png' }
  },
  async square(file) {
    return { bytes: await exportPng(await pictureFrom(file), START_VIEW, css('--font-rounded'), css('--clay-outline')), type: 'image/png' }
  },
  async photo(file) {
    const bitmap = await createImageBitmap(file)
    const k = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(bitmap.width * k))
    c.height = Math.max(1, Math.round(bitmap.height * k))
    const x = c.getContext('2d')!
    x.fillStyle = 'white'
    x.fillRect(0, 0, c.width, c.height)
    x.drawImage(bitmap, 0, 0, c.width, c.height)
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92))
    if (!blob) throw new Error('not encoded')
    return { bytes: new Uint8Array(await blob.arrayBuffer()), type: 'image/jpeg' }
  },
}

export function dataUrl(m: Made): string {
  let s = ''
  for (let i = 0; i < m.bytes.length; i += 0x8000) s += String.fromCharCode(...m.bytes.subarray(i, i + 0x8000))
  return `data:${m.type};base64,${btoa(s)}`
}

/** 置き場所：自分の一覧（kind:10063）にあって、つないでよいもの → 初期値。 */
export function serversFor(mine: string[], first: string[]): string[] {
  return [...new Set([...mine.filter((s) => KNOWN.includes(s)), ...first, ...SERVERS])]
}

export type Put = (m: Made, servers: string[], sign: (t: EventTemplate) => Promise<Event>, note: string) => Promise<string>

export const put: Put = async (m, servers, sign, note) =>
  (await upload(m.bytes, m.type, servers, (t) => sign({ ...t, content: note }), acceptConverted)).url

/** 写真を描き直して置くサーバーは、元の写真のハッシュを nip94 の ox で返す（ポストの upload.js と同じ見方）。 */
async function acceptConverted(input: string, init: RequestInit): Promise<Response> {
  const res = await fetch(input, { ...init, credentials: 'omit' })
  if (!res.ok) return res
  const body = (await res.json()) as Record<string, unknown>
  const nip94 = body.nip94 as string[][] | { tags?: string[][] } | undefined
  const tags = Array.isArray(nip94) ? nip94 : (nip94?.tags ?? [])
  const ox = tags.find((t) => Array.isArray(t) && t[0] === 'ox')?.[1]
  const sent = (init.headers as Record<string, string>)['X-SHA-256']
  return Response.json(ox && ox.toLowerCase() === sent ? { ...body, sha256: sent } : body)
}
