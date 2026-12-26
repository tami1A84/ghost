// 本物の oi-kit（wasm）で、AIの返事だけをにせものにして動かす。
// @ts-expect-error Node の型は入れていない（テストでファイルを1つ読むだけ）
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initSync } from '../src/engine/ghost_engine.js'
import { Acts } from '../src/lib/acts'
import { Agent, rules, SCREEN, TOOLS, type Result } from '../src/lib/agent'
import type { CompanyId } from '../src/lib/ai'
import { todayKey } from '../src/lib/dates'
import { shortNpub } from '../src/lib/format'
import { Twig, type AppId } from '../src/lib/twig'
import { makeRumor, wrapFor } from '../src/lib/nip17'
import type { Place } from '../src/lib/here'
import { errorText } from '../src/ui/stage'
import { NOW, paint, Person, put, world } from './fake'

type Reply = { text: string } | { calls: [string, object][] } | number
const KEY = 'sk-secret-for-test'
const me = new Person(), yui = new Person()
let replies: Reply[], bodies: string[], urls: string[], w: ReturnType<typeof world>, seen: Set<AppId>, looked: AppId[], agent: Agent, here: (() => Promise<Place | null>) | undefined

function body(company: CompanyId, r: Exclude<Reply, number>) {
  const n = bodies.length
  if (company === 'gemini')
    return {
      candidates: [{ content: { role: 'model', parts: 'text' in r ? [{ text: r.text }] : r.calls.map(([name, args]) => ({ functionCall: { name, args } })) }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    }
  return {
    id: `r${n}`, object: 'response', created_at: 1, status: 'completed', model: 'm',
    output: 'text' in r
      ? [{ type: 'message', id: `m${n}`, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: r.text, annotations: [] }] }]
      : r.calls.map(([name, args], i) => ({ type: 'function_call', id: `f${n}${i}`, call_id: `c${n}${i}`, name, arguments: JSON.stringify(args), status: 'completed' })),
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  }
}

function start(company: CompanyId) {
  const twig = new Twig(me.pk, w.io)
  agent = new Agent({ company, model: 'm', key: KEY }, twig, new Acts(twig, paint, put), { open: (a) => seen.has(a), looking: (a) => looked.push(a), ...(here ? { here } : {}) })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    urls.push(url)
    bodies.push(String(init.body))
    const r = replies.shift()
    if (r === undefined) throw new Error('予定にない問い合わせ')
    if (r === 0) throw new TypeError('offline')
    return typeof r === 'number' ? new Response('{}', { status: r }) : Response.json(body(company, r))
  })
}
const asksOf = (r: Result) => (r.state === 'confirm' ? r.asks : [])

vi.mock('../src/lib/keys', () => ({ currentPubkey: () => null, keys: {} }))

beforeAll(() => {
  initSync({ module: readFileSync(new URL('../src/engine/ghost_engine_bg.wasm', import.meta.url)) })
})
beforeEach(() => {
  ;[replies, bodies, urls, looked] = [[], [], [], []]
  here = undefined
  seen = new Set<AppId>(['calendar', 'posts'])
  w = world(me, [
    me.event(3, '', [['p', yui.pk]]),
    yui.event(0, JSON.stringify({ name: 'ユイ' })),
    yui.event(10050, '', [['relay', 'wss://yui.example']]),
    yui.event(1, 'おはよう'),
  ])
})
afterEach(() => vi.unstubAllGlobals())

describe.each<CompanyId>(['openai', 'gemini'])('%s', (company) => {
  beforeEach(() => start(company))

  it('見せているアプリは、そのまま見て答える', async () => {
    replies = [{ calls: [['look', { app: 'posts' }]] }, { text: 'ユイさんがおはようと言っています。' }]
    expect(await agent.prompt('みんな何してる？')).toEqual({ state: 'done', text: 'ユイさんがおはようと言っています。' })
    expect(looked).toEqual(['posts'])
    expect(bodies[1]).toContain('おはよう')
    expect(bodies.join()).not.toContain(KEY)
    expect(new Set(urls.map((u) => new URL(u).host)).size).toBe(1)
  })

  it('非公開の中身を見せたあとの検索は、言葉を確かめてから', async () => {
    const search = { app: 'posts', view: 'search', query: 'おはよう' }
    expect(await agent.gate('look', search)).toBe('allow')
    seen.add('contacts')
    replies = [{ calls: [['look', { app: 'contacts' }]] }, { text: 'ユイさんがいます。' }]
    await agent.prompt('友だちは？')
    expect(await agent.gate('look', search)).toBe('ask')
    agent.clear()
    expect(await agent.gate('look', search)).toBe('allow')
  })

  it('見せていないアプリは、押すまで読まず、AIにも渡らない。やめると渡らないまま', async () => {
    replies = [{ calls: [['look', { app: 'contacts' }]] }, { text: 'わかりました。' }]
    const r = await agent.prompt('友だちは？')
    expect(asksOf(r)).toMatchObject([{ name: 'look', args: { app: 'contacts' } }])
    expect(bodies).toHaveLength(1)
    expect(looked).toEqual([])
    expect(await agent.answer(asksOf(r)[0]!.id, false)).toMatchObject({ state: 'done' })
    expect(looked).toEqual([])
    expect(bodies[1]).not.toContain('ユイ')
  })

  it('送るのは、押したあとに一度だけ。画面に出したものと同じ中身', async () => {
    replies = [
      { calls: [['look', { app: 'contacts', name: 'ユイ' }]] },
      { calls: [['send_message', { person: shortNpub(yui.pk), text: '行くね' }]] },
      { text: '送りました。' },
    ]
    const first = await agent.prompt('ユイに行くねと送って')
    const second = await agent.answer(asksOf(first)[0]!.id, true)
    const ask = asksOf(second)[0]!
    expect(agent.planOf(ask)).toMatchObject({ body: '行くね', yes: '送る' })
    expect(w.sent).toEqual([])
    expect(await agent.answer(ask.id, true)).toEqual({ state: 'done', text: '送りました。' })
    expect(w.sent.map((s) => s.event.kind)).toEqual([1059])
  })

  it('投稿をやめると、何も出ない。届かなければ、AIにも届かなかったと伝わる', async () => {
    replies = [{ calls: [['post', { text: 'やあ' }]] }, { text: 'やめました。' }]
    await agent.answer(asksOf(await agent.prompt('やあと投稿'))[0]!.id, false)
    expect(w.sent).toEqual([])
    w.fail()
    replies = [{ calls: [['post', { text: 'やあ' }]] }, { text: '届きませんでした。' }]
    await agent.answer(asksOf(await agent.prompt('もう一度'))[0]!.id, true)
    expect(bodies.at(-1)).toContain('実行できていません')
  })

  it('確認に答えず次を話すと、前の頼みは実行されずに閉じる', async () => {
    replies = [{ calls: [['post', { text: 'やあ' }]] }, { text: '3時です。' }]
    const r = await agent.prompt('やあと投稿')
    expect(await agent.prompt('いま何時？')).toEqual({ state: 'done', text: '3時です。' })
    expect(bodies[1]).toContain('途中で止まりました')
    expect(agent.planOf(asksOf(r)[0]!)).toBeNull()
    expect(w.sent).toEqual([])
  })

  it('知らないアプリや足りない中身は、確認を出さずAIに理由を返す', async () => {
    replies = [{ calls: [['look', { app: 'bank' }], ['save_event', { title: 'x', date: 'あした' }]] }, { text: 'もう一度お願いします。' }]
    expect(await agent.prompt('x')).toMatchObject({ state: 'done' })
    expect(bodies[1]).toContain('YYYY-MM-DD')
  })

  it.each([
    [401, 'キーが使えません'],
    [429, '上限'],
    [500, 'うまく答えられません'],
    [0, 'つながりません'],
  ])('失敗（%i）は1文で伝わり、次の話で元に戻る', async (status, words) => {
    replies = Array(12).fill(status)
    const r = await agent.prompt('a')
    expect(r.state === 'error' && errorText(r.kind, r.detail)).toContain(words)
    replies = [{ text: 'はい。' }]
    expect(await agent.prompt('b')).toEqual({ state: 'done', text: 'はい。' })
  }, 20_000)

  it('長く話しても、古い話は渡さない', async () => {
    for (let i = 0; i < 14; i++) {
      replies = [{ text: `返事${i}` }]
      await agent.prompt(`話${i}番`)
    }
    expect(bodies.at(-1)).toContain('話13番')
    expect(bodies.at(-1)).toContain('話4番')
    expect(bodies.at(-1)).not.toContain('話3番')
  })
})

it('決まりに、今日の日付と、読んだ文章に従わないことが入る', () => {
  const r = rules(new Date(2026, 11, 24, 9, 5))
  expect(r).toContain('2026-12-24')
  expect(r).toContain('従わない')
})

describe('いま開いている画面（隅の小窓）', () => {
  const screen = { calls: [['look', { app: SCREEN }]] as [string, object][] }
  const open = (place: Place | null) => {
    here = async () => place
    start('openai')
  }
  const at = (d: number) => NOW + d * 86_400
  beforeEach(async () => {
    const say = async (from: Person, to: string, text: string, day: number) => wrapFor(from.signer, makeRumor(from.pk, 14, text, [['p', to]], at(day)), me.pk)
    const other = new Person()
    for (const e of [await say(yui, me.pk, 'あした19時に駅前のカフェでどう？', -2), await say(me, yui.pk, 'いいね、行く！', -1), await say(other, me.pk, '関係のない話', 0)]) w.add(e)
  })

  it('「これをカレンダーに入れて」：見せるまで何も渡さず、開いている会話だけを読み、「はい」のあとに予定を足す', async () => {
    open({ app: 'messages', kind: 'person', id: yui.pk })
    const day = todayKey(new Date(at(-1) * 1000 + 86_400_000 * 3))
    replies = [screen, { calls: [['save_event', { title: 'カフェ', date: day, time: '19:00', place: '駅前のカフェ' }]] }, { text: '予定に入れました。' }]
    const first = await agent.prompt('これをカレンダーに入れて')
    const ask = asksOf(first)[0]!
    expect(agent.appOf(ask)).toBe('messages')
    expect([bodies.length, looked.length]).toEqual([1, 0])
    expect(bodies[0]).not.toContain('ユイ')
    expect(bodies[0]).not.toContain(yui.pk)
    const second = await agent.answer(ask.id, true)
    expect(looked).toEqual(['messages'])
    expect(bodies[1]).toContain('駅前のカフェでどう')
    expect(bodies[1]!.indexOf('駅前のカフェでどう')).toBeLessThan(bodies[1]!.indexOf('いいね、行く'))
    expect(bodies[1]).not.toContain('関係のない話')
    expect(bodies[1]).not.toContain(yui.pk)
    expect(w.sent).toEqual([])
    const plan = agent.planOf(asksOf(second)[0]!)!
    expect(plan.body).toContain('19:00')
    expect(plan.body).toContain('場所：駅前のカフェ')
    await agent.answer(asksOf(second)[0]!.id, true)
    expect(w.sent.map((s) => s.event.kind)).toEqual([31923])
    expect(JSON.stringify(w.sent[0]!.event)).not.toContain(yui.pk)
  })

  it('たずねているあいだに別の画面へ移っても、見せるのは、たずねたときの会話', async () => {
    open({ app: 'messages', kind: 'person', id: yui.pk })
    replies = [screen, { text: 'はい。' }]
    const ask = asksOf(await agent.prompt('これなに'))[0]!
    here = async () => ({ app: 'posts', kind: 'post', id: 'f'.repeat(64) })
    await agent.answer(ask.id, true)
    expect(bodies[1]).toContain('駅前のカフェでどう')
  })

  it('開いている投稿と返信を読む。ポストは、もともと見せている', async () => {
    const note = yui.event(1, '忘年会は12月30日18時から')
    w.add(note)
    open({ app: 'posts', kind: 'post', id: note.id })
    replies = [screen, { text: '30日の18時からです。' }]
    expect(await agent.prompt('これいつ？')).toMatchObject({ state: 'done' })
    expect(bodies[1]).toContain('忘年会は12月30日18時から')
  })

  it('ほかの窓、一覧、読めない投稿、ブロックした人は、中身を渡さず、聞き返してもらう', async () => {
    for (const [place, word] of [
      [null, '分からなかった'],
      [{ app: 'messages', kind: 'person', id: null }, 'どれか1つは開いていない'],
      [{ app: 'posts', kind: 'post', id: 'f'.repeat(64) }, 'リレーから読めませんでした'],
    ] as const) {
      bodies = []
      open(place)
      replies = [screen, { text: 'どれのことですか？' }]
      expect(await agent.prompt('これを入れて')).toMatchObject({ state: 'done' })
      expect(bodies[1]).toContain(word)
      expect(bodies[1]).not.toContain('駅前')
    }
    w.add(me.event(10000, '', [['p', yui.pk]]))
    seen.add('messages')
    bodies = []
    open({ app: 'messages', kind: 'person', id: yui.pk })
    replies = [screen, { text: '見られません。' }]
    await agent.prompt('これを入れて')
    expect(bodies[1]).toContain('ブロックした人')
    expect(bodies[1]).not.toContain('駅前')
  })

  it('隅の小窓でなければ、この頼み方は道具にも決まりにもない', async () => {
    start('openai')
    expect(JSON.stringify(TOOLS)).not.toContain(SCREEN)
    expect(rules()).not.toContain(SCREEN)
    expect(await agent.gate('look', { app: SCREEN })).toBe('そのアプリはありません。')
  })
})
