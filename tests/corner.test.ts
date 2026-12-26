// 隅の小窓（foundation.desktop）：ダチョウとのやり取りは、キーの合図と、題の1語だけ。
// @ts-expect-error Node の型は入れていない（テストでファイルを1つ読むだけ）
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cornerKey, cornerTitle, isCorner } from '../src/lib/corner'

describe('隅の小窓', () => {
  it('/corner だけが小窓', () => {
    expect(['/corner', '/', '/corner/x', '/corners'].map((p) => isCorner(p))).toEqual([true, false, false, false])
  })

  it('本物の Pause だけに応え、Shift が付けば終える', () => {
    const key = { code: 'Pause', shiftKey: false, isTrusted: true, repeat: false }
    expect(cornerKey(key)).toBe('call')
    expect(cornerKey({ ...key, shiftKey: true })).toBe('end')
    for (const other of [{ isTrusted: false }, { repeat: true }, { code: 'Enter' }]) expect(cornerKey({ ...key, ...other })).toBeNull()
  })

  it('題は、様子の1語だけ（-twig-pulgin の Service.qml と同じ言葉）', () => {
    expect((['idle', 'listening', 'thinking', 'speaking', 'ask', 'open'] as const).map(cornerTitle)).toEqual([
      'ゴースト・待機', 'ゴースト・聞いています', 'ゴースト・考えています', 'ゴースト・話しています', 'ゴースト・確認', 'ゴースト・操作',
    ])
  })

  it('/corner は、同じ index.html を返す', () => {
    const { rewrites } = JSON.parse(readFileSync('vercel.json', 'utf8'))
    expect(rewrites).toContainEqual({ source: '/corner', destination: '/index.html' })
  })
})
