// パソコンのキーボード（foundation.desktop）。使うのは、↑↓・Enter・Esc・/・n だけ。
// Enter は、選んでいる行（リンクかボタン）を開く、ブラウザの動きのまま。Esc でシートやメニューを閉じるのも、ブラウザの動きのまま。

const TYPING = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea, select, video, [contenteditable="true"]'

export type Action = 'next' | 'prev' | 'back' | 'search' | 'create' | 'leave'
type Pressed = Pick<KeyboardEvent, 'key'> & Partial<Pick<KeyboardEvent, 'defaultPrevented' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey'>>

/** 押したキーから、することを決める。何もしないときは null。covered は、シートやメニューが開いているとき。 */
export function actionFor(event: Pressed, { typing = false, covered = false } = {}): Action | null {
  if (covered || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return null
  if (typing) return event.key === 'Escape' ? 'leave' : null
  switch (event.key) {
    case 'ArrowDown':
      return 'next'
    case 'ArrowUp':
      return 'prev'
    case 'Escape':
      return 'back'
    case '/':
      return 'search'
    case 'n':
      return 'create'
    default:
      return null
  }
}

/** 次に選ぶ行の番号。何も選んでいないときは start（見えている最初の行）から。端では止まる。 */
export function nextIndex(length: number, current: number, delta: number, start = 0): number {
  if (length === 0) return -1
  if (current < 0) return Math.min(Math.max(start, 0), length - 1)
  return Math.min(Math.max(current + delta, 0), length - 1)
}

export interface Shortcuts {
  /** ↑↓ で選ぶ行のある場所と、行のセレクター。無い画面では null を返し、↑↓ はスクロールに任せる。 */
  list?: () => { area: ParentNode; rows: string } | null
  /** 選んだ行を、となりの列にそのまま開くか。 */
  opens?: () => boolean
  /** 押すボタンや入力欄。無ければ、そのキーは何もしない。 */
  back?: () => HTMLElement | null
  search?: () => HTMLElement | null
  create?: () => HTMLElement | null
  /** 開いているあいだ、キーを取らないもの（シート、メニュー）。 */
  covers?: string
}

export function startShortcuts({ list, opens, back, search, create, covers = 'dialog[open], [popover]' }: Shortcuts) {
  const move = (delta: 1 | -1): boolean => {
    const found = list?.()
    if (!found) return false
    const rows = [...found.area.querySelectorAll<HTMLElement>(found.rows)]
    const focused = rows.indexOf(document.activeElement as HTMLElement)
    const current = focused >= 0 ? focused : rows.findIndex((row) => row.getAttribute('aria-current') === 'true')
    const visible = rows.findIndex((row) => row.getBoundingClientRect().top >= 0)
    const row = rows[nextIndex(rows.length, current, delta, visible)]
    if (!row) return false
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
    if (opens?.() && row.getAttribute('aria-current') !== 'true') row.click()
    return true
  }
  const press = (el: HTMLElement | null | undefined): boolean => {
    el?.click()
    return !!el
  }
  const run = (action: Action, target: Element): boolean => {
    if (action === 'next') return move(1)
    if (action === 'prev') return move(-1)
    if (action === 'back') return press(back?.())
    if (action === 'create') return press(create?.())
    if (action === 'leave') {
      ;(target as HTMLElement).blur()
      return true
    }
    const field = search?.()
    if (field instanceof HTMLInputElement) {
      field.focus()
      field.select()
      return true
    }
    return press(field)
  }
  document.addEventListener('keydown', (event) => {
    const target = event.target instanceof Element ? event.target : document.body
    const action = actionFor(event, { typing: target.matches(TYPING), covered: !!document.querySelector(covers) })
    if (action && run(action, target)) event.preventDefault()
  })
}
