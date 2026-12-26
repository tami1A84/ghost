// 「これ」が指すもの。隅の小窓から、呼ばれる直前に開いていた @twig の画面をたずねる（flow.see「いま開いている画面」）。
// 各アプリの here.html を見えない枠に置き、同じブラウザで開いているそのアプリの窓に聞いてもらう。サーバーにもリレーにも送らない。
// 分かるのは、どのアプリの、どの人との会話か・どの投稿か、だけ。中身は twig.ts が、見せてよいか確かめたあとに読む。
// 答える側は、各アプリの public/here.js（ポストは here.js）と lib の here。答えの形は、そちらと揃える。

import type { AppId } from './twig'

/** たずねる先。アプリを足すときは、vercel.json の frame-src と KINDS にも足す */
export const HOMES = { messages: 'https://message.atwig.xyz', posts: 'https://post.atwig.xyz' } as const
export type HomeId = keyof typeof HOMES
const KINDS: Record<HomeId, Place['kind']> = { messages: 'person', posts: 'post' }

/** 開いている画面。id がなければ、一覧などを開いていて、どれとは言えない */
export interface Place {
  app: AppId & HomeId
  kind: 'person' | 'post'
  id: string | null
}
export interface Answer extends Place {
  /** いま、その窓を使っている */
  focused: boolean
  /** その窓から離れた時刻 */
  left: number
}

/** 離れてからこの小窓に来るまでが、これより長ければ、あいだに別の窓を使っている */
const NEXT_MS = 1_000
/** 枠の用意と、答えを待つ長さ */
const READY_MS = 2_000
const ANSWER_MS = 300

/**
 * いま使っている窓か、この小窓に来る直前に使っていた窓。どちらでもなければ null（ほかのアプリを使っている）。
 * came は、この小窓に来た時刻。小窓を使っていなければ 0。
 */
export function placeOf(answers: Answer[], came: number): Place | null {
  const gap = (a: Answer) => Math.abs(came - a.left)
  const best = answers.find((a) => a.focused) ?? (came ? answers.filter((a) => a.left && gap(a) <= NEXT_MS).sort((a, b) => gap(a) - gap(b))[0] : undefined)
  return best ? { app: best.app, kind: best.kind, id: best.id } : null
}

/** 枠から届いたもの。形が違うもの、別の人でサインインしている画面のものは使わない。 */
export function readAnswer(app: HomeId, raw: unknown, ask: string, me: string): Answer | null {
  const v = (raw as { here?: Record<string, unknown> } | null)?.here
  if (!v || typeof v !== 'object' || v.ask !== ask || v.me !== me) return null
  const known = v.kind === KINDS[app] && typeof v.id === 'string' && /^[0-9a-f]{64}$/.test(v.id)
  return { app, kind: KINDS[app], id: known ? (v.id as string) : null, focused: v.focused === true, left: typeof v.left === 'number' ? v.left : 0 }
}

interface Frame {
  app: HomeId
  el: HTMLIFrameElement
  /** 取り次ぐ用意ができた */
  ready: Promise<true>
  /** 読み込みは終わった（つながらない、here.html がないときも） */
  loaded: boolean
}

const wait = (ms: number) => new Promise<false>((r) => setTimeout(() => r(false), ms))

export class Here {
  private frames: Frame[] = []
  private readonly off = new AbortController()
  /** この小窓に来た時刻。パスキーの確認などから戻ったときは、来たことにしない */
  private came = document.hasFocus() ? Date.now() : 0
  private own = false

  /** busy は、パスキーの確認やシートなど、この小窓の用事で窓が替わるとき true。 */
  constructor(
    private readonly me: string,
    busy: () => boolean,
  ) {
    const { signal } = this.off
    window.addEventListener('blur', () => (this.own = busy()), { signal })
    window.addEventListener('focus', () => {
      if (!this.own) this.came = Date.now()
      this.own = false
    }, { signal })
  }

  /** 枠を用意する。サインインとキーが済んでから、1回だけ。 */
  open() {
    if (this.frames.length) return
    this.frames = (Object.keys(HOMES) as HomeId[]).map((app) => {
      const el = document.createElement('iframe')
      el.hidden = true
      el.tabIndex = -1
      el.setAttribute('aria-hidden', 'true')
      el.setAttribute('sandbox', 'allow-scripts allow-same-origin')
      el.referrerPolicy = 'no-referrer'
      const ready = new Promise<true>((resolve) =>
        this.hear(app, el, (data) => (data as { ready?: unknown } | null)?.ready === true && resolve(true), this.off.signal),
      )
      const frame: Frame = { app, el, ready, loaded: false }
      el.addEventListener('load', () => (frame.loaded = true))
      el.src = `${HOMES[app]}/here.html`
      document.body.append(el)
      return frame
    })
  }

  /** 終えた。次に来たときは、来た時刻を測り直す。 */
  rest() {
    this.own = false
  }

  /** その枠から届いたものだけを受け取る。 */
  private hear(app: HomeId, el: HTMLIFrameElement, take: (data: unknown) => void, signal: AbortSignal) {
    window.addEventListener('message', (e) => {
      if (e.origin === HOMES[app] && e.source && e.source === el.contentWindow) take(e.data)
    }, { signal })
  }

  /** 開いている画面をたずねる。 */
  async find(): Promise<Place | null> {
    this.open()
    const ask = crypto.randomUUID()
    const answers: Answer[] = []
    const done = new AbortController()
    await Promise.all(
      this.frames.map(async (frame) => {
        const { app, el } = frame
        if (!(await Promise.race([frame.ready, wait(READY_MS)]))) {
          // 読み込みに失敗していたら、次にたずねるときのために読み直す
          if (frame.loaded) el.src = `${HOMES[app]}/here.html`
          return
        }
        this.hear(app, el, (data) => {
          const a = readAnswer(app, data, ask, this.me)
          if (a) answers.push(a)
        }, done.signal)
        el.contentWindow?.postMessage({ ask }, HOMES[app])
        await wait(ANSWER_MS)
      }),
    )
    done.abort()
    return placeOf(answers, document.hasFocus() ? this.came : 0)
  }

  close() {
    this.off.abort()
    for (const f of this.frames) f.el.remove()
    this.frames = []
  }
}
