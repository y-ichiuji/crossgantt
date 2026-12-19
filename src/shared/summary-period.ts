/**
 * サマリーの「週」にまつわる純粋なロジック。
 *
 * サマリーの週は土曜に始まり金曜に終わる。金曜で区切ると、その週に終える予定だった課題の
 * 進み具合を、週の最後の稼働日まで含めて 1 つの週として読めるため。
 *
 * クライアントとサーバーの両方のバンドルへ入りうるため、片側にしか無い API は使わない。
 */

import { addDays, dayOfWeek, diffDays } from './date'
import { formatMonthDay, formatRange } from './release'

/** 週の始まりの曜日（0=日曜 〜 6=土曜）。 */
const WEEK_START_DAY = 6

export type Period = { from: string; to: string }

/** その日を含む週（土曜〜金曜）。 */
export function summaryWeek(dateKey: string): Period {
  const back = (dayOfWeek(dateKey) - WEEK_START_DAY + 7) % 7
  const from = addDays(dateKey, -back)
  return { from, to: addDays(from, 6) }
}

/**
 * サマリーが数える期間。指定が無ければ（`from` が空なら）今日を含む週。
 *
 * 絞り込みの欄に出す期間と、集計する期間を同じ規則で決めるため、ここにまとめる。
 */
export function resolveSummaryPeriod(from: string, to: string, today: string): Period {
  return from === '' ? summaryWeek(today) : { from, to }
}

/**
 * 期間の開始日を含む週から、`weeks` 週ずらした週。
 *
 * 月単位など週でない期間を出しているときも、まず開始日を含む週にそろえてからずらす。
 */
export function shiftWeek(period: Period, weeks: number): Period {
  return summaryWeek(addDays(summaryWeek(period.from).from, weeks * 7))
}

/** 今日から見た週の呼び名。ちょうど今週・先週・来週でなければ null。 */
export function relativeWeekLabel(period: Period, today: string): '今週' | '先週' | '来週' | null {
  const current = summaryWeek(today)
  if (period.to !== addDays(period.from, 6) || summaryWeek(period.from).from !== period.from) {
    return null
  }
  const weeks = diffDays(current.from, period.from) / 7
  if (weeks === 0) {
    return '今週'
  }
  if (weeks === -1) {
    return '先週'
  }
  return weeks === 1 ? '来週' : null
}

/**
 * 期間の見出し。
 *
 * 今週・先週・来週は呼び名に月日を添え（`今週 12/12（土）〜12/18（金）`）、それ以外は
 * 年付きの日付で書く（`2026/11/28（土） 〜 2026/12/4（金）`）。
 */
export function describePeriod(period: Period, today: string): { label: string; title: string } {
  const relative = relativeWeekLabel(period, today)
  if (relative) {
    return { label: relative, title: `${formatMonthDay(period.from)}〜${formatMonthDay(period.to)}` }
  }
  return { label: '期間', title: formatRange(period.from, period.to) }
}
