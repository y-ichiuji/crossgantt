import { useEffect, useMemo, useRef, useState } from 'react'

import { overlaps } from '../../shared/date'
import {
  barGeometry,
  buildChildIndex,
  buildScale,
  descendsFrom,
  filterByRange,
  formatPeriod,
  groupIssues,
  holidayBands,
  hasNoDate,
  isOverdue,
  minorTicks,
  monthTicks,
  nestedIssueIds,
  readableTextColor,
  releaseTickTitles,
  resolveBar,
  statusColor,
  todayBand,
  weekendBands
} from '../../shared/gantt'
import type { GanttGroup, IssueBar, ReleaseMark, TimelineScale } from '../../shared/gantt'
import {
  formatDaysLeft,
  formatHours,
  isAwaitingReview,
  RELEASE_MISSING_HINT,
  RELEASE_MISSING_MESSAGE,
  RELEASE_UNKNOWN_HINT,
  RELEASE_UNKNOWN_MESSAGE
} from '../../shared/release'
import type { GanttIssue, Holiday, ViewFilter } from '../../shared/types'
import type { ScrollPosition } from '../hide-on-scroll'
import { AssigneeAvatar } from './AssigneeAvatar'
import { IssueTooltip } from './IssueTooltip'
import type { TooltipState } from './IssueTooltip'

import styles from './GanttChart.module.css'

type Props = {
  issues: GanttIssue[]
  filter: ViewFilter
  today: string
  projectNames: Record<number, string>
  /** 表示期間内の日本の祝日。取得前や取得に失敗したときは空配列。 */
  holidays: readonly Holiday[]
  /**
   * 課題を取得中かどうか。
   *
   * 取得中は呼び出し側が覆いをかける。その裏でスクロールバーだけが
   * 残っていると操作できそうに見えるため、スクロールを止めて隠す。
   */
  loading: boolean
  /** スクロールしたときに縦方向の位置とスクロールできる量を渡す。絞り込み欄の出し入れに使う。 */
  onScrollPosition?: (position: ScrollPosition) => void
  /**
   * 絞り込んでいるリリースの期限日（`next` は解決済み）。空なら絞り込んでいない。
   *
   * 絞り込んでいるときは、表示期間の外の課題も行に出し、見出しに進み具合を出す。
   */
  releaseDates?: readonly string[]
  /** リリースの期限日から、そこに含まれるマイルストーンの表記を引く表。 */
  releaseMilestones?: Readonly<Record<string, string>>
  /** 目盛りに印を付けるリリース。選択中のプロジェクトにあるものすべて。 */
  releaseMarks?: readonly ReleaseMark[]
  /** マイルストーンの一覧を取得できなかったか。「次回」が何にも当たらない原因の出し分けに使う。 */
  releasesFailed?: boolean
  /** 描いたときに、今日の少し手前まで横にスクロールしておくか。範囲が今日を含まなければ何もしない。 */
  scrollToToday?: boolean
}

/** 行の高さ（px）。CSS 側の値と合わせること。 */
const ROW_HEIGHT = 28

const NO_DATES: readonly string[] = []
const NO_MILESTONES: Readonly<Record<string, string>> = {}
const NO_MARKS: readonly ReleaseMark[] = []

export function GanttChart({
  issues,
  filter,
  today,
  projectNames,
  holidays,
  loading,
  onScrollPosition,
  releaseDates = NO_DATES,
  releaseMilestones = NO_MILESTONES,
  releaseMarks = NO_MARKS,
  releasesFailed = false,
  scrollToToday = false
}: Props) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  // 子課題を閉じた行。キーは `IssueBranch` の `rowKey`。最初はすべて開いておく。
  const [collapsedBranches, setCollapsedBranches] = useState<Set<string>>(() => new Set())
  const [tooltip, setTooltip] = useState<TooltipState | null>(null)

  const scale = useMemo(() => buildScale(filter.from, filter.to, filter.zoom), [filter.from, filter.to, filter.zoom])
  const releaseMode = releaseDates.length > 0

  // リリースで絞り込んでいるときは、表示期間に関係なくリリースの課題をすべて行に出す。
  // 期間で落とすと、見出しの件数に数えた課題が行には無いことになる。
  const dated = useMemo(
    () =>
      releaseMode
        ? issues.filter((issue) => issue.releaseDates.some((date) => releaseDates.includes(date)))
        : filterByRange(issues, filter.from, filter.to, today),
    [issues, filter.from, filter.to, today, releaseMode, releaseDates]
  )
  const groups = useMemo(
    () => groupIssues(dated, filter.groupBy, today, projectNames, releaseMode ? { releaseDates } : {}),
    [dated, filter.groupBy, today, projectNames, releaseMode, releaseDates]
  )
  const datedIds = useMemo(() => new Set(dated.map((issue) => issue.id)), [dated])
  // マイルストーンの期限日で描ける課題も、その期限日が表示期間の外ならチャートに
  // 出ない。どこにも出ずに消えないよう、チャートに出なかったものは一覧へ回す。
  // 行に出た課題の子孫は、その課題の下にバーの無い行として出るので回さない。
  // リリースで絞り込んでいるときは、取得した課題がすべて行に出ているので要らない。
  const undated = useMemo(() => {
    if (releaseMode) {
      return []
    }
    const byId = new Map(issues.map((issue) => [issue.id, issue]))
    return issues.filter((issue) => hasNoDate(issue) && !datedIds.has(issue.id) && !descendsFrom(issue, byId, datedIds))
  }, [issues, datedIds, releaseMode])
  // リリースで絞り込んでいるときは、進み具合を数えるために完了した課題も取得している。
  // 行に出すかどうかは、ふだんと同じく「完了を含む」で決める。
  const showClosed = !releaseMode || filter.includeClosed
  // リリース日を含む目盛りに印を付け、どのマイルストーンかを説明に出す。チャートの上に線を
  // 引くとバーと重なって見づらいため、印は目盛りにだけ付ける。
  const releaseTitles = useMemo(
    () => releaseTickTitles(scale, filter.zoom, releaseMarks),
    [scale, filter.zoom, releaseMarks]
  )
  // 子課題は表示期間で絞る前の、取得済みの全課題から引く。完了した課題を行に
  // 出さないときは、子課題からも除く。
  const childIndex = useMemo(
    () => buildChildIndex(showClosed ? issues : issues.filter((issue) => !issue.isClosed)),
    [issues, showClosed]
  )

  const majors = useMemo(() => monthTicks(scale), [scale])
  const minors = useMemo(() => minorTicks(scale, filter.zoom), [scale, filter.zoom])
  const weekends = useMemo(() => weekendBands(scale, filter.zoom), [scale, filter.zoom])
  const holidayBandList = useMemo(() => holidayBands(scale, filter.zoom, holidays), [scale, filter.zoom, holidays])
  const holidayByKey = useMemo(() => new Map(holidayBandList.map((band) => [band.key, band.label])), [holidayBandList])
  const todayColumn = useMemo(() => todayBand(scale, filter.zoom, today), [scale, filter.zoom, today])

  // 範囲の左端から描くと、長いマイルストーンでは今日が画面の外になる。今日の前の数日（日以外の
  // 目盛りでは前の 2 週）も見えるよう、少し手前で止める。課題名の列は左に重ねて固定しているため、
  // スクロール量はそのままタイムラインの左端の位置になる。開いた直後の 1 回だけ合わせ、その後の
  // 利用者のスクロールは動かさない。
  // layout effect は親より子が先に動くため、<dialog> の中では showModal() の前になり、描かれていない
  // 要素へのスクロールとして捨てられる。親の layout effect が済んだあとに動く passive effect で合わせる。
  const todayLeft = scrollToToday ? todayColumn?.left : undefined
  const scrolledToToday = useRef(false)
  useEffect(() => {
    const scroller = scrollerRef.current
    if (scrolledToToday.current || !scroller || todayLeft === undefined) {
      return
    }
    scrolledToToday.current = true
    const lead = filter.zoom === 'day' ? scale.pxPerDay * 3 : scale.pxPerDay * 14
    scroller.scrollLeft = Math.max(0, todayLeft - lead)
  }, [todayLeft, filter.zoom, scale.pxPerDay])

  const toggleGroup = (key: string) => setCollapsed((prev) => toggled(prev, key))
  const toggleChildren = (key: string) => setCollapsedBranches((prev) => toggled(prev, key))

  const showTooltip = (issue: GanttIssue, event: { clientX: number; clientY: number }) => {
    setTooltip({ issue, x: event.clientX, y: event.clientY, overdue: isOverdue(issue, today) })
  }

  const hideTooltip = () => setTooltip(null)

  if (dated.length === 0 && undated.length === 0) {
    return (
      <EmptyState
        releaseMode={releaseMode}
        releaseSelected={filter.releases.length > 0}
        releasesFailed={releasesFailed}
      />
    )
  }

  return (
    <>
      <div
        ref={scrollerRef}
        className={styles.scroller}
        data-testid="gantt-scroller"
        data-loading={loading}
        onScroll={
          onScrollPosition
            ? ({ currentTarget }) =>
                onScrollPosition({
                  scrollTop: currentTarget.scrollTop,
                  scrollRange: currentTarget.scrollHeight - currentTarget.clientHeight
                })
            : undefined
        }
        style={
          {
            '--timeline-width': `${scale.width}px`,
            // 日ズームでは 1 日ごと、それ以外は 1 週ごとに薄い罫線を引く。
            '--grid-step': `${filter.zoom === 'day' ? scale.pxPerDay : scale.pxPerDay * 7}px`
          } as React.CSSProperties
        }
      >
        <div className={styles.inner}>
          {/*
           * 今日の帯・土日・月境界はいずれも背景として扱う。固定表示の課題名カラム
           * （.rowHead）より奥のレイヤーに置くことで、横スクロールして今日の位置が
           * カラムに重なっても課題キーと件名を隠さない。
           */}
          <div className={styles.background} aria-hidden="true">
            {weekends.map((band) => (
              <div
                key={band.key}
                className={styles.weekend}
                data-testid="weekend-band"
                style={{ left: band.left, width: band.width }}
              />
            ))}
            {/* 祝日は土日より濃く塗るので、土日の帯より後に重ねる。 */}
            {holidayBandList.map((band) => (
              <div
                key={band.key}
                className={styles.holiday}
                data-testid="holiday-band"
                style={{ left: band.left, width: band.width }}
              />
            ))}
            {/* 今日が土日・祝日に当たることもあるため、いちばん後に重ねる。 */}
            {todayColumn ? (
              <div
                className={styles.today}
                data-testid="today-column"
                style={{ left: todayColumn.left, width: todayColumn.width }}
              />
            ) : null}
            {majors.map((tick) => (
              <div key={tick.key} className={styles.monthLine} style={{ left: tick.left }} />
            ))}
          </div>

          <div className={styles.header}>
            <div className={styles.headCell}>課題</div>
            <div className={styles.headTrack}>
              <div className={styles.ticksMajor}>
                {majors.map((tick) => (
                  <div key={tick.key} className={styles.tick} style={{ left: tick.left, width: tick.width }}>
                    {tick.label}
                  </div>
                ))}
              </div>
              <div className={styles.ticksMinor}>
                {minors.map((tick) => (
                  <div
                    key={tick.key}
                    className={styles.tick}
                    // 帯はヘッダーの下に隠れるため、目盛り側でも今日の列を示す。
                    data-today={tick.key === todayColumn?.key}
                    // 帯は装飾（aria-hidden）なので、祝日の名称はここで伝える。
                    data-holiday={holidayByKey.has(tick.key)}
                    data-release={releaseTitles.has(tick.key)}
                    title={tickTitle(holidayByKey.get(tick.key), releaseTitles.get(tick.key))}
                    style={{ left: tick.left, width: tick.width }}
                  >
                    {tick.label}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {groups.map((group) => (
            <GroupSection
              key={group.key}
              group={group}
              scale={scale}
              today={today}
              collapsed={collapsed}
              onToggle={toggleGroup}
              progressMilestones={releaseMode ? releaseMilestones : null}
              showClosed={showClosed}
              narrowed={filter.statusNames.length > 0 || filter.keyword.trim() !== ''}
              childIndex={childIndex}
              datedIds={datedIds}
              collapsedBranches={collapsedBranches}
              onToggleChildren={toggleChildren}
              onShowTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />
          ))}
        </div>
      </div>

      {filter.includeNoDate && undated.length > 0 ? (
        <NoDateSection issues={undated} projectNames={projectNames} />
      ) : null}

      {tooltip ? <IssueTooltip state={tooltip} /> : null}
    </>
  )
}

/** 目盛りの説明。祝日とリリースが重なった日は、両方を出す。 */
function tickTitle(holiday: string | undefined, release: string | undefined): string | undefined {
  if (holiday && release) {
    return `${holiday}\n${release}`
  }
  return holiday ?? release
}

/** 集合に `key` が無ければ足し、あれば除いた新しい集合を返す。 */
function toggled(set: Set<string>, key: string): Set<string> {
  const next = new Set(set)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return next
}

type RowProps = {
  scale: TimelineScale
  today: string
  /** 親課題 ID から子課題を引く表。 */
  childIndex: Map<number, GanttIssue[]>
  /** 子課題を閉じた行の `rowKey`。 */
  collapsedBranches: Set<string>
  onToggleChildren: (rowKey: string) => void
  onShowTooltip: (issue: GanttIssue, event: { clientX: number; clientY: number }) => void
  onHideTooltip: () => void
}

/** 行が 1 つも無いときの案内。何で絞っているかによって、見直すべき条件が違う。 */
function EmptyState({
  releaseMode,
  releaseSelected,
  releasesFailed
}: {
  releaseMode: boolean
  releaseSelected: boolean
  releasesFailed: boolean
}) {
  if (releaseMode) {
    return (
      <div className={styles.empty}>
        <p>選んだマイルストーンに課題がありません。</p>
        <p className={styles.emptyHint}>担当者・ステータス・キーワードの条件を見直してください。</p>
      </div>
    )
  }
  // リリースを選んでいるのに当たる期限日が無い。ふだんの案内（期間や日付未設定）は当てはまらない。
  if (releaseSelected) {
    return (
      <div className={styles.empty}>
        <p>{releasesFailed ? RELEASE_UNKNOWN_MESSAGE : RELEASE_MISSING_MESSAGE}</p>
        <p className={styles.emptyHint}>{releasesFailed ? RELEASE_UNKNOWN_HINT : RELEASE_MISSING_HINT}</p>
      </div>
    )
  }
  return (
    <div className={styles.empty}>
      <p>表示できる課題がありません。</p>
      <p className={styles.emptyHint}>
        プロジェクトの選択、表示期間、ステータスの条件を見直してください。日付が設定されていない課題は
        「日付未設定を含む」を有効にすると一覧に表示されます。
      </p>
    </div>
  )
}

/**
 * グループ 1 つぶんの見出しと、その配下。
 *
 * 大項目・中項目・小項目は同じ形なので、自分自身を呼んで下の段を描く。
 * 課題の行が出るのは最下段（`children` が空の段）だけになる。
 */
function GroupSection({
  group,
  collapsed,
  onToggle,
  progressMilestones,
  showClosed,
  narrowed,
  datedIds,
  ...rowProps
}: RowProps & {
  group: GanttGroup
  collapsed: Set<string>
  onToggle: (key: string) => void
  /**
   * リリースで絞り込んでいるときだけ渡す、期限日からマイルストーンの表記を引く表。
   * 渡されたら見出しに件数の代わりに進み具合を出す。
   */
  progressMilestones: Readonly<Record<string, string>> | null
  /** 完了した課題の行を出すかどうか。見出しの数には常に含める。 */
  showClosed: boolean
  /** ステータスかキーワードで絞っているか。見出しに完了数を出さない。 */
  narrowed: boolean
  /** いずれかのグループに行として入った課題の ID。 */
  datedIds: ReadonlySet<number>
}) {
  const isCollapsed = collapsed.has(group.key)
  const issues = showClosed ? group.issues : group.issues.filter((issue) => !issue.isClosed)
  // 親がこのグループの行にいる子課題は、親の下にだけ出す。
  const nested = nestedIssueIds(issues)
  // 親の下に置くのは、親がこのグループの行にいる子課題と、どのグループの行にもいない子課題
  // （表示期間の外や日付の無いもの）。別のグループにいる子課題は、そのグループの行に残す。
  const placeUnder = (child: GanttIssue) => nested.has(child.id) || !datedIds.has(child.id)
  return (
    <div>
      <div className={styles.groupRow} data-depth={group.depth}>
        <div className={styles.rowHead}>
          <button
            type="button"
            className={styles.groupToggle}
            // 段の深さぶん字下げする。段数は 3 までなので、行頭が
            // 名前を出せないほど押し出されることはない。
            style={{ '--group-depth': group.depth } as React.CSSProperties}
            onClick={() => onToggle(group.key)}
            aria-expanded={!isCollapsed}
          >
            <span aria-hidden="true">{isCollapsed ? '▶' : '▼'}</span>
            {group.groupBy === 'assignee' ? (
              <AssigneeAvatar assigneeId={group.assigneeId} assigneeName={group.label} size="md" />
            ) : null}
            <span className={styles.groupName}>{group.label}</span>
            {progressMilestones ? null : (
              <>
                <span className={styles.groupCount}>{group.issueCount}件</span>
                {group.overdueCount > 0 ? (
                  <span className={styles.overdueBadge}>{group.overdueCount}件遅延</span>
                ) : null}
              </>
            )}
          </button>
        </div>
        <div className={styles.rowTrack}>
          {progressMilestones ? (
            <GroupProgress
              group={group}
              today={rowProps.today}
              milestones={group.releaseDate ? progressMilestones[group.releaseDate] : undefined}
              narrowed={narrowed}
            />
          ) : null}
        </div>
      </div>

      {isCollapsed ? null : (
        <>
          {group.children.map((child) => (
            <GroupSection
              key={child.key}
              group={child}
              collapsed={collapsed}
              onToggle={onToggle}
              progressMilestones={progressMilestones}
              showClosed={showClosed}
              narrowed={narrowed}
              datedIds={datedIds}
              {...rowProps}
            />
          ))}
          {issues
            .filter((issue) => !nested.has(issue.id))
            .map((issue) => (
              <IssueBranch
                key={issue.id}
                issue={issue}
                depth={group.depth + 1}
                rowKey={`${group.key}#${issue.id}`}
                ancestors={[]}
                placeUnder={placeUnder}
                {...rowProps}
              />
            ))}
        </>
      )}
    </div>
  )
}

/**
 * リリースで絞り込んでいるときの見出しの数字。
 *
 * 行ヘッダーの幅には収まらないため、タイムライン側に置く。左の固定カラムの
 * すぐ右に貼り付けて、横にスクロールしても読めるようにする。
 * リリース日の段には残り日数と進捗を、それ以外の段には担当者ごとの量を比べる数字を出す。
 */
function GroupProgress({
  group,
  today,
  milestones,
  narrowed
}: {
  group: GanttGroup
  today: string
  milestones?: string
  /**
   * ステータスかキーワードで絞っているか。絞っていると完了した課題を取得しないことがあり、
   * 「完了 / 全」と進み具合が実際より低く出るため、その間は出さない。
   */
  narrowed: boolean
}) {
  const { progress, releaseDate } = group
  const percent = progress.total > 0 ? Math.round((progress.closed / progress.total) * 100) : 0
  // 完了していない課題だけの合計。リリース全体の見積もりと読まれないよう「残り」と付ける。
  const hours = `残り予定 ${formatHours(progress.estimatedHours)}${progress.missingEstimates > 0 ? `（未入力 ${progress.missingEstimates}）` : ''}`
  const showCompletion = !narrowed
  return (
    <div className={styles.groupProgress} data-testid="group-progress">
      {releaseDate ? (
        <>
          {/* 期限を過ぎても、残りが無ければ遅れではないので赤くしない。 */}
          <span className={styles.daysLeft} data-past={releaseDate < today && progress.remaining > 0}>
            {formatDaysLeft(today, releaseDate)}
          </span>
          {showCompletion ? (
            <>
              {/* 数字は隣の「完了 / 全」で読めるため、棒は飾りとして読み上げから外す。 */}
              <span className={styles.progressBar} aria-hidden="true">
                <span className={styles.progressFill} style={{ width: `${percent}%` }} />
              </span>
              <span>
                完了 {progress.closed} / 全 {progress.total}
              </span>
            </>
          ) : null}
        </>
      ) : null}
      <span>
        残り <strong>{progress.remaining}</strong>
      </span>
      {progress.awaitingReview > 0 ? (
        <span className={styles.reviewBadge}>レビュー待ち {progress.awaitingReview}</span>
      ) : null}
      {progress.overdue > 0 ? <span className={styles.overdueBadge}>遅延 {progress.overdue}</span> : null}
      <span className={styles.groupCount}>{hours}</span>
      {releaseDate || !showCompletion ? null : <span className={styles.groupCount}>完了 {progress.closed}</span>}
      {showCompletion ? null : (
        <span className={styles.groupCount}>ステータス・キーワードで絞り込み中のため、完了数は出しません</span>
      )}
      {milestones ? <span className={styles.groupCount}>{milestones}</span> : null}
    </div>
  )
}

/**
 * 課題の行と、開いていればその子課題・孫課題の行。
 *
 * 親子の関係を並びで追えるよう、子課題は親の直下に字下げして出す。
 */
function IssueBranch({
  issue,
  depth,
  rowKey,
  ancestors,
  placeUnder,
  ...rowProps
}: RowProps & {
  issue: GanttIssue
  depth: number
  /**
   * 開閉状態を覚えるキー。グループのキーに親からの課題 ID の道筋を連ねる。
   * 同じ課題が別のグループや別の親の下に現れても、それぞれ別に開閉できる。
   */
  rowKey: string
  /** 祖先の課題 ID。親子が輪になった壊れたデータで無限に開かないようにする。 */
  ancestors: number[]
  /** この子課題を親の下に置くか。別のグループの行にいる子課題は置かない。 */
  placeUnder: (child: GanttIssue) => boolean
}) {
  // 開閉に使う 3 つはここで使い切り、残りは行の描画へそのまま渡す。
  const { childIndex, collapsedBranches, onToggleChildren, ...rowDisplayProps } = rowProps
  const lineage = [...ancestors, issue.id]
  const children = (childIndex.get(issue.id) ?? []).filter((child) => !lineage.includes(child.id) && placeUnder(child))
  const isExpanded = children.length > 0 && !collapsedBranches.has(rowKey)
  return (
    <>
      <IssueRow
        issue={issue}
        depth={depth}
        childCount={children.length}
        isExpanded={isExpanded}
        onToggleChildren={() => onToggleChildren(rowKey)}
        isChild={ancestors.length > 0}
        {...rowDisplayProps}
      />
      {isExpanded
        ? children.map((child) => (
            <IssueBranch
              key={child.id}
              issue={child}
              depth={depth + 1}
              rowKey={`${rowKey}>${child.id}`}
              ancestors={lineage}
              placeUnder={placeUnder}
              {...rowProps}
            />
          ))
        : null}
    </>
  )
}

/**
 * 課題 1 件ぶんの行。左に課題名、右にバーを置く。
 *
 * 子課題は表示期間で絞る前の課題から引くため、日付が無いものや表示期間の外に
 * あるものも来る。そのときはバーの無い行にする。期間の端へ寄せて描くと、
 * そこが期日であるかのように見えてしまう。
 */
function IssueRow({
  issue,
  depth,
  childCount,
  isExpanded,
  onToggleChildren,
  scale,
  today,
  onShowTooltip,
  onHideTooltip,
  isChild
}: Pick<RowProps, 'scale' | 'today' | 'onShowTooltip' | 'onHideTooltip'> & {
  issue: GanttIssue
  depth: number
  /** 開閉の対象になる子課題の数。0 なら開閉ボタンを出さない。 */
  childCount: number
  isExpanded: boolean
  onToggleChildren: () => void
  /** 親の直下に出した子課題・孫課題の行かどうか。字下げだけでなく印でも見分けられるようにする。 */
  isChild: boolean
}) {
  const resolved = resolveBar(issue, today)
  const bar = resolved && overlaps(resolved.start, resolved.end, scale.from, scale.to) ? resolved : null
  // Backlog のガントチャートと同じく、バーの色はステータスで決める。
  const background = statusColor(issue)
  // 行ヘッダーのステータスバッジは文字を内側に抱えるため、色に応じて読める文字色を選ぶ。
  const foreground = readableTextColor(background)
  const label = `${issue.issueKey} ${issue.summary}`

  return (
    <div
      className={styles.row}
      data-child={isChild}
      style={{ contentVisibility: 'auto', containIntrinsicSize: `${ROW_HEIGHT}px` }}
    >
      <div className={styles.rowHead} style={{ '--group-depth': depth } as React.CSSProperties}>
        {/*
         * 子課題が無い行にも同じ幅の空きを置き、課題キーの位置を縦に揃える。
         * ボタンは課題へのリンク（`<a>`）の外に置き、対話要素を入れ子にしない。
         */}
        {childCount > 0 ? (
          <button
            type="button"
            className={styles.childToggle}
            aria-expanded={isExpanded}
            aria-label={`${issue.issueKey} の子課題 ${childCount}件`}
            // 絞り込みで外れた子課題は数えないため、Backlog 上の子課題数とは限らない。
            title={`取得済みの子課題 ${childCount}件`}
            onClick={onToggleChildren}
          >
            <span aria-hidden="true">{isExpanded ? '▼' : '▶'}</span>
          </button>
        ) : (
          <span className={styles.childToggle} aria-hidden="true" />
        )}
        <AssigneeAvatar assigneeId={issue.assigneeId} assigneeName={issue.assigneeName} />
        <a className={styles.issueLink} href={issue.url} target="_blank" rel="noreferrer" title={label}>
          <span className={styles.issueKey}>{issue.issueKey}</span>
          {/*
           * ステータスの色はプロジェクトごとに違うため、色だけではレビュー待ちを見分けにくい。
           * 名前で判定して、件名の前に印を付ける。
           */}
          {isAwaitingReview(issue) ? <span className={styles.reviewTag}>レビュー</span> : null}
          <span className={styles.issueSummary}>{issue.summary}</span>
          {/*
           * バーと同じ色を使う。左カラムとタイムラインのどちらを見ても
           * 同じ色でステータスを追えるようにするため。
           *
           * `title` はこの span にも付ける。バッジは幅を切り詰めて `…` で省略するため、
           * 無いと親の `<a>` の `title`（課題キーと件名）が出てしまい、
           * 省略されたステータス名を読む手段が無くなる。
           */}
          <span
            className={styles.issueStatus}
            data-testid="issue-status"
            title={issue.statusName}
            style={{ backgroundColor: background, color: foreground }}
          >
            {issue.statusName}
          </span>
        </a>
      </div>
      <div className={styles.rowTrack}>
        {bar ? (
          <IssueBarCell
            issue={issue}
            bar={bar}
            label={label}
            background={background}
            overdue={isOverdue(issue, today)}
            scale={scale}
            onShowTooltip={onShowTooltip}
            onHideTooltip={onHideTooltip}
          />
        ) : null}
      </div>
    </div>
  )
}

/** タイムライン上のバーと、そこから右へ突き抜ける件名。 */
function IssueBarCell({
  issue,
  bar,
  label,
  background,
  overdue,
  scale,
  onShowTooltip,
  onHideTooltip
}: Pick<RowProps, 'scale' | 'onShowTooltip' | 'onHideTooltip'> & {
  issue: GanttIssue
  bar: IssueBar
  /** 課題キーと件名。読み上げ用の名前に使う。 */
  label: string
  background: string
  overdue: boolean
}) {
  const geometry = barGeometry(bar, scale)
  // ツールチップと同じ表記にする。
  const period = formatPeriod(issue)

  return (
    <>
      <a
        className={styles.bar}
        data-testid="gantt-bar"
        data-kind={bar.kind}
        data-overdue={overdue}
        data-closed={issue.isClosed}
        data-clip-start={geometry.clippedStart}
        data-clip-end={geometry.clippedEnd}
        style={{
          left: geometry.left,
          width: geometry.width,
          backgroundColor: background
        }}
        href={issue.url}
        target="_blank"
        rel="noreferrer"
        aria-label={`${label}（${period}、${issue.statusName}）`}
        onMouseEnter={(event) => onShowTooltip(issue, event)}
        // mousemove ごとに setTooltip すると、毎秒数十回チャート全体が
        // 再レンダリングされる（行数ぶんの再計算と差分検出が走る）。
        // 位置決めは onMouseEnter の 1 回で足りる。
        onMouseLeave={onHideTooltip}
        onFocus={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          onShowTooltip(issue, { clientX: rect.left, clientY: rect.bottom })
        }}
        onBlur={onHideTooltip}
      />
      {/*
       * 件名はバーの中ではなく、バーと同じ左端から始まる独立した層に描く。
       * バーの幅で切らないので、バーが短くても件名は右へ突き抜けて全文が読める。
       * バーより後に置いて、重なる部分では件名が上に来るようにする。
       *
       * 行ヘッダーにも同じ件名があり、バーには課題キーと期間を含む `aria-label` が
       * 付いている。読み上げが 3 度重なるため、支援技術からは隠す。
       */}
      <span
        className={styles.barLabel}
        data-testid="gantt-bar-label"
        aria-hidden="true"
        style={{ left: geometry.left }}
      >
        {issue.summary}
      </span>
    </>
  )
}

function NoDateSection({ issues, projectNames }: { issues: GanttIssue[]; projectNames: Record<number, string> }) {
  const [open, setOpen] = useState(false)
  return (
    <section className={styles.noDate}>
      <button type="button" className={styles.noDateToggle} onClick={() => setOpen((value) => !value)}>
        <span aria-hidden="true">{open ? '▼' : '▶'}</span>
        日付未設定の課題 {issues.length}件
      </button>
      {open ? (
        <ul className={styles.noDateList}>
          {issues.map((issue) => (
            <li key={issue.id}>
              <AssigneeAvatar assigneeId={issue.assigneeId} assigneeName={issue.assigneeName} />
              <a href={issue.url} target="_blank" rel="noreferrer">
                <span className={styles.issueKey}>{issue.issueKey}</span> {issue.summary}
              </a>
              <span className={styles.noDateMeta}>
                {projectNames[issue.projectId] ?? issue.projectKey} / {issue.assigneeName ?? '未割り当て'} /{' '}
                {issue.statusName}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
