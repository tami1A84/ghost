// パソコンの画面（foundation.desktop）：キーの割り当てと、列の数。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP, THREE, TWO, deskMode, isDesktop, tip } from '../src/lib/desk'
import { actionFor, nextIndex } from '../src/lib/shortcuts'

const key = (name: string, more: Record<string, boolean> = {}) => ({ key: name, ...more })

describe('キー', () => {
  it('↑↓・Esc・/・n だけに応える', () => {
    expect(['ArrowDown', 'ArrowUp', 'Escape', '/', 'n'].map((k) => actionFor(key(k)))).toEqual(['next', 'prev', 'back', 'search', 'create'])
    for (const other of ['Enter', ' ', 'j', 'k', 'N', 'PageDown', 'Tab']) expect(actionFor(key(other))).toBeNull()
  })

  it('組み合わせ・変換の途中・シートの後ろ・入力中は、取らない', () => {
    for (const more of ['ctrlKey', 'metaKey', 'altKey', 'isComposing', 'defaultPrevented']) expect(actionFor(key('n', { [more]: true }))).toBeNull()
    expect(actionFor(key('Escape'), { covered: true })).toBeNull()
    expect(actionFor(key('n'), { typing: true })).toBeNull()
    expect(actionFor(key('Escape'), { typing: true })).toBe('leave')
  })

  it('行は、見えている最初の行から選び始め、端で止まる', () => {
    expect(nextIndex(0, -1, 1)).toBe(-1)
    expect(nextIndex(5, -1, 1, 2)).toBe(2)
    expect(nextIndex(5, -1, 1, -1)).toBe(0)
    expect(nextIndex(5, 4, 1)).toBe(4)
    expect(nextIndex(5, 0, -1)).toBe(0)
  })
})

describe('列の数', () => {
  afterEach(() => vi.unstubAllGlobals())
  const screen = (mouse: boolean, em: number) =>
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: mouse && em >= Number(/min-width: (\d+)em/.exec(q)?.[1] ?? 0) }) })

  it('iPhone と iPad では、幅が広くても1枚', () => {
    screen(false, 100)
    expect([isDesktop(), deskMode()]).toEqual([false, 'one'])
  })

  it('マウスの画面では、幅で1・2・3に分かれる', () => {
    const modes = [24, 40, 64].map((em) => (screen(true, em), deskMode()))
    expect(modes).toEqual(['one', 'two', 'three'])
    expect(TWO.startsWith(DESKTOP) && THREE.startsWith(DESKTOP)).toBe(true)
  })

  it('名前に、キーを添える', () => {
    expect([tip('検索', '/'), tip('戻る')]).toEqual(['検索（/）', '戻る'])
  })
})
