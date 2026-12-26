// @vitest-environment happy-dom
// GPT-Live と話しながらの確認。GPT-Live の言うこと・聞いたことで、送る・消すが進まないことを確かめる。
import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  results: [] as unknown[], prompts: [] as string[], answers: [] as [string, boolean][], spoken: [] as string[], log: [] as string[],
  heard: null as string | null, ears: 0, company: 'openai', fail: null as unknown, plan: {} as object, stops: 0, say: 'end', recites: [] as string[], read: [] as string[], streams: [] as unknown[],
  held: [] as string[], opens: 0, opened: null as Promise<void> | null,
}))
type Hooks = import('../src/lib/live').LiveHooks
let live: { paused: boolean; hooks: Hooks; alive: boolean; held: boolean; told: [string | null, string][]; stream: object; ends: number; keepEarly: boolean }
vi.mock('../src/lib/keys', () => ({
  keys: {}, sign: async () => ({}), signOut: () => {}, currentPubkey: () => ME, backupCurrent: () => null,
  hold: () => fake.held.push('開けておく'), letGo: () => fake.held.push('捨てる'), unguarded: () => fake.held.push('いつもどおり'), isHeld: () => false, watchHeld: () => {},
}))
vi.mock('../src/lib/relays', () => ({ AGGREGATORS: ['wss://a.example'], pool: { ensureRelay: async () => {} }, query: async () => [], publish: async () => [] }))
vi.mock('../src/lib/picture', () => ({ painter: {}, put: async () => '' }))
vi.mock('../src/lib/unlock', () => ({ isWarm: () => true, unlock: async () => {}, selfEncrypt: async (t: string) => t, selfDecrypt: async (t: string) => t }))
vi.mock('../src/lib/read', () => ({
  hush: () => {},
  speak: async (_: unknown, t: string) => (fake.spoken.push(t), fake.read.push(t), fake.log.push(`別の声で読む held=${live?.held}`), fake.say),
}))
vi.mock('../src/lib/voice', () => ({
  wakeAudio: () => {},
  listen: async (_: unknown, open: unknown) => {
    fake.ears++
    fake.streams.push(open)
    fake.log.push(`聞く held=${live?.held}`)
    return { done: Promise.resolve(fake.heard === null ? null : new Blob(['x'])), stop: () => {}, cancel: () => {} }
  },
}))
vi.mock('../src/lib/live', () => {
  class MicError extends Error {}
  return {
    MicError,
    Live: class {
      alive = false
      held = false
      paused = false
      quiet() {}
      async recite(t: string, start: () => void) {
        const r = fake.recites.shift() ?? 'end'
        if (r !== 'none') start()
        fake.spoken.push(t)
        fake.log.push(`会話の声で読む held=${this.held}`)
        return r
      }
      told: [string | null, string][] = []
      stream = {}
      ends = 0
      constructor(_: unknown, readonly hooks: Hooks, readonly keepEarly = false) {
        live = this
      }
      async start() {
        if (fake.fail === 'mic') throw new MicError()
        if (fake.fail) throw fake.fail
        this.alive = true
      }
      async hold() {
        if (this.alive) this.held = true
      }
      async release() {
        this.held = false
      }
      tell(id: string | null, t: string) {
        fake.log.push(`話してもらう held=${this.held}`)
        this.told.push([id, t])
      }
      end() {
        this.ends++
        this.alive = false
      }
    },
  }
})
vi.mock('../src/lib/here', () => ({ Here: class { open = () => {}; rest = () => {}; close = () => {}; find = async () => null } }))
vi.mock('../src/lib/ai', async (orig) => ({
  ...(await orig<typeof import('../src/lib/ai')>()),
  hasAccess: () => true, openAccess: async () => (fake.opens++, await fake.opened, { company: fake.company, model: 'm', key: 'sk-x' }), transcribe: async () => fake.heard,
}))
vi.mock('../src/lib/agent', () => ({
  Agent: class {
    stop() {
      fake.stops++
    }
    clear() {}
    appOf = (a: { name: string; args: { app?: string } }) => (a.name === 'look' ? a.args.app : null)
    planOf = (a: { name: string }) => (a.name === 'post' ? { head: 'ポストに投稿。', body: 'やあ', yes: '投稿', ask: '投稿しますか？', ...fake.plan } : null)
    prompt = async (t: string) => (fake.prompts.push(t), await fake.results.shift())
    answer = async (id: string, yes: boolean) => (fake.answers.push([id, yes]), await fake.results.shift())
  },
}))
import { AiError } from '../src/lib/ai'
import { stage } from '../src/ui/stage'

const ME = 'a'.repeat(64)
const $ = (s: string) => document.querySelector<HTMLElement>(s)!
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const tap = async (el: HTMLElement) => (el.click(), await wait())
const choice = (t: string) => [...document.querySelectorAll<HTMLElement>('.pick button')].find((b) => b.textContent === t)!
const post = () => ({ state: 'confirm', asks: [{ id: 'p', name: 'post', args: {} }] })
const done = (text: string) => ({ state: 'done', text })

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>'
  localStorage.clear()
  Object.assign(fake, { results: [], prompts: [], answers: [], spoken: [], log: [], heard: null, ears: 0, company: 'openai', fail: null, plan: {}, stops: 0, say: 'end', recites: [], read: [], streams: [] })
  live = undefined as never
  stage(ME, () => {})
})

it('押すと会話が始まり、任されたことの結果を話してもらう。もう一度押すと終わる', async () => {
  await tap($('.press'))
  expect(live.alive).toBe(true)
  expect(fake.ears).toBe(0)
  live.hooks.heard('あしたの')
  live.hooks.heard('予定は？')
  expect($('.sub-you').textContent).toBe('あしたの予定は？')
  fake.results = [done('10時に歯医者です。')]
  live.hooks.asked('d1', 'あしたの予定は？')
  await wait()
  expect(fake.prompts).toEqual(['あしたの予定は？'])
  expect(live.told).toEqual([['d1', '10時に歯医者です。']])
  expect(fake.spoken).toEqual([])
  live.hooks.said('10時に<b>')
  expect($('.sub-ai').textContent).toBe('10時に<b>')
  await tap($('.press'))
  expect([live.ends, live.alive]).toEqual([1, false])
})
it('確認は、GPT-Live を黙らせてから、画面の中身をアプリが読み、アプリが「はい」を聞く', async () => {
  await tap($('.press'))
  fake.heard = 'はい。'
  fake.results = [post(), done('投稿しました。')]
  live.hooks.asked('d1', 'やあと投稿')
  await wait()
  expect($('.pick .body').textContent).toBe('やあ')
  expect(fake.spoken).toEqual(['ポストに投稿。やあ。投稿しますか？'])
  await wait(350)
  expect(fake.answers).toEqual([['p', true]])
  expect(fake.log).toEqual(['会話の声で読む held=true', '聞く held=true', '話してもらう held=false'])
  // 同じマイクから録る
  expect(fake.streams).toEqual([live.stream])
  expect(live.told).toEqual([['d1', '投稿しました。']])
  expect($('.pick').textContent).toBe('投稿しました。')
})
it('GPT-Live が「はい」と言っても、GPT-Live 越しに「はい」と聞こえても、任されても、進まない', async () => {
  await tap($('.press'))
  fake.results = [post(), post()]
  live.hooks.asked('d1', 'やあと投稿')
  await wait(350)
  live.hooks.said('はい')
  live.hooks.heard('はい')
  await wait()
  expect(fake.answers).toEqual([])
  // 「はい」が新しい頼みとして任されても、もう一度たずねるだけ
  live.hooks.asked('d2', 'はい')
  await wait(350)
  expect(fake.prompts).toEqual(['やあと投稿', 'はい'])
  expect(fake.answers).toEqual([])
  expect(choice('投稿')).toBeTruthy()
})
it('会話の声でそのまま読めなければ、読み上げのモデルが読み直し、それが読めたときだけ「はい」を聞く', async () => {
  for (const [first, say, read, yes] of [
    ['off', 'end', '読み直します。ポストに投稿。やあ。投稿しますか？', true],
    ['cap', 'off', '読み直します。ポストに投稿。やあ。投稿しますか？', false],
    ['none', 'end', 'ポストに投稿。やあ。投稿しますか？', true],
    ['none', 'none', 'ポストに投稿。やあ。投稿しますか？', false],
  ] as const) {
    Object.assign(fake, { recites: [first], say, read: [], ears: 0, answers: [], heard: 'はい', results: [post(), done('投稿しました。')] })
    document.body.innerHTML = '<div id="app"></div>'
    stage(ME, () => {})
    await tap($('.press'))
    live.hooks.asked('d1', 'やあと投稿')
    await wait(say === 'none' ? 1_800 : 350)
    expect(fake.read).toEqual([read])
    expect([first, say, fake.ears]).toEqual([first, say, yes ? 1 : 0])
    expect(fake.answers).toEqual(yes ? [['p', true]] : [])
  }
}, 15_000)
it('2回読み違えたら、その会話では、はじめから読み上げのモデルが読む', async () => {
  await tap($('.press'))
  Object.assign(fake, { recites: ['off', 'off'], heard: 'やめて' })
  for (const id of ['d1', 'd2', 'd3']) {
    fake.results = [post(), done('やめました。')]
    live.hooks.asked(id, 'やあと投稿')
    await wait(350)
  }
  expect(fake.read.map((t) => t.startsWith('読み直します。'))).toEqual([true, true, false])
})
it('待ち受けに入っていたら、結果は読み上げのモデルが話す', async () => {
  await tap($('.press'))
  live.paused = true
  fake.results = [done('10時に歯医者です。')]
  live.hooks.asked('d1', '予定は？')
  await wait()
  expect(live.told).toEqual([])
  expect(fake.read).toEqual(['10時に歯医者です。'])
})
it('消すことは、声では進まず、ボタンだけ', async () => {
  await tap($('.press'))
  Object.assign(fake, { heard: 'はい', plan: { danger: true }, results: [post(), done('消しました。')] })
  live.hooks.asked('d1', '消して')
  await wait(350)
  expect(fake.ears).toBe(0)
  await tap($('.press'))
  expect(fake.ears).toBe(1)
  expect(fake.answers).toEqual([])
  expect(live.ends).toBe(0)
  await tap(choice('投稿'))
  expect(fake.answers).toEqual([['p', true]])
  expect(live.told).toEqual([['d1', '消しました。']])
})
it('確認を声で直すと、直した言葉でたずね直す', async () => {
  await tap($('.press'))
  Object.assign(fake, { heard: 'はい、でもこんばんはに直して', results: [post(), done('わかりました。')] })
  live.hooks.asked('d1', 'やあと投稿')
  await wait(350)
  expect(fake.prompts).toEqual(['やあと投稿', 'はい、でもこんばんはに直して'])
  expect(fake.answers).toEqual([])
})
it('考えている途中に次が来たら、前をやめる。前の結果は使わない', async () => {
  await tap($('.press'))
  let first!: (v: unknown) => void
  fake.results = [new Promise((r) => (first = r)), done('明後日は空いています。')]
  live.hooks.asked('d1', '明日の予定は？')
  await wait()
  // GPT-Live が話しているあいだも、働いていることを忘れない
  live.hooks.said('見てみます')
  live.hooks.asked('d2', 'やっぱり明後日')
  expect(fake.stops).toBe(1)
  first(done('明日は歯医者です。'))
  await wait()
  expect(live.told).toEqual([['d2', '明後日は空いています。']])
})
it('実行しているあいだに次が来ても、実行は止めない。終わってから考える', async () => {
  await tap($('.press'))
  let sent!: (v: unknown) => void
  fake.results = [post(), new Promise((r) => (sent = r)), done('予定はありません。')]
  live.hooks.asked('d1', 'やあと投稿')
  await wait()
  await tap(choice('投稿'))
  live.hooks.asked('d2', '予定は？')
  expect(fake.stops).toBe(0)
  sent(done('投稿しました。'))
  await wait()
  expect(live.told).toEqual([['d1', '投稿しました。'], ['d2', '予定はありません。']])
})
it('会話が切れても、出ている確認はボタンで決められ、結果はアプリが読む', async () => {
  await tap($('.press'))
  fake.results = [post(), done('投稿しました。')]
  live.hooks.asked('d1', 'やあと投稿')
  await wait(350)
  live.alive = false
  live.hooks.ended('quiet')
  await tap(choice('投稿'))
  expect(fake.answers).toEqual([['p', true]])
  expect(fake.spoken.at(-1)).toBe('投稿しました。')
})
it('画面から離れたら、会話を終える', async () => {
  await tap($('.press'))
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  expect(live.ends).toBe(1)
})
it('GPT-Live につながらなければ、そう出して、1回ずつ聞く。キーに付いていなければ、次からは試さない', async () => {
  for (const [status, again] of [[0, true], [403, false]] as const) {
    fake.fail = new AiError(status)
    fake.ears = 0
    document.body.innerHTML = '<div id="app"></div>'
    stage(ME, () => {})
    await tap($('.press'))
    expect(fake.ears).toBe(1)
    live = undefined as never
    await tap($('.press'))
    expect(!!live).toBe(again)
  }
  fake.fail = new AiError(401)
  document.body.innerHTML = '<div id="app"></div>'
  stage(ME, () => {})
  await tap($('.press'))
  expect($('.pick').textContent).toContain('キーが使えません')
})
it('Gemini のキーでは、いままでどおり1回ずつ聞く', async () => {
  fake.company = 'gemini'
  await tap($('.press'))
  expect(live).toBeUndefined()
  expect(fake.ears).toBe(1)
})

it('確認のあいだ、広いウインドウの字幕は結びの一言だけ。全文の読み上げと、ほかの幅の字幕は変えない', async () => {
  await tap($('.press'))
  live.hooks.said('はい。')
  fake.results = [post()]
  live.hooks.asked('d1', 'やあと投稿')
  await wait()
  expect(fake.spoken).toEqual(['ポストに投稿。やあ。投稿しますか？'])
  expect($('.sub-ai .full').textContent).toBe('ポストに投稿。やあ。投稿しますか？')
  expect($('.sub-ai .brief').textContent).toBe('投稿しますか？')
  expect($('.pick .body').textContent).toBe('やあ')
  // 確認のあとの GPT-Live の話は、読んだ文に続けて足さない
  fake.results = [done('投稿しました。')]
  await tap([...document.querySelectorAll<HTMLElement>('.pick button')].find((b) => b.textContent === '投稿')!)
  await wait()
  live.hooks.said('投稿')
  live.hooks.said('しました。')
  expect($('.sub-ai .full').textContent).toBe('投稿しました。')
  expect($('.sub-ai .brief').textContent).toBe('')
})

// ── 隅の小窓（src/lib/corner.ts） ──
const signal = async (shiftKey = false, more: { altKey?: boolean; ctrlKey?: boolean } = {}) => {
  const e = new KeyboardEvent('keydown', { code: 'Pause', key: 'Pause', shiftKey, ...more, bubbles: true, cancelable: true })
  Object.defineProperty(e, 'isTrusted', { value: true })
  document.dispatchEvent(e)
  await wait()
}
const corner = async (run: () => Promise<void>) => {
  history.replaceState({}, '', '/corner')
  document.body.innerHTML = '<div id="app"></div>'
  const added = vi.spyOn(document, 'addEventListener')
  stage(ME, () => {})
  const listeners = added.mock.calls.map(([type, fn]) => [type, fn] as const)
  added.mockRestore()
  try {
    await run()
  } finally {
    // 前の舞台が、次のテストの合図に応えないように
    for (const [type, fn] of listeners) document.removeEventListener(type, fn as EventListener)
    history.replaceState({}, '', '/')
  }
}
it('隅の小窓：呼ぶと会話が始まり、様子を題で知らせ、終えると止まる', () =>
  corner(async () => {
    expect(document.title).toBe('ゴースト・待機')
    await signal()
    expect([live.alive, document.title]).toEqual([true, 'ゴースト・聞いています'])
    // 話しているときにもう一度呼ばれても、切らない
    await signal()
    expect(live.alive).toBe(true)
    live.hooks.said('やあ')
    expect(document.title).toBe('ゴースト・話しています')
    await signal(true)
    expect([live.alive, document.title]).toEqual([false, 'ゴースト・待機'])
  }))
it('隅の小窓：つながる前でも話してよいと知らせ、つながる前に届いたことばを消さない', () =>
  corner(async () => {
    await signal()
    expect(live.keepEarly).toBe(true)
    live.hooks.ready!()
    expect([document.title, document.querySelector('.sub-ai .full')!.textContent]).toEqual(['ゴースト・聞いています', 'はい、なんでしょう。'])
    live.hooks.heard('あしたの')
    live.hooks.heard('予定は？')
    expect(document.querySelector('.sub-you')!.textContent).toBe('あしたの予定は？')
    // GPT-Live の返事は、続けて足さずに置き換える
    live.hooks.said('10時です。')
    expect(document.querySelector('.sub-ai .full')!.textContent).toBe('10時です。')
    await signal(true)
  }))
it('隅の小窓：確認のあいだに終えると、送らずにやめる。次に呼んでも、前の確認は残らない', () =>
  corner(async () => {
    await signal()
    fake.results = [post()]
    live.hooks.asked('d1', 'やあと投稿')
    await wait()
    expect(document.title).toBe('ゴースト・確認')
    await signal(true)
    await wait(350)
    expect([fake.answers, document.title]).toEqual([[], 'ゴースト・待機'])
    expect(document.querySelector('.pick .choices')).toBeNull()
    await signal()
    expect([live.alive, document.title]).toEqual([true, 'ゴースト・聞いています'])
  }))
it('隅の小窓：鍵の確認の途中で終えても、済んだ確認はむだにしない。次に呼んだときは、もう求めない', () =>
  corner(async () => {
    fake.opens = 0
    let done = () => {}
    fake.opened = new Promise((r) => (done = r))
    try {
      await signal()
      await signal(true)
      const before = live
      done()
      await wait()
      // 終えたあとなので、会話は始めない
      expect([live === before, document.title]).toEqual([true, 'ゴースト・待機'])
      await signal()
      expect([live.alive, fake.opens]).toEqual([true, 1])
    } finally {
      fake.opened = null
    }
  }))
it('隅の小窓：鍵を開けておくのは、ロックを見張っている印が付いて呼ばれたときだけ。ロックすると、終えて捨てる', () =>
  corner(async () => {
    fake.held = []
    await signal()
    await signal(true)
    expect(fake.held).toEqual(['いつもどおり'])
    fake.held = []
    await signal(false, { ctrlKey: true, altKey: true })
    expect([fake.held, live.alive]).toEqual([['捨てる', '開けておく'], true])
    fake.held = []
    await signal(true, { altKey: true })
    expect([fake.held, live.alive, document.title]).toEqual([['捨てる'], false, 'ゴースト・待機'])
    fake.held = []
    await signal(false, { ctrlKey: true })
    expect([fake.held, live.alive]).toEqual([['開けておく'], true])
  }))
it('隅の小窓でないときは、合図のキーに応えず、題も変えない', async () => {
  document.title = 'ゴースト'
  await signal()
  expect([live, document.title]).toEqual([undefined, 'ゴースト'])
})
