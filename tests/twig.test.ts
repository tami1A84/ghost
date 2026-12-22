import { bytesToHex } from 'nostr-tools/utils'
import * as nip44 from 'nostr-tools/nip44'
import { beforeEach, describe, expect, it } from 'vitest'
import { addDays, todayKey } from '../src/lib/dates'
import { shortNpub } from '../src/lib/format'
import { makeRumor, unwrap, wrapFor } from '../src/lib/nip17'
import { Refused, Twig } from '../src/lib/twig'
import { NOW, Person, world } from './fake'

const me = new Person(), yui = new Person(), stranger = new Person()
const album = new Person()
const start = NOW + 86_400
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
    me.event(30078, await me.signer.nip44Encrypt(me.pk, JSON.stringify({ sk: bytesToHex(album.sk), owner: yui.pk })), [['d', 'photo.atwig.xyz:key:1']]),
    yui.event(30078, nip44.encrypt(JSON.stringify({ name: '京都' }), nip44.getConversationKey(album.sk, album.pk)), [['d', `photo.atwig.xyz:album:${album.pk}`]]),
    yui.event(30078, 'x', [['d', `photo.atwig.xyz:shared:${album.pk}:1`], ['p', album.pk]]),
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
    expect(await twig.look('posts')).toMatchObject([{ from: 'ユイ', text: 'おはよう' }])
  })
  it('予定は日ごと。変な日付は今日からの2週間にする', async () => {
    const r = (await twig.look('calendar', { from: '2026-99-99' })) as { from: string; days: { events: { title: string }[] }[] }
    expect(r.from).toBe(todayKey())
    expect(r.days.flatMap((d) => d.events.map((e) => e.title))).toContain('旅行')
  })
  it('招待状、写真、絵文字、リレー', async () => {
    expect(await twig.look('invitations')).toMatchObject([{ id: 'i1', title: '忘年会', from: expect.any(String), myAnswer: '未回答' }])
    expect(await twig.look('photos')).toMatchObject({ library: 1, sharedAlbums: [{ name: '京都', count: 1 }] })
    expect(await twig.look('emoji')).toEqual([{ set: 'わたしの', names: ['kusa'] }])
    const relays = (await twig.look('relays')) as { relay: string; state: string }[]
    expect(relays.find((r) => r.relay.includes('down'))?.state).toBe('つながらない')
  })
  it('見るだけでは何も送らない', async () => {
    for (const app of ['contacts', 'messages', 'posts', 'calendar', 'invitations', 'photos', 'emoji', 'relays'] as const) await twig.look(app)
    expect(w.sent).toEqual([])
  })
})

describe('する', () => {
  it('メッセージは、見た人にだけ、相手の受信用リレーへ暗号で送る', async () => {
    expect(() => twig.plan('send_message', { person: shortNpub(yui.pk), text: 'うん' })).toThrow(Refused)
    await twig.look('contacts')
    const plan = twig.plan('send_message', { person: shortNpub(yui.pk), text: '7時に行くね' })
    expect(plan).toMatchObject({ body: '7時に行くね', yes: '送る' })
    expect(plan.head).toContain('ユイさんへ')
    expect(w.sent).toEqual([])
    await plan.run()
    const toYui = w.sent.find((s) => s.relays.includes('wss://yui-inbox.example'))!
    expect(toYui.event.kind).toBe(1059)
    expect(JSON.stringify(toYui.event)).not.toContain('7時に行くね')
    const opened = await unwrap(yui.signer, toYui.event, yui.pk)
    expect(opened && opened !== 'blocked' && opened.rumor.content).toBe('7時に行くね')
  })
  it('受信用リレーのない相手には送らず、理由を返す', async () => {
    await twig.look('messages')
    await expect(twig.plan('send_message', { person: shortNpub(stranger.pk), text: 'x' }).run()).rejects.toThrow(Refused)
    expect(w.sent).toEqual([])
  })
  it('投稿と予定は、自分の書くリレーへ', async () => {
    await twig.plan('post', { text: 'いい天気' }).run()
    const p = twig.plan('add_event', { title: '歯医者', date: addDays(todayKey(), 3), time: '9:30' })
    expect(p.head).toContain('公開')
    await p.run()
    expect(w.sent.map((s) => s.event.kind)).toEqual([1, 31923])
    expect(w.sent[0]!.relays).toEqual(['wss://write.example', 'wss://yabu.me'])
    expect(() => twig.plan('add_event', { title: '', date: 'あした' })).toThrow(Refused)
  })
  it('招待状に返事する', async () => {
    await twig.look('invitations')
    expect(() => twig.plan('answer_invitation', { invitation: 'i9', answer: '参加' })).toThrow(Refused)
    await twig.plan('answer_invitation', { invitation: 'i1', answer: '参加' }).run()
    expect(w.sent[0]!.event.kind).toBe(31925)
    expect(await twig.look('invitations')).toMatchObject([{ myAnswer: '参加' }])
  })
  it('どのリレーにも届かなければ、失敗にする', async () => {
    w.fail()
    await expect(twig.plan('post', { text: 'x' }).run()).rejects.toThrow()
  })
})
