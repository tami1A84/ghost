// 8つのアプリに書く（flow.act）。ここは「何を、だれに、どうするか」の計画を作るだけ。
// 実行（run）は、人が画面のボタンか声の「はい」で決めたあと、agent.ts からだけ呼ぶ。
// 丸ごと置き換わる一覧は、計画のときと実行の直前の2回、最新を読み直し、頼まれた差分だけを当てる。

import type { Event, EventTemplate } from 'nostr-tools'
import { naddrEncode, npubEncode } from 'nostr-tools/nip19'
import { newAlbum, sealForAlbum, wrapInvite } from './album'
import { BLOCKS_KIND, changeBlocks, parsePrivate } from './blocks'
import { addDays, dateWithWeekday, fromLocalInput, hm, localTimeZone, parseKey, todayKey } from './dates'
import { AGGREGATORS, FALLBACK, newestOf, relayList } from './feed'
import { cleanBody, httpsOnly, oneLine, relayUrl } from './format'
import { buildInvitation, draftOf, isInvitation, STATIONERY, STATIONERY_LABEL, stationeryOf, type Stationery } from './invite'
import { buildListTags, parseList, type ListKind } from './lists'
import { KIND_CHAT, KIND_REACTION, makeRumor, peerOf, wrapFor, type Rumor } from './nip17'
import { APP_SET_D, coordOf, isShortcode, listedSets, parseSet, serversOf, withEmoji, withListedSet, withoutEmoji } from './nip30'
import { buildDeletion, buildEvent, buildRsvp, isValidEvent, newer, type CalEvent, type Draft } from './nip52'
import { followsOf } from './people'
import { albumRecord, keyRecord, type AlbumDef } from './photos'
import { CLAY, dataUrl, PHOTO_SERVER, serversFor, type Made, type Painter, type Put } from './picture'
import { ANSWER, dayOf, inboxOf, peopleList, Refused, STATUS, uniq, type Twig } from './twig'

/** 確認の画面に出すこと。画面にも声にも、同じ中身を出す。 */
export interface Plan {
  head: string
  body: string
  /** ボタンの言葉と、声でたずねる言葉 */
  yes: string
  ask: string
  done: string
  /** 消す・外す・リレーを変える。ボタンでだけ決める（声の「はい」では進まない） */
  danger?: boolean
  image?: string
  /** 足した・変えた予定を iPhone のカレンダーに入れるファイル（このアプリと同じ場所の /ics/）。run が成功すると入る */
  calendar?: { title: string; path: string }
  /** 写真を1枚選ぶ。選ぶまで実行できない。返すのは画面に出す画像 */
  choose?(file: Blob): Promise<string>
  /** 終わりの言葉を変えたいときだけ文字を返す */
  run(): Promise<string | void>
}

type Args = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const list = (v: unknown) => (Array.isArray(v) ? v : [])
const TEXT_MAX = 2000
const lower = (v: unknown) => String(v ?? '').toLowerCase()

/** 1つの予定のファイル。/ics/ はカレンダーのアプリへ取り次ぐ（vercel.json）。v は直す前のキャッシュを使わないため。 */
export function icsPath(e: Event): string {
  const d = e.tags.find((t) => t[0] === 'd')?.[1] ?? ''
  return `/ics/${naddrEncode({ kind: e.kind, pubkey: e.pubkey, identifier: d })}.ics?v=${e.created_at}`
}

export class Acts {
  constructor(
    private readonly tw: Twig,
    private readonly paint: Painter,
    private readonly put: Put,
  ) {}

  /** 中身を確かめて、計画にする。だめなら Refused（AIに理由が返る）。 */
  async plan(name: string, a: Args): Promise<Plan> {
    await this.tw.ready()
    switch (name) {
      case 'send_message':
        return this.sendMessage(a)
      case 'post':
        return this.post(a)
      case 'react':
        return this.react(a)
      case 'save_post':
        return this.savePost(a)
      case 'delete':
        return this.remove(a)
      case 'follow':
        return this.follow(a)
      case 'block':
        return this.block(a)
      case 'change_list':
        return this.changeList(a)
      case 'edit_card':
        return this.editCard(a)
      case 'save_event':
        return this.saveEvent(a)
      case 'answer_invitation':
        return this.answer(a)
      case 'make_emoji':
        return this.makeEmoji(a)
      case 'change_emoji':
        return this.changeEmoji(a)
      case 'change_relay':
        return this.changeRelay(a)
      case 'change_album':
        return this.changeAlbum(a)
      case 'join_album':
        return this.joinAlbum(a)
    }
    throw new Refused('できないことです。')
  }

  // ── 送る ─────────────────────────────

  private now() {
    return this.tw.io.now()
  }

  private async send(t: EventTemplate, more: string[] = []): Promise<Event> {
    const e = await this.tw.io.sign(t)
    const ok = await this.tw.io.publish(uniq([...this.tw.write, ...more]), e)
    if (!ok.length) throw new Error('not delivered')
    this.tw.wrote(e)
    return e
  }

  private at(prev: { created_at: number } | null) {
    return Math.max(this.now(), (prev?.created_at ?? 0) + 1)
  }

  /** 本文の :名前: に、自分の絵文字の画像を付ける（NIP-30）。 */
  private async emojiTags(text: string): Promise<string[][]> {
    const names = uniq([...text.matchAll(/:([A-Za-z0-9_-]{1,64}):/g)].map((m) => m[1]!))
    if (!names.length) return []
    const known = await this.tw.usableEmojis()
    return names.flatMap((n) => (known.has(n) ? [['emoji', n, known.get(n)!]] : []))
  }

  // ── メッセージ ───────────────────────────

  private async sendMessage(a: Args): Promise<Plan> {
    const to = this.tw.personOf(a.person)
    const text = cleanBody(str(a.text), TEXT_MAX).trim()
    if (!text) throw new Refused('本文がありません。')
    const tags = [['p', to], ...(await this.emojiTags(text))]
    return {
      head: `${this.tw.called(to)}へのメッセージ`,
      body: text,
      yes: '送る',
      ask: '送りますか？',
      done: '送りました。',
      run: () => this.whisper(to, makeRumor(this.tw.me, KIND_CHAT, text, tags, this.now())),
    }
  }

  /** 相手と自分に、1通ずつ包んで送る（NIP-17）。 */
  private async whisper(to: string, rumor: Rumor) {
    const { io, me, inbox } = this.tw
    const got = await this.tw.get(AGGREGATORS, { kinds: [10050], authors: [to] }, 4000)
    const theirs = inboxOf(newestOf(got, to, 10050))
    if (!theirs.length) throw new Refused('相手の受信用のリレーが見つからず、送れませんでした。')
    const toPeer = await wrapFor(io.signer, rumor, to)
    const toSelf = await wrapFor(io.signer, rumor, me)
    const [ok] = await Promise.all([io.publish(theirs, toPeer), inbox.length ? io.publish(inbox, toSelf) : []])
    if (!ok.length) throw new Error('not delivered')
  }

  // ── ポスト ─────────────────────────────

  private async post(a: Args): Promise<Plan> {
    const text = cleanBody(str(a.text), TEXT_MAX).trim()
    const photo = a.photo === true
    if (!text && !photo) throw new Refused('本文がありません。')
    const reply = a.reply_to ? this.tw.thing(a.reply_to, 'post').event : null
    const quote = a.quote ? this.tw.thing(a.quote, 'post').event : null
    let content = text
    const people: string[] = []
    for (const id of list(a.people)) {
      const pk = this.tw.personOf(id)
      const token = `@${this.tw.nameOf(pk)}`
      if (!content.includes(token)) throw new Refused(`本文に「${token}」と書いてください。`)
      content = content.replace(token, `nostr:${npubEncode(pk)}`)
      people.push(pk)
    }
    const tags = [...(reply ? replyTags(reply) : []), ...(quote ? [['q', quote.id]] : []), ...people.map((p) => ['p', p]), ...(await this.emojiTags(content))]
    const about = reply ?? quote
    let made: Made | null = null
    return {
      head:
        (reply ? `${this.tw.nameOf(reply.pubkey)}さんへの返信。` : quote ? `${this.tw.nameOf(quote.pubkey)}さんの投稿を引用。` : 'ポストに投稿。') +
        'だれでも読めます。',
      body: text + (about ? `\n\n元の投稿：${oneLine(about.content, 60)}` : ''),
      yes: reply ? '返信' : '投稿',
      ask: reply ? '返信しますか？' : '投稿しますか？',
      done: reply ? '返信しました。' : '投稿しました。',
      ...(photo && {
        choose: async (f: Blob) => dataUrl((made = await this.paint.photo(f))),
      }),
      run: async () => {
        let body = content
        if (photo) body = [body, await this.place(made, [PHOTO_SERVER], '写真を送る')].filter(Boolean).join('\n')
        await this.send({ kind: 1, content: body, tags: dedupe(tags), created_at: this.now() })
      },
    }
  }

  /** 画像を置き場所へ送り、URL を返す。 */
  private async place(made: Made | null, first: string[], note: string): Promise<string> {
    if (!made) throw new Refused('写真が選ばれていません。')
    const got = await this.tw.get(uniq([...this.tw.write, ...this.tw.read]), { kinds: [10063], authors: [this.tw.me] }, 3000)
    try {
      return await this.put(made, serversFor(serversOf(newestOf(got, this.tw.me, 10063)), first), (t) => this.tw.io.sign(t), note)
    } catch {
      throw new Refused('画像を送れませんでした。ほかは何もしていません。')
    }
  }

  private async react(a: Args): Promise<Plan> {
    const t = this.tw.thing(a.id, 'post', 'message')
    const raw = str(a.emoji)
    const name = /^:?([A-Za-z0-9_-]{2,64}):?$/.exec(raw)?.[1]
    let content = t.kind === 'post' ? '+' : '❤️'
    const extra: string[][] = []
    if (name) {
      const url = (await this.tw.usableEmojis()).get(name)
      if (!url) throw new Refused(`「${name}」という絵文字は、リアクションに使える一覧にありません。`)
      content = `:${name}:`
      extra.push(['emoji', name, url])
    } else if (raw && raw !== '+' && raw !== '❤️' && raw !== '❤') {
      if (!/^\p{Extended_Pictographic}|^\p{Regional_Indicator}/u.test(raw) || [...new Intl.Segmenter('ja').segment(raw)].length !== 1)
        throw new Refused('emoji は、絵文字1つか、自分の絵文字の名前です。')
      content = raw
    }
    const shown = content === '+' ? '❤️' : content
    if (t.kind === 'message') {
      if (a.undo === true) throw new Refused('メッセージのリアクションは、メッセージのアプリで取り消せます。')
      const peer = peerOf(t.rumor, this.tw.me)!
      return {
        head: `${this.tw.called(peer)}のメッセージにリアクション`,
        body: `${shown}\n\n元のメッセージ：${oneLine(t.rumor.content, 60)}`,
        yes: '付ける',
        ask: 'リアクションを付けますか？',
        done: '付けました。',
        run: () =>
          this.whisper(peer, makeRumor(this.tw.me, KIND_REACTION, content, [['e', t.rumor.id], ['p', peer], ['k', String(t.rumor.kind)], ...extra], this.now())),
      }
    }
    const post = t.event
    const undo = a.undo === true
    const about = `元の投稿：${oneLine(post.content, 60)}`
    const mine = async () => {
      const got = await this.tw.get(uniq([...this.tw.write, ...this.tw.read]), { kinds: [7, 5], authors: [this.tw.me], '#e': [post.id], limit: 50 })
      const ids = got.filter((e) => e.kind === 7 && e.tags.some((x) => x[0] === 'e' && x[1] === post.id)).map((e) => e.id)
      return ids
    }
    const cancel = async () => {
      const ids = await mine()
      if (ids.length) await this.send({ kind: 5, content: '', tags: [...ids.map((i) => ['e', i]), ['k', '7']], created_at: this.now() })
      return ids.length
    }
    return {
      head: `${this.tw.nameOf(post.pubkey)}さんの投稿${undo ? 'のリアクションを取り消す' : 'にリアクション。だれでも見られます'}。`,
      body: undo ? about : `${shown}\n\n${about}`,
      yes: undo ? '取り消す' : '付ける',
      ask: undo ? '取り消しますか？' : 'リアクションを付けますか？',
      done: undo ? '取り消しを依頼しました。' : '付けました。',
      danger: undo,
      run: async () => {
        const n = await cancel()
        if (undo && !n) throw new Refused('自分のリアクションが見つかりませんでした。')
        if (!undo)
          await this.send({ kind: 7, content, tags: [['e', post.id], ['p', post.pubkey], ['k', String(post.kind)], ...extra], created_at: this.now() })
      },
    }
  }

  private savePost(a: Args): Promise<Plan> {
    const { event } = this.tw.thing(a.id, 'post')
    const on = a.on !== false
    return this.oneTag({
      kind: 10003,
      tag: 'e',
      value: event.id,
      on,
      head: on ? 'ブックマークに入れる。ブックマークは公開されます。' : 'ブックマークから外す。',
      body: `${this.tw.nameOf(event.pubkey)}さん：${oneLine(event.content, 80)}`,
      unit: '件',
    })
  }

  private remove(a: Args): Plan {
    const t = this.tw.thing(a.id, 'post', 'event')
    if (t.event.pubkey !== this.tw.me) throw new Refused('自分のものだけ消せます。')
    const post = t.kind === 'post' ? t.event : null
    const template = () =>
      post
        ? { kind: 5, content: '', tags: [['e', post.id], ['k', '1']], created_at: this.now() }
        : buildDeletion(t.event as CalEvent, this.at(t.event))
    return {
      head: '削除を依頼します。リレーによっては残ることがあります。',
      body: post ? oneLine(post.content, 200) : `${(t.event as CalEvent).title}（${dayOf(t.event as CalEvent)}）`,
      yes: '削除を依頼',
      ask: '削除を依頼しますか？',
      done: '削除を依頼しました。',
      danger: true,
      run: async () => void (await this.send(template(), this.tw.read)),
    }
  }

  // ── 連絡先 ─────────────────────────────

  private follow(a: Args): Promise<Plan> {
    const pk = this.tw.personOf(a.person)
    if (pk === this.tw.me) throw new Refused('自分は、連絡先に入れられません。')
    const on = a.on !== false
    return this.oneTag({
      kind: 3,
      tag: 'p',
      value: pk,
      on,
      head: on ? '連絡先に入れる。連絡先は公開されます。' : '連絡先から外す。',
      body: this.tw.called(pk),
      unit: '人',
    })
  }

  /** ブロックする・解除する。一覧は @twig のアプリで共通で、足す人は暗号化する部分に入れる。 */
  private async block(a: Args): Promise<Plan> {
    const pk = this.tw.personOf(a.person)
    if (pk === this.tw.me) throw new Refused('自分は、ブロックできません。')
    const on = a.on !== false
    const same = on ? 'もうブロックしています。' : 'ブロックしていません。'
    const now = await this.tw.blocked()
    // 開けていない新しい版があるときは、ここでは決めつけない（実行の直前に開いて確かめる）
    if (now.has(pk) === on && !this.tw.blocks.locked) throw new Refused(same)
    return {
      head: on ? 'ブロックする。@twigのどのアプリでも隠れます。一覧は自分だけに見えます。' : 'ブロックを解除する。',
      body: this.tw.called(pk),
      yes: on ? 'ブロック' : '解除',
      ask: on ? 'ブロックしますか？' : '解除しますか？',
      done: on ? 'ブロックしました。' : 'ブロックを解除しました。',
      run: async () => {
        const prev = await this.tw.latest(BLOCKS_KIND)
        // 前に見た版より古いものしか返らなければ、書くと中身が消えるので書かない
        if ((prev?.created_at ?? 0) < this.tw.blocks.list.at) throw new Refused('リレーから今の一覧を読めなかったので、何も変えませんでした。')
        let priv: string[][] = []
        try {
          if (prev?.content.trim()) priv = parsePrivate(await this.tw.io.openOwn(prev.content))
        } catch {
          throw new Refused('いまのブロックの一覧を開けなかったので、何も変えませんでした。')
        }
        const draft = changeBlocks(prev, priv, on ? { add: [pk] } : { remove: [pk] }, this.now())
        if (!draft) throw new Refused(same)
        const { plain, ...t } = draft
        const e = await this.send({ ...t, content: plain ? await this.tw.io.signer.nip44Encrypt(this.tw.me, plain) : '' })
        this.tw.blocks.wrote(e, plain)
      },
    }
  }

  /** 一覧のタグを1つだけ足す・外す。ほかのタグと中身は、そのまま残す。 */
  private async oneTag(o: { kind: number; tag: 'p' | 'e'; value: string; on: boolean; head: string; body: string; unit: string }): Promise<Plan> {
    const count = (tags: string[][]) => new Set(tags.filter((t) => t[0] === o.tag && /^[0-9a-f]{64}$/.test(lower(t[1]))).map((t) => lower(t[1]))).size
    const change = (prev: Event | null) => {
      const tags = prev?.tags ?? []
      const has = tags.some((t) => t[0] === o.tag && lower(t[1]) === o.value)
      if (has === o.on) throw new Refused(o.on ? 'もう入っています。' : '入っていません。')
      const next = o.on ? [...tags, [o.tag, o.value]] : tags.filter((t) => !(t[0] === o.tag && lower(t[1]) === o.value))
      const [before, after] = [count(tags), count(next)]
      if (!o.on && before - after !== 1) throw new Refused('一覧の形が思ったものと違ったので、変えませんでした。')
      return { before, after, t: { kind: o.kind, content: prev?.content ?? '', tags: next, created_at: this.at(prev) } }
    }
    const { before, after } = change(await this.tw.latest(o.kind))
    return {
      head: o.head,
      body: `${o.body}\n\n${before}${o.unit}から${after}${o.unit}になります。`,
      yes: o.on ? '入れる' : '外す',
      ask: o.on ? '入れますか？' : '外しますか？',
      done: o.on ? '入れました。' : '外しました。',
      danger: !o.on,
      run: async () => void (await this.send(change(await this.tw.latest(o.kind)).t)),
    }
  }

  private async changeList(a: Args): Promise<Plan> {
    const name = oneLine(str(a.name), 80)
    const add = a.add ? this.tw.personOf(a.add) : null
    const drop = a.remove ? this.tw.personOf(a.remove) : null
    if (!a.id) {
      if (!name) throw new Refused('新しいリストには、名前が要ります。')
      if (drop || a.delete) throw new Refused('どのリストか、id で指してください。')
      const d = `l-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`
      return {
        head: '新しいリストを作る。リストは公開されます。',
        body: name + (add ? `\n${this.tw.called(add)}` : ''),
        yes: '作る',
        ask: '作りますか？',
        done: 'リストを作りました。',
        run: async () => void (await this.send({ kind: 30000, content: '', tags: [['d', d], ['title', name], ...(add ? [['p', add]] : [])], created_at: this.now() })),
      }
    }
    const { d, title } = this.tw.thing(a.id, 'list').list
    const base = async () => {
      const e = await this.tw.latest(30000, d)
      if (!e || e.content.trim()) throw new Refused('このリストは、いまは変えられません。')
      return e
    }
    if (a.delete === true) {
      const now = await base()
      return {
        head: 'リストの削除を依頼します。リレーによっては残ることがあります。',
        body: `${title}（${peopleList(now).people.length}人）`,
        yes: '削除を依頼',
        ask: '削除を依頼しますか？',
        done: '削除を依頼しました。',
        danger: true,
        run: async () => {
          const e = await base()
          await this.send({ kind: 5, content: '', tags: [['a', `30000:${this.tw.me}:${d}`], ['k', '30000']], created_at: this.at(e) })
        },
      }
    }
    if ([name, add, drop].filter(Boolean).length !== 1) throw new Refused('名前を変える、1人足す、1人外す、のどれか1つにしてください。')
    const change = (e: Event): EventTemplate => {
      const has = (pk: string) => e.tags.some((t) => t[0] === 'p' && lower(t[1]) === pk)
      let tags = e.tags
      if (add) {
        if (has(add)) throw new Refused('もう入っています。')
        tags = [...tags, ['p', add]]
      }
      if (drop) {
        if (!has(drop)) throw new Refused('この人は入っていません。')
        tags = tags.filter((t) => !(t[0] === 'p' && lower(t[1]) === drop))
      }
      if (name) tags = tags.some((t) => t[0] === 'title') ? tags.map((t) => (t[0] === 'title' ? ['title', name] : t)) : [...tags, ['title', name]]
      return { kind: 30000, content: '', tags, created_at: this.at(e) }
    }
    const now = await base()
    const next = change(now)
    const who = add ?? drop
    return {
      head: name ? `リスト「${title}」の名前を変える。` : `リスト「${title}」${add ? 'に入れる' : 'から外す'}。`,
      body: name || `${this.tw.called(who!)}\n\n${followsOf(now).length}人から${followsOf(next).length}人になります。`,
      yes: name ? '変える' : add ? '入れる' : '外す',
      ask: name ? '変えますか？' : add ? '入れますか？' : '外しますか？',
      done: name ? '変えました。' : add ? '入れました。' : '外しました。',
      danger: !!drop,
      run: async () => void (await this.send(change(await base()))),
    }
  }

  private async editCard(a: Args): Promise<Plan> {
    const edits: [string, string, string][] = []
    if (typeof a.name === 'string') edits.push(['display_name', '名前', oneLine(a.name, 80)])
    if (typeof a.about === 'string') edits.push(['about', '自己紹介', cleanBody(a.about, TEXT_MAX).trim()])
    if (typeof a.website === 'string') {
      const url = a.website.trim() && httpsOnly(/^https?:/i.test(a.website) ? a.website : `https://${a.website.trim()}`)
      if (url === null) throw new Refused('ウェブサイトは https のアドレスだけです。')
      edits.push(['website', 'ウェブサイト', url])
    }
    if (!edits.length) throw new Refused('変えるところがありません。')
    if (edits.some(([k, , v]) => k === 'display_name' && !v)) throw new Refused('名前は空にできません。')
    const change = (e: Event | null): EventTemplate => {
      if (!e) throw new Refused('マイカードがまだありません。連絡先かリレーのアプリで作れます。')
      let d: Record<string, unknown>
      try {
        d = JSON.parse(e.content) as Record<string, unknown>
        if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error()
      } catch {
        throw new Refused('マイカードの中身を読めなかったので、変えませんでした。')
      }
      const next = { ...d }
      for (const [k, , v] of edits) {
        if (v) next[k] = v
        else delete next[k]
        if (k === 'display_name' && 'displayName' in next) next.displayName = v
      }
      if (JSON.stringify(next) === JSON.stringify(d)) throw new Refused('変わるところがありません。')
      return { kind: 0, content: JSON.stringify(next), tags: e.tags, created_at: this.at(e) }
    }
    change(await this.tw.latest(0))
    return {
      head: 'マイカードを変える。だれでも見られます。',
      body: edits.map(([, label, v]) => `${label}：${v || '（消す）'}`).join('\n'),
      yes: '変える',
      ask: '変えますか？',
      done: '変えました。',
      danger: edits.some(([, , v]) => !v),
      run: async () => void (await this.send(change(await this.tw.latest(0)))),
    }
  }

  // ── 予定と招待状 ─────────────────────────

  private async saveEvent(a: Args): Promise<Plan> {
    const prev = a.id ? this.tw.thing(a.id, 'event').event : undefined
    if (prev && prev.pubkey !== this.tw.me) throw new Refused('自分の予定だけ変えられます。')
    const add = list(a.people).map((p) => this.tw.personOf(p))
    const paper = str(a.paper)
    const stationery = STATIONERY.find((s) => STATIONERY_LABEL[s] === paper) as Stationery | undefined
    if (paper && !stationery) throw new Refused(`paper は ${STATIONERY.map((s) => STATIONERY_LABEL[s]).join('・')} のどれかです。`)
    const card = prev ? isInvitation(prev) : !!stationery
    if (prev && stationery && !card) throw new Refused('予定を招待状には変えられません。新しく作ってください。')

    const draft = this.draft(a, prev)
    const people = uniq([...(prev?.participants.map((p) => p.pubkey) ?? []), ...add]).filter((p) => p !== this.tw.me)
    const build = () =>
      card
        ? buildInvitation(draft, stationery ?? stationeryOf(prev!), prev, people, this.now())
        : buildEvent({ ...draft, participants: people }, prev, this.now())
    const what = card ? '招待状' : '予定'
    const day = draft.allDay
      ? `${dateWithWeekday(draft.startDate!)}${draft.endDate! > addDays(draft.startDate!, 1) ? `〜${dateWithWeekday(addDays(draft.endDate!, -1))}` : ''} 終日`
      : `${dateWithWeekday(todayKey(new Date(draft.start! * 1000)))} ${hm(draft.start!)}${draft.end ? `〜${hm(draft.end)}` : ''}`
    const plan: Plan = {
      head: `${prev ? `「${prev.title}」を変える` : what}。${what}は公開されます。`,
      body: [
        draft.title,
        day,
        draft.location && `場所：${draft.location}`,
        draft.content && `メモ：${draft.content}`,
        people.length && `招待：${people.map((p) => this.tw.called(p)).join('、')}`,
        card && stationery && `便箋：${STATIONERY_LABEL[stationery]}`,
      ]
        .filter(Boolean)
        .join('\n'),
      yes: prev ? '変える' : card ? '作る' : '追加',
      ask: prev ? '変えますか？' : card ? '作りますか？' : '追加しますか？',
      done: prev ? '変えました。' : card ? '招待状を作りました。' : '予定に入れました。',
      run: async () => {
        if (prev) await this.unchanged(prev)
        const e = await this.send(build())
        plan.calendar = { title: draft.title, path: icsPath(e) }
      },
    }
    return plan
  }

  private draft(a: Args, prev?: CalEvent): Draft {
    const old = prev && draftOf(prev)
    const title = oneLine(str(a.title)) || old?.title || ''
    const date = str(a.date)
    const time = str(a.time)
    if (!title || (!prev && !date) || (date && !parseKey(date))) throw new Refused('予定の名前と、YYYY-MM-DD の日付が要ります。')
    const base = {
      title,
      location: typeof a.place === 'string' ? oneLine(a.place, 200) : (old?.location ?? ''),
      content: typeof a.memo === 'string' ? cleanBody(a.memo, TEXT_MAX).trim() : (old?.content ?? ''),
    }
    const clock = (k: string, t: string) => {
      const s = /^\d{1,2}:\d{2}$/.test(t) ? fromLocalInput(`${k}T${t.padStart(5, '0')}`) : null
      if (s === null) throw new Refused('時刻は HH:MM で入れてください。')
      return s
    }
    if (old ? old.allDay : !time) {
      if (time || str(a.end_time)) throw new Refused('終日の予定に時刻は付けられません。新しく作って、前の予定を消してください。')
      const first = date || old!.startDate!
      const last = str(a.end_date)
      if (last && (!parseKey(last) || last < first)) throw new Refused('end_date は、始まりの日から後の YYYY-MM-DD です。')
      const span = old ? days(old.startDate!, old.endDate!) : 1
      return { ...base, allDay: true, startDate: first, endDate: last ? addDays(last, 1) : addDays(first, span) }
    }
    const was = old?.start
    const day = date || todayKey(new Date(was! * 1000))
    const start = clock(day, time || hm(was!))
    let end = str(a.end_time) ? clock(day, str(a.end_time)) : was !== undefined ? (old!.end ? start + (old!.end - was) : undefined) : start + 3600
    if (str(a.end_time) && end! <= start) end = end! + 86_400
    return { ...base, allDay: false, start, end, tzid: old?.tzid ?? localTimeZone() }
  }

  /** 書き直す直前に最新を読み、ほかの場所で新しい版が出ていたら上書きしない。 */
  private async unchanged(prev: CalEvent) {
    const got = await this.tw.io.ask(uniq([...this.tw.write, ...this.tw.read]), { kinds: [prev.kind], authors: [prev.pubkey], '#d': [prev.d] })
    if (!got.reached) throw new Refused('リレーから今の予定を読めなかったので、変えませんでした。')
    if (got.events.some((e) => e.pubkey === prev.pubkey && isValidEvent(e) && e.id !== prev.id && newer(e, prev)))
      throw new Refused('この予定は、ほかの場所で変わっています。もう一度見てから変えてください。')
  }

  private answer(a: Args): Plan {
    const ev = this.tw.thing(a.id, 'event').event
    const status = STATUS[str(a.answer)]
    if (ev.pubkey === this.tw.me) throw new Refused('自分の予定には返事できません。')
    if (!status) throw new Refused('answer は 参加・未定・不参加 のどれかです。')
    return {
      head: `「${ev.title}」（${dayOf(ev)}）への返事。返事は公開されます。`,
      body: ANSWER[status],
      yes: '返事する',
      ask: '返事しますか？',
      done: '返事しました。',
      run: async () => {
        // 主催者にも届くように、その人の読むリレーにも送る
        const meta = await this.tw.get(AGGREGATORS, { kinds: [10002], authors: [ev.pubkey] }, 4000)
        await this.send(await buildRsvp(ev, status, this.now()), relayList(newestOf(meta, ev.pubkey, 10002)).read.slice(0, 4))
      },
    }
  }

  // ── 絵文字 ─────────────────────────────

  private async makeEmoji(a: Args): Promise<Plan> {
    const name = str(a.name).replace(/^:|:$/g, '')
    if (!isShortcode(name)) throw new Refused('name は、英数字と - _ の40文字までです。')
    const photo = a.photo === true
    let made = photo ? null : await this.paint.letters(str(a.text), str(a.color))
    if (!photo && !made) throw new Refused('text に、絵にする文字を6文字まで入れてください。絵文字の記号は描けません。')
    const set = async () => {
      const e = await this.tw.latest(30030, APP_SET_D)
      if (e?.tags.some((t) => t[0] === 'emoji' && t[1] === name)) throw new Refused(`「${name}」という名前の絵文字が、もうあります。`)
      return e
    }
    await set()
    const color = CLAY[str(a.color)] ? str(a.color) : '黄色'
    return {
      head: '絵文字を作って、リアクションに出す。絵文字は公開されます。',
      body: `:${name}:${photo ? '' : `\n「${str(a.text)}」を${color}で`}`,
      yes: '追加',
      ask: '追加しますか？',
      done: '絵文字を追加しました。',
      ...(made && { image: dataUrl(made) }),
      ...(photo && { choose: async (f: Blob) => dataUrl((made = await this.paint.square(f))) }),
      run: async () => {
        const url = await this.place(made, [], '絵文字の画像を送る')
        await this.send(withEmoji(await set(), APP_SET_D, { shortcode: name, url }, this.now()))
        const coord = coordOf(30030, this.tw.me, APP_SET_D)
        try {
          const l = await this.tw.latest(10030)
          if (!listedSets(l).has(coord)) await this.send(withListedSet(l, coord, true, this.now()))
        } catch {
          return '絵文字は追加しました。リアクションには、まだ出せていません。'
        }
      },
    }
  }

  private async changeEmoji(a: Args): Promise<Plan> {
    const sets = (await this.tw.look('emoji')) as { set: string; names: string[] }[]
    const name = str(a.remove).replace(/^:|:$/g, '')
    const title = name ? sets.find((s) => s.names.includes(name))?.set : str(a.set)
    const d = this.tw.setD((s) => (name ? s.emojis.some((e) => e.shortcode === name) : oneLine(s.title, 60) === title))
    if (d === null) throw new Refused('自分の絵文字の中に見つかりません。')
    if (name) {
      const base = async () => {
        const e = await this.tw.latest(30030, d)
        if (!e || !parseSet(e)?.emojis.some((x) => x.shortcode === name)) throw new Refused('この絵文字は、もうありません。')
        return e
      }
      await base()
      return {
        head: '絵文字を消す。使った投稿では、残ることがあります。',
        body: `:${name}:（${title}）`,
        yes: '消す',
        ask: '消しますか？',
        done: '絵文字を消しました。',
        danger: true,
        run: async () => void (await this.send(withoutEmoji(await base(), name, this.now()))),
      }
    }
    if (typeof a.in_reactions !== 'boolean') throw new Refused('remove か、set と in_reactions を入れてください。')
    const on = a.in_reactions
    const coord = coordOf(30030, this.tw.me, d)
    const base = async () => {
      const l = await this.tw.latest(10030)
      if (listedSets(l).has(coord) === on) throw new Refused(on ? 'もう出ています。' : '出ていません。')
      return l
    }
    await base()
    return {
      head: on ? '絵文字のセットを、リアクションに出す。' : '絵文字のセットを、リアクションから外す。',
      body: title!,
      yes: on ? '出す' : '外す',
      ask: on ? '出しますか？' : '外しますか？',
      done: on ? '出しました。' : '外しました。',
      danger: !on,
      run: async () => void (await this.send(withListedSet(await base(), coord, on, this.now()))),
    }
  }

  // ── リレー ─────────────────────────────

  private async changeRelay(a: Args): Promise<Plan> {
    const url = relayUrl(str(a.relay))
    const use = str(a.use)
    const on = a.on !== false
    const kind = ({ 読み書き: 10002, 読む: 10002, 書く: 10002, メッセージの受信: 10050, 検索: 10007 } as Record<string, ListKind>)[use]
    if (!url || !kind) throw new Refused('relay はアドレス、use は 読み書き・読む・書く・メッセージの受信・検索 のどれかです。')
    const change = (e: Event | null): EventTemplate => {
      const now = parseList(kind, e)
      const next = now.filter((x) => x.url !== url)
      if (on) next.push({ url, read: use !== '書く', write: use !== '読む' })
      if (!on && next.length === now.length) throw new Refused('この一覧に、このリレーはありません。')
      if (on && JSON.stringify(next) === JSON.stringify(now)) throw new Refused('もう入っています。')
      if (!next.length) throw new Refused('最後の1つは外せません。先に、ほかのリレーを足してください。')
      if (kind === 10002 && (!next.some((x) => x.read) || !next.some((x) => x.write))) throw new Refused('読むリレーと書くリレーは、1つずつは要ります。')
      if (kind === 10050 && next.length > 3) throw new Refused('メッセージの受信用は3つまでです。')
      return { kind, content: e?.content ?? '', tags: buildListTags(kind, next, e), created_at: this.at(e) }
    }
    const [now, alive] = await Promise.all([this.tw.latest(kind), on ? this.tw.io.reachable(url) : true])
    if (!alive) throw new Refused('このリレーにつながりません。アドレスを確かめてください。')
    const count = (t: EventTemplate | Event | null) => parseList(kind, t).length
    const next = change(now)
    return {
      head: on ? `リレーを「${use}」に入れる。` : `リレーを「${kind === 10002 ? '読み書き' : use}」の一覧から外す。`,
      body: `${url.replace(/^wss:\/\//, '')}\n\n${count(now)}つから${count(next)}つになります。`,
      yes: on ? '入れる' : '外す',
      ask: on ? '入れますか？' : '外しますか？',
      done: on ? '入れました。' : '外しました。',
      danger: true,
      run: async () => {
        const t = change(await this.tw.latest(kind))
        await this.send(t, [...AGGREGATORS, ...(kind === 10002 ? relayList(t as Event).write : [])])
      },
    }
  }

  // ── 写真のアルバム ────────────────────────

  private changeAlbum(a: Args): Plan {
    const name = oneLine(str(a.name), 80)
    const people = uniq(list(a.people).map((p) => this.tw.personOf(p))).filter((p) => p !== this.tw.me)
    const { me, io } = this.tw
    const invite = async (keys: ReturnType<typeof newAlbum>, title: string, to: string[]): Promise<string | void> => {
      const missed: string[] = []
      const meta = to.length ? await this.tw.get(AGGREGATORS, { kinds: [10002, 10050], authors: to }, 4000) : []
      for (const p of to) {
        const inbox = inboxOf(newestOf(meta, p, 10050))
        const relays = uniq([...(inbox.length ? inbox : relayList(newestOf(meta, p, 10002)).read.slice(0, 3)), FALLBACK])
        const ok = await io.publish(relays, await wrapInvite(io.signer, me, keys, title, p)).catch(() => [])
        if (!ok.length) missed.push(this.tw.nameOf(p))
      }
      if (missed.length) return `${missed.join('さん、')}さんには、招待が届きませんでした。ほかは終わりました。`
    }
    const names = people.map((p) => this.tw.called(p)).join('\n')
    if (!a.id) {
      if (!name) throw new Refused('アルバムの名前が要ります。')
      return {
        head: '共有アルバムを作る。入れた人だけが見られます。',
        body: name + (names ? `\n${names}` : ''),
        yes: '作る',
        ask: '作りますか？',
        done: 'アルバムを作りました。',
        run: async () => {
          const keys = newAlbum()
          await this.send(keyRecord(keys.pk, await io.signer.nip44Encrypt(me, JSON.stringify({ sk: keys.sk, owner: me })), this.now()))
          await this.send(albumRecord(keys.pk, sealForAlbum(keys, JSON.stringify({ name, members: people, hidden: [] })), this.now()))
          return invite(keys, name, people)
        },
      }
    }
    const { album } = this.tw.thing(a.id, 'album')
    if (album.owner !== me) throw new Refused('アルバムを変えられるのは、作った人だけです。')
    if (!!name === !!people.length) throw new Refused('名前を変えるか、人を招くか、どちらか1つにしてください。')
    const fresh = people.filter((p) => !album.def.members.includes(p))
    if (!name && !fresh.length) throw new Refused('もう入っています。')
    return {
      head: name ? `アルバム「${album.def.name}」の名前を変える。` : `アルバム「${album.def.name}」に招く。`,
      body: name || fresh.map((p) => this.tw.called(p)).join('\n'),
      yes: name ? '変える' : '招く',
      ask: name ? '変えますか？' : '招きますか？',
      done: name ? '変えました。' : '招きました。',
      run: async () => {
        const now = await this.tw.openAlbum(album.keys.sk, album.owner)
        if (!now) throw new Refused('いまのアルバムを読めなかったので、変えませんでした。')
        const def: AlbumDef = name ? { ...now.a.def, name } : { ...now.a.def, members: uniq([...now.a.def.members, ...fresh]) }
        await this.send(albumRecord(album.keys.pk, sealForAlbum(album.keys, JSON.stringify(def)), Math.max(this.now(), now.at + 1)))
        return name ? undefined : invite(album.keys, def.name, fresh)
      },
    }
  }

  private joinAlbum(a: Args): Plan {
    const { invite } = this.tw.thing(a.id, 'albumInvite')
    return {
      head: '共有アルバムに参加する。',
      body: `${oneLine(invite.name, 80)}\n${this.tw.called(invite.owner)}から`,
      yes: '参加',
      ask: '参加しますか？',
      done: '参加しました。写真のアプリで見られます。',
      run: async () =>
        void (await this.send(
          keyRecord(invite.album, await this.tw.io.signer.nip44Encrypt(this.tw.me, JSON.stringify({ sk: invite.sk, owner: invite.owner })), this.now()),
        )),
    }
  }
}

const days = (a: string, b: string) => {
  let n = 0
  for (let k = a; k < b && n < 400; k = addDays(k, 1)) n++
  return Math.max(1, n)
}

/** 返信のタグ（NIP-10）。ポストの nip10.js と同じ。 */
export function replyTags(parent: Event): string[][] {
  const refs = parent.tags.filter((t) => t[0] === 'e' && /^[0-9a-f]{64}$/.test(t[1] ?? ''))
  const root = (refs.find((t) => t[3] === 'root') ?? refs.find((t) => t[3] === 'reply') ?? refs[0])?.[1] ?? parent.id
  const tags = [['e', root, '', 'root']]
  if (parent.id !== root) tags.push(['e', parent.id, '', 'reply'])
  tags.push(['p', parent.pubkey])
  for (const t of parent.tags) if (t[0] === 'p' && /^[0-9a-f]{64}$/.test(t[1] ?? '') && t[1] !== parent.pubkey) tags.push(['p', t[1]!])
  return tags
}

function dedupe(tags: string[][]): string[][] {
  const seen = new Set<string>()
  return tags.filter((t) => {
    const k = JSON.stringify(t)
    return !seen.has(k) && !!seen.add(k)
  })
}

