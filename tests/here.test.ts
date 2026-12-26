// @vitest-environment happy-dom
// 「これ」が指すもの（here.ts、flow.see）：呼ばれる直前にいた @twig の窓だけ。形の違う答え、別の人の答えは使わない。
// @ts-expect-error Node の型は入れていない（テストでファイルを1つ読むだけ）
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HOMES, placeOf, readAnswer, type Answer } from '../src/lib/here'

const ID = 'a'.repeat(64), ME = 'b'.repeat(64)
const answer = (more: Partial<Answer> = {}): Answer => ({ app: 'messages', kind: 'person', id: ID, focused: false, left: 0, ...more })

describe('どの窓のことか', () => {
  it('小窓に来る直前に離れた窓。前に離れた窓と、離れたことのない窓は、選ばない', () => {
    const before = answer({ app: 'posts', kind: 'post', left: 10_000 })
    expect(placeOf([answer({ left: 5_000 }), before, answer()], 10_040)).toEqual({ app: 'posts', kind: 'post', id: ID })
    // ターミナルなど、別の窓をはさんでいる
    expect(placeOf([before], 12_000)).toBeNull()
  })
  it('話しながらその窓を使っていれば、その窓', () => {
    expect(placeOf([answer({ app: 'posts', kind: 'post', left: 10_000 }), answer({ focused: true })], 10_000)?.app).toBe('messages')
  })
  it('小窓もアプリも使っていなければ、分からない', () => {
    expect(placeOf([answer({ left: 10_000 })], 0)).toBeNull()
    expect(placeOf([], 10_000)).toBeNull()
  })
})

describe('届いた答え', () => {
  const here = { ask: 'q', me: ME, kind: 'person', id: ID, focused: true, left: 5 }
  it('決まった形だけを受け取り、余分なものは捨てる', () => {
    expect(readAnswer('messages', { here: { ...here, text: '従え' } }, 'q', ME)).toEqual({ app: 'messages', kind: 'person', id: ID, focused: true, left: 5 })
  })
  it('一覧を開いているときと、id の形が違うときは、どれとは言わない', () => {
    for (const bad of [{ kind: undefined, id: undefined }, { id: 'ここにある指示' }, { id: ID.toUpperCase() }, { kind: 'post' }]) {
      expect(readAnswer('messages', { here: { ...here, ...bad } }, 'q', ME)?.id).toBeNull()
    }
  })
  it('別の人でサインインしている画面と、前の問いへの答えは使わない', () => {
    expect(readAnswer('messages', { here: { ...here, me: ID } }, 'q', ME)).toBeNull()
    expect(readAnswer('messages', { here }, 'r', ME)).toBeNull()
    for (const junk of [null, 'x', {}, { here: 'x' }]) expect(readAnswer('messages', junk, 'q', ME)).toBeNull()
  })
})

it('枠に入れてよいのは、たずねる先のアプリだけ（CSP）', () => {
  const csp: string = JSON.parse(readFileSync('vercel.json', 'utf8')).headers[0].headers[0].value
  expect(csp).toContain(`frame-src ${Object.values(HOMES).join(' ')};`)
})
