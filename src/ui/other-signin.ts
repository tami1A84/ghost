// 隠した入り口（flow.signin）。初回の画面の、ボタンのないところを続けて5回押すと出る。
// 「Nostr Login」（署名アプリ、NIP-46）と「拡張機能（NIP-07）」。@twig の家族で同じ形・順・言葉（共通部品のコピー）。

import { button, h, replaceChildren } from '../lib/dom'
import { SIGNER_TEXT, signInWithApp, signInWithExtension, watchSigner } from '../lib/signer'
import { errorSheet, openSheet, type Sheet } from './common'

/** 続けて押す回数と、次を押すまでの長さ。これより空いたら、1回目から数え直す。 */
const TAPS = 5
const GAP_MS = 700
const TITLE = 'ほかの方法ではじめる'
const FAILED = 'サインインできませんでした。もう一度お試しください。'

/** 初回の画面を続けて押したら開く。ボタンを押した分は数えない。 */
export function hiddenDoor(screen: HTMLElement, onDone: (pubkey: string) => void) {
  let count = 0
  let last = -Infinity
  screen.addEventListener('click', (e) => {
    if ((e.target as Element).closest('button')) return void (count = 0)
    const at = performance.now()
    count = at - last < GAP_MS ? count + 1 : 1
    last = at
    if (count < TAPS) return
    count = 0
    otherSheet(onDone)
  })
}

function otherSheet(onDone: (pubkey: string) => void) {
  const s = openSheet({ title: TITLE })
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  const extension = button({ class: 'secondary' }, '拡張機能（NIP-07）')
  extension.addEventListener('click', () => void enter(s, extension, error, signInWithExtension, onDone))
  replaceChildren(s.body, error, button({ class: 'primary', onclick: () => appStep(s, onDone) }, 'Nostr Login'), extension)
}

/** 署名アプリの接続先を入れる。 */
function appStep(s: Sheet, onDone: (pubkey: string) => void) {
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  // 接続先は、1回だけ使える合い言葉を含むことがあるので、端末に覚えさせない
  const to = h('input', {
    type: 'text',
    inputmode: 'url',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'go',
    placeholder: 'bunker://…',
    'aria-label': '接続先',
    class: 'field mono',
  })
  const go = button({ class: 'primary' }, 'サインイン')
  const submit = () => {
    if (go.disabled) return
    if (!to.value.trim()) return void (error.textContent = SIGNER_TEXT.badAddress)
    void enter(s, go, error, () => signInWithApp(to.value), onDone)
  }
  go.addEventListener('click', submit)
  to.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) submit()
  })
  replaceChildren(s.body, error, to, go)
  to.focus()
}

async function enter(s: Sheet, pressed: HTMLButtonElement, error: HTMLElement, signIn: () => Promise<string>, onDone: (pubkey: string) => void) {
  error.textContent = ''
  pressed.disabled = true
  try {
    const pubkey = await signIn()
    // 待っているあいだにシートを閉じていても、許可したのは自分なので、そのまま入る
    s.close()
    onDone(pubkey)
  } catch (e) {
    const text = (e as Error | null)?.message ?? ''
    error.textContent = Object.values(SIGNER_TEXT).includes(text) ? text : FAILED
  } finally {
    pressed.disabled = false
  }
}

/** 拡張機能・署名アプリでうまくいかなかった理由と、署名アプリの確認のページ。起動のときに1回呼ぶ。 */
export function followSigner() {
  let shown = ''
  watchSigner({
    tell(text) {
      // 同じ1文を重ねない
      if (shown === text && document.querySelector('dialog[open]')) return
      shown = text
      errorSheet(text)
    },
    openPage(url) {
      const s = openSheet({ label: '署名アプリの確認' })
      s.body.append(
        h('p', { class: 'sheet-message' }, '署名アプリの確認が必要です。'),
        h('a', { class: 'primary', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: () => s.close() }, '確認のページを開く'),
        button({ class: 'secondary', onclick: () => s.close() }, 'やめる'),
      )
    },
  })
}
