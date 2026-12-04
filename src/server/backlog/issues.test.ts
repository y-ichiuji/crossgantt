import { describe, expect, it } from 'vitest'

import { createFetcherStub, jsonResponse } from '../test-utils'
import type { BacklogIssue } from './api-types'
import { BacklogClient } from './client'
import {
  buildDateQueries,
  fetchGanttIssues,
  isClosedStatus,
  MAX_PAGES_FOR_NO_DATE,
  MAX_URL_LENGTH,
  normalizeIssue
} from './issues'
import type { FetchIssuesParams } from './issues'

const SPACE = 'example.backlog.jp'

function makeRawIssue(overrides: Partial<BacklogIssue> = {}): BacklogIssue {
  return {
    id: 1,
    projectId: 100,
    issueKey: 'PJA-1',
    summary: '課題',
    status: { id: 1, projectId: 100, name: '未対応', color: '#ed8077', displayOrder: 1000 },
    assignee: { id: 10, userId: 'yamada', name: '山田太郎' },
    startDate: '2026-08-31T15:00:00Z',
    dueDate: '2026-09-14T15:00:00Z',
    estimatedHours: 8,
    actualHours: null,
    parentIssueId: null,
    milestone: [
      {
        id: 5,
        projectId: 100,
        name: 'v1.0',
        startDate: null,
        releaseDueDate: null,
        archived: false
      }
    ],
    category: [{ id: 7, projectId: 100, name: '設計', displayOrder: 0 }],
    ...overrides
  }
}

describe('isClosedStatus', () => {
  it('既定の完了ステータス ID を完了とみなす', () => {
    expect(isClosedStatus({ id: 4, name: 'なにか' })).toBe(true)
  })

  it('名称でも判定する', () => {
    expect(isClosedStatus({ id: 42, name: '完了' })).toBe(true)
    expect(isClosedStatus({ id: 42, name: 'Closed' })).toBe(true)
    expect(isClosedStatus({ id: 42, name: ' closed ' })).toBe(true)
  })

  it('それ以外は未完了', () => {
    expect(isClosedStatus({ id: 1, name: '未対応' })).toBe(false)
    expect(isClosedStatus({ id: 5, name: 'レビュー中' })).toBe(false)
  })
})

describe('buildDateQueries', () => {
  it('重なり条件・期限日条件・開始日条件の 3 本を作る', () => {
    const queries = buildDateQueries('2026-09-01', '2026-09-30')
    expect(queries).toEqual([
      { startDateUntil: '2026-09-30', dueDateSince: '2026-09-01' },
      { dueDateSince: '2026-09-01', dueDateUntil: '2026-09-30' },
      { startDateSince: '2026-09-01', startDateUntil: '2026-09-30' }
    ])
  })
})

describe('normalizeIssue', () => {
  it('Backlog のレスポンスを描画用に整形する', () => {
    const issue = normalizeIssue(SPACE, { 100: 'PJA' }, makeRawIssue())
    expect(issue).toMatchObject({
      id: 1,
      issueKey: 'PJA-1',
      url: 'https://example.backlog.jp/view/PJA-1',
      projectKey: 'PJA',
      assigneeName: '山田太郎',
      isClosed: false,
      startDate: '2026-09-01',
      dueDate: '2026-09-15',
      estimatedHours: 8,
      milestoneNames: ['v1.0'],
      categoryNames: ['設計']
    })
  })

  it('マイルストーンの期限日はいちばん早いものを残す', () => {
    const version = { projectId: 100, startDate: null, archived: false }
    const issue = normalizeIssue(
      SPACE,
      {},
      makeRawIssue({
        milestone: [
          { ...version, id: 5, name: 'v1.1', releaseDueDate: '2026-10-30T15:00:00Z' },
          { ...version, id: 6, name: 'v1.0', releaseDueDate: '2026-09-29T15:00:00Z' },
          { ...version, id: 7, name: '未定', releaseDueDate: null }
        ]
      })
    )
    expect(issue.milestoneDueDate).toBe('2026-09-30')
  })

  it('リリース日はマイルストーンの期限日を重複なく昇順に並べ、期限の無いものは除く', () => {
    const version = { projectId: 100, startDate: null, archived: false }
    const issue = normalizeIssue(
      SPACE,
      {},
      makeRawIssue({
        milestone: [
          { ...version, id: 5, name: 'v1.1', releaseDueDate: '2026-10-30T15:00:00Z' },
          { ...version, id: 6, name: 'v1.0', releaseDueDate: '2026-09-29T15:00:00Z' },
          { ...version, id: 7, name: 'v1.0-hotfix', releaseDueDate: '2026-09-29T15:00:00Z' },
          { ...version, id: 8, name: '未定', releaseDueDate: null }
        ]
      })
    )
    expect(issue.releaseDates).toEqual(['2026-09-30', '2026-10-31'])
  })

  it('期限のあるマイルストーンが無ければ期限日は null', () => {
    expect(normalizeIssue(SPACE, {}, makeRawIssue()).milestoneDueDate).toBeNull()
    expect(normalizeIssue(SPACE, {}, makeRawIssue({ milestone: null })).milestoneDueDate).toBeNull()
  })

  it('プロジェクトキーが未知なら課題キーから導出する', () => {
    const issue = normalizeIssue(SPACE, {}, makeRawIssue({ issueKey: 'ABC-DEF-42' }))
    expect(issue.projectKey).toBe('ABC-DEF')
  })

  it('担当者・マイルストーン・カテゴリが無くても壊れない', () => {
    const issue = normalizeIssue(SPACE, {}, makeRawIssue({ assignee: null, milestone: null, category: null }))
    expect(issue.assigneeId).toBeNull()
    expect(issue.assigneeName).toBeNull()
    expect(issue.milestoneNames).toEqual([])
    expect(issue.categoryNames).toEqual([])
  })

  it('カテゴリが複数あればすべて残す', () => {
    const issue = normalizeIssue(
      SPACE,
      {},
      makeRawIssue({
        category: [
          { id: 7, projectId: 100, name: '設計', displayOrder: 0 },
          { id: 8, projectId: 100, name: '実装', displayOrder: 1 }
        ]
      })
    )
    expect(issue.categoryNames).toEqual(['設計', '実装'])
  })
})

/** URL に応じた応答を返すクライアントを作る。 */
function createClient(handler: (url: URL) => unknown) {
  const stub = createFetcherStub((request) => jsonResponse(handler(new URL(request.url))))
  return { stub, client: new BacklogClient({ space: SPACE, accessToken: 'key', fetcher: stub.fetcher }) }
}

/** 取得条件の既定値。テストごとに必要な項目だけ上書きする。 */
function params(overrides: Partial<FetchIssuesParams> = {}): FetchIssuesParams {
  return {
    projectIds: [100],
    assigneeIds: [],
    statusIds: [],
    from: '2026-09-01',
    to: '2026-09-30',
    keyword: '',
    includeNoDate: false,
    milestoneIds: [],
    releaseMilestoneIds: [],
    ...overrides
  }
}

describe('fetchGanttIssues', () => {
  it('プロジェクト未選択なら Backlog を呼ばない', () => {
    const { client } = createClient(() => ({}))

    expect(fetchGanttIssues(client, {}, params({ projectIds: [] }))).toEqual({
      issues: [],
      truncated: false,
      noDateTruncated: false
    })
    expect(client.requestCount).toBe(0)
  })

  it('3 本のクエリ結果を課題 ID でマージする', () => {
    const { client } = createClient((url) => {
      if (url.pathname.endsWith('/issues/count')) {
        return { count: 1 }
      }
      // クエリの種類ごとに異なる課題を返す。
      if (url.searchParams.has('startDateUntil') && url.searchParams.has('dueDateSince')) {
        return [makeRawIssue({ id: 1, issueKey: 'PJA-1' })]
      }
      if (url.searchParams.has('dueDateUntil')) {
        return [makeRawIssue({ id: 2, issueKey: 'PJA-2', startDate: null })]
      }
      return [makeRawIssue({ id: 1, issueKey: 'PJA-1' })]
    })

    const result = fetchGanttIssues(client, { 100: 'PJA' }, params({ assigneeIds: [10], statusIds: [1, 2] }))

    expect(result.issues.map((issue) => issue.id).toSorted((a, b) => a - b)).toEqual([1, 2])
    expect(result.truncated).toBe(false)
    // 3 クエリ × (件数 1 回 + ページ 1 回)
    expect(client.requestCount).toBe(6)
  })

  it('件数はまとめて 1 度に問い合わせる', () => {
    const { stub, client } = createClient((url) => (url.pathname.endsWith('/issues/count') ? { count: 0 } : []))

    fetchGanttIssues(client, {}, params())

    // 3 本の件数取得が 1 回のまとめ投げに収まる。
    expect(stub.batches).toHaveLength(1)
    expect(stub.batches[0]).toHaveLength(3)
  })

  it('件数が 0 のクエリではページ取得をしない', () => {
    const { client } = createClient((url) => (url.pathname.endsWith('/issues/count') ? { count: 0 } : []))

    fetchGanttIssues(client, {}, params())

    expect(client.requestCount).toBe(3)
  })

  it('件数が数値でなければ失敗として扱う', () => {
    const { client } = createClient((url) => (url.pathname.endsWith('/issues/count') ? { count: 'many' } : []))

    expect(() => fetchGanttIssues(client, {}, params())).toThrow(expect.objectContaining({ name: 'BacklogApiError' }))
  })

  it('日付未設定を含める場合は 4 本目のクエリを投げ、日付なしだけを採用する', () => {
    const { client } = createClient((url) => {
      if (url.pathname.endsWith('/issues/count')) {
        return { count: 1 }
      }
      const hasDateCondition =
        url.searchParams.has('startDateUntil') ||
        url.searchParams.has('dueDateUntil') ||
        url.searchParams.has('startDateSince')
      if (hasDateCondition) {
        return [makeRawIssue({ id: 1 })]
      }
      // 日付条件なしのクエリには日付ありの課題も混ざって返る。
      return [makeRawIssue({ id: 1 }), makeRawIssue({ id: 99, issueKey: 'PJA-99', startDate: null, dueDate: null })]
    })

    const result = fetchGanttIssues(client, {}, params({ includeNoDate: true }))

    expect(result.issues.map((issue) => issue.id).toSorted((a, b) => a - b)).toEqual([1, 99])
  })

  it('期限が期間内のマイルストーンで問い合わせ、課題自身に日付の無いものだけを採用する', () => {
    const { stub, client } = createClient((url) => {
      if (url.pathname.endsWith('/issues/count')) {
        return { count: 1 }
      }
      if (url.searchParams.has('milestoneId[]')) {
        // 自身の日付が期間外の課題も返るが、それは日付のクエリの側で判断する。
        return [
          makeRawIssue({ id: 50, issueKey: 'PJA-50', startDate: null, dueDate: null }),
          makeRawIssue({ id: 51, issueKey: 'PJA-51', startDate: '2026-12-01T15:00:00Z', dueDate: null })
        ]
      }
      return []
    })

    const result = fetchGanttIssues(client, {}, params({ milestoneIds: [5, 6] }))

    expect(result.issues.map((issue) => issue.id)).toEqual([50])
    const milestonePage = stub.requests
      .map((request) => new URL(request.url))
      .find((url) => url.pathname.endsWith('/issues') && url.searchParams.has('milestoneId[]'))
    expect(milestonePage?.searchParams.getAll('milestoneId[]')).toEqual(['5', '6'])
    // マイルストーンはプロジェクトに属するので、プロジェクトの条件は付けない。
    expect(milestonePage?.searchParams.has('projectId[]')).toBe(false)
    // 打ち切りに当たっても期限日の無い課題が走査範囲に入るよう、期限日では並べない。
    expect(milestonePage?.searchParams.get('sort')).toBe('created')
    expect(milestonePage?.searchParams.get('order')).toBe('desc')
  })

  it('マイルストーンが多い場合は URL に収まる組に分けて問い合わせる', () => {
    const { stub, client } = createClient((url) => (url.pathname.endsWith('/issues/count') ? { count: 0 } : []))
    const milestoneIds = Array.from({ length: 300 }, (_value, index) => 100_000 + index)

    fetchGanttIssues(client, {}, params({ milestoneIds }))

    const milestoneCounts = stub.requests.filter((request) => new URL(request.url).searchParams.has('milestoneId[]'))
    expect(milestoneCounts.length).toBeGreaterThan(1)
    for (const request of stub.requests) {
      expect(request.url.length).toBeLessThanOrEqual(MAX_URL_LENGTH)
    }
  })

  it('リリースで絞るときは、そのマイルストーンだけで問い合わせ、日付に関係なくすべて採用する', () => {
    const { stub, client } = createClient((url) => {
      if (url.pathname.endsWith('/issues/count')) {
        return { count: 3 }
      }
      return [
        makeRawIssue({ id: 60, issueKey: 'PJA-60', startDate: null, dueDate: null }),
        // 表示期間（9 月）の外の課題も、リリースの課題なので残す。
        makeRawIssue({
          id: 61,
          issueKey: 'PJA-61',
          startDate: '2026-11-01T15:00:00Z',
          dueDate: '2026-11-20T15:00:00Z'
        }),
        makeRawIssue({ id: 62, issueKey: 'PJA-62', startDate: '2026-09-01T15:00:00Z', dueDate: null })
      ]
    })

    const result = fetchGanttIssues(
      client,
      {},
      params({ includeNoDate: true, milestoneIds: [5], releaseMilestoneIds: [7, 8] })
    )

    expect(result.issues.map((issue) => issue.id)).toEqual([60, 61, 62])
    const urls = stub.requests.map((request) => new URL(request.url))
    // 日付のクエリ・日付未設定の走査・期間内マイルストーンの補いは使わない。
    expect(urls).toHaveLength(2)
    for (const url of urls) {
      expect(url.searchParams.getAll('milestoneId[]')).toEqual(['7', '8'])
      expect(url.searchParams.has('projectId[]')).toBe(false)
      expect(url.searchParams.has('dueDateSince')).toBe(false)
      expect(url.searchParams.has('startDateUntil')).toBe(false)
    }
  })

  it('マイルストーンのクエリを取り切れなければ truncated を立てる', () => {
    const { client } = createClient((url) =>
      url.pathname.endsWith('/issues/count') ? { count: url.searchParams.has('milestoneId[]') ? 100_000 : 0 } : []
    )

    const result = fetchGanttIssues(client, {}, params({ milestoneIds: [5] }))

    expect(result.truncated).toBe(true)
    expect(result.noDateTruncated).toBe(false)
  })

  it('日付未設定のクエリは新しい順に、専用の上限までしか走査しない', () => {
    // 「日付が未設定」を表す条件は API に無く、日付条件なしで取得してから
    // 絞り込む走査になる。他のクエリと同じ上限を与えると、ほとんどを捨てる
    // ためだけに毎回 25 ページぶんのレート制限と実行時間を使ってしまう。
    const { stub, client } = createClient((url) => (url.pathname.endsWith('/issues/count') ? { count: 100_000 } : []))

    const result = fetchGanttIssues(client, {}, params({ includeNoDate: true }))

    const noDatePages = stub.requests.filter((request) => {
      const url = new URL(request.url)
      return (
        url.pathname.endsWith('/issues') &&
        !url.searchParams.has('startDateUntil') &&
        !url.searchParams.has('dueDateUntil') &&
        !url.searchParams.has('startDateSince')
      )
    })
    expect(noDatePages).toHaveLength(MAX_PAGES_FOR_NO_DATE)
    // 期限日の並びでは、期限が未設定の課題がどちらの端に寄るか API 任せに
    // なる。走査範囲に入るよう作成日の新しい順で取る。
    const firstNoDatePage = new URL(noDatePages[0].url)
    expect(firstNoDatePage.searchParams.get('sort')).toBe('created')
    expect(firstNoDatePage.searchParams.get('order')).toBe('desc')
    // 日付条件なしのクエリの打ち切りは別の印にする。表示期間の課題を取り切れた
    // かどうかとは別ものであり、同じにすると効かない案内（期間を絞り込む）を
    // 出し続けることになる。
    expect(result.noDateTruncated).toBe(true)
  })

  it('プロジェクトが多い場合は URL に収まる組に分けて問い合わせる', () => {
    // Apps Script の UrlFetchApp は 2KB を超える URL を受け付けない。
    const { stub, client } = createClient((url) => (url.pathname.endsWith('/issues/count') ? { count: 0 } : []))
    const projectIds = Array.from({ length: 200 }, (_value, index) => 100_000 + index)

    fetchGanttIssues(client, {}, params({ projectIds }))

    for (const request of stub.requests) {
      expect(request.url.length).toBeLessThanOrEqual(MAX_URL_LENGTH)
    }
    // 1 組では収まらないので、3 本の日付クエリが組の数だけ繰り返される。
    expect(stub.requests.length).toBeGreaterThan(3)
    expect(stub.requests.length % 3).toBe(0)
  })

  it('URL に収まるかは、いちばん長いプロジェクト ID を基準に判定する', () => {
    // プロジェクトの並びは名前順なので、先頭の ID の桁数はたまたま決まる。
    // 先頭を基準にすると、桁の多い ID が単独の組になったときだけ上限を超え、
    // UrlFetchApp が実行時に落ちる。分けようが無い 1 件の組は作り直せないため、
    // 条件を緩める側の判定で最長の ID を見ておく必要がある。
    const respond = (url: URL) => (url.pathname.endsWith('/issues/count') ? { count: 1 } : [])
    const shortId = 1
    const longId = 999_999_999

    // 最長の ID 1 件で上限をちょうど 1 文字超えるキーワードの長さを測る。
    // キーワード自体が `&keyword=` ごと長さに効くため、1 文字入れた状態を基準にする。
    const probe = createClient(respond)
    fetchGanttIssues(probe.client, {}, params({ projectIds: [longId], keyword: 'a' }))
    const longest = Math.max(
      ...probe.stub.requests.filter((request) => !request.url.includes('/count')).map((request) => request.url.length)
    )

    const { stub, client } = createClient(respond)
    // 最長の ID なら 1 文字だけ超え、先頭の短い ID なら桁数の差だけ余裕があるように
    // 見えるキーワード。基準を間違えると、緩めずに進んで単独の組が上限を超える。
    const keyword = 'a'.repeat(1 + MAX_URL_LENGTH + 1 - longest)

    expect(() => fetchGanttIssues(client, {}, params({ projectIds: [shortId, longId], keyword }))).toThrow(
      expect.objectContaining({ name: 'ApiFailure', status: 400 })
    )
    expect(stub.requests).toHaveLength(0)
  })

  it('リリースで絞るときは、いちばん長いマイルストーン ID を基準に URL に収まるかを判定する', () => {
    // マイルストーンの問い合わせは `milestoneId[]` を載せる。キー名がプロジェクトより長く、
    // ID の桁も多くなりうるため、プロジェクト ID で見積もると単独の組が上限を超える。
    const respond = (url: URL) => (url.pathname.endsWith('/issues/count') ? { count: 1 } : [])
    const longMilestoneId = 999_999_999

    const probe = createClient(respond)
    fetchGanttIssues(
      probe.client,
      {},
      params({ projectIds: [1], keyword: 'a', releaseMilestoneIds: [longMilestoneId] })
    )
    const longest = Math.max(
      ...probe.stub.requests.filter((request) => !request.url.includes('/count')).map((request) => request.url.length)
    )

    const { stub, client } = createClient(respond)
    // マイルストーン 1 件の問い合わせなら 1 文字だけ超えるキーワード。
    const keyword = 'a'.repeat(1 + MAX_URL_LENGTH + 1 - longest)

    expect(() =>
      fetchGanttIssues(client, {}, params({ projectIds: [1], keyword, releaseMilestoneIds: [1, longMilestoneId] }))
    ).toThrow(expect.objectContaining({ name: 'ApiFailure', status: 400 }))
    expect(stub.requests).toHaveLength(0)
  })

  it('分けて問い合わせても課題は ID でマージする', () => {
    const { client } = createClient((url) => {
      if (url.pathname.endsWith('/issues/count')) {
        return { count: 1 }
      }
      // どの組にも同じ課題が含まれる状況を作る。
      const [first] = url.searchParams.getAll('projectId[]')
      return [makeRawIssue({ id: Number(first), issueKey: `PJA-${first}` })]
    })
    const projectIds = Array.from({ length: 200 }, (_value, index) => 100_000 + index)

    const result = fetchGanttIssues(client, {}, params({ projectIds }))

    const ids = result.issues.map((issue) => issue.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('ステータスの指定が多すぎる場合は Backlog へ渡さず、取得後に絞る', () => {
    // ステータスの列挙だけで URL を埋め尽くす状況。プロジェクトを分けても収まらない。
    const statusIds = Array.from({ length: 200 }, (_value, index) => 1_000_000 + index)
    const status = (id: number) => ({ id, projectId: 100, name: 'なにか', color: '#ed8077', displayOrder: 1000 })
    const { stub, client } = createClient((url) =>
      url.pathname.endsWith('/issues/count')
        ? { count: 2 }
        : [
            makeRawIssue({ id: 1, status: status(statusIds[0]) }),
            makeRawIssue({ id: 2, issueKey: 'PJA-2', status: status(9_999_999) })
          ]
    )

    const result = fetchGanttIssues(client, {}, params({ statusIds }))

    for (const request of stub.requests) {
      expect(new URL(request.url).searchParams.has('statusId[]')).toBe(false)
      expect(request.url.length).toBeLessThanOrEqual(MAX_URL_LENGTH)
    }
    // Backlog 側で絞れなくても、結果は同じになる。
    expect(result.issues.map((issue) => issue.id)).toEqual([1])
  })

  it('担当者の指定が多すぎる場合も取得後に絞る', () => {
    const assigneeIds = Array.from({ length: 200 }, (_value, index) => 2_000_000 + index)
    const { stub, client } = createClient((url) =>
      url.pathname.endsWith('/issues/count')
        ? { count: 2 }
        : [
            makeRawIssue({ id: 1, assignee: { id: assigneeIds[0], userId: 'a', name: '担当 A' } }),
            makeRawIssue({ id: 2, issueKey: 'PJA-2', assignee: { id: 9_999_999, userId: 'b', name: '担当 B' } })
          ]
    )

    const result = fetchGanttIssues(client, {}, params({ assigneeIds }))

    for (const request of stub.requests) {
      expect(new URL(request.url).searchParams.has('assigneeId[]')).toBe(false)
    }
    expect(result.issues.map((issue) => issue.id)).toEqual([1])
  })

  it('キーワードが長すぎて収まらなければ、短くするよう伝える', () => {
    const { stub, client } = createClient(() => [])

    expect(() => fetchGanttIssues(client, {}, params({ keyword: 'あ'.repeat(1000) }))).toThrow(
      expect.objectContaining({ name: 'ApiFailure', status: 400 })
    )
    // 失敗すると分かっているので、Backlog へは投げない。
    expect(stub.requests).toHaveLength(0)
  })

  it('ページ数の上限を超えたら truncated を立てる', () => {
    const { client } = createClient((url) => {
      if (url.pathname.endsWith('/issues/count')) {
        return { count: 100_000 }
      }
      const offset = Number(url.searchParams.get('offset') ?? 0)
      return [makeRawIssue({ id: offset + 1, issueKey: `PJA-${offset + 1}` })]
    })

    expect(fetchGanttIssues(client, {}, params()).truncated).toBe(true)
  })
})
