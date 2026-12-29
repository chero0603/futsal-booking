// スタッフが、お客さんを探し、追加し、直す画面（HTML）
import { html } from "hono/html";
import { CUSTOMER_EMAIL, CUSTOMER_NAME, CUSTOMER_PHONE } from "../../http/fields.ts";
import { telHref } from "../../http/views/booking.ts";
import {
  areaField,
  errorSummary,
  type Filled,
  lineField,
  searchField,
  valueOf,
  verifiedEmailField,
} from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { cautionBand } from "../../http/views/visit.ts";

/** さがす欄に入れられる長さ */
export const MAX_TEXT = 60;
/** メモと注意に入れられる長さ */
export const MAX_NOTE = 500;
export const MAX_CAUTION = 50;

/** スタッフだけが見る、メモと、帯で出す注意。書いていなければ空 */
type Note = { note: string; caution: string };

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
 * 書き出す CSV。files は、ファイルごとのボタン（空なら、先に本人の確認が要る）と、その範囲（はじめの人と、次のファイルのはじめの人の位置）で、note は
 * その分け方。href は、送り先と、本人を確かめに行くリンク
 */
type Csv = { href: string; note: string; files: { part: number; from: string; until: string; label: string }[] };
const csvPart = ({ href, note, files }: Csv, text: string) =>
  files.length
    ? html`${note ? html`<p>${note}</p>` : ""}
<div class="actions">${files.map(
        ({ part, from, until, label }) => html`<form method="post" action="${href}">
<input type="hidden" name="q" value="${text}"><input type="hidden" name="from" value="${from}"><input type="hidden" name="until" value="${until}">
<button type="submit" name="part" value="${part}" class="btn btn-small">${label}</button></form>`,
      )}</div>`
    : html`<div class="actions"><a class="btn btn-small" href="${href}">本人の確認をして、CSV に書き出す</a></div>
${text ? html`<p class="hint">本人の確認の後に、もう一度さがしてください。</p>` : ""}`;

/**
 * importing は、名簿の取り込みの画面（使えない人なら null）。text は、さがした文字（さがしていなければ空）。only は、選んでいる絞り込み
 * （無ければ空）で、もう一度押すと外れる。lead は、何を出しているか、note はその数え方、clear は、その人だけを出すのをやめるリンクの文
 * （全員を出しているなら null）。csv は、書き出せない人なら null。pages は、前と次のページ。notice は、できなかったことの知らせ（無ければ null）
 */
export const customersBody = (v: {
  notice: string | null;
  base: string;
  importing: string | null;
  text: string;
  only: string;
  picks: { value: string; label: string }[];
  lead: string;
  note: string;
  clear: string | null;
  csv: Csv | null;
  rows: Row[];
  pages: { page: number; label: string }[];
}): Html => html`
<h1>お客さん</h1>
${alert(v.notice)}
<form method="post" action="${v.base}" class="find" role="search">
${searchField({ label: "名前・電話番号・メールアドレス", value: v.text, maxlength: MAX_TEXT })}
<input type="hidden" name="only" value="${v.only}">
<ul class="picks" aria-label="絞り込み">${v.picks.map(({ value, label }) =>
  value === v.only
    ? html`<li><button type="submit" name="pick" value="" aria-current="true">${label}</button></li>`
    : html`<li><button type="submit" name="pick" value="${value}">${label}</button></li>`,
)}</ul>
</form>
<div class="actions"><a class="btn btn-small" href="${v.base}/new">お客さんを追加する</a>${v.importing ? html`<a class="btn btn-small" href="${v.importing}">名簿をまとめて取り込む</a>` : ""}</div>
<p>${v.lead}${v.clear ? html` <a class="keep" href="${v.base}">${v.clear}</a>` : ""}</p>
${v.note ? html`<p class="hint">${v.note}</p>` : ""}
${v.csv ? csvPart(v.csv, v.text) : ""}
${v.rows.length ? html`<ol class="entries people">${v.rows.map(row)}</ol>` : ""}
${
  v.pages.length
    ? html`<div class="actions"><form method="post" action="${v.base}"><input type="hidden" name="q" value="${v.text}"><input type="hidden" name="only" value="${v.only}">
${v.pages.map(({ page, label }) => html`<button type="submit" name="page" value="${page}" class="btn btn-small">${label}</button>`)}</form></div>`
    : ""
}`;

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
  what: Html | string;
  price: string;
  /** 受付済み・取り消しなど。無ければ空 */
  state: Html | string;
  teamName: string;
  memo: string;
};
const bookingRow = (b: BookingRow) => html`<li><div>
<a href="${b.href}"><strong>${b.day} <span class="keep">${b.hours}</span></strong></a><br>
${b.what}　<span class="keep">${b.price}</span>${b.state ? html`<br>${b.state}` : ""}${b.teamName ? html`<br><small>チーム</small> ${b.teamName}` : ""}${
  b.memo ? html`<br><small>メモ</small> <span class="lines">${b.memo}</span>` : ""
}</div></li>`;

const bookingList = (bookings: BookingRow[]) =>
  bookings.length ? html`<ul class="rows">${bookings.map(bookingRow)}</ul>` : html`<p>予約はありません。</p>`;

/** 同じ人かもしれない人（list）と、そのわけと、見比べる画面。cutAt は、多いので切ったときの、出した人数 */
type Twins = { list: { id: string; name: string; reason: string; href: string }[]; cutAt: number | null };
const twinSection = ({ list, cutAt }: Twins) =>
  list.length
    ? html`<section><h2>同じ人かもしれません</h2>
<p>本人に確かめたら、1 人にまとめられます。</p>
<ul class="rows">${list.map(
        ({ id, name, reason, href }) =>
          html`<li><div><span id="n-${id}">${name} 様</span><br><small>${reason}</small></div><a class="btn btn-small" href="${href}" aria-describedby="n-${id}">見比べる</a></li>`,
      )}</ul>
${cutAt ? html`<p class="hint">同じ電話番号の人が多いので、名前が同じ人から、${cutAt} 人までを出しています。</p>` : ""}</section>`
    : "";

/**
 * 1 人の画面。見るだけで、直す所は別の画面にある。summary は、来店の回数・最後に来た日・来なかった回数・メンバーの期限。book は、この人の
 * 予約を入れる台帳、edit と writing は、連絡先とメンバーの期限を直す画面と、メモと注意を書く画面。phone と email は、無ければ空。
 * erased は、情報が消える時期。twins は、同じ人かもしれない人
 */
export const customerBody = (
  v: Note & {
    name: string;
    summary: string[];
    notice: string | null;
    book: string;
    phone: string;
    email: string;
    edit: string;
    writing: string;
    erased: string;
    twins: Twins;
    back: string;
    bookings: BookingRow[];
  },
): Html => html`
<h1>${v.name}</h1>
<p>${v.summary.map((text, i) => html`<span class="unit">${text}${i < v.summary.length - 1 ? "・" : ""}</span>`)}</p>
${alert(v.notice, "info")}
${cautionBand(v.caution)}
<div class="actions"><a class="btn btn-small btn-main" href="${v.book}">予約を入れる</a>${v.phone ? html`<a class="btn btn-small" href="${telHref(v.phone)}">電話をかける</a>` : ""}</div>
<div class="guide">
<section><h2>お客さんのメモ</h2>
${v.note ? html`<p class="lines">${v.note}</p>` : html`<p>メモはありません。</p>`}
<a class="btn btn-small" href="${v.writing}">メモと注意を${v.note || v.caution ? "直す" : "書く"}</a></section>
<section><h2>連絡先</h2>
<dl><dt>電話番号</dt><dd>${v.phone ? html`<a class="keep" href="${telHref(v.phone)}">${v.phone}</a>` : "なし"}</dd>
<dt>メールアドレス</dt><dd>${v.email || "なし"}</dd></dl>
<a class="btn btn-small" href="${v.edit}">連絡先とメンバーの期限を直す</a>
<p class="hint">${v.erased}</p></section>
${twinSection(v.twins)}
<section><h2>予約</h2>${bookingList(v.bookings)}</section>
</div>
<p><a href="${v.back}">お客さんの一覧に戻る</a></p>`;

/** 直す画面の、題名の下に出す人の名前（敬称つき）と、送り先と、やめたときに戻る、その人の画面 */
type Editing = Filled & { name: string; action: string; back: string; notice: string | null };
const editHead = (title: string, v: Editing) => html`
<h1>${title}</h1>
<p>${v.name}</p>
${alert(v.notice)}
${errorSummary(v.errors)}`;

/** 連絡先とメンバーの期限を直す画面。seen は、この画面を開いたときの内容 */
export const editBody = (
  v: Editing & {
    seen: string;
    confirmed: string | null;
    phoneless: boolean;
    /** メンバーの期限があるか */
    isMember: boolean;
  },
): Html => html`${editHead("連絡先とメンバーの期限を直す", v)}
<form method="post" action="${v.action}" class="stack">
<input type="hidden" name="seen" value="${v.seen}">
${contentFields(v, v.confirmed, v.phoneless)}
<button type="submit" name="do" value="save" class="btn">保存する</button>
${v.isMember ? html`<button type="submit" name="do" value="leave" class="btn btn-danger">メンバーから外す</button>` : ""}
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;

/** 見ている間に、ほかの人が書いた文。無ければ何も出さない */
const otherText = (text: string | undefined) =>
  text === undefined
    ? ""
    : html`<p class="callout lines">${text ? `ほかの人が書いた文：${text}` : "ほかの人が、空にしました。"}</p>`;

/** メモと注意を書く画面。seen は、見ていた内容。others は、ほかの人も直していた欄の、いまの内容 */
export const noteBody = (v: Editing & { seen: Note; others: Partial<Note> }): Html =>
  html`${editHead("メモと注意を書く", v)}
<p>スタッフだけに見えます。お客さん本人と、外部スタッフには見えません。</p>
<form method="post" action="${v.action}" class="stack">
<input type="hidden" name="seenNote" value="${v.seen.note}">
<input type="hidden" name="seenCaution" value="${v.seen.caution}">
${lineField({
  ...valueOf(v, "caution"),
  label: "注意",
  hint: `お客さんの画面・台帳の予約・「今日」・イベントの名簿に、帯で出ます。${MAX_CAUTION} 文字まで。`,
  autocomplete: "off",
})}
${otherText(v.others.caution)}
${areaField({
  ...valueOf(v, "note"),
  label: "メモ",
  hint: `お客さんの画面にだけ出ます。${MAX_NOTE} 文字まで。`,
})}
${otherText(v.others.note)}
<button type="submit" class="btn">保存する</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;
