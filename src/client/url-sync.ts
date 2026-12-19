/**
 * 表示条件をアドレスバーの URL へ書き出す。
 *
 * 画面はサンドボックス iframe の中で動くため、`history.replaceState` では最上位の
 * URL を変えられない。Apps Script が用意する `google.script.history.replace` は
 * 最上位の URL のクエリを書き換えられるので、これを使う。書き換えた URL は
 * そのままブックマークや共有に使え、開くと `doGet` が同じクエリを受け取る。
 */

import { decodeQuery } from '../shared/filter'

/** `google.script.history` の形。使うのは `replace` だけ。 */
type ScriptHistory = {
  replace: (state: unknown, params: Record<string, string>) => void
}

type HistoryCarrier = {
  google?: { script?: { history?: ScriptHistory } }
}

function scriptHistory(): ScriptHistory | null {
  if (typeof window === 'undefined') {
    return null
  }
  return (window as unknown as HistoryCarrier).google?.script?.history ?? null
}

/**
 * `filterToQuery` が組み立てたクエリ文字列を、キーと復号済みの値の組へ戻す。
 *
 * `google.script.history.replace` は値を自分で符号化するため、符号化したまま
 * 渡すと二重に符号化される。分解の規則は表示条件の解釈（`parseFilter`）と揃える。
 */
export function queryToParams(query: string): Record<string, string> {
  return Object.fromEntries(decodeQuery(query))
}

/**
 * アドレスバーのクエリを置き換える。履歴は増やさない。
 *
 * Apps Script の外（`vite dev` やテスト）では何もしない。
 */
export function replaceAddressQuery(query: string): void {
  scriptHistory()?.replace(null, queryToParams(query))
}
