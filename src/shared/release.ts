/**
 * リリース（期限日が同じマイルストーンの束）にまつわる純粋なロジック。
 *
 * クライアントとサーバーの両方のバンドルへ入るため、片側にしか無い API は使わない。
 */

import { dayOfWeek, diffDays, formatShort, isDateKey } from './date'
import type { GanttIssue, ReleaseSummary } from './types'

/** 「今日以降で最も近いリリースと、期限を過ぎても終わっていないリリース」を表す選択値。 */
export const NEXT_RELEASE = 'next'

/**
 * 一度に選べるリリースの数の上限。
 *
 * 選んだ数だけマイルストーン ID を課題検索へ渡す。URL に収まる組へ分けて問い合わせるため、問い合わせの数とページ数に効く。
 */
export const MAX_RELEASES = 20

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const

/**
 * リリースの選択値を解釈する。
 *
 * `next` と DateKey だけを残し、重複を除く。`next` を先頭に、日付は昇順に並べる。
 * 共有 URL は人の手で編集されうるため、知らない値は黙って落とす。
 */
export function parseReleaseTokens(values: readonly string[]): string[] {
  const dates = new Set<string>()
  let next = false
  for (const raw of values) {
    const value = raw.trim()
    if (value === NEXT_RELEASE) {
      next = true
    } else if (isDateKey(value)) {
      dates.add(value)
    }
  }
  const sorted = [...dates].toSorted()
  return (next ? [NEXT_RELEASE, ...sorted] : sorted).slice(0, MAX_RELEASES)
}

/** 「次回」の解決に使うリリースの情報。 */
type ReleaseState = Pick<ReleaseSummary, 'dueDate' | 'unfinished'>

/**
 * 「次回」に当たる期限日。昇順に並べる。
 *
 * 今日以降で最も早いリリースと、期限を過ぎたのに完了していない課題が残っているリリース。
 * 終わらないまま期限を過ぎたリリースこそ朝会で共有したいものなので、次のリリースへ
 * 飛ばして画面から消すことはしない。
 */
export function nextReleaseDates(available: readonly ReleaseState[], today: string): string[] {
  const upcoming = available
    .map((release) => release.dueDate)
    .filter((date) => date >= today)
    .toSorted()[0]
  const dates = available
    .filter((release) => release.unfinished && release.dueDate < today)
    .map((release) => release.dueDate)
  return (upcoming ? [...dates, upcoming] : dates).toSorted()
}

/**
 * 選択値を期限日の一覧へ解決する。
 *
 * `next` は `nextReleaseDates` のとおり、`available`（選択中のプロジェクトにあるリリース）
 * から決まる。該当が無ければ何にも解決しない。
 * 日付で選んだものは、一覧に無くてもそのまま残す（共有 URL で開いた直後など、
 * 一覧の取得が済む前でも意味が変わらないようにするため）。
 */
export function resolveReleaseDates(
  tokens: readonly string[],
  available: readonly ReleaseState[],
  today: string
): string[] {
  const dates = new Set<string>()
  for (const token of tokens) {
    if (token === NEXT_RELEASE) {
      for (const date of nextReleaseDates(available, today)) {
        dates.add(date)
      }
    } else {
      dates.add(token)
    }
  }
  return [...dates].toSorted()
}

/**
 * `2026/12/9（水）` 形式の表記。
 *
 * リリースは年をまたいで選べるため、年も付ける。絞り込みの選択肢・見出し・カード・目盛りで
 * 同じ表記にそろえ、同じリリースが別のものに見えないようにする。
 */
export function formatReleaseDate(dateKey: string): string {
  return `${dateKey.slice(0, 4)}/${formatMonthDay(dateKey)}`
}

/** `12/9（水）` 形式の、年を省いた表記。今週・先週・来週のように年が明らかな見出しに使う。 */
export function formatMonthDay(dateKey: string): string {
  return `${formatShort(dateKey)}（${WEEKDAYS[dayOfWeek(dateKey)]}）`
}

/** 期間の表記（`2026/12/1（火） 〜 2026/12/31（木）`）。サマリーの期間の見出しに使う。 */
export function formatRange(from: string, to: string): string {
  return `${formatReleaseDate(from)} 〜 ${formatReleaseDate(to)}`
}

/** リリースまでの日数の表記。過ぎていれば超過日数を出す。 */
export function formatDaysLeft(today: string, dateKey: string): string {
  const days = diffDays(today, dateKey)
  if (days === 0) {
    return '今日'
  }
  return days > 0 ? `あと ${days} 日` : `${-days} 日超過`
}

/**
 * レビュー待ちとみなすステータス名か。
 *
 * ステータス名はプロジェクトごとに付けられるため、完全一致ではなく
 * 「レビュー」か「review」（英字の大文字小文字は問わない）を含むかで見分ける。
 */
export function isReviewStatus(statusName: string): boolean {
  return statusName.includes('レビュー') || statusName.toLowerCase().includes('review')
}

/** 完了していない、レビュー待ちの課題か。 */
export function isAwaitingReview(issue: GanttIssue): boolean {
  return !issue.isClosed && isReviewStatus(issue.statusName)
}

/**
 * リリースに含まれるマイルストーンを 1 つずつ表記したもの（`PJA v3.4`）。
 *
 * プロジェクトキーが分からないものは名前だけを出す。
 */
export function milestoneLabels(release: ReleaseSummary, projectKeys: Readonly<Record<number, string>>): string[] {
  return release.milestones.map(({ projectId, name }) => {
    const key = projectKeys[projectId]
    return key ? `${key} ${name}` : name
  })
}

/** リリースに含まれるマイルストーンを 1 行に並べた表記（`PJA v3.4 ・ PJB 2026.12.1`）。 */
export function describeMilestones(release: ReleaseSummary, projectKeys: Readonly<Record<number, string>>): string {
  return milestoneLabels(release, projectKeys).join(' ・ ')
}

/** 予定時間の表記。小数は 1 桁までに丸める。 */
export function formatHours(hours: number): string {
  return `${Math.round(hours * 10) / 10}h`
}

/**
 * 選んだリリースに当たるマイルストーンが無いときの案内。
 *
 * ガントとサマリーの両方で出す。片方だけ直して食い違わないよう、文言はここにまとめる。
 */
export const RELEASE_MISSING_MESSAGE = '選んだ期限日に当たるマイルストーンがありません。'
export const RELEASE_MISSING_HINT =
  '「次回」は今日以降で最も近い期限日のマイルストーンと、期限を過ぎても完了していない課題が残るマイルストーンです。プロジェクトやマイルストーンの選択を見直してください。'

/**
 * マイルストーンの一覧を取得できず、選んだ期限日に当たるものを決められないときの案内。
 *
 * 原因は通信やサーバー側にあるため、選択の見直しを促す `RELEASE_MISSING_HINT` は出さない。
 */
export const RELEASE_UNKNOWN_MESSAGE = 'マイルストーンの一覧を取得できなかったため、課題を数えられません。'
export const RELEASE_UNKNOWN_HINT = 'しばらくしてから「再読込」を押してください。'
