// 開いてあるタブの、内容が古くなった印。どれかのタブで、予約・取り消し・ログインなどを終えたら、ほかのタブに付ける
type Mark = (isStale: boolean) => void;
const tabs = new Set<Mark>();

/** タブを開いた。タブが無くなるときに呼ぶものを返す */
export function watchChanges(mark: Mark) {
  tabs.add(mark);
  return () => void tabs.delete(mark);
}

/** mark のタブで、送ったものが終わった。そのタブには、済んだ後の内容が出ている */
export function changed(mark: Mark) {
  for (const one of tabs) one(one !== mark);
}

/**
 * いま読み直すか。見ているタブだけを読み直す。ほかと、送った結果を待っているタブ（読み直すと、結果が見えなくなる）と、欄に打っている
 * タブ（打った内容が消える）は、次に開いたときにする
 */
export const shouldRefresh = (tab: { isFocused: boolean; isStale: boolean; isWaiting: boolean; isEditing: boolean }) =>
  tab.isFocused && tab.isStale && !tab.isWaiting && !tab.isEditing;
