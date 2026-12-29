// お客さんが、ネットでコートを予約し、イベントに申し込むか、待つ画面（HTML）。文と金額は、呼ぶ側が決める。イベントの画面の見た目は
// http/views/entry-css.ts
import { html } from "hono/html";
import { CUSTOMER_NAME, CUSTOMER_PHONE, FIELDS, TEAM_NAME } from "../../http/fields.ts";
import { afterButtons, type AfterBooking } from "../../http/views/after.ts";
import { bookedHead, endGuest, facilityContact } from "../../http/views/booking.ts";
import { bar, type Fact, factRows, placeFact, whenFact } from "../../http/views/entry.ts";
import { checkField, errorSummary, type Filled, lineField, textField, valueOf } from "../../http/views/fields.ts";
import { icon, type IconName } from "../../http/views/icons.ts";
import { alert, type Html, openedBy } from "../../http/views/layout.ts";
import { type Push, pushOffer } from "../../http/views/push.ts";

/** 予約の内容。place は施設と、コートかイベント、memberNote は、メンバーの料金のこと */
type Booked = { day: string; hours: string; place: string; price: string; memberNote?: string; fees: string };
const priceRows = ({
  price,
  memberNote,
  fees,
}: Booked) => html`<dt>料金</dt><dd><strong>${price}</strong>${memberNote ? html`<br><span class="sub">${memberNote}</span>` : ""}</dd>
<dt>支払い</dt><dd>当日、施設で支払う</dd>
<dt>キャンセル料</dt><dd>${fees}</dd>`;

/**
 * 名前と電話番号の欄。施設のメンバーなら、施設に登録してあるものを使う。スタッフがアドレスを打ち間違えて登録すると、別の人が開くので、
 * 登録してある名前と電話番号は出さない
 */
const contactFields = (
  v: Filled & {
    isMember: boolean;
    /** 施設の電話番号 */
    phone: string;
  },
) =>
  v.isMember
    ? html`<p>名前と電話番号は、メンバーとして施設に登録してあるものを使います。変えるときは、${facilityContact(v.phone)}へご連絡ください。</p>`
    : html`${lineField({ ...valueOf(v, "name"), ...CUSTOMER_NAME, autocomplete: "name" })}
${lineField({ ...valueOf(v, "phone"), ...CUSTOMER_PHONE, autocomplete: "tel-national" })}`;

/**
 * チーム名の欄。空のあいだは、CSS で、表に出すかの欄を隠す（空かどうかは、空白の placeholder が出ているかで見分ける）。アプリ（app）では
 * いつも出さないので、表に出すかを聞かない
 */
const teamFields = (v: Filled & { app: boolean }) => html`<div class="team">
${lineField({ ...valueOf(v, "teamName"), ...TEAM_NAME, hint: "なくてもかまいません。", autocomplete: "off", placeholder: " " })}
${
  v.app
    ? ""
    : html`${checkField({ id: "showName", label: "スケジュール表に、チーム名を出す（ほかの人にも見えます）", checked: v.values["showName"] === "1" })}
<p class="hint">外すと「予約済み」と出ます。あなたの名前は、どちらでも出ません。</p>`
}
</div>`;

/** 名前と電話番号を確かめて、送る画面に、いつも出すもの */
type Contact = Parameters<typeof contactFields>[0] & {
  /** 会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面。会員なら null */
  guest: { email: string; change: string } | null;
  /** 会員でない人の情報を、消す時期 */
  erased: string;
  /** 確かめたアドレスがあるか（会員でない人は、いつもある） */
  hasEmail: boolean;
  /** 画面を開いた人の印 */
  mark: string;
  action: string;
  /** 使う人が替わったので、見せ直したわけ */
  switched: string | null;
  notice: string | null;
  back: string;
};
/** 会員でない人に、メールの届く先と、情報を消す時期を知らせる。mail は、送るメールの呼び名 */
const guestNote = ({ guest, erased }: Contact, mail: string) =>
  guest
    ? html`<p class="hint">${mail}は、${guest.email} に送ります。<a class="keep" href="${guest.change}">別のアドレスにする</a></p>
<p class="hint">${erased}</p>`
    : "";

/**
 * 確定のボタンを押す前に、どの画面でも見せる、施設に伝わるもの。施設のスタッフは、台帳・イベントの名簿・お客さんの画面と、その CSV で見る。
 * まだ確かめていないアドレスは、施設に渡さない（src/infra/db/customers.ts の emailOf）ので、書かない。
 * 確定のボタンがいつも見えている画面（askPage）では、開いたときから見えるように、見出しのすぐ下に置く
 */
const toldNote = ({ hasEmail }: Contact) =>
  html`<p class="hint told">お名前・電話番号${hasEmail ? "・メールアドレス" : ""}と、予約の内容は、この施設に伝わります。</p>`;

/** コートの金額を確かめて、確定する。terms は、ここで見せた金額（確定するときに、変わっていないかを確かめる） */
export const bookBody = (
  v: Booked &
    Contact & {
      /** いま取り消すときのキャンセル料。かからなければ null */
      cancel: string | null;
      terms: string;
      /** アプリの中で開いているか */
      app: boolean;
    },
): Html => html`
<h1>確かめて、確定する</h1>
${errorSummary(v.errors)}${alert(v.switched)}${alert(v.notice)}
<section>${bookedHead(v)}
${guestNote(v, "確認のメール")}
<form method="post" action="${v.action}" class="stack" novalidate>
${contactFields(v)}
${teamFields(v)}
<dl>${priceRows(v)}
<dt>いま取り消すと</dt><dd>${v.cancel ?? "無料"}</dd></dl>
<input type="hidden" name="terms" value="${v.terms}">${openedBy(v.mark)}
${toldNote(v)}
<button type="submit" class="btn">予約を確定する</button>
</form></section>
<div class="stack"><a class="btn btn-plain" href="${v.back}">スケジュールに戻る</a>${v.guest ? endGuest("court") : ""}</div>`;

/** 1 つの接続元からの確定が、1 日の上限（max 件）に達したわけと、次にすること。resume は、また確定できる時刻、phone は施設の電話番号 */
export const connectionLimitText = (max: number, resume: string, phone: string): Html =>
  html`同じ回線（Wi-Fi など）からの予約が、1 日の上限の ${max} 件に達しました。${resume}以降にお試しいただくか、${facilityContact(phone)}へご連絡ください。`;

// ---------- イベントに申し込む画面と、待つ画面 ----------

/** 「−」か「＋」。押すと、人数を変えて、同じ画面を開き直す。href が null なら、押せない（label は、そのわけ） */
type Step = { id: string; label: string; href: string | null };
/** 人数の行。text は、いまの人数（例: 一般 1人）、note は、1 人の料金。kinds は、大会で、料金の種類を選ぶ札 */
export type PeopleRow = {
  text: string;
  note: string;
  steps: [less: Step, more: Step] | null;
  kinds: { label: string; note: string; href: string; current: boolean }[];
};
const stepLink = ({ id, label, href }: Step, name: IconName) =>
  href
    ? html`<a class="step" id="${id}" href="${href}" aria-label="${label}">${icon(name)}</a>`
    : html`<span class="step" id="${id}" role="img" aria-label="${label}">${icon(name)}</span>`;
const kindPicks = (kinds: PeopleRow["kinds"]) =>
  html`<ul class="picks" aria-label="料金の種類">${kinds.map(
    ({ label, note, href, current }) =>
      html`<li><a href="${href}"${current ? html` aria-current="true"` : ""}>${label}${note ? html`<small>${note}</small>` : ""}</a></li>`,
  )}</ul>`;
const peopleFact = ({ text, note, steps, kinds }: PeopleRow): Fact => ({
  icon: "people",
  label: "人数",
  content: html`<strong>${text}</strong>${note ? html`<br><span class="sub">${note}</span>` : ""}${kinds.length ? kindPicks(kinds) : ""}`,
  side: steps ? html`<div class="steps">${stepLink(steps[0], "minus")}${stepLink(steps[1], "plus")}</div>` : undefined,
});

/** 名前と電話番号。known があれば、たたんで見せ、押すと直せる（欄は中にあるので、閉じたままでも送られる） */
const contactPart = (v: Ask) =>
  v.known
    ? html`<details class="who"><summary>${icon("me")}<span><strong>${v.known.name}</strong><br><span class="sub">${v.known.phone}</span></span><u>変える</u></summary>
<div class="stack">${contactFields(v)}</div></details>`
    : html`<section class="stack">${contactFields(v)}</section>`;

/** 申し込む画面と、待つ画面に、同じように出すもの */
type Ask = Contact & {
  /** 前に入れた名前と、伏せた電話番号。無いか、直す所があれば null */
  known: { name: string; phone: string } | null;
  /** イベントの名前と、日時・施設・コート */
  name: string;
  when: { day: string; hours: string };
  facility: string;
  courts: string[];
  people: PeopleRow[];
  /** 選んだ人数では進めない、そのわけ。進めれば null */
  refusal: string | null;
};
type Words = {
  heading: string;
  mail: string;
  /** 押す所のそばに出す、合計の見出しと値、ボタン */
  total: { label: string; value: string };
  button: { icon: IconName; label: string };
};
/**
 * 1 つの画面で、内容を確かめ、人数を選んで、送る。「−」「＋」を押すと変わる所（data-live）は、/assets/entry.js が、画面を開き直さずに
 * 新しくする。取ってくるのは、いま使っている人の画面なので、開いた人の印（mark）は、変わる所の外に置く（中に置くと、前の人の名前と
 * 電話番号が残ったまま、いまの人の印に替わる）。ボタンは、いつも見える下の帯に置くので、form の外から送る。note は人数のそば、rest は
 * 連絡先の下に出すもの
 */
const askPage = (v: Ask, { heading, mail, total, button }: Words, { note, rest }: { note: Html; rest: Html }) => html`
<nav class="crumb"><a href="${v.back}">${icon("left")}イベントに戻る</a></nav>
<h1>${heading}</h1>
${errorSummary(v.errors)}${alert(v.switched)}<div id="notice" data-live>${alert(v.notice)}</div>
${toldNote(v)}
<form method="post" action="${v.action}" id="entry" novalidate>
<section><h2>${v.name}</h2>
<dl class="facts" id="facts" data-live>${factRows([whenFact(v.when), placeFact(v.facility, v.courts), ...v.people.map(peopleFact)])}</dl></section>
<div id="note" data-live>${note}</div>
${contactPart(v)}
<div id="mail" data-live>${guestNote(v, mail)}</div>
${rest}
${openedBy(v.mark)}
</form>
${v.guest ? endGuest() : ""}
${bar(html`<p class="total" id="total" role="status" data-live><span>${total.label}</span> <strong>${total.value}</strong></p>
<div id="send" data-live>${
  v.refusal
    ? html`<p role="alert">${v.refusal}</p>`
    : html`<button type="submit" form="entry" class="btn">${icon(button.icon)}${button.label}</button>`
}</div>`)}`;

/** イベントに申し込む。notes は、選んだ種類の注意書きと、メンバーの料金のこと。terms は、ここで見せた日時・コート・金額 */
export const entryBody = (
  v: Ask & { notes: string[]; price: string; cancel: string | null; fees: string; terms: string },
): Html =>
  askPage(
    v,
    {
      heading: "これで申し込みますか？",
      mail: "確認のメール",
      total: { label: "当日、施設で払う", value: v.price },
      button: { icon: "check", label: "申し込む" },
    },
    {
      note: html`${v.notes.map((text) => html`<p class="hint">${text}</p>`)}`,
      rest: html`<div id="cancel" data-live><p class="promise">${icon("check")}<span>始まる時刻まで取り消せます。いま取り消${
        v.cancel ? `すと、キャンセル料が ${v.cancel}かかります。` : "しても、キャンセル料はかかりません。"
      }</span></p>
<p class="hint">キャンセル料：${v.fees}</p>
<input type="hidden" name="terms" value="${v.terms}"></div>`,
    },
  );

/** 待つ前に知らせること。申し込みと取り違えないように、はじめに、まだ申し込みではないと出す */
const WAIT_NOTE =
  "まだ申し込みではありません。空きが出たら、待っている全員にメールを送ります。申し込みは先着順です。待っている間は、料金もキャンセル料もかかりません。いつでも、やめられます。";
/** 満員のイベントで、待つ。total は、待つ人数 */
export const waitBody = (v: Ask & { total: string }): Html =>
  askPage(
    v,
    {
      heading: "何人分を待ちますか？",
      mail: "空きの知らせ",
      total: { label: "待つ人数", value: v.total },
      button: { icon: "bell", label: "空いたら知らせる" },
    },
    { note: html``, rest: html`<p class="promise">${icon("bell")}<span>${WAIT_NOTE}</span></p>` },
  );

// ---------- 予約か申し込みが入った後 ----------

/** 登録なしで予約した人（mark は、その人の印）が、会員になる欄。アドレスは確かめてあるので、ユーザーネームだけで済む（続きは features/signup） */
const joinForm = (mark: string) => html`<section><h2>次から、もっと早く</h2>
<p>ユーザーネームを入れるだけで、会員になれます。いまの予約も引き継ぎます。登録しなくても、困ることはありません。</p>
<form method="post" action="/signup" class="stack" novalidate>${openedBy(mark)}
${textField(FIELDS.username, "")}
<button type="submit" class="btn btn-plain">会員になる</button>
</form></section>`;

/** 当日、施設ですること */
const TODO: [IconName, string][] = [
  ["pin", "1. 施設に行く"],
  ["qr", "2. 受付"],
  ["yen", "3. お金を払う"],
];
/** 予約か申し込みが入った後 */
export const bookedBody = (
  v: Booked & {
    heading: string;
    code: string;
    /** 先に入った予約に、違う内容がもう一度送られたか */
    again: boolean;
    /** 予約の後に、自分では変えられないもの（日時か、イベントの人数） */
    fixed: string;
    /** 確認のメールを送ったか */
    mailed: boolean;
    /** 前の日のお知らせも届くか */
    reminds: boolean;
    isGuest: boolean;
    /** 画面を開いた人の印（src/http/opened-by.ts の markOf） */
    mark: string;
    /** コートの予約か（イベントの申し込みでなく） */
    isCourt: boolean;
    after: AfterBooking;
    /** 施設の地図 */
    map: string;
    /** 受付の QR を、アプリの予約の一覧から読めるか */
    canScan: boolean;
    push: Push;
    phone: string;
    /** 予約の一覧 */
    list: string;
    back: string;
  },
): Html => html`
<div class="finish">${icon("check")}<h1>${v.heading}</h1></div>
${alert(v.again ? "先に確定した予約です。後から入れた内容は、反映していません。" : null)}
<section>${bookedHead(v)}
<dl><dt>受付番号</dt><dd class="big">${v.code}</dd>
${priceRows(v)}</dl></section>
${afterButtons(v.after, v.map)}
<section class="day-of"><h2>当日すること</h2>
<ol class="todo">${TODO.map(([name, text]) => html`<li>${icon(name)}${text}</li>`)}</ol>
<p>当日、店頭に受付の QR があれば、${v.canScan ? "予約の一覧の「受付」で" : "スマホで"}読んで受付できます。</p></section>
<p>${v.mailed ? "確認のメールを送りました。" : ""}${v.reminds ? "前の日の 18 時にも、メールで知らせます。" : ""}開始の時刻まで、予約の一覧から取り消せます。${v.fixed}を変えたいときは、${facilityContact(v.phone)}へご連絡ください。</p>
${pushOffer(v.push)}
<div class="stack"><a class="btn btn-plain" href="${v.list}">${icon("booked")}予約の一覧を見る</a>
<a class="btn btn-plain" href="${v.back}">スケジュールに戻る</a>${v.isGuest ? endGuest(v.isCourt ? "court" : undefined) : ""}</div>
${v.isGuest ? joinForm(v.mark) : ""}`;
