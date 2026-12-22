// 8つのアプリの中身を、リレーから読む・書く。読むときは REQ だけ。書くのは、人が確認を押したあとだけ（flow.act）。
// リレーと鍵は外から渡す（テストでは偽物）。ほかの人が書いたものは、形と署名を確かめてから使う。

import type { Event, EventTemplate, Filter } from 'nostr-tools'
import { addDays, dateWithWeekday, dayStart, fromLocalInput, hm, localTimeZone, parseKey, todayKey } from './dates'
import { AGGREGATORS, FALLBACK, loadPersonFeed, newestOf, profileOf, relayList } from './feed'
import { cleanBody, displayName, oneLine, relayUrl, shortNpub, type ProfileLike } from './format'
import { KIND_CHAT, KIND_WRAP, makeRumor, peerOf, unwrap, wrapFor, type Rumor, type Signer } from './nip17'
import {
  buildEvent,
  buildRsvp,
  collect,
  compareEvents,
  emptyDeletions,
  addDeletion,
  endsAt,
  EVENT_KINDS,
  isValidEvent,
  latestRsvps,
  occursOn,
  RSVP,
  type CalEvent,
  type RsvpStatus,
} from './nip52'
import { followsOf } from './people'
import { albumName, albumOf, keyRecords, KIND_APP, libraryCount, sharedCount } from './photos'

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
  photos: { name: '写真', icon: 'photos', closed: true, locked: true },
  invitations: { name: '招待状', icon: 'invitation', closed: false, locked: false },
  emoji: { name: '絵文字', icon: 'emoji', closed: false, locked: false },
}

export interface Io {
  query(relays: string[], filter: Filter, maxWait?: number): Promise<Event[]>
  publish(relays: string[], event: Event): Promise<string[]>
  reachable(relay: string): Promise<boolean>
  sign(t: EventTemplate): Promise<Event>
  signer: Signer
  now(): number
}

/** 確認の画面に出すこと。 */
export interface Plan {
  head: string
  body: string
  yes: string
  done: string
  run(): Promise<void>
}

/** AIに理由を返して、やり直させる。 */
export class Refused extends Error {}

const uniq = <T,>(xs: T[]) => [...new Set(xs)]
const DAY = 86_400
const STATUS: Record<string, RsvpStatus> = { 参加: 'accepted', 未定: 'tentative', 不参加: 'declined' }
const ANSWER: Record<RsvpStatus, string> = { accepted: '参加', tentative: '未定', declined: '不参加' }

export class Twig {
  private read: string[] = []
  private write: string[] = []
  private inbox: string[] = []
  private follows: string[] = []
  private profiles = new Map<string, ProfileLike>()
  private asked = new Set<string>()
  private people = new Map<string, string>() // AIに渡した短いID → 公開鍵
  private invites = new Map<string, CalEvent>()
  private opened = new Map<string, Rumor | null>()
  private meta: Promise<void> | null = null

  constructor(
    readonly me: string,
    private readonly io: Io,
  ) {}

  /** 自分のリレー、フォロー、受信用のリレー。最初に一度だけ読む。取れなければ次にまた読む。 */
  private async ready(): Promise<void> {
    this.meta ??= (async () => {
      const got = await this.get(AGGREGATORS, { kinds: [0, 3, 10002, 10050], authors: [this.me] }, 4000)
      const list = relayList(newestOf(got, this.me, 10002))
      this.read = uniq([...list.read.slice(0, 7), FALLBACK])
      this.write = uniq([...list.write.slice(0, 9), FALLBACK])
      this.follows = followsOf(newestOf(got, this.me, 3)).filter((p) => p !== this.me).slice(0, 1000)
      this.inbox = inboxOf(newestOf(got, this.me, 10050))
      if (!got.length) this.meta = null
    })()
    await this.meta
  }

  private async get(relays: string[], filter: Filter, maxWait = 5000): Promise<Event[]> {
    return (await this.io.query(relays, filter, maxWait)).filter(isValidEvent)
  }

  private async loadNames(pks: string[]) {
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

  private person(pk: string) {
    const id = shortNpub(pk)
    this.people.set(id, pk)
    return { name: this.nameOf(pk), id }
  }

  // ── 見る ─────────────────────────────

  async look(app: AppId, args: Record<string, unknown> = {}): Promise<unknown> {
    await this.ready()
    switch (app) {
      case 'contacts':
        return this.contacts(typeof args.name === 'string' ? args.name : '')
      case 'messages':
        return this.messages()
      case 'posts':
        return this.posts()
      case 'calendar':
        return this.calendar(args.from, args.to)
      case 'invitations':
        return this.invitations()
      case 'photos':
        return this.photos()
      case 'emoji':
        return this.emoji()
      case 'relays':
        return this.relays()
    }
  }

  private async contacts(name: string) {
    await this.loadNames(this.follows)
    const norm = (s: string) => s.normalize('NFKC').toLowerCase()
    const q = norm(name.trim().replace(/(さん|ちゃん|くん|様)$/, ''))
    const hit = this.follows.filter((pk) => {
      if (!q) return true
      const p = this.profiles.get(pk)
      return [this.nameOf(pk), p?.name ?? '', p?.display_name ?? ''].some((w) => norm(w).includes(q))
    })
    return { total: hit.length, people: hit.slice(0, 40).map((pk) => this.person(pk)) }
  }

  private async messages() {
    const relays = this.inbox.length ? this.inbox : [FALLBACK]
    const wraps = (await this.get(relays, { kinds: [KIND_WRAP], '#p': [this.me], limit: 80 }))
      // 「写真」の参加の知らせも同じ包みで届く。k で分かるので開かない
      .filter((w) => !w.tags.some((t) => t[0] === 'k' && t[1] === String(KIND_APP)))
      .slice(0, 80)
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
    const list = [...talk.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 30)
    await this.loadNames(list.map((r) => peerOf(r, this.me)!))
    return list.map((r) => {
      const peer = peerOf(r, this.me)!
      return {
        with: this.person(peer),
        from: r.pubkey === this.me ? 'わたし' : this.nameOf(peer),
        at: when(r.created_at),
        text: r.kind === KIND_CHAT ? cleanBody(r.content, 400) : '（写真かファイル）',
        ...(this.follows.includes(peer) ? {} : { note: '連絡先にいない人' }),
      }
    })
  }

  private async posts() {
    if (!this.follows.length) return []
    const got = await this.get(this.read, { kinds: [1], authors: this.follows.slice(0, 500), since: this.io.now() - 2 * DAY, limit: 60 })
    const list = got.filter((e) => this.follows.includes(e.pubkey)).sort((a, b) => b.created_at - a.created_at).slice(0, 30)
    await this.loadNames(list.map((e) => e.pubkey))
    return list.map((e) => ({ from: this.nameOf(e.pubkey), at: when(e.created_at), text: cleanBody(e.content, 280) }))
  }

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
      title: e.title,
      time: e.allDay ? '終日' : hm(e.start!) + (e.end ? `〜${hm(e.end)}` : ''),
      ...(e.location ? { place: e.location } : {}),
      ...(people.length ? { with: people.map((p) => this.nameOf(p)) } : {}),
      ...(e.content ? { memo: cleanBody(e.content, 200) } : {}),
    }
  }

  private async invitations() {
    const got = await this.get(uniq([...this.read, ...this.write]), { kinds: EVENT_KINDS, '#p': [this.me], limit: 200 })
    const authors = uniq(got.map((e) => e.pubkey))
    const [mine, gone] = await Promise.all([
      this.get(uniq([...this.write, ...this.read]), { kinds: [RSVP], authors: [this.me], limit: 500 }),
      authors.length ? this.get(this.read, { kinds: [5], authors, limit: 500 }) : [],
    ])
    const dels = emptyDeletions()
    for (const e of gone) addDeletion(dels, e)
    const answers = latestRsvps(mine, this.me)
    const list = [...collect(got, dels).values()]
      .filter((e) => e.pubkey !== this.me && e.participants.some((p) => p.pubkey === this.me) && endsAt(e) > this.io.now())
      .sort((x, y) => endsAt(x) - endsAt(y))
      .slice(0, 20)
    await this.loadNames(list.map((e) => e.pubkey))
    this.invites.clear()
    return list.map((e, i) => {
      const id = `i${i + 1}`
      this.invites.set(id, e)
      const s = answers.get(e.coord)?.status
      return { id, from: this.nameOf(e.pubkey), ...dayOf(e), ...this.eventLine(e), myAnswer: s ? ANSWER[s] : '未回答' }
    })
  }

  private async photos() {
    const mine = (await this.get(this.write, { kinds: [KIND_APP], authors: [this.me], limit: 1000 })).filter((e) => e.pubkey === this.me)
    const latest = [...mine.reduce((m, e) => {
      const d = e.tags.find((t) => t[0] === 'd')?.[1] ?? ''
      const cur = m.get(d)
      return !cur || e.created_at > cur.created_at ? m.set(d, e) : m
    }, new Map<string, Event>()).values()]
    const albums: { name: string; count: number }[] = []
    for (const e of keyRecords(latest).slice(0, 30)) {
      const a = albumOf(await this.io.signer.nip44Decrypt(this.me, e.content))
      if (!a) continue
      const relays = uniq([...this.read, ...this.write])
      const [defs, shared] = await Promise.all([
        this.get(relays, { kinds: [KIND_APP], authors: [a.owner], '#d': [a.d] }),
        this.get(relays, { kinds: [KIND_APP], '#p': [a.pk], limit: 1000 }),
      ])
      const def = newestOf(defs, a.owner, KIND_APP)
      let name: string | null = null
      try {
        name = def && albumName(a.open(def.content))
      } catch {
        /* 開けないアルバムは出さない */
      }
      if (name) albums.push({ name: oneLine(name, 80), count: sharedCount(shared, a.pk) })
    }
    return { library: libraryCount(latest), sharedAlbums: albums, note: '写真そのものは見られません' }
  }

  private async emoji() {
    const got = (await this.get(this.write, { kinds: [30030], authors: [this.me], limit: 50 })).filter((e) => e.pubkey === this.me)
    return got.map((e) => ({
      set: oneLine(e.tags.find((t) => t[0] === 'title')?.[1] ?? e.tags.find((t) => t[0] === 'd')?.[1] ?? '', 60),
      names: e.tags.filter((t) => t[0] === 'emoji' && t[1]).map((t) => oneLine(t[1]!, 40)).slice(0, 60),
    }))
  }

  private async relays() {
    const all = uniq([...this.read, ...this.write, ...this.inbox])
    const ok = await Promise.all(all.map((r) => this.io.reachable(r)))
    return all.map((r, i) => ({
      relay: r.replace(/^wss:\/\//, ''),
      use: [this.read.includes(r) && '読む', this.write.includes(r) && '書く', this.inbox.includes(r) && '受信'].filter(Boolean),
      state: ok[i] ? 'つながる' : 'つながらない',
    }))
  }

  // ── する ─────────────────────────────

  /** 中身を確かめて、確認の画面に出す形にする。だめなら Refused（AIに理由が返る）。 */
  plan(name: string, a: Record<string, unknown>): Plan {
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    if (name === 'send_message') {
      const to = this.people.get(str(a.person))
      if (!to) throw new Refused('person には、look で見た人の id を入れてください。')
      const text = cleanBody(str(a.text), 2000).trim()
      if (!text) throw new Refused('本文がありません。')
      return { head: `${this.nameOf(to)}さんへ（${shortNpub(to)}）`, body: text, yes: '送る', done: '送りました。', run: () => this.sendMessage(to, text) }
    }
    if (name === 'post') {
      const text = cleanBody(str(a.text), 2000).trim()
      if (!text) throw new Refused('本文がありません。')
      return {
        head: 'ポストに投稿。だれでも読めます。', body: text, yes: '投稿', done: '投稿しました。',
        run: () => this.put({ kind: 1, content: text, tags: [], created_at: this.io.now() }),
      }
    }
    if (name === 'add_event') {
      const title = oneLine(str(a.title)), date = str(a.date), time = str(a.time)
      if (!title || !parseKey(date)) throw new Refused('予定の名前と、YYYY-MM-DD の日付が要ります。')
      const start = time ? fromLocalInput(`${date}T${time.padStart(5, '0')}`) : null
      if (time && start === null) throw new Refused('time は HH:MM で入れてください。')
      const place = oneLine(str(a.place), 200)
      const t = buildEvent(
        start === null
          ? { title, location: place, content: '', allDay: true, startDate: date, endDate: addDays(date, 1) }
          : { title, location: place, content: '', allDay: false, start, end: start + 3600, tzid: localTimeZone() },
        undefined,
        this.io.now(),
      )
      return {
        head: `${dateWithWeekday(date)} ${start === null ? '終日' : hm(start)}。予定は公開されます。`,
        body: place ? `${title}（${place}）` : title, yes: '追加', done: '予定に入れました。', run: () => this.put(t),
      }
    }
    if (name === 'answer_invitation') {
      const ev = this.invites.get(str(a.invitation)), status = STATUS[str(a.answer)]
      if (!ev) throw new Refused('invitation には、look で見た招待状の id を入れてください。')
      if (!status) throw new Refused('answer は 参加・未定・不参加 のどれかです。')
      return {
        head: `${ev.title}（${dayOf(ev).day}）。返事は公開されます。`, body: `${ANSWER[status]}で返事`, yes: '返事する', done: '返事しました。',
        run: async () => {
          const t = await buildRsvp(ev, status, this.io.now())
          // 主催者にも届くように、その人の読むリレーにも送る
          const meta = await this.get(AGGREGATORS, { kinds: [10002], authors: [ev.pubkey] }, 4000)
          await this.put(t, relayList(newestOf(meta, ev.pubkey, 10002)).read.slice(0, 4))
        },
      }
    }
    throw new Refused('できないことです。')
  }

  private async put(t: EventTemplate, more: string[] = []) {
    await this.ready()
    const ok = await this.io.publish(uniq([...this.write, ...more]), await this.io.sign(t))
    if (!ok.length) throw new Error('not delivered')
  }

  private async sendMessage(to: string, text: string) {
    const got = await this.get(AGGREGATORS, { kinds: [10050], authors: [to] }, 4000)
    const theirs = inboxOf(newestOf(got, to, 10050))
    if (!theirs.length) throw new Refused('相手の受信用のリレーが見つからず、送れませんでした。')
    const rumor = makeRumor(this.me, KIND_CHAT, text, [['p', to]], this.io.now())
    const [toPeer, toSelf] = [await wrapFor(this.io.signer, rumor, to), await wrapFor(this.io.signer, rumor, this.me)]
    const [ok] = await Promise.all([
      this.io.publish(theirs, toPeer),
      this.inbox.length ? this.io.publish(this.inbox, toSelf) : Promise.resolve([]),
    ])
    if (!ok.length) throw new Error('not delivered')
  }
}

function inboxOf(e: Event | null): string[] {
  return uniq((e?.tags ?? []).filter((t) => t[0] === 'relay').map((t) => relayUrl(t[1])).filter((x): x is string => !!x)).slice(0, 5)
}

function when(sec: number): string {
  const d = new Date(sec * 1000)
  return `${dateWithWeekday(todayKey(d))} ${hm(sec)}`
}

function dayOf(e: CalEvent): { day: string } {
  return { day: dateWithWeekday(e.allDay ? e.startDate! : todayKey(new Date(e.start! * 1000))) }
}
