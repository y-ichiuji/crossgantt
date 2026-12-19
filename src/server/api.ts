/**
 * クライアントから呼ばれる API の本体。
 *
 * ブラウザから Backlog API を直接呼ばず、必ずここを経由させる。
 * 理由は次の 3 点。
 * 1. Backlog API はブラウザからのクロスオリジン呼び出しを想定していない
 * 2. ページングやクエリのマージをサーバー側で完結させ、往復回数を減らせる
 * 3. レート制限対策のキャッシュを一元管理できる
 *
 * Apps Script では `google.script.run` から呼ばれる。例外はクライアントへ
 * そのままの形で届かないため、必ず成否を包んだ `ApiEnvelope` を返す。
 */

import { diffDays, isDateKey } from '../shared/date'
import { encodeNameList, MAX_RANGE_DAYS, parseBool, parseIdList, parseNameList } from '../shared/filter'
import { MAX_ICONS_PER_CALL } from '../shared/icons'
import { MAX_RELEASES } from '../shared/release'
import type {
  ApiEnvelope,
  Holiday,
  IssuesResponse,
  MemberSummary,
  ProjectSummary,
  ReleaseSummary as Release,
  StatusGroup,
  Viewer
} from '../shared/types'
import { needsRefresh, OAuthError, refreshTokens } from './auth/oauth'
import type { OAuthConfig } from './auth/oauth'
import { clearSession, readSession, writeSession } from './auth/session'
import type { SessionRecord, UserStore } from './auth/session'
import type { BacklogStatus, BacklogUser, BacklogVersion } from './backlog/api-types'
import { BacklogApiError, BacklogClient } from './backlog/client'
import { fetchGanttIssues, unfinishedReleaseDates } from './backlog/issues'
import {
  fetchProjectMembers,
  fetchProjects,
  fetchProjectStatuses,
  fetchProjectVersions,
  groupStatuses,
  mergeMembers,
  milestonesDueOn,
  milestonesDueWithin,
  resolveStatusIds,
  summarizeReleases
} from './backlog/masters'
import type { JsonCache } from './cache'
import { ApiFailure, badRequest, unauthorized } from './failure'
import type { Fetcher, Sleeper } from './fetcher'
import { fetchHolidays } from './holidays'

/**
 * マスタ情報のキャッシュ秒数。
 *
 * プロジェクト・担当者・ステータスは頻繁には変わらない。選択するプロジェクト数に
 * 比例してリクエストが飛ぶため、長めに持ってレート制限への当たりを減らす。
 * 最新にしたいときは「再読込」がキャッシュを無視する。
 */
const MASTER_TTL = 30 * 60

/** 課題のキャッシュ秒数。絞り込みの試行で Search 区分を使い切らないよう持つ。 */
const ISSUES_TTL = 3 * 60

/**
 * 課題のキャッシュに載せる形式の版。
 *
 * `GanttIssue` に項目を足すと、デプロイ直後は前の版で書かれた内容が
 * TTL のあいだ返り続ける。項目が欠けたまま描画へ渡ると、その項目を
 * 前提にしたコードが実行時に落ちる（サーバーは成功しているので
 * 原因が分かりにくい）。版をキーに混ぜて、古い内容は引かないようにする。
 * `GanttIssue` の形を変えたら必ずこの値を上げること。
 */
const ISSUES_SCHEMA_VERSION = '4'

/**
 * アイコン画像のキャッシュ秒数。
 *
 * ユーザーのアイコンは頻繁には変わらないため、CacheService の上限
 * （6 時間）まで持つ。アイコンはレート制限の Icon 区分に属し、
 * 上限が低いためキャッシュが重要。
 */
const ICON_TTL = 6 * 60 * 60

/**
 * アイコンを取得できなかったことを覚えておく秒数。
 *
 * 退会済みユーザーのアイコンは 404 になり続けるため、覚えずにいると
 * 画面を開くたびに同じ失敗へリクエストを使う。一方でアイコンが後から
 * 設定されることもあるので、成功時より短くしておく。
 */
const ICON_MISSING_TTL = 30 * 60

/**
 * アイコンが無いことを表すキャッシュ上の目印。
 *
 * 実際のアイコンは `data:` で始まる文字列なので取り違えない。空文字列は
 * 断片が 0 個の値となり、読み出し時に「未保存」と区別できないため使わない。
 */
const ICON_UNAVAILABLE = '-'

/**
 * API ハンドラが受け取るパラメータ。
 *
 * クエリ文字列と同じく、値は文字列だけで表す。ID の一覧やフラグの解釈を
 * `shared/filter.ts` と共有でき、クライアントが省略した項目は単に
 * 未設定として扱えるため。
 */
export type ApiParams = Record<string, string | undefined>

export type ApiContext = {
  now: () => number
  /** 利用者ごとの永続領域。セッションと nonce を置く。 */
  store: UserStore
  /** 利用者ごとの短時間キャッシュ。 */
  cache: JsonCache
  /** 利用者に依存しない短時間キャッシュ。 */
  sharedCache: JsonCache
  fetcher: Fetcher
  sleep: Sleeper
  oauth: OAuthConfig | null
  /** トークン更新のような、同時に走ると壊れる処理を直列化する。 */
  withLock: <T>(produce: () => T) => T
  log: (message: string, error?: unknown) => void
}

/** 認証済みの呼び出しで使う道具立て。 */
type Authed = {
  session: SessionRecord
  client: BacklogClient
  /** キャッシュを Backlog のスペース・アカウント単位で分けるためのキー。 */
  scope: string
}

/**
 * 期限が近いアクセストークンを更新する。
 *
 * Backlog はリフレッシュトークンをローテーションするため、同じトークンで
 * 並行して更新を試みると先着以外が必ず失敗する。画面表示では複数の API を
 * 同時に呼ぶので、更新はロックで直列化し、ロックを取ってから保存済みの
 * 内容を読み直す。
 */
function renewAccessToken(ctx: ApiContext): string {
  return ctx.withLock(() => {
    const now = ctx.now()
    // ロックを待っている間にセッションが消えていることがある（別タブのログアウトや、
    // 先にリフレッシュを試みた実行が 401 を受けて破棄した場合）。ここでロック前の
    // 写しへ戻すと、消えたはずのセッションを更新して 30 日ぶんの期限付きで
    // 書き直してしまい、ログアウトが効かなくなる。
    const latest = readSession(ctx.store, now)
    if (!latest) {
      throw unauthorized('ログインしていません')
    }
    if (!needsRefresh(latest.expiresAt, now)) {
      return latest.accessToken
    }
    if (!ctx.oauth) {
      throw new ApiFailure(500, 'OAuth の設定が未完了です')
    }
    try {
      const tokens = refreshTokens(latest.space, ctx.oauth, latest.refreshToken, now, ctx.fetcher)
      writeSession(
        ctx.store,
        {
          ...latest,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresAt: tokens.expiresAt
        },
        now
      )
      return tokens.accessToken
    } catch (error: unknown) {
      if (error instanceof OAuthError && error.status === 401) {
        // リフレッシュトークンまで失効している。作り直すしかない。
        clearSession(ctx.store)
        throw unauthorized('認証の更新に失敗しました。ログインし直してください')
      }
      if (error instanceof OAuthError) {
        // 接続できなかった・応答を解釈できなかった、という一時的な失敗。
        // ここでセッションを捨てると、まだ有効なリフレッシュトークンを
        // 巻き添えにして再ログインを強いることになる。
        throw new ApiFailure(503, '認証の更新に失敗しました。少し待ってからやり直してください', error.message)
      }
      throw error
    }
  })
}

/** セッションを読み、Backlog クライアントを用意する。未ログインなら 401。 */
function authenticate(ctx: ApiContext): Authed {
  const session = readSession(ctx.store, ctx.now())
  if (!session) {
    throw unauthorized('ログインしていません')
  }

  const accessToken = needsRefresh(session.expiresAt, ctx.now()) ? renewAccessToken(ctx) : session.accessToken

  return {
    session,
    client: new BacklogClient({
      space: session.space,
      accessToken,
      fetcher: ctx.fetcher,
      sleep: ctx.sleep,
      now: ctx.now
    }),
    // アクセストークンは更新のたびに変わるため、キャッシュキーにはスペースとユーザー ID を使う。
    scope: ctx.cache.hashKey(session.space, String(session.userId))
  }
}

/** 参加中のプロジェクト一覧をキャッシュ経由で取得する。 */
function cachedProjects(ctx: ApiContext, authed: Authed, bypass: boolean): ProjectSummary[] {
  return ctx.cache.withJson('projects', [authed.scope], MASTER_TTL, bypass, () => fetchProjects(authed.client))
}

/**
 * プロジェクト単位でキャッシュしてマスタ情報を集める。
 *
 * 選択したプロジェクトの組を 1 つのキーにすると、選択を 1 つ変えるだけで
 * すべて取り直すことになる。プロジェクトごとに覚えておけば、増えたぶんだけを
 * 取りに行けば済む。プロジェクトを数十個選ぶ使い方では、この差が
 * そのままレート制限への当たりになる。
 *
 * 返り値は `projectIds` と同じ並びで、取得できなかったプロジェクトは失敗を表す
 * `BacklogApiError` のまま返す。空配列に畳むと、呼び出し側が「取得に失敗した」と
 * 「本当に 0 件」を見分けられなくなり、一時的な失敗が「該当なし」として表に出て
 * しまう。null に畳んでも、403 や 404（参照できない）と 429 や 5xx（いま取れない）
 * の区別が失われ、呼び出し側は失敗の重さに応じた扱いを選べない。
 *
 * @param fetchMissing キャッシュに無いプロジェクトだけを渡される。返り値は引数と
 *   同じ並びで、取得できなかったプロジェクトは `BacklogApiError`。
 */
function cachedPerProject<T>(
  ctx: ApiContext,
  namespace: string,
  scope: string,
  projectIds: number[],
  bypass: boolean,
  fetchMissing: (ids: number[]) => (T[] | BacklogApiError)[]
): (T[] | BacklogApiError)[] {
  const found = new Map<number, T[]>()
  const failed = new Map<number, BacklogApiError>()
  const missing: number[] = []

  for (const projectId of projectIds) {
    const raw = bypass ? null : ctx.cache.readText(namespace, [scope, String(projectId)])
    if (raw === null) {
      missing.push(projectId)
      continue
    }
    try {
      found.set(projectId, JSON.parse(raw) as T[])
    } catch {
      missing.push(projectId)
    }
  }

  if (missing.length > 0) {
    for (const [index, list] of fetchMissing(missing).entries()) {
      const projectId = missing[index]
      if (list instanceof BacklogApiError) {
        // 取得できなかったプロジェクト。空の結果をキャッシュすると、
        // 権限が戻った後も 30 分は空のまま配ることになる。
        failed.set(projectId, list)
        continue
      }
      found.set(projectId, list)
      ctx.cache.writeText(namespace, [scope, String(projectId)], JSON.stringify(list), MASTER_TTL)
    }
  }

  return projectIds.map(
    (projectId) =>
      found.get(projectId) ?? failed.get(projectId) ?? new BacklogApiError(502, 'Backlog の応答を受け取れませんでした')
  )
}

/**
 * プロジェクトごとの取得結果から、取得できたものだけを取り出す。
 *
 * 一時的な失敗（429 や 5xx）があれば投げる。課題検索の条件に効くマスタ情報が欠けたまま
 * 進むと、欠けた課題の一覧が課題のキャッシュに載り、Backlog が復旧してもしばらく
 * 配り続けることになる。しかも打ち切りではないので画面では欠けに気づけない。
 *
 * 403 や 404 だけは記録に残して読み飛ばす。参加から外された直後などプロジェクト側が
 * 理由であり、待っても変わらない。ここで投げると 1 つの死んだプロジェクトで画面全体が
 * 開かなくなる。
 *
 * @param subject 失敗の案内に入れる、取得しようとしたものの名前。
 */
function settledLists<T>(
  ctx: ApiContext,
  lists: (T[] | BacklogApiError)[],
  projectIds: number[],
  subject: string
): T[][] {
  const fetched: T[][] = []
  for (const [index, list] of lists.entries()) {
    if (!(list instanceof BacklogApiError)) {
      fetched.push(list)
      continue
    }
    if (list.status !== 403 && list.status !== 404) {
      throw new ApiFailure(503, `${subject}を取得できませんでした。少し待ってからやり直してください`)
    }
    ctx.log(`${subject}を取得できませんでした (projectId=${projectIds[index]})`, list)
  }
  return fetched
}

/**
 * ステータス一覧をキャッシュ経由で取得する。キーの定義を 1 か所に保つため関数にしている。
 *
 * 取れなかったプロジェクトの扱いは `settledLists` のとおり。ステータスが欠けると
 * `resolveStatusIds` が返す ID 群からそのプロジェクトのカスタムステータスが落ち、
 * その ID 群で課題を引くため、該当する課題が 1 件も返らない。
 */
function cachedStatusGroups(ctx: ApiContext, authed: Authed, projectIds: number[], bypass: boolean): StatusGroup[] {
  const lists = cachedPerProject<BacklogStatus>(ctx, 'statuses', authed.scope, projectIds, bypass, (ids) =>
    fetchProjectStatuses(authed.client, ids)
  )
  const fetched = settledLists(ctx, lists, projectIds, 'ステータス情報')
  if (projectIds.length > 0 && fetched.length === 0) {
    throw new ApiFailure(503, 'ステータス情報を取得できませんでした。少し待ってからやり直してください')
  }
  return groupStatuses(fetched.flat())
}

/**
 * マイルストーンの一覧を、キャッシュ経由で集める。
 *
 * 取れなかったプロジェクトの扱いは `settledLists` のとおりで、403 や 404 なら
 * そのプロジェクトのぶんだけを諦める。マイルストーンの期限日の変更は、キャッシュが
 * 切れるまで（最大 `MASTER_TTL`）か「再読込」まで反映されない。
 */
function cachedVersions(ctx: ApiContext, authed: Authed, projectIds: number[], bypass: boolean): BacklogVersion[] {
  const lists = cachedPerProject<BacklogVersion>(ctx, 'versions', authed.scope, projectIds, bypass, (ids) =>
    fetchProjectVersions(authed.client, ids)
  )
  return settledLists(ctx, lists, projectIds, 'マイルストーン情報').flat()
}

/**
 * 期限を過ぎたリリースのうち、確かめる数の上限。新しいものから数える。
 *
 * リリースごとに件数の問い合わせが 1 回要る。アーカイブされずに残った古いマイルストーンが
 * 多いと、そのぶん毎回の問い合わせが増えるため、遡るのはここまでにする。
 */
const MAX_PAST_RELEASES_CHECKED = 10

/**
 * 期限を過ぎて、完了していない課題が残っているリリースの期限日を、キャッシュ経由で集める。
 *
 * 課題のステータスで変わるため、課題と同じ短い時間だけ持つ。
 */
function cachedUnfinishedReleases(
  ctx: ApiContext,
  authed: Authed,
  input: { projectIds: number[]; versions: BacklogVersion[]; releases: Release[]; today: string; bypass: boolean }
): string[] {
  const { projectIds, versions, releases, today, bypass } = input
  const past = releases.filter((release) => release.dueDate < today).slice(-MAX_PAST_RELEASES_CHECKED)
  if (past.length === 0) {
    return []
  }
  return ctx.cache.withJson<string[]>(
    'unfinished',
    [authed.scope, projectIds.join(','), today, past.map((release) => release.dueDate).join(',')],
    ISSUES_TTL,
    bypass,
    () => {
      const openStatusIds = resolveStatusIds(cachedStatusGroups(ctx, authed, projectIds, bypass), [], false)
      return unfinishedReleaseDates(
        authed.client,
        past.map((release) => ({
          dueDate: release.dueDate,
          milestoneIds: milestonesDueOn(versions, [release.dueDate])
        })),
        openStatusIds
      )
    }
  )
}

/**
 * 一度に受け付ける期限日の数の上限。
 *
 * クライアントは「次回」を、次のリリースと期限を過ぎて残るもの（最大 `MAX_PAST_RELEASES_CHECKED`）へ
 * 解決してから、日付で選んだもの（最大 `MAX_RELEASES`）と合わせて送る。選べる数で切ると、
 * 選んだ期限日の課題が黙って欠ける。
 */
const MAX_RELEASE_DATES = MAX_RELEASES + MAX_PAST_RELEASES_CHECKED + 1

/**
 * リリースの指定を解釈する。
 *
 * クライアントは `next` を解決してから期限日だけを送る。期限日として読めない値は落とす。
 */
function parseReleaseDates(value: string | undefined): string[] {
  const dates = new Set((value?.split(',') ?? []).map((token) => token.trim()).filter((token) => isDateKey(token)))
  return [...dates].toSorted().slice(0, MAX_RELEASE_DATES)
}

/**
 * 要求されたプロジェクト ID を、実際に参加しているものだけに絞る。
 *
 * ID は共有 URL 由来なので、他人のプロジェクト、別スペースの ID、
 * 退会済み・削除済みのプロジェクトが混ざりうる。そのまま Backlog へ投げると
 * プロジェクトごとの取得が 1 件の 404 で総崩れになり、参照できる
 * プロジェクトの結果まで失われる。
 */
function accessibleProjects(ctx: ApiContext, authed: Authed, requested: number[], bypass: boolean): ProjectSummary[] {
  if (requested.length === 0) {
    return []
  }
  const requestedIds = new Set(requested)
  return cachedProjects(ctx, authed, bypass).filter((project) => requestedIds.has(project.id))
}

/** 表示期間の指定を検証する。 */
function requireRange(params: ApiParams): { from: string; to: string } {
  const from = params.from ?? ''
  const to = params.to ?? ''
  if (!isDateKey(from) || !isDateKey(to)) {
    throw badRequest('表示期間の指定が正しくありません')
  }
  if (from > to) {
    throw badRequest('表示期間の開始日が終了日より後になっています')
  }
  // 期間に上限が無いと、1 本の URL で数百万日分の描画とページングを要求できてしまう。
  if (diffDays(from, to) + 1 > MAX_RANGE_DAYS) {
    throw badRequest(`表示期間が長すぎます（最大 ${MAX_RANGE_DAYS} 日）`)
  }
  return { from, to }
}

/** 現在のセッション情報。未ログインなら 401。 */
function handleSession(ctx: ApiContext): Viewer {
  const session = readSession(ctx.store, ctx.now())
  if (!session) {
    throw unauthorized('ログインしていません')
  }
  return {
    id: session.userId,
    userId: null,
    name: session.userName,
    space: session.space
  }
}

/**
 * 表示期間内の日本の祝日。
 *
 * 利用者に依存しない情報なので、キャッシュもスペース単位では分けない。
 * ログインの有無にも依存しないため、セッションを要求しない。
 */
function handleHolidays(ctx: ApiContext, params: ApiParams): Holiday[] {
  const { from, to } = requireRange(params)
  return fetchHolidays(from, to, { fetcher: ctx.fetcher, cache: ctx.sharedCache, now: ctx.now() })
}

/** 指定プロジェクト群の担当者候補。 */
function handleMembers(ctx: ApiContext, params: ApiParams): MemberSummary[] {
  const authed = authenticate(ctx)
  const bypass = parseBool(params.refresh, false)
  const projects = accessibleProjects(ctx, authed, parseIdList(params.projectIds), bypass)
  const lists = cachedPerProject<BacklogUser>(
    ctx,
    'members',
    authed.scope,
    projects.map((project) => project.id),
    bypass,
    (ids) => fetchProjectMembers(authed.client, ids)
  )
  // 取得できなかったプロジェクトは候補に足さない。担当者の選択肢が欠けても
  // 画面は成立するため、ステータスと違ってここでは失敗扱いにしない。
  // ステータスと違い、この一覧は課題検索の条件には効かない。
  return mergeMembers(lists.filter((list): list is BacklogUser[] => !(list instanceof BacklogApiError)))
}

/** 課題取得の本体。ページングとクエリのマージはここで完結させる。 */
function handleIssues(ctx: ApiContext, params: ApiParams): IssuesResponse {
  const authed = authenticate(ctx)
  const requestedProjectIds = parseIdList(params.projectIds)
  if (requestedProjectIds.length === 0) {
    throw badRequest('プロジェクトを 1 つ以上選択してください')
  }
  const { from, to } = requireRange(params)

  const assigneeIds = parseIdList(params.assigneeIds)
  const statusNames = parseNameList(params.statuses)
  const keyword = params.keyword?.trim() ?? ''
  const includeClosed = parseBool(params.closed, false)
  const includeNoDate = parseBool(params.nodate, false)
  const releaseDates = parseReleaseDates(params.releases)
  const bypass = parseBool(params.refresh, false)
  // リリースで絞るときは完了した課題も取得する。進み具合（完了 8 / 全 20）を出すためで、
  // 完了した課題の行を出すかどうかはクライアントが「完了を含む」で決める。
  const fetchClosed = includeClosed || releaseDates.length > 0

  const projects = accessibleProjects(ctx, authed, requestedProjectIds, bypass)
  if (projects.length === 0) {
    throw new ApiFailure(403, '選択されたプロジェクトを参照できません')
  }
  const projectIds = projects.map((project) => project.id)

  const cacheKeyParts = [
    ISSUES_SCHEMA_VERSION,
    authed.scope,
    projectIds.join(','),
    assigneeIds.join(','),
    // ステータス名は利用者が自由に付けられて `,` を含みうる。素の join だと
    // 「`A,B` という 1 つのステータス」と「`A` と `B` の 2 つ」が同じキーへ畳まれ、
    // 別々の条件が同じキャッシュを引いてしまう。畳み方は共有層の規則に合わせる。
    encodeNameList(statusNames),
    keyword,
    // リリースで絞るときは期間と「完了を含む」「日付未設定を含む」が取得に効かない。
    // キーに残すと、同じ内容が別々のキーに重複して入る。
    ...(releaseDates.length > 0
      ? [releaseDates.join(',')]
      : [from, to, includeClosed ? '1' : '0', includeNoDate ? '1' : '0'])
  ]

  return ctx.cache.withJson<IssuesResponse>('issues', cacheKeyParts, ISSUES_TTL, bypass, () => {
    const client = authed.client
    const empty = (): IssuesResponse => ({
      issues: [],
      truncated: false,
      noDateTruncated: false,
      requestCount: client.requestCount,
      fetchedAt: new Date(ctx.now()).toISOString()
    })

    // ステータス条件が不要な場合（完了も含めて全件対象）は、
    // ステータス一覧の取得そのものを省いてリクエスト数を減らす。
    let statusIds: number[] = []
    if (!fetchClosed || statusNames.length > 0) {
      const groups = cachedStatusGroups(ctx, authed, projectIds, bypass)
      statusIds = resolveStatusIds(groups, statusNames, fetchClosed)
      if (statusIds.length === 0) {
        return empty()
      }
    }

    const versions = cachedVersions(ctx, authed, projectIds, bypass)
    const releaseMilestoneIds = milestonesDueOn(versions, releaseDates)
    // 選んだリリースに当たるマイルストーンが無い。条件を外して全件を引くことはしない。
    if (releaseDates.length > 0 && releaseMilestoneIds.length === 0) {
      return empty()
    }

    // プロジェクトキーは取得済みの一覧から渡す。渡さないと課題キーの
    // 文字列加工に頼ることになり、キーの命名規則が変わると静かに壊れる。
    const projectKeys = Object.fromEntries(projects.map((project) => [project.id, project.projectKey]))
    const result = fetchGanttIssues(client, projectKeys, {
      projectIds,
      assigneeIds,
      statusIds,
      from,
      to,
      keyword,
      includeNoDate,
      // リリースで絞るときは `releaseMilestoneIds` だけで問い合わせる。
      milestoneIds: releaseMilestoneIds.length > 0 ? [] : milestonesDueWithin(versions, from, to),
      releaseMilestoneIds
    })

    return {
      issues: result.issues,
      truncated: result.truncated,
      noDateTruncated: result.noDateTruncated,
      requestCount: client.requestCount,
      fetchedAt: new Date(ctx.now()).toISOString()
    }
  })
}

/**
 * 担当者のアイコンを Base64 の data URL として返す。
 *
 * Backlog のアイコン取得はアクセストークンを要するため `<img src>` から
 * 直接は叩けない。Apps Script の Web アプリには画像を返せる URL が無いので、
 * まとめて取得して data URL でクライアントへ渡す。
 *
 * 取得できなかったアイコンは単に欠けた状態で返す。頭文字だけの表示に
 * 落ちるだけで、画面としては成立する。
 */
function handleIcons(ctx: ApiContext, params: ApiParams): Record<string, string> {
  const authed = authenticate(ctx)
  const userIds = parseIdList(params.userIds).slice(0, MAX_ICONS_PER_CALL)
  const bypass = parseBool(params.refresh, false)

  const icons: Record<string, string> = {}
  const missing: number[] = []
  for (const userId of userIds) {
    const cached = bypass ? null : ctx.cache.readText('icon', [authed.scope, String(userId)])
    if (cached === null) {
      missing.push(userId)
    } else if (cached !== ICON_UNAVAILABLE) {
      icons[userId] = cached
    }
  }

  // 成否は 1 本ずつ受け取る。まとめて投げた 1 本が 404 でも、同じ便に乗った
  // 他のアイコンは使えるし、キャッシュへも入れられる。
  const contents = authed.client.getBinaryManySettled(missing.map((userId) => ({ path: `/users/${userId}/icon` })))
  for (const [index, content] of contents.entries()) {
    const userId = missing[index]
    if (content instanceof BacklogApiError) {
      // 第 2 引数は例外を渡すところ。ユーザー ID だけを渡すと状態コードが
      // ログに残らず、404（もともとアイコンが無い）と 429 や 5xx（いま取れない）を
      // 後から見分けられなくなる。すぐ下の分岐が拠り所にしている区別なので、
      // ID は本文に添えたうえで例外そのものを渡す。
      ctx.log(`アイコンの取得に失敗しました (userId=${userId})`, content)
      // 覚えておくのは 404 だけにする。退会済みユーザーのアイコンは 404 になり
      // 続けるので覚える価値があるが、429 や 5xx は次には取れる。一時的な失敗まで
      // 覚えると、レート制限に 1 度触れただけで 30 分アイコンが消える。
      // アイコンはレート制限の区分がとりわけ厳しく、実際に起こりうる。
      if (content.status === 404) {
        ctx.cache.writeText('icon', [authed.scope, String(userId)], ICON_UNAVAILABLE, ICON_MISSING_TTL)
      }
      continue
    }
    const dataUrl = `data:${content.contentType};base64,${content.base64}`
    ctx.cache.writeText('icon', [authed.scope, String(userId)], dataUrl, ICON_TTL)
    icons[userId] = dataUrl
  }

  return icons
}

type ApiHandler = (ctx: ApiContext, params: ApiParams) => unknown

/** 名前ごとのハンドラ。 */
const HANDLERS = new Map<string, ApiHandler>([
  ['session', (ctx) => handleSession(ctx)],
  [
    'logout',
    (ctx) => {
      clearSession(ctx.store)
      return null
    }
  ],
  ['holidays', handleHolidays],
  ['projects', (ctx, params) => cachedProjects(ctx, authenticate(ctx), parseBool(params.refresh, false))],
  ['members', handleMembers],
  [
    'statuses',
    (ctx, params) => {
      const authed = authenticate(ctx)
      const bypass = parseBool(params.refresh, false)
      const projects = accessibleProjects(ctx, authed, parseIdList(params.projectIds), bypass)
      return cachedStatusGroups(
        ctx,
        authed,
        projects.map((project) => project.id),
        bypass
      )
    }
  ],
  [
    'releases',
    (ctx, params) => {
      const authed = authenticate(ctx)
      const bypass = parseBool(params.refresh, false)
      const projectIds = accessibleProjects(ctx, authed, parseIdList(params.projectIds), bypass).map(
        (project) => project.id
      )
      const versions = cachedVersions(ctx, authed, projectIds, bypass)
      const releases = summarizeReleases(versions)
      // 今日はクライアントが渡す。利用者のいる場所の日付で「期限を過ぎたか」を決めるため。
      const today = params.today !== undefined && isDateKey(params.today) ? params.today : null
      if (today === null) {
        return releases
      }
      const unfinished = cachedUnfinishedReleases(ctx, authed, { projectIds, versions, releases, today, bypass })
      // summarizeReleases が作ったばかりの値なので、そのまま書き換えてよい。
      for (const release of releases) {
        release.unfinished = unfinished.includes(release.dueDate)
      }
      return releases
    }
  ],
  ['issues', handleIssues],
  ['icons', handleIcons],
  ['rateLimit', (ctx) => authenticate(ctx).client.get<unknown>('/rateLimit')]
])

/** 失敗を利用者へ返す形へ畳む。 */
function toFailure(ctx: ApiContext, error: unknown): ApiEnvelope {
  if (error instanceof ApiFailure) {
    return { ok: false, status: error.status, error: error.message, detail: error.detail ?? null }
  }
  if (error instanceof BacklogApiError) {
    const status = error.status >= 400 && error.status < 600 ? error.status : 502
    return { ok: false, status, error: error.message, detail: error.detail ?? null }
  }
  if (error instanceof OAuthError) {
    return { ok: false, status: error.status, error: error.message, detail: null }
  }
  ctx.log('予期しない API エラー', error)
  return { ok: false, status: 500, error: '予期しないエラーが発生しました', detail: null }
}

/** クライアントからの 1 回の呼び出しを処理する。 */
export function handleApiCall(ctx: ApiContext, name: string, params: ApiParams): ApiEnvelope {
  const handler = HANDLERS.get(name)
  if (!handler) {
    return { ok: false, status: 404, error: '存在しない API です', detail: name }
  }
  try {
    return { ok: true, data: handler(ctx, params) }
  } catch (error: unknown) {
    return toFailure(ctx, error)
  }
}
