// @vitest-environment happy-dom
// 隅の小窓で、画面をロックするまで鍵を開けておくこと（keys.ts）。本物の nosskey-sdk を使い、パスキーだけをまねる。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from 'nostr-tools/utils'

const SECRET = new Uint8Array(32).fill(7)
const ME = getPublicKey(SECRET)
let asked = 0
let mono = 0
let K: typeof import('../src/lib/keys')
let U: typeof import('../src/lib/unlock')

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  mono = 0
  // スリープで止まる時計。ふだんは壁の時計と一緒に進む
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - 1_000_000 - mono)
  asked = 0
  localStorage.clear()
  vi.stubGlobal('PublicKeyCredential', class {})
  const get = async () => {
    asked++
    return { rawId: new Uint8Array([1, 2, 3]).buffer, getClientExtensionResults: () => ({ prf: { results: { first: SECRET.slice().buffer } } }) }
  }
  vi.stubGlobal('navigator', { credentials: { get } })
  vi.resetModules()
  K = await import('../src/lib/keys')
  U = await import('../src/lib/unlock')
  K.keys.setCurrentKeyInfo({ credentialId: '010203', pubkey: ME, salt: bytesToHex(new Uint8Array(32).fill(1)) } as never)
})
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals(), vi.restoreAllMocks()))
const post = () => K.sign({ kind: 1, content: 'やあ', tags: [], created_at: 1 })
const MIN = 60_000
/** 眠る。Date だけが進み、タイマーも performance.now() も止まる */
const sleep = (ms: number) => {
  mono += ms
  vi.setSystemTime(Date.now() + ms)
}

it('いつもの形：1分たつと、また求める', async () => {
  await U.unlock()
  await post()
  expect([asked, K.isHeld()]).toEqual([1, false])
  await vi.advanceTimersByTimeAsync(2 * MIN)
  expect(U.isWarm()).toBe(false)
  await post()
  expect(asked).toBe(2)
})
it('ロックまで：1回の確認で、何時間たっても署名できる', async () => {
  K.hold()
  await U.unlock()
  expect(K.isHeld()).toBe(true)
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(60 * MIN)
    expect(U.isWarm()).toBe(true)
    await post()
    K.hold()
  }
  expect(asked).toBe(1)
})
it('ロックの知らせで、すぐ捨てる。次は求める', async () => {
  K.hold()
  await U.unlock()
  const wiped = vi.spyOn(K.keys, 'clearAllCachedKeys')
  K.letGo()
  expect(wiped).toHaveBeenCalled()
  expect([K.isHeld(), U.isWarm()]).toEqual([false, false])
  await post()
  expect(asked).toBe(2)
})
it('スリープしたら、知らせがなくても、目が覚めたときに捨てる', async () => {
  K.hold()
  await U.unlock()
  sleep(60_000)
  // 見回りの前に使おうとしても、求める
  await post()
  expect(asked).toBe(2)
  K.letGo()
  K.hold()
  await U.unlock()
  let told = 0
  K.watchHeld(() => told++)
  sleep(60_000)
  await vi.advanceTimersByTimeAsync(31_000)
  expect([told > 0, K.isHeld()]).toEqual([true, false])
})
it('確認の途中でロックされたら、あとから開いた鍵は、いつもの1分で消える', async () => {
  let done = () => {}
  const real = navigator.credentials.get.bind(navigator.credentials)
  navigator.credentials.get = async (o) => (await new Promise<void>((r) => (done = r)), real(o))
  K.hold()
  const p = U.unlock()
  await vi.advanceTimersByTimeAsync(10)
  K.letGo()
  done()
  await p
  expect(K.isHeld()).toBe(false)
  navigator.credentials.get = real
  await vi.advanceTimersByTimeAsync(61_000)
  await post()
  expect(asked).toBe(2)
})
it('知らせが来ないままでも、12時間で捨てる。見張りのない呼び方でも捨てる', async () => {
  K.hold()
  await U.unlock()
  await vi.advanceTimersByTimeAsync(12 * 60 * MIN)
  expect(K.isHeld()).toBe(false)
  await post()
  expect(asked).toBe(2)
  await U.unlock()
  K.unguarded()
  expect(K.isHeld()).toBe(false)
  await post()
  expect(asked).toBe(3)
})
it('ディスクには残さない', async () => {
  K.hold()
  await U.unlock()
  const kept = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
  expect(kept).toContain(ME)
  expect(kept).not.toContain(bytesToHex(SECRET))
})
