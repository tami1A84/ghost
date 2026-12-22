// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../src/lib/keys', () => ({
  currentPubkey: () => 'me',
  keys: { nip44Encrypt: async (_: string, t: string) => btoa(t).split('').reverse().join(''), nip44Decrypt: async (_: string, t: string) => atob(t.split('').reverse().join('')) },
}))
import { checkAccess, companyOf, forgetAccess, hasAccess, openAccess, saveAccess, send, transcribe, type Access } from '../src/lib/ai'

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
