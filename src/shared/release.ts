/**
 * リリース（期限日が同じマイルストーンの束）にまつわる純粋なロジック。
 *
 * クライアントとサーバーの両方のバンドルへ入るため、片側にしか無い API は使わない。
 */

import { dayOfWeek, diffDays, formatShort, isDateKey } from './date'
import type { GanttIssue, ReleaseSummary } from './types'

/** 「今日以降で最も近いリリース」を表す選択値。 */
export const NEXT_RELEASE = 'next'

/**
 * 一度に選べるリリースの数の上限。
 *
 * 選んだ数だけマイルストーン ID を課題検索へ渡すため、URL の長さとページ数に効く。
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

/**
 * 選択値を期限日の一覧へ解決する。
 *
 * `next` は、`available`（選択中のプロジェクトにあるリリースの期限日）のうち
 * 今日以降で最も早いものになる。該当が無ければ何にも解決しない。
 * 日付で選んだものは、一覧に無くてもそのまま残す（共有 URL で開いた直後など、
 * 一覧の取得が済む前でも意味が変わらないようにするため）。
 */
export function resolveReleaseDates(tokens: readonly string[], available: readonly string[], today: string): string[] {
  const dates = new Set<string>()
  for (const token of tokens) {
    if (token === NEXT_RELEASE) {
      const next = available.filter((date) => date >= today).toSorted()[0]
      if (next) {
        dates.add(next)
      }
    } else {
      dates.add(token)
    }
  }
  return [...dates].toSorted()
}

/** `12/9（水）` 形式の表記。 */
export function formatReleaseDate(dateKey: string): string {
  return `${formatShort(dateKey)}（${WEEKDAYS[dayOfWeek(dateKey)]}）`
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
 * リリースに含まれるマイルストーンの表記（`PJA v3.4 ・ PJB 2026.12.1`）。
 *
 * プロジェクトキーが分からないものは名前だけを出す。
 */
export function describeMilestones(release: ReleaseSummary, projectKeys: Record<number, string>): string {
  return release.milestones
    .map(({ projectId, name }) => {
      const key = projectKeys[projectId]
      return key ? `${key} ${name}` : name
    })
    .join(' ・ ')
}

/** 予定時間の表記。小数は 1 桁までに丸める。 */
export function formatHours(hours: number): string {
  return `${Math.round(hours * 10) / 10}h`
}
