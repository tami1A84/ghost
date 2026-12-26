// デスクトップの隅の小窓（foundation.desktop「隅の小窓」）。/corner で開くと、同じ舞台を小さな吹き出しの形で出す。
// 呼ぶのは、Omarchy の隅のダチョウ（tami1A84/-twig-pulgin の atwig.ghost）。やり取りは次の2つだけで、声・キー・話の中身は渡さない。
//   受け取る：Pause（呼ぶ）、Shift+Pause（終える）。ダチョウを押すか「ねえねえ」と呼ぶと、このウインドウにだけ届くキー
//   知らせる：ウインドウの題。「ゴースト・」のあとの1語で、いまの様子だけを伝える。ダチョウはこれを見て動く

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

export const cornerTitle = (state: CornerState) => `ゴースト・${WORDS[state]}`

/** いまの様子を、題と、見た目（corner.css）に出す。 */
export function showCorner(state: CornerState) {
  document.documentElement.dataset.corner = state
  const title = cornerTitle(state)
  if (document.title !== title) document.title = title
}

type Pressed = Pick<KeyboardEvent, 'code' | 'shiftKey' | 'isTrusted' | 'repeat'>
/** ダチョウからの合図。ページの中で作られた偽のキーには応えない。 */
export const cornerKey = (e: Pressed): 'call' | 'end' | null =>
  e.isTrusted && !e.repeat && e.code === 'Pause' ? (e.shiftKey ? 'end' : 'call') : null
