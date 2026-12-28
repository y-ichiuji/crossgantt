import type { ProgressStats } from '../../shared/gantt'
import { formatHours } from '../../shared/release'

import styles from './ProgressBadges.module.css'

/** 残りの件数を大きく、完了 / 全体を添えて出す。サマリーのカードと内訳で同じ見た目にする。 */
export function ProgressCount({ progress }: { progress: ProgressStats }) {
  return (
    <span className={styles.count}>
      <strong>{progress.remaining}</strong>
      <span>件 残り</span>
      <span className={styles.total}>
        完了 {progress.closed} / 全 {progress.total}
      </span>
    </span>
  )
}

/** 遅延・レビュー待ち・残り予定のバッジ。遅延とレビュー待ちは 1 件以上のときだけ出す。 */
export function ProgressBadges({ progress }: { progress: ProgressStats }) {
  const missing = progress.missingEstimates > 0 ? `（未入力 ${progress.missingEstimates}）` : ''
  return (
    <span className={styles.badges}>
      {progress.overdue > 0 ? <span className={styles.overdue}>遅延 {progress.overdue}</span> : null}
      {progress.awaitingReview > 0 ? (
        <span className={styles.review}>レビュー待ち {progress.awaitingReview}</span>
      ) : null}
      {/* 完了していない課題だけの合計。全体の見積もりと読まれないよう「残り」と付ける。 */}
      <span className={styles.plain}>
        残り予定 {formatHours(progress.estimatedHours)}
        {missing}
      </span>
    </span>
  )
}
