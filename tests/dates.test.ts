import { describe, expect, it } from 'vitest'
import { addDaysUTC, addMonths, dateWithWeekday, dayLine, dTags, hm, parseKey, weekStart } from '../src/lib/dates'

describe('日付', () => {
  it('実在しない日は読まない', () => {
    expect(parseKey('2026-02-30')).toBeNull()
    expect(parseKey('2026-12-24')).toEqual({ y: 2026, m: 12, d: 24 })
  })
  it('週は日曜から', () => {
    expect(weekStart('2026-12-24')).toBe('2026-12-20')
  })
  it('月と日の計算', () => {
    expect(addMonths(2026, 12, 1)).toEqual({ y: 2027, m: 1 })
    expect(addMonths(2026, 1, -1)).toEqual({ y: 2025, m: 12 })
    expect(addDaysUTC('2026-12-31', 1)).toBe('2027-01-01')
  })
  it('言葉', () => {
    expect(dayLine('2026-12-24')).toBe('2026年12月24日 木曜日')
    expect(dateWithWeekday('2026-12-24')).toBe('2026年12月24日(木)')
    expect(hm(new Date(2026, 0, 1, 9, 5).getTime() / 1000)).toBe('9:05')
  })
  it('D タグ', () => {
    expect(dTags(86400 * 2 + 10)).toEqual(['2'])
    expect(dTags(86400 * 2, 86400 * 3)).toEqual(['2'])
  })
})
