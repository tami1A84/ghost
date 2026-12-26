// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  heard: 'あしたの予定は？' as string | null, results: [] as unknown[], prompts: [] as string[], answers: [] as [string, boolean][],
  published: 0, unlocked: 0, access: true, micFails: false, spoken: [] as string[],
  ears: 0, say: 'end' as 'end' | 'off' | 'cap' | 'none', cold: false, plan: {} as object,
}))
vi.mock('../src/lib/keys', () => ({ keys: {}, sign: async () => ({}), signOut: () => {}, currentPubkey: () => ME, backupCurrent: () => null }))
vi.mock('../src/lib/relays', () => ({ AGGREGATORS: ['wss://a.example'], pool: { ensureRelay: async () => {} }, query: async () => [], publish: async () => (fake.published++, []) }))
vi.mock('../src/lib/picture', () => ({ painter: {}, put: async () => '' }))
vi.mock('../src/lib/unlock', () => ({ isWarm: () => false, unlock: async () => {
  fake.unlocked++
  if (fake.cold) throw new Error('NotAllowedError')
}, selfEncrypt: async (t: string) => t, selfDecrypt: async (t: string) => t }))
vi.mock('../src/lib/read', () => ({ hush: () => {}, speak: async (_: unknown, t: string) => (fake.spoken.push(t), fake.say) }))
vi.mock('../src/lib/voice', () => ({
  wakeAudio: () => {},
  listen: async () => {
    fake.ears++
    if (fake.micFails) throw new Error('no mic')
    return { done: Promise.resolve(fake.heard === null ? null : new Blob(['x'])), stop: () => {}, cancel: () => {} }
  },
}))
vi.mock('../src/lib/ai', async (orig) => ({
  ...(await orig<typeof import('../src/lib/ai')>()),
  hasAccess: () => fake.access, openAccess: async () => ({ company: 'openai', model: 'm', key: 'sk-x' }), transcribe: async () => fake.heard,
}))
// GPT-Live の会話は stage-live.test.ts。ここでは、つながらないときの1回ずつのやり方を確かめる
vi.mock('../src/lib/live', () => ({
  MicError: class extends Error {},
  Live: class {
    start = async () => { throw new Error('offline') }
    end() {}
  },
}))
vi.mock('../src/lib/agent', () => ({
  Agent: class {
    stop() {}
    clear() {}
    appOf = (a: { name: string; args: { app?: string } }) => (a.name === 'look' ? a.args.app : null)
    planOf = (a: { name: string }) => (a.name === 'post' ? { head: 'ポストに投稿。', body: 'やあ<b>', yes: '投稿', ask: '投稿しますか？', ...fake.plan } : null)
    prompt = async (t: string) => (fake.prompts.push(t), fake.results.shift())
    answer = async (id: string, yes: boolean) => (fake.answers.push([id, yes]), fake.results.shift())
  },
}))
import { answerOf, errorText, stage } from '../src/ui/stage'

const ME = 'a'.repeat(64)
const $ = (s: string) => document.querySelector<HTMLElement>(s)!
const tap = async (el: HTMLElement) => (el.click(), await new Promise((r) => setTimeout(r, 30)))
const choice = (t: string) => [...document.querySelectorAll<HTMLElement>('.pick button')].find((b) => b.textContent === t)!
const post = () => ({ state: 'confirm', asks: [{ id: 'p', name: 'post', args: {} }] })

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>'
  localStorage.clear()
  Object.assign(fake, { heard: 'あしたの予定は？', results: [], prompts: [], answers: [], published: 0, unlocked: 0, access: true, micFails: false, spoken: [], ears: 0, say: 'end', cold: false, plan: {} })
  stage(ME, () => {})
})

it('押して話すと、聞き取った言葉と返事が出る', async () => {
  fake.results = [{ state: 'done', text: '**10時**に歯医者です。' }]
  await tap($('.press'))
  expect(fake.prompts).toEqual(['あしたの予定は？'])
  expect($('.sub-ai').textContent).toBe('10時に歯医者です。')
  expect(fake.spoken).toEqual(['10時に歯医者です。'])
})
/** 読み上げが終わって、自分から聞き始めるまで待つ */
const later = () => new Promise((r) => setTimeout(r, 350))
const hears = (...words: (string | null)[]) => {
  const all = [...words]
  Object.defineProperty(fake, 'heard', { configurable: true, enumerable: true, get: () => fake.ears ? words[Math.min(fake.ears, all.length) - 1]! : words[0]!, set: () => {} })
}
afterEach(() => Object.defineProperty(fake, 'heard', { configurable: true, enumerable: true, writable: true, value: '' }))

it('投稿は、最後まで読み上げたあとの、声の「はい」で進む', async () => {
  hears('やあと投稿', 'はい。')
  fake.results = [post(), { state: 'done', text: '投稿しました。' }]
  await tap($('.press'))
  expect($('.pick .body').textContent).toBe('やあ<b>')
  expect(fake.spoken).toEqual(['ポストに投稿。やあ<b>。投稿しますか？'])
  expect(fake.answers).toEqual([])
  await later()
  expect(fake.answers).toEqual([['p', true]])
})
it('最後まで読めていないとき、消すとき、写真が要るときは、声の「はい」で進まない', async () => {
  for (const [say, plan] of [['off', {}], ['cap', {}], ['none', {}], ['end', { danger: true }], ['end', { choose: async () => '' }]] as const) {
    Object.assign(fake, { say, plan, ears: 0, answers: [], results: [post()] })
    document.body.innerHTML = '<div id="app"></div>'
    stage(ME, () => {})
    hears('やあと投稿', 'はい')
    await tap($('.press'))
    await later()
    expect(fake.ears).toBe(1)
    await tap($('.press'))
    expect(fake.answers).toEqual([])
    expect(choice('投稿')).toBeTruthy()
  }
}, 20_000)
it('違う読み方をした、読めなかったときは、そう出してボタンで決めてもらう', async () => {
  for (const [say, note] of [['off', '違う読み方'], ['none', '読み上げられません'], ['cap', '読み上げられません']] as const) {
    Object.assign(fake, { say, results: [post()], ears: 0 })
    document.body.innerHTML = '<div id="app"></div>'
    stage(ME, () => {})
    await tap($('.press'))
    await vi.waitFor(() => expect($('.pick').textContent).toContain(note), 4_000)
  }
}, 15_000)
it('文字で「はい」と打っても進まず、ボタンで進む', async () => {
  fake.results = [post(), { state: 'done', text: '投稿しました。' }]
  await tap($('.press'))
  ;($('.talk-bar input') as HTMLInputElement).value = 'はい'
  await tap($('.talk-bar .strong'))
  expect(fake.answers).toEqual([])
  await tap(choice('投稿'))
  expect(fake.answers).toEqual([['p', true]])
})
it('はっきりしない返事は、もう一度たずねる。黙っていれば、ボタンのまま残る', async () => {
  hears('やあと投稿', 'いいよ', null)
  fake.results = [post()]
  await tap($('.press'))
  await later()
  await later()
  expect(fake.spoken.at(-1)).toContain('「はい」か「やめて」')
  expect(fake.answers).toEqual([])
  expect(choice('投稿')).toBeTruthy()
})
it('直しや別の話は、いまの確認をやめて、AIに渡す', async () => {
  hears('やあと投稿', 'はい、でも「こんばんは」に直して', null)
  fake.results = [post(), post()]
  await tap($('.press'))
  await later()
  expect(fake.prompts).toEqual(['やあと投稿', 'はい、でも「こんばんは」に直して'])
  expect(fake.answers).toEqual([])
})
it('声の「はい」で鍵を開けなければ、ボタンを押してもらう', async () => {
  hears('やあと投稿', 'はい')
  fake.results = [post(), { state: 'done', text: '投稿しました。' }]
  await tap($('.press'))
  fake.cold = true
  await later()
  expect(fake.answers).toEqual([])
  expect($('.pick').textContent).toContain('Face ID')
  fake.cold = false
  await tap(choice('投稿'))
  expect(fake.answers).toEqual([['p', true]])
})
it('声の「やめて」と、やめるボタンでやめる', async () => {
  hears('やあと投稿', 'やめて', 'やあと投稿', null)
  fake.results = [post(), { state: 'done', text: 'やめました。' }, post(), { state: 'done', text: 'やめました。' }]
  await tap($('.press'))
  await later()
  await tap($('.press'))
  await tap(choice('やめる'))
  expect(fake.answers).toEqual([['p', false], ['p', false]])
})
it('「はい」と受け取ることば', () => {
  for (const s of ['はい', 'はい。', 'はい、送って', 'お願いします', '投稿して', 'OK']) expect(answerOf(s)).toBe('yes')
  for (const s of ['やめて', 'いいえ', 'やめて。']) expect(answerOf(s)).toBe('no')
  for (const s of ['いいよ', 'うん', '大丈夫です', '結構です']) expect(answerOf(s)).toBe('vague')
  for (const s of ['はい、でも7時に直して', 'はいと書いて', '送らないと', 'ユイに送って', '']) expect(answerOf(s)).toBeNull()
})
it('見せるかどうかは、どの会社に見せるかを出してたずねる', async () => {
  fake.results = [{ state: 'confirm', asks: [{ id: 'l', name: 'look', args: { app: 'messages' } }] }, { state: 'done', text: 'はい。' }]
  await tap($('.press'))
  expect($('.pick').textContent).toContain('メッセージをOpenAIに見せますか？')
  const before = fake.unlocked
  await tap(choice('見せる'))
  expect(fake.unlocked).toBe(before + 1)
  expect(fake.answers).toEqual([['l', true]])
  expect(localStorage.getItem(`ghost:see:${ME}`)).toBeNull()
})
it('マイクが使えなければ、文字の入力欄が出る。AIの失敗は1文', async () => {
  fake.micFails = true
  await tap($('.press'))
  expect($('.talk-bar').hidden).toBe(false)
  expect($('.pick').textContent).toContain('文字で')
  fake.results = [{ state: 'error', kind: 'authentication', detail: 'HTTP 401' }]
  ;($('.talk-bar input') as HTMLInputElement).value = 'やあ'
  await tap($('.talk-bar .strong'))
  expect($('.pick').textContent).toBe('AIのキーが使えません。設定で確かめてください。')
})
it('キーがなければ、キーのシートを出す。設定では人・メッセージ・写真だけが最初から切', async () => {
  fake.access = false
  await tap($('.press'))
  expect($('dialog').textContent).toContain('AIの会社へ直接送られます')
  document.querySelector('dialog')!.close()
  await tap($('.corner-left'))
  const off = [...document.querySelectorAll('dialog label')].filter((l) => !l.querySelector('input')!.checked).map((l) => l.textContent)
  expect(off).toEqual(['連絡先', 'メッセージ', '写真'])
})
it('エラーの言葉', () => {
  expect(errorText('http 429')).toContain('上限')
  expect(errorText('http 0')).toContain('つながりません')
  expect(errorText('request_failed', 'HTTP 500')).toContain('うまく答えられません')
})

it('予定を足したあと、ファイルが取れたら「iPhoneのカレンダーに追加」を出す。取れないときは、そう出す', async () => {
  const calendar = { title: '歯医者', path: '/ics/naddr1abc.ics?v=1' }
  const ok = new Response('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n', { headers: { 'content-type': 'text/calendar; charset=utf-8' } })
  const get = vi.fn().mockResolvedValueOnce(new Response('Not Found', { status: 404 })).mockResolvedValueOnce(ok)
  vi.stubGlobal('fetch', get)
  fake.plan = { calendar }
  fake.results = [post(), { state: 'done', text: '予定に入れました。' }]
  await tap($('.press'))
  await tap(choice('投稿'))
  expect($('.cal').textContent).toContain('準備ができませんでした')
  expect($('.cal a')).toBeNull()
  await tap(choice('もう一度'))
  expect($('.cal a').getAttribute('href')).toBe(calendar.path)
  expect($('.cal a').textContent).toBe('iPhoneのカレンダーに追加')
  vi.unstubAllGlobals()
})

it('長い確認は、下に続きがあるあいだだけ印を付ける', async () => {
  const side = $('.pick')
  Object.defineProperties(side, { scrollHeight: { value: 500 }, clientHeight: { value: 300 } })
  side.scrollTop = 0
  side.dispatchEvent(new Event('scroll'))
  expect(side.hasAttribute('data-more')).toBe(true)
  side.scrollTop = 200
  side.dispatchEvent(new Event('scroll'))
  expect(side.hasAttribute('data-more')).toBe(false)
})
