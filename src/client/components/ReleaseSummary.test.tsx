import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { makeIssue, TODAY } from '../../shared/test-fixtures'
import type { GanttIssue } from '../../shared/types'
import { ReleaseSummary } from './ReleaseSummary'

const SEP16 = '2026-09-16'
const SEP30 = '2026-09-30'

/** 9/16 リリースに山田さん 3 件（うち完了 1・レビュー待ち 1）、佐藤さん 1 件。9/30 リリースに佐藤さん 1 件。 */
const ISSUES: GanttIssue[] = [
  makeIssue({ id: 1, releaseDates: [SEP16], isClosed: true, statusName: '完了' }),
  makeIssue({ id: 2, releaseDates: [SEP16], statusName: 'レビュー中', estimatedHours: 2 }),
  makeIssue({ id: 3, releaseDates: [SEP16], dueDate: '2026-09-05', estimatedHours: null }),
  makeIssue({ id: 4, releaseDates: [SEP16], assigneeId: 20, assigneeName: '佐藤花子', estimatedHours: 4 }),
  makeIssue({ id: 5, releaseDates: [SEP30], assigneeId: 20, assigneeName: '佐藤花子' })
]

function setup(props: Partial<React.ComponentProps<typeof ReleaseSummary>> = {}) {
  const onSelectAssignee = vi.fn()
  render(
    <ReleaseSummary
      issues={ISSUES}
      releaseDates={[SEP16, SEP30]}
      noSelection={false}
      loading={false}
      today={TODAY}
      releaseMilestones={{ [SEP16]: 'PJA v1.0' }}
      onSelectAssignee={onSelectAssignee}
      assigneeFilterNames={[]}
      onClearAssignees={() => undefined}
      {...props}
    />
  )
  return { onSelectAssignee, user: userEvent.setup() }
}

describe('ReleaseSummary', () => {
  it('リリースごとに残り・進捗・遅延・レビュー待ちをカードに出す', () => {
    setup()
    const card = screen.getByRole('button', { name: /9\/16（水）/u })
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
    expect(screen.getByRole('heading', { name: '9/30（水） リリースの担当者ごとの量' })).toBeDefined()
    expect(within(screen.getByRole('table')).queryByText('山田太郎')).toBeNull()
  })

  it('担当者を選ぶと、その担当者の ID を渡す', async () => {
    const { user, onSelectAssignee } = setup()
    await user.click(screen.getByRole('button', { name: /佐藤花子/u }))
    expect(onSelectAssignee).toHaveBeenCalledWith(20)
  })

  it('リリースを選んでいなければ選び方を案内する', () => {
    setup({ releaseDates: [], noSelection: true })
    expect(screen.getByText(/リリースを選ぶと/u)).toBeDefined()
  })

  it('次回に当たるリリースが無ければそう伝える', () => {
    setup({ releaseDates: [], noSelection: false })
    expect(screen.getByText('選んだリリースに当たるマイルストーンがありません。')).toBeDefined()
  })

  it('担当者で絞り込んでいれば、そのことと解除の手段を出す', async () => {
    const onClearAssignees = vi.fn()
    const { user } = setup({ assigneeFilterNames: ['山田太郎'], onClearAssignees })
    expect(screen.getByText(/担当者で絞り込み中/u)).toBeDefined()
    await user.click(screen.getByRole('button', { name: '解除' }))
    expect(onClearAssignees).toHaveBeenCalled()
  })

  it('担当者で絞り込んでいなければ注意書きを出さない', () => {
    setup()
    expect(screen.queryByText(/担当者で絞り込み中/u)).toBeNull()
  })

  it('リリースの一覧を取得している間は「無い」と言わない', () => {
    setup({ releaseDates: [], noSelection: false, loading: true })
    expect(screen.queryByText('選んだリリースに当たるマイルストーンがありません。')).toBeNull()
  })

  it('リリースに課題が 1 件も無ければ、空の表ではなく理由を出す', () => {
    setup({ issues: [] })
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/このリリースに当たる課題がありません/u)).toBeDefined()
  })
})
