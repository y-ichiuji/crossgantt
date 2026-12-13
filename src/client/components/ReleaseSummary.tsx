import { useMemo } from 'react'

import { issuesDueWithin, issuesToCount, summarizeProgress } from '../../shared/gantt'
import type { ProgressStats } from '../../shared/gantt'
import {
  formatDaysLeft,
  formatHours,
  formatRange,
  formatReleaseDate,
  RELEASE_MISSING_HINT,
  RELEASE_MISSING_MESSAGE
} from '../../shared/release'
import type { GanttIssue } from '../../shared/types'
import type { ScrollPosition } from '../hide-on-scroll'
import { AssigneeAvatar } from './AssigneeAvatar'

import styles from './ReleaseSummary.module.css'

type Props = {
  /** 取得した課題。完了したものも含む。 */
  issues: GanttIssue[]
  /** 絞り込んでいるリリースの期限日（`next` は解決済み）。期間で集計するときは空。 */
  releaseDates: readonly string[]
  /**
   * 期間で集計するときの期間。リリースを選んでいるときは null。
   *
   * リリースと期間はどちらか一方だけを持つ。期間のときは、期限が期間に入る課題を
   * マイルストーンの有無に関係なく数える。
   */
  range: { from: string; to: string } | null
  /** 取得中かどうか。リリースの一覧が届く前に「リリースが無い」と言わないために使う。 */
  loading: boolean
  today: string
  /** リリースの期限日から、そこに含まれるマイルストーンの表記を引く表。 */
  releaseMilestones: Readonly<Record<string, string>>
  /**
   * 担当者の表を出すリリースの期限日。null なら先頭のリリースを出す。
   *
   * 担当者を選んでガントへ移ると、この画面は外れて作り直される。戻ったときに
   * 話していたリリースを見失わないよう、選択は呼び出し側で持つ。
   */
  focusedRelease: string | null
  onFocusRelease: (date: string) => void
  /** 担当者の行を選んだとき。その担当者で絞ったガントへ移る。 */
  onSelectAssignee: (assigneeId: number) => void
  /**
   * 担当者で絞っているときの担当者名。空なら絞っていない。
   *
   * 担当者を選んでガントへ移ると、その担当者で絞ったまま戻ってくる。チーム全体の数字と
   * 読み違えないよう、絞り込み中であることと解除の手段を数字の上に出す。
   */
  assigneeNames: readonly string[]
  onClearAssignees: () => void
  onScrollPosition?: (position: ScrollPosition) => void
}

/** カード 1 枚ぶんの集計の単位。リリース 1 つか、期間全体。 */
type Scope = {
  key: string
  /** カードの見出し。 */
  title: string
  /** 残り日数を数える先の日。 */
  deadline: string
  /** 担当者の表の見出し。 */
  heading: string
  /** 担当者の表に出す行が無いときの案内。 */
  emptyMessage: string
  /** 数える課題。同じ単位に子課題がある親課題は除いてある。 */
  counted: GanttIssue[]
  milestones: string | undefined
}

/** 期間で集計するときの単位のキー。リリースの期限日とは重ならない。 */
const RANGE_KEY = 'range'

/**
 * 集計の単位を組み立てる。
 *
 * 同じ単位に子課題がある親課題は数えない。作業の実体は子課題にあり、両方を数えると膨らむ。
 */
function buildScopes(
  issues: readonly GanttIssue[],
  releaseDates: readonly string[],
  range: Props['range'],
  releaseMilestones: Props['releaseMilestones']
): Scope[] {
  if (range) {
    const title = formatRange(range.from, range.to)
    return [
      {
        key: RANGE_KEY,
        title,
        deadline: range.to,
        heading: `${title} の担当者ごとの量`,
        emptyMessage: 'この期間に期限を迎える課題がありません。期間・プロジェクト・担当者の選択を見直してください。',
        counted: issuesDueWithin(issues, range.from, range.to),
        milestones: undefined
      }
    ]
  }
  return releaseDates.map((date) => ({
    key: date,
    title: formatReleaseDate(date),
    deadline: date,
    heading: `${formatReleaseDate(date)} リリースの担当者ごとの量`,
    emptyMessage: 'このリリースに当たる課題がありません。プロジェクト・担当者の選択を見直してください。',
    counted: issuesToCount(issues, date),
    milestones: releaseMilestones[date]
  }))
}

/** 担当者 1 人ぶんの量。 */
type AssigneeLoad = {
  assigneeId: number | null
  name: string
  progress: ProgressStats
}

/** 残りの多い順に並べる。同じなら、レビュー待ちの多い順、名前の順。未割り当ては末尾。 */
function compareLoads(a: AssigneeLoad, b: AssigneeLoad): number {
  if ((a.assigneeId === null) !== (b.assigneeId === null)) {
    return a.assigneeId === null ? 1 : -1
  }
  return (
    b.progress.remaining - a.progress.remaining ||
    b.progress.awaitingReview - a.progress.awaitingReview ||
    a.name.localeCompare(b.name, 'ja')
  )
}

/** 担当者ごとに数える。 */
function loadsByAssignee(issues: readonly GanttIssue[], today: string): AssigneeLoad[] {
  const byAssignee = new Map<number | null, GanttIssue[]>()
  for (const issue of issues) {
    const list = byAssignee.get(issue.assigneeId)
    if (list) {
      list.push(issue)
    } else {
      byAssignee.set(issue.assigneeId, [issue])
    }
  }
  return [...byAssignee.entries()]
    .map(([assigneeId, list]) => ({
      assigneeId,
      name: list[0].assigneeName ?? '未割り当て',
      progress: summarizeProgress(list, today)
    }))
    .toSorted(compareLoads)
}

function hoursLabel(progress: ProgressStats): string {
  const missing = progress.missingEstimates > 0 ? `（未入力 ${progress.missingEstimates}）` : ''
  return `${formatHours(progress.estimatedHours)}${missing}`
}

/** 選んだリリースに当たるマイルストーンが無いときの案内。 */
function SummaryEmpty({ loading }: { loading: boolean }) {
  // 一覧が届く前は「次回」が決まっていないだけなので、案内を出さず読み込み中の表示に任せる。
  if (loading) {
    return null
  }
  return (
    <div className={styles.empty}>
      <p>{RELEASE_MISSING_MESSAGE}</p>
      <p className={styles.emptyHint}>{RELEASE_MISSING_HINT}</p>
    </div>
  )
}

/** 担当者で絞っているときの注意書き。絞っていなければ何も出さない。 */
function AssigneeNotice({ names, onClear }: { names: readonly string[]; onClear: () => void }) {
  if (names.length === 0) {
    return null
  }
  return (
    <div className={styles.filterNotice}>
      <span>
        担当者で絞り込み中: <strong>{names.join('、')}</strong>（チーム全体の数字ではありません）
      </span>
      <button type="button" className={styles.filterClear} onClick={onClear}>
        解除
      </button>
    </div>
  )
}

/**
 * リリースか期間ごとの進み具合と、担当者ごとの残りの量。
 *
 * 朝会で「どのリリースにどれだけ残っているか」「誰に寄っているか」を一目で見るための画面。
 * 完了した課題も数えるため、ステータスとキーワードの絞り込みは効かない。担当者では絞れる。
 * 担当者の行を選ぶと、その担当者で絞ったガントへ移って課題の中身を見られる。
 */
export function ReleaseSummary({
  issues,
  releaseDates,
  range,
  loading,
  today,
  releaseMilestones,
  focusedRelease,
  onFocusRelease,
  onSelectAssignee,
  assigneeNames,
  onClearAssignees,
  onScrollPosition
}: Props) {
  const scopes = useMemo(
    () => buildScopes(issues, releaseDates, range, releaseMilestones),
    [issues, releaseDates, range, releaseMilestones]
  )
  const cards = useMemo(
    () => scopes.map((scope) => ({ scope, progress: summarizeProgress(scope.counted, today) })),
    [scopes, today]
  )
  // 選んだリリースが絞り込みから外れたら、先頭のものへ戻す。
  const current = cards.find((card) => card.scope.key === focusedRelease) ?? cards.at(0)
  const loads = useMemo(() => (current ? loadsByAssignee(current.scope.counted, today) : []), [current, today])

  if (!current) {
    return <SummaryEmpty loading={loading} />
  }

  const total = current.progress
  const maxRemaining = Math.max(1, ...loads.map((load) => load.progress.remaining))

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
      <AssigneeNotice names={assigneeNames} onClear={onClearAssignees} />
      <div className={styles.cards}>
        {cards.map(({ scope, progress }) => {
          const percent = progress.total > 0 ? Math.round((progress.closed / progress.total) * 100) : 0
          return (
            <button
              key={scope.key}
              type="button"
              className={styles.card}
              aria-pressed={scope.key === current.scope.key}
              onClick={() => onFocusRelease(scope.key)}
            >
              <span className={styles.cardTop}>
                <span className={styles.cardDate}>{scope.title}</span>
                {/* 期限を過ぎても、残りが無ければ遅れではないので赤くしない。 */}
                <span className={styles.cardDays} data-past={scope.deadline < today && progress.remaining > 0}>
                  {formatDaysLeft(today, scope.deadline)}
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
                <span className={styles.progressFill} style={{ width: `${percent}%` }} />
              </span>
              <span className={styles.cardBadges}>
                {progress.overdue > 0 ? <span className={styles.overdueBadge}>遅延 {progress.overdue}</span> : null}
                {progress.awaitingReview > 0 ? (
                  <span className={styles.reviewBadge}>レビュー待ち {progress.awaitingReview}</span>
                ) : null}
                {/* 完了していない課題だけの合計。全体の見積もりと読まれないよう「残り」と付ける。 */}
                <span className={styles.plainBadge}>残り予定 {hoursLabel(progress)}</span>
              </span>
              {scope.milestones ? <span className={styles.cardMilestones}>{scope.milestones}</span> : null}
            </button>
          )
        })}
      </div>

      <section className={styles.panel} aria-labelledby="release-load-heading">
        <div className={styles.panelHead}>
          <h2 id="release-load-heading" className={styles.panelTitle}>
            {current.scope.heading}
          </h2>
          <span className={styles.panelHint}>担当者を選ぶと、その担当者で絞ったガントへ移ります</span>
        </div>
        {loads.length === 0 ? (
          // 0 件のカードと空の表だけでは「進み具合 0」と読めてしまうため、理由を出す。
          <p className={styles.panelEmpty}>{current.scope.emptyMessage}</p>
        ) : (
          <div className={styles.tableScroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">担当者</th>
                  <th scope="col">残り</th>
                  <th scope="col">うちレビュー待ち</th>
                  <th scope="col">遅延</th>
                  <th scope="col">予定時間（残り）</th>
                  <th scope="col">完了</th>
                </tr>
              </thead>
              <tbody>
                {loads.map(({ assigneeId, name, progress }) => (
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
                          onClick={() => onSelectAssignee(assigneeId)}
                          title={`${name} の課題をガントで見る`}
                        >
                          <AssigneeAvatar assigneeId={assigneeId} assigneeName={name} />
                          {name}
                        </button>
                      )}
                    </th>
                    <td aria-label={`残り ${progress.remaining} 件`}>
                      <span className={styles.load}>
                        <span className={styles.loadTrack} aria-hidden="true">
                          <span
                            className={styles.loadFill}
                            style={{ width: `${(progress.remaining / maxRemaining) * 100}%` }}
                          />
                        </span>
                        <strong>{progress.remaining}</strong>
                      </span>
                    </td>
                    <td data-zero={progress.awaitingReview === 0}>
                      {progress.awaitingReview > 0 ? (
                        <span className={styles.reviewBadge}>{progress.awaitingReview}</span>
                      ) : (
                        0
                      )}
                    </td>
                    <td data-zero={progress.overdue === 0}>
                      {progress.overdue > 0 ? <span className={styles.overdueBadge}>{progress.overdue}</span> : 0}
                    </td>
                    <td>{hoursLabel(progress)}</td>
                    <td data-zero={progress.closed === 0}>{progress.closed}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">合計</th>
                  <td>{total.remaining}</td>
                  <td>{total.awaitingReview}</td>
                  <td>{total.overdue}</td>
                  <td>{hoursLabel(total)}</td>
                  <td>{total.closed}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
