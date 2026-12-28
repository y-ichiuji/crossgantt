import { describe, expect, it } from 'vitest'

import {
  barGeometry,
  buildChildIndex,
  buildScale,
  descendsFrom,
  filterByRange,
  formatPeriod,
  groupIssues,
  hasNoDate,
  holidayBands,
  isOverdue,
  issuesInPeriod,
  issueSpan,
  issuesToCount,
  minorTicks,
  monthTicks,
  nestedIssueIds,
  FALLBACK_STATUS_COLOR,
  PROJECT_COLORS,
  projectColor,
  readableTextColor,
  relativeLuminance,
  releaseTickTitles,
  releaseTimelineRange,
  statusColor,
  summarizeProgress,
  resolveBar,
  todayBand,
  weekendBands,
  xOf
} from './gantt'
import type { GanttIssue } from './types'

const TODAY = '2026-09-10'

function makeIssue(overrides: Partial<GanttIssue> = {}): GanttIssue {
  return {
    id: 1,
    issueKey: 'PJA-1',
    summary: 'テスト課題',
    url: 'https://example.backlog.jp/view/PJA-1',
    projectId: 100,
    projectKey: 'PJA',
    assigneeId: 10,
    assigneeName: '山田太郎',
    statusId: 1,
    statusName: '未対応',
    statusColor: '#ed8077',
    isClosed: false,
    startDate: '2026-09-01',
    dueDate: '2026-09-15',
    estimatedHours: null,
    actualHours: null,
    parentIssueId: null,
    milestoneNames: [],
    releaseDates: [],
    categoryNames: [],
    ...overrides
  }
}

describe('resolveBar', () => {
  it('開始日と期限日があれば範囲バーになる', () => {
    expect(resolveBar(makeIssue(), TODAY)).toEqual({ kind: 'range', start: '2026-09-01', end: '2026-09-15' })
  })

  it('開始日と期限日が逆転していても順序を正す', () => {
    const bar = resolveBar(makeIssue({ startDate: '2026-09-20', dueDate: '2026-09-05' }), TODAY)
    expect(bar).toEqual({ kind: 'range', start: '2026-09-05', end: '2026-09-20' })
  })

  it('期限日のみならマーカーになる', () => {
    const bar = resolveBar(makeIssue({ startDate: null }), TODAY)
    expect(bar).toEqual({ kind: 'due-marker', start: '2026-09-15', end: '2026-09-15' })
  })

  it('開始日のみなら今日までのバーになる', () => {
    const bar = resolveBar(makeIssue({ dueDate: null }), TODAY)
    expect(bar).toEqual({ kind: 'open-ended', start: '2026-09-01', end: TODAY })
  })

  it('開始日が未来なら 1 日分のバーになる', () => {
    const bar = resolveBar(makeIssue({ startDate: '2026-09-20', dueDate: null }), TODAY)
    expect(bar).toEqual({ kind: 'open-ended', start: '2026-09-20', end: '2026-09-20' })
  })

  it('日付が無ければ null', () => {
    expect(resolveBar(makeIssue({ startDate: null, dueDate: null }), TODAY)).toBeNull()
  })

  it('日付が無くマイルストーンに期限があれば、その日のマーカーになる', () => {
    const bar = resolveBar(makeIssue({ startDate: null, dueDate: null, releaseDates: ['2026-09-30'] }), TODAY)
    expect(bar).toEqual({ kind: 'milestone-marker', start: '2026-09-30', end: '2026-09-30' })
  })

  it('課題自身に日付があればマイルストーンの期限日は使わない', () => {
    expect(resolveBar(makeIssue({ startDate: null, releaseDates: ['2026-09-30'] }), TODAY)?.kind).toBe('due-marker')
    expect(resolveBar(makeIssue({ dueDate: null, releaseDates: ['2026-09-30'] }), TODAY)?.kind).toBe('open-ended')
  })
})

describe('isOverdue', () => {
  it('期限切れかつ未完了なら true', () => {
    expect(isOverdue(makeIssue({ dueDate: '2026-09-09' }), TODAY)).toBe(true)
  })

  it('期限が今日なら false', () => {
    expect(isOverdue(makeIssue({ dueDate: TODAY }), TODAY)).toBe(false)
  })

  it('完了済みなら false', () => {
    expect(isOverdue(makeIssue({ dueDate: '2026-09-09', isClosed: true }), TODAY)).toBe(false)
  })

  it('期限日が無ければ false', () => {
    expect(isOverdue(makeIssue({ dueDate: null }), TODAY)).toBe(false)
  })

  it('日付が無い課題はマイルストーンの期限日で判定する', () => {
    const issue = makeIssue({ startDate: null, dueDate: null, releaseDates: ['2026-09-09'] })
    expect(isOverdue(issue, TODAY)).toBe(true)
    expect(isOverdue({ ...issue, isClosed: true }, TODAY)).toBe(false)
  })

  it('開始日だけの課題はマイルストーンの期限日では判定しない', () => {
    expect(isOverdue(makeIssue({ dueDate: null, releaseDates: ['2026-09-09'] }), TODAY)).toBe(false)
  })
})

describe('hasNoDate', () => {
  it('両方 null のときだけ true', () => {
    expect(hasNoDate(makeIssue({ startDate: null, dueDate: null }))).toBe(true)
    expect(hasNoDate(makeIssue({ startDate: null }))).toBe(false)
  })

  it('課題自身の日付だけを見る（マイルストーンの期限日は問わない）', () => {
    expect(hasNoDate(makeIssue({ startDate: null, dueDate: null, releaseDates: ['2026-09-30'] }))).toBe(true)
  })
})

describe('filterByRange', () => {
  const issues = [
    makeIssue({ id: 1, startDate: '2026-09-01', dueDate: '2026-09-05' }),
    makeIssue({ id: 2, startDate: '2026-01-01', dueDate: '2026-12-31' }),
    makeIssue({ id: 3, startDate: '2026-11-01', dueDate: '2026-11-10' }),
    makeIssue({ id: 4, startDate: null, dueDate: null })
  ]

  it('表示期間に重なる課題だけを残す', () => {
    const result = filterByRange(issues, '2026-09-01', '2026-09-30', TODAY)
    expect(result.map((issue) => issue.id)).toEqual([1, 2])
  })

  it('期間をまたぐ長期課題も含む', () => {
    const result = filterByRange(issues, '2026-06-01', '2026-06-30', TODAY)
    expect(result.map((issue) => issue.id)).toEqual([2])
  })

  it('マイルストーンの期限日が期間内なら日付の無い課題も残す', () => {
    const milestone = [
      makeIssue({ id: 5, startDate: null, dueDate: null, releaseDates: ['2026-09-20'] }),
      makeIssue({ id: 6, startDate: null, dueDate: null, releaseDates: ['2026-10-20'] })
    ]
    const result = filterByRange(milestone, '2026-09-01', '2026-09-30', TODAY)
    expect(result.map((issue) => issue.id)).toEqual([5])
  })
})

describe('formatPeriod', () => {
  it('日付の組み合わせごとに期間を表す', () => {
    expect(formatPeriod(makeIssue())).toBe('9/1 〜 9/15')
    expect(formatPeriod(makeIssue({ startDate: null }))).toBe('期限 9/15')
    expect(formatPeriod(makeIssue({ dueDate: null }))).toBe('9/1 〜 (期限未設定)')
    expect(formatPeriod(makeIssue({ startDate: null, dueDate: null }))).toBe('日付未設定')
  })

  it('開始日と期限日が逆転していればバーと同じく順序を正す', () => {
    expect(formatPeriod(makeIssue({ startDate: '2026-09-20', dueDate: '2026-09-05' }))).toBe('9/5 〜 9/20')
  })

  it('日付の無い課題はマイルストーンの期限日を出し、開始日だけの課題には使わない', () => {
    const releaseDates = ['2026-09-30']
    expect(formatPeriod(makeIssue({ startDate: null, dueDate: null, releaseDates }))).toBe('マイルストーン期限 9/30')
    expect(formatPeriod(makeIssue({ dueDate: null, releaseDates }))).toBe('9/1 〜 (期限未設定)')
  })
})

describe('buildChildIndex', () => {
  it('親課題 ID ごとに子課題を並び順で集める', () => {
    const index = buildChildIndex([
      makeIssue({ id: 1 }),
      makeIssue({ id: 2, parentIssueId: 1, startDate: '2026-09-10' }),
      makeIssue({ id: 3, parentIssueId: 1, startDate: '2026-09-05' }),
      makeIssue({ id: 4, parentIssueId: 3 })
    ])
    expect(index.get(1)?.map((issue) => issue.id)).toEqual([3, 2])
    expect(index.get(3)?.map((issue) => issue.id)).toEqual([4])
    expect(index.has(2)).toBe(false)
  })

  it('親が取得結果に無くても子課題は親 ID で引ける', () => {
    expect(buildChildIndex([makeIssue({ id: 2, parentIssueId: 99 })]).get(99)?.length).toBe(1)
  })

  it('自分自身を親に指す壊れたデータは結ばない', () => {
    expect(buildChildIndex([makeIssue({ id: 1, parentIssueId: 1 })]).size).toBe(0)
  })
})

describe('nestedIssueIds', () => {
  it('親が同じ一覧にいる子課題と孫課題を返す', () => {
    const nested = nestedIssueIds([
      makeIssue({ id: 1 }),
      makeIssue({ id: 2, parentIssueId: 1 }),
      makeIssue({ id: 3, parentIssueId: 2 }),
      makeIssue({ id: 4, parentIssueId: 99 })
    ])
    expect([...nested].toSorted((a, b) => a - b)).toEqual([2, 3])
  })

  it('親子が輪になった課題は含めず、輪にぶら下がる課題は含める', () => {
    const nested = nestedIssueIds([
      makeIssue({ id: 1, parentIssueId: 2 }),
      makeIssue({ id: 2, parentIssueId: 1 }),
      makeIssue({ id: 3, parentIssueId: 1 }),
      makeIssue({ id: 4, parentIssueId: 4 })
    ])
    expect([...nested]).toEqual([3])
  })
})

describe('descendsFrom', () => {
  const issues = [
    makeIssue({ id: 1 }),
    makeIssue({ id: 2, parentIssueId: 1 }),
    makeIssue({ id: 3, parentIssueId: 2 }),
    makeIssue({ id: 5, parentIssueId: 6 }),
    makeIssue({ id: 6, parentIssueId: 5 })
  ]
  const byId = new Map(issues.map((issue) => [issue.id, issue]))

  it('祖先をたどって行に出た課題に着くか', () => {
    expect(descendsFrom(issues[2], byId, new Set([1]))).toBe(true)
    expect(descendsFrom(issues[2], byId, new Set([2]))).toBe(true)
    expect(descendsFrom(issues[0], byId, new Set([1]))).toBe(false)
    expect(descendsFrom(issues[2], byId, new Set([9]))).toBe(false)
  })

  it('親子が輪になっていても止まる', () => {
    expect(descendsFrom(issues[3], byId, new Set([1]))).toBe(false)
  })
})

describe('groupIssues', () => {
  const issues = [
    makeIssue({ id: 1, assigneeId: 10, assigneeName: '山田太郎', projectId: 100, projectKey: 'PJA' }),
    makeIssue({ id: 2, assigneeId: 20, assigneeName: '佐藤花子', projectId: 200, projectKey: 'PJB' }),
    makeIssue({ id: 3, assigneeId: null, assigneeName: null, dueDate: '2026-09-01' })
  ]

  it('担当者別にまとめ、未割り当てを末尾に置く', () => {
    const groups = groupIssues(issues, ['assignee'], TODAY)
    expect(groups.map((group) => group.label)).toEqual(['佐藤花子', '山田太郎', '未割り当て'])
  })

  it('遅延件数を数える', () => {
    const groups = groupIssues(issues, ['assignee'], TODAY)
    const unassigned = groups.find((group) => group.label === '未割り当て')
    expect(unassigned?.overdueCount).toBe(1)
  })

  it('プロジェクト別ではプロジェクト名を使う', () => {
    const groups = groupIssues(issues, ['project'], TODAY, { 100: 'プロジェクトA', 200: 'プロジェクトB' })
    expect(groups.map((group) => group.label)).toEqual(['プロジェクトA', 'プロジェクトB'])
  })

  it('マイルストーンの期限日で描く課題は、その日を期限日として並べる', () => {
    const groups = groupIssues(
      [
        makeIssue({ id: 1, issueKey: 'PJA-1', startDate: null, dueDate: '2026-09-25' }),
        makeIssue({ id: 2, issueKey: 'PJA-2', startDate: null, dueDate: null, releaseDates: ['2026-09-12'] })
      ],
      ['project'],
      TODAY
    )
    expect(groups[0].issues.map((issue) => issue.id)).toEqual([2, 1])
  })

  it('プロジェクト名が無ければプロジェクトキーで代替する', () => {
    const groups = groupIssues([issues[0]], ['project'], TODAY)
    expect(groups[0].label).toBe('PJA')
  })

  it('マイルストーン別では複数所属の課題が両方に現れる', () => {
    const multi = makeIssue({ id: 9, milestoneNames: ['v1.0', 'v1.1'] })
    const none = makeIssue({ id: 10, milestoneNames: [] })
    const groups = groupIssues([multi, none], ['milestone'], TODAY)
    expect(groups.map((group) => group.label)).toEqual(['v1.0', 'v1.1', 'マイルストーンなし'])
    expect(groups[0].issues).toHaveLength(1)
    expect(groups[1].issues).toHaveLength(1)
  })

  it('グループ内は開始日順に並ぶ', () => {
    const groups = groupIssues(
      [
        makeIssue({ id: 1, assigneeId: 10, assigneeName: 'A', startDate: '2026-09-20' }),
        makeIssue({ id: 2, assigneeId: 10, assigneeName: 'A', startDate: '2026-09-01' })
      ],
      ['assignee'],
      TODAY
    )
    expect(groups[0].issues.map((issue) => issue.id)).toEqual([2, 1])
  })
})

describe('多段のグルーピング', () => {
  // 並び順を見るテストがあるため、カテゴリ名は照合順序の揺れない ASCII にする。
  const inA = makeIssue({ id: 1, projectId: 100, projectKey: 'PJA', categoryNames: ['A'] })
  const inB = makeIssue({ id: 2, projectId: 100, projectKey: 'PJA', categoryNames: ['B'] })
  const inBoth = makeIssue({ id: 3, projectId: 100, projectKey: 'PJA', categoryNames: ['A', 'B'] })
  const otherProject = makeIssue({ id: 4, projectId: 200, projectKey: 'PJB', categoryNames: ['A'] })
  const noCategory = makeIssue({ id: 5, projectId: 100, projectKey: 'PJA', categoryNames: [] })

  it('大項目の下に中項目がぶら下がる', () => {
    const groups = groupIssues([inA, inB], ['project', 'category'], TODAY)
    expect(groups.map((group) => group.label)).toEqual(['PJA'])
    expect(groups[0].children.map((group) => group.label)).toEqual(['A', 'B'])
  })

  it('課題が入るのは最下段だけ', () => {
    const groups = groupIssues([inA], ['project', 'category'], TODAY)
    expect(groups[0].issues).toEqual([])
    expect(groups[0].children[0].issues.map((issue) => issue.id)).toEqual([1])
  })

  it('段ごとに深さと軸を持つ', () => {
    const groups = groupIssues([inA], ['project', 'category'], TODAY)
    expect(groups[0]).toMatchObject({ depth: 0, groupBy: 'project' })
    expect(groups[0].children[0]).toMatchObject({ depth: 1, groupBy: 'category' })
  })

  it('複数のカテゴリを持つ課題は中項目の両方に現れる', () => {
    const groups = groupIssues([inBoth], ['project', 'category'], TODAY)
    expect(groups[0].children.map((group) => group.label)).toEqual(['A', 'B'])
    expect(groups[0].children[0].issues).toHaveLength(1)
    expect(groups[0].children[1].issues).toHaveLength(1)
  })

  it('上の段の件数は重複を除いた実数になる', () => {
    const groups = groupIssues([inBoth], ['project', 'category'], TODAY)
    // 2 つのカテゴリに現れるが、課題そのものは 1 件しかない。
    expect(groups[0].issueCount).toBe(1)
  })

  it('遅延件数も重複を除いて上の段へ集計する', () => {
    const overdue = makeIssue({ id: 6, categoryNames: ['A', 'B'], dueDate: '2026-09-01' })
    const groups = groupIssues([overdue], ['project', 'category'], TODAY)
    expect(groups[0].overdueCount).toBe(1)
  })

  it('値なしのグループは段ごとに末尾へ置く', () => {
    const groups = groupIssues([inA, noCategory], ['project', 'category'], TODAY)
    expect(groups[0].children.map((group) => group.label)).toEqual(['A', 'カテゴリなし'])
  })

  it('同じ名前の中項目でも大項目が違えば別のグループになる', () => {
    const groups = groupIssues([inA, otherProject], ['project', 'category'], TODAY)
    const keys = groups.flatMap((group) => group.children.map((child) => child.key))
    expect(new Set(keys).size).toBe(2)
  })

  it('3 段まで重ねられる', () => {
    const groups = groupIssues([inA], ['project', 'category', 'assignee'], TODAY)
    expect(groups[0].children[0].children.map((group) => group.label)).toEqual(['山田太郎'])
    expect(groups[0].children[0].children[0].issues).toHaveLength(1)
  })

  it('名前に区切り文字が入っていても段をまたいでキーが衝突しない', () => {
    // 退避しないと、どちらの課題も `/n:A/n:B/n:C` という同じキーへ落ちる。
    const left = makeIssue({ id: 7, milestoneNames: ['A/n:B'], categoryNames: ['C'] })
    const right = makeIssue({ id: 8, milestoneNames: ['A'], categoryNames: ['B/n:C'] })
    const groups = groupIssues([left, right], ['milestone', 'category'], TODAY)
    const keys = groups.flatMap((group) => group.children.map((child) => child.key))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('1 段だけでも最下段として課題を持つ', () => {
    const groups = groupIssues([inA], ['category'], TODAY)
    expect(groups[0].children).toEqual([])
    expect(groups[0].issues).toHaveLength(1)
  })
})

describe('タイムラインの座標計算', () => {
  const scale = buildScale('2026-09-01', '2026-09-30', 'day')

  it('スケールの幅は日数 × 1 日あたりのピクセル数', () => {
    expect(scale.days).toBe(30)
    expect(scale.width).toBe(30 * scale.pxPerDay)
  })

  it('xOf は開始日からの日数で位置を求める', () => {
    expect(xOf('2026-09-01', scale)).toBe(0)
    expect(xOf('2026-09-11', scale)).toBe(10 * scale.pxPerDay)
  })

  it('barGeometry は終端の当日分を含む', () => {
    const geometry = barGeometry({ kind: 'range', start: '2026-09-01', end: '2026-09-01' }, scale)
    expect(geometry).toEqual({ left: 0, width: scale.pxPerDay, clippedStart: false, clippedEnd: false })
  })

  it('表示期間からはみ出す分は切り詰めてフラグを立てる', () => {
    const geometry = barGeometry({ kind: 'range', start: '2026-08-01', end: '2026-10-31' }, scale)
    expect(geometry.left).toBe(0)
    expect(geometry.width).toBe(30 * scale.pxPerDay)
    expect(geometry.clippedStart).toBe(true)
    expect(geometry.clippedEnd).toBe(true)
  })
})

describe('目盛り', () => {
  it('monthTicks は月ごとに区切る', () => {
    const scale = buildScale('2026-09-15', '2026-11-10', 'week')
    const ticks = monthTicks(scale)
    expect(ticks.map((tick) => tick.label)).toEqual(['2026年9月', '2026年10月', '2026年11月'])
    expect(ticks[0].left).toBe(0)
    // 9/15〜9/30 の 16 日分
    expect(ticks[0].width).toBe(16 * scale.pxPerDay)
  })

  it('minorTicks は日ズームで 1 日ごとに出る', () => {
    const scale = buildScale('2026-09-01', '2026-09-03', 'day')
    expect(minorTicks(scale, 'day').map((tick) => tick.label)).toEqual(['1', '2', '3'])
  })

  it('minorTicks は週ズームで週ごとに出る', () => {
    const scale = buildScale('2026-09-01', '2026-09-21', 'week')
    const ticks = minorTicks(scale, 'week')
    expect(ticks[0].label).toBe('9/1')
    expect(ticks).toHaveLength(4)
  })

  it('weekendBands は日ズームのときだけ返る', () => {
    const scale = buildScale('2026-09-01', '2026-09-14', 'day')
    expect(weekendBands(scale, 'day')).toHaveLength(4)
    expect(weekendBands(scale, 'week')).toHaveLength(0)
  })
})

describe('holidayBands', () => {
  const GOLDEN_WEEK = [
    { dateKey: '2026-04-29', name: '昭和の日' },
    { dateKey: '2026-05-03', name: '憲法記念日' },
    { dateKey: '2026-05-04', name: 'みどりの日' },
    { dateKey: '2026-05-05', name: 'こどもの日' },
    { dateKey: '2026-05-06', name: '振替休日' }
  ]

  it('日ズームでは祝日を 1 日分の帯にする', () => {
    const scale = buildScale('2026-04-25', '2026-05-10', 'day')
    const bands = holidayBands(scale, 'day', GOLDEN_WEEK)
    expect(bands.map((band) => [band.key, band.label])).toEqual(
      GOLDEN_WEEK.map((holiday) => [holiday.dateKey, holiday.name])
    )
    expect(bands[0].left).toBe(4 * scale.pxPerDay)
    expect(bands[0].width).toBe(scale.pxPerDay)
  })

  it('表示期間の外にある祝日は落とす', () => {
    const scale = buildScale('2026-05-01', '2026-05-10', 'day')
    const bands = holidayBands(scale, 'day', GOLDEN_WEEK)
    expect(bands.map((band) => band.key)).toEqual(['2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06'])
  })

  it('週・月ズームでは出さない', () => {
    const scale = buildScale('2026-04-25', '2026-05-10', 'week')
    expect(holidayBands(scale, 'week', GOLDEN_WEEK)).toHaveLength(0)
    expect(holidayBands(scale, 'month', GOLDEN_WEEK)).toHaveLength(0)
  })

  it('祝日が無ければ空', () => {
    const scale = buildScale('2026-06-01', '2026-06-30', 'day')
    expect(holidayBands(scale, 'day', [])).toHaveLength(0)
  })
})

describe('todayBand', () => {
  const scale = buildScale('2026-09-01', '2026-09-30', 'day')

  it('日ズームでは今日 1 日分の列になる', () => {
    const band = todayBand(scale, 'day', '2026-09-10')
    expect(band).toEqual({
      key: '2026-09-10',
      label: '',
      left: 9 * scale.pxPerDay,
      width: scale.pxPerDay
    })
  })

  it('週ズームでは今日を含む 1 週間の列になる', () => {
    const weekScale = buildScale('2026-09-01', '2026-09-30', 'week')
    // 2026-09-10 は木曜。週の始まりは 9/7（月）。
    const band = todayBand(weekScale, 'week', '2026-09-10')
    expect(band?.key).toBe('2026-09-07')
    expect(band?.width).toBe(7 * weekScale.pxPerDay)
  })

  it('週の一部が表示期間の外なら、はみ出す分を切り詰める', () => {
    const weekScale = buildScale('2026-09-09', '2026-09-30', 'week')
    const band = todayBand(weekScale, 'week', '2026-09-10')
    // 9/7〜9/8 は表示期間の外なので 9/9〜9/13 の 5 日分。
    expect(band?.left).toBe(0)
    expect(band?.width).toBe(5 * weekScale.pxPerDay)
  })

  it('目盛りの区切りと一致するので、ヘッダー側の強調に使える', () => {
    const ticks = minorTicks(scale, 'day')
    const band = todayBand(scale, 'day', '2026-09-10')
    expect(ticks.some((tick) => tick.key === band?.key)).toBe(true)
  })

  it('今日が表示期間の外なら null', () => {
    expect(todayBand(scale, 'day', '2026-08-31')).toBeNull()
    expect(todayBand(scale, 'day', '2026-10-01')).toBeNull()
  })

  it('表示期間の端でも列を返す', () => {
    expect(todayBand(scale, 'day', '2026-09-01')?.left).toBe(0)
    expect(todayBand(scale, 'day', '2026-09-30')?.left).toBe(29 * scale.pxPerDay)
  })
})

describe('projectColor', () => {
  it('同じ ID なら常に同じ色になる', () => {
    expect(projectColor(123)).toBe(projectColor(123))
  })

  it('負の ID でも範囲内の色を返す', () => {
    expect(PROJECT_COLORS).toContain(projectColor(-7))
  })

  it('切りのよい ID どうしでも色が衝突しにくい', () => {
    const colors = [100, 200, 300, 400, 500].map(projectColor)
    expect(new Set(colors).size).toBeGreaterThanOrEqual(4)
  })
})

describe('statusColor', () => {
  it('Backlog のステータス色をそのまま使う', () => {
    expect(statusColor(makeIssue({ statusColor: '#4488c5' }))).toBe('#4488c5')
  })

  it('色が無ければフォールバックする', () => {
    expect(statusColor(makeIssue({ statusColor: null }))).toBe(FALLBACK_STATUS_COLOR)
  })
})

describe('relativeLuminance', () => {
  it('白は 1、黒は 0', () => {
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5)
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 5)
  })

  it('3 桁の短縮形も扱える', () => {
    expect(relativeLuminance('#fff')).toBeCloseTo(relativeLuminance('#ffffff'), 5)
  })

  it('解釈できない色は暗いものとして扱う', () => {
    expect(relativeLuminance('rebeccapurple')).toBe(0)
    expect(relativeLuminance('')).toBe(0)
  })
})

describe('readableTextColor', () => {
  it('明るい背景には濃い文字を選ぶ', () => {
    // Backlog の「完了」の既定色。
    expect(readableTextColor('#b0be3c')).toBe('#1c2430')
    expect(readableTextColor('#ffffff')).toBe('#1c2430')
  })

  it('暗い背景には白い文字を選ぶ', () => {
    expect(readableTextColor('#000000')).toBe('#ffffff')
    expect(readableTextColor('#1f2937')).toBe('#ffffff')
  })

  it('中間の明るさでもコントラストの高い方を選ぶ', () => {
    // 輝度 0.18〜0.45 の色は、白文字だとコントラスト比が 3:1 を割り込む。
    // フォールバック色 #94a3b8 は白だと 2.56:1、濃色なら 6.09:1。
    expect(readableTextColor(FALLBACK_STATUS_COLOR)).toBe('#1c2430')
    // Backlog の「処理済み」の既定色。白だと 2.29:1 しかない。
    expect(readableTextColor('#eb9a2b')).toBe('#1c2430')
  })

  it('解釈できない色でも白い文字にフォールバックする', () => {
    expect(readableTextColor('not-a-color')).toBe('#ffffff')
  })
})

describe('groupIssues の担当者 ID', () => {
  it('担当者別のときはグループに担当者 ID が入る', () => {
    const groups = groupIssues([makeIssue({ assigneeId: 10, assigneeName: '山田太郎' })], ['assignee'], TODAY)
    expect(groups[0].assigneeId).toBe(10)
  })

  it('未割り当てのグループは null', () => {
    const groups = groupIssues([makeIssue({ assigneeId: null, assigneeName: null })], ['assignee'], TODAY)
    expect(groups[0].assigneeId).toBeNull()
  })

  it('プロジェクト別のときは null', () => {
    const groups = groupIssues([makeIssue()], ['project'], TODAY)
    expect(groups[0].assigneeId).toBeNull()
  })
})

describe('リリース日別のグルーピング', () => {
  const v10 = makeIssue({ id: 1, releaseDates: ['2026-09-30'] })
  const v09 = makeIssue({ id: 2, releaseDates: ['2026-09-16'] })
  const both = makeIssue({ id: 3, releaseDates: ['2026-09-16', '2026-09-30'] })
  const none = makeIssue({ id: 4, releaseDates: [] })

  it('表記ではなく日付の順に並べ、リリース日の無い課題は末尾にまとめる', () => {
    // 「9/16」と「9/30」は表記の順でも並ぶが、「10/1」が来ると表記の順では崩れる。
    const october = makeIssue({ id: 5, releaseDates: ['2026-10-01'] })
    const groups = groupIssues([october, none, v10, v09], ['release'], TODAY)
    expect(groups.map((group) => group.label)).toEqual([
      '2026/9/16（水） マイルストーン',
      '2026/9/30（水） マイルストーン',
      '2026/10/1（木） マイルストーン',
      'マイルストーン期限日なし'
    ])
    expect(groups.map((group) => group.releaseDate)).toEqual(['2026-09-16', '2026-09-30', '2026-10-01', null])
  })

  it('期限日の違うマイルストーンが付いた課題はそれぞれのリリースに出る', () => {
    const groups = groupIssues([both], ['release'], TODAY)
    expect(groups.map((group) => group.releaseDate)).toEqual(['2026-09-16', '2026-09-30'])
  })

  it('絞り込んだリリースの見出しだけを作る', () => {
    // 9/16 で絞ると、9/30 のマイルストーンも付いた課題が取得に含まれる。
    // その課題のために 9/30 の見出しを作ると、9/30 の件数が一部だけになる。
    const groups = groupIssues([v09, both], ['release'], TODAY, {}, { releaseDates: ['2026-09-16'] })
    expect(groups.map((group) => group.releaseDate)).toEqual(['2026-09-16'])
    expect(groups[0].issues.map((issue) => issue.id)).toEqual([2, 3])
  })
})

describe('グループの進み具合', () => {
  it('完了した課題も数え、残り・レビュー待ち・遅延・予定時間は完了していない課題だけで数える', () => {
    const issues = [
      makeIssue({ id: 1, isClosed: true, estimatedHours: 5 }),
      makeIssue({ id: 2, statusName: 'レビュー中', estimatedHours: 3 }),
      makeIssue({ id: 3, dueDate: '2026-09-05', estimatedHours: null }),
      makeIssue({ id: 4, estimatedHours: 2.5 })
    ]
    const [group] = groupIssues(issues, ['project'], TODAY)
    expect(group.progress).toEqual({
      total: 4,
      closed: 1,
      remaining: 3,
      awaitingReview: 1,
      overdue: 1,
      estimatedHours: 5.5,
      missingEstimates: 1
    })
  })

  it('同じ課題が複数の下位グループに出ても上位では 1 件と数える', () => {
    const issue = makeIssue({ releaseDates: ['2026-09-16', '2026-09-30'] })
    const [group] = groupIssues([issue], ['assignee', 'release'], TODAY)
    expect(group.children).toHaveLength(2)
    expect(group.progress.total).toBe(1)
  })

  it('summarizeProgress も重複を 1 件と数える', () => {
    const issue = makeIssue()
    expect(summarizeProgress([issue, issue], TODAY).total).toBe(1)
  })
})

describe('親課題と子課題の数え方', () => {
  const SEP16 = '2026-09-16'
  const SEP30 = '2026-09-30'
  // 親は 9/16 と 9/30 の両方に入り、子は 9/16 にだけ入る。
  const parent = makeIssue({ id: 1, releaseDates: [SEP16, SEP30], estimatedHours: 8 })
  const child = makeIssue({ id: 2, parentIssueId: 1, releaseDates: [SEP16], estimatedHours: 3 })
  const other = makeIssue({ id: 3, releaseDates: [SEP16], estimatedHours: 2 })

  it('同じリリースに子課題がある親課題は数えない', () => {
    expect(issuesToCount([parent, child, other], SEP16).map((issue) => issue.id)).toEqual([2, 3])
  })

  it('子課題が別のリリースにしか無ければ、親課題も数える', () => {
    expect(issuesToCount([parent, child, other], SEP30).map((issue) => issue.id)).toEqual([1])
  })

  it('リリース日別の見出しでも、そのリリースに子課題がある親課題は数えない', () => {
    const groups = groupIssues([parent, child, other], ['release'], TODAY, {}, { releaseDates: [SEP16, SEP30] })
    const progressOf = (date: string) => groups.find((group) => group.releaseDate === date)?.progress
    expect(progressOf(SEP16)).toMatchObject({ total: 2, estimatedHours: 5 })
    expect(progressOf(SEP30)).toMatchObject({ total: 1, estimatedHours: 8 })
    // 行には親課題も出す。数えないのは見出しの数字だけ。
    expect(groups[0].issues.map((issue) => issue.id)).toEqual([1, 2, 3])
  })

  it('リリース日で分けていない見出しでも、選んだリリースに子課題がある親課題は数えない', () => {
    const [group] = groupIssues([parent, child, other], ['project'], TODAY, {}, { releaseDates: [SEP16] })
    expect(group.progress.total).toBe(2)
  })

  it('リリースで絞っていなければ、親課題もこれまでどおり数える', () => {
    const [group] = groupIssues([parent, child, other], ['project'], TODAY)
    expect(group.progress.total).toBe(3)
  })
})

describe('期間で数える課題', () => {
  // 土曜〜金曜の 1 週間。
  const FROM = '2026-09-12'
  const TO = '2026-09-18'
  const ids = (issues: readonly GanttIssue[]) => issuesInPeriod(issues, FROM, TO).map((issue) => issue.id)

  it('開始日から期限日までが期間に 1 日でもかかる課題を数える（両端を含む）', () => {
    const issues = [
      // 期間をまたぐ長い課題も入る。
      makeIssue({ id: 1, startDate: '2026-09-01', dueDate: '2026-09-30' }),
      makeIssue({ id: 2, startDate: '2026-09-05', dueDate: FROM }),
      makeIssue({ id: 3, startDate: TO, dueDate: '2026-09-25' }),
      makeIssue({ id: 4, startDate: '2026-09-01', dueDate: '2026-09-11' }),
      makeIssue({ id: 5, startDate: '2026-09-19', dueDate: '2026-09-25' })
    ]
    expect(ids(issues)).toEqual([1, 2, 3])
  })

  it('片方の日付しかない課題は、その 1 日だけで決める', () => {
    const issues = [
      makeIssue({ id: 1, startDate: '2026-09-14', dueDate: null }),
      // 開始日だけの課題を今日まで伸ばすと、終わりの決まっていない課題が毎週入り続ける。
      makeIssue({ id: 2, startDate: '2026-09-01', dueDate: null }),
      makeIssue({ id: 3, startDate: null, dueDate: '2026-09-16' }),
      makeIssue({ id: 4, startDate: null, dueDate: '2026-09-20' })
    ]
    expect(ids(issues)).toEqual([1, 3])
  })

  it('日付の無い課題は、マイルストーンの有無に関係なく期限日で代えて数える', () => {
    const issues = [
      makeIssue({ id: 1, startDate: null, dueDate: null, releaseDates: ['2026-09-16'] }),
      makeIssue({ id: 2, startDate: null, dueDate: null, releaseDates: ['2026-10-16'] }),
      makeIssue({ id: 3, startDate: null, dueDate: null })
    ]
    expect(ids(issues)).toEqual([1])
  })

  it('同じ期間に子課題がある親課題は数えない', () => {
    const parent = makeIssue({ id: 1, startDate: null, dueDate: '2026-09-17' })
    const child = makeIssue({ id: 2, parentIssueId: 1, startDate: null, dueDate: '2026-09-15' })
    const lateChild = makeIssue({ id: 3, parentIssueId: 4, startDate: null, dueDate: '2026-10-15' })
    const parentOfLate = makeIssue({ id: 4, startDate: null, dueDate: '2026-09-16' })
    expect(ids([parent, child, lateChild, parentOfLate])).toEqual([2, 4])
  })
})

describe('issueSpan', () => {
  it('開始日が期限日より後という不整合でも、順序を正す', () => {
    expect(issueSpan(makeIssue({ startDate: '2026-09-20', dueDate: '2026-09-10' }))).toEqual({
      start: '2026-09-10',
      end: '2026-09-20'
    })
  })

  it('開始日だけの課題は今日まで伸ばさず、開始日の 1 日にする', () => {
    expect(issueSpan(makeIssue({ startDate: '2026-09-01', dueDate: null }))).toEqual({
      start: '2026-09-01',
      end: '2026-09-01'
    })
  })

  it('何も日付が無ければ null', () => {
    expect(issueSpan(makeIssue({ startDate: null, dueDate: null }))).toBeNull()
  })
})

describe('releaseTickTitles', () => {
  const marks = [
    { dueDate: '2026-09-16', milestones: ['PJA v1.0', 'PJB 2026.09'] },
    { dueDate: '2026-09-17', milestones: ['PJC v3'] },
    { dueDate: '2026-08-31', milestones: ['PJA v0.9'] }
  ]

  it('日ズームではリリース日の目盛りに、日付とマイルストーンを並べた説明を付ける', () => {
    const titles = releaseTickTitles(buildScale('2026-09-01', '2026-09-30', 'day'), 'day', marks)
    expect([...titles.keys()]).toEqual(['2026-09-16', '2026-09-17'])
    expect(titles.get('2026-09-16')).toBe('2026/9/16（水） マイルストーン期限\nPJA v1.0\nPJB 2026.09')
  })

  it('週と月のズームでは、リリース日を含む週の目盛りにまとめて付ける', () => {
    for (const zoom of ['week', 'month'] as const) {
      const titles = releaseTickTitles(buildScale('2026-09-01', '2026-09-30', zoom), zoom, marks)
      // 9/16（水）と 9/17（木）は、9/14（月）から始まる週に入る。
      expect([...titles.keys()]).toEqual(['2026-09-14'])
      expect(titles.get('2026-09-14')).toBe(
        '2026/9/16（水） マイルストーン期限\nPJA v1.0\nPJB 2026.09\n2026/9/17（木） マイルストーン期限\nPJC v3'
      )
    }
  })

  it('目盛りのキーは minorTicks と同じ', () => {
    const scale = buildScale('2026-09-01', '2026-09-30', 'week')
    const keys = new Set(minorTicks(scale, 'week').map((tick) => tick.key))
    for (const key of releaseTickTitles(scale, 'week', marks).keys()) {
      expect(keys.has(key)).toBe(true)
    }
  })
})

describe('releaseTimelineRange', () => {
  const RELEASE = '2026-12-09'

  it('今日・リリース日・リリースの課題のバーが入るよう、月の初めから月の終わりまでを返す', () => {
    const issues = [
      makeIssue({ id: 1, startDate: '2026-07-20', dueDate: '2026-08-10', releaseDates: [RELEASE] }),
      // 別のリリースの課題は範囲に効かない。
      makeIssue({ id: 2, startDate: '2025-01-01', dueDate: '2027-06-01', releaseDates: ['2027-06-30'] })
    ]
    expect(releaseTimelineRange(issues, [RELEASE], TODAY)).toEqual({ from: '2026-07-01', to: '2026-12-31' })
  })

  it('課題が無くても今日とリリース日は入れる', () => {
    expect(releaseTimelineRange([], [RELEASE], TODAY)).toEqual({ from: '2026-09-01', to: '2026-12-31' })
  })

  it('長すぎるときは古い側を切り詰めて上限に収める', () => {
    const issues = [makeIssue({ id: 1, startDate: '2010-01-01', dueDate: '2026-09-15', releaseDates: [RELEASE] })]
    const { from, to } = releaseTimelineRange(issues, [RELEASE], TODAY)
    expect(to).toBe('2026-12-31')
    expect(from > '2010-01-01').toBe(true)
    expect(buildScale(from, to, 'week').days).toBeLessThanOrEqual(366 * 5)
  })

  it('期限日を何年も先に誤入力した課題があっても、今日とリリース日は範囲に残す', () => {
    const issues = [
      makeIssue({ id: 1, startDate: '2026-11-01', dueDate: '2026-12-05', releaseDates: [RELEASE] }),
      makeIssue({ id: 2, startDate: '2026-11-10', dueDate: '2099-12-01', releaseDates: [RELEASE] })
    ]
    const { from, to } = releaseTimelineRange(issues, [RELEASE], TODAY)
    expect(from <= TODAY).toBe(true)
    expect(to >= RELEASE).toBe(true)
    expect(buildScale(from, to, 'week').days).toBeLessThanOrEqual(366 * 5)
  })
})
