import type { ReactNode } from 'react'

// 型としてだけ参照する（段数の照合に使う）ので、実行時の import は増やさない。
import type { MAX_GROUP_DEPTH } from '../../shared/filter'
import { projectColor } from '../../shared/gantt'
import { formatReleaseDate, NEXT_RELEASE, nextReleaseDates, parseReleaseTokens } from '../../shared/release'
import type {
  GroupBy,
  MemberSummary,
  ProjectSummary,
  ReleaseSummary,
  StatusGroup,
  ViewFilter,
  ViewMode,
  Zoom
} from '../../shared/types'
import { MultiSelect } from './MultiSelect'
import type { MultiSelectOption } from './MultiSelect'

import styles from './FilterBar.module.css'

type Props = {
  filter: ViewFilter
  onChange: (patch: Partial<ViewFilter>) => void
  projects: ProjectSummary[]
  members: MemberSummary[]
  statuses: StatusGroup[]
  /** 選択中のプロジェクトにあるリリース。 */
  releases: ReleaseSummary[]
  /** JST における今日。「次回」がどの日に当たるかを出すために使う。 */
  today: string
  loading: boolean
  /** 右端に並べる操作ボタン（再読込・ログアウトなど）。 */
  actions?: ReactNode
}

const GROUP_LABELS: Record<GroupBy, string> = {
  assignee: '担当者別',
  project: 'プロジェクト別',
  milestone: 'マイルストーン別',
  release: 'リリース日別',
  category: 'カテゴリ別'
}

const VIEW_LABELS: Record<ViewMode, string> = {
  gantt: 'ガント',
  summary: 'サマリー'
}

/**
 * リリースの選択肢。先頭に「次回」を置き、続けて期限日の昇順に並べる。
 *
 * 選択済みの日付が一覧に無い（共有 URL で開いた、マイルストーンがアーカイブされた）
 * ときも、外せるように選択肢へ残す。
 */
function releaseOptions(releases: ReleaseSummary[], selected: string[], today: string): MultiSelectOption[] {
  const dates = new Set(releases.map((release) => release.dueDate))
  const extra = selected.filter((value) => value !== NEXT_RELEASE && !dates.has(value))
  const dated = [
    ...releases.map((release) => ({
      value: release.dueDate,
      // 期限を過ぎても終わっていないことを、日付で選ぶときにも分かるようにする。
      label: release.unfinished
        ? `${formatReleaseDate(release.dueDate)} 未完了あり`
        : formatReleaseDate(release.dueDate)
    })),
    ...extra.map((date) => ({ value: date, label: formatReleaseDate(date) }))
  ].toSorted((a, b) => a.value.localeCompare(b.value))
  return [{ value: NEXT_RELEASE, label: nextLabel(nextReleaseDates(releases, today)) }, ...dated]
}

/** 「次回」の選択肢の表記。期限を過ぎて残っているリリースも含むときは、日付を並べる。 */
function nextLabel(dates: readonly string[]): string {
  if (dates.length === 0) {
    return '次回（予定なし）'
  }
  return `次回（${dates.map(formatReleaseDate).join('・')}）`
}

/**
 * グルーピングの段ごとの見出し。
 *
 * 段数の上限は `shared/filter.ts` が決めるため、要素数をその値に固定する。
 * 片方だけ変えると、select の数と実際に指定できる段数が静かに食い違う。
 * `satisfies` で長さを照合しておけば、ずれたまま通ることはない。
 */
const GROUP_SLOT_LABELS = ['大項目', '中項目', '小項目'] as const satisfies {
  length: typeof MAX_GROUP_DEPTH
}

/** 「なし」を表す select の値。`GroupBy` には無い値を使う。 */
const NO_AXIS = ''

const ZOOM_LABELS: Record<Zoom, string> = {
  day: '日',
  week: '週',
  month: '月'
}

/**
 * 指定した段の軸を差し替えた並びを返す。
 *
 * 「なし」を選んだら、その段から下をまとめて落とす。階層なので、中項目を
 * 空けたまま小項目だけ残すという状態は作らない。
 *
 * 下の段で使っていた軸を選んだ場合は、その軸を下から取り除く。同じ軸が
 * 2 段に並ぶと、下の段は必ず 1 グループだけになり見出しが増えるだけになる。
 */
function replaceAxis(axes: GroupBy[], depth: number, axis: GroupBy | typeof NO_AXIS): GroupBy[] {
  if (axis === NO_AXIS) {
    return axes.slice(0, depth)
  }
  return [...axes.slice(0, depth), axis, ...axes.slice(depth + 1).filter((value) => value !== axis)]
}

/** 表示条件を操作するツールバー。 */
export function FilterBar({ filter, onChange, projects, members, statuses, releases, today, loading, actions }: Props) {
  // リリースで絞るときは、期間に関係なくリリースの課題を取得し、目盛りもそれに合わせて
  // 広げる。期間と「日付未設定を含む」は効かないため、触れないようにして誤解を防ぐ。
  const rangeLocked = filter.releases.length > 0
  // サマリーはリリースごとに数えるだけで、期間・グルーピング・ズーム・完了の行の出し分けを使わない。
  // 押しても画面が変わらず壊れているように見えるため、触れないようにする。
  const chartOnly = filter.view === 'summary'
  const chartOnlyHint = chartOnly ? 'サマリーでは使いません。ガントで使えます' : undefined
  const rangeHint =
    chartOnlyHint ?? (rangeLocked ? 'リリースで絞り込んでいる間は、期間に関係なく表示します' : undefined)
  return (
    <div className={styles.bar}>
      <fieldset className={styles.zoomField}>
        <legend className={styles.zoomLabel}>表示</legend>
        <div className={styles.zoomGroup}>
          {(Object.keys(VIEW_LABELS) as ViewMode[]).map((value) => (
            <button
              key={value}
              type="button"
              className={styles.zoomButton}
              onClick={() => onChange({ view: value })}
              aria-pressed={value === filter.view}
            >
              {VIEW_LABELS[value]}
            </button>
          ))}
        </div>
      </fieldset>

      <MultiSelect
        label="プロジェクト"
        emptyLabel="未選択"
        searchable
        options={projects.map((project) => ({
          value: String(project.id),
          label: `${project.projectKey} ${project.name}`,
          color: projectColor(project.id)
        }))}
        selected={filter.projectIds.map(String)}
        onChange={(values) => onChange({ projectIds: values.map(Number) })}
      />

      <MultiSelect
        label="リリース"
        emptyLabel="指定なし"
        options={releaseOptions(releases, filter.releases, today)}
        selected={filter.releases}
        // URL から読み直したときと同じ並びにそろえる。
        onChange={(values) => onChange({ releases: parseReleaseTokens(values) })}
        disabled={loading}
      />

      <MultiSelect
        label="担当者"
        emptyLabel="すべて"
        searchable
        options={members.map((member) => ({ value: String(member.id), label: member.name }))}
        selected={filter.assigneeIds.map(String)}
        onChange={(values) => onChange({ assigneeIds: values.map(Number) })}
        disabled={loading}
      />

      <MultiSelect
        label="ステータス"
        emptyLabel="完了以外すべて"
        options={statuses.map((status) => ({
          value: status.name,
          label: status.name,
          color: status.color ?? undefined
        }))}
        selected={filter.statusNames}
        onChange={(values) => onChange({ statusNames: values })}
        disabled={loading}
      />

      <label className={styles.field}>
        <span className={styles.label}>開始</span>
        <input
          type="date"
          className={styles.input}
          value={filter.from}
          onChange={(event) => onChange({ from: event.target.value })}
          disabled={rangeLocked || chartOnly}
          title={rangeHint}
        />
      </label>

      <label className={styles.field}>
        <span className={styles.label}>終了</span>
        <input
          type="date"
          className={styles.input}
          value={filter.to}
          onChange={(event) => onChange({ to: event.target.value })}
          disabled={rangeLocked || chartOnly}
          title={rangeHint}
        />
      </label>

      {/*
       * グルーピングは 3 段で 1 つの設定なので fieldset でまとめる。見出しは
       * 「大項目・中項目・小項目」という段のラベルが兼ねるため legend は置かず、
       * 名前は aria-label で与える。legend を重ねると他のフィールドより 1 行ぶん
       * 背が高くなり、ツールバー全体がその高さに合わせて厚くなる。
       */}
      <fieldset className={styles.groupField} aria-label="グルーピング" title={chartOnlyHint}>
        <div className={styles.groupSlots}>
          {GROUP_SLOT_LABELS.map((slotLabel, depth) => {
            // 上の段で使った軸は選べないようにする。1 つ上が「なし」の段も
            // 選べない（中項目を空けたまま小項目だけ置くことはできない）。
            const used = new Set(filter.groupBy.slice(0, depth))
            return (
              <label key={slotLabel} className={styles.groupSlot}>
                <span className={styles.label}>{slotLabel}</span>
                <select
                  className={styles.groupSelect}
                  value={filter.groupBy[depth] ?? NO_AXIS}
                  disabled={chartOnly || depth > filter.groupBy.length}
                  onChange={(event) =>
                    onChange({
                      groupBy: replaceAxis(filter.groupBy, depth, event.target.value as GroupBy | typeof NO_AXIS)
                    })
                  }
                >
                  {/* 大項目は必ず 1 つ要る。ここを空にすると 1 行も描けない。 */}
                  {depth > 0 ? <option value={NO_AXIS}>なし</option> : null}
                  {(Object.keys(GROUP_LABELS) as GroupBy[])
                    .filter((value) => !used.has(value))
                    .map((value) => (
                      <option key={value} value={value}>
                        {GROUP_LABELS[value]}
                      </option>
                    ))}
                </select>
              </label>
            )
          })}
        </div>
      </fieldset>

      <fieldset className={styles.zoomField} title={chartOnlyHint}>
        <legend className={styles.zoomLabel}>ズーム</legend>
        <div className={styles.zoomGroup}>
          {(Object.keys(ZOOM_LABELS) as Zoom[]).map((value) => (
            <button
              key={value}
              type="button"
              className={styles.zoomButton}
              onClick={() => onChange({ zoom: value })}
              aria-pressed={value === filter.zoom}
              disabled={chartOnly}
            >
              {ZOOM_LABELS[value]}
            </button>
          ))}
        </div>
      </fieldset>

      <label className={styles.checkbox} title={chartOnlyHint}>
        <input
          type="checkbox"
          checked={filter.includeClosed}
          onChange={(event) => onChange({ includeClosed: event.target.checked })}
          disabled={chartOnly}
        />
        <span>完了を含む</span>
      </label>

      <label className={styles.checkbox} title={rangeHint}>
        <input
          type="checkbox"
          checked={filter.includeNoDate}
          onChange={(event) => onChange({ includeNoDate: event.target.checked })}
          disabled={rangeLocked || chartOnly}
        />
        <span>日付未設定を含む</span>
      </label>

      <label className={styles.fieldGrow}>
        <span className={styles.label}>キーワード</span>
        <input
          type="search"
          className={styles.input}
          value={filter.keyword}
          onChange={(event) => onChange({ keyword: event.target.value })}
          placeholder="件名で検索"
        />
      </label>

      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </div>
  )
}
