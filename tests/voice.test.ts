import { expect, it } from 'vitest'
import { Turn, wav } from '../src/lib/voice'

function run(levels: [ms: number, rms: number][]) {
  const t = new Turn(0)
  let now = 0
  for (const [ms, rms] of levels)
    for (const end = now + ms; now < end; ) {
      now += 50
      const r = t.hear(rms, now)
      if (r !== 'go') return { r, now }
    }
  return { r: 'go', now }
}

it('話し終えて少し黙ると終わる', () => {
  const { r, now } = run([[800, 0.004], [2000, 0.1], [5000, 0.004]])
  expect(r).toBe('end')
  expect(now).toBeGreaterThan(3900)
  expect(now).toBeLessThan(4500)
})
it('ことばの間の短い黙りでは終わらない', () => {
  expect(run([[500, 0.1], [900, 0.004], [500, 0.1]]).r).toBe('go')
})
it('声がなければ、8秒で「なし」。短い物音は声にしない', () => {
  expect(run([[20_000, 0.004]])).toMatchObject({ r: 'none' })
  expect(run([[500, 0.004], [100, 0.3], [20_000, 0.004]]).r).toBe('none')
})
it('まわりがうるさくても、30秒で終わる', () => {
  expect(run([[60_000, 0.2]]).now).toBeLessThanOrEqual(30_100)
})
it('WAVの形', async () => {
  const b = wav(new Float32Array([0, 1, -1, 2]), 16_000)
  const v = new DataView(await b.arrayBuffer())
  expect(v.byteLength).toBe(52)
  expect(v.getUint32(24, true)).toBe(16_000)
  expect([v.getInt16(46, true), v.getInt16(48, true), v.getInt16(50, true)]).toEqual([32767, -32767, 32767])
})
