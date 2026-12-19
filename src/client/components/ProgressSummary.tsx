import { useMemo } from 'react'

import { issuesInPeriod, issuesToCount, summarizeProgress } from '../../shared/gantt'
import type { ProgressStats } from '../../shared/gantt'
import {
  formatDaysLeft,
  formatHours,
  formatMonthDay,
  formatReleaseDate,
  RELEASE_MISSING_HINT,
  RELEASE_MISSING_MESSAGE,
  RELEASE_UNKNOWN_HINT,
  RELEASE_UNKNOWN_MESSAGE
} from '../../shared/release'
import { describePeriod } from '../../shared/summary-period'
import type { Period } from '../../shared/summary-period'
import type { GanttIssue, MemberSummary } from '../../shared/types'
import type { ScrollPosition } from '../hide-on-scroll'
import { AssigneeAvatar } from './AssigneeAvatar'

import styles from './ProgressSummary.module.css'

/** 表から移るガントの絞り込み。マイルストーンの欄・期間の欄・名前のどれを押したか。 */
export type GanttTarget = { assigneeId: number; scope: 'release' | 'period' | 'assignee' }

type Props = {
  /** マイルストーンの課題。完了したものも含む。 */
  milestoneIssues: GanttIssue[]
  /** 期間に重なる課題。完了したものも含む。 */
  periodIssues: GanttIssue[]
  /** 数えるマイルストーンの期限日（`next` は解決済み）。 */
  releaseDates: readonly string[]
  /** マイルストーンを「次回」のまま見ているか。見出しの呼び名を変える。 */
  nextRelease: boolean
  period: Period
  /** 取得中かどうか。一覧が届く前に「マイルストーンが無い」と言わないために使う。 */
  loading: boolean
  today: string
  /** マイルストーンの期限日から、そこに含まれるマイルストーンの表記を引く表。 */
  releaseMilestones: Readonly<Record<string, string>>
  /**
   * 見ているメンバー。課題が 1 件も無くても行を出す。
   *
   * 空なら、課題のある担当者を全員出す（チーム全体の数字になる）。
   */
  members: readonly MemberSummary[]
  /** 表の欄か名前を押したとき。その担当者で絞ったガントへ移る。 */
  onShowGantt: (target: GanttTarget) => void
  onScrollPosition?: (position: ScrollPosition) => void
  /** マイルストーンの一覧を取得できなかったか。「次回」が何にも当たらない原因の出し分けに使う。 */
  releasesFailed?: boolean
}

/** 担当者 1 人ぶんの行。 */
type MemberRow = {
  assigneeId: number | null
  name: string
  release: ProgressStats
  period: ProgressStats
}

const UNASSIGNED = '未割り当て'

function groupByAssignee(issues: readonly GanttIssue[]): Map<number | null, GanttIssue[]> {
  const groups = new Map<number | null, GanttIssue[]>()
  for (const issue of issues) {
    const list = groups.get(issue.assigneeId)
    if (list) {
      list.push(issue)
    } else {
      groups.set(issue.assigneeId, [issue])
    }
  }
  return groups
}

/** 残りの多い順に並べる。マイルストーン、期間、名前の順に比べる。未割り当ては末尾。 */
function compareRows(a: MemberRow, b: MemberRow): number {
  if ((a.assigneeId === null) !== (b.assigneeId === null)) {
    return a.assigneeId === null ? 1 : -1
  }
  return (
    b.release.remaining - a.release.remaining ||
    b.period.remaining - a.period.remaining ||
    a.name.localeCompare(b.name, 'ja')
  )
}

/**
 * 担当者ごとの行を組み立てる。
 *
 * 見ているメンバーを指定していれば、その人たちだけを課題の有無に関係なく出す。
 * 手が空いている人も分かるようにするため。
 */
function buildRows(
  releaseCounted: readonly GanttIssue[],
  periodCounted: readonly GanttIssue[],
  members: readonly MemberSummary[],
  today: string
): MemberRow[] {
  const releaseGroups = groupByAssignee(releaseCounted)
  const periodGroups = groupByAssignee(periodCounted)
  const names = new Map<number | null, string>()
  if (members.length > 0) {
    for (const member of members) {
      names.set(member.id, member.name)
    }
  } else {
    for (const issue of [...releaseCounted, ...periodCounted]) {
      names.set(issue.assigneeId, issue.assigneeName ?? UNASSIGNED)
    }
  }
  return [...names.entries()]
    .map(([assigneeId, name]) => ({
      assigneeId,
      name,
      release: summarizeProgress(releaseGroups.get(assigneeId) ?? [], today),
      period: summarizeProgress(periodGroups.get(assigneeId) ?? [], today)
    }))
    .toSorted(compareRows)
}

function percentOf(progress: ProgressStats): number {
  return progress.total > 0 ? Math.round((progress.closed / progress.total) * 100) : 0
}

/** 期間の右上に出す、今日との位置関係。 */
function periodDays(period: Period, today: string): string {
  if (today > period.to) {
    return '終了'
  }
  if (today < period.from) {
    return `${formatMonthDay(period.from)} から`
  }
  return formatDaysLeft(today, period.to)
}

type CardProps = {
  title: string
  days: string
  /** 残り日数を赤くするか。期限を過ぎても、残りが無ければ遅れではないので赤くしない。 */
  past: boolean
  progress: ProgressStats
  note: string | undefined
}

/** マイルストーン 1 つか、期間 1 つぶんの進み具合。 */
function SummaryCard({ title, days, past, progress, note }: CardProps) {
  return (
    <article className={styles.card} aria-label={title}>
      <span className={styles.cardTop}>
        <span className={styles.cardDate}>{title}</span>
        <span className={styles.cardDays} data-past={past}>
          {days}
        </span>
      </span>
      <span className={styles.cardCount}>
        <strong>{progress.remaining}</strong>
        <span>件 残り</span>
        <span className={styles.cardTotal}>
          完了 {progress.closed} / 全 {progress.total}
        </span>
      </span>
      {/* 数字は隣の「完了 / 全」で読めるため、棒は飾りとして読み上げから外す。 */}
      <span className={styles.progressBar} aria-hidden="true">
        <span className={styles.progressFill} style={{ width: `${percentOf(progress)}%` }} />
      </span>
      <span className={styles.cardBadges}>
        {progress.overdue > 0 ? <span className={styles.overdueBadge}>遅延 {progress.overdue}</span> : null}
        {progress.awaitingReview > 0 ? (
          <span className={styles.reviewBadge}>レビュー待ち {progress.awaitingReview}</span>
        ) : null}
        {/* 完了していない課題だけの合計。全体の見積もりと読まれないよう「残り」と付ける。 */}
        <span className={styles.plainBadge}>残り予定 {hoursLabel(progress)}</span>
      </span>
      {note ? <span className={styles.cardMilestones}>{note}</span> : null}
    </article>
  )
}

function hoursLabel(progress: ProgressStats): string {
  const missing = progress.missingEstimates > 0 ? `（未入力 ${progress.missingEstimates}）` : ''
  return `${formatHours(progress.estimatedHours)}${missing}`
}

/** 期限日に当たるマイルストーンが無いときの案内。一覧が届く前は「次回」が決まっていないだけなので出さない。 */
function ReleaseMissing({ loading, failed }: { loading: boolean; failed: boolean }) {
  if (loading) {
    return null
  }
  return (
    <div className={styles.groupEmpty}>
      <p>{failed ? RELEASE_UNKNOWN_MESSAGE : RELEASE_MISSING_MESSAGE}</p>
      <p className={styles.emptyHint}>{failed ? RELEASE_UNKNOWN_HINT : RELEASE_MISSING_HINT}</p>
    </div>
  )
}

type CellProps = {
  progress: ProgressStats
  /** 押したときの説明。 */
  label: string
  /** 押したとき。無ければ押せない（未割り当ての行）。 */
  onClick: (() => void) | undefined
}

/** 完了 / 全体と進捗の棒。押すと、その範囲で絞ったガントへ移る。 */
function ProgressCell({ progress, label, onClick }: CellProps) {
  const content = (
    <>
      <span className={styles.cellBar} aria-hidden="true">
        <span className={styles.progressFill} style={{ width: `${percentOf(progress)}%` }} />
      </span>
      {progress.closed} / {progress.total}
    </>
  )
  // 0 件の欄からガントへ移っても見るものが無いため、押せる形にしない。
  if (progress.total === 0 || !onClick) {
    return (
      <td className={styles.sep} data-zero={progress.total === 0}>
        <span className={styles.cell}>{content}</span>
      </td>
    )
  }
  return (
    <td className={styles.sep}>
      <button
        type="button"
        className={styles.cellButton}
        onClick={onClick}
        title={label}
        // 名前を差し替えると中身の件数が読まれなくなるため、件数も名前に含める。
        aria-label={`${label}（完了 ${progress.closed} / 全 ${progress.total}）`}
      >
        {content}
      </button>
    </td>
  )
}

/** 数だけの欄。0 は薄く、遅延とレビュー待ちは目立たせる。 */
function CountCell({ value, tone }: { value: number; tone?: 'overdue' | 'review' }) {
  if (value === 0 || !tone) {
    return <td data-zero={value === 0}>{value}</td>
  }
  return (
    <td>
      <span className={tone === 'overdue' ? styles.overdueBadge : styles.reviewBadge}>{value}</span>
    </td>
  )
}

type TableProps = {
  rows: readonly MemberRow[]
  releaseLabel: string
  periodLabel: string
  totals: { release: ProgressStats; period: ProgressStats }
  onShowGantt: Props['onShowGantt']
}

function MemberTable({ rows, releaseLabel, periodLabel, totals, onShowGantt }: TableProps) {
  return (
    <div className={styles.tableScroll}>
      <table className={styles.table}>
        {/* 2 段目の見出しがどちらの欄に属するかを、`scope="colgroup"` の見出しと結び付ける。 */}
        <colgroup span={1} />
        <colgroup span={4} />
        <colgroup span={3} />
        <thead>
          <tr>
            <th scope="col" rowSpan={2}>
              メンバー
            </th>
            <th scope="colgroup" colSpan={4} className={styles.groupHead}>
              {releaseLabel}
            </th>
            <th scope="colgroup" colSpan={3} className={styles.groupHead}>
              {periodLabel}
            </th>
          </tr>
          <tr>
            <th scope="col" className={styles.sep}>
              完了 / 全体
            </th>
            <th scope="col">残り</th>
            <th scope="col">遅延</th>
            <th scope="col">レビュー待ち</th>
            <th scope="col" className={styles.sep}>
              完了 / 全体
            </th>
            <th scope="col">残り</th>
            <th scope="col">遅延</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ assigneeId, name, release, period }) => (
            <tr key={assigneeId ?? 'unassigned'}>
              <th scope="row">
                {assigneeId === null ? (
                  <span className={styles.who}>
                    <AssigneeAvatar assigneeId={null} assigneeName={null} />
                    {name}
                  </span>
                ) : (
                  <button
                    type="button"
                    className={styles.whoButton}
                    onClick={() => onShowGantt({ assigneeId, scope: 'assignee' })}
                    title={`${name} の課題をガントで見る`}
                  >
                    <AssigneeAvatar assigneeId={assigneeId} assigneeName={name} />
                    {name}
                  </button>
                )}
              </th>
              <ProgressCell
                progress={release}
                label={`${name} の${releaseLabel}の課題をガントで見る`}
                onClick={assigneeId === null ? undefined : () => onShowGantt({ assigneeId, scope: 'release' })}
              />
              <CountCell value={release.remaining} />
              <CountCell value={release.overdue} tone="overdue" />
              <CountCell value={release.awaitingReview} tone="review" />
              <ProgressCell
                progress={period}
                label={`${name} の${periodLabel}の課題をガントで見る`}
                onClick={assigneeId === null ? undefined : () => onShowGantt({ assigneeId, scope: 'period' })}
              />
              <CountCell value={period.remaining} />
              <CountCell value={period.overdue} tone="overdue" />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">合計</th>
            <td className={styles.sep}>
              {totals.release.closed} / {totals.release.total}
            </td>
            <td>{totals.release.remaining}</td>
            <td>{totals.release.overdue}</td>
            <td>{totals.release.awaitingReview}</td>
            <td className={styles.sep}>
              {totals.period.closed} / {totals.period.total}
            </td>
            <td>{totals.period.remaining}</td>
            <td>{totals.period.overdue}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/**
 * 見ているメンバーの「次のマイルストーン」と「今週」の進み具合。
 *
 * 上にマイルストーンと期間のカード、下にメンバーごとの表を置き、1 行で両方を見比べられるようにする。
 * 完了した課題も数えるため、ステータスとキーワードの絞り込みは効かない。
 *
 * 同じ範囲に子課題がある親課題は数えない。作業の実体は子課題にあり、両方を数えると膨らむ。
 */
export function ProgressSummary({
  milestoneIssues,
  periodIssues,
  releaseDates,
  nextRelease,
  period,
  loading,
  today,
  releaseMilestones,
  members,
  onShowGantt,
  onScrollPosition,
  releasesFailed = false
}: Props) {
  const releaseScopes = useMemo(() => {
    const scopes = releaseDates.map((date) => ({ date, counted: issuesToCount(milestoneIssues, date) }))
    if (!nextRelease) {
      return scopes
    }
    // 「次回」に入る期限超過のマイルストーンは、全担当者の課題で決まる。見ているメンバーに
    // 1 件も無いものは、他のチームの遅れなので出さない。すべて消えるときは、何も無いと
    // 言わないよう残す。
    const own = scopes.filter(({ date, counted }) => date >= today || counted.length > 0)
    return own.length > 0 ? own : scopes
  }, [milestoneIssues, releaseDates, nextRelease, today])
  const releaseCounted = useMemo(() => releaseScopes.flatMap((scope) => scope.counted), [releaseScopes])
  const periodCounted = useMemo(
    () => issuesInPeriod(periodIssues, period.from, period.to),
    [periodIssues, period.from, period.to]
  )
  const rows = useMemo(
    () => buildRows(releaseCounted, periodCounted, members, today),
    [releaseCounted, periodCounted, members, today]
  )
  const totals = useMemo(
    () => ({ release: summarizeProgress(releaseCounted, today), period: summarizeProgress(periodCounted, today) }),
    [releaseCounted, periodCounted, today]
  )

  const releaseLabel = nextRelease ? '次のマイルストーン' : 'マイルストーン'
  const { label: periodLabel, title: periodTitle } = describePeriod(period, today)

  return (
    <div
      className={styles.summary}
      onScroll={
        onScrollPosition
          ? ({ currentTarget }) =>
              onScrollPosition({
                scrollTop: currentTarget.scrollTop,
                scrollRange: currentTarget.scrollHeight - currentTarget.clientHeight
              })
          : undefined
      }
    >
      <div className={styles.groups}>
        <section className={styles.group} aria-label={releaseLabel}>
          <h2 className={styles.groupLabel}>{releaseLabel}</h2>
          {releaseScopes.length === 0 ? <ReleaseMissing loading={loading} failed={releasesFailed} /> : null}
          {releaseScopes.map(({ date, counted }) => {
            const progress = summarizeProgress(counted, today)
            return (
              <SummaryCard
                key={date}
                title={formatReleaseDate(date)}
                days={formatDaysLeft(today, date)}
                past={date < today && progress.remaining > 0}
                progress={progress}
                note={releaseMilestones[date]}
              />
            )
          })}
        </section>
        <section className={styles.group} aria-label={periodLabel}>
          <h2 className={styles.groupLabel}>{periodLabel}</h2>
          <SummaryCard
            title={periodTitle}
            days={periodDays(period, today)}
            past={false}
            progress={totals.period}
            note="期間に 1 日でもかかる課題（マイルストーンの有無は問いません）"
          />
        </section>
      </div>

      <section className={styles.panel} aria-labelledby="member-progress-heading">
        <div className={styles.panelHead}>
          <h2 id="member-progress-heading" className={styles.panelTitle}>
            メンバーごとの進捗
          </h2>
          <span className={styles.panelHint}>欄や名前を押すと、その人で絞ったガントへ移ります</span>
        </div>
        {rows.length === 0 ? (
          // 0 件のカードと空の表だけでは「進み具合 0」と読めてしまうため、理由を出す。
          // 取得中は結果がまだ無いだけなので、選択の見直しを促さない。
          loading ? null : (
            <p className={styles.panelEmpty}>
              {releaseLabel}にも{periodLabel}にも課題がありません。プロジェクト・メンバーの選択を見直してください。
            </p>
          )
        ) : (
          <MemberTable
            rows={rows}
            releaseLabel={releaseLabel}
            periodLabel={periodLabel}
            totals={totals}
            onShowGantt={onShowGantt}
          />
        )}
      </section>
    </div>
  )
}
