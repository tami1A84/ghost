// @vitest-environment happy-dom
// 線の向き（pattern.stage、foundation.desktop）：ふだんは縦、パソコンの広いウインドウでは横。
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ACROSS, Wave } from '../src/ui/wave'

let frame: FrameRequestCallback | null = null
let points: [number, number][] = []
const ctx = {
  setTransform() {}, clearRect: () => (points = []), beginPath() {}, stroke() {},
  moveTo: (x: number, y: number) => points.push([x, y]), lineTo: (x: number, y: number) => points.push([x, y]),
}

beforeEach(() => {
  vi.stubGlobal('innerWidth', 1366)
  vi.stubGlobal('innerHeight', 768)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => ((frame = fn), 1))
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.desk
})

/** 話しているところを少し進めて、描いた点を返す */
function drawn(desk?: string) {
  if (desk) document.documentElement.dataset.desk = desk
  const wave = new Wave({ getContext: () => ctx } as unknown as HTMLCanvasElement)
  wave.set('speaking')
  for (let i = 1; i <= 40; i++) {
    wave.say('あ')
    frame!(i * 20)
  }
  wave.destroy()
  const span = (k: 0 | 1) => [Math.min(...points.map((p) => p[k])), Math.max(...points.map((p) => p[k]))] as const
  return { x: span(0), y: span(1) }
}

it.each([undefined, 'two'])('ふだんは画面の真ん中に縦で、針は左にだけ出る（%s）', (desk) => {
  const { x, y } = drawn(desk)
  expect(x[1]).toBe(683.5)
  expect(x[0]).toBeLessThan(683)
  expect(x[0]).toBeGreaterThan(683 - 46 * 1.6)
  expect(y[0]).toBeGreaterThanOrEqual(768 * 0.09)
  expect(y[1]).toBeLessThanOrEqual(768 * 0.9 + 0.01)
})

it('広いウインドウでは端から端まで横に寝て、針は上にだけ出る', () => {
  const { x, y } = drawn('three')
  expect(x[0]).toBeLessThan(1366 * 0.05)
  expect(x[1]).toBeGreaterThan(1366 * 0.95)
  expect(y[1]).toBe(Math.floor(768 * ACROSS.y) + 0.5)
  expect(y[0]).toBeLessThan(y[1] - 10)
  expect(y[0]).toBeGreaterThan(0)
})

it('線の位置は、字の位置（tokens.css）と同じ値', () => {
  const css = readFileSync('.ghost/materials/tokens.css', 'utf8')
  const percent = (name: string) => Number(new RegExp(`${name}: ([\\d.]+)%`).exec(css)?.[1]) / 100
  expect([percent('--line-across'), percent('--across-edge')]).toEqual([ACROSS.y, ACROSS.edge])
})
