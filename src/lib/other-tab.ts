// ほかのタブでのサインアウトを、このタブにも伝える（共通部品、foundation.family）。@twig のアプリで同じ中身。
// サインインの記録（localStorage）が、このタブで開いている人のものでなくなったら、読み直す。
// 読み直すと、メモリの鍵と画面の中身が消え、記録のとおりの画面（なければ初回の画面）から始まる。

/** パスキーの鍵の記録（nosskey-sdk の初期値）と、署名アプリ・拡張機能の記録（signer.ts）。 */
const SLOTS = ['atwig:signer', 'nosskey_keyinfo']

function storedPubkey(): string | null {
  for (const slot of SLOTS) {
    try {
      const v = JSON.parse(localStorage.getItem(slot) ?? 'null') as { pubkey?: unknown } | null
      if (typeof v?.pubkey === 'string') return v.pubkey
    } catch {
      /* 壊れた記録は、ないものとする */
    }
  }
  return null
}

/** me：このタブで開いている人の公開鍵（サインインしていなければ null）。reload には、いま記録にある人（サインアウトなら null）を渡す。 */
export function watchOtherTabs(me: () => string | null, reload: (next: string | null) => void = () => location.reload()) {
  window.addEventListener('storage', (e) => {
    if (e.key !== null && !SLOTS.includes(e.key)) return
    const now = me()
    const next = storedPubkey()
    if (now && next !== now) reload(next)
  })
}
