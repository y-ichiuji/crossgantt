import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { makeIssue, TODAY } from '../../shared/test-fixtures'
import type { GanttIssue } from '../../shared/types'
import { ReleaseSummary } from './ReleaseSummary'

const SEP16 = '2026-09-16'
const SEP30 = '2026-09-30'
/** どちらも TODAY より前。前者は完了済みだけ、後者は未完了が残る。 */
const SEP_PAST = '2026-09-01'
const SEP_LATE = '2026-09-02'

/** 9/16 リリースに山田さん 3 件（うち完了 1・レビュー待ち 1）、佐藤さん 1 件。9/30 リリースに佐藤さん 1 件。 */
const ISSUES: GanttIssue[] = [
  makeIssue({ id: 1, releaseDates: [SEP16], isClosed: true, statusName: '完了' }),
  makeIssue({ id: 2, releaseDates: [SEP16], statusName: 'レビュー中', estimatedHours: 2 }),
  makeIssue({ id: 3, releaseDates: [SEP16], dueDate: '2026-09-05', estimatedHours: null }),
  makeIssue({ id: 4, releaseDates: [SEP16], assigneeId: 20, assigneeName: '佐藤花子', estimatedHours: 4 }),
  makeIssue({ id: 5, releaseDates: [SEP30], assigneeId: 20, assigneeName: '佐藤花子' })
]

type SummaryProps = React.ComponentProps<typeof ReleaseSummary>

/** 選んだリリースは呼び出し側が持つため、App と同じように state で持たせる。 */
function Harness(props: Omit<SummaryProps, 'focusedRelease' | 'onFocusRelease'>) {
  const [focused, setFocused] = useState<string | null>(null)
  return <ReleaseSummary {...props} focusedRelease={focused} onFocusRelease={setFocused} />
}

function setup(props: Partial<SummaryProps> = {}) {
  const onSelectAssignee = vi.fn()
  render(
    <Harness
      issues={ISSUES}
      releaseDates={[SEP16, SEP30]}
      range={null}
      loading={false}
      today={TODAY}
      releaseMilestones={{ [SEP16]: 'PJA v1.0' }}
      onSelectAssignee={onSelectAssignee}
      assigneeNames={[]}
      onClearAssignees={() => undefined}
      {...props}
    />
  )
  return { onSelectAssignee, user: userEvent.setup() }
}

describe('ReleaseSummary', () => {
  it('リリースごとに残り・進捗・遅延・レビュー待ちをカードに出す', () => {
    setup()
    const card = screen.getByRole('button', { name: /2026\/9\/16（水）/u })
    expect(within(card).getByText('あと 6 日')).toBeDefined()
    expect(within(card).getByText('完了 1 / 全 4')).toBeDefined()
    expect(within(card).getByText('遅延 1')).toBeDefined()
    expect(within(card).getByText('レビュー待ち 1')).toBeDefined()
    expect(within(card).getByText('PJA v1.0')).toBeDefined()
    expect(card.getAttribute('aria-pressed')).toBe('true')
  })

  it('担当者の表は残りの多い順に並べ、合計を添える', () => {
    setup()
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    // 見出し・山田・佐藤・合計
    expect(rows).toHaveLength(4)
    expect(within(rows[1]).getByText('山田太郎')).toBeDefined()
    expect(within(rows[1]).getByLabelText('残り 2 件')).toBeDefined()
    expect(within(rows[1]).getByText('2h（未入力 1）')).toBeDefined()
    expect(within(rows[2]).getByText('佐藤花子')).toBeDefined()
    expect(within(rows[3]).getByText('合計')).toBeDefined()
  })

  it('カードを選ぶと、担当者の表がそのリリースに切り替わる', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: /9\/30（水）/u }))
    expect(screen.getByRole('heading', { name: '2026/9/30（水） リリースの担当者ごとの量' })).toBeDefined()
    expect(within(screen.getByRole('table')).queryByText('山田太郎')).toBeNull()
  })

  it('担当者を選ぶと、その担当者の ID を渡す', async () => {
    const { user, onSelectAssignee } = setup()
    await user.click(screen.getByRole('button', { name: /佐藤花子/u }))
    expect(onSelectAssignee).toHaveBeenCalledWith(20)
  })

  it('期間で集計するときは、期限が期間に入る課題をマイルストーンの有無に関係なく 1 枚のカードで数える', () => {
    const issues = [
      makeIssue({ id: 1, dueDate: '2026-09-12', releaseDates: [] }),
      makeIssue({ id: 2, dueDate: '2026-09-20', releaseDates: [SEP30], isClosed: true, statusName: '完了' }),
      makeIssue({ id: 3, dueDate: '2026-10-05', releaseDates: [] }),
      // 子課題が同じ期間にあるため、親課題は数えない。
      makeIssue({ id: 4, dueDate: '2026-09-25', releaseDates: [] }),
      makeIssue({ id: 5, dueDate: '2026-09-24', parentIssueId: 4, assigneeId: 20, assigneeName: '佐藤花子' })
    ]
    setup({ issues, releaseDates: [], range: { from: '2026-09-01', to: '2026-09-30' } })
    const card = screen.getByRole('button', { name: /2026\/9\/1（火） 〜 2026\/9\/30（水）/u })
    expect(within(card).getByText('あと 20 日')).toBeDefined()
    expect(within(card).getByText('完了 1 / 全 3')).toBeDefined()
    expect(screen.getByRole('heading', { name: '2026/9/1（火） 〜 2026/9/30（水） の担当者ごとの量' })).toBeDefined()
  })

  it('期間に当たる課題が無ければ、空の表ではなく理由を出す', () => {
    setup({ issues: [], releaseDates: [], range: { from: '2026-09-01', to: '2026-09-30' } })
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/この期間に期限を迎える課題がありません/u)).toBeDefined()
  })

  it('担当者で絞っていれば、その担当者と解除の手段を出す', async () => {
    const onClearAssignees = vi.fn()
    const { user } = setup({ assigneeNames: ['山田太郎', '佐藤花子'], onClearAssignees })
    expect(screen.getByText('山田太郎、佐藤花子')).toBeDefined()
    expect(screen.getByText(/チーム全体の数字ではありません/u)).toBeDefined()
    await user.click(screen.getByRole('button', { name: '解除' }))
    expect(onClearAssignees).toHaveBeenCalled()
  })

  it('担当者で絞っていなければ注意書きを出さない', () => {
    setup()
    expect(screen.queryByText(/担当者で絞り込み中/u)).toBeNull()
  })

  it('次回に当たるリリースが無ければそう伝える', () => {
    setup({ releaseDates: [] })
    expect(screen.getByText('選んだリリースに当たるマイルストーンがありません。')).toBeDefined()
  })

  it('期限を過ぎたリリースは、残りがあるときだけ超過として目立たせる', () => {
    const done = makeIssue({ id: 6, releaseDates: [SEP_PAST], isClosed: true, statusName: '完了' })
    const open = makeIssue({ id: 7, releaseDates: [SEP_LATE] })
    setup({ issues: [done, open], releaseDates: [SEP_PAST, SEP_LATE] })
    const daysOf = (name: RegExp) =>
      within(screen.getByRole('button', { name }))
        .getByText(/日超過/u)
        .getAttribute('data-past')
    expect(daysOf(/2026\/9\/1（火）/u)).toBe('false')
    expect(daysOf(/2026\/9\/2（水）/u)).toBe('true')
  })

  it('リリースの一覧を取得している間は「無い」と言わない', () => {
    setup({ releaseDates: [], loading: true })
    expect(screen.queryByText('選んだリリースに当たるマイルストーンがありません。')).toBeNull()
  })

  it('リリースに課題が 1 件も無ければ、空の表ではなく理由を出す', () => {
    setup({ issues: [] })
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/このリリースに当たる課題がありません/u)).toBeDefined()
  })
})
