// デスクトップの隅の小窓（foundation.desktop「隅の小窓」）。/corner で開くと、同じ舞台を小さな吹き出しの形で出す。
// 呼ぶのは、Omarchy の隅のダチョウ（tami1A84/-twig-pulgin の atwig.ghost）。やり取りは次の2つだけで、声・キー・話の中身は渡さない。
//   受け取る：ダチョウを押すか「ねえねえ」と呼ぶと、このウインドウにだけ届くキー
//     Pause              呼ぶ。鍵は、いつもの60秒で消える
//     Ctrl+Pause         呼ぶ。ダチョウが画面のロックを見張っている。このときだけ、鍵をロックまで開けておく（keys.ts）
//     Ctrl+Alt+Pause     同じ。ただし、前に呼んだあとロックしたか、見張りが切れていた。持っている鍵を捨ててから始める
//     Shift+Pause        終える
//     Shift+Alt+Pause    画面をロックした。終えて、鍵も捨てる
//   知らせる：ウインドウの題。「ゴースト・」のあとの1語で、いまの様子だけを伝える。ダチョウはこれを見て動く。
//     鍵をロックまで開けて持っているあいだは、終わりに「 鍵」が付く。ロックしても消えなければ、ダチョウが小窓ごと閉じる

/** title に出す1語。変えるときは、-twig-pulgin の Service.qml も一緒に変える */
const WORDS = {
  idle: '待機',
  listening: '聞いています',
  thinking: '考えています',
  speaking: '話しています',
  /** 確認が出ていて、答えを待っている */
  ask: '確認',
  /** パスキー、キーの入力、文字の入力など、画面で操作してもらうところ */
  open: '操作',
} as const
export type CornerState = keyof typeof WORDS

export const isCorner = (path = location.pathname) => path === '/corner'

/** 題。held は、鍵をロックまで開けて持っているか。 */
export const cornerTitle = (state: CornerState, held = false) => `ゴースト・${WORDS[state]}${held ? ' 鍵' : ''}`

/** いまの様子を、題と、見た目（corner.css）に出す。 */
export function showCorner(state: CornerState, held = false) {
  document.documentElement.dataset.corner = state
  const title = cornerTitle(state, held)
  if (document.title !== title) document.title = title
}

type Pressed = Pick<KeyboardEvent, 'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'isTrusted' | 'repeat'>
/** call は呼ぶ、end は終える、lock は画面のロック。guarded はロックを見張っている、fresh は前の鍵を捨てる。 */
export interface CornerSign {
  what: 'call' | 'end' | 'lock'
  guarded: boolean
  fresh: boolean
}
/** ダチョウからの合図。ページの中で作られた偽のキーには応えない。 */
export function cornerKey(e: Pressed): CornerSign | null {
  if (!e.isTrusted || e.repeat || e.code !== 'Pause') return null
  if (e.shiftKey) return { what: e.altKey ? 'lock' : 'end', guarded: false, fresh: false }
  return { what: 'call', guarded: e.ctrlKey, fresh: e.altKey }
}
