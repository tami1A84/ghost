// DOM を組み立てる小さな道具。本文やプロフィールは他人が書いたデータなので、
// 文字は必ず textContent で入れる。innerHTML は使わない（foundation.identity）。

type Child = Node | string | null | undefined | false
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2), v as EventListener)
    } else if (k === 'class') {
      el.className = String(v)
    } else if (v === true) {
      el.setAttribute(k, '')
    } else {
      el.setAttribute(k, String(v))
    }
  }
  append(el, children)
  return el
}

export function append(el: Element, children: (Child | Child[])[]) {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue
    el.append(typeof c === 'string' ? document.createTextNode(c) : c)
  }
}

export function clear(el: Element) {
  while (el.firstChild) el.firstChild.remove()
}

export function replaceChildren(el: Element, ...children: (Child | Child[])[]) {
  clear(el)
  append(el, children)
}

/** 押せる要素の共通の属性（platform.safari）。CSS 側の .tap で tap-highlight を消す。 */
export function button(
  attrs: Attrs,
  ...children: (Child | Child[])[]
): HTMLButtonElement {
  return h('button', { type: 'button', ...attrs }, ...children)
}

/** ファイルをダウンロードで端末に保存する（連絡先・ポストと同じ）。 */
export function saveFile(file: File): void {
  const url = URL.createObjectURL(file)
  const a = h('a', { href: url, download: file.name })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
