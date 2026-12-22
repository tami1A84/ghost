// 日付と時刻（foundation.time）。画面はこの端末のタイムゾーン。週は日曜から。
// DOM に触れないので、テストからも使える。

export const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']
const WEEKDAY_LONG = ['日曜日', '月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日']

export interface YMD {
  y: number
  m: number // 1–12
  d: number
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 'YYYY-MM-DD'（ローカルの日）。 */
export function key(v: YMD | Date): string {
  if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
  return `${v.y}-${pad(v.m)}-${pad(v.d)}`
}

/** 'YYYY-MM-DD' を読む。実在しない日は null。 */
export function parseKey(s: string): YMD | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return { y, m: mo, d }
}

export function todayKey(now = new Date()): string {
  return key(now)
}

/** ローカルの日の始まり（Unix 秒）。 */
export function dayStart(k: string): number {
  const p = parseKey(k)!
  return Math.floor(new Date(p.y, p.m - 1, p.d).getTime() / 1000)
}

/** n 日あとの日。 */
export function addDays(k: string, n: number): string {
  const p = parseKey(k)!
  return key(new Date(p.y, p.m - 1, p.d + n))
}

/** 日付だけの計算（タイムゾーンに左右されない）。 */
export function addDaysUTC(k: string, n: number): string {
  const p = parseKey(k)!
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + n))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

export function weekday(k: string): number {
  const p = parseKey(k)!
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** その日を含む週の日曜。 */
export function weekStart(k: string): string {
  return addDaysUTC(k, -weekday(k))
}

/** 月を n 動かす。 */
export function addMonths(y: number, m: number, n: number): { y: number; m: number } {
  const i = y * 12 + (m - 1) + n
  return { y: Math.floor(i / 12), m: (i % 12) + 1 }
}

export function monthKey(y: number, m: number): string {
  return `${y}-${pad(m)}`
}

/** 「18:00」（時は0で埋めない）。 */
export function hm(sec: number): string {
  const d = new Date(sec * 1000)
  return `${d.getHours()}:${pad(d.getMinutes())}`
}

/** 「2026年12月24日 木曜日」 */
export function dayLine(k: string): string {
  const p = parseKey(k)!
  return `${p.y}年${p.m}月${p.d}日 ${WEEKDAY_LONG[weekday(k)]}`
}

/** 「2026年12月24日(木)」 */
export function dateWithWeekday(k: string): string {
  const p = parseKey(k)!
  return `${p.y}年${p.m}月${p.d}日(${WEEKDAYS[weekday(k)]})`
}

/** 「12月24日(木)」 */
export function shortDate(k: string): string {
  const p = parseKey(k)!
  return `${p.m}月${p.d}日(${WEEKDAYS[weekday(k)]})`
}

/** Unix 秒 → ローカルの日 */
export function keyOf(sec: number): string {
  return key(new Date(sec * 1000))
}

/** datetime-local の値（YYYY-MM-DDTHH:MM）↔ Unix 秒 */
export function toLocalInput(sec: number): string {
  const d = new Date(sec * 1000)
  return `${key(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function fromLocalInput(v: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v)
  if (!m) return null
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : null
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** NIP-52 の D タグ：予定がかかる日ごとの floor(秒 / 86400)。多くても62日分。 */
export function dTags(start: number, end?: number): string[] {
  const first = Math.floor(start / 86400)
  const last = Math.floor(Math.max(start, (end ?? start) - 1) / 86400)
  const out: string[] = []
  for (let d = first; d <= last && out.length < 62; d++) out.push(String(d))
  return out
}
