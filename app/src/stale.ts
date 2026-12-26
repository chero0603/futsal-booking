// 出ている画面の読み直し。ほかのタブで、予約・取り消し・ログインなどを終えた後と、日付が変わってからアプリに戻ったとき
/** at は、その時刻より前にサーバーに求めた画面が、古くなるもの。isLeaving は、本人でなくなったか（ログアウトなど） */
export type Change = { at: number; isLeaving: boolean };

/** 開いてあるタブ */
export type Tab = {
  /** 出ている画面を、サーバーに求めた時刻 */
  startedAt: number;
  /** ほかのタブで何かを終えたか、日付が変わった時刻と、本人でなくなった時刻。それより前に求めた画面は、内容が古い */
  changedAt: number;
  leftAt: number;
  /** 欄に打っている */
  isEditing: boolean;
  /** 送って、結果の画面を待っている */
  isWaiting: boolean;
  /** 欄に打った回数と、ほかの画面へ進もうとした回数の合計 */
  uses: number;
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

const HOUR = 3_600_000;
/** now の日の、日本時間の 0 時（スマホの時刻帯は使わない） */
const midnight = (now: number) => now - ((now + 9 * HOUR) % (24 * HOUR));
/**
 * アプリに戻った。前の日に求めた画面は、受付の入口や「今日」の予約が古いので、日付が変わった時刻を入れる。画面がまだ出ていなければ、
 * はじめの読み込みの途中なので、何もしない
 */
export function resumed(tab: Tab, now: number) {
  if (tab.startedAt > 0) tab.changedAt = Math.max(tab.changedAt, midnight(now));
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

/**
 * 読み直すかを、サーバーに届くか（isReachable）を確かめてから決める。圏外では、「通信できません」で隠さずに、前の画面を残し、次に開いた
 * ときに、また試す。待つ間に打つか、ほかの画面へ進んだら、それが消えるので、次に開いたときにする。本人でなくなったら、その人の内容を
 * 残さないように、届かなくても読み直す
 */
export async function isReadyToRefresh(
  tab: Tab,
  isOpening: boolean,
  { isSending, isReachable }: { isSending: () => boolean; isReachable: () => Promise<boolean> },
) {
  const isOld = () => shouldRefresh(tab, { isOpening, isSending: isSending() });
  if (!isOld()) return false;
  if (tab.startedAt < tab.leftAt) return true;
  const { uses } = tab;
  return (await isReachable()) && tab.uses === uses && isOld();
}
