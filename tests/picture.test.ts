// @ts-expect-error Node の型は入れていない（テストでファイルを1つ読むだけ）
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { KNOWN, PHOTO_SERVERS, serversFor } from '../src/lib/picture'

describe('画像の置き場所', () => {
  it('一覧がなければ blossom.band、予備は primal。落ちた前の初期値へは送らない', () => {
    const order = serversFor([], PHOTO_SERVERS)
    expect(order.slice(0, 2)).toEqual(['https://blossom.band', 'https://blossom.primal.net'])
    expect(order).not.toContain('https://blossoml3001.site')
  })
  it('自分の一覧が先。つないでよい置き場所だけ', () => {
    const order = serversFor(['https://blossoml3001.site', 'https://other.example'], PHOTO_SERVERS)
    expect(order.slice(0, 2)).toEqual(['https://blossoml3001.site', 'https://blossom.band'])
    expect(order).not.toContain('https://other.example')
  })
  it('つないでよい置き場所は、CSP にもある', () => {
    const csp = readFileSync('vercel.json', 'utf8')
    for (const s of KNOWN) expect(csp).toContain(` ${s}`)
  })
})
