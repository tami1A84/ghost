// 8つのアプリの中身を、リレーから読む（flow.see）。読むときは REQ だけ。書くほうは acts.ts。
// リレーと鍵は外から渡す（テストでは偽物）。ほかの人が書いたものは、形と署名を確かめてから使う。

import type { Event, EventTemplate, Filter } from 'nostr-tools'
import { FILE_META, INVITATION_KINDS, isJoin, JOIN, PICTURE_SET, shelfOf, splitCoord, type SharedAlbum } from './albums'
import { BLOCKS_KIND, BlockBook } from './blocks'
import { addDays, dateWithWeekday, dayStart, hm, parseKey, todayKey } from './dates'
import { AGGREGATORS, FALLBACK, loadPersonFeed, newestOf, profileOf, relayList } from './feed'
import { cleanBody, displayName, oneLine, relayUrl, shortNpub, type ProfileLike } from './format'
import type { Place } from './here'
import { guestList, isInvitation, STATIONERY_LABEL, stationeryOf } from './invite'
import { parseList } from './lists'
import { KIND_CHAT, KIND_WRAP, peerOf, unwrap, type Rumor, type Signer } from './nip17'
import { emojiOf, listedSets, parseCoord as parseSetCoord, setsByCoord, setsOf, type Emoji, type EmojiSet } from './nip30'
import {
  addDeletion,
  collect,
  compareEvents,
  emptyDeletions,
  endsAt,
  EVENT_KINDS,
  isValidEvent,
  latestRsvps,
  newer,
  occursOn,
  RSVP,
  type CalEvent,
  type RsvpStatus,
} from './nip52'
import { followsOf } from './people'
import type { Reached } from './reach'

export type AppId = 'contacts' | 'messages' | 'posts' | 'relays' | 'calendar' | 'photos' | 'invitations' | 'emoji'

export interface AppInfo {
  name: string
  icon: string
  /** 本人が「見せる」を選ぶまでAIに渡さない */
  closed: boolean
  /** 読むのに自分の鍵が要る */
  locked: boolean
}

export const APPS: Record<AppId, AppInfo> = {
  contacts: { name: '連絡先', icon: 'contact', closed: true, locked: false },
  messages: { name: 'メッセージ', icon: 'message', closed: true, locked: true },
  posts: { name: 'ポスト', icon: 'post', closed: false, locked: false },
  relays: { name: 'リレー', icon: 'relay', closed: false, locked: false },
  calendar: { name: 'カレンダー', icon: 'calendar', closed: false, locked: false },
  photos: { name: '写真', icon: 'photos', closed: true, locked: false },
  invitations: { name: '招待状', icon: 'invitation', closed: false, locked: false },
  emoji: { name: '絵文字', icon: 'emoji', closed: false, locked: false },
}

export interface Io {
  query(relays: string[], filter: Filter, maxWait?: number): Promise<Event[]>
  /** 返事をしたリレーの数も分かる問い合わせ */
  ask(relays: string[], filter: Filter, maxWait?: number): Promise<Reached>
  publish(relays: string[], event: Event): Promise<string[]>
  reachable(relay: string): Promise<boolean>
  sign(t: EventTemplate): Promise<Event>
  signer: Signer
  /** 自分宛てに暗号化したもの（ブロックの一覧）を開く */
  openOwn(payload: string): Promise<string>
  /** いま、Face ID を出さずに鍵を使えるか */
  warm(): boolean
  now(): number
}

/** 一覧などを開いていて、「これ」がどれか決まらない */
export const nothingOpen = (app: AppId) => `${APPS[app].name}は開いているが、どれか1つは開いていない。どれのことかを、本人に短く聞く。`

/** AIに理由を返して、やり直させる。 */
export class Refused extends Error {}

export const uniq = <T,>(xs: T[]) => [...new Set(xs)]
const DAY = 86_400

/** 検索リレーに送る言葉。改行などを空白にして、40字まで。 */
export function searchWords(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return [...raw.replace(/[\p{Cc}\s]+/gu, ' ').trim()].slice(0, 40).join('').trim()
}
const fold = (s: string) => s.normalize('NFKC').toLowerCase()
export const STATUS: Record<string, RsvpStatus> = { 参加: 'accepted', 未定: 'tentative', 不参加: 'declined' }
export const ANSWER: Record<RsvpStatus, string> = { accepted: '参加', tentative: '未定', declined: '不参加' }

/** 連絡先のリスト（kind:30000、公開のものだけ）。 */
export interface PeopleList {
  d: string
  title: string
  people: string[]
}
export type Thing =
  | { kind: 'post'; event: Event }
  | { kind: 'message'; rumor: Rumor }
  | { kind: 'event'; event: CalEvent }
  | { kind: 'list'; list: PeopleList }
  | { kind: 'album'; album: SharedAlbum }
  | { kind: 'albumInvite'; invite: SharedAlbum }

const PREFIX: Record<Thing['kind'], string> = { post: 'p', message: 'm', event: 'e', list: 'l', album: 'a', albumInvite: 'v' }

export class Twig {
  read: string[] = []
  write: string[] = []
  inbox: string[] = []
  private follows: string[] = []
  private profiles = new Map<string, ProfileLike>()
  private asked = new Set<string>()
  private people = new Map<string, string>() // AIに渡した短いID → 公開鍵
  private things = new Map<string, Thing>() // AIに渡した p1、e2 など → 中身。番号は使い回さない
  private ids = new Map<string, string>()
  private opened = new Map<string, Rumor | null>()
  /** この画面で見た・書いた、自分の置き換わるイベントのいちばん新しい版 */
  private mine = new Map<string, Event>()
  private sets: EmojiSet[] = []
  private meta: Promise<void> | null = null
  /** ブロックした人（@twig のアプリで共通の一覧） */
  readonly blocks: BlockBook

  constructor(
    readonly me: string,
    readonly io: Io,
  ) {
    this.blocks = new BlockBook('ghost', (payload) => io.openOwn(payload), () => {}, false)
    this.blocks.start(me)
  }

  /** 自分のリレー、フォロー、受信用のリレー。最初に一度だけ読む。取れなければ次にまた読む。 */
  async ready(): Promise<void> {
    this.meta ??= (async () => {
      const got = await this.get(AGGREGATORS, { kinds: [0, 3, 10002, 10050], authors: [this.me] }, 4000)
      for (const kind of [0, 3, 10002, 10050]) this.keep(newestOf(got, this.me, kind))
      this.useLists()
      if (!got.length) this.meta = null
    })()
    await this.meta
  }

  private useLists() {
    const list = relayList(this.kept(10002))
    this.read = uniq([...list.read.slice(0, 7), FALLBACK])
    this.write = uniq([...list.write.slice(0, 9), FALLBACK])
    this.follows = followsOf(this.kept(3)).filter((p) => p !== this.me).slice(0, 1000)
    this.inbox = inboxOf(this.kept(10050))
  }

  async get(relays: string[], filter: Filter, maxWait = 5000): Promise<Event[]> {
    return (await this.io.query(relays, filter, maxWait)).filter(isValidEvent)
  }

  // ── 置き換わるイベント ───────────────────

  kept(kind: number, d = ''): Event | null {
    return this.mine.get(`${kind}:${d}`) ?? null
  }
  keep(e: Event | null) {
    if (!e || e.pubkey !== this.me) return
    const k = `${e.kind}:${dTag(e)}`
    const cur = this.mine.get(k)
    if (!cur || newer(e, cur)) this.mine.set(k, e)
  }
  /** 書いたあと、覚えているリレーとフォローをそろえる。 */
  wrote(e: Event) {
    this.keep(e)
    if ([3, 10002, 10050].includes(e.kind)) this.useLists()
  }
  /**
   * 書く直前の、いちばん新しい版。読めたか分からないのに「無い」とは言わない（書くと中身が消えるため）。
   */
  async latest(kind: number, d = ''): Promise<Event | null> {
    await this.ready()
    const filter: Filter = { kinds: [kind], authors: [this.me], ...(d ? { '#d': [d] } : {}) }
    const { events, reached, asked } = await this.io.ask(uniq([...this.write, ...this.read, ...AGGREGATORS]), filter)
    for (const e of events) if (e.kind === kind && dTag(e) === d && isValidEvent(e)) this.keep(e)
    const best = this.kept(kind, d)
    if (!reached || (!best && reached * 2 <= asked)) throw new Refused('リレーから今の一覧を読めなかったので、何も変えませんでした。')
    return best
  }

  // ── 人と、AIに渡す番号 ─────────────────

  async loadNames(pks: string[]) {
    const need = uniq(pks).filter((p) => !this.asked.has(p))
    for (let i = 0; i < need.length; i += 300) {
      const chunk = need.slice(i, i + 300)
      const got = await this.get(AGGREGATORS, { kinds: [0], authors: chunk }, 4000)
      for (const pk of chunk) {
        const p = profileOf(newestOf(got, pk, 0))
        if (p) this.profiles.set(pk, p)
        if (got.length) this.asked.add(pk)
      }
    }
  }

  nameOf(pk: string): string {
    return pk === this.me ? 'わたし' : displayName(pk, this.profiles.get(pk))
  }
  /** 画面に出す名前。同じ名前の人と取り違えないように、短いIDを添える。 */
  called(pk: string): string {
    return `${this.nameOf(pk)}さん（${shortNpub(pk)}）`
  }

  person(pk: string) {
    const id = shortNpub(pk)
    this.people.set(id, pk)
    return { name: this.nameOf(pk), id }
  }
  personOf(id: unknown): string {
    const pk = typeof id === 'string' ? this.people.get(id) : undefined
    if (!pk) throw new Refused('人は、look で見た人の id（npub1…）で指してください。')
    return pk
  }

  private tag(t: Thing, key: string): string {
    const k = `${t.kind}:${key}`
    let id = this.ids.get(k)
    if (!id) {
      id = PREFIX[t.kind] + ([...this.ids.values()].filter((v) => v.startsWith(PREFIX[t.kind])).length + 1)
      this.ids.set(k, id)
    }
    this.things.set(id, t)
    return id
  }
  thing<K extends Thing['kind']>(id: unknown, ...kinds: K[]): Extract<Thing, { kind: K }> {
    const t = typeof id === 'string' ? this.things.get(id) : undefined
    if (!t || !(kinds as string[]).includes(t.kind)) throw new Refused(`id は、look で見たもの（${kinds.map((k) => `${PREFIX[k]}1`).join('、')} の形）で指してください。`)
    return t as Extract<Thing, { kind: K }>
  }

  // ── 見る ─────────────────────────────

  async look(app: AppId, args: Record<string, unknown> = {}): Promise<unknown> {
    await this.ready()
    const view = typeof args.view === 'string' ? args.view : ''
    switch (app) {
      case 'contacts':
        if (view === 'lists') return this.lists()
        if (view === 'blocked') return this.blockedPeople()
        if (view === 'card') return this.card(args.person ? this.personOf(args.person) : this.me)
        return this.contacts(typeof args.name === 'string' ? args.name : '')
      case 'messages':
        return this.messages()
      case 'posts':
        if (view === 'mine') return this.posts([this.me], 30)
        if (view === 'to_me') return this.toMe()
        if (view === 'saved') return this.saved()
        if (view === 'thread') return this.thread(args.id)
        if (view === 'search') return this.search(args.query)
        if (args.person) return this.posts([this.personOf(args.person)], 30)
        return this.posts(this.follows.slice(0, 500), 2, true)
      case 'calendar':
        return this.calendar(args.from, args.to)
      case 'invitations':
        return view === 'mine' ? this.myInvitations() : this.invitations()
      case 'photos':
        return this.photos()
      case 'emoji':
        return this.emoji()
      case 'relays':
        return this.relays()
    }
  }

  // ── ブロックした人 ────────────────────────

  /**
   * ブロックした人。暗号化した部分は、鍵が開いているあいだだけ開く（ここからは Face ID を出さない）。
   * まだ開いていない新しい版があるときは、前に開いた人と、公開の人。
   */
  async blocked(): Promise<Set<string>> {
    await this.ready()
    const got = await this.get(this.write, { kinds: [BLOCKS_KIND], authors: [this.me] })
    this.keep(newestOf(got, this.me, BLOCKS_KIND))
    this.blocks.take(got)
    if (this.blocks.locked && this.io.warm()) await this.blocks.open().catch(() => {})
    return this.blocks.people
  }

  private async blockedPeople() {
    const people = [...(await this.blocked())]
    await this.loadNames(people.slice(0, 40))
    return {
      total: people.length,
      people: people.slice(0, 40).map((pk) => this.person(pk)),
      ...(this.blocks.locked ? { note: '新しい一覧をまだ開けていないので、足りない人がいるかもしれない' } : {}),
    }
  }

  private async contacts(name: string) {
    const [blocked] = await Promise.all([this.blocked(), this.loadNames(this.follows)])
    const norm = (s: string) => s.normalize('NFKC').toLowerCase()
    const q = norm(name.trim().replace(/(さん|ちゃん|くん|様)$/, ''))
    const hit = this.follows.filter((pk) => {
      if (blocked.has(pk)) return false
      if (!q) return true
      const p = this.profiles.get(pk)
      return [this.nameOf(pk), p?.name ?? '', p?.display_name ?? ''].some((w) => norm(w).includes(q))
    })
    return { total: hit.length, people: hit.slice(0, 40).map((pk) => this.person(pk)) }
  }

  private async lists() {
    const got = await this.get(uniq([...this.write, ...this.read]), { kinds: [30000, 5], authors: [this.me], limit: 500 })
    const best = new Map<string, Event>()
    for (const e of got) {
      if (e.kind !== 30000 || e.pubkey !== this.me) continue
      const cur = best.get(dTag(e))
      if (!cur || newer(e, cur)) best.set(dTag(e), e)
    }
    // 中身のあるものは暗号化された「自分だけ」のリスト。連絡先と同じく、出さない・変えない
    const lists = [...best.values()].filter((e) => !e.content.trim() && dTag(e) && !gone(got, e)).map(peopleList).slice(0, 30)
    const blocked = await this.blocked()
    for (const l of lists) l.people = l.people.filter((p) => !blocked.has(p))
    await this.loadNames(lists.flatMap((l) => l.people.slice(0, 40)))
    return lists.map((l) => ({
      id: this.tag({ kind: 'list', list: l }, l.d),
      name: l.title,
      total: l.people.length,
      people: l.people.slice(0, 40).map((p) => this.person(p)),
    }))
  }

  private async card(pk: string) {
    const got = await this.get(AGGREGATORS, { kinds: [0], authors: [pk] }, 4000)
    const e = newestOf(got, pk, 0)
    if (pk === this.me) this.keep(e)
    await this.loadNames([pk])
    let d: Record<string, unknown> = {}
    try {
      d = JSON.parse(e?.content ?? '{}') as Record<string, unknown>
    } catch {
      /* 読めないカードは空 */
    }
    const s = (v: unknown, n: number) => (typeof v === 'string' ? cleanBody(v, n) : '')
    return {
      ...(pk === this.me ? { name: s(d.display_name, 80) || s(d.name, 80) } : this.person(pk)),
      about: s(d.about, 600),
      website: s(d.website, 200),
      address: s(d.nip05, 200),
      ...(pk === this.me ? {} : { inMyContacts: this.follows.includes(pk) }),
    }
  }

  private async messages() {
    const list = (await this.letters(80, await this.blocked())).slice(0, 30)
    await this.loadNames(list.map((r) => peerOf(r, this.me)!))
    return list.map((r) => this.messageLine(r))
  }

  /** 届いた包みを新しいほうから max 件開いて、新しい順に。blocked の人のものは外す。 */
  private async letters(max: number, blocked: Set<string>): Promise<Rumor[]> {
    const relays = this.inbox.length ? this.inbox : [FALLBACK]
    const wraps = (await this.get(relays, { kinds: [KIND_WRAP], '#p': [this.me], limit: max }))
      // 「写真」の参加の知らせも同じ包みで届く。k で分かるので開かない
      .filter((w) => !isAlbumWrap(w))
      .slice(0, max)
    for (const w of wraps) {
      if (this.opened.has(w.id)) continue
      const r = await unwrap(this.io.signer, w, this.me)
      this.opened.set(w.id, r && r !== 'blocked' ? r.rumor : null)
    }
    const talk = new Map<string, Rumor>()
    for (const w of wraps) {
      const r = this.opened.get(w.id)
      if (r && (r.kind === KIND_CHAT || r.kind === 15) && peerOf(r, this.me)) talk.set(r.id, r)
    }
    return [...talk.values()].filter((r) => !blocked.has(peerOf(r, this.me)!)).sort((a, b) => b.created_at - a.created_at)
  }

  private messageLine(r: Rumor) {
    const peer = peerOf(r, this.me)!
    return {
      id: this.tag({ kind: 'message', rumor: r }, r.id),
      with: this.person(peer),
      from: r.pubkey === this.me ? 'わたし' : this.nameOf(peer),
      at: when(r.created_at),
      text: r.kind === KIND_CHAT ? cleanBody(r.content, 400) : '（写真かファイル）',
      ...(this.follows.includes(peer) ? {} : { note: '連絡先にいない人' }),
    }
  }

  // ── いま開いている画面（here.ts） ────────────────

  async lookAt(place: Place): Promise<unknown> {
    if (!place.id) throw new Refused(nothingOpen(place.app))
    await this.ready()
    return place.kind === 'person' ? this.conversation(place.id) : this.openPost(place.id)
  }

  /** 1人との会話。包みの外からは相手が分からないので、足りなければ、さかのぼって開く。 */
  private async conversation(peer: string) {
    const blocked = await this.blocked()
    if (blocked.has(peer)) throw new Refused('ブロックした人との会話は見られません。')
    const mine = async (max: number) => (await this.letters(max, blocked)).filter((r) => peerOf(r, this.me) === peer)
    let list = await mine(80)
    if (list.length < 10) list = await mine(400)
    await this.loadNames([peer])
    return { with: this.person(peer), order: '古い順。最後がいちばん新しい', messages: list.slice(0, 30).reverse().map((r) => this.messageLine(r)) }
  }

  private async openPost(id: string) {
    const got = await this.get(uniq([...this.read, ...this.write, ...AGGREGATORS.slice(0, 2)]), { ids: [id] })
    const event = got.find((e) => e.id === id)
    if (!event) throw new Refused('開いている投稿を、リレーから読めませんでした。')
    if (event.kind !== 1) throw new Refused('開いているものは、ふつうの投稿ではないので、ここでは読めません。')
    if ((await this.blocked()).has(event.pubkey)) throw new Refused('ブロックした人の投稿は見られません。')
    return this.thread(this.tag({ kind: 'post', event }, event.id))
  }

  // ── ポスト ─────────────────────────────

  /** hide：ブロックした人の投稿を外す（その人を選んで見るときは、外さない） */
  private async posts(authors: string[], days: number, hide = false) {
    if (!authors.length) return []
    const relays = authors[0] === this.me ? this.write : uniq([...this.read, ...this.write])
    const [got, blocked] = await Promise.all([
      this.get(relays, { kinds: [1], authors, since: this.io.now() - days * DAY, limit: 60 }),
      this.blocked(),
    ])
    const from = new Set(authors)
    const list = got.filter((e) => from.has(e.pubkey) && !(hide && blocked.has(e.pubkey))).sort(byNew).slice(0, 30)
    return this.postLines(list)
  }

  /**
   * 登録した検索リレー（kind:10007、NIP-50）で、言葉を探す。探す言葉は、そのリレーに送る。
   * 登録がなければ、ほかのリレーには聞かない。
   */
  private async search(raw: unknown) {
    const query = searchWords(raw)
    if (!query) throw new Refused('探す言葉がありません。')
    const relays = (await this.searchRelays()).slice(0, 5)
    if (!relays.length) return { posts: [], note: '検索リレーが登録されていないので、探せない。リレーのアプリで登録できる' }
    const [{ events, reached }, blocked] = await Promise.all([this.io.ask(relays, { kinds: [1], search: query, limit: 60 }), this.blocked()])
    if (!reached && !events.length) throw new Refused('検索リレーから返事がありませんでした。')
    // 検索に対応していないリレーは、関係のない投稿を返すことがある。言葉の入っているものだけにする
    const words = fold(query).split(' ')
    const byAuthor = new Map<string, number>()
    const list = events
      .filter((e) => e.kind === 1 && isValidEvent(e) && !blocked.has(e.pubkey) && words.some((w) => fold(e.content).includes(w)))
      .sort(byNew)
      // 1人の連投で埋まらないように、1人3件まで
      .filter((e) => {
        const n = (byAuthor.get(e.pubkey) ?? 0) + 1
        byAuthor.set(e.pubkey, n)
        return n <= 3
      })
      .slice(0, 30)
    return { query, posts: await this.postLines(list), ...(list.length ? {} : { note: '見つからなかった' }) }
  }

  private async searchRelays(): Promise<string[]> {
    const got = await this.get(uniq([...this.write, ...AGGREGATORS]), { kinds: [10007], authors: [this.me] })
    this.keep(newestOf(got, this.me, 10007))
    return parseList(10007, this.kept(10007)).map((e) => e.url)
  }

  private async postLines(list: Event[]) {
    await this.loadNames(list.map((e) => e.pubkey))
    return list.map((e) => this.postLine(e, 280))
  }
  private postLine(e: Event, max: number) {
    return {
      id: this.tag({ kind: 'post', event: e }, e.id),
      from: e.pubkey === this.me ? 'わたし' : this.person(e.pubkey),
      at: when(e.created_at),
      text: cleanBody(e.content, max),
    }
  }

  private async toMe() {
    const [got, blocked] = await Promise.all([
      this.get(this.read, { kinds: [1, 7], '#p': [this.me], since: this.io.now() - 4 * DAY, limit: 100 }),
      this.blocked(),
    ])
    const list = got.filter((e) => e.pubkey !== this.me && !blocked.has(e.pubkey)).sort(byNew)
    const notes = await this.postLines(list.filter((e) => e.kind === 1).slice(0, 20))
    const reactions = list.filter((e) => e.kind === 7).slice(0, 20)
    await this.loadNames(reactions.map((e) => e.pubkey))
    return {
      replies: notes,
      reactions: reactions.map((e) => ({
        from: this.nameOf(e.pubkey),
        reaction: e.content === '+' || !e.content ? 'ハート' : oneLine(e.content, 40),
        at: when(e.created_at),
      })),
    }
  }

  private async saved() {
    const got = await this.get(this.write, { kinds: [10003], authors: [this.me] })
    this.keep(newestOf(got, this.me, 10003))
    const ids = (this.kept(10003)?.tags ?? []).filter((t) => t[0] === 'e' && /^[0-9a-f]{64}$/.test(t[1] ?? '')).map((t) => t[1]!)
    const last = ids.slice(-30)
    const notes = last.length ? await this.get(uniq([...this.read, ...this.write]), { kinds: [1], ids: last }) : []
    return { total: ids.length, posts: await this.postLines(notes.filter((e) => ids.includes(e.id))) }
  }

  private async thread(id: unknown) {
    const { event } = this.thing(id, 'post')
    const got = await this.get(uniq([...this.read, ...this.write]), { kinds: [1], '#e': [event.id], limit: 60 })
    const blocked = await this.blocked()
    const replies = got.filter((e) => e.tags.some((t) => t[0] === 'e' && t[1] === event.id) && !blocked.has(e.pubkey))
    await this.loadNames([event.pubkey])
    return { post: this.postLine(event, 2000), replies: await this.postLines(replies.sort((a, b) => a.created_at - b.created_at).slice(0, 30)) }
  }

  // ── 予定と招待状 ─────────────────────────

  private async calendar(from: unknown, to: unknown) {
    const a = typeof from === 'string' && parseKey(from) ? from : todayKey()
    const limit = addDays(a, 62)
    let b = typeof to === 'string' && parseKey(to) && to >= a ? to : addDays(a, 14)
    if (b > limit) b = limit
    const feed = await loadPersonFeed(this.me, async (relays, filters, ms) =>
      (await Promise.all(filters.map((f) => this.io.query(relays, f, ms)))).flat(),
    )
    await this.loadNames(feed.events.flatMap((e) => e.participants.map((p) => p.pubkey)))
    const days: { day: string; events: unknown[] }[] = []
    for (let k = a; k <= b; k = addDays(k, 1)) {
      const events = feed.events.filter((e) => occursOn(e, k, dayStart(k), dayStart(addDays(k, 1)))).sort(compareEvents)
      if (events.length) days.push({ day: dateWithWeekday(k), events: events.map((e) => this.eventLine(e)) })
    }
    return { from: a, to: b, days }
  }

  private eventLine(e: CalEvent) {
    const people = e.participants.map((p) => p.pubkey).filter((p) => p !== this.me).slice(0, 10)
    return {
      id: this.tag({ kind: 'event', event: e }, e.coord),
      title: e.title,
      time: e.allDay ? '終日' : hm(e.start!) + (e.end ? `〜${hm(e.end)}` : ''),
      ...(e.location ? { place: e.location } : {}),
      ...(people.length ? { with: people.map((p) => this.person(p)) } : {}),
      ...(e.content ? { memo: cleanBody(e.content, 200) } : {}),
      mine: e.pubkey === this.me,
    }
  }

  private async invitations() {
    const got = await this.get(uniq([...this.read, ...this.write]), { kinds: EVENT_KINDS, '#p': [this.me], limit: 200 })
    const authors = uniq(got.map((e) => e.pubkey))
    const [mine, dels, blocked] = await Promise.all([
      this.get(uniq([...this.write, ...this.read]), { kinds: [RSVP], authors: [this.me], limit: 500 }),
      authors.length ? this.get(this.read, { kinds: [5], authors, limit: 500 }) : [],
      this.blocked(),
    ])
    const answers = latestRsvps(mine, this.me)
    const list = collected(got, dels)
      .filter((e) => e.pubkey !== this.me && e.participants.some((p) => p.pubkey === this.me) && endsAt(e) > this.io.now())
      // ブロックした人の招待状は、参加・未定と答えたものだけ（招待状のアプリと同じ）
      .filter((e) => !blocked.has(e.pubkey) || ['accepted', 'tentative'].includes(answers.get(e.coord)?.status ?? ''))
      .sort((x, y) => endsAt(x) - endsAt(y))
      .slice(0, 20)
    await this.loadNames(list.flatMap((e) => [e.pubkey, ...e.participants.map((p) => p.pubkey)]))
    return list.map((e) => {
      const s = answers.get(e.coord)?.status
      return { from: this.person(e.pubkey), day: dayOf(e), ...this.eventLine(e), myAnswer: s ? ANSWER[s] : '未回答' }
    })
  }

  private async myInvitations() {
    const relays = uniq([...this.write, ...this.read])
    const got = await this.get(relays, { kinds: [...EVENT_KINDS, 5], authors: [this.me], limit: 500 })
    const list = collected(got, got)
      .filter((e) => e.pubkey === this.me && isInvitation(e) && endsAt(e) > this.io.now())
      .sort((x, y) => endsAt(x) - endsAt(y))
      .slice(0, 20)
    const rsvps = list.length ? await this.get(relays, { kinds: [RSVP], '#a': list.map((e) => e.coord), limit: 500 }) : []
    const guests = list.map((e) => guestList(e, rsvps))
    await this.loadNames(guests.flat().map((g) => g.pubkey))
    return list.map((e, i) => {
      const { with: _, ...line } = this.eventLine(e)
      return {
        ...line,
        day: dayOf(e),
        paper: STATIONERY_LABEL[stationeryOf(e)],
        guests: guests[i]!.slice(0, 50).map((g) => ({ ...this.person(g.pubkey), answer: g.status ? ANSWER[g.status] : '未回答' })),
      }
    })
  }

  // ── 写真のアルバム ────────────────────────

  /** 共有アルバムと、ライブラリの枚数。前の暗号化したアルバムは、「写真」でだけ見られる。 */
  private async photos() {
    const relays = uniq([...this.read, ...this.write])
    const [own, mine, albums, invited] = await Promise.all([
      this.get(this.write, { kinds: [JOIN], authors: [this.me], limit: 1000 }),
      this.get(relays, { kinds: [FILE_META, RSVP], authors: [this.me], limit: 1000 }),
      this.get(relays, { kinds: [PICTURE_SET, ...INVITATION_KINDS], authors: [this.me], '#l': ['album'], limit: 200 }),
      this.get(relays, { kinds: [PICTURE_SET], '#p': [this.me], '#l': ['album'], limit: 200 }),
    ])
    const events = [...own.filter(isJoin), ...mine, ...albums, ...invited]
    const hosts = uniq(mine.filter((e) => e.kind === RSVP).map((e) => splitCoord(e.tags.find((t) => t[0] === 'a')?.[1] ?? '')?.pubkey ?? '')).filter((p) => p && p !== this.me)
    if (hosts.length) events.push(...(await this.get(relays, { kinds: INVITATION_KINDS, authors: hosts.slice(0, 300), '#l': ['album'], limit: 200 })))
    const first = shelfOf(events, this.me)
    const coords = [...first.albums, ...first.invites].map((a) => a.coord)
    if (coords.length) events.push(...(await this.get(relays, { kinds: [FILE_META, RSVP], '#a': coords, limit: 1000 })))
    const authors = uniq([this.me, ...events.filter((e) => e.kind !== RSVP).map((e) => e.pubkey)]).slice(0, 300)
    events.push(...(await this.get(relays, { kinds: [5], authors, limit: 1000 })))

    const shelf = shelfOf(events, this.me)
    const blocked = await this.blocked()
    const invites = shelf.invites.filter((a) => !blocked.has(a.owner))
    await this.loadNames([...shelf.albums.flatMap((a) => [a.owner, ...a.members]), ...invites.map((a) => a.owner)])
    return {
      library: shelf.library.length + sealedCount(own),
      sharedAlbums: shelf.albums.map((a) => ({
        id: this.tag({ kind: 'album', album: a }, a.coord),
        name: a.name,
        count: a.photos.filter((p) => !blocked.has(p.author)).length,
        mine: a.owner === this.me,
        ...(INVITATION_KINDS.includes(a.kind) && { note: '招待状のアルバム' }),
        people: uniq([a.owner, ...a.members]).filter((p) => p !== this.me && (a.owner === this.me || !blocked.has(p))).slice(0, 20).map((p) => this.person(p)),
      })),
      invites: invites.map((a) => ({ id: this.tag({ kind: 'albumInvite', invite: a }, a.coord), album: a.name, from: this.person(a.owner) })),
      note: '写真そのものと、前の暗号化したアルバムは見られません',
    }
  }

  // ── 絵文字とリレー ────────────────────────

  private async emojiEvents() {
    const relays = uniq([...this.write, ...this.read])
    const got = await this.get(relays, { kinds: [30030, 10030], authors: [this.me], limit: 200 })
    this.keep(newestOf(got, this.me, 10030))
    const sets = setsOf(got, this.me)
    for (const s of sets) this.keep(s.event)
    this.sets = sets
    return { sets, list: this.kept(10030), relays }
  }

  private async emoji() {
    const { sets, list } = await this.emojiEvents()
    const on = listedSets(list)
    return sets.map((s) => ({
      set: oneLine(s.title, 60),
      inReactions: on.has(s.coord),
      names: s.emojis.map((e) => e.shortcode).slice(0, 80),
    }))
  }

  /** 投稿やリアクションに使える、自分の絵文字の一覧（kind:10030 と、そこに入っているセット）。 */
  async usableEmojis(): Promise<Map<string, string>> {
    await this.ready()
    const { sets, list, relays } = await this.emojiEvents()
    const out = new Map<string, string>()
    const add = (e: Emoji | null) => e && !out.has(e.shortcode) && out.set(e.shortcode, e.url)
    for (const t of list?.tags ?? []) add(emojiOf(t))
    const coords = [...listedSets(list)]
    const authors = uniq(coords.map((c) => parseSetCoord(c)?.pubkey ?? '').filter((p) => p && p !== this.me)).slice(0, 50)
    const others = authors.length ? await this.get(uniq([...relays, ...AGGREGATORS.slice(0, 2)]), { kinds: [30030], authors, limit: 200 }) : []
    for (const s of [...sets.filter((x) => coords.includes(x.coord)), ...setsByCoord(others, coords)]) s.emojis.forEach(add)
    return out
  }

  /** いちばん最近読んだ自分のセットから、条件に合うものの d。 */
  setD(test: (s: EmojiSet) => boolean): string | null {
    return this.sets.find(test)?.d ?? null
  }

  private async relays() {
    const search = await this.searchRelays()
    const all = uniq([...this.read, ...this.write, ...this.inbox, ...search])
    const main = parseList(10002, this.kept(10002))
    const ok = await Promise.all(all.map((r) => this.io.reachable(r)))
    return all.map((r, i) => {
      const m = main.find((e) => e.url === r)
      return {
        relay: r.replace(/^wss:\/\//, ''),
        use: [m?.read && '読む', m?.write && '書く', this.inbox.includes(r) && 'メッセージの受信', search.includes(r) && '検索'].filter(Boolean),
        state: ok[i] ? 'つながる' : 'つながらない',
        ...(m || this.inbox.includes(r) || search.includes(r) ? {} : { note: '一覧にはなく、いつも使うリレー' }),
      }
    })
  }
}

export const dTag = (e: Event) => e.tags.find((t) => t[0] === 'd')?.[1] ?? ''
const byNew = (a: Event, b: Event) => b.created_at - a.created_at
/** 「写真」の、前の暗号化したライブラリの枚数（消したものは中身が空）。 */
function sealedCount(own: Event[]): number {
  const best = new Map<string, Event>()
  for (const e of own) {
    const cur = best.get(dTag(e))
    if (dTag(e).startsWith('photo.atwig.xyz:lib:') && (!cur || newer(e, cur))) best.set(dTag(e), e)
  }
  return [...best.values()].filter((e) => e.content && !e.tags.some((t) => t[0] === 'deleted')).length
}

/** 前の「写真」のアルバムの招待。メッセージではないので、開かない */
const isAlbumWrap = (w: Event) => w.tags.some((t) => t[0] === 'k' && t[1] === String(JOIN))

/** 作者自身の kind:5 で消されたか（a タグ、または e タグ）。 */
function gone(events: Event[], e: Event): boolean {
  const coord = `${e.kind}:${e.pubkey}:${dTag(e)}`
  return events.some(
    (x) => x.kind === 5 && x.pubkey === e.pubkey && x.tags.some((t) => (t[0] === 'a' && t[1] === coord && x.created_at >= e.created_at) || (t[0] === 'e' && t[1] === e.id)),
  )
}

export function peopleList(e: Event): PeopleList {
  return { d: dTag(e), title: oneLine(e.tags.find((t) => t[0] === 'title')?.[1] ?? dTag(e), 80), people: followsOf(e) }
}

function collected(events: Event[], dels: Event[]): CalEvent[] {
  const d = emptyDeletions()
  for (const e of dels) addDeletion(d, e)
  return [...collect(events, d).values()]
}

export function inboxOf(e: Event | null): string[] {
  return uniq((e?.tags ?? []).filter((t) => t[0] === 'relay').map((t) => relayUrl(t[1])).filter((x): x is string => !!x)).slice(0, 5)
}

function when(sec: number): string {
  return `${dateWithWeekday(todayKey(new Date(sec * 1000)))} ${hm(sec)}`
}

export function dayOf(e: CalEvent): string {
  return dateWithWeekday(e.allDay ? e.startDate! : todayKey(new Date(e.start! * 1000)))
}

