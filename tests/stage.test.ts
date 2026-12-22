// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  heard: 'あしたの予定は？' as string | null, results: [] as unknown[], prompts: [] as string[], answers: [] as [string, boolean][],
  published: 0, unlocked: 0, access: true, micFails: false, spoken: [] as string[],
}))
vi.mock('../src/lib/keys', () => ({ keys: {}, sign: async () => ({}), signOut: () => {}, currentPubkey: () => ME, backupCurrent: () => null }))
vi.mock('../src/lib/relays', () => ({ AGGREGATORS: ['wss://a.example'], pool: { ensureRelay: async () => {} }, query: async () => [], publish: async () => (fake.published++, []) }))
vi.mock('../src/lib/unlock', () => ({ isWarm: () => false, unlock: async () => void fake.unlocked++, selfEncrypt: async (t: string) => t, selfDecrypt: async (t: string) => t }))
vi.mock('../src/lib/voice', () => ({
  wakeAudio: () => {}, hush: () => {}, speak: async (t: string) => (fake.spoken.push(t), true),
  listen: async () => {
    if (fake.micFails) throw new Error('no mic')
    return { done: Promise.resolve(fake.heard === null ? null : new Blob(['x'])), stop: () => {}, cancel: () => {} }
  },
}))
vi.mock('../src/lib/ai', async (orig) => ({
  ...(await orig<typeof import('../src/lib/ai')>()),
  hasAccess: () => fake.access, openAccess: async () => ({ company: 'openai', model: 'm', key: 'sk-x' }), transcribe: async () => fake.heard,
}))
vi.mock('../src/lib/agent', () => ({
  Agent: class {
    stop() {}
    clear() {}
    planOf = (a: { name: string }) => (a.name === 'post' ? { head: 'ポストに投稿。だれでも読めます。', body: 'やあ<b>', yes: '投稿' } : null)
    prompt = async (t: string) => (fake.prompts.push(t), fake.results.shift())
    answer = async (id: string, yes: boolean) => (fake.answers.push([id, yes]), fake.results.shift())
  },
}))
import { errorText, stage } from '../src/ui/stage'

const ME = 'a'.repeat(64)
const $ = (s: string) => document.querySelector<HTMLElement>(s)!
const tap = async (el: HTMLElement) => (el.click(), await new Promise((r) => setTimeout(r, 30)))
const choice = (t: string) => [...document.querySelectorAll<HTMLElement>('.pick button')].find((b) => b.textContent === t)!
const post = () => ({ state: 'confirm', asks: [{ id: 'p', name: 'post', args: {} }] })

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>'
  localStorage.clear()
  Object.assign(fake, { heard: 'あしたの予定は？', results: [], prompts: [], answers: [], published: 0, unlocked: 0, access: true, micFails: false, spoken: [] })
  stage(ME, () => {})
})

it('押して話すと、聞き取った言葉と返事が出る', async () => {
  fake.results = [{ state: 'done', text: '**10時**に歯医者です。' }]
  await tap($('.press'))
  expect(fake.prompts).toEqual(['あしたの予定は？'])
  expect($('.sub-ai').textContent).toBe('10時に歯医者です。')
  expect(fake.spoken).toEqual(['10時に歯医者です。'])
})
it('投稿は、声の「はい」では進まず、押したときだけ進む', async () => {
  fake.results = [post(), { state: 'done', text: '投稿しました。' }]
  await tap($('.press'))
  expect($('.pick').textContent).toContain('だれでも読めます。')
  expect($('.pick .body').textContent).toBe('やあ<b>')
  fake.heard = 'はい'
  await tap($('.press'))
  expect(fake.answers).toEqual([])
  expect(choice('投稿')).toBeTruthy()
  await tap(choice('投稿'))
  expect(fake.answers).toEqual([['p', true]])
})
it('声の「やめて」と、やめるボタンでやめる', async () => {
  fake.results = [post(), { state: 'done', text: 'やめました。' }, post(), { state: 'done', text: 'やめました。' }]
  await tap($('.press'))
  fake.heard = 'やめて'
  await tap($('.press'))
  fake.heard = '投稿して、やあ'
  await tap($('.press'))
  await tap(choice('やめる'))
  expect(fake.answers).toEqual([['p', false], ['p', false]])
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
