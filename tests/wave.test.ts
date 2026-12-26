// @vitest-environment happy-dom
// 線の向き（pattern.stage、foundation.desktop）：ふだんは縦、パソコンの広いウインドウでは横。
// @ts-expect-error Node の型は入れていない（テストでファイルを1つ読むだけ）
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ACROSS, Wave, acrossEdge, type Mood } from '../src/ui/wave'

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

/** 話しているか、聞いているところを少し進めて、描いた点を返す */
function drawn(desk: string, mood: Mood): [number, number][] {
  document.documentElement.dataset.desk = desk
  const wave = new Wave({ getContext: () => ctx } as unknown as HTMLCanvasElement)
  wave.set(mood)
  for (let i = 1; i <= 60; i++) {
    if (mood === 'speaking') wave.say('あ')
    else wave.hear(new Uint8Array(512).fill(200))
    frame!(i * 20)
  }
  wave.destroy()
  return points
}
const least = (all: number[]) => Math.min(...all)
const most = (all: number[]) => Math.max(...all)

it('ふだんは画面の真ん中に縦で、針は左にだけ出る', () => {
  const all = drawn('two', 'speaking')
  const x = all.map((p) => p[0])
  const y = all.map((p) => p[1])
  expect(most(x)).toBe(683.5)
  expect(least(x)).toBeLessThan(670)
  expect(least(y)).toBeGreaterThanOrEqual(768 * 0.09)
  expect(most(y)).toBeLessThanOrEqual(768 * 0.9 + 0.01)
})

it('広いウインドウでは横に寝て、針は字のない側に出る（AIは下、自分は上）', () => {
  const line = Math.floor(768 * ACROSS.y) + 0.5
  const ai = drawn('three', 'speaking')
  expect(least(ai.map((p) => p[0]))).toBeLessThan(1366 * 0.05)
  expect(most(ai.map((p) => p[0]))).toBeGreaterThan(1366 * 0.95)
  expect(most(ai.map((p) => p[1]))).toBeGreaterThan(line + 10)
  const turn = acrossEdge(1366) + ACROSS.turn * (1366 - 2 * acrossEdge(1366))
  expect(most(ai.filter((p) => p[0] > turn).map((p) => p[1]))).toBe(line)
  const you = drawn('three', 'listening')
  expect(least(you.map((p) => p[1]))).toBeLessThan(line - 10)
  // いちばん高い針は、AIは左の列、自分は右の列の上に出る
  const at = (all: [number, number][], y: number) => all.find((p) => p[1] === y)![0]
  expect(at(ai, most(ai.map((p) => p[1])))).toBeLessThan(1366 / 3)
  expect(at(you, least(you.map((p) => p[1])))).toBeGreaterThan((1366 * 2) / 3)
})

it('線の位置は、字の位置（tokens.css）と合っている', () => {
  const css = readFileSync('.ghost/materials/tokens.css', 'utf8')
  expect(css).toContain(`--line-across: ${ACROSS.y * 100}%;`)
  expect(css).toContain(`--across-edge: max(${ACROSS.edge * 100}%, (100% - ${ACROSS.frame}px) / 2);`)
  expect(css).toContain('--across-col: min(24rem, (100% - 2 * var(--across-edge)) / 3 - var(--gap-xl));')
  // 下に出る針は、真ん中の確認の手前まで
  for (const w of [1024, 1366, 1920, 2560]) {
    const edge = acrossEdge(w)
    const col = Math.min(24 * 16, (w - 2 * edge) / 3 - 24)
    expect(edge + ACROSS.turn * (w - 2 * edge)).toBeLessThan(w / 2 - col / 2)
  }
})
