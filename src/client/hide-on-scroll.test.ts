import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useHideOnScroll } from './hide-on-scroll'

/** 絞り込み欄の高さとして渡す値。隠すとこのぶんだけスクロールできる量が減る。 */
const FILTER_HEIGHT = 80

describe('useHideOnScroll', () => {
  function setup() {
    const view = renderHook(() => useHideOnScroll())
    const scrollTo = (scrollTop: number, scrollRange = 1000) =>
      act(() => view.result.current.handleScroll({ scrollTop, scrollRange }, FILTER_HEIGHT))
    return { view, scrollTo }
  }

  it('下へ進めると隠し、少し上へ戻すと表示する', () => {
    const { view, scrollTo } = setup()
    scrollTo(100)
    expect(view.result.current.hidden).toBe(true)

    // 隠れている間に進んだぶんは基準が追従するので、深い位置からでも少し戻せば出る。
    scrollTo(900)
    scrollTo(860)
    expect(view.result.current.hidden).toBe(false)
  })

  it('数 px の揺れでは切り替えない', () => {
    const { view, scrollTo } = setup()
    scrollTo(20)
    expect(view.result.current.hidden).toBe(false)
  })

  it('隠したことでスクロール位置が押し戻されても表示へ戻さない', () => {
    const { view, scrollTo } = setup()
    scrollTo(1000)
    expect(view.result.current.hidden).toBe(true)

    // 枠が伸びてスクロールできる量が減り、ブラウザが位置を詰める。これは利用者の操作ではない。
    scrollTo(920, 920)
    expect(view.result.current.hidden).toBe(true)

    // そのあとの操作は、詰められた位置を基準に測る。
    scrollTo(910, 920)
    expect(view.result.current.hidden).toBe(true)
    scrollTo(880, 920)
    expect(view.result.current.hidden).toBe(false)
  })

  it('隠すと先頭付近まで押し戻されるほどはみ出しが小さいときは隠さない', () => {
    // 隠した瞬間に先頭へ詰められて表示へ戻り、出し入れが繰り返されるのを防ぐ。
    const { view, scrollTo } = setup()
    scrollTo(60, 100)
    expect(view.result.current.hidden).toBe(false)
  })

  it('先頭付近では常に表示する', () => {
    const { view, scrollTo } = setup()
    scrollTo(300)
    scrollTo(0)
    expect(view.result.current.hidden).toBe(false)
  })

  it('内容が入れ替わったら、スクロールが無くても表示へ戻す', () => {
    const { view, scrollTo } = setup()
    scrollTo(300)
    expect(view.result.current.hidden).toBe(true)
    act(() => view.result.current.show())
    expect(view.result.current.hidden).toBe(false)
  })

  it('表示へ戻した直後のスクロールは、元の位置との差で隠し直さない', () => {
    const { view, scrollTo } = setup()
    scrollTo(300)
    act(() => view.result.current.show())
    // 戻す前の基準（300）から測ると隠す量だが、置き直した基準から測る。
    scrollTo(500)
    expect(view.result.current.hidden).toBe(false)
    scrollTo(510)
    expect(view.result.current.hidden).toBe(false)
    scrollTo(540)
    expect(view.result.current.hidden).toBe(true)
  })

  it('縦の位置が変わらなければ切り替えない', () => {
    const { view, scrollTo } = setup()
    scrollTo(300)
    scrollTo(300)
    expect(view.result.current.hidden).toBe(true)
  })
})
