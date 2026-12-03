import { useMemo, useState } from 'react'

import { overlaps } from '../../shared/date'
import {
  barGeometry,
  buildChildIndex,
  buildScale,
  filterByRange,
  formatPeriod,
  groupIssues,
  holidayBands,
  hasNoDate,
  isOverdue,
  minorTicks,
  monthTicks,
  readableTextColor,
  resolveBar,
  statusColor,
  todayBand,
  weekendBands
} from '../../shared/gantt'
import type { GanttGroup, IssueBar, TimelineScale } from '../../shared/gantt'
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
}

/** 行の高さ（px）。CSS 側の値と合わせること。 */
const ROW_HEIGHT = 28

export function GanttChart({ issues, filter, today, projectNames, holidays, loading, onScrollPosition }: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  // 子課題を開いている行。キーは `IssueBranch` の `rowKey`。
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [tooltip, setTooltip] = useState<TooltipState | null>(null)

  const scale = useMemo(() => buildScale(filter.from, filter.to, filter.zoom), [filter.from, filter.to, filter.zoom])

  const dated = useMemo(
    () => filterByRange(issues, filter.from, filter.to, today),
    [issues, filter.from, filter.to, today]
  )
  const groups = useMemo(
    () => groupIssues(dated, filter.groupBy, today, projectNames),
    [dated, filter.groupBy, today, projectNames]
  )
  // マイルストーンの期限日で描ける課題も、その期限日が表示期間の外ならチャートに
  // 出ない。どこにも出ずに消えないよう、チャートに出なかったものは一覧へ回す。
  const undated = useMemo(() => {
    const shown = new Set(dated.map((issue) => issue.id))
    return issues.filter((issue) => hasNoDate(issue) && !shown.has(issue.id))
  }, [issues, dated])
  // 子課題は表示期間で絞る前の、取得済みの全課題から引く。
  const childIndex = useMemo(() => buildChildIndex(issues), [issues])

  const majors = useMemo(() => monthTicks(scale), [scale])
  const minors = useMemo(() => minorTicks(scale, filter.zoom), [scale, filter.zoom])
  const weekends = useMemo(() => weekendBands(scale, filter.zoom), [scale, filter.zoom])
  const holidayBandList = useMemo(() => holidayBands(scale, filter.zoom, holidays), [scale, filter.zoom, holidays])
  const holidayByKey = useMemo(() => new Map(holidayBandList.map((band) => [band.key, band.label])), [holidayBandList])
  const todayColumn = useMemo(() => todayBand(scale, filter.zoom, today), [scale, filter.zoom, today])

  const toggleGroup = (key: string) => setCollapsed((prev) => toggled(prev, key))
  const toggleChildren = (key: string) => setExpanded((prev) => toggled(prev, key))

  const showTooltip = (issue: GanttIssue, event: { clientX: number; clientY: number }) => {
    setTooltip({ issue, x: event.clientX, y: event.clientY, overdue: isOverdue(issue, today) })
  }

  const hideTooltip = () => setTooltip(null)

  if (dated.length === 0 && undated.length === 0) {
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

  return (
    <>
      <div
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
                    title={holidayByKey.get(tick.key)}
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
              childIndex={childIndex}
              expanded={expanded}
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
  /** 子課題を開いている行の `rowKey`。 */
  expanded: Set<string>
  onToggleChildren: (rowKey: string) => void
  onShowTooltip: (issue: GanttIssue, event: { clientX: number; clientY: number }) => void
  onHideTooltip: () => void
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
  ...rowProps
}: RowProps & {
  group: GanttGroup
  collapsed: Set<string>
  onToggle: (key: string) => void
}) {
  const isCollapsed = collapsed.has(group.key)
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
            <span className={styles.groupCount}>{group.issueCount}件</span>
            {group.overdueCount > 0 ? <span className={styles.overdueBadge}>{group.overdueCount}件遅延</span> : null}
          </button>
        </div>
        <div className={styles.rowTrack} />
      </div>

      {isCollapsed ? null : (
        <>
          {group.children.map((child) => (
            <GroupSection key={child.key} group={child} collapsed={collapsed} onToggle={onToggle} {...rowProps} />
          ))}
          {group.issues.map((issue) => (
            <IssueBranch
              key={issue.id}
              issue={issue}
              depth={group.depth + 1}
              rowKey={`${group.key}#${issue.id}`}
              ancestors={[]}
              {...rowProps}
            />
          ))}
        </>
      )}
    </div>
  )
}

/**
 * 課題の行と、開いていればその子課題・孫課題の行。
 *
 * 子課題は通常の一覧にも出ているが、親の直下にも重ねて出す。親子の関係を
 * 並びで追えるようにするためで、件数や遅延の数には足さない。
 */
function IssueBranch({
  issue,
  depth,
  rowKey,
  ancestors,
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
}) {
  // 開閉に使う 3 つはここで使い切り、残りは行の描画へそのまま渡す。
  const { childIndex, expanded, onToggleChildren, ...rowDisplayProps } = rowProps
  const lineage = [...ancestors, issue.id]
  const children = (childIndex.get(issue.id) ?? []).filter((child) => !lineage.includes(child.id))
  const isExpanded = children.length > 0 && expanded.has(rowKey)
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
  /** 親の直下に重ねて出した子課題・孫課題の行かどうか。通常の行と見分けられるようにする。 */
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
