/**
 * クライアントとサーバーで共有する型定義。
 */

/** ガントチャート描画用に正規化した課題。 */
export type GanttIssue = {
  id: number
  issueKey: string
  summary: string
  url: string
  projectId: number
  projectKey: string
  assigneeId: number | null
  assigneeName: string | null
  statusId: number
  statusName: string
  statusColor: string | null
  isClosed: boolean
  /** yyyy-MM-dd 形式。未設定の場合は null。 */
  startDate: string | null
  /** yyyy-MM-dd 形式。未設定の場合は null。 */
  dueDate: string | null
  estimatedHours: number | null
  actualHours: number | null
  parentIssueId: number | null
  milestoneNames: string[]
  /**
   * 付いているマイルストーンの期限日のうち、いちばん早いもの（yyyy-MM-dd）。
   * 期限の設定されたマイルストーンが無ければ null。
   *
   * 課題自身に開始日も期限日も無いときだけ、この日で表示する。
   */
  milestoneDueDate: string | null
  /**
   * 付いているマイルストーンの期限日（yyyy-MM-dd）を、重複を除いて昇順に並べたもの。
   *
   * プロジェクトをまたいで期限日が同じマイルストーンを 1 つの「リリース」として扱うため、
   * リリースでの絞り込みとグルーピングはこの値で行う。期限の無いマイルストーンは含まない。
   */
  releaseDates: string[]
  categoryNames: string[]
}

/** プロジェクト選択肢。 */
export type ProjectSummary = {
  id: number
  projectKey: string
  name: string
}

/** 担当者選択肢。 */
export type MemberSummary = {
  id: number
  name: string
}

/**
 * ステータス選択肢。複数プロジェクトで同名・別 ID のステータスが存在しうるため、
 * 名前で束ねたうえで対応する ID 群を保持する。
 */
export type StatusGroup = {
  name: string
  color: string | null
  ids: number[]
  isClosed: boolean
}

/** 接続中のユーザー情報。 */
export type Viewer = {
  id: number
  userId: string | null
  name: string
  space: string
}

/**
 * リリース 1 つぶん。期限日が同じマイルストーンをプロジェクトをまたいで束ねたもの。
 */
export type ReleaseSummary = {
  /** yyyy-MM-dd */
  dueDate: string
  /** この日に期限を迎えるマイルストーン。プロジェクト ID → 名前の順に並ぶ。 */
  milestones: { projectId: number; name: string }[]
  /**
   * 期限を過ぎたのに、完了していない課題が残っているか。
   *
   * 「次回」はこれが立ったリリースも含めて解決する。終わらないまま期限を過ぎたリリースこそ
   * 朝会で共有したいのに、期限日だけで決めると次のリリースへ飛んで画面から消えるため。
   * 期限が今日以降のものと、確かめる数の上限を超えた古いものは false。
   */
  unfinished: boolean
}

/**
 * ガント行のグルーピング軸。
 *
 * `milestone` はマイルストーンの名前で、`release` はマイルストーンの期限日で束ねる。
 */
export type GroupBy = 'assignee' | 'project' | 'milestone' | 'category' | 'release'

/** タイムラインのズームレベル。 */
export type Zoom = 'day' | 'week' | 'month'

/** 画面の表示形式。ガントチャートか、見ているメンバーの進み具合を並べるサマリーか。 */
export type ViewMode = 'gantt' | 'summary'

/** 表示条件。URL クエリパラメータと 1:1 で対応する。 */
export type ViewFilter = {
  projectIds: number[]
  assigneeIds: number[]
  statusNames: string[]
  /**
   * yyyy-MM-dd。リリースを選んでいるときは空文字。
   *
   * リリースと期間はどちらか一方だけを持つ（`shared/filter.ts` の `applyFilterPatch`）。
   */
  from: string
  /** yyyy-MM-dd。リリースを選んでいるときは空文字。 */
  to: string
  keyword: string
  /**
   * グルーピング軸。大項目を先頭に、中項目・小項目と続く。
   *
   * 1 つ以上・重複なし・`MAX_GROUP_DEPTH` 段以内であることを
   * `parseGroupBy`（`shared/filter.ts`）が保証する。
   */
  groupBy: GroupBy[]
  zoom: Zoom
  includeClosed: boolean
  includeNoDate: boolean
  /**
   * 絞り込むリリース。`next`（今日以降で最も近いリリースと、期限を過ぎても終わっていないリリース）か、リリースの期限日（yyyy-MM-dd）。
   *
   * 空なら絞り込まない。`next` は表示するたびに選び直すため、同じ URL のまま
   * 毎週の朝会で次のリリースを開ける。
   */
  releases: string[]
  view: ViewMode
  /**
   * サマリーで見ているメンバー（担当者 ID）。空なら課題のある担当者を全員出す。
   *
   * ガントの担当者の絞り込み（`assigneeIds`）とは別に持つ。サマリーから 1 人を選んで
   * ガントへ移っても、見ているメンバーの組が崩れないようにするため。
   */
  members: number[]
  /**
   * サマリーで数えるリリース。値の形は `releases` と同じで、空なら `next` として扱う。
   *
   * サマリーはリリースと期間を同時に並べるため、ガントの `releases` / `from` / `to` とは別に持つ。
   */
  summaryReleases: string[]
  /** サマリーで数える期間の開始日（yyyy-MM-dd）。空なら今日を含む週（土曜〜金曜）。 */
  summaryFrom: string
  /** サマリーで数える期間の終了日（yyyy-MM-dd）。`summaryFrom` と必ずそろって空になる。 */
  summaryTo: string
}

/**
 * 課題取得に影響する条件だけを取り出したもの。
 *
 * グルーピング軸とズームはクライアント側だけで完結するため含めない。
 * これらを含めてしまうと、表示を切り替えただけで再取得が走ってしまう。
 */
export type IssuesQuery = Pick<
  ViewFilter,
  'projectIds' | 'assigneeIds' | 'statusNames' | 'from' | 'to' | 'keyword' | 'includeClosed' | 'includeNoDate'
> & {
  /**
   * 絞り込むリリースの期限日（yyyy-MM-dd）。`next` は解決済み。
   *
   * 空でなければ、表示期間に関係なくこれらの日に期限を迎えるマイルストーンの課題を
   * 完了したものも含めてすべて取得する。
   */
  releaseDates: string[]
}

/** /api/issues のレスポンス。 */
export type IssuesResponse = {
  issues: GanttIssue[]
  /** 表示期間に重なる課題をページング上限で打ち切った場合 true。 */
  truncated: boolean
  /**
   * 日付未設定の課題の走査を打ち切った場合 true。
   *
   * この走査は日付条件なしで取得してから絞るため、対象はプロジェクトの全課題に
   * なる。`truncated` と同じ扱いにすると「期間を絞り込んでください」と案内して
   * しまうが、期間を変えてもこの走査は縮まない。案内を分けるために別に持つ。
   */
  noDateTruncated: boolean
  /** Backlog へ実際に投げたリクエスト数。 */
  requestCount: number
  fetchedAt: string
}

/** 祝日 1 日分。 */
export type Holiday = {
  /** yyyy-MM-dd */
  dateKey: string
  name: string
}

/** API エラーレスポンスの本文。 */
export type ApiErrorBody = {
  error: string
  detail?: string
}

/**
 * API 呼び出し 1 回の結果。
 *
 * `google.script.run` の失敗ハンドラに渡る例外はメッセージが加工され、
 * 状態コードのような付加情報も落ちる。そのため成否はこの形で包んで返す。
 */
export type ApiEnvelope =
  | { ok: true; data: unknown }
  | { ok: false; status: number; error: string; detail: string | null }

/**
 * 画面の起動時にサーバーから渡す設定。
 *
 * Apps Script の Web アプリはサンドボックス iframe の中で動くため、
 * 表示中の URL からは何も読み取れない。初期表示条件は
 * ここでサーバーから受け取る。
 */
export type Bootstrap = {
  /**
   * Web アプリの URL（/exec）。取得できない場合は空文字。
   *
   * 共有用の URL を組み立てるために渡していたが、URL 共有の機能を廃止したため
   * クライアントでは使っていない。
   */
  webAppUrl: string
  /** 初期表示条件のクエリ文字列（`?` は含まない）。 */
  query: string
  /** OAuth のクライアント ID とシークレットが設定済みかどうか。 */
  configured: boolean
  clientId: string
  /** Backlog に登録したリダイレクト URI。 */
  redirectUri: string
  /** 認可リクエストの state に載せる、払い出し済みの nonce。 */
  nonce: string
  /** 直前の認可が失敗した場合の理由コード。 */
  authError: string | null
}
