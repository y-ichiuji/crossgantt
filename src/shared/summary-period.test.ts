import { describe, expect, it } from 'vitest'

import { describePeriod, relativeWeekLabel, shiftWeek, summaryWeek } from './summary-period'

/** 木曜日。 */
const TODAY = '2026-12-17'
const THIS_WEEK = { from: '2026-12-12', to: '2026-12-18' }

describe('summaryWeek', () => {
  it('土曜に始まり金曜に終わる週を返す', () => {
    expect(summaryWeek(TODAY)).toEqual(THIS_WEEK)
    // 週の始まりと終わりの日も、同じ週に入る。
    expect(summaryWeek('2026-12-12')).toEqual(THIS_WEEK)
    expect(summaryWeek('2026-12-18')).toEqual(THIS_WEEK)
    expect(summaryWeek('2026-12-19')).toEqual({ from: '2026-12-19', to: '2026-12-25' })
  })

  it('年をまたぐ週も 7 日にする', () => {
    expect(summaryWeek('2027-01-01')).toEqual({ from: '2026-12-26', to: '2027-01-01' })
  })
})

describe('shiftWeek', () => {
  it('1 週ずつ前後にずらす', () => {
    expect(shiftWeek(THIS_WEEK, -1)).toEqual({ from: '2026-12-05', to: '2026-12-11' })
    expect(shiftWeek(THIS_WEEK, 1)).toEqual({ from: '2026-12-19', to: '2026-12-25' })
  })

  it('週でない期間は、開始日を含む週にそろえてからずらす', () => {
    expect(shiftWeek({ from: '2026-12-01', to: '2026-12-31' }, 1)).toEqual({ from: '2026-12-05', to: '2026-12-11' })
  })
})

describe('期間の呼び名', () => {
  it('ちょうど今週・先週・来週なら呼び名と月日で書く', () => {
    expect(describePeriod(THIS_WEEK, TODAY)).toEqual({ label: '今週', title: '12/12（土）〜12/18（金）' })
    expect(relativeWeekLabel(shiftWeek(THIS_WEEK, -1), TODAY)).toBe('先週')
    expect(relativeWeekLabel(shiftWeek(THIS_WEEK, 1), TODAY)).toBe('来週')
  })

  it('それ以外は年付きの日付で書く', () => {
    expect(describePeriod(shiftWeek(THIS_WEEK, 2), TODAY)).toEqual({
      label: '期間',
      title: '2026/12/26（土） 〜 2027/1/1（金）'
    })
    // 週の区切りと合わない 7 日間も、週としては呼ばない。
    expect(relativeWeekLabel({ from: '2026-12-14', to: '2026-12-20' }, TODAY)).toBeNull()
  })
})
