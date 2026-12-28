import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { defaultFilter } from '../../shared/filter'
import {
  groupByAssignee,
  releaseTimelineRange,
  statusColor,
  summarizeProgress,
  UNASSIGNED_LABEL
} from '../../shared/gantt'
import type { ReleaseMark } from '../../shared/gantt'
import type { Period } from '../../shared/summary-period'
import type { GanttIssue, GroupBy, Holiday, ViewFilter, Zoom } from '../../shared/types'
import { GanttChart } from './GanttChart'
import { ProgressBadges, ProgressCount } from './ProgressBadges'

import styles from './SummaryDialog.module.css'

/** 内訳の範囲。マイルストーンなら数えた期限日、期間ならその期間。 */
export type BreakdownScope = { kind: 'release'; releaseDates: readonly string[] } | ({ kind: 'period' } & Period)

/** 期間などの値は開くたびに上書きするため、既定値はここで 1 度だけ作る。 */
const BASE_FILTER: ViewFilter = defaultFilter()

type Props = {
  title: string
  /** 欄やカードで数えた課題。ガントの行と内訳の数字は、どちらもこの一覧から出す。 */
  issues: readonly GanttIssue[]
  scope: BreakdownScope
  /** 全員分の内訳か。担当者ごとの進み具合を添え、ガントを担当者で束ねる。 */
  everyone: boolean
  today: string
  projectNames: Record<number, string>
  releaseMilestones: Readonly<Record<string, string>>
  releaseMarks: readonly ReleaseMark[]
  /** マイルストーンの範囲で使う目盛りの細かさ。期間は短いため、常に日で描く。 */
  zoom: Zoom
  /** 描く範囲の祝日を取る。無ければ祝日の背景を出さない。 */
  loadHolidays: ((from: string, to: string, signal: AbortSignal) => Promise<Holiday[]>) | undefined
  /** 同じ条件でガントのページへ移る。 */
  onShowGantt: () => void
  onClose: () => void
}

/**
 * ステータスごとの件数。未完了のステータスを先に、それぞれ ID 順に並べる。
 *
 * 課題は Backlog の表示順を持たないため ID で代える。既定のステータスは表示順どおりになるが、
 * 追加したステータスは表示順に関係なく後ろに並ぶ。
 */
function countByStatus(issues: readonly GanttIssue[]) {
  const counts = new Map<string, { name: string; color: string; count: number; order: [boolean, number] }>()
  for (const issue of issues) {
    const entry = counts.get(issue.statusName)
    if (entry) {
      entry.count += 1
    } else {
      counts.set(issue.statusName, {
        name: issue.statusName,
        color: statusColor(issue),
        count: 1,
        order: [issue.isClosed, issue.statusId]
      })
    }
  }
  return [...counts.values()].toSorted((a, b) => Number(a.order[0]) - Number(b.order[0]) || a.order[1] - b.order[1])
}

/** 担当者ごとの進み具合。残りの多い順に並べ、未割り当ては末尾に置く。 */
function progressByAssignee(issues: readonly GanttIssue[], today: string) {
  return [...groupByAssignee(issues).entries()]
    .map(([assigneeId, group]) => ({
      assigneeId,
      name: group[0]?.assigneeName ?? UNASSIGNED_LABEL,
      progress: summarizeProgress(group, today)
    }))
    .toSorted(
      (a, b) =>
        Number(a.assigneeId === null) - Number(b.assigneeId === null) ||
        b.progress.remaining - a.progress.remaining ||
        a.name.localeCompare(b.name, 'ja')
    )
}

/**
 * サマリーの欄やカードの内訳を、ページを移らずに見るダイアログ。
 *
 * サマリーが取得済みの課題だけで描くため、開くときに課題を取り直さない。
 * 閉じたら、開く前にフォーカスのあった欄へ戻す。
 */
export function SummaryDialog({
  title,
  issues,
  scope,
  everyone,
  today,
  projectNames,
  releaseMilestones,
  releaseMarks,
  zoom,
  loadHolidays,
  onShowGantt,
  onClose
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const [holidays, setHolidays] = useState<Holiday[]>([])

  // 片付けを DOM から外す前に済ませるため、layout effect で開閉する。
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }
    const opener = document.activeElement
    dialog.showModal()
    // showModal は最初のボタン「ガントで開く」へフォーカスを置く。欄で Enter を長押しすると、
    // 自動リピートでそのボタンまで押されてページが移ってしまうため、見出しへ移しておく。
    titleRef.current?.focus()
    return () => {
      dialog.close()
      if (opener instanceof HTMLElement) {
        opener.focus()
      }
    }
  }, [])

  // 中身は枠いっぱいに広げてあるため、ダイアログ自身に届くクリックは外側（背景）を押したもの。
  // ただし中で押して外で離すと、クリックは両方を含むダイアログ自身に届く。ガントのスクロールバーや
  // 文字の選択を外まで引きずっただけで閉じないよう、押したところも外側のときだけ閉じる。
  // キーボードでは Escape で閉じられるので、マウス向けのこの操作は JSX の外で受ける。
  // 押してから離すまでに描き直されて受け手を付け直しても覚えておけるよう、押した位置は ref に持つ。
  const pressedOutside = useRef(false)
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }
    const handleMouseDown = (event: MouseEvent) => {
      pressedOutside.current = event.target === dialog
    }
    const handleClick = (event: MouseEvent) => {
      if (pressedOutside.current && event.target === dialog) {
        onClose()
      }
      pressedOutside.current = false
    }
    dialog.addEventListener('mousedown', handleMouseDown)
    dialog.addEventListener('click', handleClick)
    return () => {
      dialog.removeEventListener('mousedown', handleMouseDown)
      dialog.removeEventListener('click', handleClick)
    }
  }, [onClose])

  // マイルストーンを複数数えていると、同じ課題が期限日ごとに入っている。行が重ならないよう 1 つにする。
  const distinctIssues = useMemo(() => [...new Map(issues.map((issue) => [issue.id, issue])).values()], [issues])
  const progress = useMemo(() => summarizeProgress(distinctIssues, today), [distinctIssues, today])
  const statuses = useMemo(() => countByStatus(distinctIssues), [distinctIssues])
  const assignees = useMemo(
    () => (everyone ? progressByAssignee(distinctIssues, today) : []),
    [everyone, distinctIssues, today]
  )

  const range = useMemo(
    () => (scope.kind === 'release' ? releaseTimelineRange(distinctIssues, scope.releaseDates, today) : scope),
    [scope, distinctIssues, today]
  )
  const chartFilter = useMemo<ViewFilter>(() => {
    const groupBy: GroupBy = everyone ? 'assignee' : 'project'
    return {
      ...BASE_FILTER,
      from: range.from,
      to: range.to,
      zoom: scope.kind === 'release' ? zoom : 'day',
      groupBy: [groupBy],
      includeClosed: true
    }
  }, [everyone, range.from, range.to, scope.kind, zoom])

  useEffect(() => {
    if (!loadHolidays) {
      return
    }
    const controller = new AbortController()
    // 祝日の背景が出ないだけなので、失敗しても知らせない。
    loadHolidays(range.from, range.to, controller.signal).then(setHolidays, () => setHolidays([]))
    return () => controller.abort()
  }, [loadHolidays, range.from, range.to])

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      // Escape はブラウザが閉じる前に止め、開閉を呼び出し側の状態にそろえる。
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div className={styles.frame}>
        <header className={styles.head}>
          <h2 ref={titleRef} id={titleId} className={styles.title} tabIndex={-1}>
            {title}
          </h2>
          <div className={styles.actions}>
            <button type="button" className={styles.button} onClick={onShowGantt}>
              ガントで開く
            </button>
            <button type="button" className={styles.button} onClick={onClose} aria-label="閉じる">
              ×
            </button>
          </div>
        </header>

        <section className={styles.breakdown} aria-label="件数">
          <ProgressCount progress={progress} />
          <ProgressBadges progress={progress} />
        </section>

        <ul className={styles.chips} aria-label="ステータスごとの件数">
          {statuses.map((status) => (
            <li key={status.name} className={styles.chip}>
              <span className={styles.dot} style={{ background: status.color }} aria-hidden="true" />
              {status.name} {status.count}
            </li>
          ))}
        </ul>

        {assignees.length > 0 ? (
          <ul className={styles.chips} aria-label="メンバーごとの進み具合">
            {assignees.map((assignee) => (
              <li key={assignee.assigneeId ?? 'unassigned'} className={styles.chip}>
                {assignee.name} {assignee.progress.closed} / {assignee.progress.total}
              </li>
            ))}
          </ul>
        ) : null}

        <div className={styles.chart}>
          <GanttChart
            issues={distinctIssues}
            filter={chartFilter}
            today={today}
            projectNames={projectNames}
            holidays={holidays}
            loading={false}
            releaseDates={scope.kind === 'release' ? scope.releaseDates : undefined}
            releaseMilestones={releaseMilestones}
            releaseMarks={releaseMarks}
            scrollToToday
          />
        </div>
      </div>
    </dialog>
  )
}
