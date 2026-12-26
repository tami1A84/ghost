// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../src/lib/keys', () => ({ isWarm: () => false, markWarm: () => {},
  currentPubkey: () => 'me',
  keys: { nip44Encrypt: async (_: string, t: string) => btoa(t).split('').reverse().join(''), nip44Decrypt: async (_: string, t: string) => atob(t.split('').reverse().join('')) },
}))
import { checkAccess, companyOf, forgetAccess, hasAccess, openAccess, saveAccess, send, startLive, transcribe, type Access } from '../src/lib/ai'

const openai: Access = { company: 'openai', model: 'gpt-6-luna', key: 'sk-abc' }
const gemini: Access = { company: 'gemini', model: 'gemini-3.5-flash-lite', key: 'AIzaabc' }
const calls: { url: string; init: RequestInit }[] = []
const answer = (r: () => Response) => vi.stubGlobal('fetch', async (url: string, init: RequestInit) => (calls.push({ url, init }), r()))
afterEach(() => (vi.unstubAllGlobals(), (calls.length = 0)))

it('キーの形から会社が分かる', () => {
  expect([companyOf('sk-x'), companyOf('AIzax'), companyOf('nsec1x'), companyOf('')]).toEqual(['openai', 'gemini', null, null])
})
it('キーは暗号にして置き、そのままの形では残さない。消せる', async () => {
  await saveAccess('me', openai)
  expect(JSON.stringify({ ...localStorage })).not.toContain('sk-abc')
  expect(await openAccess('me')).toEqual(openai)
  expect(hasAccess('other')).toBe(false)
  forgetAccess('me')
  expect(hasAccess('me')).toBe(false)
})
it('キーはヘッダーだけに入り、URLにも本文にも入らない', async () => {
  for (const a of [openai, gemini]) {
    answer(() => Response.json({}))
    await send(a, a.model, '{}')
    const { url, init } = calls.at(-1)!
    expect(url + String(init.body)).not.toContain(a.key)
    expect(JSON.stringify(init.headers)).toContain(a.key)
    expect(init.credentials).toBe('omit')
  }
  expect(calls.map((c) => new URL(c.url).host)).toEqual(['api.openai.com', 'generativelanguage.googleapis.com'])
})
it('GPT-Live：キーはヘッダーだけ。答えのSDPを返し、だめなら番号で知らせる', async () => {
  const go = () => startLive(openai, 'offer', { model: 'gpt-live-1.2' }, new AbortController().signal)
  answer(() => Response.json({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer' } }, { status: 201 }))
  expect(await go()).toBe('answer')
  const { url, init } = calls.at(-1)!
  expect(url).toBe('https://api.openai.com/v1/live/sessions')
  expect(JSON.parse(String(init.body))).toEqual({ session: { model: 'gpt-live-1.2' }, transport: { type: 'webrtc', sdp: 'offer' } })
  expect(url + String(init.body)).not.toContain(openai.key)
  answer(() => new Response('', { status: 403 }))
  await expect(go()).rejects.toMatchObject({ status: 403 })
  answer(() => { throw new TypeError('Failed to fetch') })
  await expect(go()).rejects.toMatchObject({ status: 0 })
})
it('聞き取り', async () => {
  const wav = new Blob(['x'], { type: 'audio/wav' })
  answer(() => Response.json({ text: ' あした ' }))
  expect(await transcribe(openai, wav)).toBe('あした')
  answer(() => Response.json({ candidates: [{ content: { parts: [{ text: '考え', thought: true }, { text: 'きょう' }] } }] }))
  expect(await transcribe(gemini, wav)).toBe('きょう')
  answer(() => new Response('', { status: 401 }))
  await expect(transcribe(openai, wav)).rejects.toMatchObject({ status: 401 })
})
it('キーの確かめ', async () => {
  const at = async (status: number) => (answer(() => new Response('{}', { status })), checkAccess(openai))
  expect([await at(200), await at(401), await at(404), await at(500)]).toEqual(['ok', 'key', 'model', 'network'])
})
