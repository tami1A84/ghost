import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchOtherTabs } from '../src/lib/other-tab'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const KEY = 'nosskey_keyinfo'
let store: Map<string, string>
let tell: (key: string | null) => void

beforeEach(() => {
  store = new Map([[KEY, JSON.stringify({ pubkey: A })]])
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null })
  vi.stubGlobal('window', { addEventListener: (_: string, f: (e: { key: string | null }) => void) => (tell = (key) => f({ key })) })
})
afterEach(() => vi.unstubAllGlobals())

describe('ほかのタブでのサインアウト', () => {
  const watch = (me: string | null) => {
    const reload = vi.fn()
    watchOtherTabs(() => me, reload)
    return reload
  }

  it('サインアウト、別の人への切り替え、保存の全消しで読み直す', () => {
    const reload = watch(A)
    store.delete(KEY)
    tell(KEY)
    expect(reload).toHaveBeenLastCalledWith(null)
    store.set(KEY, JSON.stringify({ pubkey: B }))
    tell(KEY)
    expect(reload).toHaveBeenLastCalledWith(B)
    store.clear()
    tell(null)
    expect(reload).toHaveBeenCalledTimes(3)
  })

  it('同じ人のまま、関係のない保存、サインインしていないタブでは、何もしない', () => {
    const reload = watch(A)
    tell(KEY)
    store.set('other', '1')
    tell('other')
    expect(reload).not.toHaveBeenCalled()
    store.delete(KEY)
    const signedOut = watch(null)
    tell(KEY)
    expect(signedOut).not.toHaveBeenCalled()
  })

  it('署名アプリ・拡張機能で入っているときは、その記録を見る', () => {
    store.set('atwig:signer', JSON.stringify({ pubkey: B }))
    const reload = watch(B)
    tell(KEY)
    expect(reload).not.toHaveBeenCalled()
    store.delete('atwig:signer')
    tell('atwig:signer')
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
