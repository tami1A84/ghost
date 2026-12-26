// パソコンの画面かどうかと、列の数（foundation.desktop）。
// マウスやトラックパッドで使う画面だけ。iPhone と iPad は、ここの条件に当たらない。
export const DESKTOP = '(hover: hover) and (pointer: fine)'
export const TWO = `${DESKTOP} and (min-width: 40em)`
export const THREE = `${DESKTOP} and (min-width: 64em)`

const matches = (query: string) => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches

/** マウスとキーボードで使う画面か（幅は問わない）。 */
export const isDesktop = () => matches(DESKTOP)
/** 並べる列の数。one は iPhone と同じ1枚。 */
export const deskMode = (): 'one' | 'two' | 'three' => (matches(THREE) ? 'three' : matches(TWO) ? 'two' : 'one')

/** ウインドウの幅が変わって、列の数が変わったとき。 */
export function onDeskChange(fn: () => void) {
  for (const query of [DESKTOP, TWO, THREE]) window.matchMedia(query).addEventListener('change', fn)
}

/** 名前に、パソコンのキーを添える（title）。 */
export const tip = (label: string, key?: string) => (key ? `${label}（${key}）` : label)
