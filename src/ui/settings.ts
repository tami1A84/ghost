// 設定のシート（pattern.settings）：AIのキー、AIに見せるもの、鍵のバックアップ、サインアウト。

import { AiError, checkAccess, COMPANIES, companyOf, saveAccess, type Access } from '../lib/ai'
import { button, h } from '../lib/dom'
import { shortNpub } from '../lib/format'
import { backupCurrent } from '../lib/keys'
import type { See } from '../lib/see'
import { APPS, type AppId } from '../lib/twig'
import { unlock } from '../lib/unlock'
import { errorSheet, isUserCancel, openSheet, type Sheet } from './common'

const WRONG = {
  shape: 'OpenAIかGeminiのAPIキーを入れてください。',
  key: 'このキーは使えませんでした。',
  model: 'このモデルは使えませんでした。',
  network: 'つながりませんでした。もう一度お試しください。',
  save: 'キーを保存できませんでした。もう一度お試しください。',
}

/** APIキーを入れる。会社はキーの形で見分ける。保存できたら Access を返す。 */
export function keySheet(me: string, current: Access | null): Promise<Access | null> {
  const s = openSheet({ title: 'AIのキー' })
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  const field = h('input', {
    type: 'password',
    class: 'field mono',
    placeholder: 'APIキー',
    'aria-label': 'APIキー',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
  })
  const model = h('input', {
    class: 'field mono',
    'aria-label': 'モデル',
    placeholder: 'モデル',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    value: current?.model ?? null,
    hidden: !current,
  })
  const save = button({ class: 'primary' }, '使う')
  const free = h('p', { class: 'sheet-note', hidden: current?.company !== 'gemini' }, 'Geminiの無料枠では、送ったものがGoogleの製品の改善に使われます。')
  const live = h('p', { class: 'sheet-note', hidden: current?.company !== 'openai' }, '会話しているあいだ、マイクの音がOpenAIに届きます。声の料金は1分0.05ドルほどです。')
  let company = current?.company ?? null
  field.addEventListener('input', () => {
    const c = companyOf(field.value.trim())
    if (!c || c === company) return
    company = c
    model.value = COMPANIES[c].model
    model.hidden = false
    free.hidden = c !== 'gemini'
    live.hidden = c !== 'openai'
  })
  let saved: Access | null = null
  save.addEventListener('click', async () => {
    error.textContent = ''
    const typed = field.value.trim()
    const key = typed || current?.key || ''
    const c = companyOf(key)
    if (!c) return void (error.textContent = WRONG.shape)
    const access: Access = { company: c, key, model: model.value.trim() || COMPANIES[c].model }
    save.disabled = true
    // Face ID は押した処理の中でしか開けないので、先に開く
    const opened = unlock().then(() => true, (e: unknown) => (isUserCancel(e) ? null : false))
    try {
      const [ok, check] = await Promise.all([opened, checkAccess(access)])
      if (check !== 'ok') return void (error.textContent = WRONG[check])
      if (ok === null) return
      if (!ok) throw new AiError(0)
      await saveAccess(me, access)
      saved = access
      field.value = ''
      s.close()
    } catch {
      error.textContent = WRONG.save
    } finally {
      save.disabled = false
    }
  })
  s.body.append(
    h('p', { class: 'sheet-message' }, '声と、AIに見せるものは、この端末からAIの会社へ直接送られます。料金はキーの持ち主にかかります。'),
    error,
    field,
    model,
    free,
    live,
    save,
    h(
      'p',
      { class: 'sheet-links' },
      link('OpenAIのキー', 'https://platform.openai.com/api-keys'),
      link('Geminiのキー', 'https://aistudio.google.com/apikey'),
    ),
  )
  return s.closed.then(() => saved)
}

const link = (text: string, href: string) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text)

export interface SettingsHooks {
  me: string
  access: Access | null
  see: See
  onKey(): void
  onForgetKey(): void
  onSignOut(): void
}

export function openSettings(o: SettingsHooks): Sheet {
  const s = openSheet({ title: '設定' })
  const apps = (Object.keys(APPS) as AppId[]).map((id) => {
    const input = h('input', { type: 'checkbox', class: 'switch', checked: o.see.isAlways(id) })
    input.addEventListener('change', () => o.see.set(id, input.checked))
    return h('label', { class: 'row' }, h('img', { src: `/apps/${APPS[id].icon}.webp`, alt: '', width: 32, height: 32 }), h('span', {}, APPS[id].name), input)
  })
  s.body.append(
    h('p', { class: 'group-label' }, 'AI'),
    h(
      'div',
      { class: 'group' },
      button({ class: 'row', onclick: () => (s.close(), o.onKey()) }, h('span', {}, o.access ? 'キーを変える' : 'キーを入れる'), h('span', { class: 'value' }, o.access ? COMPANIES[o.access.company].name : null)),
      o.access ? button({ class: 'row', onclick: () => (s.close(), o.onForgetKey()) }, h('span', {}, 'キーを消す')) : null,
    ),
    h('p', { class: 'group-label' }, 'いつもAIに見せるもの'),
    h('div', { class: 'group' }, apps),
    h('p', { class: 'group-label' }, `アカウント ${shortNpub(o.me)}`),
    h(
      'div',
      { class: 'group' },
      button({ class: 'row', onclick: () => void saveBackup(o.me) }, h('span', {}, 'バックアップを保存')),
      button({ class: 'row', onclick: () => (s.close(), o.onSignOut()) }, h('span', {}, 'サインアウト')),
    ),
  )
  return s
}

async function saveBackup(me: string) {
  const info = backupCurrent()
  if (!info) return errorSheet('保存できませんでした。もう一度お試しください。')
  const name = `ghost-backup-${shortNpub(me).replace('…', '-')}.json`
  const blob = new Blob([JSON.stringify(info, null, 2)], { type: 'application/json' })
  const file = new File([blob], name, { type: 'application/json' })
  try {
    if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] })
    const url = URL.createObjectURL(blob)
    h('a', { href: url, download: name }).click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (e) {
    if (!isUserCancel(e)) errorSheet('保存できませんでした。もう一度お試しください。')
  }
}
