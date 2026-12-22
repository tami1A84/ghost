import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import {
  addDeletion,
  buildDeletion,
  buildEvent,
  buildRsvp,
  collect,
  emptyDeletions,
  isValidEvent,
  latestRsvps,
  occursOn,
  parseCalendarEvent,
} from '../src/lib/nip52'

const sk = generateSecretKey()
const pk = getPublicKey(sk)
const sign = (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, sk)

describe('予定を読む', () => {
  it('終日の予定は終わりがなければ翌日まで', () => {
    const e = sign({ kind: 31922, created_at: 1, content: '', tags: [['d', 'a'], ['title', '休み'], ['start', '2026-12-24']] })
    const ev = parseCalendarEvent(e)!
    expect(ev.allDay).toBe(true)
    expect(ev.endDate).toBe('2026-12-25')
  })

  it('始まりより前の終わりは捨てる。名前のないものは読まない', () => {
    const e = sign({ kind: 31923, created_at: 1, content: '', tags: [['d', 'a'], ['title', '会議'], ['start', '100'], ['end', '50']] })
    expect(parseCalendarEvent(e)!.end).toBeUndefined()
    const n = sign({ kind: 31923, created_at: 1, content: '', tags: [['d', 'a'], ['start', '100']] })
    expect(parseCalendarEvent(n)).toBeNull()
  })

  it('名前と場所から見えない文字を除き、リンクは https だけ', () => {
    const e = sign({
      kind: 31923,
      created_at: 1,
      content: '',
      tags: [['d', 'a'], ['title', 'a\u202eb\nc'], ['start', '100'], ['r', 'javascript:alert(1)'], ['r', 'https://example.com/x']],
    })
    const ev = parseCalendarEvent(e)!
    expect(ev.title).toBe('a b c')
    expect(ev.links).toEqual(['https://example.com/x'])
  })

  it('署名の壊れたイベントは受け取らない', () => {
    const e = sign({ kind: 31922, created_at: 1, content: '', tags: [['d', 'a'], ['title', 'x'], ['start', '2026-01-01']] })
    expect(isValidEvent(e)).toBe(true)
    expect(isValidEvent({ ...e, content: 'changed' })).toBe(false)
  })
})

describe('まとめる', () => {
  it('同じ座標はいちばん新しい版、作者の削除で消える', () => {
    const v1 = sign({ kind: 31922, created_at: 10, content: '', tags: [['d', 'x'], ['title', '古い'], ['start', '2026-01-01']] })
    const v2 = sign({ kind: 31922, created_at: 20, content: '', tags: [['d', 'x'], ['title', '新しい'], ['start', '2026-01-01']] })
    const dels = emptyDeletions()
    expect([...collect([v1, v2], dels).values()][0]!.title).toBe('新しい')
    const ev = parseCalendarEvent(v2)!
    addDeletion(dels, sign(buildDeletion(ev, 30)))
    expect(collect([v1, v2], dels).size).toBe(0)
  })

  it('他人の kind:5 では消えない', () => {
    const v = sign({ kind: 31922, created_at: 10, content: '', tags: [['d', 'x'], ['title', 'a'], ['start', '2026-01-01']] })
    const other = generateSecretKey()
    const del = finalizeEvent({ kind: 5, created_at: 20, content: '', tags: [['a', `31922:${pk}:x`], ['e', v.id]] }, other)
    const dels = emptyDeletions()
    addDeletion(dels, del)
    expect(collect([v], dels).size).toBe(1)
  })

  it('出欠は予定ごとの最新', async () => {
    const v = sign({ kind: 31923, created_at: 10, content: '', tags: [['d', 'x'], ['title', 'a'], ['start', '100']] })
    const ev = parseCalendarEvent(v)!
    const r1 = sign(await buildRsvp(ev, 'accepted', 20))
    const r2 = sign(await buildRsvp(ev, 'declined', 30))
    expect(r1.tags.find((t) => t[0] === 'd')![1]).toBe(r2.tags.find((t) => t[0] === 'd')![1])
    expect(r2.tags.some((t) => t[0] === 'fb')).toBe(false)
    expect(latestRsvps([r1, r2], pk).get(ev.coord)!.status).toBe('declined')
  })
})

describe('書く', () => {
  it('時刻つきは D タグとタイムゾーン、編集しても d と知らないタグを残す', () => {
    const t = buildEvent({ title: '会議', location: '', content: '', allDay: false, start: 86400 * 3 + 3600, end: 86400 * 4 + 60, tzid: 'Asia/Tokyo' }, undefined, 5)
    expect(t.kind).toBe(31923)
    expect(t.tags.filter((x) => x[0] === 'D').map((x) => x[1])).toEqual(['3', '4'])
    const prev = parseCalendarEvent(sign({ ...t, tags: [...t.tags, ['t', 'nostr']] }))!
    const t2 = buildEvent({ title: '会議2', location: '東京', content: 'メモ', allDay: false, start: 100, end: 200 }, prev, 6)
    expect(t2.tags.find((x) => x[0] === 'd')![1]).toBe(prev.d)
    expect(t2.tags).toContainEqual(['t', 'nostr'])
    expect(t2.tags).toContainEqual(['location', '東京'])
    expect(t2.tags.filter((x) => x[0] === 'D')).toEqual([['D', '0']])
  })

  it('終日の1日だけなら end を書かない', () => {
    const t = buildEvent({ title: '休み', location: '', content: '', allDay: true, startDate: '2026-12-24', endDate: '2026-12-25' })
    expect(t.tags.some((x) => x[0] === 'end')).toBe(false)
  })
})

describe('並べる', () => {
  it('日にかかるか', () => {
    const v = sign({ kind: 31923, created_at: 1, content: '', tags: [['d', 'x'], ['title', 'a'], ['start', '100'], ['end', '200']] })
    const ev = parseCalendarEvent(v)!
    expect(occursOn(ev, '1970-01-01', 0, 86400)).toBe(true)
    expect(occursOn(ev, '1970-01-02', 200, 86600)).toBe(false)
    const ad = parseCalendarEvent(sign({ kind: 31922, created_at: 1, content: '', tags: [['d', 'y'], ['title', 'b'], ['start', '2026-12-24'], ['end', '2026-12-26']] }))!
    expect(occursOn(ad, '2026-12-25', 0, 0)).toBe(true)
    expect(occursOn(ad, '2026-12-26', 0, 0)).toBe(false)
  })
})
