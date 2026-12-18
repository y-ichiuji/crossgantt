// 型としてだけ参照する（段数の照合に使う）ので、実行時の import は増やさない。
import type { MAX_GROUP_DEPTH } from '../../shared/filter'
import { projectColor } from '../../shared/gantt'
import {
  describeMilestones,
  formatReleaseDate,
  NEXT_RELEASE,
  nextReleaseDates,
  parseReleaseTokens
} from '../../shared/release'
import { shiftWeek, summaryWeek } from '../../shared/summary-period'
import type {
  GroupBy,
  MemberSummary,
  ProjectSummary,
  ReleaseSummary,
  StatusGroup,
  ViewFilter,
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
}

const GROUP_LABELS: Record<GroupBy, string> = {
  assignee: '担当者別',
  project: 'プロジェクト別',
  milestone: 'マイルストーン別',
  release: 'マイルストーン期限日別',
  category: 'カテゴリ別'
}

/**
 * リリースの選択肢。先頭に「次回」を置き、続けて期限日の昇順に並べる。
 *
 * 期限日の下に、どのプロジェクトのどのマイルストーンかを添える。日付だけでは、
 * 同じ日に期限を迎えるマイルストーンのどれを選んでいるのか分からない。
 *
 * 選択済みの日付が一覧に無い（共有 URL で開いた、マイルストーンがアーカイブされた）
 * ときも、外せるように選択肢へ残す。
 */
function releaseOptions(
  releases: ReleaseSummary[],
  selected: string[],
  today: string,
  projects: readonly ProjectSummary[]
): MultiSelectOption[] {
  const projectKeys = Object.fromEntries(projects.map((project) => [project.id, project.projectKey]))
  const dates = new Set(releases.map((release) => release.dueDate))
  const extra = selected.filter((value) => value !== NEXT_RELEASE && !dates.has(value))
  const dated = [
    ...releases.map((release) => ({
      value: release.dueDate,
      // 期限を過ぎても終わっていないことを、日付で選ぶときにも分かるようにする。
      label: release.unfinished
        ? `${formatReleaseDate(release.dueDate)} 未完了あり`
        : formatReleaseDate(release.dueDate),
      description: describeMilestones(release, projectKeys)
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

/**
 * 表示条件を操作するツールバー。
 *
 * ページごとに中身を変える。サマリーは見ているメンバーについてマイルストーンと期間を並べて
 * 数える画面なので、プロジェクト・見ているメンバー・マイルストーン・期間だけを出す。
 * ステータスやキーワードで絞ると完了した課題が抜けて進み具合が崩れるため、サマリーには出さない。
 */
export function FilterBar({ filter, onChange, projects, members, statuses, releases, today, loading }: Props) {
  return (
    <div className={styles.bar}>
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

      {filter.view === 'summary' ? (
        <SummaryControls
          filter={filter}
          onChange={onChange}
          projects={projects}
          members={members}
          releases={releases}
          today={today}
          loading={loading}
        />
      ) : (
        <GanttControls
          filter={filter}
          onChange={onChange}
          projects={projects}
          members={members}
          statuses={statuses}
          releases={releases}
          today={today}
          loading={loading}
        />
      )}
    </div>
  )
}

/**
 * サマリーの絞り込み。値はガントとは別に持つ（`members` / `summaryReleases` / `summaryFrom` / `summaryTo`）。
 *
 * マイルストーンも期間も、空なら既定（「次回」と今週）で数える。既定で数えていることが分かるよう、
 * マイルストーンの欄には「次回」の日付を、期間の欄には今週の日付を薄く出す。
 */
function SummaryControls({ filter, onChange, projects, members, releases, today, loading }: Omit<Props, 'statuses'>) {
  const isDefaultPeriod = filter.summaryFrom === ''
  const thisWeek = summaryWeek(today)
  const period = isDefaultPeriod ? thisWeek : { from: filter.summaryFrom, to: filter.summaryTo }
  const periodHint = isDefaultPeriod ? '指定しないときは、今週（土曜〜金曜）で数えます' : undefined
  // 今週に戻ったら指定なしにする。日付を残すと、そのブックマークが来週も同じ週を開いてしまう。
  const goWeek = (weeks: number) => {
    const target = shiftWeek(period, weeks)
    onChange(
      target.from === thisWeek.from
        ? { summaryFrom: '', summaryTo: '' }
        : { summaryFrom: target.from, summaryTo: target.to }
    )
  }
  return (
    <>
      <MultiSelect
        label="見ているメンバー"
        emptyLabel="全員"
        searchable
        options={members.map((member) => ({ value: String(member.id), label: member.name }))}
        selected={filter.members.map(String)}
        onChange={(values) => onChange({ members: values.map(Number) })}
        disabled={loading}
      />

      <MultiSelect
        label="マイルストーン"
        emptyLabel={nextLabel(nextReleaseDates(releases, today))}
        searchable
        options={releaseOptions(releases, filter.summaryReleases, today, projects)}
        selected={filter.summaryReleases}
        onChange={(values) => onChange({ summaryReleases: parseReleaseTokens(values) })}
        disabled={loading}
      />

      <label className={styles.field}>
        <span className={styles.label}>開始</span>
        <input
          type="date"
          className={styles.input}
          value={period.from}
          data-default={isDefaultPeriod}
          onChange={(event) => onChange({ summaryFrom: event.target.value })}
          title={periodHint}
        />
      </label>

      <label className={styles.field}>
        <span className={styles.label}>終了</span>
        <input
          type="date"
          className={styles.input}
          value={period.to}
          data-default={isDefaultPeriod}
          onChange={(event) => onChange({ summaryTo: event.target.value })}
          title={periodHint}
        />
      </label>

      <fieldset className={styles.zoomField}>
        <legend className={styles.zoomLabel}>週</legend>
        <div className={styles.zoomGroup}>
          <button type="button" className={styles.zoomButton} onClick={() => goWeek(-1)}>
            ‹ 先週
          </button>
          <button
            type="button"
            className={styles.zoomButton}
            onClick={() => onChange({ summaryFrom: '', summaryTo: '' })}
            aria-pressed={isDefaultPeriod}
          >
            今週
          </button>
          <button type="button" className={styles.zoomButton} onClick={() => goWeek(1)}>
            来週 ›
          </button>
        </div>
      </fieldset>
    </>
  )
}

/** ガントの絞り込み。マイルストーンと期間はどちらか一方だけを持つ。 */
function GanttControls({ filter, onChange, projects, members, statuses, releases, today, loading }: Props) {
  // マイルストーンで絞っている間、期間の欄は空になる。
  const inRelease = filter.releases.length > 0
  const rangeHint = inRelease ? '日付を選ぶと、マイルストーンでの絞り込みを外して期間で表示します' : undefined
  return (
    <>
      <MultiSelect
        label="マイルストーン"
        emptyLabel="指定なし"
        searchable
        options={releaseOptions(releases, filter.releases, today, projects)}
        selected={filter.releases}
        // URL から読み直したときと同じ並びにそろえる。
        onChange={(values) => onChange({ releases: parseReleaseTokens(values) })}
        disabled={loading}
      />

      <label className={styles.field}>
        <span className={styles.label}>開始</span>
        <input
          type="date"
          className={styles.input}
          value={filter.from}
          onChange={(event) => onChange({ from: event.target.value })}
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
          title={rangeHint}
        />
      </label>

      <MultiSelect
        label="担当者"
        emptyLabel="すべて"
        searchable
        options={members.map((member) => ({ value: String(member.id), label: member.name }))}
        selected={filter.assigneeIds.map(String)}
        onChange={(values) => onChange({ assigneeIds: values.map(Number) })}
        disabled={loading}
      />

      <ChartControls filter={filter} onChange={onChange} statuses={statuses} loading={loading} />
    </>
  )
}

/** ガントにだけ出す絞り込みと表示の設定。 */
function ChartControls({
  filter,
  onChange,
  statuses,
  loading
}: Pick<Props, 'filter' | 'onChange' | 'statuses' | 'loading'>) {
  // リリースで絞るときは、期間に関係なくリリースの課題を取得するため、「日付未設定を含む」は効かない。
  const inRelease = filter.releases.length > 0
  return (
    <>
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

      {/*
       * グルーピングは 3 段で 1 つの設定なので fieldset でまとめる。見出しは
       * 「大項目・中項目・小項目」という段のラベルが兼ねるため legend は置かず、
       * 名前は aria-label で与える。legend を重ねると他のフィールドより 1 行ぶん
       * 背が高くなり、ツールバー全体がその高さに合わせて厚くなる。
       */}
      <fieldset className={styles.groupField} aria-label="グルーピング">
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
                  disabled={depth > filter.groupBy.length}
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

      <fieldset className={styles.zoomField}>
        <legend className={styles.zoomLabel}>ズーム</legend>
        <div className={styles.zoomGroup}>
          {(Object.keys(ZOOM_LABELS) as Zoom[]).map((value) => (
            <button
              key={value}
              type="button"
              className={styles.zoomButton}
              onClick={() => onChange({ zoom: value })}
              aria-pressed={value === filter.zoom}
            >
              {ZOOM_LABELS[value]}
            </button>
          ))}
        </div>
      </fieldset>

      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={filter.includeClosed}
          onChange={(event) => onChange({ includeClosed: event.target.checked })}
        />
        <span>完了を含む</span>
      </label>

      <label
        className={styles.checkbox}
        title={inRelease ? 'マイルストーンで絞り込んでいる間は、期間に関係なく表示します' : undefined}
      >
        <input
          type="checkbox"
          checked={filter.includeNoDate}
          onChange={(event) => onChange({ includeNoDate: event.target.checked })}
          disabled={inRelease}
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
    </>
  )
}
