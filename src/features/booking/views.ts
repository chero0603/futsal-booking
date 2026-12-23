// お客さんが、ネットでコートを予約する画面（HTML）。文と金額は routes.ts が決める
import { html, raw } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { checkField, errorSummary, lineField, textField } from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";

/** 選択肢の組（はじまり・おわり・コート・料金の種類）。href が null なら選べない（note に、そのわけを書く） */
export type Picks = {
  id: string;
  label: string;
  options: { label: string; note?: string; href: string | null; current: boolean }[];
};
const pickList = ({ id, label, options }: Picks) => html`<h3 id="pick-${id}">${label}</h3>
<ul class="picks" aria-labelledby="pick-${id}">${options.map((option) => {
  const text = html`${option.label}${option.note ? html`<small>${option.note}</small>` : ""}`;
  return html`<li>${
    option.href
      ? html`<a href="${option.href}"${option.current ? raw(' aria-current="true"') : ""}>${text}</a>`
      : html`<span>${text}</span>`
  }</li>`;
})}</ul>`;

/** スケジュール表の ○ から、枠を選ぶ。slot が null なら、もう空いていない */
export const slotBody = (v: {
  name: string;
  /** 日付とコート */
  title: string;
  slot: {
    picks: Picks[];
    /** 選んだ種類の注意書き */
    kindNote: string;
    hours: string;
    price: string;
    /** いま予約して取り消すときの、キャンセル料（例: 9,000円（50%））。かからなければ null */
    cancel: string | null;
    next: string;
  } | null;
  back: string;
}): Html => html`
<h1>${v.name}</h1>
<section><h2>${v.title}</h2>
${
  v.slot
    ? html`${v.slot.picks.map(pickList)}
${v.slot.kindNote ? html`<p class="hint">${v.slot.kindNote}</p>` : ""}
<p class="total"><span>${v.slot.hours}</span> <span>${v.slot.price}</span></p>
<a class="btn" href="${v.slot.next}">この内容で進む</a>
<p class="hint">支払いは当日、施設で。いま予約して取り消${
        v.slot.cancel ? `すと、キャンセル料が ${v.slot.cancel}かかります。` : "しても、キャンセル料はかかりません。"
      }</p>`
    : html`<p role="alert">この時間は、空いていません。表に戻って、ほかの時間を選んでください。</p>`
}</section>
<a class="btn btn-plain" href="${v.back}">スケジュールに戻る</a>`;

/** 予約の内容。place は施設とコート */
type Booked = { day: string; hours: string; place: string; price: string; fees: string };
const bookedHead = ({ day, hours, place }: Booked) => html`<h2>${day} <span class="keep">${hours}</span></h2>
<p>${place}</p>`;
const priceRows = ({ price, fees }: Booked) => html`<dt>料金</dt><dd><strong>${price}</strong></dd>
<dt>支払い</dt><dd>当日、施設で支払う</dd>
<dt>キャンセル料</dt><dd>${fees}</dd>`;

/**
 * 名前と連絡先を入れ、金額を確かめて確定する。terms は、ここで見せた金額（確定するときに、変わっていないかを確かめる）。
 * チーム名が空のあいだは、CSS で、表に出すかの欄を隠す（空かどうかは、空白の placeholder が出ているかで見分ける）
 */
export const bookBody = (
  v: Booked & {
    /** 会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面。会員なら null */
    guest: { email: string; change: string } | null;
    action: string;
    values: Record<string, string>;
    errors: FieldError[];
    notice: string | null;
    /** いま取り消すときのキャンセル料。かからなければ null */
    cancel: string | null;
    terms: string;
    back: string;
  },
): Html => html`
<h1>確かめて、確定する</h1>
${errorSummary(v.errors)}${alert(v.notice)}
<section>${bookedHead(v)}
${v.guest ? html`<p class="hint">確認のメールは、${v.guest.email} に送ります。<a class="keep" href="${v.guest.change}">別のアドレスにする</a></p>` : ""}
<form method="post" action="${v.action}" class="stack" novalidate>
${lineField({ id: "name", label: "名前", value: v.values["name"] ?? "", errors: v.errors, required: true, autocomplete: "name", maxlength: 60 })}
${lineField({ id: "phone", label: "電話番号", value: v.values["phone"] ?? "", errors: v.errors, required: true, type: "tel", inputmode: "tel", autocomplete: "tel-national" })}
<div class="team">
${lineField({ id: "teamName", label: "チーム名", hint: "なくてもかまいません。", value: v.values["teamName"] ?? "", errors: v.errors, autocomplete: "off", maxlength: 30, placeholder: " " })}
${checkField({ id: "showName", label: "スケジュール表に、チーム名を出す（ほかの人にも見えます）", checked: v.values["showName"] === "1" })}
<p class="hint">外すと「予約済み」と出ます。あなたの名前は、どちらでも出ません。</p>
</div>
<dl>${priceRows(v)}
<dt>いま取り消すと</dt><dd>${v.cancel ?? "無料"}</dd></dl>
<input type="hidden" name="terms" value="${v.terms}">
<button type="submit" class="btn">予約を確定する</button>
</form></section>
<a class="btn btn-plain" href="${v.back}">スケジュールに戻る</a>`;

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
    /** 確認のメールを送ったか */
    mailed: boolean;
    isGuest: boolean;
    phone: string;
    tel: string;
    back: string;
  },
): Html => html`
<h1>${v.again ? "予約済みです" : "予約できました"}</h1>
${alert(v.again ? "先に確定した予約です。後から入れた内容は、反映していません。" : null)}
<section>${bookedHead(v)}
<dl><dt>受付番号</dt><dd class="big">${v.code}</dd>
${priceRows(v)}</dl></section>
<p>${v.mailed ? "確認のメールを送りました。" : ""}変更と取り消しは、施設（電話 <a class="keep" href="tel:${v.tel}">${v.phone}</a>）へご連絡ください。</p>
<a class="btn" href="${v.back}">スケジュールに戻る</a>
${v.isGuest ? joinForm : ""}`;
