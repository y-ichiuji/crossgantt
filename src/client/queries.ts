/**
 * サーバーから取る情報のキャッシュと再取得の決まり（TanStack Query）。
 *
 * 取得結果はクエリキーごとにブラウザ側でも覚えておき、一度見た条件へ戻ったときは
 * サーバーへ問い合わせずに即座に描く。`google.script.run` の 1 回はサーバー側の
 * キャッシュに当たっても 1 秒前後かかるため、ここで省ける往復は体感に直結する。
 *
 * 祝日を除くどのキーにも、見ている利用者（スペースと利用者 ID）を含める。プロジェクト ID も
 * ユーザー ID もスペースごとの採番なので、入り直した別アカウントへ前の人の結果を
 * 出さないためである。ログアウトと 401 ではキャッシュごと捨てているが、捨て忘れる経路が
 * 増えても別の人の結果が出ないよう、キーの側でも分けておく。
 */

import { hashKey, QueryClient, queryOptions, skipToken } from '@tanstack/react-query'
import type { QueryKey } from '@tanstack/react-query'

import type { IssuesQuery, Viewer } from '../shared/types'
import { getHolidays, getIssues, getMembers, getProjects, getReleases, getStatuses } from './api'

/**
 * マスタ情報（プロジェクト・担当者・ステータス・リリース）を取り直すまでの時間。
 * サーバー側のキャッシュ（`src/server/api.ts` の `MASTER_TTL`）と揃える。
 * これより短くしても、サーバーのキャッシュから同じ内容が返るだけで往復が増える。
 *
 * 表示していない組のぶんも同じ時間だけ残す（`gcTime`）。既定の 5 分のままだと、
 * プロジェクトの組を行き来したときに 30 分を待たずに取り直すことになる。
 */
const MASTER_STALE_MS = 30 * 60 * 1000

/** 表示していない期間の祝日を覚えておく時間。 */
const HOLIDAYS_GC_MS = 24 * 60 * 60 * 1000

/** 課題を取り直すまでの時間。理由はマスタと同じで、サーバーの `ISSUES_TTL` と揃える。 */
const ISSUES_STALE_MS = 3 * 60 * 1000

/**
 * 再読込ボタンでサーバーのキャッシュも無視して取り直す対象の印。
 *
 * 祝日は再読込の対象にしない。内容が変わらないうえ、サーバー側に無視する手段も無い。
 */
const RELOAD_TARGET = { reload: true }

function isReloadTarget(query: { meta?: Record<string, unknown> }): boolean {
  return query.meta?.reload === true
}

/** 課題の取得すべてに当たる絞り込み。取得中かどうかを課題に限って見るときに使う。 */
export const ISSUES_FILTERS = { queryKey: ['issues'] }

/**
 * 画面に「更新中」と出す取得の絞り込み。再読込の対象と同じく、祝日は数えない。
 *
 * 祝日は期間が変わるたびに裏で取るだけで、取れなくても背景が出ないだけである。
 * 数えると、そのたびに再読込ボタンが押せなくなり、止める理由（同じ取得を重ねない）にも当たらない。
 */
export const INDICATED_FILTERS = { predicate: isReloadTarget }

/**
 * 次の 1 回だけサーバーのキャッシュを無視して取るクエリ（`queryHash`）。
 *
 * 取得関数へ渡す引数はクエリキーから決まるため、再読込のときだけ `refresh=1` を
 * 付けたい事情をキーに混ぜると、別のキャッシュとして扱われてしまう。代わりに
 * 再読込の直前に印を付け、取得関数が自分の印を 1 回だけ読み捨てる。
 * 取得が走るクエリにしか印を付けないため、次の無関係な取得へ持ち越されることはない。
 *
 * QueryClient ごとに分けて持つ。テストは描画のたびに新しいクライアントを作る。
 */
const pendingRefresh = new WeakMap<QueryClient, Set<string>>()

function refreshSet(client: QueryClient): Set<string> {
  let set = pendingRefresh.get(client)
  if (!set) {
    set = new Set()
    pendingRefresh.set(client, set)
  }
  return set
}

/** このクエリに再読込の印が付いていれば、外して true を返す。 */
function takeRefresh(client: QueryClient, queryKey: QueryKey): boolean {
  return pendingRefresh.get(client)?.delete(hashKey(queryKey)) ?? false
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // 失敗の多くはレート制限か権限で、間を置かずに繰り返しても同じ結果になるうえ、
        // レート制限なら残りの回数をさらに削る。失敗はそのまま利用者に見せる。
        retry: false,
        // 画面は開きっぱなしで使われ、タブを行き来するたびに取り直すと Backlog の
        // レート制限を無駄に使う。取り直すのは再読込ボタンと、古くなった条件を開いたときだけ。
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        // 既定の 'online' は、ブラウザがオフラインと判断している間の取得を失敗させずに止める。
        // 止まった取得は取得中にも数えられず、帯もエラーも出ないまま反応が無くなる。
        // `google.script.run` は fetch ではないため、失敗はそのまま利用者に見せる。
        networkMode: 'always'
      }
    }
  })
}

/**
 * 表示中のクエリをサーバーのキャッシュも無視して取り直す。
 *
 * いま表示していない条件のキャッシュは古い扱いにするだけで、次に開いたときに取り直す。
 */
export async function reloadQueries(client: QueryClient): Promise<void> {
  const set = refreshSet(client)
  // 印を付けるのは、この直後に取り直しが走るクエリだけ（`invalidateQueries` が
  // 取り直す対象と同じ条件）。無効なクエリに付けると、有効になった最初の取得まで残る。
  // `active` は有効な observer がいるクエリだけで、取得しない（`enabled: false` や `skipToken`）ものは含まない。
  for (const query of client.getQueryCache().findAll({ type: 'active', predicate: isReloadTarget })) {
    set.add(query.queryHash)
  }
  await client.invalidateQueries({ predicate: isReloadTarget })
}

/** キャッシュキーに含める、見ている利用者。 */
export function viewerScope(viewer: Viewer | null): string {
  return viewer ? `${viewer.space}#${viewer.id}` : ''
}

export function projectsQuery(scope: string) {
  return queryOptions({
    queryKey: ['projects', scope],
    queryFn: ({ client, queryKey, signal }) => getProjects(takeRefresh(client, queryKey), signal),
    staleTime: MASTER_STALE_MS,
    gcTime: MASTER_STALE_MS,
    meta: RELOAD_TARGET
  })
}

export function membersQuery(scope: string, projectIds: number[]) {
  return queryOptions({
    queryKey: ['members', scope, projectIds],
    queryFn: ({ client, queryKey, signal }) => getMembers(projectIds, takeRefresh(client, queryKey), signal),
    staleTime: MASTER_STALE_MS,
    gcTime: MASTER_STALE_MS,
    meta: RELOAD_TARGET
  })
}

export function statusesQuery(scope: string, projectIds: number[]) {
  return queryOptions({
    queryKey: ['statuses', scope, projectIds],
    queryFn: ({ client, queryKey, signal }) => getStatuses(projectIds, takeRefresh(client, queryKey), signal),
    staleTime: MASTER_STALE_MS,
    gcTime: MASTER_STALE_MS,
    meta: RELOAD_TARGET
  })
}

/** 期限を過ぎて未完了かは今日で変わるため、日付もキーに含める。 */
export function releasesQuery(scope: string, projectIds: number[], today: string) {
  return queryOptions({
    queryKey: ['releases', scope, projectIds, today],
    queryFn: ({ client, queryKey, signal }) => getReleases(projectIds, today, takeRefresh(client, queryKey), signal),
    staleTime: MASTER_STALE_MS,
    gcTime: MASTER_STALE_MS,
    meta: RELOAD_TARGET
  })
}

/** `query` が null のときは取得しない（当たるマイルストーンが無いなど、取る条件が無い）。 */
export function issuesQuery(scope: string, query: IssuesQuery | null) {
  return queryOptions({
    queryKey: ['issues', scope, query],
    queryFn:
      query === null
        ? skipToken
        : ({ client, queryKey, signal }) => getIssues(query, takeRefresh(client, queryKey), signal),
    staleTime: ISSUES_STALE_MS,
    meta: RELOAD_TARGET
  })
}

/** 祝日は利用者に関係なく、一度取れば変わらない。 */
export function holidaysQuery(from: string, to: string) {
  return queryOptions({
    queryKey: ['holidays', from, to],
    queryFn: ({ signal }) => getHolidays(from, to, signal),
    staleTime: Number.POSITIVE_INFINITY,
    // 表示していない期間のぶんも 1 日は残す。既定の 5 分で捨てると、期間を行き来したときに取り直す。
    // 捨てないままにすると、マイルストーンで絞るたびに範囲の違うキーが増え続ける。
    gcTime: HOLIDAYS_GC_MS
  })
}
