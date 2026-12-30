import { beforeEach, describe, expect, it } from 'vitest'
import { Acts } from '../src/lib/acts'
import { addDays, todayKey } from '../src/lib/dates'
import { shortNpub } from '../src/lib/format'
import { makeRumor, unwrap, wrapFor } from '../src/lib/nip17'
import { Refused, Twig } from '../src/lib/twig'
import { NOW, paint, Person, put, puts, world } from './fake'

const me = new Person(), yui = new Person(), ken = new Person()
const id = (p: Person) => shortNpub(p.pk)
const day = addDays(todayKey(), 3)
let w: ReturnType<typeof world>, twig: Twig, acts: Acts, hello: ReturnType<Person['event']>

beforeEach(async () => {
  puts.length = 0
  hello = yui.event(1, 'おはよう')
  w = world(me, [
    me.event(0, JSON.stringify({ display_name: 'わたし', about: '前の', lud16: 'a@b.c' })),
    me.event(3, 'むかしの中身', [['p', yui.pk, 'wss://x', 'ゆい'], ['t', 'nostr']]),
    me.event(10002, '', [['r', 'wss://write.example'], ['r', 'wss://read.example', 'read'], ['alt', 'x']]),
    me.event(10050, '', [['relay', 'wss://inbox.example']]),
    yui.event(0, JSON.stringify({ name: 'yui', display_name: 'ユイ' })),
    yui.event(10050, '', [['relay', 'wss://yui-inbox.example']]),
    ken.event(0, JSON.stringify({ name: 'ケン' })),
    hello,
    me.event(1, 'わたしの投稿'),
    ken.event(1, 'やあ', [['p', me.pk]]),
    await wrapFor(ken.signer, makeRumor(ken.pk, 14, 'こんにちは', [['p', me.pk]], NOW - 60), me.pk),
    me.event(30000, '', [['d', 'l-1'], ['title', '友だち'], ['p', yui.pk], ['x', '1']]),
    me.event(30030, '', [['d', 'mine'], ['title', 'わたしの'], ['emoji', 'kusa', 'https://e.example/k.png']]),
    me.event(10030, '', [['a', `30030:${me.pk}:mine`]]),
    me.event(31923, 'メモ', [['d', 'trip'], ['title', '歯医者'], ['start', String(NOW + 86_400)], ['end', String(NOW + 90_000)], ['zz', 'keep']]),
    yui.event(31923, '', [['d', 'party'], ['title', '忘年会'], ['start', String(NOW + 86_400)], ['p', me.pk]]),
  ])
  twig = new Twig(me.pk, w.io)
  acts = new Acts(twig, paint, put)
  await twig.look('contacts')
  await twig.look('posts', { view: 'to_me' })
})
const run = async (name: string, args: object) => {
  const p = await acts.plan(name, args as Record<string, unknown>)
  // だれに見えるかの断りは、確認に付けない（flow.act）
  expect(p.head).not.toMatch(/公開され|だれでも|自分だけに見え/)
  return p.run()
}
const refuse = (name: string, args: object) => expect(run(name, args)).rejects.toThrow(Refused)
const last = () => w.sent.at(-1)!.event

describe('メッセージ', () => {
  it('見た人にだけ、相手の受信用リレーへ暗号で送る', async () => {
    const p = await acts.plan('send_message', { person: id(yui), text: '7時に行くね' })
    expect(p).toMatchObject({ body: '7時に行くね', yes: '送る' })
    expect(p.head).toContain('ユイさん')
    expect(w.sent).toEqual([])
    await p.run()
    const to = w.sent.find((s) => s.relays.includes('wss://yui-inbox.example'))!
    expect(JSON.stringify(to.event)).not.toContain('7時に行くね')
    const opened = await unwrap(yui.signer, to.event, yui.pk)
    expect(opened && opened !== 'blocked' && opened.rumor.content).toBe('7時に行くね')
    await refuse('send_message', { person: 'npub1zzz', text: 'x' })
  })
  it('受信用リレーのない相手には送らない', async () => {
    await twig.look('messages')
    await refuse('send_message', { person: id(ken), text: 'x' })
    expect(w.sent).toEqual([])
  })
})

describe('ポスト', () => {
  it('人と自分の絵文字に触れて、自分の書くリレーへ投稿する', async () => {
    const p = await acts.plan('post', { text: '@ユイ いい天気 :kusa: :no:', people: [id(yui)] })
    expect(p.head).toBe('ポストに投稿。')
    expect(p.body).toBe('@ユイ いい天気 :kusa: :no:')
    await p.run()
    expect(last().content).toMatch(/^nostr:npub1\w+ いい天気 :kusa: :no:$/)
    expect(last().tags).toEqual([['p', yui.pk], ['emoji', 'kusa', 'https://e.example/k.png']])
    expect(w.sent[0]!.relays).toEqual(['wss://write.example', 'wss://yabu.me'])
  })
  it('返信、引用、リアクション、ブックマーク', async () => {
    await twig.look('posts')
    const p = (await twig.look('posts')) as { id: string; text: string }[]
    const target = p.find((x) => x.text === 'おはよう')!.id
    await run('post', { text: 'おはよ', reply_to: target })
    expect(last().tags).toEqual([['e', hello.id, '', 'root'], ['p', yui.pk]])
    await run('post', { text: 'いいね', quote: target })
    expect(last().tags[0]).toEqual(['q', hello.id])
    await run('react', { id: target, emoji: 'kusa' })
    expect(last()).toMatchObject({ kind: 7, content: ':kusa:' })
    await refuse('react', { id: target, emoji: 'nashi' })
    const undo = await acts.plan('react', { id: target, undo: true })
    expect(undo.danger).toBe(true)
    await run('save_post', { id: target })
    expect(last()).toMatchObject({ kind: 10003, tags: [['e', hello.id]] })
    await refuse('delete', { id: target })
  })
  it('写真は、選ぶまで送れない。選ぶと本文に付く', async () => {
    const p = await acts.plan('post', { text: '空', photo: true })
    await expect(p.run()).rejects.toThrow(Refused)
    expect(await p.choose!(new Blob(['x']))).toContain('data:image/png')
    await p.run()
    expect(last().content).toBe('空\nhttps://img.example/a.png')
  })
  it('自分の投稿だけ消せる。どこにも届かなければ失敗', async () => {
    const [mine] = (await twig.look('posts', { view: 'mine' })) as { id: string }[]
    const p = await acts.plan('delete', { id: mine!.id })
    expect(p).toMatchObject({ danger: true, yes: '削除を依頼' })
    w.fail()
    await expect(p.run()).rejects.toThrow()
  })
})

describe('連絡先', () => {
  it('1人だけ変え、ほかのタグと中身は残す', async () => {
    const p = await acts.plan('follow', { person: id(ken) })
    expect(p.body).toContain('1人から2人')
    expect(p.danger).toBe(false)
    await p.run()
    expect(last()).toMatchObject({ kind: 3, content: 'むかしの中身', tags: [['p', yui.pk, 'wss://x', 'ゆい'], ['t', 'nostr'], ['p', ken.pk]] })
    expect((await acts.plan('follow', { person: id(yui), on: false })).danger).toBe(true)
    await refuse('follow', { person: id(ken) })
  })
  it('いまの一覧を読めなければ、書かない', async () => {
    const p = await acts.plan('follow', { person: id(ken) })
    w.offline()
    await expect(p.run()).rejects.toThrow(Refused)
    expect(w.sent).toEqual([])
  })
  it('リストに足す、外す。知らないタグは残す', async () => {
    await twig.look('contacts', { view: 'lists' })
    await run('change_list', { id: 'l1', add: id(ken) })
    expect(last().tags).toEqual([['d', 'l-1'], ['title', '友だち'], ['p', yui.pk], ['x', '1'], ['p', ken.pk]])
    expect((await acts.plan('change_list', { id: 'l1', remove: id(ken) })).danger).toBe(true)
    await refuse('change_list', { id: 'l1', name: 'x', add: id(ken) })
    await run('change_list', { name: '仕事' })
    expect(last()).toMatchObject({ kind: 30000 })
  })
  it('マイカードは、言われたところだけ変える', async () => {
    await run('edit_card', { about: '新しい' })
    expect(JSON.parse(last().content)).toEqual({ display_name: 'わたし', about: '新しい', lud16: 'a@b.c' })
    expect((await acts.plan('edit_card', { about: '' })).danger).toBe(true)
    await refuse('edit_card', { website: 'javascript:alert(1)' })
  })
})

describe('ブロック', () => {
  const list = async (tags: string[][], hidden: string[][], at = NOW - 9) =>
    me.event(10000, hidden.length ? await me.signer.nip44Encrypt(me.pk, JSON.stringify(hidden)) : '', tags, at)
  const inside = async () => JSON.parse(await me.signer.nip44Decrypt(me.pk, last().content))

  it('自分だけに見える部分に入れる。公開の部分と、知らない項目は残す', async () => {
    await w.io.publish([], await list([['p', yui.pk], ['t', 'x']], [['word', 'y']]))
    w.sent.length = 0
    const p = await acts.plan('block', { person: id(ken) })
    expect(p.head).toBe('ブロックする。@twigのどのアプリでも隠れます。')
    expect(p.body).not.toContain('人から')
    expect(w.sent).toEqual([])
    await p.run()
    expect(last()).toMatchObject({ kind: 10000, tags: [['p', yui.pk], ['t', 'x']] })
    expect(await inside()).toEqual([['word', 'y'], ['p', ken.pk]])
    expect(await twig.blocked()).toEqual(new Set([yui.pk, ken.pk]))
    await refuse('block', { person: id(ken) })
  })
  it('解除は、両方の部分から外す', async () => {
    await w.io.publish([], await list([['p', ken.pk]], [['p', ken.pk]]))
    await run('block', { person: id(ken), on: false })
    expect(last()).toMatchObject({ kind: 10000, tags: [], content: '' })
    await refuse('block', { person: id(ken), on: false })
  })
  it('一覧を読めない・開けないときは、書かない', async () => {
    await w.io.publish([], me.event(10000, '壊れた中身', [], NOW - 9))
    w.sent.length = 0
    await refuse('block', { person: id(ken) })
    w.offline()
    await refuse('block', { person: id(ken) })
    expect(w.sent).toEqual([])
  })
})

describe('予定と招待状', () => {
  it('足す', async () => {
    const p = await acts.plan('save_event', { title: '歯医者', date: day, time: '9:30', place: '駅前' })
    expect(p.head).toBe('予定を追加。')
    expect(p.body).toContain('場所：駅前')
    expect(p.calendar).toBeUndefined()
    await p.run()
    expect(last().kind).toBe(31923)
    expect(p.calendar).toEqual({ title: '歯医者', path: expect.stringMatching(/^\/ics\/naddr1[0-9a-z]+\.ics\?v=\d+$/) })
    await run('save_event', { title: '旅行', date: day, end_date: addDays(day, 2) })
    expect(last()).toMatchObject({ kind: 31922 })
    expect(last().tags).toContainEqual(['end', addDays(day, 3)])
    await refuse('save_event', { title: '', date: 'あした' })
  })
  it('自分の予定だけ変える。長さと知らないタグは残し、ほかで変わっていたら上書きしない', async () => {
    const c = (await twig.look('calendar')) as { days: { events: { id: string; title: string }[] }[] }
    const e = c.days.flatMap((d) => d.events).find((x) => x.title === '歯医者')!.id
    const a = await acts.plan('save_event', { id: e, time: '15:00' })
    const b = await acts.plan('save_event', { id: e, time: '16:00' })
    await a.run()
    const tag = (n: string) => Number(last().tags.find((t) => t[0] === n)![1])
    expect(tag('end') - tag('start')).toBe(3600)
    expect(last().tags).toContainEqual(['zz', 'keep'])
    expect(last().content).toBe('メモ')
    await expect(b.run()).rejects.toThrow(Refused)
  })
  it('招待状を作る、返事する', async () => {
    await run('save_event', { title: '新年会', date: day, time: '18:00', paper: '紺', people: [id(yui)] })
    expect(last().tags).toContainEqual(['p', yui.pk])
    expect(await twig.look('invitations', { view: 'mine' })).toMatchObject([{ title: '新年会', paper: '紺', guests: [{ name: 'ユイ', answer: '未回答' }] }])
    const [i] = (await twig.look('invitations')) as { id: string }[]
    await run('answer_invitation', { id: i!.id, answer: '参加' })
    expect(last().kind).toBe(31925)
    expect(await twig.look('invitations')).toMatchObject([{ myAnswer: '参加' }])
  })
})

describe('絵文字', () => {
  it('作って、リアクションに登録する。前からあるものは消さない', async () => {
    const p = await acts.plan('make_emoji', { name: 'yatta', text: 'やった', color: '赤' })
    expect(p.image).toContain('data:image/png')
    await p.run()
    expect(w.sent.map((s) => s.event.kind)).toEqual([30030, 10030])
    expect(w.sent[0]!.event.tags).toContainEqual(['emoji', 'yatta', 'https://img.example/a.png'])
    expect(last().tags).toHaveLength(2)
    expect(await twig.usableEmojis()).toEqual(new Map([['kusa', 'https://e.example/k.png'], ['yatta', 'https://img.example/a.png']]))
    await refuse('make_emoji', { name: 'yatta', text: 'あ' })
    await refuse('make_emoji', { name: 'だめ', text: 'あ' })
    await refuse('make_emoji', { name: 'long', text: 'ながすぎるもじ' })
  })
  it('消すのはボタンだけ', async () => {
    const p = await acts.plan('change_emoji', { remove: 'kusa' })
    expect(p.danger).toBe(true)
    await p.run()
    expect(last().tags.some((t) => t[0] === 'emoji')).toBe(false)
  })
})

describe('リレー', () => {
  it('足すのも外すのもボタンだけ。書くリレーは最後の1つを外せない', async () => {
    const p = await acts.plan('change_relay', { relay: 'new.example', use: '読み書き' })
    expect(p.danger).toBe(true)
    await p.run()
    expect(last().tags).toContainEqual(['alt', 'x'])
    expect(w.sent.at(-1)!.relays.some((r) => r.includes('new.example'))).toBe(true)
    await run('change_relay', { relay: 'new.example', use: '読み書き', on: false })
    await refuse('change_relay', { relay: 'write.example', use: '読み書き', on: false })
    await refuse('change_relay', { relay: 'down.example', use: '読む' })
  })

  it('足すリレーへは、決めるまでつながない。「?」の付いたアドレスは足さない', async () => {
    const p = await acts.plan('change_relay', { relay: 'new.example/room', use: '検索' })
    expect(p.body).toContain('new.example/room')
    expect(w.tried).toEqual([])
    await p.run()
    expect(w.tried).toEqual(['wss://new.example/room'])
    const down = await acts.plan('change_relay', { relay: 'down.example', use: '読む' })
    const before = w.sent.length
    await expect(down.run()).rejects.toThrow(Refused)
    expect(w.sent).toHaveLength(before)
    await expect(acts.plan('change_relay', { relay: 'new.example/?a=b', use: '読む' })).rejects.toThrow(Refused)
    expect(w.tried).toHaveLength(2)
  })
})

describe('アルバム', () => {
  it('作って招く。招かれた人は参加できる', async () => {
    const plan = await acts.plan('change_album', { name: '京都', people: [id(yui)] })
    expect(plan.head).toBe('共有アルバムを作る。')
    await plan.run()
    expect(w.sent.map((s) => s.event.kind)).toEqual([30006])
    expect(w.sent[0]!.event.tags).toContainEqual(['p', yui.pk])
    expect(await twig.look('photos')).toMatchObject({ sharedAlbums: [{ id: 'a1', name: '京都', mine: true, people: [{ name: 'ユイ' }] }] })
    await run('change_album', { id: 'a1', name: '京都の旅' })
    expect(await twig.look('photos')).toMatchObject({ sharedAlbums: [{ name: '京都の旅', people: [{ name: 'ユイ' }] }] })

    const theirs = world(yui, w.sent.map((s) => s.event))
    const t = new Twig(yui.pk, theirs.io)
    expect(await t.look('photos')).toMatchObject({ invites: [{ id: 'v1', album: '京都の旅' }], sharedAlbums: [] })
    await (await new Acts(t, paint, put).plan('join_album', { id: 'v1' })).run()
    expect(await t.look('photos')).toMatchObject({ sharedAlbums: [{ name: '京都の旅', mine: false }], invites: [] })
  })
  it('招待状のアルバムも見える。名前と人は、招待状で変える', async () => {
    await w.io.publish([], me.event(31923, '', [['d', 'bbq'], ['title', 'BBQ'], ['start', String(NOW + 86_400)], ['L', 'xyz.atwig.invitation'], ['l', 'album', 'xyz.atwig.invitation']]))
    w.sent.length = 0
    expect(await twig.look('photos')).toMatchObject({ sharedAlbums: [{ id: 'a1', name: 'BBQ', mine: true }] })
    await refuse('change_album', { id: 'a1', name: '花見' })
    expect(w.sent).toEqual([])
  })
})
