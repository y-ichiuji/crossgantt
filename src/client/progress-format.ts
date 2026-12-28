import type { ProgressStats } from '../shared/gantt'

/** 完了の割合（%）。進捗の棒の幅に使う。 */
export function percentOf(progress: ProgressStats): number {
  return progress.total > 0 ? Math.round((progress.closed / progress.total) * 100) : 0
}

/** 押せる進み具合の読み上げ名。名前を差し替えると中身の件数が読まれなくなるため、件数も含める。 */
export function progressLabel(label: string, progress: ProgressStats): string {
  return `${label}（完了 ${progress.closed} / 全 ${progress.total}）`
}
