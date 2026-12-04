import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { isDateKey, todayKey } from '../shared/date'
import {
  clampRange,
  defaultFilter,
  encodeNameList,
  filterToQuery,
  parseFilter,
  parseIdList,
  parseNameList
} from '../shared/filter'
import { releaseTimelineRange } from '../shared/gantt'
import { describeMilestones, resolveReleaseDates } from '../shared/release'
import type {
  GanttIssue,
  IssuesQuery,
  Holiday,
  MemberSummary,
  ProjectSummary,
  ReleaseSummary as Release,
  StatusGroup,
  ViewFilter,
  Viewer
} from '../shared/types'
import {
  ApiError,
  getHolidays,
  getIssues,
  getMembers,
  getProjects,
  getReleases,
  getSession,
  getStatuses,
  logout,
  startLogin
} from './api'
import { loadBootstrap } from './bootstrap'
import { FilterBar } from './components/FilterBar'
import { GanttChart } from './components/GanttChart'
import { LoginPanel } from './components/LoginPanel'
import { ReleaseSummary } from './components/ReleaseSummary'
import { loadFilterQuery, saveFilterQuery } from './filter-store'
import { useHideOnScroll } from './hide-on-scroll'
import type { ScrollPosition } from './hide-on-scroll'
import { refreshIcons, resetIconCache } from './icons'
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
    filter.view !== base.view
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
  inRelease: boolean,
  today: string
): Pick<IssuesQuery, 'from' | 'to' | 'includeClosed' | 'includeNoDate'> {
  if (inRelease) {
    return { from: today, to: today, includeClosed: false, includeNoDate: false }
  }
  return { from: filter.from, to: filter.to, includeClosed: filter.includeClosed, includeNoDate: filter.includeNoDate }
}

/** 取得を打ち切ったときの案内。リリースで絞るときは期間を問わず取得するため、期間を狭めても縮まない。 */
function truncatedHint(inRelease: boolean): string {
  return inRelease ? 'リリースやプロジェクトを絞り込んでください。' : '期間やプロジェクトを絞り込んでください。'
}

/**
 * サマリーに「絞り込み中」と出す条件の表記。何も絞っていなければ空。
 *
 * 担当者の名前は、一覧が届く前は ID で代える。
 */
function summaryFilterNotes(
  assigneeIds: readonly number[],
  statusNames: readonly string[],
  keyword: string,
  members: readonly MemberSummary[]
): string[] {
  const notes: string[] = []
  if (assigneeIds.length > 0) {
    const names = assigneeIds.map((id) => members.find((member) => member.id === id)?.name ?? `ID ${id}`)
    notes.push(`担当者 ${names.join('、')}`)
  }
  if (statusNames.length > 0) {
    notes.push(`ステータス ${statusNames.join('、')}`)
  }
  if (keyword.trim() !== '') {
    notes.push(`キーワード「${keyword.trim()}」`)
  }
  return notes
}

export default function App() {
  const [viewer, setViewer] = useState<Viewer | null>(null)
  /** セッション確認が終わるまでは画面を確定させない。 */
  const [sessionChecked, setSessionChecked] = useState(false)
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

  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [members, setMembers] = useState<MemberSummary[]>([])
  const [statuses, setStatuses] = useState<StatusGroup[]>([])
  const [releases, setReleases] = useState<Release[]>([])
  /**
   * リリースの一覧を、どのプロジェクトの組について取り終えたか（`projectIds` を `,` で連ねたもの）。
   *
   * 「次回」がどの日に当たるかは一覧が無いと決まらない。取り終える前に課題を取りに行くと、
   * 解決できなかった「次回」を「絞り込みなし」として扱ってしまう。
   */
  const [releasesFor, setReleasesFor] = useState<string | null>(null)
  // サマリーで担当者の表を出しているリリース。サマリーはガントへ移ると外れるため、ここで持つ。
  const [focusedRelease, setFocusedRelease] = useState<string | null>(null)
  const [holidays, setHolidays] = useState<Holiday[]>([])

  const [issues, setIssues] = useState<GanttIssue[]>([])
  const [truncated, setTruncated] = useState(false)
  const [noDateTruncated, setNoDateTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  /**
   * 再読込ボタンを押すたびに増えるカウンタ。
   *
   * これを見る effect は複数あり、どれも「自分が前回走ったときから
   * 増えているか」でキャッシュを無視するかを決める。1 つが読み捨てる形に
   * すると他へ伝わらず、逆に取得が走らなかった回の指定が次へ持ち越される。
   */
  const [reloadToken, setReloadToken] = useState(0)
  const projectsReloadRef = useRef(reloadToken)
  const membersReloadRef = useRef(reloadToken)
  const issuesReloadRef = useRef(reloadToken)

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

  const patchFilter = useCallback((patch: Partial<ViewFilter>) => {
    setFilter((prev) => {
      const next = { ...prev, ...patch }
      // <input type="date"> は消去中や入力途中に空文字を送ってくる。そのまま取り込むと
      // 以降の日付計算が NaN になり、目盛りの生成で toISOString が RangeError を投げて
      // 画面が真っ白になる。妥当な DateKey でなければ直前の値を保つ。
      if (!isDateKey(next.from)) {
        next.from = prev.from
      }
      if (!isDateKey(next.to)) {
        next.to = prev.to
      }
      // 軸が 1 つも無いとグループ行を 1 つも作れず、課題がまるごと消える。
      // 画面は「なし」を選べない作りだが、ここでも直前の値を保つ。
      if (next.groupBy.length === 0) {
        next.groupBy = prev.groupBy
      }
      // 期間が逆転しないように補正する。
      if (next.to < next.from) {
        if (patch.from === undefined) {
          next.from = next.to
        } else {
          next.to = next.from
        }
      }
      // 描画量が現実的な範囲に収まるよう、期間の長さにも上限を設ける。
      const ranged = clampRange(next.from, next.to)
      next.from = ranged.from
      next.to = ranged.to
      return next
    })
  }, [])

  /** 401 を受けたらセッションを捨ててログイン画面へ戻す。 */
  const handleAuthFailure = useCallback((message: string) => {
    setViewer(null)
    setAuthError(message)
  }, [])

  const reportError = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.isUnauthorized) {
        handleAuthFailure(error.message)
        return
      }
      setLoadError(toMessage(error))
    },
    [handleAuthFailure]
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
      setProjects([])
      setMembers([])
      setStatuses([])
      setReleases([])
      setReleasesFor(null)
      setIssues([])
      setTruncated(false)
      setNoDateTruncated(false)
      setAuthError(null)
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
  }, [])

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
        if (!(error instanceof ApiError && error.isUnauthorized)) {
          setLoadError(toMessage(error))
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

  useEffect(() => {
    // 再読込ボタン由来の実行なら、マスタもキャッシュを無視して取り直す。
    // そうしないと、新しく参加したプロジェクトが 30 分ぶん出てこない。
    const bypass = reloadToken !== projectsReloadRef.current
    projectsReloadRef.current = reloadToken
    if (!viewer) {
      return
    }
    const controller = new AbortController()
    const run = async () => {
      try {
        setProjects(await getProjects(bypass, controller.signal))
      } catch (error: unknown) {
        if (!isAbort(error)) {
          reportError(error)
        }
      }
    }
    void run()
    return () => controller.abort()
  }, [viewer, reloadToken, reportError])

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
  // リリースの一覧がどの条件で取ったものか。期限を過ぎて未完了かは今日で変わるため、日付も含める。
  const releasesKey = `${projectIdsKey}@${today}`

  useEffect(() => {
    const bypass = reloadToken !== membersReloadRef.current
    membersReloadRef.current = reloadToken
    if (!viewer || projectIdsKey === '') {
      setMembers([])
      setStatuses([])
      setReleases([])
      setReleasesFor(releasesKey)
      return
    }
    const controller = new AbortController()
    const ids = parseIdList(projectIdsKey)
    const run = async () => {
      try {
        const [memberList, statusList] = await Promise.all([
          getMembers(ids, bypass, controller.signal),
          getStatuses(ids, bypass, controller.signal)
        ])
        setMembers(memberList)
        setStatuses(statusList)
      } catch (error: unknown) {
        if (!isAbort(error)) {
          reportError(error)
        }
      }
    }
    // リリースの一覧は別に取る。まとめて待つと、片方の失敗で取れた側まで捨てることになる。
    const runReleases = async () => {
      try {
        setReleases(await getReleases(ids, today, bypass, controller.signal))
        setReleasesFor(releasesKey)
      } catch (error: unknown) {
        if (!isAbort(error)) {
          reportError(error)
          // 「次回」を解決できないまま課題の取得を待ち続けないよう、空の一覧で確定させる。
          setReleases([])
          setReleasesFor(releasesKey)
        }
      }
    }
    void run()
    void runReleases()
    return () => controller.abort()
    // 担当者とステータスは今日に関係ないが、日付が変わったときに 1 回取り直すだけで、
    // サーバーのキャッシュにも当たるため、effect は分けない。
  }, [viewer, projectIdsKey, today, releasesKey, reloadToken, reportError])

  // --- キーワードのデバウンス ---

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKeyword(filter.keyword), KEYWORD_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [filter.keyword])

  // --- 課題取得 ---

  /**
   * 取得条件だけを取り出したオブジェクト。
   *
   * グルーピング軸やズームを変えただけで再取得が走らないよう、
   * 依存はプリミティブに畳んだキーだけで表現している。
   */
  // 「次回」は、選択中のプロジェクトにあるリリースの一覧と今日から決まる。
  const releaseDates = useMemo(
    () => resolveReleaseDates(filter.releases, releases, today),
    [filter.releases, releases, today]
  )
  const releaseDatesKey = releaseDates.join(',')
  const releasesKnown = releasesFor === releasesKey
  // リリースの一覧を取り終えるまでは「次回」が決まらない。決まる前に取りに行くと、
  // 絞り込みのない取得が走って、すぐに取り直すことになる。
  const releasePending = filter.releases.length > 0 && !releasesKnown
  // 一覧を取り終えても「次回」に当たるリリースが無い。絞り込みを外して全件を出すことはしない。
  const releaseMissing = filter.releases.length > 0 && releasesKnown && releaseDates.length === 0
  // サマリーはリリースを選ぶまで案内だけを出し、課題を使わない。取得して捨てることはしない。
  const summaryIdle = filter.view === 'summary' && filter.releases.length === 0

  const inRelease = releaseDatesKey !== ''
  const {
    from: queryFrom,
    to: queryTo,
    includeClosed: queryClosed,
    includeNoDate: queryNoDate
  } = fetchConditions(filter, inRelease, today)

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

  useEffect(() => {
    // reloadToken は「再読込」ボタンのたびに増える。同じ条件でも取得をやり直すための
    // トリガーであり、キャッシュを無視するのはこのボタン経由のときだけ。
    const bypass = reloadToken !== issuesReloadRef.current
    issuesReloadRef.current = reloadToken

    if (!viewer || query.projectIds.length === 0) {
      setIssues([])
      // 取得結果に付いてくる情報は一緒に下ろす。残したままだと、課題が 1 件も
      // 無い画面で「件数が多いため一部のみ表示しています」と案内し続ける。
      setTruncated(false)
      setNoDateTruncated(false)
      // 取得中に条件が変わってここへ来ることがある。下ろさずに戻ると
      // 読み込み中の表示のまま固まり、再読込ボタンも絞り込みも押せなくなる。
      setLoading(false)
      return
    }
    if (releasePending) {
      // リリースの一覧が届けば `releasePending` が下りて、この effect がもう一度走る。
      setLoading(true)
      return
    }
    if (releaseMissing) {
      setIssues([])
      setTruncated(false)
      setNoDateTruncated(false)
      setLoading(false)
      return
    }
    if (summaryIdle) {
      // 手元の課題は残しておく。ガントへ戻れば `summaryIdle` が下りて、この effect が取り直す。
      setLoading(false)
      return
    }
    const controller = new AbortController()

    const run = async () => {
      setLoading(true)
      setLoadError(null)
      try {
        const response = await getIssues(query, bypass, controller.signal)
        setIssues(response.issues)
        setTruncated(response.truncated)
        setNoDateTruncated(response.noDateTruncated)
      } catch (error: unknown) {
        if (isAbort(error)) {
          return
        }
        reportError(error)
        setIssues([])
        setTruncated(false)
        setNoDateTruncated(false)
      } finally {
        // 中断された場合は後続のリクエストがすでに走っている。ここで下ろすと
        // 読み込み中なのに完了扱いになり、再読込ボタンが押せてしまう。
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    }
    void run()

    return () => controller.abort()
  }, [viewer, query, reloadToken, reportError, releasePending, releaseMissing, summaryIdle])

  // リリースで絞るときは、表示期間の指定に代えて、リリースの課題がすべて入る範囲を描く。
  // 期間はブックマークした URL に作った日のまま残るため、そのままだとバーが描けなくなっていく。
  const timeline = useMemo(
    () => (inRelease ? releaseTimelineRange(issues, releaseDates, today) : { from: filter.from, to: filter.to }),
    [inRelease, issues, releaseDates, today, filter.from, filter.to]
  )
  const chartFilter = useMemo(
    () => (inRelease ? { ...filter, from: timeline.from, to: timeline.to } : filter),
    [inRelease, filter, timeline.from, timeline.to]
  )

  // --- 祝日 ---

  useEffect(() => {
    if (!viewer) {
      setHolidays([])
      return
    }
    const controller = new AbortController()
    const run = async () => {
      try {
        setHolidays(await getHolidays(timeline.from, timeline.to, controller.signal))
      } catch (error: unknown) {
        // 祝日の背景が出ないだけなので、画面全体のエラーにはしない。
        if (!isAbort(error)) {
          setHolidays([])
        }
      }
    }
    void run()
    return () => controller.abort()
  }, [viewer, timeline.from, timeline.to])

  const handleReload = useCallback(() => {
    // アイコンはブラウザ側にも覚えてあるため、捨てないとサーバーだけ
    // 取り直して画面は古いままになる。
    refreshIcons()
    setReloadToken((value) => value + 1)
  }, [])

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
  const releaseLines = useMemo(() => releases.map((release) => release.dueDate), [releases])

  const { hidden: filterHidden, handleScroll } = useHideOnScroll()
  const filterAreaRef = useRef<HTMLDivElement>(null)
  const handleChartScroll = useCallback(
    (position: ScrollPosition) => handleScroll(position, filterAreaRef.current?.offsetHeight ?? 0),
    [handleScroll]
  )

  // サマリーで担当者を選んだら、その担当者で絞ったガントへ移る。
  // 移った先は先頭から表示され、スクロールできない高さだと畳んだ絞り込みを
  // 戻すきっかけが来ないため、先頭へ戻ったものとして表示に戻しておく。
  const showAssigneeGantt = useCallback(
    (assigneeId: number) => {
      patchFilter({ assigneeIds: [assigneeId], view: 'gantt' })
      handleScroll({ scrollTop: 0, scrollRange: 0 }, 0)
    },
    [patchFilter, handleScroll]
  )

  // サマリーに「絞り込み中」と出すための条件の表記。担当者の名前は、一覧が届く前は ID で代える。
  const filterNotes = useMemo(
    () => summaryFilterNotes(filter.assigneeIds, filter.statusNames, filter.keyword, members),
    [filter.assigneeIds, filter.statusNames, filter.keyword, members]
  )
  const clearFilters = useCallback(() => patchFilter({ assigneeIds: [], statusNames: [], keyword: '' }), [patchFilter])

  if (!sessionChecked) {
    return <output className={styles.loading}>読み込み中…</output>
  }

  if (!viewer) {
    return <LoginPanel initialSpace={loadLastSpace()} onSubmit={handleLogin} submitting={loggingIn} error={authError} />
  }

  return (
    <div className={styles.app}>
      {/*
       * 上に積むほどガントの高さが削られるため、見出しや件数は置かず、操作ボタンも
       * 絞り込みの枠へ同居させる。チャートを下へ読み進めている間は枠ごと畳み、
       * 上へ戻したら出す。畳んでいる間は inert にして、見えない入力へ
       * フォーカスが移らないようにする。ログイン先のスペースと利用者名は、
       * それを確かめたくなる唯一の場面であるログアウトボタンの説明に持たせる。
       */}
      <div ref={filterAreaRef} className={styles.filterArea} data-hidden={filterHidden} inert={filterHidden}>
        <div className={styles.filterInner}>
          <FilterBar
            filter={filter}
            onChange={patchFilter}
            projects={projects}
            members={members}
            statuses={statuses}
            releases={releases}
            today={today}
            loading={loading}
            actions={
              <>
                <button type="button" className={styles.button} onClick={handleReload} disabled={loading}>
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
              </>
            }
          />
        </div>
      </div>

      {loadError ? (
        <p className={styles.error} role="alert">
          {loadError}
        </p>
      ) : null}

      {truncated ? (
        <output className={styles.warning}>件数が多いため一部のみ表示しています。{truncatedHint(inRelease)}</output>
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
       * 取得中はチャートの上に覆いをかける。表示中の内容が古いことを
       * 一目で分かるようにし、条件を変えた直後に「何も起きていない」ように
       * 見えるのを防ぐ。
       */}
      <div className={styles.chart}>
        {filter.projectIds.length === 0 ? (
          <div className={styles.empty}>
            <p>プロジェクトを 1 つ以上選択してください。</p>
          </div>
        ) : filter.view === 'summary' ? (
          <ReleaseSummary
            issues={issues}
            releaseDates={releaseDates}
            noSelection={filter.releases.length === 0}
            loading={loading}
            today={today}
            releaseMilestones={releaseMilestones}
            focusedRelease={focusedRelease}
            onFocusRelease={setFocusedRelease}
            onSelectAssignee={showAssigneeGantt}
            filterNotes={filterNotes}
            onClearFilters={clearFilters}
            onScrollPosition={handleChartScroll}
          />
        ) : (
          <GanttChart
            issues={issues}
            filter={chartFilter}
            today={today}
            projectNames={projectNames}
            holidays={holidays}
            loading={loading}
            onScrollPosition={handleChartScroll}
            releaseDates={releaseDates}
            releaseMilestones={releaseMilestones}
            releaseLines={releaseLines}
          />
        )}
        {loading ? (
          <div className={styles.loadingOverlay}>
            <output className={styles.loadingBadge}>
              <span className={styles.spinner} aria-hidden="true" />
              読み込み中…
            </output>
          </div>
        ) : null}
      </div>
    </div>
  )
}
