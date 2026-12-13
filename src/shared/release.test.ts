import { describe, expect, it } from 'vitest'

import {
  describeMilestones,
  formatDaysLeft,
  formatHours,
  formatRange,
  formatReleaseDate,
  isAwaitingReview,
  isReviewStatus,
  MAX_RELEASES,
  milestoneLabels,
  NEXT_RELEASE,
  parseReleaseTokens,
  resolveReleaseDates
} from './release'
import { makeIssue, RELEASES } from './test-fixtures'

describe('parseReleaseTokens', () => {
  it('次回を先頭に、日付を昇順に並べて重複を除く', () => {
    expect(parseReleaseTokens(['2026-09-30', 'next', '2026-09-16', '2026-09-30'])).toEqual([
      NEXT_RELEASE,
      '2026-09-16',
      '2026-09-30'
    ])
  })

  it('次回と日付以外は落とす', () => {
    expect(parseReleaseTokens(['latest', '2026-13-01', '', ' 2026-09-16 '])).toEqual(['2026-09-16'])
  })

  it('上限を超えた分は落とす', () => {
    const dates = Array.from(
      { length: MAX_RELEASES + 5 },
      (_, index) => `2026-10-${String(index + 1).padStart(2, '0')}`
    )
    expect(parseReleaseTokens(dates)).toHaveLength(MAX_RELEASES)
  })
})

describe('resolveReleaseDates', () => {
  const available = ['2026-09-01', '2026-09-16', '2026-09-30'].map((dueDate) => ({ dueDate, unfinished: false }))

  it('次回は今日以降で最も早いリリースになる', () => {
    expect(resolveReleaseDates([NEXT_RELEASE], available, '2026-09-10')).toEqual(['2026-09-16'])
  })

  it('今日がリリース日なら今日のリリースを次回とする', () => {
    expect(resolveReleaseDates([NEXT_RELEASE], available, '2026-09-16')).toEqual(['2026-09-16'])
  })

  it('今日以降のリリースが無ければ次回は何にも解決しない', () => {
    expect(resolveReleaseDates([NEXT_RELEASE], available, '2026-10-01')).toEqual([])
  })

  it('期限を過ぎても完了していない課題が残るリリースは、次回に含める', () => {
    const withLeftover = [
      { dueDate: '2026-08-20', unfinished: false },
      { dueDate: '2026-09-01', unfinished: true },
      { dueDate: '2026-09-16', unfinished: false }
    ]
    expect(resolveReleaseDates([NEXT_RELEASE], withLeftover, '2026-09-10')).toEqual(['2026-09-01', '2026-09-16'])
  })

  it('今日以降のリリースが無くても、期限を過ぎて残っているリリースには解決する', () => {
    expect(resolveReleaseDates([NEXT_RELEASE], [{ dueDate: '2026-09-01', unfinished: true }], '2026-10-01')).toEqual([
      '2026-09-01'
    ])
  })

  it('日付で選んだものは一覧に無くても残し、次回と重なれば 1 つにまとめる', () => {
    expect(resolveReleaseDates([NEXT_RELEASE, '2026-09-16', '2026-08-01'], available, '2026-09-10')).toEqual([
      '2026-08-01',
      '2026-09-16'
    ])
  })
})

describe('表記', () => {
  it('リリース日は年と曜日付きで出す', () => {
    expect(formatReleaseDate('2026-12-09')).toBe('2026/12/9（水）')
  })

  it('期間は両端を年と曜日付きで出す', () => {
    expect(formatRange('2026-12-01', '2027-01-05')).toBe('2026/12/1（火） 〜 2027/1/5（火）')
  })

  it('マイルストーンはプロジェクトキーを付けて 1 つずつ出し、キーが分からなければ名前だけにする', () => {
    const release = {
      dueDate: '2026-12-09',
      milestones: [
        { projectId: 100, name: 'v1.2' },
        { projectId: 999, name: '2026.12' }
      ],
      unfinished: false
    }
    expect(milestoneLabels(release, { 100: 'PJA' })).toEqual(['PJA v1.2', '2026.12'])
    expect(describeMilestones(release, { 100: 'PJA' })).toBe('PJA v1.2 ・ 2026.12')
  })

  it('残り日数は今日・残り・超過で書き分ける', () => {
    expect(formatDaysLeft('2026-12-04', '2026-12-09')).toBe('あと 5 日')
    expect(formatDaysLeft('2026-12-09', '2026-12-09')).toBe('今日')
    expect(formatDaysLeft('2026-12-11', '2026-12-09')).toBe('2 日超過')
  })

  it('予定時間は小数 1 桁までに丸める', () => {
    expect(formatHours(12)).toBe('12h')
    expect(formatHours(1.25)).toBe('1.3h')
  })

  it('マイルストーンはプロジェクトキーを添えて並べる', () => {
    expect(describeMilestones(RELEASES[1], { 100: 'PJA', 200: 'PJB' })).toBe('PJA v1.1 ・ PJB 2026.09')
  })

  it('プロジェクトキーが分からないマイルストーンは名前だけを出す', () => {
    expect(describeMilestones(RELEASES[1], { 100: 'PJA' })).toBe('PJA v1.1 ・ 2026.09')
  })
})

describe('isReviewStatus', () => {
  it.each(['レビュー中', 'コードレビュー待ち', 'Review', 'In review', 'REVIEW'])(
    '%s はレビュー待ちとみなす',
    (name) => {
      expect(isReviewStatus(name)).toBe(true)
    }
  )

  it.each(['処理中', '確認待ち', 'Revise'])('%s はレビュー待ちとみなさない', (name) => {
    expect(isReviewStatus(name)).toBe(false)
  })

  it('完了した課題はステータス名によらずレビュー待ちとみなさない', () => {
    expect(isAwaitingReview(makeIssue({ statusName: 'レビュー中' }))).toBe(true)
    expect(isAwaitingReview(makeIssue({ statusName: 'レビュー中', isClosed: true }))).toBe(false)
  })
})
