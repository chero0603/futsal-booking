// 出ている画面の読み直しと、前の人の画面を残さないこと。ほかのタブで、予約・取り消し・ログインなどを終えた後と、日付が変わってからアプリに戻った
// とき、ログインが切れるか、使う人が替わったとき
/** at は、その時刻より前にサーバーに求めた画面が、古くなるもの。isLeaving は、本人でなくなったか（ログアウト・退会・登録をやめる） */
export type Change = { at: number; isLeaving: boolean };

/** 画面を使っている人の印（src/http/opened-by.ts の appMarks）。空なら、だれも本人を確かめていない */
type Who = readonly string[];
/**
 * 画面がだれのものかの印。会員の画面は、会員の印（アドレスを変えた後に、ほかの人が、前のアドレスで会員になることがある）。登録なしの人の画面は、
 * アドレスの印（会員になっても、同じ人）。空なら、だれのものでもない
 */
type Owner = readonly string[];
const ownerOf = (who: Who): Owner => who.slice(0, 1);
/** 画面が、いまの人 now のものか */
const isSame = (owner: Owner, now: Who) => owner.some((mark) => now.includes(mark));
/** 印の無い画面（デプロイの前から開いていた）の人。印のあるどの人とも違うとみなす */
const UNKNOWN: Who = ["?"];
/**
 * 最後に本人を確かめた人（who）と、いまも使っているか（isIn。ログインか、登録なしの確認が切れていれば false）。metAt と at は、それぞれが
 * 分かった画面を、サーバーに求めた時刻
 */
const user: { who: Who; metAt: number; isIn: boolean; at: number } = { who: [], metAt: 0, isIn: false, at: 0 };

/** 出た画面。who は、印の無い画面なら null。isLoggingIn は、ログインの途中の画面か（読み終わるまでは分からないので null） */
type Shown = { startedAt: number; who: Who | null; isLoggingIn: boolean | null };

/** 開いてあるタブ */
export type Tab = {
  /** 出ている画面を、サーバーに求めた時刻 */
  startedAt: number;
  /** ほかのタブで何かを終えたか、日付が変わった時刻と、本人でなくなった時刻。それより前に求めた画面は、内容が古い */
  changedAt: number;
  leftAt: number;
  /** 欄に打っている */
  isEditing: boolean;
  /** 打ちかけたまま、ほかの画面へ進んだ。戻る履歴に、打ちかけの画面が残っている */
  hasDraft: boolean;
  /** 送って、結果の画面を待っている */
  isWaiting: boolean;
  /** リンクなどで進もうとして、次の画面がまだ開いていない。at は進もうとした時刻、from は、そのとき出ていた画面の startedAt */
  going: { at: number; from: number } | null;
  /** 欄に打った回数と、ほかの画面へ進もうとした回数の合計 */
  uses: number;
  /** 出ている画面の人と、それがログインの途中の画面か（Shown と同じ） */
  who: Owner;
  isLoggingIn: boolean | null;
  /** 最後に送ったときに、出ていた画面の人 */
  sentBy: Owner;
  /** 出ている画面と戻る履歴に残っている、本人を確かめた人たち。戻る履歴ごと捨てるまで、減らさない */
  owners: readonly Owner[];
  /** 前の人の画面を隠して読み直した時刻。それより後に求めた画面が出たら、隠すのをやめる */
  coveredAt: number;
};
/** 何も出していないタブ */
export const newTab = (): Tab => ({ startedAt: 0, uses: 0, ...EMPTY });
/** 戻る履歴ごと画面を捨てたときに、忘れること。待っていた返事も、もう届かない */
const EMPTY = {
  changedAt: 0,
  leftAt: 0,
  isEditing: false,
  hasDraft: false,
  isWaiting: false,
  going: null,
  who: [],
  isLoggingIn: false,
  sentBy: [],
  owners: [],
  coveredAt: 0,
} as const;
export const emptied = (tab: Tab) => Object.assign(tab, EMPTY);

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

/** 送った。欄に打ったものは、もう打ちかけではない。返すのは、いまの時刻からの変化 */
export function sent(tab: Tab, isLeaving: boolean): Change {
  Object.assign(tab, { isWaiting: true, isEditing: false, sentBy: tab.who });
  return { at: Date.now(), isLeaving };
}
/** 画面が出たときと、打つたびの知らせ（app/src/bridge.ts の TELL_EDITING） */
export function appeared(tab: Tab, startedAt: number, isEditing: boolean) {
  if (tab.isEditing && tab.startedAt !== startedAt) tab.hasDraft = true;
  Object.assign(tab, { startedAt, isEditing });
  if (isEditing) tab.uses++;
}
/** 画面が読み終わった。送った結果が出たら、入力の誤りの画面で直す内容が、それまでにほかのタブで終わったもののために、消えないようにする */
export function loaded(tab: Tab) {
  if (tab.isWaiting) Object.assign(tab, { isWaiting: false, changedAt: 0, going: null });
}

/** 次の画面を待つ長さ。届かなくても、いつまでも読み直せないことにならないように */
const GOING_MS = 10_000;
/** 画面 from から to へ進もうとした。「戻る」の先は、分からないので null。画面の中の # のリンクと、同じ画面の読み直しでは、待つ画面が無い */
export function went(tab: Tab, from: string, to: string | null) {
  tab.uses++;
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

/** タブで見せないもの。back は、戻る履歴だけ、page は、出ている画面も */
export type Hidden = "back" | "page" | null;

/** タブを映しているもの（web.tsx） */
type View = {
  /** いま見ているタブか */
  isSeen: () => boolean;
  isSending: () => boolean;
  isReachable: () => Promise<boolean>;
  /** 戻る履歴を残して、画面を読み直す */
  reload: () => void;
  /** 戻る履歴ごと画面を捨てて、読み直すアドレスを開く */
  discard: () => void;
  /** 戻る履歴ごと画面を捨てて、出ている画面と同じアドレスを開く（前の操作の知らせも、もう一度出す） */
  restart: () => void;
  hide: (hidden: Hidden) => void;
};

/**
 * now の人が本人を確かめた後の、owner の印。登録なしで使い始めた人が会員になったら、会員の印でも、その人の画面と分かるようにする（後でアドレスを
 * 変えると、アドレスの印では分からなくなる）。変える前のアドレスの印は、除く（ほかの人が使うことがある）
 */
const learned = (owner: Owner, now: Who): Owner =>
  isSame(owner, now) ? [...new Set([...ownerOf(now), ...owner.filter((mark) => now.includes(mark))])] : owner;
/** タブに画面が出た。それまでに分かった画面よりも、後に求めたものなら、使っている人が分かる */
function met(tab: Tab, { who: marks, startedAt, isLoggingIn }: Shown) {
  const who = marks ?? UNKNOWN;
  // 前に求めた画面が、後から届くことがある。スマホの時計が戻ると、どちらが先か比べられないので、後から届いた方にする
  const isNews = (at: number) => startedAt >= at || at > Date.now();
  const isLatest = isNews(user.at);
  if (who.length && (isLatest || isNews(user.metAt))) Object.assign(user, { who, metAt: startedAt });
  if (isLatest) Object.assign(user, { isIn: who.length > 0, at: startedAt });
  const owner = learned(ownerOf(who), user.who);
  for (const t of tabs.keys()) {
    Object.assign(t, { who: learned(t.who, user.who), owners: t.owners.map((o) => learned(o, user.who)) });
  }
  const isListed = !who.length || tab.owners.some((o) => String(o) === String(owner));
  Object.assign(tab, { who: owner, isLoggingIn, owners: isListed ? tab.owners : [...tab.owners, owner] });
}
/** who が、いま使っている人か */
const isUser = (who: Who) => user.isIn && isSame(ownerOf(who), user.who);
/** 最後に本人を確かめた人のほかに、だれかの画面が、出ているか、戻る履歴に残っているか */
const hasOther = ({ owners }: Tab) => owners.some((owner) => !isSame(owner, user.who));
/** 出ている画面にも戻る履歴にも、いま使っている人のほかに、だれの画面も残っていないか */
const isClean = (tab: Tab) => !tab.owners.length || (user.isIn && !hasOther(tab));

/**
 * タブの画面を、新しく保つ。見ていないタブは、次に開いたときに読み直す。本人でなくなったときだけは、見ていないタブも、サーバーに届くかに
 * よらず、すぐに捨てる。読み直すだけでは、iPhone で、画面の端からなぞって戻ると、前の人の画面の絵が見え、開いたタブにも、新しい画面が
 * 届くまで、前の人の画面が出るため
 */
export function keepFresh(tab: Tab, { isSeen, reload, discard, restart, hide, ...view }: View) {
  /** 戻る履歴ごと捨てて、開き直す */
  const drop = (open: () => void) => {
    emptied(tab);
    open();
  };
  /** reloadedAt は、隠して読み直したときの時刻 */
  const cover = (hidden: Hidden, reloadedAt = 0) => {
    tab.coveredAt = reloadedAt;
    hide(hidden);
  };
  /**
   * いま使っている人のものでない画面が、タブに残っていれば、見せない。返すのは、残っていたか。別の人になったら、捨てる。だれも本人を確かめて
   * いない（ログインか、登録なしの確認が切れた）間は、同じ人がログインし直すと、打ちかけの画面に戻れるように、残したまま隠す
   */
  const guard = (isOpening: boolean) => {
    if (isClean(tab)) {
      cover(null);
      return false;
    }
    // だれもいなくなる前に別の人が使っていたら、その前の人の画面に、続ける人はいない
    if (user.isIn || (tab.who.length && !isSame(tab.who, user.who))) drop(discard);
    else if (!tab.who.length) {
      // このタブで、ログイン画面か、だれでも開ける画面に進んだ。だれでも開ける画面では、「戻る」を使えるように、読み終わったら、履歴を新しくする
      if (tab.isLoggingIn !== false || tab.hasDraft) cover("back");
      else drop(restart);
    } else if (!isSeen()) cover("page");
    // 見ている間に、ほかのタブで分かった。欄に打っているなら、いまの人の画面なので、次に開いたときにする。もう読み直しているなら、それを待つ
    else if (isOpening || !(tab.coveredAt || tab.isEditing || view.isSending())) {
      if (!tab.hasDraft) drop(discard);
      else {
        cover("page", Date.now());
        reload();
      }
    }
    // 続けている間も、その前に使った人の画面には戻さない
    else if (hasOther(tab) && !tab.coveredAt) cover("back");
    return true;
  };
  const hearOthers = () => {
    for (const [other, hear] of tabs) if (other !== tab) hear();
  };
  const refresh = async (isOpening: boolean) => {
    if (!tab.leftAt && guard(isOpening)) return;
    const isTarget = () => tab.changedAt > 0 && (isSeen() || tab.leftAt > 0);
    // サーバーに届くかを待つ間に、ほかのタブへ移るか、もう一度開いて読み直していることがあるので、待った後にも見る
    if (!isTarget() || !(await isReadyToRefresh(tab, isOpening, view)) || !isTarget()) return;
    if (tab.leftAt) return drop(discard);
    tab.changedAt = 0;
    reload();
  };
  return {
    /** どこかのタブで、画面が開くか、送ったものが終わった（watchChanges）。ほかのタブへ移った */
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
    /**
     * 画面が出たときと、打つたびの知らせ。読み直した画面が出たら、前の人の画面は、もう出ていない。サーバーの誤りの画面は、開いたと知らせて
     * こない（arrived が呼ばれない）ので、ここで隠すのをやめる
     */
    edited: (startedAt: number, isEditing: boolean) => {
      appeared(tab, startedAt, isEditing);
      if (tab.coveredAt && startedAt >= tab.coveredAt) cover("back");
    },
    /**
     * 画面のスクリプトが動いた。画面が開いた知らせ（arrived）より先に届き、読み終わる前にほかの画面へ進んだときと、フォームを送った結果の画面
     * （isAnswer）では、これしか届かない。その画面も戻る履歴に残るので、だれのものかを覚える。前の画面と別の人なら、戻る先を隠し、どちらの人が
     * 戻っても捨てる。使う人が替わったか、だれもいなくなったと分かったら、ほかのタブにも、読み終わるのを待たずに見直させる（待つと、その間、
     * 前の人の画面が見える）。退会などを送ったのに、結果の画面が本人のままなら、断られて、何も終わっていない。返すのは、
     * 送って、まだ済んでいないもの
     */
    told: ({ isAnswer, ...page }: { startedAt: number; who: Who; isAnswer: boolean }, sending: Change | null) => {
      const { who } = page;
      const isRefused = isAnswer && sending?.isLeaving === true && isSame(tab.sentBy, who);
      met(tab, { ...page, isLoggingIn: null });
      hearOthers();
      // いまの人の画面と、だれのものでもない画面は残し、戻る先だけを隠す。前の人の画面が、後から届いたのなら、読み終わるのを待たずに見せない。
      // 捨てて開き直すのは、読み終わって、開き直すアドレスが分かってから（arrived）。送った結果の画面は、送る前の画面を開き直すので、すぐに捨てる。
      // もう読み直しているなら、続けてその画面を待つ
      if (!who.length || isUser(who)) cover(isClean(tab) ? null : "back");
      else if (isAnswer) guard(isRefused);
      else cover("page", tab.coveredAt);
      // 前の人が送ったものを、いまの人が終えたことにしない
      return isRefused || (who.length && !isSame(ownerOf(who), user.who)) ? null : sending;
    },
    /**
     * 画面が開いた。sending は、その前に送って、まだ済んでいなかったもの。本人でなくなるものを送っても、断られて、本人のままのことがある
     * （退会）。本人のままと分かるのは、送った後に求めた画面だけ。待つ間に見送った読み直しは、もう一度決める
     */
    arrived: async (shown: Shown, sending: Change | null) => {
      const { startedAt } = shown;
      const isNew = tab.going !== null && startedAt > 0 && tab.going.from !== startedAt;
      if (isNew) tab.going = null;
      // 打っているかの知らせは、これより後に届くことがある（Android）
      if (isNew && tab.startedAt !== startedAt) appeared(tab, startedAt, false);
      const who = shown.who ?? UNKNOWN;
      const isKept = sending !== null && startedAt >= sending.at && shown.who !== null && isSame(tab.sentBy, who);
      const isLeaving = sending !== null && sending.isLeaving && !isKept;
      met(tab, shown);
      // 待つ間に「戻る」で、送る前に求めた画面がそのまま出たら（iPhone）、送った時刻にする
      if (sending) changed(tab, { at: Math.max(sending.at, startedAt), isLeaving });
      else hearOthers();
      // 「戻る」で、前の人の画面がそのまま出たら（iPhone）、下の refresh で捨てる
      if (isLeaving || (isUser(who) && !isClean(tab))) drop(restart);
      else {
        // told で隠した画面が読み終わった。見せてよいかは refresh で決め直す（打っている人は、続けられる）。読み直しているなら、その画面を待つ
        if (!tab.coveredAt) cover(null);
        await refresh(false);
      }
    },
  };
}
