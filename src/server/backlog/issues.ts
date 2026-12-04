/**
 * 課題取得のオーケストレーション。
 *
 * Backlog の課題検索 API は日付条件を AND でしか組み合わせられないため、
 * 「表示期間に重なる課題」を漏れなく集めるには複数のクエリを投げて
 * 結果をマージする必要がある。その組み立てをここに集約する。
 */

import { parseBacklogDate } from '../../shared/date'
import { issueUrl } from '../../shared/space'
import type { GanttIssue } from '../../shared/types'
import { badRequest } from '../failure'
import { buildUrl } from '../fetcher'
import type { QueryParams } from '../fetcher'
import type { BacklogCountResponse, BacklogIssue, BacklogVersion } from './api-types'
import { BacklogApiError } from './client'
import type { BacklogClient, BacklogRequest } from './client'

/** 課題検索 1 リクエストあたりの最大取得件数（Backlog API の上限）。 */
export const PAGE_SIZE = 100

/** 1 クエリあたりのページ数上限。超えた分は打ち切り、UI で明示する。 */
export const MAX_PAGES_PER_QUERY = 25

/**
 * 日付未設定の課題を探すクエリだけに許すページ数。
 *
 * Backlog の課題検索には「日付が未設定」を表す条件が無いため、このクエリは
 * 日付条件なしで取得してから絞り込む走査になる。件数はプロジェクトの全課題
 * なので、他のクエリと同じ上限を与えると毎回 25 ページを使い切り、
 * ほとんどを捨てるためだけにレート制限と実行時間を消費する。
 */
export const MAX_PAGES_FOR_NO_DATE = 5

/**
 * 1 本の URL に収める長さの上限。
 *
 * Apps Script の `UrlFetchApp` は 2KB を超える URL を受け付けない
 * （「上限を超えています: URLFetch URL の長さ」で失敗する）。
 * プロジェクト ID とステータス ID を並べるだけで簡単に届いてしまうため、
 * 収まる範囲でプロジェクトを分けて問い合わせる。
 */
export const MAX_URL_LENGTH = 2000

export type FetchIssuesParams = {
  projectIds: number[]
  assigneeIds: number[]
  statusIds: number[]
  /** yyyy-MM-dd */
  from: string
  /** yyyy-MM-dd */
  to: string
  keyword: string
  /** 日付が未設定の課題も取得するかどうか。 */
  includeNoDate: boolean
  /**
   * 期限日が表示期間内にあるマイルストーンの ID。
   *
   * 課題自身に日付が無くても、これらのマイルストーンが付いていれば
   * マイルストーンの期限日で表示するため取得する。
   */
  milestoneIds: number[]
  /**
   * 選んだリリースに属するマイルストーンの ID。
   *
   * 空でなければリリースで絞り込む。表示期間と日付未設定の走査は使わず、これらの
   * マイルストーンが付いた課題を日付に関係なくすべて取得する。
   */
  releaseMilestoneIds: number[]
}

export type FetchIssuesResult = {
  issues: GanttIssue[]
  /** 表示期間に重なる課題を取り切れずに打ち切った場合 true。 */
  truncated: boolean
  /** 日付未設定の課題の走査を打ち切った場合 true。 */
  noDateTruncated: boolean
}

/**
 * 検索条件の種類。
 * - `dated`: 課題自身の日付が表示期間に重なるものを探す
 * - `milestone`: 期限日が表示期間内のマイルストーンで探す。課題自身の日付が無いものだけを採用する
 * - `noDate`: 日付条件なしで走査する。日付が未設定の課題だけを採用する
 * - `release`: 選んだリリースのマイルストーンで探す。日付に関係なくすべて採用する
 */
type QueryKind = 'dated' | 'milestone' | 'noDate' | 'release'

/** 1 種類の検索条件。 */
type IssueQuery = {
  params: QueryParams
  kind: QueryKind
}

/** どのクエリの何ページ目かを覚えたページ取得要求。 */
type PagePlan = {
  requests: BacklogRequest[]
  /** `requests[i]` がどのクエリに属するか。 */
  owners: number[]
  truncated: boolean
  noDateTruncated: boolean
}

/**
 * ステータスが「完了」を意味するかどうかの判定。
 *
 * Backlog API のステータスには完了フラグが無い。既定ステータスの
 * ID 1〜4 はスペース共通で 4 が「完了」であり、プロジェクト独自の
 * カスタムステータスには 5 以降が割り当てられる。ID だけに頼ると
 * 表記が異なる環境で誤判定しうるため、名称も併せて判定する。
 */
export function isClosedStatus(status: { id: number; name: string }): boolean {
  if (status.id === 4) {
    return true
  }
  const name = status.name.trim().toLowerCase()
  return name === '完了' || name === 'closed'
}

/** 表示期間に重なる課題を集めるための 3 種類のクエリ条件。 */
export function buildDateQueries(from: string, to: string): QueryParams[] {
  return [
    // 1. 開始日と期限日の両方を持つ課題のうち、表示期間と重なるもの。
    //    「startDate <= to かつ dueDate >= from」が区間の重なり条件そのものであり、
    //    表示期間をまたぐ長期課題もこれで拾える。
    { startDateUntil: to, dueDateSince: from },
    // 2. 期限日が表示期間内にある課題（開始日が未設定のものを拾う）。
    { dueDateSince: from, dueDateUntil: to },
    // 3. 開始日が表示期間内にある課題（期限日が未設定のものを拾う）。
    { startDateSince: from, startDateUntil: to }
  ]
}

/** プロジェクト以外の共通条件。プロジェクトは URL の長さに応じて分けるため含めない。 */
function baseParams(params: FetchIssuesParams, assigneeIds: number[], statusIds: number[]): QueryParams {
  return {
    'assigneeId[]': assigneeIds.length > 0 ? assigneeIds : undefined,
    'statusId[]': statusIds.length > 0 ? statusIds : undefined,
    keyword: params.keyword || undefined,
    sort: 'dueDate',
    order: 'asc'
  }
}

/**
 * 実際に投げる URL の長さ。
 *
 * ページ取得では `count` と `offset` が後から付くため、その分も見込む。
 */
function queryUrlLength(space: string, params: QueryParams): number {
  return buildUrl(`https://${space}/api/v2`, '/issues', { ...params, count: PAGE_SIZE, offset: 9999 }).length
}

/** このプロジェクトの組で URL が上限に収まるか。 */
function fitsUrl(space: string, base: QueryParams, dateQueries: QueryParams[], projectIds: number[]): boolean {
  return dateQueries.every(
    (dateQuery) => queryUrlLength(space, { ...base, 'projectId[]': projectIds, ...dateQuery }) <= MAX_URL_LENGTH
  )
}

/**
 * URL が上限に収まるよう、ID をいくつかの組に分ける。
 *
 * 分けた組ごとに同じ条件で問い合わせ、結果は課題 ID でマージする。
 *
 * 1 件だけの組が収まるかは検査しない。それ以上分けようが無いため、収まらない
 * 場合にできることが無いからである。代わりに `relaxFilters` がいちばん長い
 * プロジェクト ID を基準に条件を緩め、単独なら必ず収まる状態にしてから呼ぶ。
 */
function splitIds(ids: number[], fits: (group: number[]) => boolean): number[][] {
  const groups: number[][] = []
  let current: number[] = []

  for (const id of ids) {
    if (current.length > 0 && !fits([...current, id])) {
      groups.push(current)
      current = [id]
      continue
    }
    current.push(id)
  }

  if (current.length > 0) {
    groups.push(current)
  }
  return groups
}

/**
 * 取得の計画。
 *
 * URL の上限に収めるため、条件の一部はサーバー側へ渡さず取得後に絞ることがある。
 */
type QueryPlan = {
  queries: IssueQuery[]
  /** 取得後に絞る担当者 ID。空なら Backlog 側で絞れている。 */
  localAssigneeIds: number[]
  /** 取得後に絞るステータス ID。空なら Backlog 側で絞れている。 */
  localStatusIds: number[]
}

/**
 * URL に収まらない条件を、サーバー側の絞り込みから外す。
 *
 * 課題の応答には担当者 ID とステータス ID が含まれるため、取得後に同じ条件で
 * 絞り直せる。外す順は列挙が長い側から。
 *
 * 判定の基準は「いちばん長いプロジェクト ID 1 つだけの URL」である。`splitProjectIds`
 * は 1 件だけの組の長さを検査しないため、ここで最長の 1 件が収まるところまで緩めて
 * おかないと、桁の多い ID のプロジェクトだけが単独の組になったときに上限を超える。
 * 先頭の ID を基準にすると、`fetchProjects` が名前順に並べている都合で桁数は
 * たまたま決まることになり、余白がわずかな場合に取りこぼす。
 *
 * ただし取得量は増える。Backlog 側で絞らない分、`/issues/count` が返す件数も
 * ページ数も条件に合わない課題を含むため、`MAX_PAGES_PER_QUERY` の打ち切りに
 * 早く届く。打ち切られた場合、条件に合う課題が取得できた範囲（期限日の昇順で
 * 先頭 2,500 件）の外に落ちることがある。そのときは `truncated` が立つので
 * 画面には「一部のみ表示」と出るが、絞り込み条件そのものが弱まるわけではない。
 */
function relaxFilters(
  space: string,
  params: FetchIssuesParams,
  dateQueries: QueryParams[]
): { assigneeIds: number[]; statusIds: number[]; local: Omit<QueryPlan, 'queries'> } {
  let assigneeIds = params.assigneeIds
  let statusIds = params.statusIds
  const local = { localAssigneeIds: [] as number[], localStatusIds: [] as number[] }
  // ID は正の整数なので、値がいちばん大きいものが 10 進表記でもいちばん長い。
  const single = params.projectIds.length === 0 ? [] : [params.projectIds.reduce((a, b) => (a > b ? a : b))]

  while (!fitsUrl(space, baseParams(params, assigneeIds, statusIds), dateQueries, single)) {
    if (statusIds.length > 0 && statusIds.length >= assigneeIds.length) {
      local.localStatusIds = statusIds
      statusIds = []
      continue
    }
    if (assigneeIds.length > 0) {
      local.localAssigneeIds = assigneeIds
      assigneeIds = []
      continue
    }
    // 日付とキーワードだけになっても収まらない。キーワードが長すぎる場合。
    throw badRequest('絞り込み条件が長すぎて Backlog へ問い合わせられません', 'キーワードを短くしてください')
  }

  return { assigneeIds, statusIds, local }
}

/**
 * リリースで絞り込むときの検索条件を組み立てる。
 *
 * マイルストーンはプロジェクトに属するため、プロジェクトの条件は付けない。
 * `splitIds` は 1 件だけの組を検査しないので、条件を緩める基準には、いちばん長い
 * マイルストーン ID 1 件を載せた URL を使う。`relaxFilters` はさらにプロジェクト ID を
 * 1 件足して測るため、実際の問い合わせより長めに見積もることになり、上限は超えない。
 */
function planReleaseQueries(space: string, params: FetchIssuesParams): QueryPlan {
  const longest = params.releaseMilestoneIds.reduce((a, b) => (a > b ? a : b))
  const { assigneeIds, statusIds, local } = relaxFilters(space, params, [{ 'milestoneId[]': [longest] }])
  const base = baseParams(params, assigneeIds, statusIds)
  const fits = (milestoneIds: number[]) =>
    queryUrlLength(space, { ...base, 'milestoneId[]': milestoneIds }) <= MAX_URL_LENGTH
  const queries = splitIds(params.releaseMilestoneIds, fits).map((milestoneIds): IssueQuery => ({
    params: { ...base, 'milestoneId[]': milestoneIds },
    kind: 'release'
  }))
  return { queries, ...local }
}

/** 検索条件の一覧を組み立てる。 */
function planQueries(space: string, params: FetchIssuesParams): QueryPlan {
  if (params.releaseMilestoneIds.length > 0) {
    return planReleaseQueries(space, params)
  }
  const dateQueries = buildDateQueries(params.from, params.to)
  const { assigneeIds, statusIds, local } = relaxFilters(space, params, dateQueries)
  const base = baseParams(params, assigneeIds, statusIds)
  const queries: IssueQuery[] = []

  const projectGroups = splitIds(params.projectIds, (projectIds) => fitsUrl(space, base, dateQueries, projectIds))
  for (const projectIds of projectGroups) {
    const withProjects = { ...base, 'projectId[]': projectIds }
    for (const dateQuery of dateQueries) {
      queries.push({ params: { ...withProjects, ...dateQuery }, kind: 'dated' })
    }
    if (params.includeNoDate) {
      // 日付が null の課題を絞り込む条件は API に存在しないため、
      // 日付条件なしで取得してから両方の日付が空のものだけを残す。
      //
      // 並び順は期限日ではなく作成日の新しい順にする。期限日で並べると
      // 期限が未設定の課題がどちらの端に寄るかは API 任せで、走査できる
      // 範囲に 1 件も入らないことがある。日付が未設定の課題は「まだ
      // 予定を入れていない課題」なので、新しいものから見るほうが当たる。
      queries.push({
        params: { ...withProjects, sort: 'created', order: 'desc' },
        kind: 'noDate'
      })
    }
  }

  // マイルストーンはプロジェクトに属するため、プロジェクトの条件は付けない。
  // ID はプロジェクト ID と同じ桁の正の整数で、`relaxFilters` が 1 件なら
  // 収まるところまで条件を緩めてあるため、同じ分け方で上限に収まる。
  const fitsMilestones = (milestoneIds: number[]) =>
    queryUrlLength(space, { ...base, 'milestoneId[]': milestoneIds }) <= MAX_URL_LENGTH
  for (const milestoneIds of splitIds(params.milestoneIds, fitsMilestones)) {
    // 欲しいのは期限日の無い課題だけなので、日付未設定のクエリと同じく期限日では並べない。
    // 期限日で並べると、打ち切りに当たったとき、期限日の無い課題がどちらの端に寄るかが
    // API 任せになり、捨てるだけの日付ありの課題でページを使い切ることがある。
    queries.push({
      params: { ...base, 'milestoneId[]': milestoneIds, sort: 'created', order: 'desc' },
      kind: 'milestone'
    })
  }

  return { queries, ...local }
}

/** 件数の応答から、実際に投げるページ取得要求を組み立てる。 */
function planPages(queries: IssueQuery[], counts: BacklogCountResponse[]): PagePlan {
  const plan: PagePlan = { requests: [], owners: [], truncated: false, noDateTruncated: false }

  for (const [queryIndex, response] of counts.entries()) {
    const count = response.count
    // count が数値でないと Math.ceil / Math.min が NaN になり、ページ数が 0 と
    // 区別できないまま「0 件でした」として静かに握り潰されてしまう。
    // 想定外のレスポンスは失敗として扱い、利用者にも伝わるようにする。
    if (!Number.isFinite(count)) {
      throw new BacklogApiError(502, 'Backlog の課題件数レスポンスを解釈できませんでした')
    }
    if (count <= 0) {
      continue
    }

    const noDateOnly = queries[queryIndex].kind === 'noDate'
    const neededPages = Math.ceil(count / PAGE_SIZE)
    const limit = noDateOnly ? MAX_PAGES_FOR_NO_DATE : MAX_PAGES_PER_QUERY
    const pages = Math.min(neededPages, limit)
    if (neededPages > pages) {
      // 日付条件なしのクエリの件数はプロジェクトの全課題なので、ほぼ必ず上限を
      // 超える。これを「表示期間の課題を取り切れなかった」と同じ印にすると、
      // 実際には取り切れているのに「期間を絞り込んでください」と案内し続ける
      // ことになる（しかもこのクエリは期間を絞っても縮まない）。別の印にする。
      if (noDateOnly) {
        plan.noDateTruncated = true
      } else {
        plan.truncated = true
      }
    }
    for (let page = 0; page < pages; page += 1) {
      plan.requests.push({
        path: '/issues',
        params: { ...queries[queryIndex].params, count: PAGE_SIZE, offset: page * PAGE_SIZE }
      })
      plan.owners.push(queryIndex)
    }
  }

  return plan
}

/**
 * マイルストーンの期限日のうち、いちばん早いもの。どれにも期限が無ければ null。
 *
 * 課題には複数のマイルストーンを付けられる。最初に来る期限を守れなければ
 * その時点で遅れているため、早いほうを採る。
 */
function earliestReleaseDueDate(versions: BacklogVersion[]): string | null {
  let earliest: string | null = null
  for (const version of versions) {
    const due = parseBacklogDate(version.releaseDueDate)
    if (due && (earliest === null || due < earliest)) {
      earliest = due
    }
  }
  return earliest
}

/** マイルストーンの期限日を、重複を除いて昇順に並べる。期限の無いものは除く。 */
function releaseDatesOf(versions: BacklogVersion[]): string[] {
  const dates = new Set<string>()
  for (const version of versions) {
    const due = parseBacklogDate(version.releaseDueDate)
    if (due) {
      dates.add(due)
    }
  }
  return [...dates].toSorted()
}

/** Backlog の課題を描画用の形へ正規化する。 */
export function normalizeIssue(space: string, projectKeys: Record<number, string>, issue: BacklogIssue): GanttIssue {
  const projectKey = projectKeys[issue.projectId] ?? issue.issueKey.replace(/-\d+$/u, '')
  return {
    id: issue.id,
    issueKey: issue.issueKey,
    summary: issue.summary,
    url: issueUrl(space, issue.issueKey),
    projectId: issue.projectId,
    projectKey,
    assigneeId: issue.assignee?.id ?? null,
    assigneeName: issue.assignee?.name ?? null,
    statusId: issue.status.id,
    statusName: issue.status.name,
    statusColor: issue.status.color,
    isClosed: isClosedStatus(issue.status),
    startDate: parseBacklogDate(issue.startDate),
    dueDate: parseBacklogDate(issue.dueDate),
    estimatedHours: issue.estimatedHours ?? null,
    actualHours: issue.actualHours ?? null,
    parentIssueId: issue.parentIssueId ?? null,
    milestoneNames: (issue.milestone ?? []).map((version) => version.name),
    milestoneDueDate: earliestReleaseDueDate(issue.milestone ?? []),
    releaseDates: releaseDatesOf(issue.milestone ?? []),
    categoryNames: (issue.category ?? []).map((category) => category.name)
  }
}

/** 取得後に絞る条件。URL に収まらず Backlog 側へ渡せなかったぶん。 */
type LocalFilters = {
  assignees: Set<number> | null
  statuses: Set<number> | null
}

/**
 * 取得した課題を採用するか。
 *
 * 正規化の前に判定することで、対象外の課題に対する日付パースと
 * オブジェクト生成を丸ごと省ける。
 */
function keepsIssue(raw: BacklogIssue, kind: QueryKind, local: LocalFilters): boolean {
  // 日付条件なしのクエリは全課題を返してしまうため、日付未設定のものだけを採用する。
  // マイルストーンのクエリも同じ。課題自身に日付があれば、その日付で表示期間に
  // 重なるかが決まり、重なるものは日付のクエリが拾っている。
  if ((kind === 'milestone' || kind === 'noDate') && (raw.startDate || raw.dueDate)) {
    return false
  }
  if (local.assignees && !local.assignees.has(raw.assignee?.id ?? -1)) {
    return false
  }
  if (local.statuses && !local.statuses.has(raw.status.id)) {
    return false
  }
  return true
}

/**
 * 期限を過ぎたリリースのうち、完了していない課題が残っているものの期限日。昇順に並べる。
 *
 * 「次回」に、終わらないまま期限を過ぎたリリースも含めるために使う。リリースごとに
 * `/issues/count` を 1 回ずつ問い合わせる。完了していないステータスの ID が多くて URL に
 * 収まらないときは、ステータスを分けて数えて合計する（1 つの課題のステータスは 1 つなので、
 * 分けて数えても重ならない）。
 */
export function unfinishedReleaseDates(
  client: BacklogClient,
  releases: { dueDate: string; milestoneIds: number[] }[],
  openStatusIds: number[]
): string[] {
  const requests: BacklogRequest[] = []
  const owners: string[] = []
  for (const { dueDate, milestoneIds } of releases) {
    const fits = (statusIds: number[]) =>
      queryUrlLength(client.space, { 'milestoneId[]': milestoneIds, 'statusId[]': statusIds }) <= MAX_URL_LENGTH
    for (const statusIds of splitIds(openStatusIds, fits)) {
      requests.push({ path: '/issues/count', params: { 'milestoneId[]': milestoneIds, 'statusId[]': statusIds } })
      owners.push(dueDate)
    }
  }
  if (requests.length === 0) {
    return []
  }
  const counts = client.getMany<BacklogCountResponse>(requests)
  const dates = new Set<string>()
  for (const [index, response] of counts.entries()) {
    if (typeof response.count === 'number' && response.count > 0) {
      dates.add(owners[index])
    }
  }
  return [...dates].toSorted()
}

/**
 * 表示期間に重なる課題（および任意で日付未設定の課題）をまとめて取得する。
 */
export function fetchGanttIssues(
  client: BacklogClient,
  projectKeys: Record<number, string>,
  params: FetchIssuesParams
): FetchIssuesResult {
  if (params.projectIds.length === 0) {
    return { issues: [], truncated: false, noDateTruncated: false }
  }

  const { queries, localAssigneeIds, localStatusIds } = planQueries(client.space, params)
  const counts = client.getMany<BacklogCountResponse>(
    queries.map((query) => ({ path: '/issues/count', params: query.params }))
  )
  const plan = planPages(queries, counts)
  const pages = client.getMany<BacklogIssue[]>(plan.requests)

  // URL に収まらず Backlog 側へ渡せなかった条件は、ここで同じ内容を適用する。
  const local: LocalFilters = {
    assignees: localAssigneeIds.length > 0 ? new Set(localAssigneeIds) : null,
    statuses: localStatusIds.length > 0 ? new Set(localStatusIds) : null
  }

  const byId = new Map<number, GanttIssue>()
  for (const [pageIndex, issues] of pages.entries()) {
    const { kind } = queries[plan.owners[pageIndex]]
    for (const raw of issues) {
      if (!byId.has(raw.id) && keepsIssue(raw, kind, local)) {
        byId.set(raw.id, normalizeIssue(client.space, projectKeys, raw))
      }
    }
  }

  return { issues: [...byId.values()], truncated: plan.truncated, noDateTruncated: plan.noDateTruncated }
}
