import { QueryClient } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeIssue, MEMBERS, NOW, PROJECTS, RELEASES, STATUSES } from '../shared/test-fixtures'
import type { ApiEnvelope } from '../shared/types'
import App from './app'
import { loadFilterQuery, saveFilterQuery } from './filter-store'
import { installBootstrap, installScriptRun, removeBootstrap } from './test-utils'
import type { ScriptRunCall, ScriptRunResponder, ScriptRunStub } from './test-utils'

const VIEWER = { id: 42, userId: null, name: '山田太郎', space: 'example.backlog.jp' }

/** プロジェクトの初期選択は空なので、条件付きで開かれた状態を作るためのクエリ。 */
const SELECTED_QUERY = 'projects=100,200'

let stub: ScriptRunStub | null = null

function ok(data: unknown) {
  return { ok: true as const, data }
}

function failure(status: number, error: string) {
  return { ok: false as const, status, error, detail: null }
}

/** ログイン済みで課題が 2 件返る、標準的な応答。 */
function defaultResponder(loggedIn: boolean): ScriptRunResponder {
  return ({ name }) => {
    switch (name) {
      case 'session': {
        return loggedIn ? ok(VIEWER) : failure(401, 'ログインしていません')
      }
      case 'logout': {
        return ok(null)
      }
      case 'projects': {
        return ok(PROJECTS)
      }
      case 'members': {
        return ok(MEMBERS)
      }
      case 'statuses': {
        return ok(STATUSES)
      }
      case 'releases': {
        return ok(RELEASES)
      }
      case 'holidays': {
        return ok([])
      }
      case 'icons': {
        return ok({})
      }
      case 'issues': {
        return ok({
          issues: [makeIssue({ startDate: null, dueDate: null, id: 9, issueKey: 'PJA-9' }), makeIssue()],
          truncated: false,
          requestCount: 6,
          fetchedAt: new Date().toISOString()
        })
      }
      default: {
        return failure(404, '存在しない API です')
      }
    }
  }
}

function install(responder: ScriptRunResponder) {
  stub = installScriptRun(responder)
  return stub
}

/** 特定の API への呼び出しだけを取り出す。 */
function callsTo(name: string): ScriptRunCall[] {
  return (stub?.calls ?? []).filter((call) => call.name === name)
}

beforeEach(() => {
  // 既定の表示期間は実行時の「今月」から決まる。実時刻のままだと、日付が固定の
  // フィクスチャが月をまたいだ時点で期間から外れ、課題が描かれなくなる。
  // 待ち合わせのタイマーまで止めると waitFor が進まないため、Date だけを差し替える。
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  installBootstrap()
})

afterEach(() => {
  stub?.restore()
  stub = null
  removeBootstrap()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('起動時', () => {
  it('セッション確認中は読み込み中を出す', () => {
    install(defaultResponder(false))
    render(<App />)
    expect(screen.getByText('読み込み中…')).toBeDefined()
  })

  it('未ログインならログイン画面を出す', async () => {
    install(defaultResponder(false))
    render(<App />)
    expect(await screen.findByRole('button', { name: 'Backlog でログイン' })).toBeDefined()
  })

  it('ログイン済みならガント画面を出す', async () => {
    install(defaultResponder(true))
    render(<App />)
    // ログイン先のスペースと利用者名は、ログアウトボタンの説明として持たせている。
    const logout = await screen.findByRole('button', { name: 'ログアウト' })
    expect(logout.getAttribute('title')).toBe('example.backlog.jp / 山田太郎 からログアウト')
  })
})

describe('初期選択', () => {
  it('プロジェクトを選ばずに始める', async () => {
    // 参加プロジェクトを勝手に全選択すると、数十プロジェクトに入っている人が
    // 開いた瞬間に重い取得が走る。何を見たいかは利用者に決めてもらう。
    install(defaultResponder(true))
    render(<App />)

    expect(await screen.findByText('プロジェクトを 1 つ以上選択してください。')).toBeDefined()
    // 一覧が届いてもなお未選択のままであることを確かめる。
    expect(await screen.findByRole('button', { name: 'プロジェクト 未選択' })).toBeDefined()
    expect(callsTo('issues')).toHaveLength(0)
  })

  it('プロジェクトを選ぶと担当者は未選択のまま取得する', async () => {
    install(defaultResponder(true))
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', { name: 'プロジェクト 未選択' }))
    await user.click(screen.getByRole('checkbox', { name: /PJA/u }))

    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.projectIds).toBe('100')
    // 担当者を未選択にしておくと、絞り込まずに全員ぶんを取りに行く。
    expect(callsTo('issues')[0].params.assigneeIds).toBeUndefined()
  })
})

describe('ログイン済みの表示', () => {
  beforeEach(() => {
    // プロジェクトの初期選択は空なので、条件付きの URL で開かれた状態から始める。
    installBootstrap({ query: SELECTED_QUERY })
    install(defaultResponder(true))
  })

  it('URL で渡されたプロジェクトの課題を取得する', async () => {
    render(<App />)
    await screen.findByRole('button', { name: 'ログアウト' })

    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.projectIds).toBe('100,200')
  })

  it('取得した課題をガントに描く', async () => {
    render(<App />)
    await waitFor(() => {
      expect(document.querySelectorAll('[data-testid="gantt-bar"]').length).toBeGreaterThan(0)
    })
    expect(screen.getAllByText('PJA-1').length).toBeGreaterThan(0)
  })

  it('件数が多くて打ち切られたら案内を出す', async () => {
    install((call) =>
      call.name === 'issues'
        ? ok({ issues: [makeIssue()], truncated: true, requestCount: 6, fetchedAt: new Date().toISOString() })
        : defaultResponder(true)(call)
    )
    render(<App />)
    expect(await screen.findByText(/件数が多いため一部のみ表示しています/u)).toBeDefined()
  })

  it('チャートを下へスクロールすると絞り込みを畳み、先頭へ戻すと出す', async () => {
    render(<App />)
    const scroller = await screen.findByTestId('gantt-scroller')
    // happy-dom はレイアウトを計算しないため、十分に縦長である状態を与える。
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    const area = screen.getByRole('button', { name: '再読込' }).closest('[data-hidden]')
    expect(area?.getAttribute('data-hidden')).toBe('false')

    scroller.scrollTop = 200
    fireEvent.scroll(scroller)
    expect(area?.getAttribute('data-hidden')).toBe('true')
    // 畳んでいる間は、見えない入力へフォーカスが移らないようにする。
    expect(area?.hasAttribute('inert')).toBe(true)

    // 先頭付近へ戻れば、出し入れの直後でも必ず表示する。
    scroller.scrollTop = 0
    fireEvent.scroll(scroller)
    expect(area?.getAttribute('data-hidden')).toBe('false')
  })

  it('ズームを変えても再取得しない', async () => {
    const user = userEvent.setup()
    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })

    // 既定のズームは「日」なので、「日」を押しても値は変わらず何も検証できない。
    // 実際に値が変わる「週」へ切り替える。
    await user.click(screen.getByRole('button', { name: '週' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '週' }).getAttribute('aria-pressed')).toBe('true')
    })
    expect(callsTo('issues')).toHaveLength(1)
  })

  it('再読込ボタンでキャッシュを無視して取り直す', async () => {
    const user = userEvent.setup()
    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })

    await user.click(screen.getByRole('button', { name: '再読込' }))
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(2)
    })
    expect(callsTo('issues')[1].params.refresh).toBe('1')
  })

  it('取得中にプロジェクト選択を空にしても読み込み中のまま固まらない', async () => {
    // プロジェクトを外すと、取得中だった課題のクエリは使われなくなる。取得中の印が
    // 下りないまま残ると、再読込ボタンが押せないまま固まる。
    const pending: { release: (() => void) | null } = { release: null }
    const base = defaultResponder(true)
    stub?.restore()
    stub = null
    install(async (call) => {
      if (call.name === 'issues') {
        await new Promise<void>((resolve) => {
          pending.release = resolve
        })
      }
      return base(call)
    })

    const user = userEvent.setup()
    render(<App />)

    const reload = (await screen.findByRole('button', { name: '再読込' })) as HTMLButtonElement
    await waitFor(() => {
      expect(reload.disabled).toBe(true)
    })

    await user.click(screen.getByRole('button', { name: /プロジェクト/u }))
    await user.click(screen.getByRole('button', { name: 'クリア' }))

    await waitFor(() => {
      expect(reload.disabled).toBe(false)
    })
    pending.release?.()
  })

  it('再読込はマスタ情報も取り直す', async () => {
    // 新しく参加したプロジェクトや新設のカスタムステータスは、マスタの
    // キャッシュを無視しないと 30 分ぶん画面に出てこない。
    const user = userEvent.setup()
    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })

    await user.click(screen.getByRole('button', { name: '再読込' }))
    await waitFor(() => {
      expect(callsTo('projects')).toHaveLength(2)
    })
    expect(callsTo('projects')[1].params.refresh).toBe('1')
    expect(callsTo('statuses').at(-1)?.params.refresh).toBe('1')
    expect(callsTo('members').at(-1)?.params.refresh).toBe('1')
    expect(callsTo('releases').at(-1)?.params.refresh).toBe('1')
  })

  it('未選択のまま再読込しても、次の取得へキャッシュ無視が漏れない', async () => {
    // 取得が走らなかった回の指定を持ち越すと、無関係な操作でマスタごと
    // 取り直すことになる。
    removeBootstrap()
    installBootstrap()
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', { name: '再読込' }))
    await user.click(await screen.findByRole('button', { name: 'プロジェクト 未選択' }))
    await user.click(screen.getByRole('checkbox', { name: /PJA/u }))

    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.refresh).toBeUndefined()
  })

  it('ログアウトするとログイン画面に戻り、取得結果のキャッシュを捨てる', async () => {
    const clear = vi.spyOn(QueryClient.prototype, 'clear')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('button', { name: 'ログアウト' })

    await user.click(screen.getByRole('button', { name: 'ログアウト' }))
    expect(await screen.findByRole('button', { name: 'Backlog でログイン' })).toBeDefined()
    expect(callsTo('logout')).toHaveLength(1)
    expect(clear).toHaveBeenCalled()
    clear.mockRestore()
  })
})

describe('エラーの扱い', () => {
  it('課題取得に失敗したらメッセージを出す', async () => {
    installBootstrap({ query: SELECTED_QUERY })
    install((call) =>
      call.name === 'issues' ? failure(429, 'Backlog のレート制限に達しました') : defaultResponder(true)(call)
    )

    render(<App />)
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(screen.getByRole('alert').textContent).toContain('レート制限')
  })

  it('途中で 401 になったらログイン画面に戻し、取得結果のキャッシュを捨てる', async () => {
    // 401 を抱えたクエリが残ると、入り直した直後にもう一度ログイン画面へ戻される。
    const clear = vi.spyOn(QueryClient.prototype, 'clear')
    install((call) =>
      call.name === 'projects' ? failure(401, 'セッションの有効期限が切れています') : defaultResponder(true)(call)
    )

    render(<App />)
    expect(await screen.findByRole('button', { name: 'Backlog でログイン' })).toBeDefined()
    expect(screen.getByRole('alert').textContent).toContain('セッションの有効期限')
    expect(clear).toHaveBeenCalled()
    clear.mockRestore()
  })

  it('セッションの確認そのものに失敗したら、ログイン画面に理由を出す', async () => {
    install((call) =>
      call.name === 'session' ? failure(429, 'Backlog のレート制限に達しました') : defaultResponder(true)(call)
    )

    render(<App />)
    expect(await screen.findByRole('button', { name: 'Backlog でログイン' })).toBeDefined()
    expect(screen.getByRole('alert').textContent).toContain('レート制限')
  })

  it('コールバックが返した理由コードを説明に変えて表示する', async () => {
    installBootstrap({ authError: 'state_expired' })
    install(defaultResponder(false))

    render(<App />)
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(screen.getByRole('alert').textContent).toContain('認可の有効期限が切れました')
  })

  it('未知の理由コードでもコードを添えて表示する', async () => {
    installBootstrap({ authError: 'weird_thing' })
    install(defaultResponder(false))

    render(<App />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('weird_thing')
  })

  it('プロトタイプの名前を理由コードに渡されても画面が消えない', async () => {
    // 理由コードは `?error=` に書かれた値がそのまま届く。説明の表を素の
    // オブジェクトで持つと `__proto__` がプロトタイプ側へ届き、文字列でない
    // 値が描画へ渡る。React は要素でないオブジェクトを子に受け取ると例外を
    // 投げ、境界が無いため画面ごと消える。共有リンク 1 本で起こせてしまう。
    installBootstrap({ authError: '__proto__' })
    install(defaultResponder(false))

    render(<App />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('__proto__')
  })

  it('OAuth 未設定のままログインしようとしたら理由を出す', async () => {
    installBootstrap({ configured: false })
    install(defaultResponder(false))

    const user = userEvent.setup()
    render(<App />)
    await user.type(await screen.findByLabelText('スペースドメイン'), 'example.backlog.jp')
    await user.click(screen.getByRole('button', { name: 'Backlog でログイン' }))

    expect(screen.getByRole('alert').textContent).toContain('OAuth 設定が未完了')
  })
})

describe('読み込み中の表示', () => {
  /** 課題の 1 件だけを返す応答。 */
  function issuesEnvelope(issueKey: string): ApiEnvelope {
    return ok({
      issues: [makeIssue({ id: Number(issueKey.split('-')[1]), issueKey })],
      truncated: false,
      requestCount: 1,
      fetchedAt: new Date().toISOString()
    })
  }

  /** `hold` に当たる課題の取得だけを保留し、テストから好きなときに返せるようにする。 */
  function installHolding(hold: (call: ScriptRunCall) => boolean) {
    const pending: ((envelope: ApiEnvelope | Error) => void)[] = []
    installBootstrap({ query: SELECTED_QUERY })
    install((call) => {
      if (call.name !== 'issues' || !hold(call)) {
        return defaultResponder(true)(call)
      }
      return new Promise<ApiEnvelope | Error>((resolve) => {
        pending.push(resolve)
      })
    })
    return pending
  }

  it('取得中もチャートを出したまま操作でき、上端の帯と文言で取得中であることを示す', async () => {
    // 条件を変えた直後に何も起きていないように見えないこと、かつ取得のたびに
    // 画面全体が覆われて操作できなくならないことを確かめる。
    const pending = installHolding((call) => call.params.refresh === '1')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByTestId('gantt-scroller')

    await user.click(screen.getByRole('button', { name: '再読込' }))
    expect(await screen.findByText('更新中…')).toBeDefined()
    expect(screen.getByTestId('fetch-progress')).toBeDefined()
    // 前に取れた課題はそのまま見えていて、絞り込みも操作できる。
    expect(screen.getAllByText('PJA-1').length).toBeGreaterThan(0)
    expect((screen.getByRole('button', { name: '担当者 すべて' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: /^ステータス /u }) as HTMLButtonElement).disabled).toBe(false)

    pending[0](issuesEnvelope('PJA-5'))
    expect(await screen.findAllByText('PJA-5')).not.toHaveLength(0)
    expect(screen.queryByText('更新中…')).toBeNull()
    expect(screen.queryByTestId('fetch-progress')).toBeNull()
  })

  it('条件を変えても、新しい結果が届くまで前の結果を出し続け、届いたら差し替える', async () => {
    const pending = installHolding((call) => call.params.closed === '1')
    const user = userEvent.setup()
    render(<App />)
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)

    await user.click(screen.getByRole('checkbox', { name: '完了を含む' }))
    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })
    // 空の画面や「表示できる課題がありません」を挟まない。
    expect(screen.getAllByText('PJA-1').length).toBeGreaterThan(0)
    expect(screen.queryByText('表示できる課題がありません。')).toBeNull()

    pending[0](issuesEnvelope('PJA-5'))
    expect(await screen.findAllByText('PJA-5')).not.toHaveLength(0)
    expect(screen.queryByText('PJA-1')).toBeNull()
  })

  it('期間を変えて前の結果が新しい期間に 1 件も入らなくても、取得中は課題が無いという案内を出さない', async () => {
    // 前の結果を新しい期間で絞ると 0 件になる。そこで条件の見直しを促すと、取得中なのに誤った案内になる。
    const pending: ((envelope: ApiEnvelope) => void)[] = []
    installBootstrap({ query: SELECTED_QUERY })
    install((call) => {
      if (call.name !== 'issues') {
        return defaultResponder(true)(call)
      }
      if (call.params.from !== '2026-11-01') {
        // 9 月だけにかかる課題 1 件。11 月からの期間には入らない。
        return issuesEnvelope('PJA-1')
      }
      return new Promise<ApiEnvelope>((resolve) => {
        pending.push(resolve)
      })
    })
    render(<App />)
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)

    fireEvent.change(screen.getByLabelText('開始'), { target: { value: '2026-11-01' } })
    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })
    expect(screen.getByText('課題を読み込んでいます…')).toBeDefined()
    expect(screen.queryByText('表示できる課題がありません。')).toBeNull()

    pending[0](ok({ issues: [], truncated: false, requestCount: 1, fetchedAt: new Date().toISOString() }))
    expect(await screen.findByText('表示できる課題がありません。')).toBeDefined()
  })

  it('ガントの取得中にサマリーへ移ると、ガントの取得を打ち切り、取得中の表示を下ろす', async () => {
    // 打ち切らないと、見ていないガントの取得が終わるまで帯と「更新中…」が出たまま再読込も押せない。
    const pending = installHolding((call) => call.params.releases === undefined && call.params.closed !== '1')
    const user = userEvent.setup()
    render(<App />)
    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })

    await user.click(screen.getByRole('button', { name: 'サマリー' }))
    const reload = screen.getByRole('button', { name: '再読込' }) as HTMLButtonElement
    await waitFor(() => {
      expect(reload.disabled).toBe(false)
    })
    expect(screen.queryByText('更新中…')).toBeNull()
  })

  it('一度取得した条件へ戻ると、取り直さずにすぐ描く', async () => {
    installBootstrap({ query: SELECTED_QUERY })
    install(defaultResponder(true))
    const user = userEvent.setup()
    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })

    const closed = screen.getByRole('checkbox', { name: '完了を含む' })
    await user.click(closed)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(2)
    })
    await user.click(closed)
    // 取り直すなら、キーが替わった描画の effect の中で取得関数が呼ばれる。
    // クリックの完了時点で呼ばれていなければ、この条件では取りに行っていない。
    expect(callsTo('issues')).toHaveLength(2)
    expect(screen.queryByText('課題を読み込んでいます…')).toBeNull()
    expect(screen.getAllByText('PJA-1').length).toBeGreaterThan(0)
  })

  it('一度失敗した条件へ戻ったときは、取り直す間も前の結果を出し、前の失敗は出さない', async () => {
    // 結果の無いまま失敗したクエリは、取り直しの間は「取得前」に戻るため、前の結果が出る。
    // 失敗のまま空の結果を描くと「表示できる課題がありません」と出て、条件の見直しを促してしまう。
    installBootstrap({ query: SELECTED_QUERY })
    const pending: ((envelope: ApiEnvelope) => void)[] = []
    let closedCalls = 0
    install((call) => {
      if (call.name !== 'issues' || call.params.closed !== '1') {
        return defaultResponder(true)(call)
      }
      // 1 回目は失敗させ、2 回目は保留してテストから返す。
      closedCalls += 1
      if (closedCalls === 1) {
        return failure(429, 'Backlog のレート制限に達しました')
      }
      return new Promise<ApiEnvelope>((resolve) => {
        pending.push(resolve)
      })
    })
    const user = userEvent.setup()
    render(<App />)
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)

    const closed = screen.getByRole('checkbox', { name: '完了を含む' })
    await user.click(closed)
    expect(await screen.findByRole('alert')).toBeDefined()
    await user.click(closed)
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
    })
    await user.click(closed)

    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })
    expect(screen.getAllByText('PJA-1').length).toBeGreaterThan(0)
    expect(screen.queryByText('表示できる課題がありません。')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    pending[0](issuesEnvelope('PJA-5'))
    expect(await screen.findAllByText('PJA-5')).not.toHaveLength(0)
  })

  it('取り直しに失敗しても、前に取れた結果を残したままエラーを出す', async () => {
    const pending = installHolding((call) => call.params.refresh === '1')
    const user = userEvent.setup()
    render(<App />)
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)

    await user.click(screen.getByRole('button', { name: '再読込' }))
    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })
    pending[0](failure(429, 'Backlog のレート制限に達しました'))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('レート制限')
    expect(screen.getAllByText('PJA-1').length).toBeGreaterThan(0)
  })

  it('初めての条件を取っている間は、課題が無いという案内を出さない', async () => {
    const pending = installHolding(() => true)
    render(<App />)

    expect(await screen.findByText('課題を読み込んでいます…')).toBeDefined()
    expect(screen.queryByText('表示できる課題がありません。')).toBeNull()

    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })
    pending[0](issuesEnvelope('PJA-5'))
    expect(await screen.findAllByText('PJA-5')).not.toHaveLength(0)
    expect(screen.queryByText('課題を読み込んでいます…')).toBeNull()
  })

  it('取得中にスクロールして絞り込みを畳んでも、結果が届けば表示へ戻す', async () => {
    // 届いた結果が空だとスクロールするものが無くなり、戻すきっかけが来ないまま
    // 絞り込みも再読込も押せなくなる。
    const pending = installHolding((call) => call.params.refresh === '1')
    const user = userEvent.setup()
    render(<App />)
    const scroller = await screen.findByTestId('gantt-scroller')
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    const area = screen.getByRole('button', { name: '再読込' }).closest('[data-hidden]')

    await user.click(screen.getByRole('button', { name: '再読込' }))
    await screen.findByText('更新中…')
    scroller.scrollTop = 200
    fireEvent.scroll(scroller)
    expect(area?.getAttribute('data-hidden')).toBe('true')

    pending[0](ok({ issues: [], truncated: false, requestCount: 1, fetchedAt: new Date().toISOString() }))
    await waitFor(() => {
      expect(screen.queryByText('更新中…')).toBeNull()
    })
    expect(area?.getAttribute('data-hidden')).toBe('false')
  })
})

describe('表示条件の保存と復元', () => {
  it('保存済みの条件で起動する', async () => {
    await saveFilterQuery(VIEWER.space, 'projects=200&from=2026-09-01&to=2026-09-30&zoom=week')
    install(defaultResponder(true))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.projectIds).toBe('200')
    expect(screen.getByRole('button', { name: '週' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('別スペースで保存した条件は使わない', async () => {
    // プロジェクト ID はスペースごとの採番なので、流用すると存在しない ID を問い合わせる。
    await saveFilterQuery('other.backlog.jp', 'projects=200&from=2026-09-01&to=2026-09-30')
    install(defaultResponder(true))

    render(<App />)
    expect(await screen.findByText('プロジェクトを 1 つ以上選択してください。')).toBeDefined()
    expect(callsTo('issues')).toHaveLength(0)
  })

  it('共有された URL のほうを優先する', async () => {
    await saveFilterQuery(VIEWER.space, 'projects=200&from=2026-09-01&to=2026-09-30')
    installBootstrap({ query: 'projects=100' })
    install(defaultResponder(true))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.projectIds).toBe('100')
  })

  it('認可後に戻ってきただけなら保存済みの条件を上書きしない', async () => {
    // 表示期間は既定値でも必ずクエリへ書き出すため、クエリが空でないことは
    // 「利用者が条件を指定して開いた」ことを意味しない。認可の往復でも
    // 同じクエリが付いて戻るので、これを共有 URL と取り違えると、
    // ログインし直すたびに保存済みの条件が既定値で消える。
    const saved = 'projects=200&from=2026-09-01&to=2026-09-30&zoom=week'
    await saveFilterQuery(VIEWER.space, saved)
    installBootstrap({ query: 'from=2026-10-01&to=2027-01-31' })
    install(defaultResponder(true))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.projectIds).toBe('200')
    expect(await loadFilterQuery(VIEWER.space)).toContain('projects=200')
  })

  it('変更した条件を保存する', async () => {
    installBootstrap({ query: SELECTED_QUERY })
    install(defaultResponder(true))

    const user = userEvent.setup()
    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })

    await user.click(screen.getByRole('button', { name: '月' }))
    await waitFor(async () => {
      expect(await loadFilterQuery(VIEWER.space)).toContain('zoom=month')
    })
  })
})

describe('初期表示条件の復元', () => {
  it('サーバーから渡されたクエリを初期状態に反映する', async () => {
    // Apps Script の Web アプリでは、利用者が開いた URL は doGet だけが知っている。
    installBootstrap({ query: 'projects=200&group=project&zoom=day' })
    install(defaultResponder(true))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.projectIds).toBe('200')

    expect((screen.getByLabelText('大項目') as unknown as HTMLSelectElement).value).toBe('project')
    expect(screen.getByRole('button', { name: '日' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('リリースでの絞り込み', () => {
  it('「次回」を今日以降で最も近いリリース日に解決してから課題を取得する', async () => {
    installBootstrap({ query: 'projects=100&release=next' })
    install(defaultResponder(true))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    // 一覧より先に取りに行って、絞り込みのない取得を挟まないこと。
    expect(callsTo('issues')[0].params.releases).toBe('2026-09-16')
  })

  it('リリースで絞っているときは、URL の期間ではなくリリースの課題が入る範囲を描く', async () => {
    // 作った日の期間（2026 年 1〜3 月）のまま残ったブックマークを開いた状況。
    installBootstrap({
      query: 'projects=100&release=next&from=2026-01-01&to=2026-03-31'
    })
    install((call) =>
      call.name === 'issues'
        ? ok({
            issues: [makeIssue({ releaseDates: ['2026-09-16'] })],
            truncated: false,
            noDateTruncated: false,
            requestCount: 1,
            fetchedAt: new Date().toISOString()
          })
        : defaultResponder(true)(call)
    )

    render(<App />)
    // 今日（9 月）と次回のリリース日（9/16）が入るので、9 月の見出しが出る。
    expect(await screen.findByText('2026年9月')).toBeDefined()
    expect(screen.queryByText('2026年1月')).toBeNull()
    await waitFor(() => {
      expect(callsTo('holidays').at(-1)?.params.from).toBe('2026-09-01')
    })
  })

  it('リリースで絞っているときは「完了を含む」を切り替えても取り直さない', async () => {
    installBootstrap({ query: 'projects=100&release=next' })
    install(defaultResponder(true))
    const user = userEvent.setup()

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    await user.click(screen.getByRole('checkbox', { name: '完了を含む' }))
    // 完了した課題は常に取得しているので、行の出し方が変わるだけで取得は要らない。
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50)
    })
    expect(callsTo('issues')).toHaveLength(1)
  })

  it('ステータスの取得に失敗しても、届いたリリースの一覧で「次回」を解決する', async () => {
    installBootstrap({ query: 'projects=100&release=next' })
    install((call) => (call.name === 'statuses' ? failure(503, '一時的な失敗') : defaultResponder(true)(call)))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.releases).toBe('2026-09-16')
  })

  it('次回には、期限を過ぎても完了していない課題が残るリリースも含め、今日を渡して一覧を取る', async () => {
    installBootstrap({ query: 'projects=100&release=next' })
    const leftover = { dueDate: '2026-09-01', milestones: [{ projectId: 100, name: 'v0.9' }], unfinished: true }
    install((call) => (call.name === 'releases' ? ok([leftover, ...RELEASES]) : defaultResponder(true)(call)))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.releases).toBe('2026-09-01,2026-09-16')
    expect(callsTo('releases')[0].params.today).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
  })

  it('次回に当たるマイルストーンが無ければ、課題を取りに行かない', async () => {
    installBootstrap({ query: 'projects=100&release=next' })
    install((call) => (call.name === 'releases' ? ok([]) : defaultResponder(true)(call)))

    render(<App />)
    expect(await screen.findByText('選んだ期限日に当たるマイルストーンがありません。')).toBeDefined()
    expect(callsTo('issues')).toHaveLength(0)
  })
})

describe('サマリー', () => {
  /** 次回のマイルストーン（9/16）にも今週（9/5〜9/11）にも入る、山田さんの課題を返す。 */
  function summaryResponder(): ScriptRunResponder {
    return (call) =>
      call.name === 'issues'
        ? ok({
            issues: [makeIssue({ releaseDates: ['2026-09-16'] })],
            truncated: false,
            noDateTruncated: false,
            requestCount: 1,
            fetchedAt: new Date().toISOString()
          })
        : defaultResponder(true)(call)
  }

  it('次回のマイルストーンと今週（土曜〜金曜）の 2 本を、完了した課題も含めて取得する', async () => {
    installBootstrap({ query: 'projects=100&view=summary' })
    install(summaryResponder())

    render(<App />)
    expect(await screen.findByRole('article', { name: '2026/9/16（水）' })).toBeDefined()
    expect(screen.getByRole('article', { name: '9/5（土）〜9/11（金）' })).toBeDefined()
    const params = callsTo('issues').map((call) => call.params)
    expect(params).toHaveLength(2)
    expect(params[0]).toMatchObject({ releases: '2026-09-16' })
    expect(params[1]).toMatchObject({ from: '2026-09-05', to: '2026-09-11', closed: '1' })
    expect(params[1].releases).toBeUndefined()
  })

  it('初めての条件を取っている間は、0 件の進み具合を出さずに読み込み中と案内する', async () => {
    // 0 件のカードと表は、取得中なのに「進み具合 0」と読めてしまう。
    installBootstrap({ query: 'projects=100&members=10&view=summary' })
    const pending: ((envelope: ApiEnvelope) => void)[] = []
    install((call) =>
      call.name === 'issues'
        ? new Promise<ApiEnvelope>((resolve) => {
            pending.push(resolve)
          })
        : summaryResponder()(call)
    )

    render(<App />)
    expect(await screen.findByText('課題を読み込んでいます…')).toBeDefined()
    expect(screen.queryByRole('article', { name: '9/5（土）〜9/11（金）' })).toBeNull()

    await waitFor(() => {
      expect(pending).toHaveLength(2)
    })
    for (const resolve of pending) {
      resolve(summaryResponder()({ name: 'issues', params: {} }) as ApiEnvelope)
    }
    expect(await screen.findByRole('article', { name: '9/5（土）〜9/11（金）' })).toBeDefined()
    expect(screen.queryByText('課題を読み込んでいます…')).toBeNull()
  })

  it('条件を変えたら、前の数字は出さずに新しい結果が届くまで読み込み中と案内する', async () => {
    // 前の一覧を新しい条件で数え直すと、実際より少ない数や 0 / 0 を本物の値のように見せてしまう。
    installBootstrap({ query: 'projects=100&view=summary' })
    const pending: ((envelope: ApiEnvelope) => void)[] = []
    install((call) => {
      if (call.name === 'releases') {
        return ok(call.params.projectIds === '100' ? [] : RELEASES)
      }
      if (call.name === 'issues' && call.params.releases !== undefined) {
        return new Promise<ApiEnvelope>((resolve) => {
          pending.push(resolve)
        })
      }
      return summaryResponder()(call)
    })
    const user = userEvent.setup()

    render(<App />)
    expect(await screen.findByText('選んだ期限日に当たるマイルストーンがありません。')).toBeDefined()
    expect(await screen.findByRole('article', { name: '9/5（土）〜9/11（金）' })).toBeDefined()

    await user.click(screen.getByRole('button', { name: /^プロジェクト /u }))
    await user.click(screen.getByRole('checkbox', { name: /PJB/u }))
    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })
    expect(screen.getByText('課題を読み込んでいます…')).toBeDefined()
    expect(screen.queryByRole('article', { name: '9/5（土）〜9/11（金）' })).toBeNull()

    // 課題が届いて数えられると、カードが押して内訳を開ける形で出る。
    pending[0](summaryResponder()({ name: 'issues', params: {} }) as ApiEnvelope)
    expect(await screen.findByRole('button', { name: /（2026\/9\/16（水））の内訳を見る$/u })).toBeDefined()
    expect(screen.getByRole('article', { name: '9/5（土）〜9/11（金）' })).toBeDefined()
  })

  it('「ガントで開く」でまだ取っていない条件へ移ったら、前に開いたガントの結果を出さずに待つ', async () => {
    // 前に開いたガントの結果は直前の条件のものではなく、別の担当者の課題が並んでしまう。
    installBootstrap({ query: 'projects=100&members=10,20' })
    const pending: ((envelope: ApiEnvelope) => void)[] = []
    install((call) => {
      if (call.name === 'issues' && call.params.assigneeIds === '10') {
        return new Promise<ApiEnvelope>((resolve) => {
          pending.push(resolve)
        })
      }
      return summaryResponder()(call)
    })
    const user = userEvent.setup()

    render(<App />)
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'サマリー' }))
    await user.click(await screen.findByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))

    await waitFor(() => {
      expect(pending).toHaveLength(1)
    })
    expect(screen.getByText('課題を読み込んでいます…')).toBeDefined()
    expect(screen.queryByText('PJA-1')).toBeNull()

    pending[0](summaryResponder()({ name: 'issues', params: {} }) as ApiEnvelope)
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)
  })

  it('マイルストーンの一覧を取れなかったことは、続く課題の取得が終わっても伝え続ける', async () => {
    installBootstrap({ query: 'projects=100&view=summary' })
    install((call) => (call.name === 'releases' ? failure(503, '一時的な失敗') : summaryResponder()(call)))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    // 期間の分を取り終えたあとも、失敗の理由が残っている。
    await screen.findByRole('article', { name: '9/5（土）〜9/11（金）' })
    expect(screen.getByRole('alert').textContent).toContain('一時的な失敗')
  })

  it('次回に当たるマイルストーンが無くても、期間の分は取得して出す', async () => {
    installBootstrap({ query: 'projects=100&view=summary' })
    install((call) => (call.name === 'releases' ? ok([]) : summaryResponder()(call)))

    render(<App />)
    expect(await screen.findByText('選んだ期限日に当たるマイルストーンがありません。')).toBeDefined()
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params).toMatchObject({ from: '2026-09-05', to: '2026-09-11' })
  })

  it('見ているメンバーで絞り、ガントの担当者・ステータス・キーワードは効かせない', async () => {
    installBootstrap({
      query: 'projects=100&assignees=20&statuses=処理中&keyword=API&members=10&view=summary'
    })
    install(summaryResponder())
    const user = userEvent.setup()

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(2)
    })
    for (const call of callsTo('issues')) {
      expect(call.params.assigneeIds).toBe('10')
      expect(call.params.statuses).toBeUndefined()
      expect(call.params.keyword).toBeUndefined()
    }

    // ガントへ移ると、ガントの担当者・ステータス・キーワードが効く。
    await user.click(screen.getByRole('button', { name: 'ガント' }))
    await waitFor(() => {
      expect(callsTo('issues').at(-1)?.params).toMatchObject({ assigneeIds: '20', keyword: 'API' })
    })
  })

  it('マイルストーンの欄を押すと、課題を取り直さずにその場で内訳を開く', async () => {
    installBootstrap({ query: 'projects=100&members=10,20&view=summary' })
    install(summaryResponder())
    const user = userEvent.setup()

    render(<App />)
    const cell = await screen.findByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u })
    const fetched = callsTo('issues').length
    await user.click(cell)

    expect(screen.getByRole('dialog', { name: '山田太郎 ・ 次のマイルストーン' })).toBeDefined()
    expect(callsTo('issues')).toHaveLength(fetched)
    expect(screen.getByRole('button', { name: 'サマリー' }).getAttribute('aria-current')).toBe('page')
  })

  it('取り直している間も前の数字は出し続けるが、欄は押せないようにする', async () => {
    // 古い一覧で内訳を開くと、結果が届いた時点で中身が黙って入れ替わるため。
    const pending: ((envelope: ApiEnvelope) => void)[] = []
    installBootstrap({ query: 'projects=100&members=10,20&view=summary' })
    install((call) =>
      call.name === 'issues' && call.params.refresh === '1'
        ? new Promise<ApiEnvelope>((resolve) => {
            pending.push(resolve)
          })
        : summaryResponder()(call)
    )
    const user = userEvent.setup()

    render(<App />)
    const cell = await screen.findByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u })
    expect(cell.getAttribute('aria-disabled')).toBeNull()

    await user.click(screen.getByRole('button', { name: '再読込' }))
    await waitFor(() => {
      expect(pending).toHaveLength(2)
    })
    expect(cell.getAttribute('aria-disabled')).toBe('true')

    for (const resolve of pending) {
      resolve(summaryResponder()({ name: 'issues', params: {} }) as ApiEnvelope)
    }
    await waitFor(() => {
      expect(cell.getAttribute('aria-disabled')).toBeNull()
    })
  })

  it('マイルストーンの内訳の「ガントで開く」で、その担当者とマイルストーンで絞ったガントへ移る', async () => {
    installBootstrap({ query: 'projects=100&members=10,20&view=summary' })
    install(summaryResponder())
    const user = userEvent.setup()

    render(<App />)
    await user.click(await screen.findByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))

    await waitFor(() => {
      expect(callsTo('issues').at(-1)?.params).toMatchObject({ assigneeIds: '10', releases: '2026-09-16' })
    })
    expect(screen.getByRole('button', { name: 'ガント' }).getAttribute('aria-current')).toBe('page')

    // サマリーへ戻っても、見ているメンバーの組は崩れない。さっき取った一覧がそのまま使える。
    const fetched = callsTo('issues').length
    await user.click(screen.getByRole('button', { name: 'サマリー' }))
    expect(await screen.findByRole('button', { name: '見ているメンバー 2件選択' })).toBeDefined()
    expect(screen.getByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u })).toBeDefined()
    expect(callsTo('issues')).toHaveLength(fetched)
  })

  it('絞り込みを畳んだまま「ガントで開く」で取りに行かずに描けるガントへ移っても、絞り込みを表示へ戻す', async () => {
    // キャッシュに当たると取得が終わるきっかけが来ない。届いたガントがスクロールできない
    // 高さだと、畳まれたままページの切り替えも再読込も押せなくなる。
    installBootstrap({ query: 'projects=100&members=10,20&view=summary' })
    install(summaryResponder())
    const user = userEvent.setup()
    const openGantt = async () => {
      await user.click(await screen.findByRole('button', { name: /^山田太郎 の次のマイルストーンの内訳を見る（/u }))
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))
      await screen.findByTestId('gantt-scroller')
    }

    render(<App />)
    await openGantt()
    await user.click(screen.getByRole('button', { name: 'サマリー' }))
    const fetched = callsTo('issues').length

    const summary = await screen.findByTestId('summary-scroller')
    Object.defineProperty(summary, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(summary, 'clientHeight', { configurable: true, value: 500 })
    const area = screen.getByRole('button', { name: '再読込' }).closest('[data-hidden]')
    summary.scrollTop = 200
    fireEvent.scroll(summary)
    expect(area?.getAttribute('data-hidden')).toBe('true')

    await openGantt()
    expect(callsTo('issues')).toHaveLength(fetched)
    expect(area?.getAttribute('data-hidden')).toBe('false')
  })

  it('カードの内訳の「ガントで開く」は、見ているメンバー全員とそのマイルストーンで絞る', async () => {
    installBootstrap({ query: 'projects=100&members=10,20&view=summary' })
    install(summaryResponder())
    const user = userEvent.setup()

    render(<App />)
    await user.click(
      await screen.findByRole('button', {
        name: '見ているメンバー全員の次のマイルストーン（2026/9/16（水））の内訳を見る'
      })
    )
    const fetched = callsTo('issues').length
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))

    await waitFor(async () => {
      expect(await loadFilterQuery(VIEWER.space)).toMatch(/(?:^|&)assignees=10,20&.*release=2026-09-16/u)
    })
    expect(screen.getByRole('button', { name: 'ガント' }).getAttribute('aria-current')).toBe('page')
    // サマリーで取ったマイルストーンの一覧と同じ条件になるので、取り直さずにそのまま描く。
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)
    expect(callsTo('issues')).toHaveLength(fetched)
  })

  it('見ているメンバーが空のとき、合計の行の内訳の「ガントで開く」は担当者で絞らずに数えたマイルストーンで絞る', async () => {
    installBootstrap({ query: 'projects=100&view=summary' })
    install(summaryResponder())
    const user = userEvent.setup()

    render(<App />)
    await user.click(await screen.findByRole('button', { name: /^全員の次のマイルストーンの内訳を見る（/u }))
    const fetched = callsTo('issues').length
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))

    // 合計の行はサマリーで選んでいるマイルストーン（ここでは「次回」）のまま移る。
    await waitFor(async () => {
      expect(await loadFilterQuery(VIEWER.space)).toContain('release=next')
    })
    expect(screen.getByRole('button', { name: 'ガント' }).getAttribute('aria-current')).toBe('page')
    expect(await loadFilterQuery(VIEWER.space)).not.toContain('assignees=')
    // 「次回」は 9/16 に当たり、担当者で絞らずに数えたマイルストーンの一覧と同じ条件になる。
    // 取り直さずにそのまま描く。
    expect(await screen.findAllByText('PJA-1')).not.toHaveLength(0)
    expect(callsTo('issues')).toHaveLength(fetched)
  })

  it('期間の内訳の「ガントで開く」で、その担当者と期間で絞ったガントへ移る', async () => {
    installBootstrap({
      query: 'projects=100&release=next&statuses=処理中&keyword=API&view=summary'
    })
    install(summaryResponder())
    const user = userEvent.setup()

    render(<App />)
    await user.click(await screen.findByRole('button', { name: /^山田太郎 の今週の内訳を見る（/u }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ガントで開く' }))

    // 欄の件数と同じ一覧になるよう、完了した課題も含め、ステータスとキーワードを外して取る。
    await waitFor(() => {
      expect(callsTo('issues').at(-1)?.params).toMatchObject({
        assigneeIds: '10',
        from: '2026-09-05',
        to: '2026-09-11',
        closed: '1'
      })
    })
    const params = callsTo('issues').at(-1)?.params
    // ガントのマイルストーンの絞り込みも外れる。
    expect(params?.releases).toBeUndefined()
    expect(params?.statuses).toBeUndefined()
    expect(params?.keyword).toBeUndefined()
    expect((screen.getByLabelText('完了を含む') as HTMLInputElement).checked).toBe(true)
  })

  it('リリースを選ぶと期間を空にし、日付を入れるとリリースを外す', async () => {
    installBootstrap({ query: 'projects=100&release=next' })
    install(defaultResponder(true))

    render(<App />)
    const from = (await screen.findByLabelText('開始')) as HTMLInputElement
    expect(from.value).toBe('')
    fireEvent.change(from, { target: { value: '2026-10-01' } })
    expect(from.value).toBe('2026-10-01')
    // 空いていた終了日は既定の期間で埋める（今月の初めから 3 か月後の月末）。
    expect((screen.getByLabelText('終了') as HTMLInputElement).value).toBe('2026-12-31')
    await waitFor(() => {
      expect(callsTo('issues').at(-1)?.params).toMatchObject({ from: '2026-10-01', to: '2026-12-31' })
    })
    expect(callsTo('issues').at(-1)?.params.releases).toBeUndefined()
  })

  it('期間とリリースが両方入った古い URL は、リリースを採る', async () => {
    installBootstrap({ query: 'projects=100&release=next&from=2026-01-01&to=2026-03-31' })
    install(defaultResponder(true))

    render(<App />)
    await waitFor(() => {
      expect(callsTo('issues')).toHaveLength(1)
    })
    expect(callsTo('issues')[0].params.releases).toBe('2026-09-16')
    expect((screen.getByLabelText('開始') as HTMLInputElement).value).toBe('')
  })

  it('表示条件をアドレスバーの URL へ書き出す', async () => {
    installBootstrap({ query: 'projects=100&release=next' })
    install(defaultResponder(true))
    const replace = vi.fn()
    const carrier = window as unknown as { google: { script: Record<string, unknown> } }
    carrier.google.script.history = { replace }

    render(<App />)
    await waitFor(() => {
      expect(replace).toHaveBeenCalled()
    })
    expect(replace.mock.lastCall?.[1]).toMatchObject({ projects: '100', release: 'next' })
  })
})
