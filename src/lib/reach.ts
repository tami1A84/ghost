// 返事をしたリレーの数が分かる問い合わせ（flow.act）。
// 丸ごと置き換わる一覧（連絡先、リレーなど）は、「読めなかった」と「もともと無い」を取り違えて書くと、中身を消してしまう。

import type { Event, Filter } from 'nostr-tools'
import { pool } from './relays'

export interface Reached {
  events: Event[]
  /** 最後まで返してきたリレーの数と、たずねた数 */
  reached: number
  asked: number
}

export async function ask(relays: string[], filter: Filter, maxWait = 6000): Promise<Reached> {
  const urls = [...new Set(relays)]
  const events = new Map<string, Event>()
  let reached = 0
  await Promise.all(
    urls.map(async (url) => {
      try {
        const relay = await pool.ensureRelay(url, { connectionTimeout: 4000 })
        await new Promise<void>((resolve) => {
          let done = false
          const end = (ok: boolean) => {
            if (done) return
            done = true
            clearTimeout(timer)
            if (ok) reached++
            queueMicrotask(() => sub.close())
            resolve()
          }
          const timer = setTimeout(() => end(false), maxWait)
          const sub = relay.subscribe([filter], {
            onevent: (e) => events.set(e.id, e),
            oneose: () => end(true),
            onclose: () => end(false),
            // nostr-tools は時間切れでも oneose を呼ぶ。返事があったときだけ数えたいので、こちらの時間切れより長くする
            eoseTimeout: maxWait + 5000,
          })
        })
      } catch {
        /* つながらないリレーは数えない */
      }
    }),
  )
  return { events: [...events.values()], reached, asked: urls.length }
}
