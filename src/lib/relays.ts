// リレーとの通信（flow.publish）。共通部品：nostr-tools の SimplePool（メッセージ・リレーと同じ）。
// 読むときは REQ と CLOSE だけ。署名して送るのは、人が押したときだけ。

import { SimplePool } from 'nostr-tools/pool'
import type { Event, Filter } from 'nostr-tools'
import { AGGREGATORS, FALLBACK } from './feed'

export { AGGREGATORS, FALLBACK }

export const pool = new SimplePool({ enablePing: true, enableReconnect: true })

const uniq = (xs: string[]) => [...new Set(xs)]

export async function query(relays: string[], filter: Filter, maxWait = 5000): Promise<Event[]> {
  const targets = uniq(relays)
  if (!targets.length) return []
  try {
    return await pool.querySync(targets, filter, { maxWait })
  } catch {
    return []
  }
}

/** 送る。OK true を返したリレーの一覧。timeoutMs のあいだ返らなければ、そこまでの分。 */
export async function publish(relays: string[], event: Event, timeoutMs = 12000): Promise<string[]> {
  const targets = uniq(relays)
  if (!targets.length) return []
  const ok: string[] = []
  const ps = pool.publish(targets, event, { maxWait: timeoutMs })
  await Promise.race([
    Promise.allSettled(ps.map((p, i) => p.then(() => void ok.push(targets[i]!)))),
    new Promise((r) => setTimeout(r, timeoutMs)),
  ])
  return ok
}
