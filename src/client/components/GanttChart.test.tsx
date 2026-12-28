import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { defaultFilter } from '../../shared/filter'
import { FALLBACK_STATUS_COLOR } from '../../shared/gantt'
import { makeIssue, NOW, TODAY } from '../../shared/test-fixtures'
import type { GanttIssue, Holiday, ViewFilter } from '../../shared/types'
import { GanttChart } from './GanttChart'

const FILTER: ViewFilter = { ...defaultFilter(NOW), projectIds: [100] }

const OTHER_ISSUE = makeIssue({
  id: 2,
  issueKey: 'PJB-2',
  summary: 'API 設計',
  url: 'https://example.backlog.jp/view/PJB-2',
  projectId: 200,
  projectKey: 'PJB',
  assigneeId: 20,
  assigneeName: '佐藤花子'
})

// 2026 年 9 月は 21 日が敬老の日、22 日が国民の休日、23 日が秋分の日。
const HOLIDAYS: Holiday[] = [
  { dateKey: '2026-09-21', name: '敬老の日' },
  { dateKey: '2026-09-22', name: '国民の休日' },
  { dateKey: '2026-09-23', name: '秋分の日' }
]

function setup(
  issues: GanttIssue[],
  filter: Partial<ViewFilter> = {},
  holidays: Holiday[] = HOLIDAYS,
  loading = false
) {
  render(
    <GanttChart
      issues={issues}
      filter={{ ...FILTER, ...filter }}
      today={TODAY}
      projectNames={{ 100: 'PJA プロジェクトA', 200: 'PJB プロジェクトB' }}
      holidays={holidays}
      loading={loading}
    />
  )
  return { user: userEvent.setup() }
}

describe('空の状態', () => {
  it('課題が無ければ案内を出す', () => {
    setup([])
    expect(screen.getByText('表示できる課題がありません。')).toBeDefined()
  })

  it('期間外の課題しか無ければ案内を出す', () => {
    setup([makeIssue({ startDate: '2020-01-01', dueDate: '2020-01-31' })])
    expect(screen.getByText('表示できる課題がありません。')).toBeDefined()
  })
})

describe('バーの描画', () => {
  it('課題キーと件名を行ヘッダーに出す', () => {
    setup([makeIssue()])
    expect(screen.getAllByText('PJA-1').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ログイン画面の改修').length).toBeGreaterThan(0)
  })

  it('バーから Backlog の課題へリンクする', () => {
    setup([makeIssue()])
    const bar = document.querySelector('[data-testid="gantt-bar"]')
    expect(bar?.getAttribute('href')).toBe('https://example.backlog.jp/view/PJA-1')
    expect(bar?.getAttribute('target')).toBe('_blank')
    expect(bar?.getAttribute('rel')).toContain('noreferrer')
  })

  it('バーに期間とステータスを含む aria-label を付ける', () => {
    setup([makeIssue()])
    expect(screen.getByLabelText('PJA-1 ログイン画面の改修（9/1 〜 9/15、未対応）')).toBeDefined()
  })

  it('バーの色はステータスの色にする', () => {
    setup([makeIssue({ statusColor: '#4488c5' })])
    const bar = document.querySelector('[data-testid="gantt-bar"]') as HTMLElement
    expect(bar.style.backgroundColor).toBe('#4488c5')
  })

  it('担当者のアイコン枠を行に表示する', () => {
    // 画像そのものはサーバーから data URL で届くまで現れない。
    setup([makeIssue()])
    expect(screen.getAllByTitle('山田太郎').length).toBeGreaterThan(0)
  })

  it('遅延している課題には遅延の印を付ける', () => {
    setup([makeIssue({ dueDate: '2026-09-05' })])
    expect(document.querySelector('[data-testid="gantt-bar"]')?.getAttribute('data-overdue')).toBe('true')
  })

  it('完了済みの課題には完了の印を付ける', () => {
    setup([makeIssue({ isClosed: true })])
    expect(document.querySelector('[data-testid="gantt-bar"]')?.getAttribute('data-closed')).toBe('true')
  })

  it('期限日だけの課題はマーカーとして描く', () => {
    setup([makeIssue({ startDate: null })])
    expect(document.querySelector('[data-testid="gantt-bar"]')?.getAttribute('data-kind')).toBe('due-marker')
  })

  it('開始日だけの課題は終端不明のバーとして描く', () => {
    setup([makeIssue({ dueDate: null })])
    expect(document.querySelector('[data-testid="gantt-bar"]')?.getAttribute('data-kind')).toBe('open-ended')
  })

  it('両方の日付がある課題は通常のバーとして描く', () => {
    setup([makeIssue()])
    expect(document.querySelector('[data-testid="gantt-bar"]')?.getAttribute('data-kind')).toBe('range')
  })

  it('日付の無い課題はマイルストーンの期限日のマーカーとして描き、日付未設定には数えない', () => {
    setup([makeIssue({ startDate: null, dueDate: null, releaseDates: ['2026-09-20'] })], { includeNoDate: true })
    const bar = document.querySelector('[data-testid="gantt-bar"]')
    expect(bar?.getAttribute('data-kind')).toBe('milestone-marker')
    expect(bar?.getAttribute('aria-label')).toContain('マイルストーン期限 9/20')
    expect(screen.queryByRole('button', { name: /日付未設定の課題/u })).toBeNull()
  })

  it('マイルストーンの期限日が表示期間の外なら、日付未設定の一覧へ回す', () => {
    setup([makeIssue({ startDate: null, dueDate: null, releaseDates: ['2027-03-31'] })], { includeNoDate: true })
    expect(document.querySelector('[data-testid="gantt-bar"]')).toBeNull()
    expect(screen.getByRole('button', { name: /日付未設定の課題 1件/u })).toBeDefined()
  })

  it('表示期間からはみ出す課題は端を切り詰める', () => {
    setup([makeIssue({ startDate: '2020-01-01', dueDate: '2030-12-31' })])
    const bar = document.querySelector('[data-testid="gantt-bar"]')
    expect(bar?.getAttribute('data-clip-start')).toBe('true')
    expect(bar?.getAttribute('data-clip-end')).toBe('true')
  })
})

describe('バーに添える件名', () => {
  it('バーと同じ左端から件名を描く', () => {
    setup([makeIssue()])
    const bar = document.querySelector('[data-testid="gantt-bar"]') as HTMLElement
    const barLabel = document.querySelector('[data-testid="gantt-bar-label"]') as HTMLElement
    expect(barLabel.textContent).toBe('ログイン画面の改修')
    expect(barLabel.style.left).toBe(bar.style.left)
  })

  it('バーの外に置いて幅で切られないようにする', () => {
    setup([makeIssue()])
    const bar = document.querySelector('[data-testid="gantt-bar"]') as HTMLElement
    // バーの中にあると overflow で切られる。兄弟として同じトラックに並べる。
    expect(bar.querySelector('[data-testid="gantt-bar-label"]')).toBeNull()
    expect(bar.textContent).toBe('')
  })

  it('バーが短くても件名を省略しない', () => {
    // 月ズームの 1 日ぶんは数 px しかないが、件名はそのまま右へ突き抜ける。
    setup([makeIssue({ startDate: '2026-09-10', dueDate: '2026-09-10' })], { zoom: 'month' })
    const barLabel = document.querySelector('[data-testid="gantt-bar-label"]') as HTMLElement
    expect(barLabel.textContent).toBe('ログイン画面の改修')
  })

  it('行ヘッダーとバーの読み上げに重ねない', () => {
    setup([makeIssue()])
    const barLabel = document.querySelector('[data-testid="gantt-bar-label"]') as HTMLElement
    expect(barLabel.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('行ヘッダーのステータス', () => {
  it('課題名の末尾にステータスを出す', () => {
    setup([makeIssue({ statusName: '処理中' })])
    const link = screen.getByTitle('PJA-1 ログイン画面の改修')
    expect(link.textContent).toBe('PJA-1ログイン画面の改修処理中')
  })

  it('バーと同じくステータスの色で塗る', () => {
    setup([makeIssue({ statusColor: '#4488c5' })])
    const badge = document.querySelector('[data-testid="issue-status"]') as HTMLElement
    expect(badge.style.backgroundColor).toBe('#4488c5')
  })

  it('明るいステータス色の上では濃い文字にする', () => {
    setup([makeIssue({ statusColor: '#b0be3c' })])
    const badge = document.querySelector('[data-testid="issue-status"]') as HTMLElement
    expect(badge.style.color).toBe('#1c2430')
  })

  it('色を持たないステータスでもフォールバックの色で塗る', () => {
    setup([makeIssue({ statusColor: null })])
    const badge = document.querySelector('[data-testid="issue-status"]') as HTMLElement
    expect(badge.style.backgroundColor).toBe(FALLBACK_STATUS_COLOR)
  })
})

describe('グルーピング', () => {
  it('担当者別にまとめて件数を出す', () => {
    setup([makeIssue(), OTHER_ISSUE], { groupBy: ['assignee'] })
    expect(screen.getByRole('button', { name: /山田太郎/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /佐藤花子/u })).toBeDefined()
  })

  it('既定ではプロジェクト別にまとめる', () => {
    setup([makeIssue(), OTHER_ISSUE])
    expect(screen.getByRole('button', { name: /PJA プロジェクトA/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /PJB プロジェクトB/u })).toBeDefined()
  })

  it('プロジェクト別にまとめる', () => {
    setup([makeIssue(), OTHER_ISSUE], { groupBy: ['project'] })
    expect(screen.getByRole('button', { name: /PJA プロジェクトA/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /PJB プロジェクトB/u })).toBeDefined()
  })

  it('マイルストーン別にまとめる', () => {
    setup([makeIssue({ milestoneNames: ['v1.0'] }), makeIssue({ id: 3, milestoneNames: [] })], {
      groupBy: ['milestone']
    })
    expect(screen.getByRole('button', { name: /v1\.0/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /マイルストーンなし/u })).toBeDefined()
  })

  it('遅延件数をバッジで示す', () => {
    setup([makeIssue({ dueDate: '2026-09-05' })], { groupBy: ['assignee'] })
    const group = screen.getByRole('button', { name: /山田太郎/u })
    expect(within(group).getByText('1件遅延')).toBeDefined()
  })

  it('担当者別のときは見出しにアイコンを出す', () => {
    setup([makeIssue()], { groupBy: ['assignee'] })
    const group = screen.getByRole('button', { name: /山田太郎/u })
    expect(within(group).getByTitle('山田太郎')).toBeDefined()
  })

  it('プロジェクト別のときは見出しにアイコンを出さない', () => {
    setup([makeIssue()], { groupBy: ['project'] })
    const group = screen.getByRole('button', { name: /PJA/u })
    expect(group.querySelector('img')).toBeNull()
  })

  it('グループを折りたたむと課題行が消える', async () => {
    const { user } = setup([makeIssue()], { groupBy: ['assignee'] })
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: /山田太郎/u }))
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(0)
  })

  it('もう一度押すと開く', async () => {
    const { user } = setup([makeIssue()], { groupBy: ['assignee'] })
    const toggle = screen.getByRole('button', { name: /山田太郎/u })
    await user.click(toggle)
    await user.click(toggle)
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(1)
  })

  it('カテゴリ別にまとめる', () => {
    setup([makeIssue({ categoryNames: ['設計'] }), makeIssue({ id: 3, categoryNames: [] })], {
      groupBy: ['category']
    })
    expect(screen.getByRole('button', { name: /設計/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /カテゴリなし/u })).toBeDefined()
  })
})

describe('多段のグルーピング', () => {
  const issues = [makeIssue({ categoryNames: ['設計'] }), { ...OTHER_ISSUE, categoryNames: ['実装'] }]

  it('大項目と中項目の見出しを両方出す', () => {
    setup(issues, { groupBy: ['project', 'category'] })
    expect(screen.getByRole('button', { name: /PJA プロジェクトA/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /設計/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /PJB プロジェクトB/u })).toBeDefined()
    expect(screen.getByRole('button', { name: /実装/u })).toBeDefined()
  })

  it('段の深さを data 属性で示す', () => {
    setup(issues, { groupBy: ['project', 'category'] })
    const depths = [...document.querySelectorAll('[data-depth]')].map((row) => row.getAttribute('data-depth'))
    expect(new Set(depths)).toEqual(new Set(['0', '1']))
  })

  it('大項目を折りたたむと中項目の見出しごと消える', async () => {
    const { user } = setup(issues, { groupBy: ['project', 'category'] })
    await user.click(screen.getByRole('button', { name: /PJA プロジェクトA/u }))
    expect(screen.queryByRole('button', { name: /設計/u })).toBeNull()
    // 畳んでいない大項目の側は影響を受けない。
    expect(screen.getByRole('button', { name: /実装/u })).toBeDefined()
  })

  it('中項目だけを折りたたむと課題行だけが消える', async () => {
    const { user } = setup(issues, { groupBy: ['project', 'category'] })
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: /設計/u }))
    expect(screen.getByRole('button', { name: /PJA プロジェクトA/u })).toBeDefined()
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(1)
  })

  it('同じ名前の中項目が別の大項目にあっても片方だけ畳める', async () => {
    const { user } = setup([makeIssue({ categoryNames: ['設計'] }), { ...OTHER_ISSUE, categoryNames: ['設計'] }], {
      groupBy: ['project', 'category']
    })
    const [first] = screen.getAllByRole('button', { name: /設計/u })
    await user.click(first)
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(1)
  })
})

describe('目盛りと今日の列', () => {
  it('月の見出しを出す', () => {
    setup([makeIssue()])
    expect(screen.getByText('2026年9月')).toBeDefined()
  })

  it('表示期間に今日が含まれていれば今日の列を塗る', () => {
    setup([makeIssue()], { zoom: 'day' })
    const column = document.querySelector('[data-testid="today-column"]')
    expect(column).not.toBeNull()
    // 線ではなく 1 日分の幅を持つ列であることを確かめる。
    expect(column?.getAttribute('style')).toContain('width: 30px')
  })

  it('表示期間に今日が含まれなければ今日の列を塗らない', () => {
    setup([makeIssue({ startDate: '2027-01-05', dueDate: '2027-01-20' })], {
      from: '2027-01-01',
      to: '2027-01-31'
    })
    expect(document.querySelector('[data-testid="today-column"]')).toBeNull()
  })

  it('今日の列は課題名カラムより奥の背景レイヤーに置く', () => {
    setup([makeIssue()])
    const column = document.querySelector('[data-testid="today-column"]')
    const weekend = document.querySelector('[data-testid="weekend-band"]')
    // 横スクロールで課題名に重ならないよう、土日と同じ背景レイヤーの子にする。
    expect(weekend).not.toBeNull()
    expect(column?.parentElement).toBe(weekend?.parentElement)
  })

  const SEPTEMBER = { from: '2026-09-01', to: '2026-09-30' } as const

  it('日ズームでは祝日に帯を出す', () => {
    setup([makeIssue()], { ...SEPTEMBER, zoom: 'day' })
    expect(document.querySelectorAll('[data-testid="holiday-band"]')).toHaveLength(3)
  })

  it('週ズームでは祝日の帯を出さない', () => {
    setup([makeIssue()], { ...SEPTEMBER, zoom: 'week' })
    expect(document.querySelectorAll('[data-testid="holiday-band"]')).toHaveLength(0)
  })

  it('祝日の目盛りに名称を出す', () => {
    setup([makeIssue()], { ...SEPTEMBER, zoom: 'day' })
    const marked = [...document.querySelectorAll('[data-holiday="true"]')]
    expect(marked.map((tick) => tick.getAttribute('title'))).toEqual(['敬老の日', '国民の休日', '秋分の日'])
  })

  it('祝日を取得できていなければ帯を出さない', () => {
    setup([makeIssue()], { ...SEPTEMBER, zoom: 'day' }, [])
    expect(document.querySelectorAll('[data-testid="holiday-band"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-holiday="true"]')).toHaveLength(0)
  })

  it('ヘッダーの目盛りでも今日を示す', () => {
    setup([makeIssue()], { zoom: 'day' })
    expect(document.querySelectorAll('[data-today="true"]')).toHaveLength(1)
  })

  it('日ズームでは 1 日ごとの罫線幅を渡す', () => {
    setup([makeIssue()], { zoom: 'day' })
    const scroller = document.querySelector('[data-testid="gantt-scroller"]')
    expect(scroller?.getAttribute('style')).toContain('--grid-step: 30px')
  })

  it('週ズームでは 1 週ごとの罫線幅を渡す', () => {
    setup([makeIssue()], { zoom: 'week' })
    const scroller = document.querySelector('[data-testid="gantt-scroller"]')
    expect(scroller?.getAttribute('style')).toContain('--grid-step: 84px')
  })

  it('日ズームでは土日に帯を出す', () => {
    setup([makeIssue()], { zoom: 'day' })
    expect(document.querySelectorAll('[data-testid="weekend-band"]').length).toBeGreaterThan(0)
  })

  it('週ズームでは土日の帯を出さない', () => {
    setup([makeIssue()], { zoom: 'week' })
    expect(document.querySelectorAll('[data-testid="weekend-band"]')).toHaveLength(0)
  })

  it('指定すると、描いたときに今日の 3 日前まで横にスクロールしておく', () => {
    render(
      <GanttChart
        issues={[makeIssue()]}
        filter={{ ...FILTER, zoom: 'day' }}
        today={TODAY}
        projectNames={{ 100: 'PJA プロジェクトA' }}
        holidays={[]}
        loading={false}
        scrollToToday
      />
    )
    // 表示期間は 9/1 から、今日は 9/10。1 日 30px なので、今日の列は 270px、その 3 日前は 180px。
    expect(screen.getByTestId('gantt-scroller').scrollLeft).toBe(180)
  })

  it('指定しなければ、左端から描く', () => {
    setup([makeIssue()], { zoom: 'day' })
    expect(screen.getByTestId('gantt-scroller').scrollLeft).toBe(0)
  })
})

describe('読み込み中', () => {
  it('スクロールを止める印を付ける', () => {
    setup([makeIssue()], {}, HOLIDAYS, true)
    const scroller = document.querySelector('[data-testid="gantt-scroller"]')
    expect(scroller?.getAttribute('data-loading')).toBe('true')
  })

  it('読み込みが終われば印を外す', () => {
    setup([makeIssue()])
    const scroller = document.querySelector('[data-testid="gantt-scroller"]')
    expect(scroller?.getAttribute('data-loading')).toBe('false')
  })
})

describe('ツールチップ', () => {
  it('バーにホバーすると詳細が出る', async () => {
    const { user } = setup([makeIssue()])
    await user.hover(screen.getByLabelText('PJA-1 ログイン画面の改修（9/1 〜 9/15、未対応）'))
    expect(screen.getByRole('tooltip')).toBeDefined()
    expect(within(screen.getByRole('tooltip')).getByText('9/1 〜 9/15')).toBeDefined()
  })

  it('離れると消える', async () => {
    const { user } = setup([makeIssue()])
    const bar = screen.getByLabelText('PJA-1 ログイン画面の改修（9/1 〜 9/15、未対応）')
    await user.hover(bar)
    await user.unhover(bar)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('キーボードフォーカスでも出る', async () => {
    const { user } = setup([makeIssue()])
    await user.tab()
    await user.tab()
    await user.tab()
    expect(screen.getByRole('tooltip')).toBeDefined()
  })
})

describe('日付未設定セクション', () => {
  it('includeNoDate が有効なら件数を出す', () => {
    setup([makeIssue({ startDate: null, dueDate: null })], { includeNoDate: true })
    expect(screen.getByRole('button', { name: /日付未設定の課題 1件/u })).toBeDefined()
  })

  it('includeNoDate が無効なら出さない', () => {
    setup([makeIssue(), makeIssue({ id: 5, startDate: null, dueDate: null })], { includeNoDate: false })
    expect(screen.queryByRole('button', { name: /日付未設定の課題/u })).toBeNull()
  })

  it('開くと課題の一覧を出す', async () => {
    const { user } = setup([makeIssue({ startDate: null, dueDate: null })], { includeNoDate: true })
    await user.click(screen.getByRole('button', { name: /日付未設定の課題 1件/u }))
    expect(screen.getByRole('link', { name: /PJA-1/u })).toBeDefined()
    expect(screen.getByText(/PJA プロジェクトA \/ 山田太郎 \/ 未対応/u)).toBeDefined()
  })
})

describe('子課題の開閉', () => {
  const PARENT = makeIssue({ id: 1, issueKey: 'PJA-1', summary: '親課題' })
  const CHILD = makeIssue({ id: 2, issueKey: 'PJA-2', summary: '子課題', parentIssueId: 1 })
  const GRANDCHILD = makeIssue({ id: 3, issueKey: 'PJA-3', summary: '孫課題', parentIssueId: 2 })

  /** その課題の行の数。 */
  function rowCount(issue: GanttIssue): number {
    return document.querySelectorAll(`a[title="${issue.issueKey} ${issue.summary}"]`).length
  }

  /** 行に出た課題キーを上から順に。 */
  function rowKeys(): string[] {
    return [...document.querySelectorAll('[data-testid="gantt-scroller"] a[title]')].map(
      (link) => link.getAttribute('title')?.split(' ')[0] ?? ''
    )
  }

  it('子課題と孫課題を親の直下にまとめ、最初から開いておく', () => {
    // 並び順では子課題が先に来ても、親の下に置く。
    setup([makeIssue({ ...CHILD, startDate: '2026-08-25' }), PARENT, GRANDCHILD])
    expect(rowKeys()).toEqual(['PJA-1', 'PJA-2', 'PJA-3'])
    expect(screen.getByRole('button', { name: 'PJA-1 の子課題 1件' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'PJA-2 の子課題 1件' }).getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelectorAll('[data-child="true"]')).toHaveLength(2)
  })

  it('閉じると子課題と孫課題を隠し、開き直すと元どおりに出す', async () => {
    const { user } = setup([PARENT, CHILD, GRANDCHILD])
    const toggle = screen.getByRole('button', { name: 'PJA-1 の子課題 1件' })

    await user.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(rowCount(CHILD)).toBe(0)
    expect(rowCount(GRANDCHILD)).toBe(0)

    await user.click(toggle)
    expect(rowKeys()).toEqual(['PJA-1', 'PJA-2', 'PJA-3'])
  })

  it('親が別のグループの行にいる子課題は、自分のグループの行に残す', () => {
    const otherAssignee = makeIssue({ ...CHILD, assigneeId: 20, assigneeName: '佐藤花子' })
    setup([PARENT, otherAssignee], { groupBy: ['assignee'] })
    expect(rowCount(otherAssignee)).toBe(1)
    expect(screen.queryByRole('button', { name: /PJA-1 の子課題/u })).toBeNull()
    expect(document.querySelectorAll('[data-child="true"]')).toHaveLength(0)
  })

  it('親が行に出ていない子課題は、ふつうの行として出す', () => {
    // 親は取得してあるが、表示期間の外にある。
    const laterParent = makeIssue({ ...PARENT, startDate: '2027-02-01', dueDate: '2027-02-10' })
    setup([laterParent, CHILD])
    expect(rowKeys()).toEqual(['PJA-2'])
    expect(document.querySelectorAll('[data-child="true"]')).toHaveLength(0)
  })

  it('日付の無い子課題はバーの無い行として親の下に出し、日付未設定の一覧には回さない', () => {
    const undatedChild = makeIssue({ ...CHILD, startDate: null, dueDate: null })
    setup([PARENT, undatedChild, makeIssue({ ...GRANDCHILD, startDate: null, dueDate: null })], {
      includeNoDate: true
    })
    expect(rowKeys()).toEqual(['PJA-1', 'PJA-2', 'PJA-3'])
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /日付未設定の課題/u })).toBeNull()
  })

  it('表示期間の外にある子課題はバーを描かず、印を付けた行として出す', () => {
    // 期間の端へ寄せて描くと、そこが期日であるかのように見えてしまう。
    const outside = makeIssue({ ...CHILD, startDate: null, dueDate: null, releaseDates: ['2027-03-31'] })
    setup([PARENT, outside], { includeNoDate: true })
    expect(document.querySelectorAll('[data-testid="gantt-bar"]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-child="true"]')).toHaveLength(1)
  })

  it('親子が輪になった壊れたデータでも、どちらの行も消さずに出す', () => {
    setup([makeIssue({ ...PARENT, parentIssueId: 2 }), CHILD])
    expect(rowCount(PARENT)).toBe(1)
    expect(rowCount(CHILD)).toBe(1)
    expect(screen.queryAllByRole('button', { name: /の子課題/u })).toHaveLength(0)
  })
})

describe('リリースで絞り込んでいるとき', () => {
  const RELEASE = '2026-09-16'

  function setupRelease(issues: GanttIssue[], filter: Partial<ViewFilter> = {}, holidays: Holiday[] = []) {
    render(
      <GanttChart
        issues={issues}
        filter={{ ...FILTER, groupBy: ['release', 'assignee'], ...filter }}
        today={TODAY}
        projectNames={{ 100: 'PJA プロジェクトA' }}
        holidays={holidays}
        loading={false}
        releaseDates={[RELEASE]}
        releaseMilestones={{ [RELEASE]: 'PJA v1.0' }}
        releaseMarks={[
          { dueDate: RELEASE, milestones: ['PJA v1.0', 'PJB 2026.09'] },
          { dueDate: '2026-09-30', milestones: ['PJA v1.1'] }
        ]}
      />
    )
  }

  /** リリース日の印を付けた目盛り。 */
  const releaseTicks = () => [...document.querySelectorAll<HTMLElement>('[data-release="true"]')]

  const OPEN = makeIssue({ id: 1, issueKey: 'PJA-1', releaseDates: [RELEASE] })
  const CLOSED = makeIssue({ id: 3, issueKey: 'PJA-3', releaseDates: [RELEASE], isClosed: true, statusName: '完了' })
  // 表示期間（9 月から 12 月）の外にあっても、リリースの課題なので行に出す。
  const LATER = makeIssue({
    id: 4,
    issueKey: 'PJA-4',
    releaseDates: [RELEASE],
    startDate: '2027-02-01',
    dueDate: '2027-02-10',
    statusName: 'Review'
  })

  it('ステータスかキーワードで絞っている間は、見出しに完了数と進捗を出さない', () => {
    setupRelease([OPEN, LATER], { statusNames: ['処理中'] })
    const [releaseHeader, assigneeHeader] = screen.getAllByTestId('group-progress')
    // 完了した課題を取得していないことがあり、完了数が実際より低く出るため。
    expect(within(releaseHeader).queryByText(/^完了 /u)).toBeNull()
    expect(within(releaseHeader).getByText('あと 6 日')).toBeDefined()
    expect(within(releaseHeader).getByText(/完了数は出しません/u)).toBeDefined()
    expect(within(assigneeHeader).queryByText(/^完了 /u)).toBeNull()
  })

  it('リリースの見出しに残り日数と進み具合を出す', () => {
    setupRelease([OPEN, CLOSED, LATER])
    const [releaseHeader] = screen.getAllByTestId('group-progress')
    expect(within(releaseHeader).getByText('あと 6 日')).toBeDefined()
    expect(within(releaseHeader).getByText('完了 1 / 全 3')).toBeDefined()
    expect(within(releaseHeader).getByText('レビュー待ち 1')).toBeDefined()
    expect(within(releaseHeader).getByText('PJA v1.0')).toBeDefined()
    expect(screen.getByText('2026/9/16（水） マイルストーン')).toBeDefined()
  })

  it('表示期間の外の課題も行に出し、完了した課題は「完了を含む」まで行に出さない', () => {
    setupRelease([OPEN, CLOSED, LATER])
    expect(screen.getByText('PJA-4')).toBeDefined()
    expect(screen.queryByText('PJA-3')).toBeNull()
  })

  it('「完了を含む」なら完了した課題の行も出す', () => {
    setupRelease([OPEN, CLOSED], { includeClosed: true })
    expect(screen.getByText('PJA-3')).toBeDefined()
  })

  it('レビュー待ちの課題に印を付ける', () => {
    setupRelease([OPEN, LATER])
    expect(screen.getAllByText('レビュー')).toHaveLength(1)
  })

  it('リリース日の目盛りに印を付け、どのマイルストーンかを説明に出す', () => {
    setupRelease([OPEN])
    const ticks = releaseTicks()
    expect(ticks).toHaveLength(2)
    expect(ticks[0].title).toBe('2026/9/16（水） マイルストーン期限\nPJA v1.0\nPJB 2026.09')
  })

  it('祝日と重なったリリース日は、祝日名とリリースを両方出す', () => {
    setupRelease([OPEN], {}, [{ dateKey: RELEASE, name: '架空の祝日' }])
    expect(releaseTicks()[0].title).toBe('架空の祝日\n2026/9/16（水） マイルストーン期限\nPJA v1.0\nPJB 2026.09')
  })

  it('週ズームでは、リリース日を含む週の目盛りに印を付ける', () => {
    setupRelease([OPEN], { zoom: 'week' })
    const ticks = releaseTicks()
    // 9/16 と 9/30 は別の週に入る。
    expect(ticks).toHaveLength(2)
    expect(ticks[0].title).toContain('2026/9/16（水） マイルストーン期限')
  })

  it('リリースに課題が無ければ案内を出す', () => {
    setupRelease([])
    expect(screen.getByText('選んだマイルストーンに課題がありません。')).toBeDefined()
  })

  it('完了した子課題は「完了を含む」まで親の下に出さない', () => {
    const closedChild = makeIssue({ ...CLOSED, id: 5, issueKey: 'PJA-5', parentIssueId: 1 })
    setupRelease([OPEN, closedChild])
    expect(screen.queryByRole('button', { name: /PJA-1 の子課題/u })).toBeNull()
  })

  it('「完了を含む」なら完了した子課題も親の下に開ける', () => {
    const closedChild = makeIssue({ ...CLOSED, id: 5, issueKey: 'PJA-5', parentIssueId: 1 })
    setupRelease([OPEN, closedChild], { includeClosed: true })
    expect(screen.getByRole('button', { name: 'PJA-1 の子課題 1件' })).toBeDefined()
  })

  it('親が完了して行に出ないときは、子課題をふつうの行として出す', () => {
    setupRelease([CLOSED, makeIssue({ ...OPEN, parentIssueId: 3 })])
    expect(screen.getByText('PJA-1')).toBeDefined()
    expect(screen.queryByText('PJA-3')).toBeNull()
  })
})

describe('選んだリリースに当たる期限日が無いとき', () => {
  it('表示期間ではなくリリースの選択を見直すよう案内する', () => {
    setup([], { releases: ['next'] })
    expect(screen.getByText('選んだ期限日に当たるマイルストーンがありません。')).toBeDefined()
    expect(screen.queryByText('表示できる課題がありません。')).toBeNull()
  })
})
