// @vitest-environment happy-dom
// 隠した入り口（src/lib/signer.ts、src/ui/other-signin.ts）：連打で出る、拡張機能（NIP-07）と Nostr Login（NIP-46）で入る・署名する・開く。
// リレーと署名アプリは、この中で動く作りもの。@twig の家族で同じ文。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, matchFilter, verifyEvent, type Event, type Filter } from 'nostr-tools'
import { decrypt, encrypt, getConversationKey } from 'nostr-tools/nip44'
import { useWebSocketImplementation } from 'nostr-tools/pool'

const sk = generateSecretKey()
const ME = getPublicKey(sk)
const template = { kind: 5, created_at: 1_700_000_000, tags: [['e', 'a'.repeat(64)]], content: '' }
const pause = (ms = 20) => new Promise((r) => setTimeout(r, ms))

/** 新しく開いたアプリ（端末に残したものは、そのまま） */
async function open() {
  vi.resetModules()
  const [keys, signer, signin, other] = await Promise.all([
    import('../src/lib/keys'),
    import('../src/lib/signer'),
    import('../src/ui/signin'),
    import('../src/ui/other-signin'),
  ])
  other.followSigner()
  return { ...keys, signer, signinScreen: signin.signinScreen }
}
const said = () => [...document.querySelectorAll('dialog[open] [role="alert"]')].map((e) => e.textContent).filter(Boolean)

function extension(over: Record<string, unknown> = {}) {
  const self = getConversationKey(sk, ME)
  const nostr = {
    getPublicKey: async () => ME,
    signEvent: vi.fn(async (t: typeof template) => finalizeEvent({ ...t }, sk)),
    nip44: { encrypt: vi.fn(async (_: string, t: string) => encrypt(t, self)), decrypt: vi.fn(async (_: string, p: string) => decrypt(p, self)) },
    ...over,
  }
  ;(window as { nostr?: unknown }).nostr = nostr
  return nostr
}

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = '<div id="app"></div>'
})
afterEach(() => {
  delete (window as { nostr?: unknown }).nostr
})

describe('連打', () => {
  const press = (el: Element, times: number) => {
    for (let i = 0; i < times; i++) el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }
  it('初回の画面は2つのボタンのまま。続けて5回押したときだけ、2つの方法が出る', async () => {
    const app = await open()
    app.signinScreen(() => {})
    const texts = () => [...document.querySelectorAll('#app button')].map((b) => b.textContent)
    expect(texts()).toEqual(['パスキーで始める', '既存のキーではじめる'])
    const hero = document.querySelector('.signin h1')!
    press(hero, 4)
    expect(document.querySelector('dialog')).toBeNull()
    await pause(750) // 間が空いたら、数え直す
    press(hero, 4)
    expect(document.querySelector('dialog')).toBeNull()
    press(hero, 1)
    const sheet = document.querySelector('dialog')!
    expect(sheet.textContent).toContain('ほかの方法ではじめる')
    expect([...sheet.querySelectorAll('.sheet-body button')].map((b) => b.textContent)).toEqual(['Nostr Login', '拡張機能（NIP-07）'])
    expect(texts()).toEqual(['パスキーで始める', '既存のキーではじめる'])
  })
  it('拡張機能で入る。なければ、1文で伝える', async () => {
    const app = await open()
    const done = vi.fn()
    app.signinScreen(done)
    press(document.querySelector('.signin')!, 5)
    const go = () => [...document.querySelectorAll<HTMLElement>('dialog button')].find((b) => b.textContent === '拡張機能（NIP-07）')!.click()
    go()
    await pause(1200)
    expect(said()).toEqual(['このブラウザに、NIP-07の拡張機能が見つかりません。'])
    extension()
    go()
    await pause()
    expect(done).toHaveBeenCalledWith(ME)
    expect(document.querySelector('dialog[open]')).toBeNull()
  })
})

describe('拡張機能（NIP-07）', () => {
  it('入ったままになり、署名・暗号化・復号を頼む。サインアウトで忘れる', async () => {
    const n = extension()
    await (await open()).signer.signInWithExtension()
    const app = await open()
    expect(app.currentPubkey()).toBe(ME)
    expect(app.backupCurrent()).toBeNull()
    const ev = (await app.keys.signEvent(template)) as Event
    expect(verifyEvent(ev)).toBe(true)
    expect(n.signEvent).toHaveBeenCalledWith(template)
    expect(await app.keys.nip44Decrypt(ME, await app.keys.nip44Encrypt(ME, 'ひみつ'))).toBe('ひみつ')
    app.signOut()
    expect(app.currentPubkey()).toBeNull()
    expect((await open()).currentPubkey()).toBeNull()
  })
  it('断られたら、1文で伝えて「自分でやめた」として返す。別のアカウントの署名は使わない', async () => {
    const n = extension()
    const app = await open()
    await app.signer.signInWithExtension()
    n.signEvent.mockRejectedValueOnce(new Error('User rejected'))
    await expect(app.keys.signEvent(template)).rejects.toMatchObject({ name: 'AbortError' })
    expect(said()).toEqual(['拡張機能が署名しませんでした。もう一度お試しください。'])
    document.querySelector('dialog')!.close()
    n.signEvent.mockImplementationOnce(async (t) => finalizeEvent(t, generateSecretKey()))
    await expect(app.keys.signEvent(template)).rejects.toMatchObject({ name: 'AbortError' })
    expect(said()).toEqual(['拡張機能のアカウントが、サインインしたときと違います。'])
    n.signEvent.mockImplementationOnce(async (t) => finalizeEvent({ ...t, content: '書き換えた' }, sk))
    await expect(app.keys.signEvent(template)).rejects.toThrow('bad signature')
  })
  it('暗号化を扱えない拡張機能：1回だけ伝えて、もう頼まない', async () => {
    extension({ nip44: undefined })
    const app = await open()
    await app.signer.signInWithExtension()
    for (let i = 0; i < 3; i++) await expect(app.keys.nip44Decrypt(ME, 'x')).rejects.toMatchObject({ name: 'CannotOpen', rest: true })
    expect(said()).toEqual(['この拡張機能では、暗号化したものを扱えません。'])
    expect(await app.keys.signEvent(template)).toMatchObject({ pubkey: ME })
  })
  it('開くのを断られたら、2回でやめる。中身が壊れているだけなら、それだけを飛ばす', async () => {
    const n = extension()
    const app = await open()
    await app.signer.signInWithExtension()
    await expect(app.keys.nip44Decrypt(ME, 'broken')).rejects.toMatchObject({ name: 'CannotOpen', rest: false })
    expect(await app.keys.nip44Decrypt(ME, await app.keys.nip44Encrypt(ME, 'あ'))).toBe('あ')
    n.nip44.decrypt.mockClear().mockRejectedValue(new Error('denied'))
    await expect(app.keys.nip44Decrypt(ME, 'x')).rejects.toMatchObject({ name: 'AbortError' })
    expect(said()).toEqual([])
    for (let i = 0; i < 3; i++) await expect(app.keys.nip44Decrypt(ME, 'x')).rejects.toMatchObject({ name: 'CannotOpen', rest: true })
    expect(n.nip44.decrypt).toHaveBeenCalledTimes(2)
    expect(said()).toEqual(['暗号化したものを開けませんでした。'])
  })
})

describe('Nostr Login（NIP-46）', () => {
  /** 作りもののリレー。届いたイベントを、開いている窓に渡す。 */
  const windows = new Set<{ filters: Filter[]; to: (e: Event) => void }>()
  const broadcast = (e: Event) => {
    for (const w of windows) if (w.filters.some((f) => matchFilter(f, e))) w.to(e)
  }
  class Relay extends EventTarget {
    static OPEN = 1
    readyState = 0
    onopen?: () => void
    onmessage?: (m: { data: string }) => void
    onclose?: () => void
    private mine = new Map<string, { filters: Filter[]; to: (e: Event) => void }>()
    constructor(readonly url: string) {
      super()
      setTimeout(() => ((this.readyState = 1), this.onopen?.()))
    }
    private reply = (m: unknown[]) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(m) }))
    send(data: string) {
      const [type, a, ...rest] = JSON.parse(data)
      if (type === 'REQ') {
        const w = { filters: rest as Filter[], to: (e: Event) => void this.reply(['EVENT', a, e]) }
        this.mine.set(a, w)
        windows.add(w)
        this.reply(['EOSE', a])
      } else if (type === 'CLOSE') windows.delete(this.mine.get(a)!)
      else if (type === 'EVENT') {
        this.reply(['OK', a.id, true, ''])
        broadcast(a)
      }
    }
    close() {
      for (const w of this.mine.values()) windows.delete(w)
      this.readyState = 3
      this.onclose?.()
    }
  }

  /** 作りものの署名アプリ。人の鍵とは別の、接続用の鍵で返事をする。 */
  function signerApp(answer: (method: string, params: string[]) => { result?: string; error?: string } | null) {
    const app = generateSecretKey()
    const asked: string[] = []
    const w = {
      filters: [{ kinds: [24133], '#p': [getPublicKey(app)] }] as Filter[],
      to(e: Event) {
        const key = getConversationKey(app, e.pubkey)
        const { id, method, params } = JSON.parse(decrypt(e.content, key))
        asked.push(method)
        const reply = (o: object) =>
          broadcast(finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', e.pubkey]], content: encrypt(JSON.stringify({ id, ...o }), key) }, app))
        const a = answer(method, params)
        if (a?.error === 'auth') {
          reply({ result: 'auth_url', error: 'https://app.example/confirm' })
          setTimeout(() => reply({ result: 'ack' }), 30)
        } else if (a) reply(a)
      },
    }
    windows.add(w)
    return { address: `bunker://${getPublicKey(app)}?relay=wss%3A%2F%2Fr.example&secret=s1`, asked }
  }
  const self = getConversationKey(sk, ME)
  const honest = (method: string, p: string[]) => {
    if (method === 'connect') return { result: 'ack' }
    if (method === 'get_public_key') return { result: ME }
    if (method === 'sign_event') return { result: JSON.stringify(finalizeEvent(JSON.parse(p[0]!), sk)) }
    if (method === 'nip44_encrypt') return { result: encrypt(p[1]!, self) }
    if (method === 'nip44_decrypt') return { result: decrypt(p[1]!, self) }
    return { error: 'unknown method' }
  }
  beforeEach(() => {
    windows.clear()
    useWebSocketImplementation(Relay)
  })

  it('接続先で入る。入ったままになり、署名・暗号化・復号を頼む', async () => {
    let connected: string[] = []
    const a = signerApp((m, p) => (m === 'connect' && (connected = p), honest(m, p)))
    expect(await (await open()).signer.signInWithApp(` ${a.address} `)).toBe(ME)
    expect(connected[1]).toBe('s1')
    expect(connected[2]).toMatch(/^sign_event:\d+,.*nip44_decrypt/)
    // 合い言葉は1回だけ使うもの。端末に残さない
    expect(JSON.stringify({ ...localStorage })).not.toContain('s1"')
    const app = await open()
    expect(app.currentPubkey()).toBe(ME)
    expect(await app.keys.signEvent(template)).toMatchObject({ pubkey: ME, kind: 5 })
    expect(await app.keys.nip44Decrypt(ME, await app.keys.nip44Encrypt(ME, 'ひみつ'))).toBe('ひみつ')
    expect(a.asked.filter((m) => m === 'connect')).toHaveLength(1)
    app.signOut()
    expect(app.currentPubkey()).toBeNull()
  })
  it('形の違う接続先と、断られた署名は、1文で伝える', async () => {
    const app = await open()
    await expect(app.signer.signInWithApp('nsec1xxxx')).rejects.toThrow('接続先が正しくありません。')
    const a = signerApp((m, p) => (m === 'sign_event' ? { error: 'denied' } : honest(m, p)))
    await app.signer.signInWithApp(a.address)
    await expect(app.keys.signEvent(template)).rejects.toMatchObject({ name: 'AbortError' })
    expect(said()).toEqual(['署名アプリが署名しませんでした。もう一度お試しください。'])
  })
  it('署名アプリが確認のページを求めたら、押して開けるようにする', async () => {
    const app = await open()
    const a = signerApp((m, p) => (m === 'connect' ? { error: 'auth' } : honest(m, p)))
    expect(await app.signer.signInWithApp(a.address)).toBe(ME)
    const link = document.querySelector<HTMLAnchorElement>('dialog a')!
    expect([link.textContent, link.href, link.rel]).toEqual(['確認のページを開く', 'https://app.example/confirm', 'noopener noreferrer'])
  })
})
