// 舞台（pattern.stage）。画面を押して話す。1本の線、右に字幕、左にいま見ているアプリ。
// 送る・投稿する・足す・返事する・見せるは、必ずボタンを押して決める。声の「はい」では実行しない（flow.act）。

import { Agent, type Ask, type Result } from '../lib/agent'
import { AiError, COMPANIES, forgetAccess, openAccess, hasAccess, transcribe, type Access } from '../lib/ai'
import { button, h, replaceChildren } from '../lib/dom'
import { AGGREGATORS, pool, publish, query } from '../lib/relays'
import { keys, sign, signOut } from '../lib/keys'
import { See } from '../lib/see'
import { APPS, Twig, type AppId } from '../lib/twig'
import { isWarm, unlock } from '../lib/unlock'
import { hush, listen, speak, wakeAudio, type Listening } from '../lib/voice'
import { confirmSheet, homeScreenNotice, isUserCancel } from './common'
import { keySheet, openSettings } from './settings'
import { Wave, type Mood } from './wave'

const SAY = {
  idle: '押して話す',
  key: '押して始める',
  noVoice: '聞き取れませんでした。',
  noMic: 'マイクを使えません。文字で話しかけられます。',
  locked: '鍵を開けませんでした。もう一度お試しください。',
  press: '画面のボタンで決めてください。',
  empty: 'うまく答えられませんでした。もう一度お試しください。',
  stopped: 'やめました。',
}
const ERROR: Record<string, string> = {
  auth: 'AIのキーが使えません。設定で確かめてください。',
  limit: 'AIの会社の上限に届いています。少し待ってください。',
  network: 'AIにつながりませんでした。もう一度お試しください。',
  other: 'AIがうまく答えられませんでした。もう一度お試しください。',
}
const YES = /^(はい|うん|ええ|送って|お願い(します)?|それで(いい|お願い)?|OK|オッケー|いいよ|大丈夫|投稿して|追加して|見せて|見せる)[。！!]*$/i
const NO = /^(いいえ|やめて|やめる|やめ|キャンセル|だめ|いらない)[。！!]*$/

/** AIの失敗を、画面の1文にする。 */
export function errorText(kind: string, detail = ''): string {
  const s = `${kind} ${detail}`.toLowerCase()
  if (/auth|\b40[13]\b/.test(s)) return ERROR.auth!
  if (/rate|credit|quota|\b429\b/.test(s)) return ERROR.limit!
  if (/network|offline|http 0\b/.test(s)) return ERROR.network!
  return ERROR.other!
}

export function stage(me: string, onSignedOut: () => void) {
  document.body.dataset.screen = 'stage'
  const see = new See(me)
  let access: Access | null = null
  let agent: Agent | null = null
  let ear: Listening | null = null
  let asks: Ask[] = []
  let mood: Mood = 'idle'
  /** 進むと、前の返事や読み上げは捨てる */
  let turn = 0

  const twig = new Twig(me, {
    query,
    publish,
    reachable: async (relay) => {
      try {
        await pool.ensureRelay(relay, { connectionTimeout: 5000 })
        return true
      } catch {
        return false
      }
    },
    sign,
    signer: keys as never,
    now: () => Math.floor(Date.now() / 1000),
  })

  const canvas = h('canvas', { class: 'wave', 'aria-hidden': 'true' })
  const press = button({ class: 'press', 'aria-label': '話す' })
  const whoAi = h('div', { class: 'who who-ai' }, 'AI AGENT')
  const whoYou = h('div', { class: 'who who-you' }, 'YOU')
  const textAi = h('p', {})
  const ai = h('div', { class: 'sub sub-ai', 'aria-live': 'polite' }, textAi)
  const you = h('p', { class: 'sub sub-you' })
  const apps = h('div', { class: 'apps', 'aria-hidden': 'true' })
  const pick = h('div', { class: 'pick' })
  const settings = button({ class: 'corner corner-left' }, '設定')
  const toText = button({ class: 'corner corner-right' }, '文字')
  const words = h('input', { type: 'text', placeholder: '話しかける', 'aria-label': '話しかける', autocomplete: 'off', enterkeyhint: 'send' })
  const closeText = button({}, '閉じる')
  const bar = h('form', { class: 'talk-bar', hidden: true }, closeText, words, h('button', { type: 'submit', class: 'strong' }, '聞く'))
  replaceChildren(
    document.getElementById('app')!,
    h('main', { class: 'stage' }, canvas, press, whoAi, ai, apps, pick, you, whoYou, settings, toText, bar, homeScreenNotice()),
  )
  const wave = new Wave(canvas)

  // ── 画面 ─────────────────────────────

  function setMood(m: Mood) {
    mood = m
    wave.set(m)
    const youTurn = m === 'listening'
    whoYou.classList.toggle('on', youTurn)
    whoAi.classList.toggle('on', m === 'speaking')
    you.classList.toggle('dim', !youTurn && m !== 'thinking')
    ai.classList.toggle('dim', m !== 'speaking')
    press.setAttribute('aria-label', { idle: '話す', listening: '話し終える', thinking: 'やめる', speaking: '止めて話す' }[m])
  }
  const idleText = () => (hasAccess(me) ? SAY.idle : SAY.key)
  function rest(message?: string) {
    setMood('idle')
    you.textContent = idleText()
    if (asks.length) showAsk()
    else if (message) replaceChildren(pick, h('p', { class: 'small', role: 'status' }, message))
  }
  function showApp(id: AppId) {
    if (apps.querySelector(`[data-app="${id}"]`)) return
    apps.append(h('span', { 'data-app': id }, APPS[id].name, h('img', { src: `/apps/${APPS[id].icon}.webp`, alt: '', width: 44, height: 44 })))
  }

  /** 確認。1つずつ出す。 */
  function showAsk() {
    const ask = asks[0]
    if (!ask || !agent) return replaceChildren(pick)
    let head: string, body: string | null, yes: string
    if (ask.name === 'look') {
      const app = ask.args.app as AppId
      const closed = !see.can(app)
      head = closed ? `${APPS[app].name}を${COMPANIES[access!.company].name}に見せますか？` : `${APPS[app].name}を開きますか？`
      body = null
      yes = closed ? '見せる' : '開く'
    } else {
      const plan = agent.planOf(ask)
      if (!plan) return void decide(false)
      ;({ head, body, yes } = plan)
    }
    replaceChildren(
      pick,
      h('p', { class: body ? 'small' : null }, head),
      body ? h('p', { class: 'body' }, body) : null,
      h('div', { class: 'choices' }, button({ class: 'main', onclick: () => void decide(true) }, yes), button({ onclick: () => void decide(false) }, 'やめる')),
    )
  }

  // ── 話す ─────────────────────────────

  async function say(text: string) {
    const my = ++turn
    setMood('speaking')
    textAi.textContent = ''
    const chars = [...text]
    let shown = 0
    let timer: ReturnType<typeof setInterval> | undefined
    const reveal = (ms: number) => {
      timer ??= setInterval(() => {
        if (my !== turn || shown >= chars.length) return clearInterval(timer)
        const c = chars[shown++]!
        textAi.textContent += c
        ai.scrollTop = ai.scrollHeight
        wave.say(c)
      }, ms)
    }
    const spoken = await speak(text, () => my === turn && reveal(120))
    if (my !== turn) return clearInterval(timer)
    if (!spoken) {
      reveal(46)
      await new Promise((r) => setTimeout(r, (chars.length - shown) * 46 + 200))
      if (my !== turn) return clearInterval(timer)
    }
    clearInterval(timer)
    textAi.textContent = text
    rest()
    ai.classList.remove('dim')
  }

  // ── 考える ─────────────────────────────

  async function work(job: () => Promise<Result>) {
    const my = ++turn
    asks = []
    replaceChildren(pick)
    setMood('thinking')
    let r: Result
    try {
      r = await job()
    } catch (e) {
      r = { state: 'error', kind: e instanceof AiError ? `http ${e.status}` : isUserCancel(e) ? 'cancel' : 'other', detail: '' }
    }
    if (my !== turn) return
    if (r.state === 'confirm') {
      asks = r.asks
      return rest()
    }
    if (r.state === 'error') return rest(r.kind === 'cancel' ? SAY.locked : errorText(r.kind, r.detail))
    await say(plain(r.text) || SAY.empty)
  }

  function submit(text: string) {
    text = text.trim().slice(0, 1000)
    if (!text) return rest(SAY.noVoice)
    you.textContent = text
    if (asks.length && NO.test(text)) return void decide(false)
    if (asks.length && YES.test(text)) return void say(SAY.press)
    replaceChildren(apps)
    void work(() => agent!.prompt(text))
  }

  async function decide(yes: boolean) {
    const ask = asks.shift()
    if (!ask || !agent) return
    hush()
    wakeAudio()
    if (!yes) return void work(() => agent!.answer(ask.id, false))
    const app = ask.name === 'look' ? (ask.args.app as AppId) : null
    // 署名と、鍵の要る中身は、この押した処理の中で Face ID を開く
    const needsKey = (app === null || APPS[app].locked) && !isWarm()
    const opened = needsKey ? unlock() : Promise.resolve()
    const my = ++turn
    replaceChildren(pick)
    setMood('thinking')
    try {
      await opened
    } catch {
      if (my !== turn) return
      asks.unshift(ask)
      return rest()
    }
    if (my !== turn) return
    if (app) see.once(app)
    void work(() => agent!.answer(ask.id, true))
  }

  // ── 聞く ─────────────────────────────

  /** 押した処理の中で呼ぶ。キーを開いて、AIを用意する。 */
  async function ready(): Promise<boolean> {
    if (agent) return true
    if (!hasAccess(me)) {
      const got = await keySheet(me, null)
      if (got) use(got)
      rest()
      return false
    }
    setMood('thinking')
    const my = ++turn
    try {
      if (!isWarm()) await unlock()
      const got = await openAccess(me)
      if (my !== turn) return false
      if (!got) throw new Error('no access')
      use(got)
      return true
    } catch {
      if (my === turn) rest(SAY.locked)
      return false
    }
  }
  function use(a: Access) {
    agent?.stop()
    access = a
    asks = []
    agent = new Agent(a, twig, { open: (app) => see.can(app) && (!APPS[app].locked || isWarm()), looking: showApp })
  }

  async function talk() {
    hush()
    wakeAudio()
    if (!(await ready())) return
    const my = ++turn
    if (!asks.length) replaceChildren(pick)
    you.textContent = '…'
    setMood('listening')
    let wav: Blob | null
    try {
      const mine = await listen((f) => my === turn && wave.hear(f))
      if (my !== turn) return mine.cancel()
      ear = mine
      wav = await mine.done
    } catch {
      if (my === turn) openText(SAY.noMic)
      return
    }
    ear = null
    if (my !== turn) return
    if (!wav) return rest(SAY.noVoice)
    setMood('thinking')
    try {
      const text = await transcribe(access!, wav)
      if (my === turn) submit(text)
    } catch (e) {
      if (my === turn) rest(errorText(e instanceof AiError ? `http ${e.status}` : 'network'))
    }
  }

  function stop() {
    turn++
    hush()
    ear?.cancel()
    ear = null
    if (mood === 'thinking') {
      agent?.stop()
      asks = []
    }
  }

  function openText(message?: string) {
    bar.hidden = false
    settings.hidden = toText.hidden = true
    rest(message)
  }

  press.addEventListener('click', () => {
    if (mood === 'listening') return ear ? ear.stop() : (stop(), rest())
    if (mood === 'thinking') return stop(), rest(SAY.stopped)
    void talk()
  })
  toText.addEventListener('click', () => {
    stop()
    openText()
    words.focus()
  })
  closeText.addEventListener('click', () => {
    bar.hidden = true
    settings.hidden = toText.hidden = false
  })
  bar.addEventListener('submit', async (e) => {
    e.preventDefault()
    const text = words.value.trim()
    if (!text || mood === 'thinking') return
    hush()
    wakeAudio()
    if (!(await ready())) return
    words.value = ''
    submit(text)
  })
  settings.addEventListener('click', () => {
    stop()
    rest()
    openSettings({
      me,
      see,
      access,
      onKey: () => void changeKey(),
      onForgetKey: async () => {
        if (!(await confirmSheet(null, 'キーを消す', true))) return
        dropAgent()
        forgetAccess(me)
        rest()
      },
      onSignOut: async () => {
        if (!(await confirmSheet('この端末のAIのキーも消えます。', 'サインアウト'))) return
        leave()
        forgetAccess(me)
        See.forget(me)
        signOut()
        onSignedOut()
      },
    })
  })
  async function changeKey() {
    // いまのキーを開いていないときは、入れ直しとして扱う
    const got = await keySheet(me, access)
    if (got) use(got)
    rest()
  }
  function dropAgent() {
    agent?.stop()
    agent?.clear()
    agent = null
    access = null
    asks = []
  }
  // 画面から離れたら、聞くのも話すのも止める
  const onHide = () => {
    if (document.visibilityState !== 'hidden' || mood === 'idle') return
    stop()
    rest()
  }
  document.addEventListener('visibilitychange', onHide)
  function leave() {
    stop()
    dropAgent()
    wave.destroy()
    document.removeEventListener('visibilitychange', onHide)
  }

  rest()
  if (hasAccess(me)) showExamples()
  // リレーへの最初の接続を先に済ませる（読むだけ）
  void pool.ensureRelay(AGGREGATORS[0]!).catch(() => {})

  function showExamples() {
    replaceChildren(
      pick,
      h(
        'div',
        { class: 'examples' },
        ['あしたの予定は？', '招待状は届いてる？', 'みんな何してる？'].map((t) =>
          button(
            {
              onclick: async () => {
                wakeAudio()
                if (await ready()) submit(t)
              },
            },
            t,
          ),
        ),
      ),
    )
  }
}

const plain = (t: string) => t.replace(/[*_#`>]+/g, '').replace(/\s*\n+\s*/g, ' ').trim()
