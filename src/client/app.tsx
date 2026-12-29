import { keepPreviousData, QueryClientProvider, useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { todayKey } from '../shared/date'
import {
  applyFilterPatch,
  defaultFilter,
  encodeNameList,
  filterToQuery,
  parseFilter,
  parseIdList,
  parseNameList
} from '../shared/filter'
import { releaseTimelineRange } from '../shared/gantt'
import type { ReleaseMark } from '../shared/gantt'
import { describeMilestones, milestoneLabels, NEXT_RELEASE, resolveReleaseDates } from '../shared/release'
import { resolveSummaryPeriod } from '../shared/summary-period'
import type { Period } from '../shared/summary-period'
import type {
  ViewMode,
  GanttIssue,
  IssuesQuery,
  IssuesResponse,
  Holiday,
  MemberSummary,
  ProjectSummary,
  ReleaseSummary as Release,
  StatusGroup,
  ViewFilter,
  Viewer
} from '../shared/types'
import { ApiError, getHolidays, getSession, logout, startLogin } from './api'
import { loadBootstrap } from './bootstrap'
import { FilterBar } from './components/FilterBar'
import { GanttChart } from './components/GanttChart'
import { LoginPanel } from './components/LoginPanel'
import { ProgressSummary } from './components/ProgressSummary'
import type { GanttTarget } from './components/ProgressSummary'
import { loadFilterQuery, saveFilterQuery } from './filter-store'
import { useHideOnScroll } from './hide-on-scroll'
import type { ScrollPosition } from './hide-on-scroll'
import { refreshIcons, resetIconCache } from './icons'
import {
  createQueryClient,
  holidaysQuery,
  INDICATED_FILTERS,
  ISSUES_FILTERS,
  issuesQuery,
  membersQuery,
  projectsQuery,
  releasesQuery,
  reloadQueries,
  statusesQuery,
  viewerScope
} from './queries'
import { loadLastSpace, saveLastSpace } from './storage'
import { replaceAddressQuery } from './url-sync'

import styles from './App.module.css'

/**
 * キーワード入力を取得リクエストへ反映するまでの待ち時間。
 *
 * 1 文字ごとに取り直すと、打ち終わる前に何度も Backlog を叩いてしまう。
 * 語を打ち切るまで待てる長さにしておく。
 */
const KEYWORD_DEBOUNCE_MS = 800

/** 表示条件を IndexedDB へ書き込むまでの待ち時間。連続した操作をまとめる。 */
const FILTER_SAVE_DEBOUNCE_MS = 500

/** 日付が変わっていないかを見直す間隔。開きっぱなしの画面が日をまたぐため。 */
const TODAY_CHECK_MS = 60 * 1000

/**
 * 認可フローが失敗したときにサーバーから渡される理由コードの説明。
 *
 * 理由コードは `?error=` に書かれた値がそのまま届く、つまり誰でも書ける値なので、
 * 素のオブジェクトではなく `Map` に入れる（`shared/filter.ts` の `parseQuery` と同じ理由）。
 * オブジェクトだと `__proto__` や `toString` がプロトタイプ側へ届き、文字列でない値が
 * `??` をすり抜けて描画へ渡る。React は要素でないオブジェクトを子に受け取ると例外を投げ、
 * 境界が無いため画面全体が消える。
 */
const AUTH_ERROR_MESSAGES = new Map<string, string>([
  ['missing_code', '認可コードを受け取れませんでした。もう一度ログインしてください。'],
  ['state_mismatch', '認可リクエストの照合に失敗しました。もう一度ログインしてください。'],
  ['state_expired', '認可の有効期限が切れました。もう一度ログインしてください。'],
  ['token_exchange_failed', 'アクセストークンの取得に失敗しました。もう一度ログインしてください。'],
  ['session_write_failed', '他の操作と重なってログイン状態を保存できませんでした。もう一度ログインしてください。'],
  ['not_configured', 'このアプリの OAuth 設定が未完了です。管理者に連絡してください。'],
  ['access_denied', 'Backlog へのアクセスが許可されませんでした。']
])

function toMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.detail ? `${error.message}（${error.detail}）` : error.message
  }
  if (error instanceof Error) {
    return error.message
  }
  return '不明なエラーが発生しました'
}

/** AbortError は利用者に見せる必要がないため無視する。 */
function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/**
 * 共有 URL で絞り込みが明示されているか。
 *
 * 期間は既定値でも必ずクエリへ書き出すため、クエリが空でないことだけでは
 * 「利用者が条件を指定して開いた」ことにならない。認可後に戻ってきた場合も
 * 同じクエリが付くので、これを見分けないと保存済みの条件を既定値で
 * 上書きしてしまう。期間以外に既定値と違う項目があるかどうかで判断する。
 */
function hasExplicitSelection(filter: ViewFilter): boolean {
  const base = defaultFilter()
  return (
    filter.projectIds.length > 0 ||
    filter.assigneeIds.length > 0 ||
    filter.statusNames.length > 0 ||
    filter.keyword !== '' ||
    filter.groupBy.join(',') !== base.groupBy.join(',') ||
    filter.zoom !== base.zoom ||
    filter.includeClosed !== base.includeClosed ||
    filter.includeNoDate !== base.includeNoDate ||
    filter.releases.length > 0 ||
    filter.view !== base.view ||
    filter.members.length > 0 ||
    filter.summaryReleases.length > 0 ||
    filter.summaryFrom !== ''
  )
}

/**
 * 課題の取得に渡す期間と「完了を含む」「日付未設定を含む」。
 *
 * リリースで絞るときは、これらは取得に効かない（完了した課題は常に取得し、行を
 * 出すかは描画側で決める）。値を固定しておかないと、切り替えるたびに同じ内容を
 * Backlog から取り直すことになる。期間はサーバーの検査を通すためだけに送るので、
 * 今日 1 日にしておく。
 */
function fetchConditions(
  filter: ViewFilter,
  today: string
): Pick<IssuesQuery, 'from' | 'to' | 'includeClosed' | 'includeNoDate'> {
  if (filter.releases.length > 0) {
    return { from: today, to: today, includeClosed: false, includeNoDate: false }
  }
  return { from: filter.from, to: filter.to, includeClosed: filter.includeClosed, includeNoDate: filter.includeNoDate }
}

/** 401 は画面上のエラーにせず、ログイン画面へ戻す。 */
function isUnauthorized(error: unknown): error is ApiError {
  return error instanceof ApiError && error.isUnauthorized
}

/** 取得結果が無いときの一覧。毎回新しい配列を渡すと、下流の memo が無駄に作り直される。 */
const NO_ISSUES: GanttIssue[] = []
const NO_PROJECTS: ProjectSummary[] = []
const NO_MEMBERS: MemberSummary[] = []
const NO_STATUSES: StatusGroup[] = []
const NO_RELEASES: Release[] = []
const NO_HOLIDAYS: Holiday[] = []

/**
 * サマリーの取得条件。1 本目がマイルストーンの分、2 本目が期間の分。
 *
 * 見ているメンバーで絞り、完了した課題も取る。ステータスとキーワードは効かせない。
 * ステータスで絞ると完了した課題が抜けて、進み具合が崩れるため。
 * 当たるマイルストーンが無ければ 1 本目は取らない（null）。条件を外して全件を引くことはしない。
 * 期間はマイルストーンの有無に関係なく取る。日付が無くマイルストーンの期限日が期間に入る課題も、
 * サーバーが拾う。
 */
function summaryQueries(
  projectIdsKey: string,
  membersKey: string,
  releaseDatesKey: string,
  period: Period,
  today: string
): (IssuesQuery | null)[] {
  const base = {
    projectIds: parseIdList(projectIdsKey),
    assigneeIds: parseIdList(membersKey),
    statusNames: [],
    keyword: '',
    includeNoDate: false
  }
  // マイルストーンの分の期間は、サーバーの検査を通すためだけに送る（`fetchConditions` と同じ）。
  const milestone: IssuesQuery | null =
    releaseDatesKey === ''
      ? null
      : { ...base, from: today, to: today, includeClosed: false, releaseDates: releaseDatesKey.split(',') }
  return [milestone, { ...base, from: period.from, to: period.to, includeClosed: true, releaseDates: [] }]
}

/** サマリーが数えるマイルストーンの選択値（`,` 区切り）。指定が無ければ「次回」。 */
function summaryTokensKeyOf(filter: ViewFilter): string {
  return (filter.summaryReleases.length > 0 ? filter.summaryReleases : [NEXT_RELEASE]).join(',')
}

/**
 * 課題の一覧を 1 本取る。`request` が null なら取らない（当たるマイルストーンが無い）。
 *
 * 条件を変えたときは、新しい結果が届くまで前の条件の結果を出し続ける
 * （`keepPreviousData`）。空の画面を挟まずに差し替えるためで、取得中であることは
 * 進捗の帯で示す。ガント・マイルストーン・期間で呼び出しを分けているので、
 * 別のページのために取った一覧が前の結果として出てくることはない。
 */
function useIssues(scope: string, request: IssuesQuery | null, enabled: boolean) {
  const client = useQueryClient()
  const result = useQuery({ ...issuesQuery(scope, request), enabled, placeholderData: keepPreviousData })
  // 取得しなくなった（ページを切り替えた、プロジェクトを外した）ら、取得中の分を打ち切る。
  // `enabled` を下ろしただけでは取得が続き、終わるまで帯と「更新中…」が出たまま再読込も押せない。
  // その取得で 401 を受けても、表示していない一覧のエラーは拾わないため、ログイン画面へ戻すのが遅れる。
  // 同じ条件をほかのページが取っていることがある（マイルストーンで絞ったガントとサマリーの
  // マイルストーンの分など）。取得する observer が残っているクエリは打ち切らない（`inactive`）。
  // `useQuery` が observer へ `enabled` を渡す effect より後に走るよう、この位置に置く。
  useEffect(() => {
    if (!enabled) {
      void client.cancelQueries({ queryKey: issuesQuery(scope, request).queryKey, exact: true, type: 'inactive' })
    }
  }, [client, scope, request, enabled])
  return result
}

/**
 * 選択中のプロジェクトの組に紐づくマスタ（担当者・ステータス・リリース）。
 *
 * プロジェクトを足し引きしている間も、届くまでは前の組の一覧で選択肢を出しておく。
 * 空にすると、開いていた選択肢の一覧が取得のたびに消えて操作が途切れる。
 * プロジェクトが 1 つも無いときは前の一覧も出さない。
 */
function useProjectMasters(scope: string, projectIds: number[], today: string, signedIn: boolean) {
  const enabled = signedIn && projectIds.length > 0
  const options = { enabled, placeholderData: keepPreviousData }
  const membersResult = useQuery({ ...membersQuery(scope, projectIds), ...options })
  const statusesResult = useQuery({ ...statusesQuery(scope, projectIds), ...options })
  const releasesResult = useQuery({ ...releasesQuery(scope, projectIds, today), ...options })
  if (!enabled) {
    return {
      members: NO_MEMBERS,
      statuses: NO_STATUSES,
      releases: NO_RELEASES,
      // プロジェクトが無ければ、空の一覧で確定する（「次回」は何にも当たらない）。
      // セッションの確認前は確定させない。確認後に一覧が届くまでの間、空の一覧で
      // 「次回」を解決して取得を始め、届いたところで取り直すことになる。
      releasesSettled: signedIn,
      releasesError: null,
      masterErrors: []
    }
  }
  // 一度取れた一覧の取り直しに失敗した場合、「取れなかった」の案内は次の取り直しの間も
  // 出したままにする（上のエラー表示とは扱いを分ける）。消すと、前の一覧で「当たるマイルストーンが
  // 無い」と条件の見直しを促してしまう。一度も取れていない一覧は、取り直しの間は取得前の扱いに
  // 戻る（TanStack が error を外す）ので、`releasesSettled` が下りて読み込み中の扱いになる。
  const releasesFailure = releasesResult.error
  return {
    members: membersResult.data ?? NO_MEMBERS,
    statuses: statusesResult.data ?? NO_STATUSES,
    releases: releasesResult.data ?? NO_RELEASES,
    /**
     * いまのプロジェクトの組について、リリースの一覧が確定したか。
     *
     * 「次回」がどの日に当たるかは一覧が無いと決まらない。確定する前に課題を取りに行くと、
     * 解決できなかった「次回」を「絞り込みなし」として扱ってしまう。前の組の一覧
     * （placeholder）は確定とみなさない。取れなかった場合は空の一覧で確定させ、
     * 課題の取得を待たせ続けない。
     */
    releasesSettled: releasesResult.isError || (releasesResult.isSuccess && !releasesResult.isPlaceholderData),
    // マイルストーンの一覧を取れなかったことは、課題の取得とは別に伝え続ける。
    releasesError: releasesFailure && !isUnauthorized(releasesFailure) ? toMessage(releasesFailure) : null,
    masterErrors: [shownError(membersResult), shownError(statusesResult), shownError(releasesResult)]
  }
}

/**
 * 画面に出すエラー。取り直している間は出さない。
 *
 * 出したままにすると、同じ文言で再び失敗したときに表示も読み上げも変わらず、
 * 失敗したことが伝わらない。取り直しの間は、前の結果か読み込み中の案内を出す。
 */
function shownError(result: { error: Error | null; isFetching: boolean }): Error | null {
  return result.isFetching ? null : result.error
}

/** ページごとに取る課題の一覧の条件。null は取らない一覧。 */
type PageRequests = {
  gantt: IssuesQuery | null
  milestone: IssuesQuery | null
  period: IssuesQuery | null
}

type IssuesResult = UseQueryResult<IssuesResponse>

/**
 * 表示中のページの課題を取る。ガントは 1 本、サマリーはマイルストーンと期間の 2 本。
 *
 * サマリーの 2 本は並べて取る。片方ずつ待つと、表示までの時間が倍になる。
 * 取らない一覧（null）や、プロジェクトを外したあと（`active` が false）の一覧は、
 * 前の結果が残っていても空として扱う。`ready` が false の間は取りに行かずに待つ。
 */
function useIssuePage(scope: string, onSummary: boolean, requests: PageRequests, active: boolean, ready: boolean) {
  const enabled = active && ready
  const ganttResult = useIssues(scope, requests.gantt, enabled && !onSummary)
  const milestoneResult = useIssues(scope, requests.milestone, enabled && onSummary)
  const periodResult = useIssues(scope, requests.period, enabled && onSummary)

  /** 画面に使う結果。取らない一覧と、別のページのための一覧は null にする。 */
  const use = (shown: boolean, request: IssuesQuery | null, result: IssuesResult) =>
    active && shown && request !== null ? result : null
  const gantt = use(!onSummary, requests.gantt, ganttResult)
  const milestone = use(onSummary, requests.milestone, milestoneResult)
  const period = use(onSummary, requests.period, periodResult)
  const shown = [gantt, milestone, period].filter((result) => result !== null)

  // サマリーからガントへ移ってきたか。移った直後の前の結果は、最後にガントを開いたときのもので、
  // 直前の条件の結果ではない（別の担当者やプロジェクトの課題でありうる）。いまの条件の結果が
  // 届いたら下ろす。描画中に state を合わせるのは、effect で合わせると古い結果を 1 度描くため。
  const [entered, setEntered] = useState({ onSummary, fromSummary: false })
  if (entered.onSummary !== onSummary) {
    setEntered({ onSummary, fromSummary: !onSummary })
  } else if (entered.fromSummary && !ganttResult.isPlaceholderData) {
    setEntered({ onSummary, fromSummary: false })
  }
  /**
   * 前の結果を出さずに、読み込み中と案内する一覧か。
   *
   * サマリーは前の条件の結果を出さない。前の一覧を新しい期間やマイルストーンで数え直すと、
   * 実際より少ない数や 0 / 0 を本物の値のように見せてしまう。ガントは前の条件の結果を
   * 出し続けるが、別のページから移ってきた直後のものは出さない。
   */
  const placeholderHidden = onSummary || entered.fromSummary
  /**
   * 描ける結果がまだ無い（初めての条件を取っている途中や、リリースの一覧を待っている間、
   * 前の結果を出さない一覧を取っている間）。
   *
   * 取れなかった場合は、空の結果とエラーを出すので当たらない。
   */
  const awaiting = shown.some(
    (result) => (result.data === undefined && !result.isError) || (placeholderHidden && result.isPlaceholderData)
  )
  return {
    issues: gantt?.data?.issues ?? NO_ISSUES,
    milestoneIssues: milestone?.data?.issues ?? NO_ISSUES,
    periodIssues: period?.data?.issues ?? NO_ISSUES,
    truncated: shown.some((result) => result.data?.truncated === true),
    noDateTruncated: shown.some((result) => result.data?.noDateTruncated === true),
    awaiting,
    /**
     * 出している結果が、いまの条件で取り終えたものでない（取得中か、前の条件の結果）。
     *
     * サマリーはこの間、内訳を開けないようにする。古い一覧で開くと、結果が届いた時点で
     * 中身が黙って入れ替わるため。
     */
    busy: awaiting || shown.some((result) => result.isFetching || result.isPlaceholderData),
    errors: shown.map(shownError)
  }
}

/**
 * 画面に出すエラーの文言。401 はログイン画面へ戻すので出さない。
 * 同じ文言（複数の取得が同時に当たったレート制限など）は 1 つにまとめる。
 */
function errorMessages(errors: readonly (Error | null)[]): string[] {
  return [...new Set(errors.filter((error) => error !== null && !isUnauthorized(error)).map(toMessage))]
}

/** 画面上部のページ切り替えの見出し。 */
const PAGE_LABELS: Record<ViewMode, string> = {
  gantt: 'ガント',
  summary: 'サマリー'
}

/** 取得を打ち切ったときの案内。リリースで絞るときは期間を問わず取得するため、期間を狭めても縮まない。 */
function truncatedHint(view: ViewMode, inRelease: boolean): string {
  // サマリーのマイルストーンの分は期間に関係なく取るため、期間を狭めても解消しない。
  // どちらの分でも効く、見ているメンバーとプロジェクトを勧める。
  if (view === 'summary') {
    return '見ているメンバーやプロジェクトを絞り込んでください。'
  }
  return inRelease ? 'マイルストーンやプロジェクトを絞り込んでください。' : '期間やプロジェクトを絞り込んでください。'
}

/**
 * 何かを取りに行っている間だけ、操作ボタンの左に出す文言。
 *
 * 要素は常に置いて中身だけを入れ替える。中身ごと差し込むと、ライブリージョンとして
 * 読み上げない支援技術が多い。
 */
function FetchingLabel() {
  return <output className={styles.fetching}>{useIsFetching(INDICATED_FILTERS) > 0 ? '更新中…' : ''}</output>
}

/**
 * 何かを取りに行っている間だけ、チャートの上端に重ねる帯。
 *
 * 支援技術へは「更新中…」の文言で伝えるので、帯そのものは飾りとして扱う。
 */
function FetchingBar() {
  return useIsFetching(INDICATED_FILTERS) > 0 ? (
    <div className={styles.progress} data-testid="fetch-progress" aria-hidden="true" />
  ) : null
}

export default function App() {
  // 描画のたびに作り直すとキャッシュが消えるため、最初の 1 回だけ作る。
  const [queryClient] = useState(createQueryClient)
  return (
    <QueryClientProvider client={queryClient}>
      <CrossGantt />
    </QueryClientProvider>
  )
}

function CrossGantt() {
  const queryClient = useQueryClient()
  const [viewer, setViewer] = useState<Viewer | null>(null)
  /** セッション確認が終わるまでは画面を確定させない。 */
  const [sessionChecked, setSessionChecked] = useState(false)
  /** セッション確認そのものに失敗したときの理由（401 を除く）。 */
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)

  // 初期表示条件はサーバーが `doGet` で受け取ったクエリから復元する。
  // サンドボックス iframe の中からは、利用者が開いた URL は見えない。
  const [initialFilter] = useState<ViewFilter>(() => parseFilter(loadBootstrap().query))
  const [filter, setFilter] = useState<ViewFilter>(initialFilter)
  const [debouncedKeyword, setDebouncedKeyword] = useState(filter.keyword)
  /**
   * 前回の表示条件を IndexedDB から戻し終えたかどうか。
   *
   * 読み出しは非同期なので、終わる前に保存を始めると既定値で上書きしてしまう。
   */
  const [filterRestored, setFilterRestored] = useState(false)

  const { hidden: filterHidden, handleScroll, show: showFilter } = useHideOnScroll()

  /**
   * JST における今日。
   *
   * 画面は開きっぱなしで使われるため、起動時に固定すると日付をまたいだ時点で
   * 「今日」の帯が前日に残り、期限切れの判定まで 1 日ぶんずれる。
   * 定期的に見直し、変わったときだけ差し替える
   * （同じ値を渡した `useState` の更新は再描画を起こさない）。
   */
  const [today, setToday] = useState(() => todayKey())

  useEffect(() => {
    const timer = setInterval(() => setToday(todayKey()), TODAY_CHECK_MS)
    return () => clearInterval(timer)
  }, [])

  /**
   * 表示条件をクエリ文字列に畳んだもの。
   *
   * 表示条件の保存と、認可後に表示条件を復元するための state に使う。
   */
  const filterQuery = useMemo(() => filterToQuery(filter), [filter])

  // リリースと期間はどちらか一方だけにする、壊れた日付を取り込まない、といった決まりは共有層にまとめてある。
  const patchFilter = useCallback((patch: Partial<ViewFilter>) => {
    setFilter((prev) => applyFilterPatch(prev, patch))
  }, [])

  /**
   * 401 を受けたらセッションを捨ててログイン画面へ戻す。
   *
   * 取得結果のキャッシュも捨てる。残すと 401 のエラーを抱えたクエリが残り、
   * 入り直した直後にもう一度ログイン画面へ戻されることになる。
   */
  const handleAuthFailure = useCallback(
    (message: string) => {
      setViewer(null)
      setAuthError(message)
      queryClient.clear()
    },
    [queryClient]
  )

  // --- 認証 ---

  // 認可に失敗した場合の理由はサーバーから渡される。
  useEffect(() => {
    const code = loadBootstrap().authError
    if (code) {
      setAuthError(AUTH_ERROR_MESSAGES.get(code) ?? `ログインに失敗しました（${code}）`)
    }
  }, [])

  const handleLogin = useCallback(
    (space: string) => {
      setAuthError(null)
      saveLastSpace(space)
      try {
        setLoggingIn(true)
        // 認可画面への遷移は最上位フレームを動かすため、クリックと同じ
        // 同期処理の中で行う必要がある。
        startLogin(space, filterQuery)
      } catch (error: unknown) {
        setLoggingIn(false)
        setAuthError(toMessage(error))
      }
    },
    [filterQuery]
  )

  const handleLogout = useCallback(() => {
    const run = async () => {
      try {
        await logout()
      } catch (error: unknown) {
        // ログアウトの失敗は致命的ではないため、画面上はログアウト扱いにする。
        console.warn('logout failed', error)
      }
      setViewer(null)
      setAuthError(null)
      // 取得結果のキャッシュはキーに利用者を含めているが、別スペースの内容を
      // メモリに残しておく理由も無いため捨てる。
      queryClient.clear()
      // アイコンのキャッシュは素のユーザー ID 引きで、スペースをまたいで
      // 使い回すと別スペースの顔写真が出てしまう。ここで捨てる。
      resetIconCache()
      // 別スペース・別アカウントで入り直すと、残っているプロジェクト ID は
      // そのスペースには存在しない。保存済みの条件を読み直せるようにしておく。
      setFilterRestored(false)
      // 表示条件も既定へ戻す。プロジェクト ID も担当者 ID もスペースごとの採番なので、
      // 残したままだと次のログインの `state` に前のスペースの ID が載り、
      // 戻ってきた画面が「参照できないプロジェクト」を要求して 403 になる。
      const initial = defaultFilter()
      setFilter(initial)
      setDebouncedKeyword(initial.keyword)
    }
    void run()
  }, [queryClient])

  // 起動時にセッションの有無を確認する。
  useEffect(() => {
    const controller = new AbortController()
    const run = async () => {
      try {
        setViewer(await getSession(controller.signal))
      } catch (error: unknown) {
        if (isAbort(error)) {
          return
        }
        if (!isUnauthorized(error)) {
          setSessionError(toMessage(error))
        }
        setViewer(null)
      } finally {
        setSessionChecked(true)
      }
    }
    void run()
    return () => controller.abort()
  }, [])

  // --- マスタ取得 ---

  const cacheScope = viewerScope(viewer)
  const signedIn = viewer !== null

  const projectsResult = useQuery({ ...projectsQuery(cacheScope), enabled: signedIn })
  const projects = projectsResult.data ?? NO_PROJECTS

  // --- 表示条件の保存と復元 ---

  // 前回の表示条件を IndexedDB から戻す。共有された URL で開かれたときは
  // そのクエリのほうが利用者の意図に近いので、保存済みの条件より優先する。
  useEffect(() => {
    if (!viewer || filterRestored) {
      return
    }
    if (hasExplicitSelection(initialFilter)) {
      setFilterRestored(true)
      return
    }
    let cancelled = false
    const run = async () => {
      const query = await loadFilterQuery(viewer.space)
      if (cancelled) {
        return
      }
      if (query !== null) {
        // 保存してあるのはクエリ文字列なので、URL 共有とまったく同じ経路で解釈する。
        // 壊れた値や過大な期間はここで正される。
        const restored = parseFilter(query)
        setFilter(restored)
        // キーワードのデバウンス後の値も一緒に合わせる。ここを置き去りにすると、
        // 復元直後にキーワード無しで 1 回取得し、800ms 後にキーワード付きでもう 1 回
        // 取得することになる。Search 区分のリクエストを二重に使い、間は
        // 絞り込まれていない一覧が見えてしまう。
        setDebouncedKeyword(restored.keyword)
      }
      setFilterRestored(true)
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [viewer, filterRestored, initialFilter])

  // 表示条件は変えるたびに保存し、次に開いたときの初期状態にする。
  // 復元より先に書くと既定値で上書きしてしまうため、復元の完了を待つ。
  // アドレスバーの URL も同じ時機に書き換える。そのままブックマークすれば、
  // 朝会のように毎回同じ条件で開きたい画面をいつでも開き直せる。キーワードの
  // 入力 1 文字ごとに親フレームへ書き換えを送らないよう、保存と同じく間を置く。
  useEffect(() => {
    if (!viewer || !filterRestored) {
      return
    }
    const timer = setTimeout(() => {
      void saveFilterQuery(viewer.space, filterQuery)
      replaceAddressQuery(filterQuery)
    }, FILTER_SAVE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [viewer, filterRestored, filterQuery])

  // 依存配列をプリミティブだけで表現するため、配列は 1 つの文字列に畳む。
  // 畳み方と戻し方は共有層の規則をそのまま使う。ステータス名は利用者が
  // 自由に付けられて `,` を含みうるため、素の join では要素が壊れる。
  const projectIdsKey = filter.projectIds.join(',')
  const assigneeIdsKey = filter.assigneeIds.join(',')
  const statusNamesKey = encodeNameList(filter.statusNames)

  const projectIds = useMemo(() => parseIdList(projectIdsKey), [projectIdsKey])
  const hasProjects = signedIn && projectIds.length > 0
  const { members, statuses, releases, releasesSettled, releasesError, masterErrors } = useProjectMasters(
    cacheScope,
    projectIds,
    today,
    signedIn
  )

  // --- キーワードのデバウンス ---

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKeyword(filter.keyword), KEYWORD_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [filter.keyword])

  // --- 課題取得 ---

  // 「次回」は、選択中のプロジェクトにあるリリースの一覧と今日から決まる。
  const releaseDates = useMemo(
    () => resolveReleaseDates(filter.releases, releases, today),
    [filter.releases, releases, today]
  )
  const releaseDatesKey = releaseDates.join(',')
  const onSummary = filter.view === 'summary'

  const summaryTokensKey = summaryTokensKeyOf(filter)
  const summaryReleaseDates = useMemo(
    () => resolveReleaseDates(summaryTokensKey.split(','), releases, today),
    [summaryTokensKey, releases, today]
  )
  const summaryReleaseDatesKey = summaryReleaseDates.join(',')
  const summaryPeriod = useMemo(
    () => resolveSummaryPeriod(filter.summaryFrom, filter.summaryTo, today),
    [filter.summaryFrom, filter.summaryTo, today]
  )
  const membersKey = filter.members.join(',')

  // リリースの一覧を取り終えるまでは「次回」が決まらない。決まる前に取りに行くと、
  // 絞り込みのない取得が走って、すぐに取り直すことになる。サマリーは常に「次回」か日付で数える。
  const releasePending = !releasesSettled && (onSummary || filter.releases.length > 0)
  // 一覧を取り終えても「次回」に当たるリリースが無い。絞り込みを外して全件を出すことはしない。
  const releaseMissing = filter.releases.length > 0 && releasesSettled && releaseDates.length === 0

  const inRelease = releaseDatesKey !== ''
  const {
    from: queryFrom,
    to: queryTo,
    includeClosed: queryClosed,
    includeNoDate: queryNoDate
  } = fetchConditions(filter, today)

  /**
   * 取得条件だけを取り出したオブジェクト。
   *
   * グルーピング軸やズームを変えただけで再取得が走らないよう、
   * 依存はプリミティブに畳んだキーだけで表現している。
   */
  const query = useMemo<IssuesQuery>(
    () => ({
      projectIds: parseIdList(projectIdsKey),
      assigneeIds: parseIdList(assigneeIdsKey),
      statusNames: parseNameList(statusNamesKey),
      from: queryFrom,
      to: queryTo,
      keyword: debouncedKeyword,
      includeClosed: queryClosed,
      includeNoDate: queryNoDate,
      releaseDates: releaseDatesKey === '' ? [] : releaseDatesKey.split(',')
    }),
    [
      projectIdsKey,
      assigneeIdsKey,
      statusNamesKey,
      queryFrom,
      queryTo,
      debouncedKeyword,
      queryClosed,
      queryNoDate,
      releaseDatesKey
    ]
  )

  // 取得する一覧。null は取得しない（当たるマイルストーンが無い）ことを表し、空の一覧として扱う。
  // ページごとに分けて取る。まとめると、ガントを開いているのにサマリーの条件
  // （「次回」の解決など）が変わっただけで取り直すことになる。
  const ganttRequest = releaseMissing ? null : query
  const [milestoneRequest, periodRequest] = useMemo(
    () => summaryQueries(projectIdsKey, membersKey, summaryReleaseDatesKey, summaryPeriod, today),
    [projectIdsKey, membersKey, summaryReleaseDatesKey, summaryPeriod, today]
  )

  // リリースの一覧が確定すれば `releasePending` が下りて取りに行く。
  const page = useIssuePage(
    cacheScope,
    onSummary,
    { gantt: ganttRequest, milestone: milestoneRequest, period: periodRequest },
    hasProjects,
    !releasePending
  )
  const { issues, milestoneIssues, periodIssues, truncated, noDateTruncated, awaiting: awaitingIssues } = page

  // --- 取得状況 ---

  /** 何かを取りに行っている間は、表示を保ったまま進捗の帯と文言を出す。 */
  const fetching = useIsFetching(INDICATED_FILTERS) > 0
  const issuesFetching = useIsFetching(ISSUES_FILTERS) > 0

  // 畳んだ絞り込みを戻すきっかけはスクロールだけなので、課題を取り終えたら表示へ戻す。
  // 取得中にスクロールして畳み、届いた結果が空やスクロールできない高さだと、
  // 絞り込みもページの切り替えも再読込も押せないまま固まるため。
  useEffect(() => {
    if (!issuesFetching) {
      showFilter()
    }
  }, [issuesFetching, showFilter])

  // 失敗は取得ごとに持ち、その取得が次に成功すれば消える。取り直しに失敗しても、
  // 前に取れた結果はそのまま出し続ける（エラーと並べて出す）。
  const queryErrors = [shownError(projectsResult), ...masterErrors, ...page.errors]
  const unauthorized = queryErrors.find(isUnauthorized)
  useEffect(() => {
    if (unauthorized) {
      handleAuthFailure(unauthorized.message)
    }
  }, [unauthorized, handleAuthFailure])
  const messages = errorMessages(queryErrors)

  // リリースで絞るときは期間を持たないため、リリースの課題がすべて入る範囲を描く。
  // 「次回」が決まる前や当たるリリースが無いときも、今日を含む範囲になる。
  const releaseSelected = filter.releases.length > 0
  const timeline = useMemo(
    () => (releaseSelected ? releaseTimelineRange(issues, releaseDates, today) : { from: filter.from, to: filter.to }),
    [releaseSelected, issues, releaseDates, today, filter.from, filter.to]
  )
  const chartFilter = useMemo(
    () => (releaseSelected ? { ...filter, from: timeline.from, to: timeline.to } : filter),
    [releaseSelected, filter, timeline.from, timeline.to]
  )

  // --- 祝日 ---

  // 取れなかったときは祝日の背景が出ないだけなので、画面全体のエラーにはしない。
  const holidaysResult = useQuery({
    ...holidaysQuery(timeline.from, timeline.to),
    enabled: signedIn,
    placeholderData: keepPreviousData
  })
  const holidays = holidaysResult.data ?? NO_HOLIDAYS

  const handleReload = useCallback(() => {
    // アイコンはブラウザ側にも覚えてあるため、捨てないとサーバーだけ
    // 取り直して画面は古いままになる。
    refreshIcons()
    // 新しく参加したプロジェクトや新設のステータスが 30 分ぶん出てこないことのないよう、
    // マスタもサーバーのキャッシュを無視して取り直す。
    void reloadQueries(queryClient)
  }, [queryClient])

  const projectNames = useMemo(() => {
    const map: Record<number, string> = {}
    for (const project of projects) {
      map[project.id] = `${project.projectKey} ${project.name}`
    }
    return map
  }, [projects])

  const releaseMilestones = useMemo(() => {
    const projectKeys = Object.fromEntries(projects.map((project) => [project.id, project.projectKey]))
    return Object.fromEntries(releases.map((release) => [release.dueDate, describeMilestones(release, projectKeys)]))
  }, [projects, releases])
  const releaseMarks = useMemo<ReleaseMark[]>(() => {
    const projectKeys = Object.fromEntries(projects.map((project) => [project.id, project.projectKey]))
    return releases.map((release) => ({
      dueDate: release.dueDate,
      milestones: milestoneLabels(release, projectKeys)
    }))
  }, [projects, releases])

  const filterAreaRef = useRef<HTMLDivElement>(null)
  const handleChartScroll = useCallback(
    (position: ScrollPosition) => handleScroll(position, filterAreaRef.current?.offsetHeight ?? 0),
    [handleScroll]
  )

  // サマリーの名前か内訳の「ガントで開く」を押したら、その担当者で絞ったガントへ移る。担当者が無ければ
  // 見ているメンバー全員で絞る。マイルストーンの内訳ならそのマイルストーンで、期間の内訳ならその期間で絞る。
  // 名前ならガントで選んでいるマイルストーンと期間のまま移る。
  const showGantt = useCallback(
    ({ assigneeId, scope, releaseDate }: GanttTarget) => {
      const base = {
        assigneeIds: assigneeId === null ? parseIdList(membersKey) : [assigneeId],
        view: 'gantt' as const
      }
      // 内訳から移るときは、内訳で数えた課題がガントから抜けないよう、ステータスとキーワードを外して
      // 完了した課題も出す。キーワードは取得へ間を置いて反映するため、その値も合わせて空にする。
      // ガントは子課題のある親課題も行に出すため、内訳より行が多く出ることがある。期間ではさらに、
      // 開始日だけの課題（ガントは今日まで伸ばす）のぶんも増える。
      const sameAsBreakdown = { ...base, statusNames: [], keyword: '', includeClosed: true }
      // 絞り込みが畳まれたままでも押せる、チャートの中からの移動である。条件がキャッシュに
      // 当たると取りに行かずに描くため、取り終えたときに戻すきっかけが来ない。ここで戻す。
      showFilter()
      if (scope === 'release') {
        setDebouncedKeyword('')
        patchFilter({
          ...sameAsBreakdown,
          releases: releaseDate === undefined ? summaryTokensKey.split(',') : [releaseDate]
        })
      } else if (scope === 'period') {
        setDebouncedKeyword('')
        patchFilter({ ...sameAsBreakdown, from: summaryPeriod.from, to: summaryPeriod.to })
      } else {
        patchFilter(base)
      }
    },
    [patchFilter, membersKey, summaryTokensKey, summaryPeriod, showFilter]
  )

  // サマリーで見ているメンバー。名前は一覧が届く前は ID で代える。
  const watchedMembers = useMemo(
    () => filter.members.map((id) => ({ id, name: members.find((member) => member.id === id)?.name ?? `ID ${id}` })),
    [filter.members, members]
  )

  if (!sessionChecked) {
    return <output className={styles.loading}>読み込み中…</output>
  }

  if (!viewer) {
    // セッションの確認そのものに失敗したとき（レート制限など）も、理由を出さずにログインを促すと、
    // ログイン済みの人が原因を知る手立てが無い。
    return (
      <LoginPanel
        initialSpace={loadLastSpace()}
        onSubmit={handleLogin}
        submitting={loggingIn}
        error={authError ?? sessionError}
      />
    )
  }

  return (
    <div className={styles.app}>
      {/*
       * 上に積むほどガントの高さが削られるため、ページの切り替えと操作ボタンを 1 段にまとめ、
       * 絞り込みと一緒に畳む。チャートを下へ読み進めている間は枠ごと畳み、
       * 上へ戻したら出す。畳んでいる間は inert にして、見えない入力へ
       * フォーカスが移らないようにする。ログイン先のスペースと利用者名は、
       * それを確かめたくなる唯一の場面であるログアウトボタンの説明に持たせる。
       */}
      <div ref={filterAreaRef} className={styles.filterArea} data-hidden={filterHidden} inert={filterHidden}>
        <div className={styles.filterInner}>
          <div className={styles.topBar}>
            <nav className={styles.pages} aria-label="ページ">
              {(Object.keys(PAGE_LABELS) as ViewMode[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={styles.pageTab}
                  aria-current={value === filter.view ? 'page' : undefined}
                  onClick={() => patchFilter({ view: value })}
                >
                  {PAGE_LABELS[value]}
                </button>
              ))}
            </nav>
            <div className={styles.actions}>
              <FetchingLabel />
              {/* 取得の間に押しても、同じ取得を重ねて Backlog のレート制限を削るだけなので止める。 */}
              <button type="button" className={styles.button} onClick={handleReload} disabled={fetching}>
                再読込
              </button>
              <button
                type="button"
                className={styles.button}
                onClick={handleLogout}
                title={`${viewer.space} / ${viewer.name} からログアウト`}
              >
                ログアウト
              </button>
            </div>
          </div>
          <FilterBar
            filter={filter}
            onChange={patchFilter}
            projects={projects}
            members={members}
            statuses={statuses}
            releases={releases}
            today={today}
          />
        </div>
      </div>

      {messages.map((message) => (
        <p key={message} className={styles.error} role="alert">
          {message}
        </p>
      ))}

      {truncated ? (
        <output className={styles.warning}>
          件数が多いため一部のみ表示しています。{truncatedHint(filter.view, inRelease)}
        </output>
      ) : null}

      {/*
       * 日付未設定の課題は日付条件なしで走査して絞り込むため、対象はプロジェクトの
       * 全課題になる。打ち切りの案内を上と同じにすると「期間を絞り込んでください」と
       * 言うことになるが、期間を変えてもこの走査は縮まない。別の案内にする。
       */}
      {noDateTruncated ? (
        <output className={styles.warning}>
          日付未設定の課題は新しいものから一部のみ拾っています。プロジェクトを絞り込んでください。
        </output>
      ) : null}

      {/*
       * 取得中も表示中の内容はそのまま見せ、スクロールと絞り込みも止めない（止めるのは
       * 再読込ボタンと、サマリーの欄とカードだけ）。新しい結果が届いた時点で差し替える。
       * 取得中であることは上端の帯で示し、条件を変えた直後に「何も起きていない」ように
       * 見えるのを防ぐ。aria-busy は付けない。支援技術によっては付いている間の中身を
       * 読ませなくなり、取得中も読めて操作できるという方針と食い違う。取得中は「更新中…」で伝える。
       */}
      <div className={styles.chart}>
        <FetchingBar />
        {filter.projectIds.length === 0 ? (
          <div className={styles.empty}>
            <p>プロジェクトを 1 つ以上選択してください。</p>
          </div>
        ) : awaitingIssues ? (
          // 空のガントは「表示できる課題がありません」と出して条件の見直しを促し、
          // 空のサマリーは 0 件の進み具合を本物の値のように見せてしまう。
          <div className={styles.empty}>
            <p>課題を読み込んでいます…</p>
          </div>
        ) : filter.view === 'summary' ? (
          <ProgressSummary
            milestoneIssues={milestoneIssues}
            periodIssues={periodIssues}
            releaseDates={summaryReleaseDates}
            nextRelease={summaryTokensKey === NEXT_RELEASE}
            period={summaryPeriod}
            // リリースの一覧を待っている間は「次回」が決まっていないだけなので、
            // 期間の一覧がキャッシュから出ていても「マイルストーンが無い」とは言わない。
            loading={page.busy || releasePending}
            today={today}
            releaseMilestones={releaseMilestones}
            members={watchedMembers}
            onShowGantt={showGantt}
            onScrollPosition={handleChartScroll}
            releasesFailed={releasesError !== null}
            projectNames={projectNames}
            releaseMarks={releaseMarks}
            zoom={filter.zoom}
            loadHolidays={getHolidays}
          />
        ) : (
          <GanttChart
            issues={issues}
            filter={chartFilter}
            today={today}
            projectNames={projectNames}
            holidays={holidays}
            onScrollPosition={handleChartScroll}
            releaseDates={releaseDates}
            releaseMilestones={releaseMilestones}
            releaseMarks={releaseMarks}
            releasesFailed={releasesError !== null}
            loading={page.busy}
          />
        )}
      </div>
    </div>
  )
}
