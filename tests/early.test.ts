// @ts-expect-error Node の型は入れていない（テストでファイルを1つ読むだけ）
import { readFileSync } from 'node:fs'
import { beforeEach, expect, it } from 'vitest'

// public/early.js を、ブラウザの代わりの入れ物で動かす
const RATE = 48_000
const BLOCK = 128
let made: any
beforeEach(() => {
  let Made: any
  class Processor {
    port: { onmessage: ((e: { data: string }) => void) | null } = { onmessage: null }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', readFileSync('public/early.js', 'utf8'))(Processor, (_: string, c: unknown) => (Made = c), RATE)
  made = new Made()
})
/** 声の代わりに、番号の付いた大きな音。黙っているところは、ごく小さい音 */
let id = 0
const loud = (ms: number) => Array.from({ length: Math.round((ms * RATE) / 1000 / BLOCK) }, () => new Float32Array(BLOCK).fill(0.1 + ++id / 1e5))
const quiet = (ms: number) => Array.from({ length: Math.round((ms * RATE) / 1000 / BLOCK) }, () => new Float32Array(BLOCK).fill(0.0005))
const pass = (blocks: Float32Array[]) =>
  blocks.map((b) => {
    const out = new Float32Array(BLOCK)
    made.process([[b]], [[out]])
    return out[0]!
  })
const post = (data: string) => made.port.onmessage({ data })
const voice = (out: number[]) => out.filter((v) => v > 0.05).map((v) => v.toFixed(5))
const said = (blocks: Float32Array[]) => blocks.map((b) => b[0]!.toFixed(5))

it('つながる前に言ったことが、抜けも重なりもなく順に届き、そのあと遅れが消える', () => {
  const before = loud(900)
  const across = loud(700)
  const after = loud(500)
  // つながるまでは、外に何も出さない
  expect(voice(pass([...quiet(300), ...before]))).toEqual([])
  post('open')
  const out = pass([...across, ...quiet(3_000), ...after])
  expect(voice(out)).toEqual(said([...before, ...across, ...after]))
  // 黙っているあいだに追い付いて、あとのことばは遅れずに届く
  expect(made.kept).toHaveLength(0)
  expect(out.at(-1)).toBeCloseTo(after.at(-1)![0]!, 6)
})
it('ことばの短い切れ目は残し、長い静けさだけを縮める', () => {
  const a = loud(300)
  const b = loud(300)
  pass([...a, ...quiet(150), ...b, ...quiet(1_500)])
  post('open')
  const out = pass(quiet(3_000))
  const gap = out.findIndex((v) => v > 0.05 && v.toFixed(5) === said(b)[0]) - out.findIndex((v) => v.toFixed(5) === said(a).at(-1))
  expect((gap * BLOCK * 1000) / RATE).toBeGreaterThan(140)
  expect(voice(out)).toEqual(said([...a, ...b]))
})
it('捨てたら、まだ渡していないことばは出てこない', () => {
  pass(loud(2_000))
  post('open')
  pass(loud(100))
  post('clear')
  const next = loud(200)
  expect(voice(pass([...quiet(20), ...next, ...quiet(200)]))).toEqual(said(next))
})
it('長く待っても、ためるのは12秒まで', () => {
  pass(loud(15_000))
  expect((made.kept.length * BLOCK) / RATE).toBeLessThan(12.1)
})
