import { useId, useMemo, useState } from 'react'

import { groupByAssignee, issuesInPeriod, issuesToCount, summarizeProgress, UNASSIGNED_LABEL } from '../../shared/gantt'
import type { ProgressStats, ReleaseMark } from '../../shared/gantt'
import {
  formatDaysLeft,
  formatMonthDay,
  formatReleaseDate,
  RELEASE_MISSING_HINT,
  RELEASE_MISSING_MESSAGE,
  RELEASE_UNKNOWN_HINT,
  RELEASE_UNKNOWN_MESSAGE
} from '../../shared/release'
import { describePeriod } from '../../shared/summary-period'
import type { Period } from '../../shared/summary-period'
import type { GanttIssue, Holiday, MemberSummary, Zoom } from '../../shared/types'
import type { ScrollPosition } from '../hide-on-scroll'
import { percentOf, progressLabel } from '../progress-format'
import { AssigneeAvatar } from './AssigneeAvatar'
import { ProgressBadges, ProgressCount } from './ProgressBadges'
import { SummaryDialog } from './SummaryDialog'

import styles from './ProgressSummary.module.css'

/**
 * サマリーから移るガントの絞り込み。マイルストーンの範囲・期間の範囲・名前のどれから移るか。
 *
 * 担当者が null なら見ているメンバー全員で絞る。`releaseDate` があれば、マイルストーンを
 * その期限日だけに絞る（カード 1 枚から移るとき）。
 */
export type GanttTarget = {
  assigneeId: number | null
  scope: 'release' | 'period' | 'assignee'
  releaseDate?: string
}

/**
 * 内訳を開いている範囲。担当者が null なら表に出ている全員。
 * `releaseDate` があれば、そのマイルストーンのカードから開いたもの。
 *
 * 名前は持たず、見出しを描くたびに表の行から引く。メンバーの一覧が届く前は名前を ID で
 * 代えているため、開いたときの名前を持つと、届いたあとも見出しだけ古い名前のまま残る。
 */
type Breakdown = { assigneeId: number | null; scope: 'release' | 'period'; releaseDate?: string }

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
  /**
   * 出している一覧が、いまの条件で取り終えたものでないか（取得中、前の条件の結果を出している、
   * リリースの一覧を待っている）。一覧が届く前に「マイルストーンが無い」と言わないため、
   * また古い一覧で内訳を開かせないために使う。
   */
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
  /** 名前か、内訳の「ガントで開く」を押したとき。その条件で絞ったガントへ移る。 */
  onShowGantt: (target: GanttTarget) => void
  onScrollPosition?: (position: ScrollPosition) => void
  /** マイルストーンの一覧を取得できなかったか。「次回」が何にも当たらない原因の出し分けに使う。 */
  releasesFailed?: boolean
  /** 以下は内訳のガントを描くためのもの。 */
  projectNames: Record<number, string>
  releaseMarks: readonly ReleaseMark[]
  /** ガントのページで選んでいる目盛りの細かさ。 */
  zoom: Zoom
  /** 描く範囲の祝日を取る。無ければ祝日の背景を出さない。 */
  loadHolidays?: (from: string, to: string, signal: AbortSignal) => Promise<Holiday[]>
}

/** 担当者 1 人ぶんの行。 */
type MemberRow = {
  assigneeId: number | null
  name: string
  release: ProgressStats
  period: ProgressStats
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
      names.set(issue.assigneeId, issue.assigneeName ?? UNASSIGNED_LABEL)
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
  /** 押したときの説明。 */
  label: string
  /** 押すと内訳を開く。 */
  onOpen: () => void
  /**
   * 取得中か。押しても開かない。
   *
   * 取得中も画面は覆わないため、古い一覧の欄やカードを押せてしまう。そこで開くと、
   * 結果が届いた時点で中身が黙って入れ替わり、空の内訳にもなりうる。ボタンのまま残すのは、
   * span に差し替えるとフォーカスしていた人のフォーカスが body へ落ちるため（欄も同じ）。
   */
  busy: boolean
}

/** マイルストーン 1 つか、期間 1 つぶんの進み具合。押すと内訳を開く。 */
function SummaryCard({ title, days, past, progress, note, label, onOpen, busy }: CardProps) {
  const contentId = useId()
  const content = (
    <>
      <span className={styles.cardTop}>
        <span className={styles.cardDate}>{title}</span>
        <span className={styles.cardDays} data-past={past}>
          {days}
        </span>
      </span>
      <ProgressCount progress={progress} />
      {/* 数字は隣の「完了 / 全」で読めるため、棒は飾りとして読み上げから外す。 */}
      <span className={styles.progressBar} aria-hidden="true">
        <span className={styles.progressFill} style={{ width: `${percentOf(progress)}%` }} />
      </span>
      <ProgressBadges progress={progress} />
      {note ? <span className={styles.cardMilestones}>{note}</span> : null}
    </>
  )
  return (
    <article className={styles.card} aria-label={title}>
      {progress.total === 0 ? (
        <span className={styles.cardBody}>{content}</span>
      ) : (
        // 名前を差し替えると中身が読まれなくなる。欄と違い、カードには件数のほかに残り日数・遅延・
        // レビュー待ちなどがあるため、名前は操作だけにして、中身は説明として読ませる。
        <button
          type="button"
          className={styles.cardButton}
          onClick={busy ? undefined : onOpen}
          aria-disabled={busy || undefined}
          title={label}
          aria-label={label}
          aria-describedby={contentId}
        >
          <span id={contentId} className={styles.cardBody}>
            {content}
          </span>
        </button>
      )}
    </article>
  )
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
  /** 取得中か。押しても開かない。 */
  busy: boolean
}

/** 完了 / 全体と進捗の棒。押すと、その範囲の内訳を開く。 */
function ProgressCell({ progress, label, onClick, busy }: CellProps) {
  const content = (
    <>
      <span className={styles.cellBar} aria-hidden="true">
        <span className={styles.progressFill} style={{ width: `${percentOf(progress)}%` }} />
      </span>
      {progress.closed} / {progress.total}
    </>
  )
  // 0 件の欄は内訳に見るものが無いため、押せる形にしない（カードも同じ）。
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
        onClick={busy ? undefined : onClick}
        aria-disabled={busy || undefined}
        title={label}
        aria-label={progressLabel(label, progress)}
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
  /** 合計の行の呼び名。内訳の見出しに使う。 */
  everyoneLabel: string
  onShowGantt: Props['onShowGantt']
  onOpen: (breakdown: Breakdown) => void
  /** 取得中か。欄を押しても開かない。 */
  busy: boolean
}

function MemberTable({
  rows,
  releaseLabel,
  periodLabel,
  totals,
  everyoneLabel,
  onShowGantt,
  onOpen,
  busy
}: TableProps) {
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
                label={`${name} の${releaseLabel}の内訳を見る`}
                onClick={assigneeId === null ? undefined : () => onOpen({ assigneeId, scope: 'release' })}
                busy={busy}
              />
              <CountCell value={release.remaining} />
              <CountCell value={release.overdue} tone="overdue" />
              <CountCell value={release.awaitingReview} tone="review" />
              <ProgressCell
                progress={period}
                label={`${name} の${periodLabel}の内訳を見る`}
                onClick={assigneeId === null ? undefined : () => onOpen({ assigneeId, scope: 'period' })}
                busy={busy}
              />
              <CountCell value={period.remaining} />
              <CountCell value={period.overdue} tone="overdue" />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">合計</th>
            <ProgressCell
              progress={totals.release}
              label={`${everyoneLabel}の${releaseLabel}の内訳を見る`}
              onClick={() => onOpen({ assigneeId: null, scope: 'release' })}
              busy={busy}
            />
            <td>{totals.release.remaining}</td>
            <td>{totals.release.overdue}</td>
            <td>{totals.release.awaitingReview}</td>
            <ProgressCell
              progress={totals.period}
              label={`${everyoneLabel}の${periodLabel}の内訳を見る`}
              onClick={() => onOpen({ assigneeId: null, scope: 'period' })}
              busy={busy}
            />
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
  releasesFailed = false,
  projectNames,
  releaseMarks,
  zoom,
  loadHolidays
}: Props) {
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null)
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
  const everyoneLabel = members.length > 0 ? '見ているメンバー全員' : '全員'

  // 内訳は、表やカードで数えたのと同じ一覧から引く。取り直さないので、開くとすぐに出る。
  const dialog = useMemo(() => {
    if (!breakdown) {
      return null
    }
    const { assigneeId, scope, releaseDate } = breakdown
    const scopes =
      releaseDate === undefined
        ? releaseScopes
        : releaseScopes.filter((releaseScope) => releaseScope.date === releaseDate)
    const counted = scope === 'period' ? periodCounted : scopes.flatMap((releaseScope) => releaseScope.counted)
    return {
      issues: assigneeId === null ? counted : counted.filter((issue) => issue.assigneeId === assigneeId),
      scope:
        scope === 'period'
          ? { kind: 'period' as const, ...period }
          : { kind: 'release' as const, releaseDates: scopes.map((releaseScope) => releaseScope.date) }
    }
  }, [breakdown, releaseScopes, periodCounted, period])

  // メンバーを指定していれば、課題の有無に関係なく全員の行がある（buildRows）。行が見つからないのは、
  // メンバーを指定せずに開いたあと、取り直しでその人の課題が無くなったとき。このときは中身も空になる。
  const breakdownName = (assigneeId: number | null) =>
    assigneeId === null
      ? everyoneLabel
      : (rows.find((row) => row.assigneeId === assigneeId)?.name ?? `ID ${assigneeId}`)

  const scopeTitle = (scope: Breakdown['scope'], releaseDate: string | undefined) => {
    if (scope === 'period') {
      return `${periodLabel}（${periodTitle}）`
    }
    return releaseDate === undefined ? releaseLabel : `${releaseLabel}（${formatReleaseDate(releaseDate)}）`
  }

  return (
    <div
      className={styles.summary}
      data-testid="summary-scroller"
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
                label={`${everyoneLabel}の${scopeTitle('release', date)}の内訳を見る`}
                onOpen={() => setBreakdown({ assigneeId: null, scope: 'release', releaseDate: date })}
                busy={loading}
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
            label={`${everyoneLabel}の${periodLabel}の内訳を見る`}
            onOpen={() => setBreakdown({ assigneeId: null, scope: 'period' })}
            busy={loading}
          />
        </section>
      </div>

      <section className={styles.panel} aria-labelledby="member-progress-heading">
        <div className={styles.panelHead}>
          <h2 id="member-progress-heading" className={styles.panelTitle}>
            メンバーごとの進捗
          </h2>
          <span className={styles.panelHint}>カードや欄を押すと内訳を、名前を押すとその人で絞ったガントを開きます</span>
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
            everyoneLabel={everyoneLabel}
            onShowGantt={onShowGantt}
            onOpen={setBreakdown}
            busy={loading}
          />
        )}
      </section>

      {breakdown && dialog ? (
        <SummaryDialog
          title={`${breakdownName(breakdown.assigneeId)} ・ ${scopeTitle(breakdown.scope, breakdown.releaseDate)}`}
          issues={dialog.issues}
          scope={dialog.scope}
          everyone={breakdown.assigneeId === null}
          today={today}
          projectNames={projectNames}
          releaseMilestones={releaseMilestones}
          releaseMarks={releaseMarks}
          zoom={zoom}
          loadHolidays={loadHolidays}
          onShowGantt={() => {
            const { assigneeId, scope, releaseDate } = breakdown
            setBreakdown(null)
            onShowGantt({ assigneeId, scope, releaseDate })
          }}
          onClose={() => setBreakdown(null)}
        />
      ) : null}
    </div>
  )
}
