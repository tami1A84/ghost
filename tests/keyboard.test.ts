// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { keepFocusedVisible, viewportFit } from '../src/lib/keyboard'

describe('キーボードとシート', () => {
  it('キーボードの分と見えている高さ。拡大中は合わせない', () => {
    expect(viewportFit({ height: 500, offsetTop: 0, scale: 1 }, 844)).toEqual({ kb: 344, height: 500, top: 0 })
    expect(viewportFit({ height: 500, offsetTop: 120, scale: 1 }, 844)).toEqual({ kb: 224, height: 500, top: 120 })
    expect(viewportFit({ height: 844, offsetTop: 0, scale: 1 }, 844)?.kb).toBe(0)
    expect(viewportFit({ height: 400, offsetTop: 0, scale: 2 }, 844)).toBeNull()
  })

  it('見出しの上に隠れた入力欄を、見出しのすぐ下まで戻す', () => {
    document.body.innerHTML = '<dialog open class="sheet"><div class="sheet-head" style="position: sticky">見出し</div><input id="t"></dialog>'
    const sheet = document.querySelector('dialog')!
    const head = sheet.querySelector<HTMLElement>('.sheet-head')!
    const input = sheet.querySelector('input')!
    Object.defineProperty(sheet, 'scrollHeight', { value: 900 })
    Object.defineProperty(sheet, 'clientHeight', { value: 400 })
    Object.defineProperty(head, 'offsetHeight', { value: 50 })
    sheet.getBoundingClientRect = () => ({ top: 100, bottom: 500, height: 400 }) as DOMRect
    input.getBoundingClientRect = () => ({ top: 60, bottom: 104, height: 44 }) as DOMRect
    sheet.scrollTop = 200
    input.focus()
    keepFocusedVisible(document)
    expect(sheet.scrollTop).toBe(200 + (60 - (100 + 50 + 8)))
  })
})
