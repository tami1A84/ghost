// ブロックした人の一覧（@twig の共通部品。もとは tami1A84/-twig の shared/blocks/）。
// 置き場所は NIP-51 のミュートリスト（kind:10000）で、どのアプリも同じ1つを読む。
// ブロックした人は、暗号化して自分だけに見える部分（content）に入れる（オーナーの決定、2026-12-25）。
// 前から公開の p タグにいる人（ほかのアプリや、前のポストで入れた人）も、同じようにブロック中として扱う。
// 暗号化した部分を開くには鍵（Face ID）が要る。一度開いたものは端末に残し、中身が変わったときだけ開き直す。
// リレーと鍵には触れない（呼ぶ側が渡す）。受け取るイベントは、呼ぶ側が署名を確かめてから渡す。

export const BLOCKS_KIND = 10000

export interface ListEvent {
  id: string
  pubkey: string
  kind: number
  created_at: number
  tags: string[][]
  content: string
}

export interface BlockList {
  /** 知っているいちばん新しい版 */
  id: string
  at: number
  /** 公開の p タグの人 */
  open: string[]
  /** 暗号化された部分（いちばん新しい版のもの。なければ空） */
  sealed: string
  /** hidden を取り出したときの sealed。sealed と違えば、まだ開いていない */
  read: string
  /** 暗号化された部分の人 */
  hidden: string[]
  /** 開けなかった sealed（同じ起動のあいだ、何度も Face ID を求めないため。端末には残さない） */
  bad: string
}

const HEX64 = /^[0-9a-f]{64}$/

export const emptyBlocks = (): BlockList => ({ id: '', at: 0, open: [], sealed: '', read: '', hidden: [], bad: '' })

const peopleIn = (tags: string[][]): string[] => [
  ...new Set(tags.filter((t) => t[0] === 'p').map((t) => String(t[1] ?? '').toLowerCase()).filter((p) => HEX64.test(p))),
]

/** 隠す人。まだ開いていない新しい版があるときは、前に開いた人も残す。 */
export const blockedPeople = (l: BlockList): Set<string> => new Set([...l.open, ...l.hidden])

export const needsOpening = (l: BlockList): boolean => l.sealed !== '' && l.sealed !== l.read && l.sealed !== l.bad

/** 新しい版を受け取る。古い版・ほかの人のもの・ほかの種類は、なかったことにする。 */
export function takeEvent(l: BlockList, e: ListEvent, me: string): BlockList {
  if (e.kind !== BLOCKS_KIND || e.pubkey !== me || e.id === l.id) return l
  if (l.id && (e.created_at < l.at || (e.created_at === l.at && e.id > l.id))) return l
  const sealed = e.content.trim() ? e.content : ''
  return { ...l, id: e.id, at: e.created_at, open: peopleIn(e.tags), sealed, ...(sealed ? {} : { read: '', hidden: [], bad: '' }) }
}

/** 開いた中身（タグの並びの JSON）。形が違えば例外（書き込みの元にしないため）。 */
export function parsePrivate(plain: string): string[][] {
  const v: unknown = JSON.parse(plain)
  if (!Array.isArray(v) || !v.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string'))) throw new Error('unreadable list')
  return v as string[][]
}

/** sealed を開いた結果を入れる。そのあいだに新しい版が来ていても、hidden は開いた版のものにする。 */
export const withOpened = (l: BlockList, sealed: string, tags: string[][]): BlockList => ({ ...l, read: sealed, hidden: peopleIn(tags), bad: '' })

export interface BlockDraft {
  kind: number
  created_at: number
  tags: string[][]
  /** content に入れる前の中身。空なら content も空にする */
  plain: string
}

/**
 * 最新の版に、足す人・外す人だけを当てる。足す人は暗号化する部分に入れ、公開の部分にいる人はそのままにする。
 * 外すときは両方から外す。人のほかの項目（言葉、ハッシュタグ、知らないタグ）は、どちらの部分でも残す。
 * 変わるところがなければ null。
 */
export function changeBlocks(prev: ListEvent | null, priv: string[][], change: { add?: string[]; remove?: string[] }, now: number): BlockDraft | null {
  const remove = new Set((change.remove ?? []).filter((p) => HEX64.test(p)))
  const tags = prev?.tags ?? []
  const there = new Set([...peopleIn(tags), ...peopleIn(priv)])
  const add = [...new Set(change.add ?? [])].filter((p) => HEX64.test(p) && !remove.has(p) && !there.has(p))
  if (!add.length && ![...remove].some((p) => there.has(p))) return null
  const keep = (t: string[]) => !(t[0] === 'p' && remove.has(String(t[1] ?? '').toLowerCase()))
  const next = [...priv.filter(keep), ...add.map((p) => ['p', p])]
  return {
    kind: BLOCKS_KIND,
    created_at: Math.max(now, (prev?.created_at ?? 0) + 1), // 端末の時計が遅れていても、置き換わるように
    tags: tags.filter(keep),
    plain: next.length ? JSON.stringify(next) : '',
  }
}

/** 端末に残したものを読む。壊れているところは捨てる。 */
export function parseBlocks(text: string | null): BlockList {
  try {
    const v = JSON.parse(text ?? '') as Record<string, unknown>
    const s = (x: unknown) => (typeof x === 'string' ? x : '')
    const people = (x: unknown) => (Array.isArray(x) ? x.filter((p): p is string => typeof p === 'string' && HEX64.test(p)) : [])
    if (!v || typeof v !== 'object') return emptyBlocks()
    const at = typeof v.at === 'number' ? v.at : 0
    return { id: s(v.id), at, open: people(v.open), sealed: s(v.sealed), read: s(v.read), hidden: people(v.hidden), bad: '' }
  } catch {
    return emptyBlocks()
  }
}

/** Face ID を閉じた・押した処理の外だった、など。開けない中身とは分ける。 */
export const isCancel = (e: unknown): boolean => ['NotAllowedError', 'AbortError', 'InvalidStateError', 'OperationError'].includes((e as { name?: string })?.name ?? '')

/**
 * 1つのアプリの中の一覧。端末に残したものをすぐ使い、新しい版が来たら入れ替える。
 * touch が true なら、開くのに鍵が要るとき、次に画面に触れたときに1回だけ Face ID を求める
 * （Safari は、触れた処理の中でしか Face ID を出さない）。閉じたら、次に開くか、一覧がまた変わるまで求めない。
 */
export class BlockBook {
  list: BlockList = emptyBlocks()
  people: Set<string> = new Set()
  private me = ''
  private waiting = false
  private asked = false
  private opening: Promise<void> | null = null
  private readonly app: string
  private readonly unseal: (payload: string) => Promise<string>
  private readonly changed: () => void
  private readonly touch: boolean

  constructor(app: string, unseal: (payload: string) => Promise<string>, changed: () => void, touch = true) {
    this.app = app
    this.unseal = unseal
    this.changed = changed
    this.touch = touch
  }

  private slot = (me: string) => `${this.app}:blocks:${me}`

  start(me: string) {
    this.me = me
    this.asked = false
    this.opening = null
    let saved: string | null = null
    try {
      saved = localStorage.getItem(this.slot(me))
    } catch {
      /* 読めなければ、リレーから読む */
    }
    this.list = parseBlocks(saved)
    this.people = this.others(this.list)
    this.askLater()
  }

  /** サインアウトと、この端末から削除で呼ぶ。 */
  forget(me: string) {
    this.me = ''
    this.list = emptyBlocks()
    this.people = new Set()
    try {
      localStorage.removeItem(this.slot(me))
    } catch {
      /* 消せなくても、鍵が合うときしか使わない */
    }
  }

  has(pubkey: string): boolean {
    return this.people.has(pubkey)
  }

  get locked(): boolean {
    return needsOpening(this.list)
  }

  /** 署名を確かめたイベントを渡す。読めなかったとき（空）は、前の一覧のまま。 */
  take(events: ListEvent[]) {
    if (!this.me) return
    const before = this.list
    let next = before
    for (const e of events) next = takeEvent(next, e, this.me)
    if (next === before) return
    if (next.sealed !== before.sealed) this.asked = false
    this.set(next)
    this.askLater()
  }

  /** 自分で書いた版。中身を知っているので、開き直さない。 */
  wrote(event: ListEvent, plain: string) {
    if (!this.me) return
    this.set(withOpened(takeEvent(this.list, event, this.me), event.content.trim() ? event.content : '', plain ? parsePrivate(plain) : []))
  }

  /** 暗号化された部分を開く。鍵を開けなかったときは例外（次にやり直せる）。 */
  open(): Promise<void> {
    if (this.opening) return this.opening
    if (!this.locked) return Promise.resolve()
    const { me } = this
    const { sealed } = this.list
    const run = (async () => {
      try {
        const tags = parsePrivate(await this.unseal(sealed))
        if (this.me === me) this.set(withOpened(this.list, sealed, tags))
      } catch (e) {
        if (isCancel(e)) throw e
        // 開けない中身。前に開いた人と、公開の人だけで続ける
        if (this.me === me) this.set({ ...this.list, bad: sealed })
      }
    })().finally(() => {
      if (this.opening === run) this.opening = null
    })
    this.opening = run
    return run
  }

  /** 自分が入っていても、自分は隠さない。 */
  private others(l: BlockList): Set<string> {
    const people = blockedPeople(l)
    people.delete(this.me)
    return people
  }

  private askLater() {
    if (!this.touch || this.waiting || this.asked || !this.locked) return
    this.waiting = true
    window.addEventListener(
      'pointerup',
      () => {
        this.waiting = false
        if (!this.me || !this.locked) return
        this.asked = true
        void this.open().catch(() => {})
      },
      { once: true, capture: true },
    )
  }

  private set(next: BlockList) {
    const before = this.people
    this.list = next
    this.people = this.others(next)
    try {
      localStorage.setItem(this.slot(this.me), JSON.stringify(next))
    } catch {
      /* 残せなければ、次に開いたときに読み直す */
    }
    if (before.size !== this.people.size || [...this.people].some((p) => !before.has(p))) this.changed()
  }
}
