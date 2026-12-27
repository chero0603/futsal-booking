// 出ている画面の読み直し。ほかのタブで、予約・取り消し・ログインなどを終えた後と、日付が変わってからアプリに戻ったとき
/** at は、その時刻より前にサーバーに求めた画面が、古くなるもの。isLeaving は、本人でなくなったか（ログアウトなど） */
export type Change = { at: number; isLeaving: boolean };

/**
 * 送って、まだ済んでいないもの（at は、送った時刻）。from は、送ったときに開いていた画面で、page は、それを求めた時刻（結果の画面が出始め
 * たら、その画面のもの）。state は、どこまで進んだか
 * - opening: 結果の画面が出始めた
 * - loaded: それが読み終わった。済んだものは、その画面の知らせ（opened）で消えるので、残るのは、入力の誤りの画面のとき
 * - moved: そこから、直して送らずに、ほかの画面へ進んだ
 * - unknown: 結果の画面が読み終わる前に、ほかの画面へ進んだなどで、分からない
 */
export type Sending = Change & {
  from: string;
  page: number;
  state: "sent" | "opening" | "loaded" | "moved" | "unknown";
};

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
  /** リンクなどで進もうとして、次の画面がまだ開いていない。at は進もうとした時刻、from は、そのとき出ていた画面の startedAt */
  going: { at: number; from: number } | null;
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
    // 本人でなくなったら、いつ求めた画面でも、履歴には前の人の画面が残っている。スマホの時計が戻ると、求めた時刻がいまより先になり、どちらが
    // 先か比べられない。どちらも、古い画面とみなす
    if (isLeaving || tab.startedAt > Date.now()) tab.startedAt = 0;
    tab.changedAt = Math.max(tab.changedAt, at);
    if (isLeaving) tab.leftAt = Math.max(tab.leftAt, at);
    hear();
  }
}

const HOUR = 3_600_000;
/** now の日の、日本時間の 0 時（スマホの時刻帯は使わない） */
const midnight = (now: number) => now - ((now + 9 * HOUR) % (24 * HOUR));
/**
 * アプリに戻ったか、タブを開いた。前の日に求めた画面は、受付の入口や「今日」の予約が古いので、日付が変わった時刻を入れる。画面がまだ
 * 出ていなければ、はじめの読み込みの途中なので、何もしない
 */
export function resumed(tab: Tab, now: number) {
  if (tab.startedAt > 0) tab.changedAt = Math.max(tab.changedAt, midnight(now));
}

/** 画面 from から送った */
export function sent(tab: Tab, from: string, isLeaving: boolean): Sending {
  tab.isWaiting = true;
  const page = tab.startedAt;
  return { at: Date.now(), isLeaving, from, page, state: page ? "sent" : "unknown" };
}
/** 画面が出たときと、打つたびの知らせ（app/src/bridge.ts の TELL_EDITING）。送った後に出た別の画面が、送った結果 */
export function appeared(tab: Tab, sending: Sending | null, startedAt: number, isEditing: boolean) {
  if (sending?.state === "sent" && sending.page !== startedAt)
    Object.assign(sending, { page: startedAt, state: "opening" });
  Object.assign(tab, { startedAt, isEditing });
  if (isEditing) tab.uses++;
}
/**
 * 画面が読み終わった。Android では、読み終わる前にほかの画面へ進んだときも届く。送った結果が出たら、入力の誤りの画面で直す内容が、それまでに
 * ほかのタブで終わったもののために、消えないようにする
 */
export function loaded(tab: Tab, sending: Sending | null) {
  if (sending?.state === "opening") sending.state = "loaded";
  if (tab.isWaiting) Object.assign(tab, { isWaiting: false, changedAt: 0, going: null });
}
/** startedAt に求めた画面が、送った結果か。分からなければ、結果とみなす（本人でなくなったのを、見落とさないように） */
export const isResult = ({ page, state }: Sending, startedAt: number) => state !== "moved" || page === startedAt;

/** 次の画面を待つ長さ。届かなくても、いつまでも読み直せないことにならないように */
const GOING_MS = 10_000;
/** 画面 from から to へ進もうとした。「戻る」の先は、分からないので null。画面の中の # のリンクと、同じ画面の読み直しでは、待つ画面が無い */
export function went(tab: Tab, sending: Sending | null, from: string, to: string | null) {
  tab.uses++;
  if (sending?.state === "opening") sending.state = "unknown";
  if (sending?.state === "loaded") sending.state = "moved";
  if (to?.split("#")[0] !== from.split("#")[0]) tab.going = { at: Date.now(), from: tab.startedAt };
}
/** 進もうとした先の画面を、待っているか。スマホの時計が戻っていたら、待っていないことにする */
function isGoing({ going }: Tab) {
  const waited = going ? Date.now() - going.at : -1;
  return waited >= 0 && waited < GOING_MS;
}

/**
 * 見ているタブを、いま読み直すか。isOpening は、ほかのタブから移ってきたとき。見ている間に古くなったら、欄に打っているか、送って
 * まだ済んでいない（isSending。入力の誤りの画面）なら、打った内容が消えるので、次に開いたときにする。送った結果や、リンクの先の
 * 画面を待つ間は、読み直すと、それが開かない。本人でなくなったら、その人の内容を残さないように、いつでも読み直す
 */
export function shouldRefresh(tab: Tab, { isOpening, isSending }: { isOpening: boolean; isSending: boolean }) {
  if (tab.startedAt < tab.leftAt) return true;
  if (tab.startedAt >= tab.changedAt || tab.isWaiting || isGoing(tab)) return false;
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

/** タブを映しているもの（web.tsx） */
type View = {
  /** いま見ているタブか */
  isSeen: () => boolean;
  isSending: () => boolean;
  isReachable: () => Promise<boolean>;
  /** 戻る履歴を残して、画面を読み直す */
  reload: () => void;
  /** 戻る履歴ごと画面を捨てて、開き直す */
  discard: () => void;
};

/**
 * タブの画面を、新しく保つ。見ていないタブは、次に開いたときに読み直す。本人でなくなったときだけは、見ていないタブも、サーバーに届くかに
 * よらず、すぐに捨てる。読み直すだけでは、iPhone で、画面の端からなぞって戻ると、前の人の画面の絵が見え、開いたタブにも、新しい画面が
 * 届くまで、前の人の画面が出るため
 */
export function keepFresh(tab: Tab, { isSeen, reload, discard, ...view }: View) {
  const refresh = async (isOpening: boolean) => {
    const isTarget = () => tab.changedAt > 0 && (isSeen() || tab.leftAt > 0);
    // サーバーに届くかを待つ間に、ほかのタブへ移るか、もう一度開いて読み直していることがあるので、待った後にも見る
    if (!isTarget() || !(await isReadyToRefresh(tab, isOpening, view)) || !isTarget()) return;
    const run = tab.leftAt > 0 ? discard : reload;
    Object.assign(tab, { changedAt: 0, leftAt: 0 });
    run();
  };
  return {
    /** ほかのタブで、送ったものが終わった（watchChanges） */
    heard: () => refresh(false),
    /** ほかのタブから移ってきた */
    opened: () => {
      resumed(tab, Date.now());
      return refresh(true);
    },
    /** アプリに戻った */
    returned: () => {
      resumed(tab, Date.now());
      return refresh(false);
    },
    /** startedAt に求めた画面が開いた。進もうとした先の画面なら、待つ間に見送った読み直しを、もう一度決める */
    arrived: async (startedAt: number) => {
      if (!tab.going || !startedAt || tab.going.from === startedAt) return;
      tab.going = null;
      // 打っているかの知らせは、これより後に届くことがある（Android）
      if (tab.startedAt !== startedAt) Object.assign(tab, { startedAt, isEditing: false });
      await refresh(false);
    },
  };
}
