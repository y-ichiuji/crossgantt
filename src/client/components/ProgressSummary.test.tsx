import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { makeIssue, TODAY } from '../../shared/test-fixtures'
import type { GanttIssue } from '../../shared/types'
import { ProgressSummary } from './ProgressSummary'

const SEP16 = '2026-09-16'
const SEP30 = '2026-09-30'
/** どちらも TODAY より前。前者は完了済みだけ、後者は未完了が残る。 */
const SEP_PAST = '2026-09-01'
const SEP_LATE = '2026-09-02'
/** TODAY（9/10 木）を含む週。 */
const THIS_WEEK = { from: '2026-09-05', to: '2026-09-11' }

/**
 * マイルストーンの課題。9/16 に山田さん 3 件（うち完了 1・レビュー待ち 1・遅延 1）と佐藤さん 1 件、
 * 9/30 に佐藤さん 1 件。
 */
const MILESTONE_ISSUES: GanttIssue[] = [
  makeIssue({ id: 1, releaseDates: [SEP16], isClosed: true, statusName: '完了' }),
  makeIssue({ id: 2, releaseDates: [SEP16], statusName: 'レビュー中', estimatedHours: 2 }),
  makeIssue({ id: 3, releaseDates: [SEP16], dueDate: '2026-09-05', estimatedHours: null }),
  makeIssue({ id: 4, releaseDates: [SEP16], assigneeId: 20, assigneeName: '佐藤花子', estimatedHours: 4 }),
  makeIssue({ id: 5, releaseDates: [SEP30], assigneeId: 20, assigneeName: '佐藤花子' })
]

/** 期間の課題。今週に山田さん 3 件（うち完了 1）、佐藤さん 1 件（遅延）。佐藤さんのもう 1 件は来週。 */
const PERIOD_ISSUES: GanttIssue[] = [
  makeIssue({ id: 11, startDate: '2026-09-07', dueDate: '2026-09-09', isClosed: true, statusName: '完了' }),
  makeIssue({ id: 12, startDate: '2026-09-08', dueDate: '2026-09-11' }),
  makeIssue({ id: 15, startDate: '2026-09-10', dueDate: '2026-09-10' }),
  makeIssue({ id: 13, startDate: null, dueDate: '2026-09-09', assigneeId: 20, assigneeName: '佐藤花子' }),
  makeIssue({ id: 14, startDate: '2026-09-14', dueDate: '2026-09-20', assigneeId: 20, assigneeName: '佐藤花子' })
]

type SummaryProps = React.ComponentProps<typeof ProgressSummary>

function setup(props: Partial<SummaryProps> = {}) {
  const onShowGantt = vi.fn()
  render(
    <ProgressSummary
      milestoneIssues={MILESTONE_ISSUES}
      periodIssues={PERIOD_ISSUES}
      releaseDates={[SEP16, SEP30]}
      nextRelease
      period={THIS_WEEK}
      loading={false}
      today={TODAY}
      releaseMilestones={{ [SEP16]: 'PJA v1.0' }}
      members={[]}
      onShowGantt={onShowGantt}
      {...props}
    />
  )
  return { onShowGantt, user: userEvent.setup() }
}

/** 見出しの行（2 段）を除いた、メンバーの行と合計の行。 */
function bodyRows() {
  return within(screen.getByRole('table')).getAllByRole('row').slice(2)
}

describe('ProgressSummary', () => {
  it('マイルストーンの期限日ごとに、残り・進捗・遅延・レビュー待ちをカードに出す', () => {
    setup()
    expect(screen.getByRole('heading', { name: '次のマイルストーン' })).toBeDefined()
    const card = screen.getByRole('article', { name: '2026/9/16（水）' })
    expect(within(card).getByText('あと 6 日')).toBeDefined()
    expect(within(card).getByText('完了 1 / 全 4')).toBeDefined()
    expect(within(card).getByText('遅延 1')).toBeDefined()
    expect(within(card).getByText('レビュー待ち 1')).toBeDefined()
    expect(within(card).getByText('PJA v1.0')).toBeDefined()
    expect(screen.getByRole('article', { name: '2026/9/30（水）' })).toBeDefined()
  })

  it('今週のカードは、期間に 1 日でもかかる課題を数える', () => {
    setup()
    expect(screen.getByRole('heading', { name: '今週' })).toBeDefined()
    const card = screen.getByRole('article', { name: '9/5（土）〜9/11（金）' })
    expect(within(card).getByText('あと 1 日')).toBeDefined()
    // 来週の課題（id 14）は入らない。
    expect(within(card).getByText('完了 1 / 全 4')).toBeDefined()
    expect(within(card).getByText('遅延 1')).toBeDefined()
  })

  it('メンバーごとに、マイルストーンと期間の進み具合を 1 行に並べ、合計を添える', () => {
    setup()
    const rows = bodyRows()
    // 山田・佐藤・合計
    expect(rows).toHaveLength(3)
    expect(within(rows[0]).getByText('山田太郎')).toBeDefined()
    expect(
      within(rows[0]).getByRole('button', { name: /^山田太郎 の次のマイルストーンの課題をガントで見る（/u }).textContent
    ).toBe('1 / 3')
    expect(within(rows[0]).getByRole('button', { name: /^山田太郎 の今週の課題をガントで見る（/u }).textContent).toBe(
      '1 / 3'
    )
    expect(within(rows[1]).getByText('佐藤花子')).toBeDefined()
    expect(within(rows[2]).getByText('合計')).toBeDefined()
    expect(within(rows[2]).getByText('1 / 5')).toBeDefined()
    expect(within(rows[2]).getByText('1 / 4')).toBeDefined()
  })

  it('見ているメンバーは、課題が無くても行を出す', () => {
    setup({
      members: [
        { id: 10, name: '山田太郎' },
        { id: 30, name: '鈴木一郎' }
      ]
    })
    const rows = bodyRows()
    // 山田・鈴木・合計。課題の無い鈴木さんも出る。
    expect(rows).toHaveLength(3)
    expect(within(rows[0]).getByText('山田太郎')).toBeDefined()
    expect(within(rows[1]).getByText('鈴木一郎')).toBeDefined()
    // 0 件の欄からはガントへ移らない。
    expect(within(rows[1]).queryByRole('button', { name: /課題をガントで見る/u })).toBeNull()
  })

  it('欄と名前を押すと、どの範囲で絞るかを添えて担当者を渡す', async () => {
    const { user, onShowGantt } = setup()
    await user.click(screen.getByRole('button', { name: /^佐藤花子 の次のマイルストーンの課題をガントで見る（/u }))
    expect(onShowGantt).toHaveBeenLastCalledWith({ assigneeId: 20, scope: 'release' })
    await user.click(screen.getByRole('button', { name: /^佐藤花子 の今週の課題をガントで見る（/u }))
    expect(onShowGantt).toHaveBeenLastCalledWith({ assigneeId: 20, scope: 'period' })
    await user.click(screen.getByRole('button', { name: /佐藤花子$/u }))
    expect(onShowGantt).toHaveBeenLastCalledWith({ assigneeId: 20, scope: 'assignee' })
  })

  it('日付でマイルストーンを選び、今週でない期間を見ているときは、見出しの呼び名を変える', () => {
    setup({ nextRelease: false, period: { from: '2026-08-01', to: '2026-08-31' } })
    expect(screen.getByRole('heading', { name: 'マイルストーン' })).toBeDefined()
    expect(screen.getByRole('heading', { name: '期間' })).toBeDefined()
    const card = screen.getByRole('article', { name: '2026/8/1（土） 〜 2026/8/31（月）' })
    expect(within(card).getByText('終了')).toBeDefined()
  })

  it('来週を見ているときは、来週と呼び、始まる日を出す', () => {
    setup({ period: { from: '2026-09-12', to: '2026-09-18' } })
    expect(screen.getByRole('heading', { name: '来週' })).toBeDefined()
    expect(screen.getByText('9/12（土） から')).toBeDefined()
  })

  it('次回に当たるマイルストーンが無ければそう伝え、期間の側はそのまま出す', () => {
    setup({ releaseDates: [] })
    expect(screen.getByText('選んだ期限日に当たるマイルストーンがありません。')).toBeDefined()
    expect(screen.getByRole('article', { name: '9/5（土）〜9/11（金）' })).toBeDefined()
  })

  it('マイルストーンの一覧を取得している間は「無い」と言わない', () => {
    setup({ releaseDates: [], loading: true })
    expect(screen.queryByText('選んだ期限日に当たるマイルストーンがありません。')).toBeNull()
  })

  it('どちらにも課題が無ければ、空の表ではなく理由を出す', () => {
    setup({ milestoneIssues: [], periodIssues: [] })
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/次のマイルストーンにも今週にも課題がありません/u)).toBeDefined()
  })

  it('取得中で課題がまだ無いときは、選択の見直しを促さない', () => {
    setup({ milestoneIssues: [], periodIssues: [], loading: true })
    expect(screen.queryByText(/課題がありません/u)).toBeNull()
  })

  it('期限を過ぎたマイルストーンは、残りがあるときだけ超過として目立たせる', () => {
    const done = makeIssue({ id: 6, releaseDates: [SEP_PAST], isClosed: true, statusName: '完了' })
    const open = makeIssue({ id: 7, releaseDates: [SEP_LATE] })
    setup({ milestoneIssues: [done, open], releaseDates: [SEP_PAST, SEP_LATE] })
    const daysOf = (name: string) =>
      within(screen.getByRole('article', { name }))
        .getByText(/日超過/u)
        .getAttribute('data-past')
    expect(daysOf('2026/9/1（火）')).toBe('false')
    expect(daysOf('2026/9/2（水）')).toBe('true')
  })

  it('「次回」に入った期限超過のマイルストーンでも、見ているメンバーの課題が無ければ出さない', () => {
    setup({ releaseDates: [SEP_PAST, SEP16, SEP30] })
    expect(screen.queryByRole('article', { name: '2026/9/1（火）' })).toBeNull()
    expect(screen.getByRole('article', { name: '2026/9/16（水）' })).toBeDefined()
  })

  it('日付で選んだ期限超過のマイルストーンは、課題が無くても出す', () => {
    setup({ releaseDates: [SEP_PAST, SEP16], nextRelease: false })
    expect(screen.getByRole('article', { name: '2026/9/1（火）' })).toBeDefined()
  })

  it('マイルストーンの一覧を取得できなかったときは、選択の見直しではなく再読込を勧める', () => {
    setup({ releaseDates: [], releasesFailed: true })
    expect(screen.queryByText('選んだ期限日に当たるマイルストーンがありません。')).toBeNull()
    expect(screen.getByText('マイルストーンの一覧を取得できなかったため、課題を数えられません。')).toBeDefined()
  })
})
