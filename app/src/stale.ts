// ほかのタブで、予約・取り消し・ログインなどを終えた後の読み直し
/** at は、その時刻より前にサーバーに求めた画面が、古くなるもの。isLeaving は、本人でなくなったか（ログアウトなど） */
export type Change = { at: number; isLeaving: boolean };

/** 開いてあるタブ */
export type Tab = {
  /** 出ている画面を、サーバーに求めた時刻 */
  startedAt: number;
  /** ほかのタブで何かを終えた時刻と、本人でなくなった時刻。それより前に求めた画面は、内容が古い */
  changedAt: number;
  leftAt: number;
  /** 欄に打っている */
  isEditing: boolean;
  /** 送って、結果の画面を待っている */
  isWaiting: boolean;
};
const tabs = new Map<Tab, () => void>();

/** タブを開いた。ほかのタブで何かを終えると、tab に時刻を入れて、hear を呼ぶ。タブが無くなるときに呼ぶものを返す */
export function watchChanges(tab: Tab, hear: () => void) {
  tabs.set(tab, hear);
  return () => void tabs.delete(tab);
}

/** own のタブで、送ったものが終わった。そのタブには、済んだ後の内容が出ている */
export function changed(own: Tab, { at, isLeaving }: Change) {
  for (const [tab, hear] of tabs) {
    if (tab === own) continue;
    tab.changedAt = Math.max(tab.changedAt, at);
    if (isLeaving) tab.leftAt = Math.max(tab.leftAt, at);
    hear();
  }
}

/**
 * 見ているタブを、いま読み直すか。isOpening は、ほかのタブから移ってきたとき。見ている間に古くなったら、欄に打っているか、送って
 * まだ済んでいない（isSending。入力の誤りの画面）なら、打った内容が消えるので、次に開いたときにする。送った結果を待つ間は、読み直すと
 * 結果が見えなくなる。本人でなくなったら、その人の内容を残さないように、いつでも読み直す
 */
export function shouldRefresh(tab: Tab, { isOpening, isSending }: { isOpening: boolean; isSending: boolean }) {
  if (tab.startedAt < tab.leftAt) return true;
  if (tab.startedAt >= tab.changedAt || tab.isWaiting) return false;
  return isOpening || !(tab.isEditing || isSending);
}
