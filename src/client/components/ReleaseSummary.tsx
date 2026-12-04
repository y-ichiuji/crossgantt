import { useMemo } from 'react'

import { issuesToCount, summarizeProgress } from '../../shared/gantt'
import type { ProgressStats } from '../../shared/gantt'
import {
  formatDaysLeft,
  formatHours,
  formatReleaseDate,
  RELEASE_MISSING_HINT,
  RELEASE_MISSING_MESSAGE
} from '../../shared/release'
import type { GanttIssue } from '../../shared/types'
import type { ScrollPosition } from '../hide-on-scroll'
import { AssigneeAvatar } from './AssigneeAvatar'

import styles from './ReleaseSummary.module.css'

type Props = {
  /** 取得した課題。リリースで絞り込んでいるときは完了したものも含む。 */
  issues: GanttIssue[]
  /** 絞り込んでいるリリースの期限日（`next` は解決済み）。 */
  releaseDates: readonly string[]
  /** リリースを 1 つも選んでいないかどうか。案内の文言を変えるために使う。 */
  noSelection: boolean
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
   * 担当者・ステータス・キーワードで絞り込んでいるときの、条件の表記。空なら絞り込んでいない。
   *
   * サマリーはチーム全体の量を見る画面なので、絞り込んだまま開くと全体の数字と
   * 読み違えやすい。ステータスで絞ると完了した課題も取得しないため、進み具合も変わる。
   * 絞り込み中であることと解除の手段を、数字の上に出す。
   */
  filterNotes: readonly string[]
  onClearFilters: () => void
  onScrollPosition?: (position: ScrollPosition) => void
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

/** リリースが決まらないときの案内。 */
function SummaryEmpty({ noSelection, loading }: { noSelection: boolean; loading: boolean }) {
  // 一覧が届く前は「次回」が決まっていないだけなので、案内を出さず読み込み中の表示に任せる。
  if (loading && !noSelection) {
    return null
  }
  return (
    <div className={styles.empty}>
      {noSelection ? (
        <>
          <p>リリースを選ぶと、リリースごとの進み具合と担当者ごとの残りを表示します。</p>
          <p className={styles.emptyHint}>絞り込みの「リリース」で「次回」か日付を選んでください。</p>
        </>
      ) : (
        <>
          <p>{RELEASE_MISSING_MESSAGE}</p>
          <p className={styles.emptyHint}>{RELEASE_MISSING_HINT}</p>
        </>
      )}
    </div>
  )
}

/** 絞り込んでいるときの注意書き。絞り込んでいなければ何も出さない。 */
function FilterNotice({ notes, onClear }: { notes: readonly string[]; onClear: () => void }) {
  if (notes.length === 0) {
    return null
  }
  return (
    <div className={styles.filterNotice}>
      <span>
        絞り込み中: <strong>{notes.join(' / ')}</strong>（チーム全体の数字ではありません）
      </span>
      <button type="button" className={styles.filterClear} onClick={onClear}>
        解除
      </button>
    </div>
  )
}

/**
 * リリースごとの進み具合と、担当者ごとの残りの量。
 *
 * 朝会で「どのリリースにどれだけ残っているか」「誰に寄っているか」を一目で見るための画面。
 * 担当者の行を選ぶと、その担当者で絞ったガントへ移って課題の中身を見られる。
 */
export function ReleaseSummary({
  issues,
  releaseDates,
  noSelection,
  loading,
  today,
  releaseMilestones,
  focusedRelease,
  onFocusRelease,
  onSelectAssignee,
  filterNotes,
  onClearFilters,
  onScrollPosition
}: Props) {
  // 選んだリリースが絞り込みから外れたら、先頭のリリースへ戻す。
  let current: string | null = null
  if (focusedRelease !== null && releaseDates.includes(focusedRelease)) {
    current = focusedRelease
  } else if (releaseDates.length > 0) {
    current = releaseDates[0]
  }

  // 同じリリースに子課題がある親課題は数えない。作業の実体は子課題にあり、両方を数えると膨らむ。
  const cards = useMemo(
    () => releaseDates.map((date) => ({ date, progress: summarizeProgress(issuesToCount(issues, date), today) })),
    [issues, releaseDates, today]
  )
  const loads = useMemo(
    () => (current === null ? [] : loadsByAssignee(issuesToCount(issues, current), today)),
    [issues, current, today]
  )
  const total = cards.find((card) => card.date === current)?.progress ?? null

  if (current === null) {
    return <SummaryEmpty noSelection={noSelection} loading={loading} />
  }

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
      <FilterNotice notes={filterNotes} onClear={onClearFilters} />
      <div className={styles.cards}>
        {cards.map(({ date, progress }) => {
          const percent = progress.total > 0 ? Math.round((progress.closed / progress.total) * 100) : 0
          return (
            <button
              key={date}
              type="button"
              className={styles.card}
              aria-pressed={date === current}
              onClick={() => onFocusRelease(date)}
            >
              <span className={styles.cardTop}>
                <span className={styles.cardDate}>{formatReleaseDate(date)}</span>
                {/* 期限を過ぎても、残りが無ければ遅れではないので赤くしない。 */}
                <span className={styles.cardDays} data-past={date < today && progress.remaining > 0}>
                  {formatDaysLeft(today, date)}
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
                {/* 完了していない課題だけの合計。リリース全体の見積もりと読まれないよう「残り」と付ける。 */}
                <span className={styles.plainBadge}>残り予定 {hoursLabel(progress)}</span>
              </span>
              {releaseMilestones[date] ? (
                <span className={styles.cardMilestones}>{releaseMilestones[date]}</span>
              ) : null}
            </button>
          )
        })}
      </div>

      <section className={styles.panel} aria-labelledby="release-load-heading">
        <div className={styles.panelHead}>
          <h2 id="release-load-heading" className={styles.panelTitle}>
            {formatReleaseDate(current)} リリースの担当者ごとの量
          </h2>
          <span className={styles.panelHint}>担当者を選ぶと、その担当者で絞ったガントへ移ります</span>
        </div>
        {loads.length === 0 ? (
          // 0 件のカードと空の表だけでは「進み具合 0」と読めてしまうため、理由を出す。
          <p className={styles.panelEmpty}>
            このリリースに当たる課題がありません。プロジェクト・担当者・ステータス・キーワードの条件を見直してください。
          </p>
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
              {total ? (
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
              ) : null}
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
