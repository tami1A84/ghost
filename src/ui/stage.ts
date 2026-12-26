// 舞台（pattern.stage）。画面を押して話す。1本の線、右に字幕、左にいま見ているアプリ。
// OpenAI のキーなら GPT-Live と話し、アプリのことだけ Agent が引き受ける。Gemini のキーと、つながらないときは1回ずつ聞く（flow.voice）。
// 送る・投稿する・足すなどは、読み上げて確かめてから、ボタンか声の「はい」で決める（オーナーの決定、2026-12-23）。
// 消す・外す・リレーを変える・AIに見せるは、ボタンだけ（flow.act）。

import { Acts, type Plan } from '../lib/acts'
import { Agent, type Ask, type Result } from '../lib/agent'
import { AiError, COMPANIES, forgetAccess, openAccess, hasAccess, startLive, transcribe, type Access } from '../lib/ai'
import { cornerKey, isCorner, showCorner } from '../lib/corner'
import { tip } from '../lib/desk'
import { button, h, replaceChildren } from '../lib/dom'
import { Here } from '../lib/here'
import { Live, MicError, type LiveEnd } from '../lib/live'
import { painter, put } from '../lib/picture'
import { ask as askRelays } from '../lib/reach'
import { hush as hushReader, speak, type Spoken } from '../lib/read'
import { AGGREGATORS, pool, publish, query } from '../lib/relays'
import { hold, isHeld, keys, letGo, openOwn, sign, signOut, unguarded, watchHeld } from '../lib/keys'
import { See } from '../lib/see'
import { actionFor } from '../lib/shortcuts'
import { APPS, searchWords, Twig, type AppId } from '../lib/twig'
import { isWarm, unlock } from '../lib/unlock'
import { listen, wakeAudio, type Listening } from '../lib/voice'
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
  off: '違う読み方をしたかもしれません。画面を見て、ボタンで決めてください。',
  mute: '最後まで読み上げられませんでした。画面を見て、ボタンで決めてください。',
  again: '読み直します。',
  yesNo: '「はい」か「やめて」で答えてください。',
  face: 'Face IDを開くので、画面のボタンを押してください。',
  choose: '写真を選んでください。',
  badPhoto: '写真を読めませんでした。ほかの写真を選んでください。',
  empty: 'うまく答えられませんでした。もう一度お試しください。',
  stopped: 'やめました。',
  live: '話しかけてください。押すと終わります。',
  ready: 'はい、なんでしょう。',
  noLive: 'GPT-Liveにつながらないので、1回ずつ聞きます。',
  calendar: 'iPhoneのカレンダーに追加',
  making: 'カレンダーに入れる準備をしています…',
  noFile: 'iPhoneのカレンダーに入れる準備ができませんでした。',
  long: '10分たったので終わりました。押すと続けられます。',
  lost: '会話が切れました。押すと続けられます。',
}
const ERROR: Record<string, string> = {
  auth: 'AIのキーが使えません。設定で確かめてください。',
  limit: 'AIの会社の上限に届いています。少し待ってください。',
  network: 'AIにつながりませんでした。もう一度お試しください。',
  other: 'AIがうまく答えられませんでした。もう一度お試しください。',
}
/** 声の「はい」：はっきりしたものだけ。句読点と空白を除いて、全体が一致したとき */
const YES = /^(はい)?(はい|お願い(し(ます|たいです))?|それでお願い(します)?|ok|オーケー|オッケー|(送って|投稿して|返信して|追加して|入れて|作って|変えて|付けて|返事して|招いて|参加して)(ください)?)$/i
/** どちらにも取れることば。進めずに、もう一度たずねる */
const VAGUE = /^(うん|ええ|そう(です|だね|ですね)?|いいよ|いいです(よ)?|大丈夫(です)?|結構です|うーん|えっと)$/
const NO = /^(いいえ|いや|やめて(ください)?|やめる|やめます|やめ|キャンセル(して)?|だめ|いらない|送らないで|中止)$/
const bare = (s: string) => s.normalize('NFKC').replace(/[\s、。,.!?！？・]/g, '')
export const answerOf = (said: string): 'yes' | 'no' | 'vague' | null => {
  const s = bare(said)
  return YES.test(s) ? 'yes' : NO.test(s) ? 'no' : VAGUE.test(s) ? 'vague' : null
}

/** 確認の結びの一言。読み上げの最後と、広いウインドウのAIの字幕（本文は確認の側にだけ出す） */
const closing = (plan: Plan) => (plan.choose ? SAY.choose : plan.danger ? SAY.press : plan.ask)

/** 確認を読み上げる文。画面に出したものと同じ中身で、短いIDだけは読まない。 */
export function readout(plan: Plan): string {
  const t = `${plan.head}\n${plan.body}`.replace(/（npub1[^）]*）/g, '').replace(/\s*\n\s*/g, '。').replace(/。+/g, '。')
  return `${t}${/[。？！]$/.test(t) ? '' : '。'}${closing(plan)}`
}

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
  /** 最後まで読み上げた確認。これだけが、声の「はい」で進む */
  let readId: string | null = null
  /** いまの頼みが声で来たか。文字のときは読み上げず、勝手に聞き始めない */
  let byVoice = false
  let mood: Mood = 'idle'
  /** 進むと、前の返事や読み上げは捨てる */
  let turn = 0
  /** GPT-Live との会話。つなぎ始めから、終えるまで */
  let live: Live | null = null
  /** いま引き受けている、GPT-Live から任されたこと */
  let liveId: string | null = null
  /** GPT-Live が、確認をそのまま読めなかった回数。続くときは、はじめから読み上げのモデルに読ませる */
  let misread = 0
  /** このキーでは GPT-Live を使えなかった。開き直すまで、1回ずつ聞く */
  let noLive = false
  /** Agent が働いている（GPT-Live が話しているあいだも続く） */
  let working = false
  /** 決めてもらったことを実行している。途中でやめさせない */
  let acting = false
  /** 実行しているあいだに任された、次のこと */
  let next: { id: string; talk: string } | null = null
  /** 隅の小窓か（corner.ts）。様子を題で知らせ、ダチョウからの合図に応える */
  const corner = isCorner()
  /** パスキーやキーの入力を待っている */
  let opening = false
  /** 呼ばれる直前に開いていた @twig の画面をたずねる。隅の小窓でだけ */
  const here = corner ? new Here(me, () => opening || !!document.querySelector('dialog[open]')) : null
  /** この舞台を離れた（サインアウト） */
  let left = false
  /** 直前の仕事。重ねて動かさない */
  let running: Promise<unknown> = Promise.resolve()

  const twig = new Twig(me, {
    query,
    ask: askRelays,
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
    openOwn: (payload) => openOwn(payload),
    warm: isWarm,
    now: () => Math.floor(Date.now() / 1000),
  })

  const acts = new Acts(twig, painter, put)

  const canvas = h('canvas', { class: 'wave', 'aria-hidden': 'true' })
  const press = button({ class: 'press', 'aria-label': '話す' })
  const whoAi = h('div', { class: 'who who-ai' }, 'AI AGENT')
  const whoYou = h('div', { class: 'who who-you' }, 'YOU')
  const textAi = h('p', { class: 'full' })
  /** 確認のあいだ、広いウインドウで全文の代わりに出す一言。同じ本文を2か所に出さないため。ほかの幅では隠れる（desktop.css） */
  const briefAi = h('p', { class: 'brief' })
  const ai = h('div', { class: 'sub sub-ai', 'aria-live': 'polite' }, textAi, briefAi)
  /** 字幕に出ているのが、このアプリが読んだ文か。GPT-Live の話に続けて足さないため */
  let ownWords = false
  const you = h('p', { class: 'sub sub-you' })
  const apps = h('div', { class: 'apps', 'aria-hidden': 'true' })
  const pick = h('div', {})
  /** 直前に足した・変えた予定を、iPhone のカレンダーに入れるリンク。確認が出ているあいだは隠れる（app.css） */
  const calendar = h('div', { class: 'cal' })
  const side = h('div', { class: 'pick' }, pick, calendar)
  // 下に続きがある印。広いウインドウで「続きがあります」と出す（desktop.css）。読み残したまま決めないように
  const markMore = () => side.toggleAttribute('data-more', side.scrollHeight - side.scrollTop - side.clientHeight > 4)
  side.addEventListener('scroll', markMore, { passive: true })
  const sizes = new ResizeObserver(markMore)
  sizes.observe(side)
  sizes.observe(pick)
  const settings = button({ class: 'corner corner-left' }, '設定')
  const toText = button({ class: 'corner corner-right', title: tip('文字で話しかける', '/') }, '文字')
  const words = h('input', { type: 'text', placeholder: '話しかける', 'aria-label': '話しかける', autocomplete: 'off', enterkeyhint: 'send' })
  const closeText = button({}, '閉じる')
  const bar = h('form', { class: 'talk-bar', hidden: true }, closeText, words, h('button', { type: 'submit', class: 'strong' }, '聞く'))
  replaceChildren(
    document.getElementById('app')!,
    h('main', { class: 'stage' }, canvas, press, whoAi, ai, apps, side, you, whoYou, settings, toText, bar, homeScreenNotice()),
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
    if (live && !live.held) press.setAttribute('aria-label', '会話を終える')
    tell()
  }
  /** 隅の小窓のとき、いまの様子を知らせる。 */
  function tell() {
    if (corner) showCorner(opening || !bar.hidden ? 'open' : asks.length ? 'ask' : mood, isHeld())
  }
  const idleText = () => (hasAccess(me) ? SAY.idle : SAY.key)
  function rest(message?: string) {
    if (talking()) setMood('listening')
    else {
      setMood('idle')
      you.textContent = idleText()
    }
    if (asks.length) showAsk()
    else if (message) note(message)
  }
  const note = (message: string) => replaceChildren(pick, h('p', { class: 'small', role: 'status' }, message))
  /** GPT-Live と話しているところか（確認のあいだは、このアプリが話して聞く） */
  const talking = () => !!live?.alive && !live.held
  function hush() {
    hushReader()
    live?.quiet()
  }
  function showApp(id: AppId) {
    if (apps.querySelector(`[data-app="${id}"]`)) return
    apps.append(h('span', { 'data-app': id }, APPS[id].name, h('img', { src: `/apps/${APPS[id].icon}.webp`, alt: '', width: 44, height: 44 })))
  }

  const appOf = (ask: Ask) => agent?.appOf(ask) ?? null
  const queryOf = (ask: Ask) => (ask.args.app === 'posts' && ask.args.view === 'search' ? searchWords(ask.args.query) : '')

  /** 確認。1つずつ出す。note は、ボタンの上に足す1文。 */
  function showAsk(note?: string) {
    const ask = asks[0]
    if (!ask || !agent) return replaceChildren(pick)
    const small = note ? h('p', { class: 'small', role: 'status' }, note) : null
    const no = button({ onclick: () => void decide(false) }, 'やめる')
    const app = appOf(ask)
    if (app) {
      return replaceChildren(
        pick,
        h('p', {}, seeText(app, queryOf(ask))),
        small,
        h('div', { class: 'choices' }, button({ class: 'main', onclick: () => void decide(true) }, !see.can(app) ? '見せる' : queryOf(ask) ? '探す' : '開く'), no),
      )
    }
    const plan = agent.planOf(ask)
    if (!plan) return void decide(false)
    const yes = button({ class: plan.danger ? 'main danger' : 'main', onclick: () => void decide(true) }, plan.yes)
    const image = h('img', { class: 'made', alt: '', hidden: !plan.image, src: plan.image ?? null })
    replaceChildren(
      pick,
      h('p', { class: 'small' }, plan.head),
      image,
      h('p', { class: 'body' }, plan.body),
      plan.choose ? photoPicker(plan, image, yes) : null,
      small,
      h('div', { class: 'choices' }, yes, no),
    )
  }
  const seeText = (app: AppId, query: string) => {
    const show = `${APPS[app].name}を${COMPANIES[access!.company].name}に見せますか？`
    if (query) return see.can(app) ? `「${query}」を検索リレーで探しますか？` : `「${query}」を検索リレーで探して、${show}`
    return see.can(app) ? `${APPS[app].name}を開きますか？` : show
  }

  /** 写真を1枚選ぶ。選ぶまで、進むボタンは押せない。 */
  function photoPicker(plan: Plan, image: HTMLImageElement, yes: HTMLButtonElement) {
    yes.disabled = !plan.image
    const error = h('p', { class: 'small', role: 'alert' })
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true })
    const open = button({ onclick: () => file.click() }, plan.image ? '写真を選び直す' : '写真を選ぶ')
    file.addEventListener('change', async () => {
      const f = file.files?.[0]
      file.value = ''
      if (!f) return
      error.textContent = ''
      yes.disabled = true
      try {
        plan.image = await plan.choose!(f)
        image.src = plan.image
        image.hidden = false
        yes.disabled = false
        open.textContent = '写真を選び直す'
      } catch {
        error.textContent = SAY.badPhoto
      }
    })
    return h('div', {}, open, file, error)
  }

  // ── 話す ─────────────────────────────

  /** 字幕を出しながら話す。途中で止められたら null。brief は、広いウインドウの字幕にだけ出す短い形。 */
  async function say(text: string, brief = ''): Promise<Spoken | null> {
    const my = ++turn
    setMood('speaking')
    textAi.textContent = ''
    briefAi.textContent = brief
    ownWords = true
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
    const start = () => my === turn && reveal(120)
    let spoken: Spoken = 'none'
    // 会話の途中の確認は、会話と同じ GPT-Live に読ませる。そのまま読めなければ、読み上げのモデルが読み直す
    const byLive = !!live?.held && misread < 2
    if (byLive) spoken = await live!.recite(text, start)
    if (my === turn && spoken !== 'end') {
      const again = spoken !== 'none'
      if (byLive && again) misread++
      if (again) {
        clearInterval(timer)
        timer = undefined
        shown = 0
        textAi.textContent = ''
      }
      spoken = await speak(access!, again ? SAY.again + text : text, start)
    }
    if (my !== turn) return clearInterval(timer), null
    if (spoken === 'none') {
      reveal(46)
      await new Promise((r) => setTimeout(r, (chars.length - shown) * 46 + 200))
      if (my !== turn) return clearInterval(timer), null
    }
    clearInterval(timer)
    textAi.textContent = text
    rest()
    ai.classList.remove('dim')
    return spoken
  }

  /** 確認を読み上げ、終わってから聞く。読み上げの途中で押されたら、声の「はい」は受け付けない。 */
  async function readAsk(lead = '') {
    const ask = asks[0]
    if (!ask || !agent) return
    readId = null
    const app = appOf(ask)
    const plan = app ? null : agent.planOf(ask)
    if (!app && !plan) return
    const spoken = await (lead ? say(lead) : say(app ? seeText(app, queryOf(ask)) : readout(plan!), app ? SAY.press : closing(plan!)))
    if (!plan || !spoken || asks[0] !== ask) return
    // 頼んだとおりに最後まで読めたと分かるときだけ、声の「はい」を受け付ける
    if (spoken !== 'end') return showAsk(spoken === 'off' ? SAY.off : SAY.mute)
    if (plan.danger || plan.choose) return
    readId = ask.id
    const my = turn
    // 自分の声が残って入らないように、少しおく
    hush()
    await new Promise((r) => setTimeout(r, 250))
    if (my === turn && document.visibilityState === 'visible') await hear(true)
  }

  // ── iPhone のカレンダー ─────────────────────────────

  let filing = 0
  function clearCalendar() {
    filing++
    replaceChildren(calendar)
  }
  /**
   * 予定のファイルを先に取りに行き、取れたときだけリンクを出す。
   * ホーム画面の Web アプリは、エラーのページに移ると戻れないので。
   */
  async function offerCalendar(event: NonNullable<Plan['calendar']>) {
    const my = ++filing
    const show = (...children: HTMLElement[]) => my === filing && replaceChildren(calendar, ...children)
    const small = (text: string) => h('p', { class: 'small', role: 'status' }, text)
    show(small(SAY.making))
    try {
      const res = await fetch(event.path, { signal: AbortSignal.timeout(20_000) })
      const file = res.ok && res.headers.get('content-type')?.startsWith('text/calendar') ? await res.text() : ''
      if (!file.includes('BEGIN:VEVENT')) throw new Error('no file')
    } catch {
      show(small(SAY.noFile), button({ onclick: () => void offerCalendar(event) }, 'もう一度'))
      return
    }
    // 同じ画面で開く（ホーム画面の Web アプリで、カレンダーの画面が出る形）。会話中なら終える
    const link = h('a', { class: 'main', href: event.path }, SAY.calendar)
    link.addEventListener('click', () => {
      if (mood === 'idle' && !live) return
      stop()
      rest()
    })
    show(h('p', { class: 'small' }, event.title), link)
  }

  // ── 考える ─────────────────────────────

  async function work(job: () => Promise<Result>, act = false, plan: Plan | null = null) {
    const my = ++turn
    if (act) clearCalendar()
    asks = []
    readId = null
    acting = act
    working = true
    replaceChildren(pick)
    setMood('thinking')
    let r: Result
    const mine = job()
    running = mine.catch(() => {})
    try {
      r = await mine
    } catch (e) {
      r = { state: 'error', kind: e instanceof AiError ? `http ${e.status}` : isUserCancel(e) ? 'cancel' : 'other', detail: '' }
    }
    // 予定を書けたあとで AI の返事に失敗しても、リンクは出す
    if (plan?.calendar) void offerCalendar(plan.calendar)
    if (my !== turn) return
    acting = working = false
    if (r.state === 'confirm') {
      asks = r.asks
      readId = null
      // 確認のあいだは、GPT-Live に聞かせず、話させない。確認を読むのも「はい」を聞くのも、このアプリ
      await live?.hold()
      if (my !== turn) return
      rest()
      const plan = asks[0] && !appOf(asks[0]) ? agent?.planOf(asks[0]) : null
      if (asks.length) briefAi.textContent = plan ? closing(plan) : SAY.press
      return byVoice ? readAsk() : undefined
    }
    const text = r.state === 'error' ? (r.kind === 'cancel' ? SAY.locked : errorText(r.kind, r.detail)) : plain(r.text) || SAY.empty
    await live?.release()
    if (my !== turn) return
    if (byVoice && live?.alive && !live.paused) {
      live.tell(liveId, text)
      liveId = null
      rest()
      // 話し方は GPT-Live に任せるので、したことと失敗は、確かな言葉を画面にも出す
      if (act || r.state === 'error') note(text)
    } else if (r.state === 'error') rest(text)
    else await say(text)
    const then = next
    next = null
    if (then && live?.alive) delegated(then.id, then.talk)
  }

  // ── GPT-Live と話す ─────────────────────────────

  /** 任されたこと。考えている途中や、確認の途中に来たら、そちらをやめて新しいほうを考える（直しのことが多い）。 */
  function delegated(id: string, talk: string) {
    if (acting) return void (next = { id, talk })
    const busy = running
    if (working) agent?.stop()
    hush()
    ear?.cancel()
    ear = null
    liveId = id
    byVoice = true
    replaceChildren(apps)
    void work(async () => {
      await Promise.race([busy, new Promise((r) => setTimeout(r, 3_000))])
      return agent!.prompt(talk)
    })
  }

  /** 話し始める。つながらなければ、1回ずつ聞くやり方に移る。 */
  async function converse() {
    const my = ++turn
    const a = access!
    misread = 0
    replaceChildren(pick)
    replaceChildren(apps)
    textAi.textContent = briefAi.textContent = ''
    you.textContent = '…'
    let who: 'you' | 'ai' | null = null
    let quiet: ReturnType<typeof setTimeout> | undefined
    const mine: Live = new Live((sdp, session, signal) => startLive(a, sdp, session, signal), {
      heard: (t) => {
        if (live !== mine || mine.held) return
        if (who !== 'you') you.textContent = ''
        who = 'you'
        you.textContent += t
        if (!asks.length && mood === 'listening') replaceChildren(pick)
      },
      said: (t) => {
        if (live !== mine) return
        if (who !== 'ai' || ownWords) textAi.textContent = briefAi.textContent = ''
        ownWords = false
        who = 'ai'
        textAi.textContent += t
        ai.scrollTop = ai.scrollHeight
        setMood('speaking')
        for (const c of t) wave.say(c)
        clearTimeout(quiet)
        quiet = setTimeout(() => {
          if (live === mine && !mine.held && mood === 'speaking') setMood(working ? 'thinking' : 'listening')
        }, 900)
      },
      ready: () => {
        if (live !== mine) return
        textAi.textContent = SAY.ready
        ownWords = true
        you.textContent = SAY.live
        setMood('listening')
      },
      asked: (id, talk) => live === mine && delegated(id, talk),
      sound: (f) => live === mine && mood === 'listening' && wave.hear(f),
      busy: () => working || (mine.held && mood !== 'idle'),
      ended: (why) => live === mine && dropped(why),
    }, corner)
    live = mine
    setMood('thinking')
    try {
      await mine.start()
    } catch (e) {
      if (live === mine) live = null
      if (my !== turn) return
      if (e instanceof MicError) return openText(SAY.noMic)
      const status = e instanceof AiError ? e.status : 0
      if (status === 401) return rest(errorText('http 401'))
      // このキーで GPT-Live を使えないときは、開き直すまで試さない
      if (status >= 400 && status < 500) noLive = true
      const heard = hear(false)
      note(SAY.noLive)
      return heard
    }
    if (live !== mine || who) return
    you.textContent = SAY.live
    setMood('listening')
  }

  /** 会話が終わった。考えている途中のことと、出ている確認は残し、結果はこのアプリが読み上げる。 */
  function dropped(why: LiveEnd) {
    live = null
    liveId = next = null
    if (asks.length || ear || working) return
    rest(why === 'long' ? SAY.long : why === 'lost' ? SAY.lost : undefined)
  }

  /** 言われたこと。確認が出ているあいだの、はっきりした「はい」「やめて」だけは、AIに渡さずここで決める。 */
  function submit(text: string, voice: boolean) {
    text = text.trim().slice(0, 1000)
    if (!text) return rest(SAY.noVoice)
    you.textContent = text
    byVoice = voice
    const ask = asks[0]
    const said = ask ? answerOf(text) : null
    if (said === 'no') return void decide(false)
    if (said === 'yes' && voice && readId === ask!.id) return void decide(true, true)
    if (said === 'yes') return voice ? void say(SAY.press) : (rest(), showAsk(SAY.press))
    if (said === 'vague') return voice ? void readAsk(readId === ask!.id ? SAY.yesNo : '') : (rest(), showAsk(SAY.press))
    // ほかのことば（直し、別の頼み）は、いまの確認をやめて、新しい頼みとして考える
    replaceChildren(apps)
    void work(() => agent!.prompt(text))
  }

  async function decide(yes: boolean, spoken = false) {
    const ask = asks.shift()
    if (!ask || !agent) return
    readId = null
    hush()
    if (!spoken) wakeAudio()
    if (!yes) return void work(() => agent!.answer(ask.id, false))
    const app = appOf(ask)
    const plan = app ? null : agent.planOf(ask)
    // 署名と、鍵の要る中身は、この押した処理の中で Face ID を開く。
    // 声の「はい」のときは押した処理がないので、開けなければボタンを押してもらう
    const needsKey = (app === null || APPS[app].locked) && !isWarm()
    const opened = needsKey ? unlock() : Promise.resolve()
    const my = ++turn
    replaceChildren(pick)
    opening = needsKey
    setMood('thinking')
    try {
      await opened
      opening = false
      tell()
    } catch {
      opening = false
      if (my !== turn) return
      asks.unshift(ask)
      rest()
      return spoken ? showAsk(SAY.face) : undefined
    }
    if (my !== turn) return
    if (app) see.once(app)
    void work(() => agent!.answer(ask.id, true), !app, plan)
  }

  // ── 聞く ─────────────────────────────

  /** 押した処理の中で呼ぶ。キーを開いて、AIを用意する。 */
  async function ready(): Promise<boolean> {
    if (agent) return true
    if (!hasAccess(me)) {
      opening = true
      tell()
      const got = await keySheet(me, null)
      opening = false
      if (got) use(got)
      rest()
      return false
    }
    opening = !isWarm()
    setMood('thinking')
    const my = ++turn
    try {
      if (!isWarm()) await unlock()
      const got = await openAccess(me)
      opening = false
      // 確認のあいだに終えられても、済んだ確認は残す。次に呼んだとき、もう一度求めないため
      if (got && !left && !agent && hasAccess(me)) use(got)
      if (my !== turn) return tell(), false
      if (!agent) throw new Error('no access')
      return true
    } catch {
      opening = false
      my === turn ? rest(SAY.locked) : tell()
      return false
    }
  }
  function use(a: Access) {
    agent?.stop()
    noLive = false
    access = a
    asks = []
    agent = new Agent(a, twig, acts, { open: (app) => see.can(app) && (!APPS[app].locked || isWarm()), looking: (app, query) => {
      showApp(app)
      // 黙って送らない。探す言葉を画面に出す
      if (query) note(`検索リレーで探した言葉：「${query}」`)
    }, ...(here ? { here: () => here.find() } : {}) })
    here?.open()
    // 鍵を開いたついでに、ブロックの一覧も開いておく（あとで Face ID を求めないため）
    void twig.blocked().catch(() => {})
  }

  async function talk() {
    hush()
    wakeAudio()
    if (!(await ready())) return
    // 確認が出ているあいだの返事は、いつもこのアプリが聞く
    if (access!.company === 'openai' && !noLive && !asks.length && !live) await converse()
    else await hear(false)
  }

  /** 録音して文字にする。auto は、確認を読み上げたあとに自分から聞くとき。 */
  async function hear(auto: boolean) {
    const my = ++turn
    if (!asks.length) replaceChildren(pick)
    you.textContent = '…'
    setMood('listening')
    let wav: Blob | null
    try {
      const mine = await listen((f) => my === turn && wave.hear(f), live?.held ? live.stream : null)
      if (my !== turn) return mine.cancel()
      ear = mine
      wav = await mine.done
    } catch {
      if (my === turn) auto ? rest() : openText(SAY.noMic)
      return
    }
    ear = null
    if (my !== turn) return
    if (!wav) return rest(auto ? undefined : SAY.noVoice)
    setMood('thinking')
    try {
      const text = await transcribe(access!, wav)
      if (my === turn) submit(text, true)
    } catch (e) {
      if (my === turn) rest(errorText(e instanceof AiError ? `http ${e.status}` : 'network'))
    }
  }

  function stop() {
    turn++
    hush()
    ear?.cancel()
    ear = null
    const was = live
    live = null
    liveId = next = null
    was?.end()
    if (working || mood === 'thinking') {
      agent?.stop()
      asks = []
    }
    acting = working = false
  }

  function openText(message?: string) {
    bar.hidden = false
    settings.hidden = toText.hidden = true
    rest(message)
  }

  press.addEventListener('click', () => {
    // 会話しているあいだは、どこを押しても終わる（料金もここで止まる）
    if (live && !live.held) {
      const said = working ? SAY.stopped : undefined
      return stop(), rest(said)
    }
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
    tell()
  })
  bar.addEventListener('submit', async (e) => {
    e.preventDefault()
    const text = words.value.trim()
    if (!text || mood === 'thinking') return
    hush()
    wakeAudio()
    if (!(await ready())) return
    words.value = ''
    submit(text, false)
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
        twig.blocks.forget(me)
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
    clearCalendar()
  }
  // 画面から離れたら、聞くのも話すのも止める
  const onHide = () => {
    if (document.visibilityState !== 'hidden' || (mood === 'idle' && !live)) return
    stop()
    rest()
  }
  document.addEventListener('visibilitychange', onHide)
  // パソコンのキー（foundation.desktop）：Esc で聞くのも話すのもやめる。/ で文字の入力
  const onKey = (e: KeyboardEvent) => {
    const action = actionFor(e, { typing: e.target === words, covered: !!document.querySelector('dialog[open]') })
    if (action === 'search') {
      if (bar.hidden) toText.click()
      words.focus()
    } else if (action === 'leave') closeText.click()
    else if (action === 'back' && (mood !== 'idle' || live)) {
      const said = working ? SAY.stopped : undefined
      stop()
      rest(said)
    } else return
    e.preventDefault()
  }
  document.addEventListener('keydown', onKey)
  // 隅の小窓：ダチョウからの合図（corner.ts）。呼ぶのは画面を押すのと同じ。終えるときは、出ている確認もやめる（送らない）
  const onCorner = (e: KeyboardEvent) => {
    const sent = cornerKey(e)
    if (!sent) return
    e.preventDefault()
    if (sent.what === 'lock' || sent.fresh) letGo()
    if (sent.what === 'call') {
      sent.guarded ? hold() : unguarded()
      if (mood !== 'idle' || live || opening) return
      if (!bar.hidden) closeText.click()
      return void talk()
    }
    here?.rest()
    stop()
    if (asks.length) agent?.stop()
    asks = []
    readId = null
    replaceChildren(pick)
    if (!bar.hidden) closeText.click()
    document.querySelector<HTMLDialogElement>('dialog[open]')?.close()
    rest()
  }
  if (corner) {
    document.addEventListener('keydown', onCorner)
    watchHeld(tell)
  }
  function leave() {
    left = true
    stop()
    dropAgent()
    here?.close()
    wave.destroy()
    document.removeEventListener('visibilitychange', onHide)
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('keydown', onCorner)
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
        ['あしたの予定は？', '投稿文を考えて', '絵文字をつくって'].map((t) =>
          button(
            {
              onclick: async () => {
                wakeAudio()
                if (await ready()) submit(t, true)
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
