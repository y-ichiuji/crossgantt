import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { UNASSIGNED_LABEL } from '../../shared/gantt'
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
  makeIssue({ id: 1, issueKey: 'PJA-1', releaseDates: [SEP16], isClosed: true, statusName: '完了' }),
  makeIssue({ id: 2, issueKey: 'PJA-2', releaseDates: [SEP16], statusName: 'レビュー中', estimatedHours: 2 }),
  makeIssue({ id: 3, issueKey: 'PJA-3', releaseDates: [SEP16], dueDate: '2026-09-05', estimatedHours: null }),
  makeIssue({
    id: 4,
    issueKey: 'PJA-4',
    releaseDates: [SEP16],
    assigneeId: 20,
    assigneeName: '佐藤花子',
    estimatedHours: 4
  }),
  makeIssue({ id: 5, issueKey: 'PJA-5', releaseDates: [SEP30], assigneeId: 20, assigneeName: '佐藤花子' })
]

/** 期間の課題。今週に山田さん 3 件（うち完了 1）、佐藤さん 1 件（遅延）。佐藤さんのもう 1 件は来週。 */
const PERIOD_ISSUES: GanttIssue[] = [
  makeIssue({
    id: 11,
    issueKey: 'PJA-11',
    startDate: '2026-09-07',
    dueDate: '2026-09-09',
    isClosed: true,
    statusName: '完了'
  }),
  makeIssue({ id: 12, issueKey: 'PJA-12', startDate: '2026-09-08', dueDate: '2026-09-11' }),
  makeIssue({ id: 15, issueKey: 'PJA-15', startDate: '2026-09-10', dueDate: '2026-09-10' }),
  makeIssue({
    id: 13,
    issueKey: 'PJA-13',
    startDate: null,
    dueDate: '2026-09-09',
    assigneeId: 20,
    assigneeName: '佐藤花子'
  }),
  makeIssue({
    id: 14,
    issueKey: 'PJA-14',
    startDate: '2026-09-14',
    dueDate: '2026-09-20',
    assigneeId: 20,
    assigneeName: '佐藤花子'
  })
]

type SummaryProps = React.ComponentProps<typeof ProgressSummary>

function setup(props: Partial<SummaryProps> = {}) {
  const onShowGantt = vi.fn()
  const build = (next: Partial<SummaryProps> = {}) => (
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
      projectNames={{ 100: 'PJA プロジェクトA' }}
      releaseMarks={[]}
      zoom="day"
      {...props}
      {...next}
    />
  )
  const { rerender } = render(build())
  return {
    onShowGantt,
    user: userEvent.setup(),
    rerender: (next: Partial<SummaryProps> = {}) => rerender(build(next))
  }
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
      within(rows[0]).getByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u }).textContent
    ).toBe('1 / 3')
    expect(within(rows[0]).getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }).textContent).toBe('1 / 3')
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
    // 0 件の欄からは内訳を開かない。
    expect(within(rows[1]).queryByRole('button', { name: /内訳を見る/u })).toBeNull()
  })

  it('名前を押すと、その担当者で絞ったガントへ移る', async () => {
    const { user, onShowGantt } = setup()
    await user.click(screen.getByRole('button', { name: /佐藤花子$/u }))
    expect(onShowGantt).toHaveBeenLastCalledWith({ assigneeId: 20, scope: 'assignee' })
  })

  it('欄を押すと、ページを移らずにその担当者の内訳とガントを開く', async () => {
    const { user, onShowGantt } = setup()
    await user.click(screen.getByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u }))

    const dialog = screen.getByRole('dialog', { name: '山田太郎 ・ 次のマイルストーン' })
    expect(onShowGantt).not.toHaveBeenCalled()
    const counts = within(within(dialog).getByRole('region', { name: '件数' }))
    expect(counts.getByText('完了 1 / 全 3')).toBeDefined()
    expect(counts.getByText('遅延 1')).toBeDefined()
    expect(counts.getByText('レビュー待ち 1')).toBeDefined()
    const statuses = within(within(dialog).getByRole('list', { name: 'ステータスごとの件数' })).getAllByRole('listitem')
    expect(statuses.map((item) => item.textContent)).toEqual(['レビュー中 1', '未対応 1', '完了 1'])
    // 1 人分では担当者ごとの内訳を出さない。
    expect(within(dialog).queryByRole('list', { name: 'メンバーごとの進み具合' })).toBeNull()
    // ガントの行は、欄で数えた課題だけ。佐藤さんの課題は出ない。
    const scroller = within(dialog).getByTestId('gantt-scroller')
    expect(within(scroller).getByText('PJA-1')).toBeDefined()
    expect(within(scroller).queryByText('PJA-4')).toBeNull()
  })

  it('カードを押すと、全員分の内訳を担当者ごとの進み具合つきで開く', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: '全員の次のマイルストーン（2026/9/16（水））の内訳を見る' }))

    const dialog = screen.getByRole('dialog', { name: '全員 ・ 次のマイルストーン（2026/9/16（水））' })
    expect(within(dialog).getByText('完了 1 / 全 4')).toBeDefined()
    const assignees = within(within(dialog).getByRole('list', { name: 'メンバーごとの進み具合' })).getAllByRole(
      'listitem'
    )
    expect(assignees.map((item) => item.textContent)).toEqual(['山田太郎 1 / 3', '佐藤花子 0 / 1'])
    // 9/30 の課題は、このカードの内訳に入らない。
    expect(within(dialog).queryByText('PJA-5')).toBeNull()
  })

  it('カードのボタンは、名前で操作を、説明で残り日数・遅延・レビュー待ちなどの中身を読ませる', () => {
    setup()
    const button = screen.getByRole('button', { name: '全員の次のマイルストーン（2026/9/16（水））の内訳を見る' })
    const description = button.getAttribute('aria-describedby')
    expect(description).toBeTruthy()
    const content = document.getElementById(description ?? '')?.textContent ?? ''
    for (const text of ['あと 6 日', '完了 1 / 全 4', '遅延 1', 'レビュー待ち 1', 'PJA v1.0']) {
      expect(content).toContain(text)
    }
  })

  it('メンバーの名前が届く前に開いても、届いたら見出しの名前も変わる', async () => {
    const { user, rerender } = setup({ members: [{ id: 10, name: 'ID 10' }] })
    await user.click(screen.getByRole('button', { name: /^ID 10 の次のマイルストーンの内訳を見る（/u }))
    expect(screen.getByRole('dialog', { name: 'ID 10 ・ 次のマイルストーン' })).toBeDefined()
    rerender({ members: [{ id: 10, name: '山田太郎' }] })
    expect(screen.getByRole('dialog', { name: '山田太郎 ・ 次のマイルストーン' })).toBeDefined()
  })

  it('未割り当ての行の欄は、押せる形にしない', () => {
    const unassigned = makeIssue({
      id: 9,
      issueKey: 'PJA-9',
      releaseDates: [SEP16],
      assigneeId: null,
      assigneeName: null
    })
    setup({ milestoneIssues: [...MILESTONE_ISSUES, unassigned] })
    const row = bodyRows().find((candidate) => within(candidate).queryByText(UNASSIGNED_LABEL) !== null)
    expect(row).toBeDefined()
    // 担当者が null の内訳は「全員分」を意味するため、押せると未割り当ての名前で全員分が開いてしまう。
    expect(within(row as HTMLElement).getByText('0 / 1')).toBeDefined()
    expect(within(row as HTMLElement).queryByRole('button', { name: /内訳を見る/u })).toBeNull()
  })

  it('2 つの期限日に付いた課題は、内訳でも 1 件と数え、ガントの行も 1 つにする', async () => {
    const both = makeIssue({ id: 8, issueKey: 'PJA-8', releaseDates: [SEP16, SEP30] })
    const { user } = setup({ milestoneIssues: [both] })
    await user.click(screen.getByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u }))
    const dialog = screen.getByRole('dialog')
    expect(within(within(dialog).getByRole('region', { name: '件数' })).getByText('完了 0 / 全 1')).toBeDefined()
    const statuses = within(within(dialog).getByRole('list', { name: 'ステータスごとの件数' })).getAllByRole('listitem')
    expect(statuses.map((item) => item.textContent)).toEqual(['未対応 1'])
    expect(within(within(dialog).getByTestId('gantt-scroller')).getAllByText('PJA-8')).toHaveLength(1)
  })

  it('0 件のカードは押せる形にしない', () => {
    setup({ periodIssues: [] })
    const card = screen.getByRole('article', { name: '9/5（土）〜9/11（金）' })
    expect(within(card).queryByRole('button')).toBeNull()
  })

  it('合計の行の欄を押すと、全員分の期間の内訳を開く', async () => {
    const { user } = setup()
    const totalRow = bodyRows()[2]
    await user.click(within(totalRow).getByRole('button', { name: /^全員の今週の内訳を見る（/u }))
    const dialog = screen.getByRole('dialog', { name: /^全員 ・ 今週（/u })
    expect(within(dialog).getByText('完了 1 / 全 4')).toBeDefined()
  })

  it('閉じるボタンと Escape で閉じ、押した欄へフォーカスを戻す', async () => {
    const { user } = setup()
    const cell = screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u })
    await user.click(cell)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '閉じる' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(cell)

    await user.click(cell)
    // ブラウザは Escape でダイアログに cancel を送る。ブラウザに閉じさせず、開閉を呼び出し側の状態にそろえる。
    const cancel = new Event('cancel', { cancelable: true })
    fireEvent(screen.getByRole('dialog'), cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(cell)
  })

  it('開いた直後のフォーカスは見出しに置き、「ガントで開く」には乗せない', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    // 欄で Enter を長押しすると、自動リピートでフォーカスのあるボタンまで押されるため。
    expect(document.activeElement).toBe(
      within(screen.getByRole('dialog')).getByRole('heading', { name: /^山田太郎 ・ 今週/u })
    )
  })

  it('取得中は、古い一覧の欄やカードから内訳を開かない', async () => {
    const { user, onShowGantt } = setup({ loading: true })
    const buttons = screen.getAllByRole('button', { name: /内訳を見る/u })
    for (const button of buttons) {
      expect(button.getAttribute('aria-disabled')).toBe('true')
    }
    // 覆いはマウスしか止めないため、キーボードの Enter で押されても開かないこと。
    const cell = screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u })
    cell.focus()
    await user.keyboard('{Enter}')
    for (const button of buttons) {
      await user.click(button)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    // 名前からガントへ移るのは、取得中でもできる。
    await user.click(screen.getByRole('button', { name: /山田太郎$/u }))
    expect(onShowGantt).toHaveBeenCalledWith({ assigneeId: 10, scope: 'assignee' })
  })

  it('取得が始まっても欄のフォーカスを外さず、終われば同じ欄から開ける', async () => {
    const { user, rerender } = setup()
    const cell = screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u })
    cell.focus()
    rerender({ loading: true })
    // ボタンを span に差し替えると、フォーカスが body へ落ちて Tab がページの先頭からやり直しになる。
    expect(document.activeElement).toBe(cell)

    rerender({ loading: false })
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: /^山田太郎 ・ 今週/u })).toBeDefined()
  })

  it('外側（背景）を押すと閉じ、中身を押しても閉じない', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('heading', { name: /^山田太郎 ・ 今週/u }))
    expect(screen.getByRole('dialog')).toBe(dialog)
    // 背景を押して離したときは、押したところも離したところもダイアログ自身になる。
    fireEvent.mouseDown(dialog)
    fireEvent.click(dialog)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('背景で押してから離すまでにサマリーが描き直されても、外側のクリックとして閉じる', async () => {
    const { user, rerender } = setup()
    await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    const dialog = screen.getByRole('dialog')
    fireEvent.mouseDown(dialog)
    rerender()
    fireEvent.click(dialog)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('中で押して外で離しても閉じない（スクロールバーや文字選択のはみ出し）', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    const dialog = screen.getByRole('dialog')
    // 押したところと離したところが違うと、クリックは両方を含むダイアログ自身に届く。
    fireEvent.mouseDown(within(dialog).getByTestId('gantt-scroller'))
    fireEvent.click(dialog)
    expect(screen.getByRole('dialog')).toBe(dialog)
  })

  it('内訳の「ガントで開く」は、内訳と同じ条件を渡して閉じる', async () => {
    const { user, onShowGantt } = setup()
    await user.click(screen.getByRole('button', { name: /^佐藤花子 の今週の内訳を見る（/u }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))
    expect(onShowGantt).toHaveBeenLastCalledWith({ assigneeId: 20, scope: 'period', releaseDate: undefined })
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(screen.getByRole('button', { name: '全員の次のマイルストーン（2026/9/30（水））の内訳を見る' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))
    expect(onShowGantt).toHaveBeenLastCalledWith({ assigneeId: null, scope: 'release', releaseDate: SEP30 })
  })

  it('描く範囲の祝日を取る。期間なら期間、マイルストーンならガントに描く範囲', async () => {
    const loadHolidays = vi.fn().mockResolvedValue([])
    const { user } = setup({ loadHolidays })
    await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    expect(loadHolidays).toHaveBeenLastCalledWith(THIS_WEEK.from, THIS_WEEK.to, expect.any(AbortSignal))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '閉じる' }))

    await user.click(screen.getByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u }))
    // マイルストーンの範囲は、今日と期限日を含む月の初めから終わりまで。
    expect(loadHolidays).toHaveBeenLastCalledWith('2026-09-01', '2026-09-30', expect.any(AbortSignal))
  })

  it('祝日が届く前でも、ガントを先に出す', async () => {
    const loadHolidays = vi.fn().mockReturnValue(new Promise(() => {}))
    const { user } = setup({ loadHolidays })
    await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    expect(loadHolidays).toHaveBeenCalled()
    expect(within(within(screen.getByRole('dialog')).getByTestId('gantt-scroller')).getByText('PJA-12')).toBeDefined()
  })

  it('内訳のガントは、開いたときに今日のあたりから見せる', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    // 期間は 9/5 から、今日は 9/10。日の目盛り（1 日 30px）で今日の列は 150px、その 3 日前は 60px。
    expect(within(screen.getByRole('dialog')).getByTestId('gantt-scroller').scrollLeft).toBe(60)
  })

  it('今日のあたりへのスクロールは、ダイアログを開いてから行う', async () => {
    // 開く前の <dialog> は描かれていないため、ブラウザはスクロールを 0 のまま捨てる。
    // テストの DOM はレイアウトをしないので、値ではなく呼ばれた順で確かめる。
    const calls: string[] = []
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    showModal.mockImplementation(function (this: HTMLDialogElement) {
      calls.push('showModal')
      this.setAttribute('open', '')
    })
    const scrollLeft = vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockImplementation(() => {
      calls.push('scrollLeft')
    })
    try {
      const { user } = setup()
      await user.click(screen.getByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
      expect(calls).toEqual(['showModal', 'scrollLeft'])
    } finally {
      showModal.mockRestore()
      scrollLeft.mockRestore()
    }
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
