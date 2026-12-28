/**
 * ガントチャートの描画ロジック（純粋関数）。
 *
 * DOM に依存しないため、そのままユニットテストできる。
 */

import {
  addDays,
  addMonths,
  clampDate,
  diffDays,
  endOfMonth,
  formatMonthLabel,
  formatShort,
  isWeekend,
  overlaps,
  startOfMonth,
  startOfWeek,
  toTime
} from './date'
import { MAX_RANGE_DAYS } from './filter'
import { formatReleaseDate, isReviewStatus } from './release'
import type { GanttIssue, GroupBy, Holiday, Zoom } from './types'

/**
 * バーの種類。
 * - `range`: 開始日と期限日の両方がある通常のバー
 * - `due-marker`: 期限日のみ。1 日分のマーカーとして描画する
 * - `open-ended`: 開始日のみ。開始日から今日までを終端不明のバーとして描画する
 * - `milestone-marker`: 課題に日付が無く、マイルストーンの期限日だけがある。1 日分のマーカーとして描画する
 */
export type BarKind = 'range' | 'due-marker' | 'open-ended' | 'milestone-marker'

export type IssueBar = {
  kind: BarKind
  start: string
  end: string
}

/**
 * 課題の期限として扱う日。
 *
 * 課題自身の期限日を優先する。開始日も期限日も無い課題に限り、マイルストーンの
 * 期限日で代える。開始日だけの課題は「始めたが終わりが決まっていない」ものとして
 * 描くため、マイルストーンの期限日では代えない。
 */
export function effectiveDueDate(issue: GanttIssue): string | null {
  if (issue.dueDate) {
    return issue.dueDate
  }
  return issue.startDate ? null : (issue.releaseDates[0] ?? null)
}

/**
 * 課題からバーの期間を決める。表示に使える日付が無い課題は null を返す。
 */
export function resolveBar(issue: GanttIssue, today: string): IssueBar | null {
  const { startDate, dueDate } = issue

  if (startDate && dueDate) {
    // 開始日が期限日より後という不整合データもありうるので順序を正す。
    const [start, end] = toTime(startDate) <= toTime(dueDate) ? [startDate, dueDate] : [dueDate, startDate]
    return { kind: 'range', start, end }
  }
  if (startDate) {
    const end = toTime(today) > toTime(startDate) ? today : startDate
    return { kind: 'open-ended', start: startDate, end }
  }
  const due = effectiveDueDate(issue)
  if (due) {
    return { kind: dueDate ? 'due-marker' : 'milestone-marker', start: due, end: due }
  }
  return null
}

/**
 * 期間として見せる文字列。ツールチップとバーの読み上げで同じ表記にする。
 *
 * 開始日だけの課題のバーは今日までを描くが、それは終わりが決まっていないことの
 * 見せ方であって期限ではない。文字では「期限未設定」と伝える。
 */
export function formatPeriod(issue: GanttIssue): string {
  const { startDate, dueDate } = issue
  if (startDate && dueDate) {
    const [start, end] = toTime(startDate) <= toTime(dueDate) ? [startDate, dueDate] : [dueDate, startDate]
    return `${formatShort(start)} 〜 ${formatShort(end)}`
  }
  if (startDate) {
    return `${formatShort(startDate)} 〜 (期限未設定)`
  }
  const due = effectiveDueDate(issue)
  if (due) {
    return dueDate ? `期限 ${formatShort(due)}` : `マイルストーン期限 ${formatShort(due)}`
  }
  return '日付未設定'
}

/** 期限超過かつ未完了なら true。期限はマイルストーンで代えたものを含む。 */
export function isOverdue(issue: GanttIssue, today: string): boolean {
  const due = effectiveDueDate(issue)
  if (issue.isClosed || !due) {
    return false
  }
  return toTime(due) < toTime(today)
}

/**
 * 課題自身に開始日も期限日も無いなら true。
 *
 * マイルストーンの期限日で描ける課題も含む。そうした課題でも期限日が表示期間の
 * 外ならチャートには出ないため、「日付未設定」の一覧から外すかどうかは
 * 呼び出し側がチャートに出したかどうかで決める。
 */
export function hasNoDate(issue: GanttIssue): boolean {
  return !issue.startDate && !issue.dueDate
}

/** 課題の集まりの進み具合。 */
export type ProgressStats = {
  total: number
  closed: number
  /** 完了していない課題の数。 */
  remaining: number
  /** 完了していない、レビュー待ちの課題の数。 */
  awaitingReview: number
  /** 完了していない、期限を過ぎた課題の数。 */
  overdue: number
  /** 完了していない課題の予定時間の合計。 */
  estimatedHours: number
  /** 完了していない課題のうち、予定時間が入っていないものの数。 */
  missingEstimates: number
}

function emptyProgress(): ProgressStats {
  return { total: 0, closed: 0, remaining: 0, awaitingReview: 0, overdue: 0, estimatedHours: 0, missingEstimates: 0 }
}

/** 課題 1 件を数え足す。重複の除外は呼び出し側で行う。 */
function countProgress(stats: ProgressStats, issue: GanttIssue, today: string): void {
  stats.total += 1
  if (issue.isClosed) {
    stats.closed += 1
    return
  }
  stats.remaining += 1
  if (isReviewStatus(issue.statusName)) {
    stats.awaitingReview += 1
  }
  if (isOverdue(issue, today)) {
    stats.overdue += 1
  }
  if (issue.estimatedHours === null) {
    stats.missingEstimates += 1
  } else {
    stats.estimatedHours += issue.estimatedHours
  }
}

/** 課題の集まりを数える。同じ課題が何度含まれていても 1 件と数える。 */
export function summarizeProgress(issues: readonly GanttIssue[], today: string): ProgressStats {
  const stats = emptyProgress()
  const seen = new Set<number>()
  for (const issue of issues) {
    if (!seen.has(issue.id)) {
      seen.add(issue.id)
      countProgress(stats, issue, today)
    }
  }
  return stats
}

/** 担当者の無い課題の呼び名。 */
export const UNASSIGNED_LABEL = '未割り当て'

/** 担当者ごとに分ける。担当者の無い課題は null にまとめる。 */
export function groupByAssignee(issues: readonly GanttIssue[]): Map<number | null, GanttIssue[]> {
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

/**
 * 親課題 ID から、その子課題が属するリリースの期限日を引く表。
 *
 * 親課題と子課題が同じリリースに入っていると、作業の実体は子課題にあるのに両方を数えて、
 * 残りの件数と予定時間が膨らむ。同じリリースに子課題がある親課題を進み具合から外すために使う。
 */
function childReleaseIndex(issues: readonly GanttIssue[]): Map<number, Set<string>> {
  const index = new Map<number, Set<string>>()
  for (const issue of issues) {
    if (issue.parentIssueId === null || issue.parentIssueId === issue.id) {
      continue
    }
    const dates = index.get(issue.parentIssueId) ?? new Set<string>()
    for (const date of issue.releaseDates) {
      dates.add(date)
    }
    index.set(issue.parentIssueId, dates)
  }
  return index
}

/**
 * リリースの進み具合に数える課題。そのリリースに属する課題のうち、同じリリースに
 * 子課題がある親課題を除いたもの。
 */
export function issuesToCount(issues: readonly GanttIssue[], releaseDate: string): GanttIssue[] {
  return withoutParentsOfScoped(issues.filter((issue) => issue.releaseDates.includes(releaseDate)))
}

/**
 * 課題が占める日の範囲（両端を含む）。サマリーの期間に入るかを決めるために使う。
 *
 * ガントのバー（`resolveBar`）とは違い、開始日だけの課題を今日まで伸ばさない。伸ばすと、
 * 終わりの決まっていない課題がその週以降のすべての期間に入り続け、週の進み具合がぼやける。
 *
 * - 開始日と期限日がある: その間
 * - 片方だけ: その 1 日
 * - どちらも無い: マイルストーンの期限日の 1 日（無ければ null）
 */
export function issueSpan(issue: GanttIssue): { start: string; end: string } | null {
  const { startDate, dueDate } = issue
  if (startDate && dueDate) {
    return startDate <= dueDate ? { start: startDate, end: dueDate } : { start: dueDate, end: startDate }
  }
  const day = startDate ?? effectiveDueDate(issue)
  return day ? { start: day, end: day } : null
}

/**
 * 期間の進み具合に数える課題。`issueSpan` が期間に 1 日でもかかる課題のうち、
 * 同じ期間に子課題がある親課題を除いたもの。両端の日を含む。
 *
 * マイルストーンの有無は問わない。リリースの決まっていない課題も、日付で区切って数えるため。
 */
export function issuesInPeriod(issues: readonly GanttIssue[], from: string, to: string): GanttIssue[] {
  return withoutParentsOfScoped(
    issues.filter((issue) => {
      const span = issueSpan(issue)
      return span !== null && span.start <= to && span.end >= from
    })
  )
}

/** 同じ集まりの中に子課題がある親課題を除く。作業の実体は子課題にあり、両方を数えると膨らむ。 */
function withoutParentsOfScoped(scoped: readonly GanttIssue[]): GanttIssue[] {
  const parents = new Set<number>()
  for (const issue of scoped) {
    if (issue.parentIssueId !== null && issue.parentIssueId !== issue.id) {
      parents.add(issue.parentIssueId)
    }
  }
  return scoped.filter((issue) => !parents.has(issue.id))
}

/** 表示期間に重なる課題だけを残す。日付なし課題は常に除外する。 */
export function filterByRange(issues: GanttIssue[], from: string, to: string, today: string): GanttIssue[] {
  return issues.filter((issue) => {
    const bar = resolveBar(issue, today)
    if (!bar) {
      return false
    }
    return overlaps(bar.start, bar.end, from, to)
  })
}

// --- グルーピング ---

/**
 * グルーピングされた課題のひとかたまり。
 *
 * 大項目・中項目・小項目は同じ形で表し、下位の階層を `children` に持つ。
 * 課題が入るのは最下段だけで、上位の階層は件数だけを持つ。
 */
export type GanttGroup = {
  /**
   * 祖先のキーを連ねた識別子。
   *
   * 同じ名前のカテゴリが別々のプロジェクトにぶら下がることがあるため、
   * その階層だけでは一意にならない。折りたたみ状態はこのキーで覚える。
   */
  key: string
  label: string
  /** この階層の軸。見出しの見せ方を変えるために使う。 */
  groupBy: GroupBy
  /** 0 が大項目。 */
  depth: number
  /** 下位の階層。最下段では空。 */
  children: GanttGroup[]
  /** 最下段のときだけ入る。 */
  issues: GanttIssue[]
  /**
   * 配下の課題数。
   *
   * カテゴリとマイルストーンは 1 課題に複数付けられるため、下位の階層に
   * 同じ課題が何度も現れる。ここは実際の課題数を出したいので、重複は除く
   * （つまり子の件数の合計とは一致しないことがある）。
   */
  issueCount: number
  /** 配下の期限超過かつ未完了の課題数。`issueCount` と同じく重複を除く。 */
  overdueCount: number
  /**
   * 配下の課題の進み具合。`issueCount` と同じく重複を除く。
   *
   * リリースで絞り込んでいるときの見出しに使う。完了した課題も数えるため、
   * 完了した課題の行を出していなくても「完了 8 / 全 20」のように出せる。
   * 同じリリースに子課題がある親課題は数えない（`countsTowardProgress`）ため、
   * `issueCount` より少なくなることがある。
   */
  progress: ProgressStats
  /** 担当者別のときだけ入る。見出しにアイコンを出すために使う。 */
  assigneeId: number | null
  /** リリース日別のときだけ入る（yyyy-MM-dd）。見出しに残り日数やマイルストーン名を出すために使う。 */
  releaseDate: string | null
}

/** グルーピングの付帯条件。 */
export type GroupOptions = {
  /**
   * リリース日別の軸に出す期限日。
   *
   * リリースで絞り込んでいるとき、取得した課題には選んでいない期限日のマイルストーンも
   * 付いていることがある。そのまま束ねると、選んでいないリリースの見出しが一部の課題だけで
   * 出来て、件数がそのリリースの全体であるかのように見えてしまう。未指定なら絞らない。
   */
  releaseDates?: readonly string[]
}

/**
 * 値が設定されていない課題を集める先のキー。
 *
 * 同じ階層の他のキーは `u`・`p`・`n:` で始まるため衝突しない。
 */
const UNSET_KEY = '__unset__'

/**
 * 値が設定されていない課題を集めるグループの名前。
 *
 * プロジェクトは必ず 1 つ決まるため、この表には無い。
 */
const UNSET_LABELS: Record<'assignee' | 'milestone' | 'category' | 'release', string> = {
  assignee: UNASSIGNED_LABEL,
  milestone: 'マイルストーンなし',
  category: 'カテゴリなし',
  release: 'マイルストーン期限日なし'
}

/** ある軸から見た、課題の所属先 1 つぶん。 */
type GroupSlot = {
  /** 同じ階層の中で一意な断片。 */
  key: string
  label: string
  /** 並び順のキー。リリース日は表記（`12/9（水）`）ではなく日付の順に並べたいため、表記と分ける。 */
  sortKey: string
  assigneeId: number | null
  releaseDate: string | null
  /** 値が設定されていないことを表すグループかどうか。並び順で末尾へ送る。 */
  unset: boolean
}

function plainSlot(key: string, label: string, unset = false): GroupSlot {
  return { key, label, sortKey: label, assigneeId: null, releaseDate: null, unset }
}

/** リリース日別の軸での所属先。 */
function releaseSlots(issue: GanttIssue, options: GroupOptions): GroupSlot[] {
  const allowed = options.releaseDates
  const dates = allowed ? issue.releaseDates.filter((date) => allowed.includes(date)) : issue.releaseDates
  if (dates.length === 0) {
    return [plainSlot(UNSET_KEY, UNSET_LABELS.release, true)]
  }
  return dates.map((date) => ({
    key: `r:${date}`,
    label: `${formatReleaseDate(date)} マイルストーン`,
    sortKey: date,
    assigneeId: null,
    releaseDate: date,
    unset: false
  }))
}

/**
 * 1 つの軸について、課題が属するグループを返す。
 *
 * カテゴリ・マイルストーン・リリース日は 1 課題に複数付けられるため、複数返ることがある。
 * その場合、課題はそれぞれのグループに重複して現れる。
 */
function slotsOf(
  issue: GanttIssue,
  groupBy: GroupBy,
  projectNames: Record<number, string>,
  options: GroupOptions
): GroupSlot[] {
  if (groupBy === 'assignee') {
    const { assigneeId } = issue
    if (assigneeId === null) {
      return [plainSlot(UNSET_KEY, UNSET_LABELS.assignee, true)]
    }
    const label = issue.assigneeName ?? UNSET_LABELS.assignee
    return [{ key: `u${assigneeId}`, label, sortKey: label, assigneeId, releaseDate: null, unset: false }]
  }
  if (groupBy === 'project') {
    return [plainSlot(`p${issue.projectId}`, projectNames[issue.projectId] ?? issue.projectKey)]
  }
  if (groupBy === 'release') {
    return releaseSlots(issue, options)
  }

  const names = groupBy === 'milestone' ? issue.milestoneNames : issue.categoryNames
  if (names.length === 0) {
    return [plainSlot(UNSET_KEY, UNSET_LABELS[groupBy], true)]
  }
  return names.map((name) => plainSlot(`n:${name}`, name))
}

/** グループキーで段の区切りに使う文字。 */
const KEY_SEPARATOR = '/'

/**
 * グループキーの断片から区切り文字を退避する。
 *
 * 断片にはカテゴリ名やマイルストーン名が入り、利用者が自由に付けられるため
 * 区切りの `/` を含みうる。退避しないと、たとえば「マイルストーン `A/n:B` ×
 * カテゴリ `C`」と「マイルストーン `A` × カテゴリ `B/n:C`」が同じキーになり、
 * 別のグループが折りたたみ状態を共有してしまう。
 *
 * 逃がし方は `shared/filter.ts` の `encodeNameList` と同じで、`\` を `\\` に、
 * 区切り文字を `\/` に置き換える。キーは表示にも URL にも出ないため、
 * 元へ戻す必要は無い（一意であればよい）。
 */
function escapeKeyPart(part: string): string {
  return part
    .split('\\')
    .join(String.raw`\\`)
    .split(KEY_SEPARATOR)
    .join(String.raw`\/`)
}

/** 組み立て途中のグループ。 */
type Bucket = {
  group: GanttGroup
  sortKey: string
  unset: boolean
  children: Map<string, Bucket>
  /** 配下に現れた課題 ID。複数の下位グループに属する課題を二重に数えないために持つ。 */
  seen: Set<number>
}

/**
 * 課題の並び順。開始日 → 期限日 → 課題キーの順で安定ソートする。
 * 期限日はマイルストーンで代えたものを使い、バーの位置と並びを揃える。
 */
function compareIssues(a: GanttIssue, b: GanttIssue): number {
  const aDue = effectiveDueDate(a) ?? '9999-12-31'
  const bDue = effectiveDueDate(b) ?? '9999-12-31'
  const aKey = a.startDate ?? aDue
  const bKey = b.startDate ?? bDue
  if (aKey !== bKey) {
    return aKey < bKey ? -1 : 1
  }
  if (aDue !== bDue) {
    return aDue < bDue ? -1 : 1
  }
  return a.issueKey.localeCompare(b.issueKey)
}

/** グループの並び順。「未割り当て」のような値なしのグループは末尾に置く。 */
function compareBuckets(a: Bucket, b: Bucket): number {
  if (a.unset !== b.unset) {
    return a.unset ? 1 : -1
  }
  return a.sortKey.localeCompare(b.sortKey, 'ja')
}

/** 振り分けの間ずっと変わらない条件。 */
type InsertContext = {
  axes: GroupBy[]
  today: string
  projectNames: Record<number, string>
  options: GroupOptions
  /** `childReleaseIndex` の表。リリースで絞っていないときは空。 */
  childReleases: Map<number, Set<string>>
}

/**
 * 課題を見出しの進み具合に数えるか。同じリリースに子課題がある親課題は数えない。
 *
 * `scopeDate` は、上の段でリリース日別に分けていればその期限日。分けていなければ、
 * 課題が属する選んだリリースのどれかに子課題があれば数えない。
 */
function countsTowardProgress(issue: GanttIssue, scopeDate: string | null, context: InsertContext): boolean {
  const childDates = context.childReleases.get(issue.id)
  if (!childDates) {
    return true
  }
  if (scopeDate !== null) {
    return !childDates.has(scopeDate)
  }
  const selected = context.options.releaseDates ?? []
  return !issue.releaseDates.some((date) => selected.includes(date) && childDates.has(date))
}

/** グループの件数と進み具合に課題を 1 件数え足す。重複の除外は呼び出し側で行う。 */
function countInto(group: GanttGroup, issue: GanttIssue, scopeDate: string | null, context: InsertContext): void {
  group.issueCount += 1
  if (isOverdue(issue, context.today)) {
    group.overdueCount += 1
  }
  if (countsTowardProgress(issue, scopeDate, context)) {
    countProgress(group.progress, issue, context.today)
  }
}

/** 課題を 1 件、`depth` 段目以降のグループへ振り分ける。 */
function insert(
  level: Map<string, Bucket>,
  parentKey: string,
  issue: GanttIssue,
  depth: number,
  context: InsertContext,
  scopeDate: string | null
): void {
  const { axes } = context
  const groupBy = axes[depth]
  const isLeaf = depth === axes.length - 1

  for (const slot of slotsOf(issue, groupBy, context.projectNames, context.options)) {
    const key = `${parentKey}${KEY_SEPARATOR}${escapeKeyPart(slot.key)}`
    const slotScope = slot.releaseDate ?? scopeDate
    let bucket = level.get(key)
    if (!bucket) {
      bucket = {
        group: {
          key,
          label: slot.label,
          groupBy,
          depth,
          children: [],
          issues: [],
          issueCount: 0,
          overdueCount: 0,
          progress: emptyProgress(),
          assigneeId: slot.assigneeId,
          releaseDate: slot.releaseDate
        },
        sortKey: slot.sortKey,
        unset: slot.unset,
        children: new Map(),
        seen: new Set()
      }
      level.set(key, bucket)
    }

    // 同じ課題が別の経路で再びここへ来ることがある（カテゴリを 2 つ持つ課題が
    // どちらの枝からも同じプロジェクトへ集まる場合など）。件数も行も一度だけ。
    if (!bucket.seen.has(issue.id)) {
      bucket.seen.add(issue.id)
      countInto(bucket.group, issue, slotScope, context)
      if (isLeaf) {
        bucket.group.issues.push(issue)
      }
    }

    if (!isLeaf) {
      insert(bucket.children, key, issue, depth + 1, context, slotScope)
    }
  }
}

/** 組み立て途中の入れ物を、並べ替え済みの結果へ畳む。 */
function finalize(level: Map<string, Bucket>): GanttGroup[] {
  return [...level.values()].toSorted(compareBuckets).map((bucket) => {
    bucket.group.children = finalize(bucket.children)
    bucket.group.issues = bucket.group.issues.toSorted(compareIssues)
    return bucket.group
  })
}

/**
 * 課題を大項目から順にグルーピングし、木構造で返す。
 *
 * `groupBy` は大項目を先頭に並べた軸の列。`parseFilter`（`shared/filter.ts`）が
 * 1 つ以上・重複なし・上限段数以内に正してから渡すため、内容は検証しない。
 *
 * カテゴリ・マイルストーン・リリース日の軸では、複数の値を持つ課題はそれぞれのグループに
 * 重複して現れる（Backlog の仕様上ありうるため）。
 */
export function groupIssues(
  issues: GanttIssue[],
  groupBy: GroupBy[],
  today: string,
  projectNames: Record<number, string> = {},
  options: GroupOptions = {}
): GanttGroup[] {
  // 軸が空だと `insert` の再帰に終わりが無く、スタックを使い切って画面が
  // 真っ白になる。呼び出し側が 1 つ以上を保証する取り決めだが、ここで
  // 空を返しておけば取り決めが破れても落ちるところまではいかない。
  if (groupBy.length === 0) {
    return []
  }
  const roots = new Map<string, Bucket>()
  const context: InsertContext = {
    axes: groupBy,
    today,
    projectNames,
    options,
    // 親課題を外すのは、リリースの進み具合を数えるときだけ。
    childReleases: options.releaseDates ? childReleaseIndex(issues) : new Map<number, Set<string>>()
  }
  for (const issue of issues) {
    insert(roots, '', issue, 0, context, null)
  }
  return finalize(roots)
}

/**
 * 親課題 ID から子課題の一覧を引く表。子課題は課題の並び順で並べる。
 *
 * 渡された課題（取得済みのもの）の中だけで親子を結ぶ。絞り込みで外れた子課題は
 * 現れない。孫課題は、子課題の ID でもう一度引けば辿れる。
 */
export function buildChildIndex(issues: GanttIssue[]): Map<number, GanttIssue[]> {
  const index = new Map<number, GanttIssue[]>()
  for (const issue of issues) {
    if (issue.parentIssueId === null || issue.parentIssueId === issue.id) {
      continue
    }
    const siblings = index.get(issue.parentIssueId)
    if (siblings) {
      siblings.push(issue)
    } else {
      index.set(issue.parentIssueId, [issue])
    }
  }
  for (const [parentId, children] of index) {
    index.set(parentId, children.toSorted(compareIssues))
  }
  return index
}

/**
 * 親が同じ一覧にいて、その下に並べる課題の ID。
 *
 * 親子が輪になった壊れたデータでは、輪の課題をどれも含めない。どれかを親の下へ入れると、
 * 輪のすべてが誰かの下に入り、根の行が無くなって一覧から消えてしまうため。
 */
export function nestedIssueIds(issues: readonly GanttIssue[]): Set<number> {
  const byId = new Map(issues.map((issue) => [issue.id, issue]))
  const nested = new Set<number>()
  for (const issue of issues) {
    if (issue.parentIssueId !== null && byId.has(issue.parentIssueId) && !returnsTo(issue, byId)) {
      nested.add(issue.id)
    }
  }
  return nested
}

/** 祖先をたどると自分に戻るか。 */
function returnsTo(issue: GanttIssue, byId: ReadonlyMap<number, GanttIssue>): boolean {
  const seen = new Set<number>()
  let parentId = issue.parentIssueId
  while (parentId !== null && !seen.has(parentId)) {
    if (parentId === issue.id) {
      return true
    }
    seen.add(parentId)
    parentId = byId.get(parentId)?.parentIssueId ?? null
  }
  return false
}

/**
 * 祖先のどれかが `rowIds` に含まれるか。祖先は `byId` の課題の中でたどり、
 * 親子が輪になっていても止まる。
 */
export function descendsFrom(
  issue: GanttIssue,
  byId: ReadonlyMap<number, GanttIssue>,
  rowIds: ReadonlySet<number>
): boolean {
  const seen = new Set<number>([issue.id])
  let parentId = issue.parentIssueId
  while (parentId !== null && !seen.has(parentId)) {
    if (rowIds.has(parentId)) {
      return true
    }
    seen.add(parentId)
    parentId = byId.get(parentId)?.parentIssueId ?? null
  }
  return false
}

// --- タイムラインの座標計算 ---

/** ズームごとの 1 日あたりのピクセル数。 */
export const PX_PER_DAY: Record<Zoom, number> = {
  day: 30,
  week: 12,
  month: 5
}

export type TimelineScale = {
  from: string
  to: string
  /** 表示日数（両端を含む）。 */
  days: number
  pxPerDay: number
  /** タイムライン全体の幅（px）。 */
  width: number
}

export function buildScale(from: string, to: string, zoom: Zoom): TimelineScale {
  const pxPerDay = PX_PER_DAY[zoom]
  const days = Math.max(1, diffDays(from, to) + 1)
  return { from, to, days, pxPerDay, width: days * pxPerDay }
}

/** DateKey をタイムライン左端からのピクセル位置に変換する。 */
export function xOf(dateKey: string, scale: TimelineScale): number {
  return diffDays(scale.from, dateKey) * scale.pxPerDay
}

export type BarGeometry = {
  left: number
  width: number
  /** 表示期間の左端で切り詰められた場合 true。 */
  clippedStart: boolean
  /** 表示期間の右端で切り詰められた場合 true。 */
  clippedEnd: boolean
}

/** バーの表示位置と幅を求める。表示期間外にはみ出す分は切り詰める。 */
export function barGeometry(bar: IssueBar, scale: TimelineScale): BarGeometry {
  const clippedStart = toTime(bar.start) < toTime(scale.from)
  const clippedEnd = toTime(bar.end) > toTime(scale.to)
  const start = clampDate(bar.start, scale.from, scale.to)
  const end = clampDate(bar.end, scale.from, scale.to)
  const left = xOf(start, scale)
  // 終端の当日分を含めるため +1 日。
  const width = Math.max(scale.pxPerDay, (diffDays(start, end) + 1) * scale.pxPerDay)
  return { left, width, clippedStart, clippedEnd }
}

// --- 目盛り ---

export type TimelineTick = {
  key: string
  label: string
  left: number
  width: number
}

/** 月単位の目盛り（ヘッダー上段）。 */
export function monthTicks(scale: TimelineScale): TimelineTick[] {
  const ticks: TimelineTick[] = []
  let cursor = startOfMonth(scale.from)
  // 表示開始月が期間より前から始まるため、最初のセルだけ左端に合わせる。
  while (toTime(cursor) <= toTime(scale.to)) {
    const monthStart = cursor
    const monthEnd = endOfMonth(cursor)
    const visibleStart = clampDate(monthStart, scale.from, scale.to)
    const visibleEnd = clampDate(monthEnd, scale.from, scale.to)
    ticks.push({
      key: monthStart,
      label: formatMonthLabel(monthStart),
      left: xOf(visibleStart, scale),
      width: (diffDays(visibleStart, visibleEnd) + 1) * scale.pxPerDay
    })
    cursor = addMonths(monthStart, 1)
  }
  return ticks
}

/** 日または週単位の目盛り（ヘッダー下段）。 */
export function minorTicks(scale: TimelineScale, zoom: Zoom): TimelineTick[] {
  const ticks: TimelineTick[] = []
  if (zoom === 'day') {
    for (let i = 0; i < scale.days; i += 1) {
      const dateKey = addDays(scale.from, i)
      ticks.push({
        key: dateKey,
        label: String(Number(dateKey.slice(8, 10))),
        left: i * scale.pxPerDay,
        width: scale.pxPerDay
      })
    }
    return ticks
  }

  let cursor = startOfWeek(scale.from)
  while (toTime(cursor) <= toTime(scale.to)) {
    const weekEnd = addDays(cursor, 6)
    const visibleStart = clampDate(cursor, scale.from, scale.to)
    const visibleEnd = clampDate(weekEnd, scale.from, scale.to)
    ticks.push({
      key: cursor,
      label: formatShort(visibleStart),
      left: xOf(visibleStart, scale),
      width: (diffDays(visibleStart, visibleEnd) + 1) * scale.pxPerDay
    })
    cursor = addDays(cursor, 7)
  }
  return ticks
}

/**
 * 今日を表す帯。線ではなく列そのものを塗るため、位置と幅を返す。
 *
 * 区切りはヘッダー下段の目盛りに合わせる。日ズームなら 1 日分、
 * それ以外は今日を含む 1 週間ぶん（表示期間で切り詰めたもの）になる。
 * 今日が表示期間の外にあれば null。
 */
export function todayBand(scale: TimelineScale, zoom: Zoom, today: string): TimelineTick | null {
  if (today < scale.from || today > scale.to) {
    return null
  }
  if (zoom === 'day') {
    return { key: today, label: '', left: xOf(today, scale), width: scale.pxPerDay }
  }
  const weekStart = startOfWeek(today)
  const visibleStart = clampDate(weekStart, scale.from, scale.to)
  const visibleEnd = clampDate(addDays(weekStart, 6), scale.from, scale.to)
  return {
    key: weekStart,
    label: '',
    left: xOf(visibleStart, scale),
    width: (diffDays(visibleStart, visibleEnd) + 1) * scale.pxPerDay
  }
}

/**
 * 祝日の帯（日ズームのときのみ意味を持つ）。
 *
 * 祝日の一覧はサーバーから受け取る。`label` に名称を入れており、
 * 帯そのものは装飾なので読み上げさせないが、ヘッダーの目盛りの
 * `title` に出して名称が分かるようにする。
 */
export function holidayBands(scale: TimelineScale, zoom: Zoom, holidays: readonly Holiday[]): TimelineTick[] {
  if (zoom !== 'day') {
    return []
  }
  return holidays
    .filter(({ dateKey }) => dateKey >= scale.from && dateKey <= scale.to)
    .map(({ dateKey, name }) => ({
      key: dateKey,
      label: name,
      left: xOf(dateKey, scale),
      width: scale.pxPerDay
    }))
}

/** 目盛りに印を付けるリリース 1 つぶん。 */
export type ReleaseMark = {
  /** yyyy-MM-dd */
  dueDate: string
  /** 含まれるマイルストーンの表記（`PJA v1.2`）。 */
  milestones: readonly string[]
}

/**
 * リリース日を含む目盛り（ヘッダー下段）と、その目盛りに出す説明。
 *
 * 日ズームではリリース日の目盛り、それ以外ではリリース日を含む週の目盛りに付ける。
 * 説明はリリースごとに「日付 リリース」の行とマイルストーンの行を並べる。表示期間の外の
 * 日付は数えない。目盛りのキーは `minorTicks` と同じ。
 */
export function releaseTickTitles(
  scale: TimelineScale,
  zoom: Zoom,
  marks: readonly ReleaseMark[]
): Map<string, string> {
  const blocks = new Map<string, string[]>()
  const sorted = marks
    .filter((mark) => mark.dueDate >= scale.from && mark.dueDate <= scale.to)
    .toSorted((a, b) => a.dueDate.localeCompare(b.dueDate))
  for (const mark of sorted) {
    const key = zoom === 'day' ? mark.dueDate : startOfWeek(mark.dueDate)
    const lines = blocks.get(key) ?? []
    lines.push(`${formatReleaseDate(mark.dueDate)} マイルストーン期限`, ...mark.milestones)
    blocks.set(key, lines)
  }
  return new Map([...blocks].map(([key, lines]) => [key, lines.join('\n')]))
}

/**
 * リリースで絞り込んでいるときの表示期間。
 *
 * リリースの課題は表示期間に関係なく行に出すため、期間を利用者の指定のままにすると、
 * 期間の外の課題はバーが描けない。ブックマークした URL の期間は作った日のまま残るので、
 * 時間が経つほど外れていく。そこで、今日・リリース日・リリースの課題のバーがすべて
 * 入るよう、月の初めから月の終わりまでの範囲を組み立てる。
 *
 * 長すぎる場合は `MAX_RANGE_DAYS` に収まるよう、今日と期限日を残して課題のバーの側を切り詰める
 * （バーは端で切れる）。期限日を何年も先に誤入力した課題が 1 件あるだけで、今日と期限日が
 * 範囲の外へ押し出されないようにするため。
 */
export function releaseTimelineRange(
  issues: readonly GanttIssue[],
  releaseDates: readonly string[],
  today: string
): { from: string; to: string } {
  let min = today
  let max = today
  const widen = (date: string) => {
    if (date < min) {
      min = date
    }
    if (date > max) {
      max = date
    }
  }
  for (const date of releaseDates) {
    widen(date)
  }
  // 今日と期限日のうち最も遅い日。期間が長すぎるときも、ここまでは必ず残す。
  const anchor = max
  for (const issue of issues) {
    if (!issue.releaseDates.some((date) => releaseDates.includes(date))) {
      continue
    }
    const bar = resolveBar(issue, today)
    if (bar) {
      widen(bar.start)
      widen(bar.end)
    }
  }
  const to = endOfMonth(max)
  const earliest = addDays(endOfMonth(anchor), -(MAX_RANGE_DAYS - 1))
  const from = startOfMonth(min) < earliest ? earliest : startOfMonth(min)
  const latest = addDays(from, MAX_RANGE_DAYS - 1)
  return { from, to: to > latest ? latest : to }
}

/** 土日の帯（日ズームのときのみ意味を持つ）。 */
export function weekendBands(scale: TimelineScale, zoom: Zoom): TimelineTick[] {
  if (zoom !== 'day') {
    return []
  }
  const bands: TimelineTick[] = []
  for (let i = 0; i < scale.days; i += 1) {
    const dateKey = addDays(scale.from, i)
    if (isWeekend(dateKey)) {
      bands.push({ key: dateKey, label: '', left: i * scale.pxPerDay, width: scale.pxPerDay })
    }
  }
  return bands
}

// --- 色 ---

/** プロジェクトごとのバー色パレット。彩度を抑えて多数並べても見やすくしている。 */
export const PROJECT_COLORS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#f97316',
  '#6366f1',
  '#84cc16',
  '#06b6d4'
] as const

/**
 * プロジェクト ID から安定的に色を決める。
 *
 * ID をそのまま剰余に掛けると、100 と 200 のような切りのよい ID が
 * 同じ色に落ちやすいため、Knuth の乗算ハッシュで 32 ビットに混ぜる。
 * ただし乗算ハッシュで質が良いのは上位ビットで、下位ビットには規則性が残る。
 * 乗数は奇数なので `hashed % 2` は `projectId % 2` と一致してしまい、
 * 剰余を取ると偶数 ID が偶数番目の色にしか当たらない。
 * 上位ビットを使うため、剰余ではなく 0〜1 に正規化してから割り当てる。
 */
export function projectColor(projectId: number): string {
  const hashed = Math.imul(projectId | 0, 2_654_435_761) >>> 0
  return PROJECT_COLORS[Math.floor((hashed / 0x1_00_00_00_00) * PROJECT_COLORS.length)]
}

/** Backlog がステータスに色を持たない場合のフォールバック。 */
export const FALLBACK_STATUS_COLOR = '#94a3b8'

/** バーの背景色。Backlog のガントチャートと同じくステータスの色を使う。 */
export function statusColor(issue: GanttIssue): string {
  return issue.statusColor ?? FALLBACK_STATUS_COLOR
}

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu

/** `#rgb` / `#rrggbb` を 0〜255 の RGB に分解する。解釈できなければ null。 */
function parseHexColor(color: string): [number, number, number] | null {
  if (!HEX_COLOR.test(color)) {
    return null
  }
  const hex = color.slice(1)
  // `#abc` を `#aabbcc` に展開する。直前の `HEX_COLOR.test` を通っているので
  // 中身は 16 進数字だけであり、添字で 1 文字ずつ見てよい。
  //
  // `replaceAll` は使わない。このモジュールは `src/shared/` にあり、サーバー側
  // （Apps Script の V8）のバンドルへも入りうる。V8 がどの ECMAScript 版まで
  // 含むかは公表されておらず、ES2021 の組み込みが在る保証がない。
  // `polyfill.ts` が補っているのは `toSorted` だけで、`smoke` は tree-shaking 後の
  // バンドルしか見られないため、サーバーが import した瞬間に実行時まで気づけない。
  const full = hex.length === 3 ? `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}` : hex
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16)
  ]
}

/** sRGB の 1 チャンネルを相対輝度の計算用に線形化する。 */
function toLinear(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

/** WCAG の相対輝度。0（黒）〜 1（白）。 */
export function relativeLuminance(color: string): number {
  const rgb = parseHexColor(color)
  if (!rgb) {
    // 解釈できない色は暗いものとみなし、白文字を選ばせる。
    return 0
  }
  const [red, green, blue] = rgb
  return 0.2126 * toLinear(red) + 0.7152 * toLinear(green) + 0.0722 * toLinear(blue)
}

/** バーの文字色の候補。 */
const DARK_TEXT = '#1c2430'
const LIGHT_TEXT = '#ffffff'

/** WCAG のコントラスト比。1（同色）〜 21（黒と白）。 */
function contrastRatio(a: number, b: number): number {
  const [brighter, darker] = a >= b ? [a, b] : [b, a]
  return (brighter + 0.05) / (darker + 0.05)
}

/**
 * 指定した背景色の上で読みやすい文字色を返す。
 *
 * Backlog のステータス色は明るいもの（例: 完了の #b0be3c）と
 * 暗いものが混在するため、固定の白文字だと読めなくなる。
 *
 * 輝度をしきい値と比べる方法では、そのしきい値が白黒の分かれ目
 * （この配色では約 0.216）と一致していないと中間色で誤った側を選ぶ。
 * 実際にコントラスト比を計算して高い方を採るのが確実で、
 * しきい値という調整の要る定数も持たずに済む。
 */
export function readableTextColor(background: string): string {
  const luminance = relativeLuminance(background)
  const onDark = contrastRatio(luminance, relativeLuminance(DARK_TEXT))
  const onLight = contrastRatio(luminance, relativeLuminance(LIGHT_TEXT))
  return onDark >= onLight ? DARK_TEXT : LIGHT_TEXT
}
