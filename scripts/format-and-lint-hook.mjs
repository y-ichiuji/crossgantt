/**
 * Claude Code の PostToolUse フックから呼ばれ、編集されたファイルを整形して lint する。
 *
 * 標準入力でフックのイベント JSON を受け取り、`tool_input.file_path` を取り出す。
 * 整形は常に適用し、lint エラーが残っている場合は exit 2 で Claude に差し戻す。
 * 実行するコマンドは `pnpm run verify` と揃えてあり、フックを通ったファイルは
 * そのファイル自身については CI でも同じ検査を通る。編集で他のファイルに生じた
 * 型エラーまでは見ないため、それは `pnpm lint` で確認する。
 *
 * シェルスクリプトではなく Node で書いているのは、このリポジトリの全ファイルを
 * oxfmt / oxlint の対象に収めるため。`.sh` を 1 つ残すと、そのためだけに
 * shellcheck（インストール時にバイナリを取得する）を足すことになる。
 *
 * 使い方: node scripts/format-and-lint-hook.mjs < event.json
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

/** oxfmt が整形できる拡張子。ここに無いものは整形せず lint だけ行う。 */
const FORMAT_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.yml',
  '.yaml',
  '.css',
  '.md'
]

/** スペルチェックしても意味がなく、cspell も読めないファイル。 */
const BINARY_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.pdf',
  '.zip',
  '.gz'
]

const GITHUB_WORKFLOW_DIR = '.github/workflows'

/**
 * 上から順に評価し、`appliesTo` が真になるものを全て実行する。
 *
 * 1 ファイルに複数の lint が当たることがある（例: ワークフローの YAML は
 * actionlint と cspell の両方）。`command` は node_modules/.bin のコマンド名、
 * `script` はこのリポジトリのスクリプトを指す。
 *
 * @typedef {{ appliesTo: (file: string) => boolean, args: (file: string) => string[] }} LinterTarget
 * @typedef {LinterTarget & { command: string }} CommandLinter
 * @typedef {LinterTarget & { script: string }} ScriptLinter
 * @typedef {CommandLinter | ScriptLinter} Linter
 */

/** @type {Linter[]} */
const LINTERS = [
  {
    // type-aware ルールと型チェックは .oxlintrc.json の options で有効にしてある。
    // 型エラーは渡したファイルのぶんだけ報告されるため、編集で壊れた別ファイルは
    // pnpm lint（全ファイルが対象）で検出する。
    appliesTo: (file) => hasExtension(file, ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']),
    command: 'oxlint',
    args: (file) => [file]
  },
  {
    appliesTo: (file) => hasExtension(file, ['.css']),
    command: 'stylelint',
    args: (file) => [file]
  },
  {
    appliesTo: (file) => hasExtension(file, ['.md']),
    command: 'markdownlint-cli2',
    args: (file) => [file]
  },
  {
    // actionlint はファイル単位の引数を取らず、ワークフロー全体をまとめて検査する。
    appliesTo: (file) => isGithubWorkflow(file) && hasExtension(file, ['.yml', '.yaml']),
    script: 'scripts/actionlint.mjs',
    args: () => []
  },
  {
    // スペルチェックはファイルの種類を問わず全てに当てる。
    appliesTo: (file) => !hasExtension(file, BINARY_EXTENSIONS),
    command: 'cspell',
    args: (file) => ['--no-progress', '--no-summary', '--show-suggestions', '--dot', file]
  }
]

/**
 * 拡張子が候補のいずれかと一致するか。
 *
 * @param {string} file
 * @param {string[]} extensions
 */
function hasExtension(file, extensions) {
  return extensions.includes(path.extname(file).toLowerCase())
}

/**
 * GitHub Actions のワークフローとして置かれているか。
 *
 * @param {string} file
 */
function isGithubWorkflow(file) {
  return path.dirname(file).split(path.sep).join('/') === GITHUB_WORKFLOW_DIR
}

/** Claude Code が worktree を作るディレクトリ。 */
const WORKTREES_DIR = path.join('.claude', 'worktrees')

/**
 * 検査の基準にするチェックアウトのルートを返す。
 *
 * Claude Code の worktree（`.claude/worktrees/<name>/`）で作業していても、
 * `CLAUDE_PROJECT_DIR` は本体のルートを指す。本体から worktree 内のファイルを
 * 検査すると、oxlint は worktree の `.oxlintrc.json` を入れ子の設定として読んで
 * jsPlugins を二重に登録しようとして失敗し、cspell は `.gitignore` に従って
 * ファイルを読み飛ばす。そのため worktree 内のファイルはその worktree を基準にする。
 *
 * 基準にしたディレクトリの `node_modules/.bin` とスクリプトを実行するため、
 * worktree の置き場所にあるものだけを認め、それ以外は本体のルートを返す。
 * プロジェクト内に置かれた無関係なリポジトリのコードを実行しないためである。
 *
 * @param {string} file
 * @param {string} projectDir
 */
function findCheckoutRoot(file, projectDir) {
  const worktreesDir = path.join(projectDir, WORKTREES_DIR)
  const relative = path.relative(worktreesDir, file)
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    return projectDir
  }

  const worktree = path.join(worktreesDir, relative.split(path.sep)[0])
  return existsSync(path.join(worktree, '.git')) ? worktree : projectDir
}

/** 標準入力を最後まで読む。 */
async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * node_modules/.bin のコマンドを同期実行する。
 *
 * 戻り値の `stdout` / `stderr` を nullable にしているのは、@types/node が
 * encoding 付きで `string` と宣言しているのに対し、コマンドそのものを
 * 起動できなかった場合は実際には `null` が入るため。
 *
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {string} binDir `node_modules/.bin` を持つディレクトリ
 * @returns {{ status: number | null, stdout: string | null, stderr: string | null }}
 */
function run(command, args, cwd, binDir) {
  return spawnSync(path.join(binDir, 'node_modules', '.bin', command), args, {
    cwd,
    encoding: 'utf8'
  })
}

/**
 * このリポジトリの Node スクリプトを同期実行する。
 *
 * @param {string} script
 * @param {string[]} args
 * @param {string} cwd
 * @returns {{ status: number | null, stdout: string | null, stderr: string | null }}
 */
function runScript(script, args, cwd) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' })
}

const projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd()

let filePath
try {
  const payload = JSON.parse(await readStdin())
  filePath = payload?.tool_input?.file_path
} catch {
  // フックのイベントが読めなくても、編集自体を止める理由にはならない。
  process.exit(0)
}

if (typeof filePath !== 'string' || filePath === '') {
  process.exit(0)
}

// プロジェクト外のファイル（一時ディレクトリなど）は対象外。
const relative = path.relative(projectDir, filePath)
if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
  process.exit(0)
}

if (!existsSync(filePath)) {
  process.exit(0)
}

const projectRoot = path.resolve(projectDir)
const checkoutDir = findCheckoutRoot(path.resolve(filePath), projectRoot)
// worktree でまだ依存を入れていなければ本体のものを使う。
const binDir = existsSync(path.join(checkoutDir, 'node_modules', '.bin')) ? checkoutDir : projectRoot
const target = path.relative(checkoutDir, filePath)

if (hasExtension(target, FORMAT_EXTENSIONS)) {
  run('oxfmt', [target], checkoutDir, binDir)
}

const failures = []
for (const linter of LINTERS) {
  if (!linter.appliesTo(target)) {
    continue
  }

  const args = linter.args(target)
  const label = 'command' in linter ? linter.command : linter.script
  const result =
    'command' in linter ? run(linter.command, args, checkoutDir, binDir) : runScript(linter.script, args, checkoutDir)

  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    failures.push(`${label} が ${target} で問題を報告しました。修正してください。\n\n${output}`)
  }
}

if (failures.length > 0) {
  process.stderr.write(`${failures.join('\n\n')}\n`)
  process.exit(2)
}
