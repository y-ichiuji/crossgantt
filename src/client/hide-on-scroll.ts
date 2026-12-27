import { useCallback, useRef, useState } from 'react'

/**
 * 向きが変わったと見なすまでに必要な移動量（px）。
 *
 * トラックパッドの慣性や 1 行ぶんの細かな揺れで出し入れを繰り返さないよう、
 * 数 px の行き来は無視する。
 */
const DIRECTION_THRESHOLD_PX = 24

/** この位置より上では常に表示する。先頭へ戻れば必ず条件が見えるようにするため。 */
const TOP_ZONE_PX = 8

/** スクロールコンテナの状態。 */
export type ScrollPosition = {
  scrollTop: number
  /** 縦にスクロールできる量（`scrollHeight - clientHeight`）。 */
  scrollRange: number
}

type HideOnScroll = {
  hidden: boolean
  /**
   * スクロールのたびに呼ぶ。
   *
   * `collapsibleHeight` は隠したときにスクロールコンテナが伸びる量。
   */
  handleScroll: (position: ScrollPosition, collapsibleHeight: number) => void
  /**
   * 表示へ戻す。表示する内容が入れ替わったときに呼ぶ。
   *
   * 戻すきっかけはスクロールだけなので、新しい内容が空だったりスクロールできない
   * 高さだったりすると、隠れたまま操作できなくなる。次のスクロールは基準を置き直す
   * だけにして、戻した直後に元の位置との差で隠し直さないようにする。
   */
  show: () => void
}

/**
 * 下へスクロールしたら隠し、上へ戻したら表示する状態を管理する。
 *
 * 位置そのものではなく「最後に向きが確定した位置」からの移動量で判断する。
 * 隠れている間に下へ進めば基準も一緒に下げるので、どれだけ下にいても
 * 少し上へ戻すだけで表示される。
 */
export function useHideOnScroll(): HideOnScroll {
  const [hidden, setHidden] = useState(false)
  const hiddenRef = useRef(false)
  const anchorRef = useRef(0)
  const rangeRef = useRef<number | null>(null)
  const resetAnchorRef = useRef(false)

  const handleScroll = useCallback(({ scrollTop, scrollRange }: ScrollPosition, collapsibleHeight: number) => {
    const update = (next: boolean) => {
      anchorRef.current = scrollTop
      if (hiddenRef.current !== next) {
        hiddenRef.current = next
        setHidden(next)
      }
    }

    const previousRange = rangeRef.current
    rangeRef.current = scrollRange

    if (scrollTop <= TOP_ZONE_PX) {
      update(false)
      return
    }
    if (resetAnchorRef.current) {
      resetAnchorRef.current = false
      anchorRef.current = scrollTop
      return
    }
    // 出し入れやウィンドウの伸縮でコンテナの高さが変わると、末尾付近では
    // ブラウザがスクロール位置を押し戻す。これを「上へ戻した」と読むと再び表示し、
    // 枠が縮んでまた隠す、という往復が止まらなくなる。範囲が変わった回は
    // 利用者の操作ではないものとして、基準を置き直すだけにする。
    if (previousRange !== null && previousRange !== scrollRange) {
      anchorRef.current = scrollTop
      return
    }

    const delta = scrollTop - anchorRef.current
    if (delta > DIRECTION_THRESHOLD_PX) {
      // 隠すと伸びたぶんだけスクロールできる量が減る。先頭付近まで押し戻されると
      // 上の判定で即座に表示へ戻ってしまうため、余裕が残るときだけ隠す。
      if (hiddenRef.current || scrollRange - collapsibleHeight > TOP_ZONE_PX + DIRECTION_THRESHOLD_PX) {
        update(true)
      }
    } else if (delta < -DIRECTION_THRESHOLD_PX) {
      update(false)
    } else if (hiddenRef.current ? delta > 0 : delta < 0) {
      // 確定済みの向きへさらに進んだぶんは基準を追従させ、折り返しを測れるようにする。
      anchorRef.current = scrollTop
    }
  }, [])

  const show = useCallback(() => {
    if (hiddenRef.current) {
      resetAnchorRef.current = true
      hiddenRef.current = false
      setHidden(false)
    }
  }, [])

  return { hidden, handleScroll, show }
}
