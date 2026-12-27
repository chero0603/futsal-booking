// スタッフが、お客さんを探し、追加し、直す画面（HTML）
import { html } from "hono/html";
import { CUSTOMER_EMAIL, CUSTOMER_NAME, CUSTOMER_PHONE } from "../../http/fields.ts";
import {
  errorSummary,
  type Filled,
  lineField,
  searchField,
  valueOf,
  verifiedEmailField,
} from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";

/** さがす欄に入れられる長さ */
export const MAX_TEXT = 60;

/** member は、メンバーかどうかと、その期限。teamName と memo は、いちばん新しい予約のもの（無ければ空） */
type Row = {
  href: string;
  name: string;
  phone: string;
  count: number;
  teamName: string;
  member: string;
  memo: string;
};
const row = (v: Row) => html`<li>
<div class="full"><a href="${v.href}">${v.name}</a></div>
<span>${v.phone}</span>
<span>予約 ${v.count} 回</span>
<span class="full">${v.teamName ? html`<small>チーム</small> ${v.teamName}` : ""}</span>
<span class="full">${v.member}</span>
<span class="full memo">${v.memo ? html`<small>メモ</small> ${v.memo}` : ""}</span>
</li>`;

/**
 * importing は、名簿の取り込みの画面（使えない人なら null）。text は、さがした文字（さがしていなければ空）。lead は、何を出しているか、
 * clear は、その人だけを出すのをやめるリンクの文（全員を出しているなら null）
 */
export const customersBody = (v: {
  base: string;
  importing: string | null;
  text: string;
  lead: string;
  clear: string | null;
  rows: Row[];
}): Html => html`
<h1>お客さん</h1>
<form method="post" action="${v.base}" class="find" role="search">
${searchField({ label: "名前・電話番号・メールアドレス", value: v.text, maxlength: MAX_TEXT })}
</form>
<div class="actions"><a class="btn btn-small" href="${v.base}/new">お客さんを追加する</a>${v.importing ? html`<a class="btn btn-small" href="${v.importing}">名簿をまとめて取り込む</a>` : ""}</div>
<p>${v.lead}${v.clear ? html` <a class="keep" href="${v.base}">${v.clear}</a>` : ""}</p>
${v.rows.length ? html`<ol class="entries people">${v.rows.map(row)}</ol>` : ""}`;

const EMAIL_HINT = "このアドレスの人は、このお客さんの予約を、予約の一覧で見て、取り消せます。";

/** 名簿から取り込んだ、電話番号の無い人の欄 */
const NO_PHONE = { required: false, hint: "メールアドレスがあれば、空のままでも保存できます。" };
/**
 * お客さんの欄。confirmed は、会員が確かめたアドレス（まだ確かめていなければ空、スタッフが変えられるなら null）。phoneless は、電話番号の
 * 無いまま登録されている人か
 */
const contentFields = (v: Filled, confirmed: string | null, phoneless = false) => html`
${lineField({ ...valueOf(v, "name"), ...CUSTOMER_NAME })}
${lineField({ ...valueOf(v, "phone"), ...CUSTOMER_PHONE, ...(phoneless ? NO_PHONE : {}) })}
${
  confirmed === null
    ? lineField({
        ...valueOf(v, "email"),
        ...CUSTOMER_EMAIL,
        hint: `${EMAIL_HINT}本人に聞いたものを入れてください。`,
      })
    : confirmed
      ? html`${verifiedEmailField(confirmed)}<p class="hint">会員登録のアドレスです。本人だけが、マイページで変えられます。${EMAIL_HINT}</p>`
      : html`<dl class="field"><dt>メールアドレス</dt><dd>会員ですが、まだアドレスを確かめていません。</dd></dl><p class="hint">本人だけが、マイページで登録できます。</p>`
}
${lineField({
  ...valueOf(v, "memberUntil"),
  label: "メンバーの期限",
  hint: "この日に使う予約まで、メンバーの料金になります。空なら、ビジターの料金です。もう入っている予約の料金は、変わりません。",
  type: "date",
})}`;

export const newBody = (v: Filled & { action: string; back: string }): Html => html`
<h1>お客さんを追加する</h1>
${errorSummary(v.errors)}
<form method="post" action="${v.action}" class="stack">
${contentFields(v, null)}
<button type="submit" class="btn">追加する</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;

type BookingRow = {
  /** 予約か、申し込んだイベントの画面 */
  href: string;
  day: string;
  hours: string;
  /** コートか、イベントの名前と人数 */
  what: string;
  price: string;
  /** 受付済み・取り消しなど。無ければ空 */
  state: string;
  teamName: string;
  memo: string;
};
const bookingRow = (b: BookingRow) => html`<li><div>
<a href="${b.href}"><strong>${b.day} <span class="keep">${b.hours}</span></strong></a><br>
${b.what}　${b.price}${b.state ? html`<br>${b.state}` : ""}${b.teamName ? html`<br><small>チーム</small> ${b.teamName}` : ""}${
  b.memo ? html`<br><small>メモ</small> <span class="lines">${b.memo}</span>` : ""
}</div></li>`;

/** seen は、この画面を開いたときの内容。member は、メンバーかどうかと、その期限 */
export const customerBody = (
  v: Filled & {
    name: string;
    member: string;
    action: string;
    back: string;
    notice: string | null;
    failed: boolean;
    seen: string;
    confirmed: string | null;
    phoneless: boolean;
    /** メンバーの期限があるか */
    isMember: boolean;
    bookings: BookingRow[];
  },
): Html => html`
<h1>${v.name}</h1>
<p>${v.member}</p>
${alert(v.notice, v.failed ? "error" : "info")}
${errorSummary(v.errors)}
<div class="guide">
<section><h2>連絡先とメンバーの期限</h2>
<form method="post" action="${v.action}" class="stack">
<input type="hidden" name="seen" value="${v.seen}">
${contentFields(v, v.confirmed, v.phoneless)}
<button type="submit" name="do" value="save" class="btn">保存する</button>
${v.isMember ? html`<button type="submit" name="do" value="leave" class="btn btn-danger">メンバーから外す</button>` : ""}
</form></section>
<section><h2>予約</h2>${
  v.bookings.length ? html`<ul class="rows">${v.bookings.map(bookingRow)}</ul>` : html`<p>予約はありません。</p>`
}</section>
</div>
<p><a href="${v.back}">お客さんの一覧に戻る</a></p>`;
