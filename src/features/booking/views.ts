// お客さんが、ネットでコートを予約し、イベントに申し込むか、待つ画面（HTML）。文と金額は、呼ぶ側が決める
import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { afterButtons, type AfterBooking } from "../../http/views/after.ts";
import { bookedHead, endGuest, facilityContact } from "../../http/views/booking.ts";
import { checkField, errorSummary, lineField, textField } from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";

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
const contactFields = (v: {
  isMember: boolean;
  values: Record<string, string>;
  errors: FieldError[];
  /** 施設の電話番号 */
  phone: string;
  tel: string;
}) =>
  v.isMember
    ? html`<p>名前と電話番号は、メンバーとして施設に登録してあるものを使います。変えるときは、${facilityContact(v)}へご連絡ください。</p>`
    : html`${lineField({ id: "name", label: "名前", value: v.values["name"] ?? "", errors: v.errors, required: true, autocomplete: "name", maxlength: 60 })}
${lineField({ id: "phone", label: "電話番号", value: v.values["phone"] ?? "", errors: v.errors, required: true, type: "tel", inputmode: "tel", autocomplete: "tel-national" })}`;

/** チーム名の欄。空のあいだは、CSS で、表に出すかの欄を隠す（空かどうかは、空白の placeholder が出ているかで見分ける） */
const teamFields = (v: { values: Record<string, string>; errors: FieldError[] }) => html`<div class="team">
${lineField({ id: "teamName", label: "チーム名", hint: "なくてもかまいません。", value: v.values["teamName"] ?? "", errors: v.errors, autocomplete: "off", maxlength: 30, placeholder: " " })}
${checkField({ id: "showName", label: "スケジュール表に、チーム名を出す（ほかの人にも見えます）", checked: v.values["showName"] === "1" })}
<p class="hint">外すと「予約済み」と出ます。あなたの名前は、どちらでも出ません。</p>
</div>`;

/** 名前と連絡先を入れて、送る画面。place は、施設と、コートかイベント */
type Form = Parameters<typeof contactFields>[0] &
  Parameters<typeof bookedHead>[0] & {
    /** 会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面。会員なら null */
    guest: { email: string; change: string } | null;
    action: string;
    notice: string | null;
    back: string;
  };
/** mail は、送るメールの呼び名、back は、戻る先の呼び名、content は、連絡先の下に出すもの */
const contactPage = (
  v: Form,
  { heading, mail, back }: { heading: string; mail: string; back: string },
  content: Html,
): Html => html`
<h1>${heading}</h1>
${errorSummary(v.errors)}${alert(v.notice)}
<section>${bookedHead(v)}
${v.guest ? html`<p class="hint">${mail}は、${v.guest.email} に送ります。<a class="keep" href="${v.guest.change}">別のアドレスにする</a></p>` : ""}
<form method="post" action="${v.action}" class="stack" novalidate>
${contactFields(v)}
${content}
</form></section>
<div class="stack"><a class="btn btn-plain" href="${v.back}">${back}に戻る</a>${v.guest ? endGuest : ""}</div>`;

/** 金額を確かめて、確定する。terms は、ここで見せた金額（確定するときに、変わっていないかを確かめる） */
export const bookBody = (
  v: Booked &
    Form & {
      /** イベントの申し込みなら、人数（例: 一般 1人・学生 1人）。コートの予約なら null で、チーム名を聞く */
      people: string | null;
      /** いま取り消すときのキャンセル料。かからなければ null */
      cancel: string | null;
      terms: string;
    },
): Html =>
  contactPage(
    v,
    { heading: "確かめて、確定する", mail: "確認のメール", back: v.people === null ? "スケジュール" : "イベント" },
    html`${v.people === null ? teamFields(v) : ""}
<dl>${v.people === null ? "" : html`<dt>人数</dt><dd>${v.people}</dd>`}${priceRows(v)}
<dt>いま取り消すと</dt><dd>${v.cancel ?? "無料"}</dd></dl>
<input type="hidden" name="terms" value="${v.terms}">
<button type="submit" class="btn">${v.people === null ? "予約" : "申し込み"}を確定する</button>`,
  );

/** 1 つの接続元からの確定が、1 日の上限（max 件）に達したわけと、次にすること。resume は、また確定できる時刻 */
export const connectionLimitText = (v: { max: number; resume: string; phone: string; tel: string }): Html =>
  html`同じ回線（Wi-Fi など）からの予約が、1 日の上限の ${v.max} 件に達しました。${v.resume}以降にお試しいただくか、${facilityContact(v)}へご連絡ください。`;

/** 満員のイベントで、待つ。people は人数、note は、待つ前に知らせること */
export const waitBody = (v: Form & { people: string; note: string }): Html =>
  contactPage(
    v,
    { heading: "キャンセル待ちに登録する", mail: "空きの知らせ", back: "イベント" },
    html`<dl><dt>人数</dt><dd>${v.people}</dd></dl>
<p>${v.note}</p>
<button type="submit" class="btn">登録する</button>`,
  );

/** 登録なしで予約した人が、会員になる欄。アドレスは確かめてあるので、ユーザーネームだけで済む（続きは features/signup） */
const joinForm = html`<section><h2>次から、もっと早く</h2>
<p>ユーザーネームを入れるだけで、会員になれます。いまの予約も引き継ぎます。登録しなくても、困ることはありません。</p>
<form method="post" action="/signup" class="stack" novalidate>
${textField(FIELDS.username, "")}
<button type="submit" class="btn btn-plain">会員になる</button>
</form></section>`;

/** 予約が入った後 */
export const bookedBody = (
  v: Booked & {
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
    after: AfterBooking;
    phone: string;
    tel: string;
    /** 予約の一覧 */
    list: string;
    back: string;
  },
): Html => html`
<h1>${v.again ? "予約済みです" : "予約できました"}</h1>
${alert(v.again ? "先に確定した予約です。後から入れた内容は、反映していません。" : null)}
<section>${bookedHead(v)}
<dl><dt>受付番号</dt><dd class="big">${v.code}</dd>
${priceRows(v)}</dl></section>
${afterButtons(v.after)}
<p>${v.mailed ? "確認のメールを送りました。" : ""}${v.reminds ? "前の日の 18 時にも、メールで知らせます。" : ""}開始の時刻まで、予約の一覧から取り消せます。${v.fixed}を変えたいときは、${facilityContact(v)}へご連絡ください。</p>
<p>当日、店頭に受付の QR があれば、スマホで読んで受付できます。</p>
<div class="stack"><a class="btn btn-plain" href="${v.list}">予約の一覧を見る</a>
<a class="btn btn-plain" href="${v.back}">スケジュールに戻る</a>${v.isGuest ? endGuest : ""}</div>
${v.isGuest ? joinForm : ""}`;
