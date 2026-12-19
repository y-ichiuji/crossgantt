import { afterEach, describe, expect, it, vi } from 'vitest'

import { queryToParams, replaceAddressQuery } from './url-sync'

type Carrier = { google?: unknown }

afterEach(() => {
  delete (window as unknown as Carrier).google
})

describe('queryToParams', () => {
  it('キーと値を復号して組にする', () => {
    expect(queryToParams('projects=100,200&keyword=a%20b%26c&release=next&closed=1')).toEqual({
      projects: '100,200',
      keyword: 'a b&c',
      release: 'next',
      closed: '1'
    })
  })

  it('名前の中の区切りの退避は残す', () => {
    // `\,` は 1 つの名前の中の `,`。ここで崩すとステータス名が 2 つに割れる。
    expect(queryToParams(`statuses=${encodeURIComponent(String.raw`A\,B,C`)}`)).toEqual({
      statuses: String.raw`A\,B,C`
    })
  })

  it('空のクエリは空の組になる', () => {
    expect(queryToParams('')).toEqual({})
  })
})

describe('replaceAddressQuery', () => {
  it('Apps Script の history があれば、復号した値でクエリを置き換える', () => {
    const replace = vi.fn()
    ;(window as unknown as Carrier).google = { script: { history: { replace } } }

    replaceAddressQuery('projects=100&release=next')

    expect(replace).toHaveBeenCalledWith(null, { projects: '100', release: 'next' })
  })

  it('Apps Script の外では何もしない', () => {
    expect(() => replaceAddressQuery('projects=100')).not.toThrow()
  })
})
