// キーボードとシート（共通部品、foundation.family の「画面と端末」）。
// iPhone の Safari は、キーボードが出てもレイアウトの高さを変えず、入力欄を見せようとシートの中や画面を先にずらす。
// そこで、見えている場所（visualViewport）を CSS の変数に入れ（シートの下端をキーボードのすぐ上に、高さを見えている範囲に）、
// シートが縮んだあとと、キーボードが出きったあとに、フォーカスした入力欄がシートの見出しの下に見えるようにスクロールを直す。
// 同じ部品を持つアプリ（メッセージ・リレー・カレンダー）は同じ中身にする。

export interface Fit {
  /** シートの下端を上げる量（キーボードの高さ）。px */
  kb: number
  /** 見えている高さ。px */
  height: number
  /** 見えている場所の上端（Safari が画面を押し上げた分）。px */
  top: number
}

type Viewport = { height: number; offsetTop: number; scale: number }

/** キーボードの分と、見えている高さ。ピンチで拡大しているときは合わせない。 */
export function viewportFit(vv: Viewport | null | undefined, innerHeight: number): Fit | null {
  if (!vv || vv.scale !== 1) return null
  return { kb: Math.max(0, Math.round(innerHeight - vv.offsetTop - vv.height)), height: Math.floor(vv.height), top: Math.round(vv.offsetTop) }
}

const FIELD = 'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable="true"]'

/** フォーカスした入力欄が、開いているシートの中で見えるようにスクロールを直す（見出しが張り付いていれば、その下）。 */
export function keepFocusedVisible(doc: Document = document) {
  const el = doc.activeElement as HTMLElement | null
  if (!el || !el.matches(FIELD)) return
  const sheet = el.closest<HTMLElement>('dialog[open]')
  if (!sheet || sheet.scrollHeight <= sheet.clientHeight) return
  const view = doc.defaultView ?? window
  const head = sheet.querySelector<HTMLElement>(':scope > .sheet-head')
  const headH = head && view.getComputedStyle(head).position === 'sticky' ? head.offsetHeight : 0
  const gap = parseFloat(view.getComputedStyle(doc.documentElement).getPropertyValue('--gap-sm')) || 8
  const box = sheet.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  const visibleTop = box.top + headH + gap
  const visibleBottom = Math.min(box.bottom, (view.visualViewport?.offsetTop ?? 0) + (view.visualViewport?.height ?? view.innerHeight)) - gap
  if (r.top < visibleTop || r.height > visibleBottom - visibleTop) sheet.scrollTop += r.top - visibleTop
  else if (r.bottom > visibleBottom) sheet.scrollTop += r.bottom - visibleBottom
}

/**
 * 見えている場所が変わるたびに、ルートに --kb・--vv-h・--vv-top・--safe-bottom-open を入れ、
 * data-keyboard を付け外しし、フォーカスした入力欄を見える位置に戻す。起動時に一度だけ呼ぶ。
 */
export function followKeyboard(win: Window = window) {
  const vv = win.visualViewport
  const doc = win.document
  const root = doc.documentElement
  const settle = () => win.requestAnimationFrame(() => keepFocusedVisible(doc))
  const apply = () => {
    const fit = viewportFit(vv, win.innerHeight)
    const kb = fit?.kb ?? 0
    root.style.setProperty('--kb', `${kb}px`)
    if (fit) root.style.setProperty('--vv-h', `${fit.height}px`)
    else root.style.removeProperty('--vv-h')
    root.style.setProperty('--vv-top', `${fit?.top ?? 0}px`)
    // キーボードが出ている間は、下のセーフエリアの余白は要らない
    root.style.setProperty('--safe-bottom-open', kb > 0 ? '0px' : 'var(--safe-bottom)')
    if (kb > 0) root.dataset.keyboard = ''
    else delete root.dataset.keyboard
    settle()
  }
  vv?.addEventListener('resize', apply)
  vv?.addEventListener('scroll', apply)
  doc.addEventListener('focusin', () => {
    settle()
    // キーボードが出きったあとにも、もう一度
    win.setTimeout(() => keepFocusedVisible(doc), 350)
  })
  apply()
}
