// 公開の写真と共有アルバム（flow.share）。「写真」「招待状」「ゴースト」で同じ形を読み書きする共通部品。DOM に触れない。
//
//   写真              kind:1063（NIP-94 のファイルの情報）。写真そのものは Blossom。
//                     アルバムの写真は a タグにアルバムの座標。a のない自分の写真は「写真」のライブラリ。
//   アルバム          kind:30006（NIP-51 の写真のセット）に、ラベル（NIP-32）と、メンバーの p タグ。
//   招待状のアルバム  招待状（NIP-52 の予定）に、ラベル `album`。作るのも直すのも「招待状」。ここでは読むだけ。
//   参加              自分の kind:30078（`photo.atwig.xyz:join:…`）に、アルバムの a タグ。招待状は、出欠の返事（kind:31925）。
//   お気に入り        自分の写真への kind:7（NIP-25）。p は付けない（自分への知らせにしない）。
//   外す・削除        作者自身の kind:5。

import type { Event, EventTemplate } from 'nostr-tools'
import { naddrEncode } from 'nostr-tools/nip19'
import { httpsOnly, oneLine } from './format'

export const FILE_META = 1063
export const PICTURE_SET = 30006
export const INVITATION_KINDS = [31922, 31923]
export const RSVP = 31925
export const REACTION = 7
export const DELETION = 5
export const JOIN = 30078
export const LABEL_NS = 'xyz.atwig.photo'
const INVITATION_NS = 'xyz.atwig.invitation'
const JOIN_PREFIX = 'photo.atwig.xyz:join:'
const HEX64 = /^[0-9a-f]{64}$/

const now = () => Math.floor(Date.now() / 1000)
const uniq = <T,>(xs: T[]) => [...new Set(xs)]
const tag = (e: Pick<Event, 'tags'>, k: string) => e.tags.find((t) => t[0] === k)?.[1]
const labelled = (e: Pick<Event, 'tags'>, ns: string) => e.tags.some((t) => t[0] === 'l' && t[1] === 'album' && t[2] === ns)

/** 新しい版か（created_at、同じなら id の小さいほう、NIP-01）。 */
const newer = (a: Event, b: Event) => a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id)

// ── 写真 ─────────────────────────────

/** 公開した写真のファイル。 */
export interface PhotoFile {
  url: string
  /** ファイルの SHA-256 */
  x: string
  type: string
  size?: number
  w?: number
  h?: number
  /** 並べるための小さな写真の URL */
  thumb?: string
}

export interface PublicPhoto extends PhotoFile {
  id: string
  author: string
  at: number
  /** 入っているアルバムの座標（ライブラリの写真は空） */
  albums: string[]
}

export function parsePublicPhoto(e: Event): PublicPhoto | null {
  if (e.kind !== FILE_META) return null
  const url = httpsOnly(tag(e, 'url'))
  const x = tag(e, 'x') ?? ''
  const type = (tag(e, 'm') ?? '').toLowerCase()
  if (!url || !HEX64.test(x) || !/^image\/[a-z0-9.+-]+$/.test(type)) return null
  const p: PublicPhoto = {
    id: e.id,
    author: e.pubkey,
    at: e.created_at,
    url,
    x,
    type,
    albums: e.tags.filter((t) => t[0] === 'a' && t[1]).map((t) => t[1]!),
  }
  const dim = /^(\d{1,5})x(\d{1,5})$/.exec(tag(e, 'dim') ?? '')
  if (dim && Number(dim[1]) > 0 && Number(dim[2]) > 0) Object.assign(p, { w: Number(dim[1]), h: Number(dim[2]) })
  const thumb = httpsOnly(tag(e, 'thumb'))
  if (thumb) p.thumb = thumb
  return p
}

/** 写真の記録。album があれば、そのアルバムの写真。なければライブラリの写真。 */
export function photoTemplate(p: PhotoFile, album: string | null, at = now()): EventTemplate {
  const tags = [
    ['url', p.url],
    ['m', p.type],
    ['x', p.x],
  ]
  if (p.size) tags.push(['size', String(p.size)])
  if (p.w && p.h) tags.push(['dim', `${p.w}x${p.h}`])
  if (p.thumb) tags.push(['thumb', p.thumb])
  if (album) tags.push(['a', album])
  tags.push(['alt', album ? '共有アルバムの写真' : '写真'])
  return { kind: FILE_META, created_at: at, tags, content: '' }
}

export function favoriteTemplate(photo: string, at = now()): EventTemplate {
  return { kind: REACTION, created_at: at, tags: [['e', photo], ['k', String(FILE_META)]], content: '+' }
}

/** 削除の依頼（自分の写真・お気に入り）。 */
export function removalTemplate(ids: string[], kind: number, at = now()): EventTemplate {
  return { kind: DELETION, created_at: at, tags: [...ids.map((id) => ['e', id]), ['k', String(kind)]], content: '' }
}

// ── アルバム ───────────────────────────

export interface SharedAlbum {
  /** kind:pubkey:d */
  coord: string
  /** 画面の URL に使う名前（naddr） */
  id: string
  kind: number
  owner: string
  name: string
  /** 持ち主のほかの、招いた人 */
  members: string[]
  /** 招待状：出欠を答えた人（招いていない人も、写真を足せる） */
  guests: string[]
  photos: PublicPhoto[]
  /** いちばん新しい版（書き直すときの元） */
  event: Event
}

export function splitCoord(coord: string): { kind: number; pubkey: string; d: string } | null {
  const m = /^(\d+):([0-9a-f]{64}):(.*)$/s.exec(coord)
  return m ? { kind: Number(m[1]), pubkey: m[2]!, d: m[3]! } : null
}

/** アルバムのあるイベントを読む。アルバムでなければ null。 */
export function parseAlbum(e: Event): SharedAlbum | null {
  const invitation = INVITATION_KINDS.includes(e.kind)
  if (!labelled(e, invitation ? INVITATION_NS : LABEL_NS) || (!invitation && e.kind !== PICTURE_SET)) return null
  const d = tag(e, 'd') ?? ''
  const name = oneLine(tag(e, 'title') ?? (invitation ? tag(e, 'name') : undefined) ?? '', 80)
  // naddr に入るのは 255 バイトまで
  if (!d || !name || new TextEncoder().encode(d).length > 255) return null
  const people = e.tags.filter((t) => t[0] === 'p' && HEX64.test(t[1] ?? '')).map((t) => t[1]!)
  return {
    coord: `${e.kind}:${e.pubkey}:${d}`,
    id: naddrEncode({ kind: e.kind, pubkey: e.pubkey, identifier: d }),
    kind: e.kind,
    owner: e.pubkey,
    name,
    members: uniq(people).filter((p) => p !== e.pubkey).slice(0, invitation ? 100 : 200),
    guests: [],
    photos: [],
    event: e,
  }
}

export const isInvitationAlbum = (a: Pick<SharedAlbum, 'coord'>) => INVITATION_KINDS.includes(Number(a.coord.split(':')[0]))

/** アルバムを作る・書き直す（知らないタグと、残る人のタグはそのまま）。 */
export function albumTemplate(name: string, members: string[], prev?: Event, at = now()): EventTemplate {
  const d = (prev && tag(prev, 'd')) || [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')
  const people = uniq(members)
  const kept = (prev?.tags ?? []).filter((t) => {
    if (t[0] === 'p') return people.includes(t[1] ?? '')
    return !(t[0] === 'd' || t[0] === 'title' || (t[0] === 'L' && t[1] === LABEL_NS) || (t[0] === 'l' && t[2] === LABEL_NS))
  })
  const have = new Set(kept.filter((t) => t[0] === 'p').map((t) => t[1]))
  return {
    kind: PICTURE_SET,
    created_at: Math.max(at, (prev?.created_at ?? 0) + 1),
    tags: [
      ['d', d],
      ['title', oneLine(name, 80)],
      ['L', LABEL_NS],
      ['l', 'album', LABEL_NS],
      ...kept,
      ...people.filter((p) => !have.has(p)).map((p) => ['p', p]),
    ],
    content: prev?.content ?? '',
  }
}

export function albumRemovalTemplate(a: Pick<SharedAlbum, 'coord' | 'event'>, at = now()): EventTemplate {
  return {
    kind: DELETION,
    created_at: Math.max(at, a.event.created_at),
    tags: [['a', a.coord], ['e', a.event.id], ['k', String(PICTURE_SET)]],
    content: '',
  }
}

export const isJoin = (e: Event) => e.kind === JOIN && (tag(e, 'd') ?? '').startsWith(JOIN_PREFIX)

/** 参加する・退出する。同じ d なので、あとの答えで置き換わる。 */
export function joinTemplate(coord: string, joined: boolean, prev?: Event, at = now()): EventTemplate {
  const c = splitCoord(coord)!
  const tags = [['d', `${JOIN_PREFIX}${c.pubkey}:${c.d}`], ['a', coord]]
  if (!joined) tags.push(['deleted'])
  return { kind: JOIN, created_at: Math.max(at, (prev?.created_at ?? 0) + 1), tags, content: '' }
}

// ── まとめて読む ─────────────────────────

export interface Shelf {
  /** 自分のもの、参加したもの、参加・未定と答えた招待状のもの */
  albums: SharedAlbum[]
  /** 招かれて、まだ答えていないもの（招待状のものは入れない。答えるのは「招待状」） */
  invites: SharedAlbum[]
  /** 自分のライブラリの写真 */
  library: PublicPhoto[]
  /** お気に入り：写真の id → 自分の kind:7 の id */
  favorites: Map<string, string[]>
  /** 自分の参加の記録（座標ごと） */
  joins: Map<string, Event>
}

/** 確かめたイベント（形・署名）から、me に見せるアルバムと写真を組み立てる。 */
export function shelfOf(events: Iterable<Event>, me: string): Shelf {
  const heads = new Map<string, Event>()
  const answers = new Map<string, Event>()
  const joins = new Map<string, Event>()
  const photos: Event[] = []
  const likes: Event[] = []
  const goneIds = new Set<string>()
  const goneCoords = new Map<string, number>()
  const keep = (m: Map<string, Event>, k: string, e: Event) => {
    const cur = m.get(k)
    if (!cur || newer(e, cur)) m.set(k, e)
  }
  for (const e of events) {
    if (e.kind === PICTURE_SET || INVITATION_KINDS.includes(e.kind)) keep(heads, `${e.kind}:${e.pubkey}:${tag(e, 'd') ?? ''}`, e)
    else if (e.kind === FILE_META) photos.push(e)
    else if (e.kind === RSVP) keep(answers, `${e.pubkey}:${tag(e, 'a') ?? ''}`, e)
    else if (e.kind === REACTION && e.pubkey === me) likes.push(e)
    else if (isJoin(e) && e.pubkey === me) keep(joins, tag(e, 'a') ?? '', e)
    else if (e.kind === DELETION)
      for (const t of e.tags) {
        // 消せるのは作者自身だけ
        if (t[0] === 'e' && t[1]) goneIds.add(`${e.pubkey}:${t[1]}`)
        if (t[0] === 'a' && t[1] && splitCoord(t[1])?.pubkey === e.pubkey) goneCoords.set(t[1], Math.max(goneCoords.get(t[1]) ?? 0, e.created_at))
      }
  }
  const alive = (e: Event) => !goneIds.has(`${e.pubkey}:${e.id}`)

  const guests = new Map<string, string[]>()
  for (const e of answers.values()) {
    const coord = tag(e, 'a') ?? ''
    if (!['accepted', 'tentative', 'declined'].includes(tag(e, 'status') ?? '')) continue
    guests.set(coord, [...(guests.get(coord) ?? []), e.pubkey])
  }

  const found = photos.filter(alive).map(parsePublicPhoto).filter((p): p is PublicPhoto => !!p)
  const inAlbum = new Map<string, PublicPhoto[]>()
  for (const p of found) for (const c of uniq(p.albums)) inAlbum.set(c, [...(inAlbum.get(c) ?? []), p])

  const out: Shelf = { albums: [], invites: [], library: [], favorites: new Map(), joins }
  for (const [coord, e] of heads) {
    if (!alive(e) || (goneCoords.get(coord) ?? -1) >= e.created_at) continue
    const a = parseAlbum(e)
    if (!a) continue
    a.guests = (guests.get(coord) ?? []).filter((p) => p !== a.owner && !a.members.includes(p))
    a.photos = photosIn(a, inAlbum.get(coord) ?? [])
    if (a.owner === me) out.albums.push(a)
    else if (isInvitationAlbum(a)) {
      const status = answers.get(`${me}:${coord}`)
      if (status && ['accepted', 'tentative'].includes(tag(status, 'status') ?? '')) out.albums.push(a)
    } else if (a.members.includes(me)) {
      const j = joins.get(coord)
      if (!j) out.invites.push(a)
      else if (!j.tags.some((t) => t[0] === 'deleted')) out.albums.push(a)
    }
  }
  out.library = found.filter((p) => p.author === me && !p.albums.length)
  for (const e of likes) {
    const id = tag(e, 'e')
    if (id && e.content !== '-' && alive(e)) out.favorites.set(id, [...(out.favorites.get(id) ?? []), e.id])
  }
  return out
}

/** アルバムに出す写真：持ち主、招いた人、出欠を答えた人のものだけ（「招待状」と同じ）。古い順、同じ写真は1枚。 */
function photosIn(a: SharedAlbum, photos: PublicPhoto[]): PublicPhoto[] {
  const allowed = new Set([a.owner, ...a.members, ...a.guests])
  const seen = new Set<string>()
  return photos
    .filter((p) => allowed.has(p.author))
    .sort((p, q) => q.at - p.at)
    .filter((p) => !seen.has(p.x) && !!seen.add(p.x))
    .reverse()
}
