// 初回の画面（flow.signin）。置くのは「パスキーで始める」と「既存のキーではじめる」の2つだけ。
// 見た目・ボタンの順・言葉は、@twig の家族で共通（flow.signin）。共通部品のコピー（元はリレーの src/ui/signin.ts）。
// 違うのは名前と絵だけ。地が黒いので、絵は白い地を抜いた welcome.webp。

import { decode } from 'nostr-tools/nip19'
import type { NostrKeyInfo } from 'nosskey-sdk'
import { button, h, replaceChildren, saveFile } from '../lib/dom'
import { shortNpub } from '../lib/format'
import {
  deriveFromPasskey,
  finishImport,
  importSecretKey,
  isKeyInfo,
  loginWithExistingPasskey,
  passkeyHostAllowed,
  passkeysUsable,
  signInWithBackup,
  startWithNewPasskey,
  useKeyInfo,
} from '../lib/keys'
import { isUserCancel, openSheet, type Sheet } from './common'
import { hiddenDoor } from './other-signin'

type Done = (pubkey: string) => void

/** 4つのアプリで同じ言葉。エラーは1文で、句点で終える。 */
const TEXT = {
  notHere: 'この場所ではパスキーを作れません。',
  unsupported: 'このブラウザではパスキーを使えません。iPhoneではiOS 18以降が必要です。',
  noPrf: 'このパスキーでは鍵を開けません。別のパスキーか、iOS 18以降のiPhoneでお試しください。',
  startFailed: '始められませんでした。もう一度お試しください。',
  signinFailed: 'サインインできませんでした。もう一度お試しください。',
  notBackup: 'バックアップのファイルではありません。',
  backupMismatch: 'このバックアップのパスキーで、鍵を開けませんでした。',
  notThisBackup: 'このパスキーのバックアップではありません。',
  badSecret: '秘密鍵の形が正しくありません。',
  importFailed: '取り込めませんでした。もう一度お試しください。',
  noKeyInfo: 'この端末には、このパスキーの鍵の情報がありません。',
  deriveNote: '以前、別の鍵を取り込んで使っていた場合は、別のアカウントになります。',
}

/**
 * 失敗したときの1文。確認を自分で閉じたときは、何も出さない。
 * 鍵を取り出せない（PRF のない）パスキーは、やり直しても開けないので、別のパスキーを勧める。
 */
function failText(e: unknown, fallback: string): string {
  if (isUserCancel(e)) return ''
  return String((e as Error | null)?.message ?? '').includes('PRF secret not available') ? TEXT.noPrf : fallback
}

async function guard(): Promise<string | null> {
  if (!passkeyHostAllowed()) return TEXT.notHere
  if (!(await passkeysUsable())) return TEXT.unsupported
  return null
}

export function signinScreen(onDone: Done) {
  document.body.dataset.screen = 'signin'
  // お知らせ（使えない端末）とエラーは、ボタンの上に1行
  const notice = h('p', { class: 'signin-notice', role: 'status' })
  const start = button({ class: 'primary' }, 'パスキーで始める')
  start.addEventListener('click', async () => {
    notice.textContent = ''
    const g = await guard()
    if (g) return void (notice.textContent = g)
    start.disabled = true
    try {
      onDone(await startWithNewPasskey())
    } catch (e) {
      notice.textContent = failText(e, TEXT.startFailed)
    } finally {
      start.disabled = false
    }
  })
  const existing = button({ class: 'text-button', onclick: () => existingSheet(onDone) }, '既存のキーではじめる')
  // 開いたときに、この端末でパスキーが使えるかを見る。使えなければ、先に1行で伝え、主ボタンを押せなくする
  void passkeysUsable().then((ok) => {
    if (ok) return
    notice.textContent = TEXT.unsupported
    start.disabled = true
  })

  const screen = h(
    'main',
    { class: 'signin' },
    h(
      'div',
      { class: 'signin-hero' },
      h('img', { src: '/icons/welcome.webp', alt: '', width: 112, height: 112 }),
      h('h1', {}, 'ゴースト'),
    ),
    h('div', { class: 'signin-actions' }, notice, start, existing),
  )
  hiddenDoor(screen, onDone)
  replaceChildren(document.getElementById('app')!, screen)
}

/**
 * 「既存のキーではじめる」：上から「パスキーでサインイン」「バックアップのファイルで入る」「秘密鍵を取り込む」。
 * nsec の貼り付けは、「秘密鍵を取り込む」の次の画面だけ。
 */
function existingSheet(onDone: Done) {
  const s = openSheet({ title: '既存のキーではじめる' })
  const error = h('p', { class: 'sheet-error', role: 'alert' })

  const login = button({ class: 'primary' }, 'パスキーでサインイン')
  login.addEventListener('click', async () => {
    error.textContent = ''
    const g = await guard()
    if (g) return void (error.textContent = g)
    try {
      const r = await loginWithExistingPasskey()
      if (r.status === 'restored') return finish(s, onDone, r.pubkey)
      if (r.status === 'ambiguous') return chooseAccount(s, r.candidates, onDone)
      unknownPasskey(s, r.credentialId, onDone)
    } catch (e) {
      error.textContent = failText(e, TEXT.signinFailed)
    }
  })

  // バックアップのファイルで入る：連絡先などで取り込んだ鍵を、同じパスキーで使う。
  // 「パスキーでサインイン」で別の鍵に入ってしまうときも、こちらで正しい鍵に入り直せる
  const backupFile = h('input', { type: 'file', accept: 'application/json,.json', hidden: true }) as HTMLInputElement
  backupFile.addEventListener('change', async () => {
    const f = backupFile.files?.[0]
    backupFile.value = ''
    if (!f) return
    error.textContent = ''
    let infos: NostrKeyInfo[]
    try {
      const data = JSON.parse(await f.text())
      infos = (Array.isArray(data) ? data : [data]).filter(isKeyInfo)
    } catch {
      infos = []
    }
    if (!infos.length) return void (error.textContent = TEXT.notBackup)
    const g = await guard()
    if (g) return void (error.textContent = g)
    if (infos.length > 1) return chooseBackup(s, infos, onDone)
    await enterWithBackup(s, infos[0]!, onDone, error)
  })

  s.body.append(
    error,
    login,
    backupFile,
    button({ class: 'secondary', onclick: () => backupFile.click() }, 'バックアップのファイルで入る'),
    button({ class: 'secondary', onclick: () => importStep(s, onDone) }, '秘密鍵を取り込む'),
  )
}

/** 秘密鍵の取り込み（wrap モード）。nsec の貼り付けは、ここだけ。 */
function importStep(s: Sheet, onDone: Done) {
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  const nsec = h('input', {
    type: 'password',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    placeholder: 'nsec1…',
    'aria-label': '秘密鍵',
    class: 'field mono',
  })
  const importButton = button({ class: 'primary' }, '取り込む')
  importButton.addEventListener('click', async () => {
    error.textContent = ''
    const bytes = parseSecret(nsec.value)
    if (!bytes) return void (error.textContent = TEXT.badSecret)
    nsec.value = ''
    const g = await guard()
    if (g) {
      bytes.fill(0)
      return void (error.textContent = g)
    }
    try {
      const info = await importSecretKey(bytes) // wrap モード。bytes はここでゼロにされる
      backupStep(s, info, onDone)
    } catch (e) {
      error.textContent = failText(e, TEXT.importFailed)
    }
  })
  replaceChildren(s.body, error, nsec, importButton)
  nsec.focus()
}

async function enterWithBackup(s: Sheet, info: NostrKeyInfo, onDone: Done, error: HTMLElement) {
  try {
    finish(s, onDone, await signInWithBackup(info))
  } catch (e) {
    error.textContent = failText(e, TEXT.backupMismatch)
  }
}

function chooseBackup(s: Sheet, infos: NostrKeyInfo[], onDone: Done) {
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  replaceChildren(
    s.body,
    error,
    infos.map((info) =>
      button({ class: 'secondary mono', onclick: () => void enterWithBackup(s, info, onDone, error) }, shortNpub(info.pubkey)),
    ),
  )
}

function parseSecret(raw: string): Uint8Array | null {
  const v = raw.trim()
  try {
    if (v.startsWith('nsec1')) {
      const d = decode(v)
      return d.type === 'nsec' ? d.data : null
    }
  } catch {
    return null
  }
  if (/^[0-9a-f]{64}$/i.test(v)) return new Uint8Array(v.match(/../g)!.map((b) => parseInt(b, 16)))
  return null
}

function finish(s: Sheet, onDone: Done, pubkey: string) {
  s.close()
  onDone(pubkey)
}

function chooseAccount(s: Sheet, candidates: NostrKeyInfo[], onDone: Done) {
  replaceChildren(
    s.body,
    h('p', { class: 'sheet-message' }, 'アカウントを選ぶ'),
    candidates.map((c) =>
      button({ class: 'secondary mono', onclick: () => finish(s, onDone, useKeyInfo(c)) }, shortNpub(c.pubkey)),
    ),
  )
}

/** この端末にこのパスキーの鍵の情報がないとき。導出するのは、ユーザーが選んだときだけ。 */
function unknownPasskey(s: Sheet, credentialId: string, onDone: Done) {
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  const file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true }) as HTMLInputElement
  file.addEventListener('change', async () => {
    const f = file.files?.[0]
    if (!f) return
    try {
      const data = JSON.parse(await f.text())
      const infos: unknown[] = Array.isArray(data) ? data : [data]
      const match = infos.find(
        (x): x is NostrKeyInfo => isKeyInfo(x) && x.credentialId.toLowerCase() === credentialId.toLowerCase(),
      )
      if (!match) throw new Error('no match')
      finish(s, onDone, useKeyInfo(match))
    } catch {
      error.textContent = TEXT.notThisBackup
    }
  })
  replaceChildren(
    s.body,
    h('p', { class: 'sheet-message' }, TEXT.noKeyInfo),
    error,
    file,
    button({ class: 'primary', onclick: () => file.click() }, 'バックアップのファイルを選ぶ'),
    button({ class: 'secondary', onclick: () => confirmDerive(s, credentialId, onDone) }, 'このパスキーの鍵で始める'),
  )
}

/**
 * 「このパスキーの鍵で始める」の確認（4つのアプリで同じ）。
 * 秘密鍵を取り込んだパスキーで導出すると、取り込んだ鍵とは別のアカウントになるので、押す前に1文で伝える。
 */
function confirmDerive(s: Sheet, credentialId: string, onDone: Done) {
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  const go = button({ class: 'primary' }, '始める')
  go.addEventListener('click', async () => {
    error.textContent = ''
    try {
      finish(s, onDone, await deriveFromPasskey(credentialId))
    } catch (e) {
      error.textContent = failText(e, TEXT.signinFailed)
    }
  })
  replaceChildren(
    s.body,
    h('p', { class: 'sheet-message' }, TEXT.deriveNote),
    error,
    go,
    button({ class: 'secondary', onclick: () => unknownPasskey(s, credentialId, onDone) }, 'やめる'),
  )
}

/** 取り込みは、バックアップのファイルを保存するまで完了にしない。 */
function backupStep(s: Sheet, info: NostrKeyInfo, onDone: Done) {
  const error = h('p', { class: 'sheet-error', role: 'alert' })
  const save = button({ class: 'primary' }, 'バックアップを保存')
  save.addEventListener('click', () => {
    error.textContent = ''
    const name = `ghost-backup-${shortNpub(info.pubkey).replace('…', '-')}.json`
    const blob = new Blob([JSON.stringify(info, null, 2)], { type: 'application/json' })
    const fileObj = new File([blob], name, { type: 'application/json' })
    try {
      saveFile(fileObj)
      finish(s, onDone, finishImport(info))
    } catch {
      error.textContent = '保存できませんでした。もう一度お試しください。'
    }
  })
  replaceChildren(
    s.body,
    h('p', { class: 'sheet-message' }, 'バックアップのファイルを保存すると完了します。'),
    error,
    save,
  )
}

