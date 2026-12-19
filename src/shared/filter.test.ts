import { describe, expect, it } from 'vitest'

import { diffDays } from './date'
import {
  applyFilterPatch,
  clampRange,
  defaultFilter,
  defaultRange,
  filterToQuery,
  MAX_GROUP_DEPTH,
  MAX_RANGE_DAYS,
  parseFilter
} from './filter'

const NOW = Date.parse('2026-09-10T03:00:00Z')

describe('defaultFilter', () => {
  it('既定はプロジェクト別・日ズーム', () => {
    const filter = defaultFilter(NOW)
    expect(filter.groupBy).toEqual(['project'])
    expect(filter.zoom).toBe('day')
  })

  it('既定では完了と日付未設定を含めない', () => {
    const filter = defaultFilter(NOW)
    expect(filter.includeClosed).toBe(false)
    expect(filter.includeNoDate).toBe(false)
  })
})

describe('defaultRange', () => {
  it('今月 1 日から 3 か月後の末日まで', () => {
    expect(defaultRange(NOW)).toEqual({ from: '2026-09-01', to: '2026-12-31' })
  })
})

describe('parseFilter', () => {
  it('空のクエリなら既定値を返す', () => {
    expect(parseFilter('', NOW)).toEqual(defaultFilter(NOW))
  })

  it('ID リストを数値配列として読む', () => {
    const filter = parseFilter('projects=3,1,3&assignees=9', NOW)
    expect(filter.projectIds).toEqual([1, 3])
    expect(filter.assigneeIds).toEqual([9])
  })

  it('不正な ID は捨てる', () => {
    const filter = parseFilter('projects=abc,-1,0,5', NOW)
    expect(filter.projectIds).toEqual([5])
  })

  it('不正な日付は既定値にフォールバックする', () => {
    const filter = parseFilter('from=2026-99-99&to=2026-10-31', NOW)
    expect(filter.from).toBe('2026-09-01')
    expect(filter.to).toBe('2026-10-31')
  })

  it('期間が逆転していたら終了日を開始日に合わせる', () => {
    const filter = parseFilter('from=2026-10-01&to=2026-09-01', NOW)
    expect(filter.from).toBe('2026-10-01')
    expect(filter.to).toBe('2026-10-01')
  })

  it('不正な列挙値は既定値になる', () => {
    const filter = parseFilter('group=unknown&zoom=year', NOW)
    expect(filter.groupBy).toEqual(['project'])
    expect(filter.zoom).toBe('day')
  })

  it('グルーピング軸をカンマ区切りで読む', () => {
    expect(parseFilter('group=project,category,assignee', NOW).groupBy).toEqual(['project', 'category', 'assignee'])
  })

  it('軸が 1 つだけの古い共有 URL もそのまま読める', () => {
    expect(parseFilter('group=milestone', NOW).groupBy).toEqual(['milestone'])
  })

  it('知らない軸と重複した軸は落とす', () => {
    expect(parseFilter('group=unknown,project,project,category', NOW).groupBy).toEqual(['project', 'category'])
  })

  it('段数の上限を超えた分は捨てる', () => {
    expect(parseFilter('group=project,category,assignee,milestone', NOW).groupBy).toHaveLength(MAX_GROUP_DEPTH)
  })

  it('真偽値を読む', () => {
    const filter = parseFilter('closed=1&nodate=true', NOW)
    expect(filter.includeClosed).toBe(true)
    expect(filter.includeNoDate).toBe(true)
  })

  it('長すぎる期間は上限まで詰める', () => {
    // 日ズームでは 1 日ごとに DOM を作るため、上限が無いと共有 URL 1 本で
    // ブラウザが数百万ノードを生成して固まる。
    const filter = parseFilter('from=2000-01-01&to=2999-12-31', NOW)
    expect(filter.from).toBe('2000-01-01')
    expect(diffDays(filter.from, filter.to) + 1).toBe(MAX_RANGE_DAYS)
  })
})

describe('clampRange', () => {
  it('逆転した期間は開始日に合わせる', () => {
    expect(clampRange('2026-10-01', '2026-09-01')).toEqual({ from: '2026-10-01', to: '2026-10-01' })
  })

  it('上限以内ならそのまま返す', () => {
    expect(clampRange('2026-09-01', '2026-12-31')).toEqual({ from: '2026-09-01', to: '2026-12-31' })
  })
})

describe('filterToQuery', () => {
  it('既定値と同じ項目は省略する（ただし表示期間は必ず書き出す）', () => {
    const base = defaultFilter(NOW)
    // 既定の期間は「今日」を基準に計算されるため、省略すると URL の意味が
    // 開いた日によって変わってしまい、共有相手が別の期間を見ることになる。
    expect(filterToQuery(base, NOW)).toBe(`from=${base.from}&to=${base.to}`)
  })

  it('共有 URL は日付をまたいでも同じ期間を指す', () => {
    const base = defaultFilter(NOW)
    const query = filterToQuery(base, NOW)
    const oneMonthLater = NOW + 31 * 24 * 60 * 60 * 1000
    // 受け取った側の「今日」が違っても、書き出された期間がそのまま復元される。
    expect(parseFilter(query, oneMonthLater).from).toBe(base.from)
    expect(parseFilter(query, oneMonthLater).to).toBe(base.to)
  })

  it('既定と同じグルーピングは書き出さない', () => {
    expect(filterToQuery(defaultFilter(NOW), NOW)).not.toContain('group=')
  })

  it('グルーピング軸はカンマ区切りで書き出す', () => {
    const filter = { ...defaultFilter(NOW), groupBy: ['project' as const, 'category' as const] }
    expect(filterToQuery(filter, NOW)).toContain('group=project,category')
  })

  it('往復しても内容が保たれる', () => {
    const filter = {
      ...defaultFilter(NOW),
      projectIds: [1, 2],
      assigneeIds: [10],
      statusNames: ['未対応', '処理中'],
      from: '2026-10-01',
      to: '2026-11-30',
      keyword: 'API',
      groupBy: ['project' as const],
      zoom: 'day' as const,
      includeClosed: true,
      includeNoDate: true
    }
    expect(parseFilter(filterToQuery(filter, NOW), NOW)).toEqual(filter)
  })

  it('共有 URL が doGet の復号を挟んでも往復できる', () => {
    // Apps Script は `event.parameter` の時点で 1 度復号し、`toQueryString` が
    // 組み直して画面へ渡す。その往復を模す。
    const filter = {
      ...defaultFilter(NOW),
      projectIds: [100, 200],
      statusNames: ['レビュー中（PR作成済み, 未マージ）', '未対応'],
      keyword: 'a b & c'
    }
    const shared = filterToQuery(filter, NOW)

    const decodedParams: Record<string, string> = {}
    for (const part of shared.split('&')) {
      const separator = part.indexOf('=')
      decodedParams[decodeURIComponent(part.slice(0, separator))] = decodeURIComponent(part.slice(separator + 1))
    }
    const rebuilt = Object.entries(decodedParams)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&')

    expect(parseFilter(rebuilt, NOW)).toEqual(filter)
  })

  it('区切り文字や記号を含むステータス名も往復できる', () => {
    // ステータス名は Backlog の管理者が自由に付けられるため、区切りに使う
    // `,` や、クエリで意味を持つ `&` `=` `%` が現れうる。
    const filter = {
      ...defaultFilter(NOW),
      projectIds: [1],
      statusNames: ['レビュー中（PR作成済み, 未マージ）', 'A&B', '100%完了', String.raw`C:\path, D`]
    }
    expect(parseFilter(filterToQuery(filter, NOW), NOW).statusNames).toEqual(filter.statusNames)
  })

  it('キーワードに空白や記号が入っても往復できる', () => {
    const filter = { ...defaultFilter(NOW), keyword: 'a b & c=d' }
    expect(parseFilter(filterToQuery(filter, NOW), NOW).keyword).toBe(filter.keyword)
  })

  it('URLSearchParams が書いた空白入りの保存済みクエリも読める', () => {
    // 以前は `URLSearchParams` が組み立てていたため、空白が `+` になっている
    // 値が IndexedDB に残っている。
    expect(parseFilter('keyword=a+b&from=2026-10-01&to=2026-11-30', NOW).keyword).toBe('a b')
  })
})

describe('リリースと表示形式', () => {
  it('既定ではリリースで絞らず、ガントを表示し、どちらもクエリに書かない', () => {
    const filter = defaultFilter(NOW)
    expect(filter.releases).toEqual([])
    expect(filter.view).toBe('gantt')
    const query = filterToQuery(filter, NOW)
    expect(query).not.toContain('release=')
    expect(query).not.toContain('view=')
  })

  it('朝会用の URL を往復できる', () => {
    const filter = {
      ...defaultFilter(NOW),
      releases: ['next', '2026-09-30'],
      view: 'summary' as const,
      groupBy: ['release' as const, 'assignee' as const]
    }
    const query = filterToQuery(filter, NOW)
    expect(query).toContain('release=next,2026-09-30')
    expect(query).toContain('group=release,assignee')
    const restored = parseFilter(query, NOW)
    expect(restored.releases).toEqual(['next', '2026-09-30'])
    expect(restored.view).toBe('summary')
    expect(restored.groupBy).toEqual(['release', 'assignee'])
  })

  it('解釈できないリリースと表示形式は既定へ戻す', () => {
    const restored = parseFilter('release=latest,2026-02-30&view=table', NOW)
    expect(restored.releases).toEqual([])
    expect(restored.view).toBe('gantt')
  })

  it('リリースと期間が両方入った URL はリリースを採り、期間を空にする', () => {
    const restored = parseFilter('release=next&from=2026-01-01&to=2026-03-31', NOW)
    expect(restored.releases).toEqual(['next'])
    expect(restored.from).toBe('')
    expect(restored.to).toBe('')
    // 書き出すときも期間を落とす。
    expect(filterToQuery(restored, NOW)).not.toContain('from=')
  })
})

describe('applyFilterPatch', () => {
  const ranged = { ...defaultFilter(NOW), from: '2026-10-01', to: '2026-10-31' }
  const released = { ...defaultFilter(NOW), releases: ['next'], from: '', to: '' }

  it('リリースを選ぶと期間を空にする', () => {
    const next = applyFilterPatch(ranged, { releases: ['next'] }, NOW)
    expect(next).toMatchObject({ releases: ['next'], from: '', to: '' })
  })

  it('日付を入れるとリリースを外し、空いた側を既定の期間で埋める', () => {
    expect(applyFilterPatch(released, { from: '2026-10-01' }, NOW)).toMatchObject({
      releases: [],
      from: '2026-10-01',
      to: '2026-12-31'
    })
    expect(applyFilterPatch(released, { to: '2026-10-15' }, NOW)).toMatchObject({
      releases: [],
      from: '2026-09-01',
      to: '2026-10-15'
    })
  })

  it('埋めた側と逆転したら、入れた側にそろえる', () => {
    expect(applyFilterPatch(released, { from: '2027-02-01' }, NOW)).toMatchObject({
      from: '2027-02-01',
      to: '2027-02-01'
    })
  })

  it('リリースを全部外したら、既定の期間に戻す', () => {
    expect(applyFilterPatch(released, { releases: [] }, NOW)).toMatchObject({
      releases: [],
      from: '2026-09-01',
      to: '2026-12-31'
    })
  })

  it('入力途中の空文字や壊れた日付は取り込まず、リリースも外さない', () => {
    expect(applyFilterPatch(ranged, { from: '' }, NOW)).toMatchObject({ from: '2026-10-01', to: '2026-10-31' })
    expect(applyFilterPatch(released, { from: '2026-13-01' }, NOW)).toMatchObject({
      releases: ['next'],
      from: '',
      to: ''
    })
  })

  it('期間の逆転は動かした側を優先してそろえ、長すぎる期間は上限まで詰める', () => {
    expect(applyFilterPatch(ranged, { to: '2026-09-15' }, NOW)).toMatchObject({ from: '2026-09-15', to: '2026-09-15' })
    expect(applyFilterPatch(ranged, { from: '2026-11-15' }, NOW)).toMatchObject({
      from: '2026-11-15',
      to: '2026-11-15'
    })
    const long = applyFilterPatch(ranged, { to: '2099-12-31' }, NOW)
    expect(diffDays(long.from, long.to) + 1).toBe(MAX_RANGE_DAYS)
  })

  it('期間に関係ない変更では、リリースも期間もそのまま保つ', () => {
    expect(applyFilterPatch(released, { zoom: 'week' }, NOW)).toMatchObject({ releases: ['next'], from: '', to: '' })
    expect(applyFilterPatch(ranged, { view: 'summary' }, NOW)).toMatchObject({ from: '2026-10-01', to: '2026-10-31' })
  })

  it('グルーピングを空にする変更は取り込まない', () => {
    expect(applyFilterPatch(ranged, { groupBy: [] }, NOW).groupBy).toEqual(ranged.groupBy)
  })
})

describe('サマリーの表示条件', () => {
  it('既定ではメンバー・マイルストーン・期間を指定せず、クエリにも書かない', () => {
    const filter = defaultFilter(NOW)
    expect(filter).toMatchObject({ members: [], summaryReleases: [], summaryFrom: '', summaryTo: '' })
    const query = filterToQuery(filter, NOW)
    expect(query).not.toMatch(/members=|srelease=|sfrom=|sto=/u)
  })

  it('ガントの条件とは別に往復できる', () => {
    const filter = {
      ...defaultFilter(NOW),
      releases: ['2026-09-16'],
      from: '',
      to: '',
      members: [30, 10],
      summaryReleases: ['2026-09-30'],
      summaryFrom: '2026-08-29',
      summaryTo: '2026-09-04'
    }
    const restored = parseFilter(filterToQuery(filter, NOW), NOW)
    expect(restored).toMatchObject({
      releases: ['2026-09-16'],
      from: '',
      members: [10, 30],
      summaryReleases: ['2026-09-30'],
      summaryFrom: '2026-08-29',
      summaryTo: '2026-09-04'
    })
  })

  it('期間は両端がそろって読めるときだけ採る', () => {
    expect(parseFilter('sfrom=2026-09-12', NOW)).toMatchObject({ summaryFrom: '', summaryTo: '' })
    expect(parseFilter('sfrom=2026-09-12&sto=2026-02-30', NOW)).toMatchObject({ summaryFrom: '', summaryTo: '' })
    // 逆転は正す。
    expect(parseFilter('sfrom=2026-09-12&sto=2026-09-01', NOW)).toMatchObject({
      summaryFrom: '2026-09-12',
      summaryTo: '2026-09-12'
    })
  })

  it('サマリーの期間を入れても、マイルストーンもガントの期間も外さない', () => {
    const base = { ...defaultFilter(NOW), summaryReleases: ['2026-09-30'] }
    const next = applyFilterPatch(base, { summaryFrom: '2026-09-12', summaryTo: '2026-09-18' }, NOW)
    expect(next).toMatchObject({
      summaryReleases: ['2026-09-30'],
      summaryFrom: '2026-09-12',
      summaryTo: '2026-09-18',
      from: base.from,
      to: base.to
    })
  })

  it('片方だけ入れたら、空いた側を今週（土曜〜金曜）で埋める', () => {
    const base = defaultFilter(NOW)
    expect(applyFilterPatch(base, { summaryFrom: '2026-09-01' }, NOW)).toMatchObject({
      summaryFrom: '2026-09-01',
      summaryTo: '2026-09-11'
    })
    expect(applyFilterPatch(base, { summaryTo: '2026-09-30' }, NOW)).toMatchObject({
      summaryFrom: '2026-09-05',
      summaryTo: '2026-09-30'
    })
  })

  it('入れた日付が今週を越えたら、空いた側はその日を含む週で埋める（1 日に縮めない）', () => {
    const base = defaultFilter(NOW)
    expect(applyFilterPatch(base, { summaryFrom: '2026-09-19' }, NOW)).toMatchObject({
      summaryFrom: '2026-09-19',
      summaryTo: '2026-09-25'
    })
    expect(applyFilterPatch(base, { summaryTo: '2026-08-27' }, NOW)).toMatchObject({
      summaryFrom: '2026-08-22',
      summaryTo: '2026-08-27'
    })
  })

  it('今週と同じ期間になったら、週のボタンでも手で入れた日付でも指定を外す', () => {
    const lastWeek = { ...defaultFilter(NOW), summaryFrom: '2026-08-29', summaryTo: '2026-09-04' }
    expect(applyFilterPatch(lastWeek, { summaryFrom: '2026-09-05', summaryTo: '2026-09-11' }, NOW)).toMatchObject({
      summaryFrom: '',
      summaryTo: ''
    })
    // 片方ずつ手で入れても、そろった時点で外す。
    const typed = applyFilterPatch(defaultFilter(NOW), { summaryFrom: '2026-09-05' }, NOW)
    expect(typed).toMatchObject({ summaryFrom: '', summaryTo: '' })
  })

  it('両端を空で送ると今週に戻し、入力途中の空文字は取り込まない', () => {
    const set = { ...defaultFilter(NOW), summaryFrom: '2026-09-12', summaryTo: '2026-09-18' }
    expect(applyFilterPatch(set, { summaryFrom: '', summaryTo: '' }, NOW)).toMatchObject({
      summaryFrom: '',
      summaryTo: ''
    })
    expect(applyFilterPatch(set, { summaryFrom: '' }, NOW)).toMatchObject({
      summaryFrom: '2026-09-12',
      summaryTo: '2026-09-18'
    })
  })
})
