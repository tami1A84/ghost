import { beforeEach, describe, expect, it } from 'vitest'
import { addDays, todayKey } from '../src/lib/dates'
import { shortNpub } from '../src/lib/format'
import { makeRumor, wrapFor } from '../src/lib/nip17'
import { Twig } from '../src/lib/twig'
import { NOW, Person, world } from './fake'

const me = new Person(), yui = new Person(), stranger = new Person()
const start = NOW + 86_400
const photo = (n: string) => [['url', `https://s.example/${n.repeat(64)}.jpg`], ['m', 'image/jpeg'], ['x', n.repeat(64)]]
let w: ReturnType<typeof world>, twig: Twig

beforeEach(async () => {
  const say = async (from: Person, text: string) =>
    wrapFor(from.signer, makeRumor(from.pk, 14, text, [['p', me.pk]], NOW - 60), me.pk)
  w = world(me, [
    me.event(3, '', [['p', yui.pk]]),
    me.event(10002, '', [['r', 'wss://write.example'], ['r', 'wss://down.example', 'read']]),
    me.event(10050, '', [['relay', 'wss://inbox.example']]),
    yui.event(0, JSON.stringify({ name: 'yui', display_name: 'ユイ' })),
    yui.event(10050, '', [['relay', 'wss://yui-inbox.example']]),
    yui.event(1, 'おはよう'),
    stranger.event(1, '知らない人の投稿'),
    await say(yui, '土曜は7時でいい？'),
    await say(stranger, 'こんにちは'),
    yui.event(31923, '', [['d', 'party'], ['title', '忘年会'], ['start', String(start)], ['p', me.pk]]),
    me.event(31922, '', [['d', 'trip'], ['title', '旅行'], ['start', addDays(todayKey(), 1)]]),
    me.event(30030, '', [['d', 'mine'], ['title', 'わたしの'], ['emoji', 'kusa', 'https://e.example/k.png']]),
    me.event(30078, 'x', [['d', 'photo.atwig.xyz:lib:1']]),
    me.event(1063, '', photo('a')),
    yui.event(30006, '', [['d', 'kyoto'], ['title', '京都'], ['L', 'xyz.atwig.photo'], ['l', 'album', 'xyz.atwig.photo'], ['p', me.pk]]),
    me.event(30078, '', [['d', `photo.atwig.xyz:join:${yui.pk}:kyoto`], ['a', `30006:${yui.pk}:kyoto`]]),
    yui.event(1063, '', [...photo('b'), ['a', `30006:${yui.pk}:kyoto`]]),
    stranger.event(1063, '', [...photo('c'), ['a', `30006:${yui.pk}:kyoto`]]),
  ])
  twig = new Twig(me.pk, w.io)
})

describe('見る', () => {
  it('連絡先は名前と短いIDだけ。敬称を付けても探せる', async () => {
    expect(await twig.look('contacts', { name: 'ユイさん' })).toEqual({ total: 1, people: [{ name: 'ユイ', id: shortNpub(yui.pk) }] })
    expect(await twig.look('contacts', { name: 'だれか' })).toEqual({ total: 0, people: [] })
  })
  it('メッセージを開き、連絡先にいない人は分かるようにする', async () => {
    const list = (await twig.look('messages')) as { from: string; text: string; note?: string }[]
    expect(list.find((m) => m.text === '土曜は7時でいい？')).toMatchObject({ from: 'ユイ' })
    expect(list.find((m) => m.text === 'こんにちは')?.note).toBe('連絡先にいない人')
  })
  it('ポストはフォローしている人だけ', async () => {
    expect(await twig.look('posts')).toMatchObject([{ id: 'p1', from: { name: 'ユイ' }, text: 'おはよう' }])
  })
  it('予定は日ごと。変な日付は今日からの2週間にする', async () => {
    const r = (await twig.look('calendar', { from: '2026-99-99' })) as { from: string; days: { events: { title: string }[] }[] }
    expect(r.from).toBe(todayKey())
    expect(r.days.flatMap((d) => d.events.map((e) => e.title))).toContain('旅行')
  })
  it('招待状、写真、絵文字、リレー', async () => {
    expect(await twig.look('invitations')).toMatchObject([{ id: 'e1', title: '忘年会', from: { name: 'ユイ' }, myAnswer: '未回答' }])
    expect(await twig.look('photos')).toMatchObject({ library: 2, sharedAlbums: [{ name: '京都', count: 1, mine: false }], invites: [] })
    expect(await twig.look('emoji')).toEqual([{ set: 'わたしの', inReactions: false, names: ['kusa'] }])
    const relays = (await twig.look('relays')) as { relay: string; state: string }[]
    expect(relays.find((r) => r.relay.includes('down'))?.state).toBe('つながらない')
  })
  it('ブロックした人の、投稿・メッセージ・招待状は渡さない。ブロックした人の一覧は、たずねたときだけ', async () => {
    await w.io.publish([], me.event(10000, await me.signer.nip44Encrypt(me.pk, JSON.stringify([['p', yui.pk]]))))
    w.sent.length = 0
    expect(await twig.look('posts')).toEqual([])
    expect(await twig.look('invitations')).toEqual([])
    expect(await twig.look('contacts')).toEqual({ total: 0, people: [] })
    expect(((await twig.look('messages')) as { text: string }[]).map((m) => m.text)).toEqual(['こんにちは'])
    expect(await twig.look('contacts', { view: 'blocked' })).toEqual({ total: 1, people: [{ name: 'ユイ', id: shortNpub(yui.pk) }] })
    expect(w.sent).toEqual([])
  })
  it('鍵が開いていないあいだは、ブロックの一覧のために開かない', async () => {
    w.cool()
    await w.io.publish([], me.event(10000, await me.signer.nip44Encrypt(me.pk, JSON.stringify([['p', yui.pk]]))))
    expect(await twig.look('contacts', { view: 'blocked' })).toMatchObject({ total: 0, note: '新しい一覧をまだ開けていないので、足りない人がいるかもしれない' })
  })
  it('検索は、登録した検索リレーだけに聞き、言葉のない投稿は渡さない', async () => {
    const asked: { relays: string[]; search?: string }[] = []
    const ask = w.io.ask
    w.io.ask = async (relays, f) => (asked.push({ relays, search: f.search }), ask(relays, f))
    expect(await twig.look('posts', { view: 'search', query: 'おはよう' })).toMatchObject({ posts: [], note: expect.stringContaining('登録されていない') })
    expect(asked).toEqual([])
    await w.io.publish([], me.event(10007, '', [['relay', 'wss://search.example']]))
    w.sent.length = 0
    expect(await twig.look('posts', { view: 'search', query: ' おはよう\n' })).toMatchObject({ query: 'おはよう', posts: [{ text: 'おはよう', from: { name: 'ユイ' } }] })
    expect(asked).toEqual([{ relays: ['wss://search.example'], search: 'おはよう' }])
    expect(w.sent).toEqual([])
  })
  it('見るだけでは何も送らない', async () => {
    for (const app of ['contacts', 'messages', 'posts', 'calendar', 'invitations', 'photos', 'emoji', 'relays'] as const) await twig.look(app)
    expect(w.sent).toEqual([])
  })
})
