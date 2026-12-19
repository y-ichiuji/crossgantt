/**
 * 表示条件（ViewFilter）と URL クエリ文字列の相互変換。
 *
 * クエリ付きの URL（以前に共有されたリンクやブックマーク）で開いたときの条件の復元と、
 * IndexedDB への保存の両方がこの形を使う。
 *
 * このモジュールはクライアントとサーバーの両方のバンドルへ入るため、
 * `URLSearchParams` のような片側にしか無い API は使わず、クエリ文字列の
 * 組み立てと分解も `encodeURIComponent` だけで行う（`shared/oauth.ts` と同じ方針）。
 */

import { addDays, addMonths, diffDays, endOfMonth, isDateKey, startOfMonth, todayKey } from './date'
import { parseReleaseTokens } from './release'
import { summaryWeek } from './summary-period'
import type { GroupBy, ViewFilter, ViewMode, Zoom } from './types'

const GROUP_BY_VALUES = new Set<GroupBy>(['assignee', 'project', 'milestone', 'category', 'release'])
const ZOOM_VALUES: Zoom[] = ['day', 'week', 'month']
const VIEW_VALUES: ViewMode[] = ['gantt', 'summary']

/**
 * グルーピング軸の最大段数（大項目・中項目・小項目）。
 *
 * 深くするほど見出し行が増えて課題そのものが見えなくなるため、
 * 画面として意味のあるところで止める。
 */
export const MAX_GROUP_DEPTH = 3

/** グルーピング軸を 1 つも指定しなかった場合の既定。 */
const DEFAULT_GROUP_BY: GroupBy[] = ['project']

/** サマリーの期間を指定していないとき。今日を含む週として扱う。 */
const NO_RANGE_SUMMARY = { summaryFrom: '', summaryTo: '' } as const

/**
 * 表示期間の最大日数（両端を含む）。
 *
 * タイムラインは日ズームで 1 日につき目盛りとバンドの DOM を作るため、
 * 期間を無制限にすると `?from=1970-01-01&to=2999-12-31` のような共有 URL
 * 1 つでブラウザが数百万ノードを生成して固まる。サーバー側の課題取得
 * （最大 25 ページ × 4 クエリ）にとっても現実的な上限が要る。
 */
export const MAX_RANGE_DAYS = 366 * 5

/** 表示期間を「from <= to」かつ最大日数以内に収める。 */
export function clampRange(from: string, to: string): { from: string; to: string } {
  const ordered = to < from ? from : to
  if (diffDays(from, ordered) + 1 <= MAX_RANGE_DAYS) {
    return { from, to: ordered }
  }
  return { from, to: addDays(from, MAX_RANGE_DAYS - 1) }
}

/** 既定の表示期間は「今月 1 日 〜 3 か月後の末日」。初回の取得件数を抑える狙いがある。 */
export function defaultRange(now: number = Date.now()): { from: string; to: string } {
  const today = todayKey(now)
  return { from: startOfMonth(today), to: endOfMonth(addMonths(today, 3)) }
}

export function defaultFilter(now: number = Date.now()): ViewFilter {
  const { from, to } = defaultRange(now)
  return {
    projectIds: [],
    assigneeIds: [],
    statusNames: [],
    from,
    to,
    keyword: '',
    groupBy: [...DEFAULT_GROUP_BY],
    zoom: 'day',
    includeClosed: false,
    includeNoDate: false,
    releases: [],
    view: 'gantt',
    members: [],
    summaryReleases: [],
    ...NO_RANGE_SUMMARY
  }
}

/**
 * カンマ区切りの ID リストを解釈する。
 *
 * クライアント（URL クエリ）とサーバー（API クエリ）は同じ表現をやり取りするため、
 * 解釈の規則はここ 1 か所に置く。片側だけ変えると、共有された URL と
 * 実際に描画される内容が食い違う。
 */
export function parseIdList(value: string | null | undefined): number[] {
  if (!value) {
    return []
  }
  const ids = value
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((id) => Number.isSafeInteger(id) && id > 0)
  return [...new Set(ids)].toSorted((a, b) => a - b)
}

/**
 * 壊れた百分率記法でも例外にしない `decodeURIComponent`。
 *
 * 共有 URL は人の手で編集されうるため、`%` 単独のような値が届く。
 * 例外を投げると表示条件の復元ごと失敗してしまう。
 */
function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * 名前のリストを 1 つの値へ畳む。
 *
 * ID と違って名前は利用者が自由に付けられるため、区切り文字の `,` を
 * 含みうる。要素の中の `,` は `\,` に、`\` 自体は `\\` に置き換えて
 * 区切りと区別する。
 *
 * 百分率記法ではなく逆斜線を使うのは、この値が復号を 1 回だけ通る経路を
 * 渡るため。共有 URL は Apps Script が `doGet` で受け取る時点で 1 度復号され、
 * `toQueryString` が組み直して画面へ渡る。百分率記法で区切りを隠していると、
 * その最初の復号で要素の中の `,` と区切りの `,` が見分けられなくなる。
 * 逆斜線なら復号を通っても形が変わらない。
 */
export function encodeNameList(names: string[]): string {
  return names
    .map((name) =>
      name
        .split('\\')
        .join(String.raw`\\`)
        .split(',')
        .join(String.raw`\,`)
    )
    .join(',')
}

/**
 * `encodeNameList` が畳んだ値を名前のリストへ戻す。
 *
 * 受け取るのは百分率記法をすでに解いた値。クエリ文字列から読む場合は
 * `parseFilter` が、API のパラメータから読む場合はそのまま渡す。
 */
export function parseNameList(value: string | null | undefined): string[] {
  if (!value) {
    return []
  }
  const names: string[] = []
  let current = ''
  let escaped = false
  for (const character of value) {
    if (escaped) {
      current += character
      escaped = false
      continue
    }
    if (character === '\\') {
      escaped = true
      continue
    }
    if (character === ',') {
      names.push(current)
      current = ''
      continue
    }
    current += character
  }
  names.push(current)
  return [...new Set(names.map((name) => name.trim()).filter((name) => name.length > 0))]
}

function parseDate(value: string | undefined, fallback: string): string {
  return value && isDateKey(value) ? value : fallback
}

function parseEnum<T extends string>(value: string | undefined, allowed: T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

/**
 * カンマ区切りのグルーピング軸を解釈する。
 *
 * 単一の軸しか持たなかった頃の `group=project` も 1 段として読めるため、
 * 共有済みの URL と保存済みの表示条件はそのまま使い続けられる。
 *
 * 知らない軸・重複・上限を超えた段は落とす。同じ軸で 2 段に分けても
 * 下の段は必ず 1 グループだけになり、見出しが増えるだけで意味がない。
 * 1 つも残らなければ既定へ戻す（軸が空だと 1 行も描けなくなるため）。
 */
function parseGroupBy(value: string | null | undefined, fallback: GroupBy[] = DEFAULT_GROUP_BY): GroupBy[] {
  if (!value) {
    return [...fallback]
  }
  const axes: GroupBy[] = []
  for (const part of value.split(',')) {
    const axis = part.trim() as GroupBy
    if (GROUP_BY_VALUES.has(axis) && !axes.includes(axis)) {
      axes.push(axis)
    }
    if (axes.length === MAX_GROUP_DEPTH) {
      break
    }
  }
  return axes.length > 0 ? axes : [...fallback]
}

/**
 * クエリ文字列をキーと値へ分解する。値は百分率記法のまま返す。
 *
 * 復号は項目ごとの解釈に任せる。同じキーが複数あれば最初の 1 つを採る。
 *
 * キーは共有 URL 由来、つまり誰でも書ける値なので、素のオブジェクトではなく
 * `Map` に入れる。オブジェクトだと `__proto__` や `constructor` といった
 * キーがプロトタイプ側へ届き、後から読む値が入れ替わりうる。
 */
function parseQuery(query: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const part of query.split('&')) {
    if (part === '') {
      continue
    }
    const separator = part.indexOf('=')
    const rawKey = separator === -1 ? part : part.slice(0, separator)
    const rawValue = separator === -1 ? '' : part.slice(separator + 1)
    const key = decodeComponent(rawKey)
    if (!values.has(key)) {
      // 以前は `URLSearchParams` が組み立てていたため、空白が `+` の
      // 保存済みクエリが残っている。`+` そのものは必ず `%2B` になるので、
      // ここで空白へ戻しても元の値を壊さない。
      values.set(key, rawValue.split('+').join(' '))
    }
  }
  return values
}

/** クエリ文字列をキーと復号済みの値へ分解する。分解の規則は `parseQuery` と同じ。 */
export function decodeQuery(query: string): Map<string, string> {
  const decoded = new Map<string, string>()
  for (const [key, value] of parseQuery(query)) {
    decoded.set(key, decodeComponent(value))
  }
  return decoded
}

/** `1` / `true` を真として解釈する。未指定なら fallback。 */
export function parseBool(value: string | null | undefined, fallback: boolean): boolean {
  if (value === null || value === undefined) {
    return fallback
  }
  return value === '1' || value === 'true'
}

/** URL クエリ文字列から表示条件を復元する。不正な値は既定値にフォールバックする。 */
export function parseFilter(query: string, now: number = Date.now()): ViewFilter {
  const base = defaultFilter(now)
  const values = parseQuery(query)
  const decoded = (key: string): string | undefined => {
    const value = values.get(key)
    return value === undefined ? undefined : decodeComponent(value)
  }
  const releases = parseReleaseTokens(decoded('release')?.split(',') ?? [])
  // 期間の逆転と過大な期間はここで正す。以降の描画・取得処理は、リリースを選んでいなければ
  // 「有効な DateKey で from <= to、かつ上限日数以内」を前提にしてよい。
  // リリースと期間はどちらか一方だけを持つ。両方入った URL（以前のブックマーク）は
  // リリースを採る。毎週の「次回」のブックマークが、そのまま次のリリースを開くようにするため。
  const { from, to } =
    releases.length > 0
      ? NO_RANGE
      : clampRange(parseDate(decoded('from'), base.from), parseDate(decoded('to'), base.to))
  return {
    // `URLSearchParams` が書いた保存済みクエリでは `,` が `%2C` になっている。
    // 復号してから解釈すれば、新旧どちらの形でも読める。
    projectIds: parseIdList(decoded('projects')),
    assigneeIds: parseIdList(decoded('assignees')),
    statusNames: parseNameList(decoded('statuses')),
    from,
    to,
    keyword: decoded('keyword')?.trim() ?? '',
    groupBy: parseGroupBy(decoded('group'), base.groupBy),
    zoom: parseEnum(decoded('zoom'), ZOOM_VALUES, base.zoom),
    includeClosed: parseBool(decoded('closed'), base.includeClosed),
    includeNoDate: parseBool(decoded('nodate'), base.includeNoDate),
    releases,
    view: parseEnum(decoded('view'), VIEW_VALUES, base.view),
    members: parseIdList(decoded('members')),
    summaryReleases: parseReleaseTokens(decoded('srelease')?.split(',') ?? []),
    ...parseSummaryRange(decoded('sfrom'), decoded('sto'))
  }
}

/** リリースを選んでいるときの期間。リリースと期間はどちらか一方だけを持つ。 */
const NO_RANGE = { from: '', to: '' } as const

/**
 * サマリーの期間を解釈する。
 *
 * 両端がそろって読めるときだけ採り、片方でも欠けたり壊れたりしていれば指定なし（今週）に戻す。
 * 片側だけを既定で補うと、開いた日によって期間の意味が変わってしまう。
 */
function parseSummaryRange(
  from: string | undefined,
  to: string | undefined
): Pick<ViewFilter, 'summaryFrom' | 'summaryTo'> {
  if (!typedDate(from) || !typedDate(to)) {
    return NO_RANGE_SUMMARY
  }
  const range = clampRange(from, to)
  return { summaryFrom: range.from, summaryTo: range.to }
}

/** 日付として受け取れる値か。`<input type="date">` は消去中や入力途中に空文字を送ってくる。 */
function typedDate(value: string | undefined): value is string {
  return value !== undefined && isDateKey(value)
}

/**
 * 表示条件に変更を当てた結果を返す。
 *
 * リリースと期間はどちらか一方だけを持つ。リリースを選べば期間を空にし、日付を入れれば
 * リリースを外す。両方を効かせると、同じ課題がどちらの条件で出ているのか読めなくなる。
 *
 * - 日付として読めない値は直前の値を保つ。そのまま取り込むと以降の日付計算が NaN になり、
 *   目盛りの生成で toISOString が RangeError を投げて画面が真っ白になる
 * - リリースも期間も無くなったら、空いた日付を既定の期間で埋める。描く範囲も集計する範囲も
 *   無い状態は作らない
 * - 期間の逆転と過大な期間は `clampRange` と同じく正す
 */
export function applyFilterPatch(prev: ViewFilter, patch: Partial<ViewFilter>, now: number = Date.now()): ViewFilter {
  const next = { ...prev, ...patch, ...patchSummaryRange(prev, patch, now) }
  // 軸が 1 つも無いとグループ行を 1 つも作れず、課題がまるごと消える。
  // 画面は「なし」を選べない作りだが、ここでも直前の値を保つ。
  if (next.groupBy.length === 0) {
    next.groupBy = prev.groupBy
  }
  if (patch.releases !== undefined && patch.releases.length > 0) {
    return { ...next, ...NO_RANGE }
  }
  const dateTyped = typedDate(patch.from) || typedDate(patch.to)
  next.from = typedDate(patch.from) ? patch.from : prev.from
  next.to = typedDate(patch.to) ? patch.to : prev.to
  if (dateTyped) {
    next.releases = []
  }
  if (next.releases.length > 0) {
    return { ...next, ...NO_RANGE }
  }
  return { ...next, ...fillRange(next.from, next.to, typedDate(patch.from), defaultRange(now)) }
}

/**
 * サマリーの期間に変更を当てる。
 *
 * サマリーはリリースと期間を同時に並べるため、ガントと違って片方を入れてももう片方を空にしない。
 *
 * - 両端をそろって空で送るのは「今週」に戻す操作として扱う
 * - 日付として読めない値は直前の値を保つ（`<input type="date">` は消去中に空文字を送ってくる）
 * - 片方だけ入れたら、空いた側を今日を含む週で埋める
 * - 結果が今日を含む週と同じなら、指定なしに戻す
 */
function patchSummaryRange(
  prev: ViewFilter,
  patch: Partial<ViewFilter>,
  now: number
): Pick<ViewFilter, 'summaryFrom' | 'summaryTo'> {
  if (patch.summaryFrom === undefined && patch.summaryTo === undefined) {
    return { summaryFrom: prev.summaryFrom, summaryTo: prev.summaryTo }
  }
  if (patch.summaryFrom === '' && patch.summaryTo === '') {
    return NO_RANGE_SUMMARY
  }
  const { summaryFrom: typedFrom, summaryTo: typedTo } = patch
  const from = typedDate(typedFrom) ? typedFrom : prev.summaryFrom
  const to = typedDate(typedTo) ? typedTo : prev.summaryTo
  if (from === '' && to === '') {
    return NO_RANGE_SUMMARY
  }
  const thisWeek = summaryWeek(todayKey(now))
  const range = fillRange(from, to, typedDate(typedFrom), summaryFillBase(from, to, thisWeek))
  // 今週と同じ期間になったら（週のボタンで戻った、日付を手で入れたのどちらでも）指定を外す。
  // 日付を残すと、そのブックマークが翌週も同じ週を開いてしまう。
  if (range.from === thisWeek.from && range.to === thisWeek.to) {
    return NO_RANGE_SUMMARY
  }
  return { summaryFrom: range.from, summaryTo: range.to }
}

/**
 * サマリーの期間の空いた側を埋める週。
 *
 * 今週で埋めるのが基本だが、入れた日付が今週を越えると逆転して 1 日に縮んでしまう。
 * そのときは入れた日付を含む週で埋める（来週の土曜を開始に入れたら、来週の金曜まで）。
 */
function summaryFillBase(
  from: string,
  to: string,
  thisWeek: { from: string; to: string }
): { from: string; to: string } {
  return {
    from: to !== '' && to < thisWeek.from ? summaryWeek(to).from : thisWeek.from,
    to: from !== '' && from > thisWeek.to ? summaryWeek(from).to : thisWeek.to
  }
}

/**
 * 空いた日付を既定の期間で埋め、逆転と過大な期間を正す。
 *
 * 逆転したときは動かした側を優先し、もう片方をそろえる。
 */
function fillRange(
  from: string,
  to: string,
  fromMoved: boolean,
  base: { from: string; to: string }
): { from: string; to: string } {
  const start = from === '' ? base.from : from
  const end = to === '' ? base.to : to
  if (end >= start) {
    return clampRange(start, end)
  }
  return fromMoved ? clampRange(start, start) : clampRange(end, end)
}

/** 表示条件を URL クエリ文字列へ書き出す。既定値と同じ項目は省略する。 */
export function filterToQuery(filter: ViewFilter, now: number = Date.now()): string {
  const base = defaultFilter(now)
  const parts: string[] = []
  const set = (key: string, value: string): void => {
    parts.push(`${key}=${encodeURIComponent(value)}`)
  }

  // ID の一覧は数字と `,` だけなので符号化しない。`%2C` に置き換えると
  // 同じ内容でも 3 倍の長さになり、URL の 2KB 制限や `state` の長さ上限へ
  // 早く届いてしまう。
  if (filter.projectIds.length > 0) {
    parts.push(`projects=${filter.projectIds.join(',')}`)
  }
  if (filter.assigneeIds.length > 0) {
    parts.push(`assignees=${filter.assigneeIds.join(',')}`)
  }
  if (filter.statusNames.length > 0) {
    set('statuses', encodeNameList(filter.statusNames))
  }
  // 表示期間は既定値と一致していても必ず書き出す。既定値は「今日」を基準に
  // 計算されるため、省略すると URL の意味が開いた日によって変わってしまい、
  // 共有した相手（や日をまたいだ自分のブックマーク）が別の期間を見ることになる。
  // リリースを選んでいるときは期間を持たない（開始日と終了日はそろって空になる）ため、書き出さない。
  if (filter.from !== '') {
    set('from', filter.from)
    set('to', filter.to)
  }
  if (filter.keyword) {
    set('keyword', filter.keyword)
  }
  // 軸の名前は英小文字だけなので、ID の一覧と同じく符号化しない。
  if (filter.groupBy.join(',') !== base.groupBy.join(',')) {
    parts.push(`group=${filter.groupBy.join(',')}`)
  }
  if (filter.zoom !== base.zoom) {
    set('zoom', filter.zoom)
  }
  if (filter.includeClosed !== base.includeClosed) {
    set('closed', filter.includeClosed ? '1' : '0')
  }
  if (filter.includeNoDate !== base.includeNoDate) {
    set('nodate', filter.includeNoDate ? '1' : '0')
  }
  // `next` と日付だけなので、ID の一覧と同じく符号化しない。
  if (filter.releases.length > 0) {
    parts.push(`release=${filter.releases.join(',')}`)
  }
  if (filter.view !== base.view) {
    set('view', filter.view)
  }
  return [...parts, ...summaryQueryParts(filter)].join('&')
}

/**
 * サマリーの項目をクエリへ書き出す。どれも数字・`next`・日付だけなので符号化しない。
 *
 * 期間は指定したときだけ書き出す。指定が無ければ開いた日の週を見るのが意図した使い方
 * （毎週同じ URL で「今週」を開く）なので、ガントの期間とは扱いが逆になる。
 */
function summaryQueryParts(filter: ViewFilter): string[] {
  const parts: string[] = []
  if (filter.members.length > 0) {
    parts.push(`members=${filter.members.join(',')}`)
  }
  if (filter.summaryReleases.length > 0) {
    parts.push(`srelease=${filter.summaryReleases.join(',')}`)
  }
  if (filter.summaryFrom !== '') {
    parts.push(`sfrom=${filter.summaryFrom}`, `sto=${filter.summaryTo}`)
  }
  return parts
}
