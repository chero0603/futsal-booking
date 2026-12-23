// お客さんが、ネットでコートを予約する画面（HTML）。文と金額は routes.ts が決める
import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { bookedHead, facilityContact } from "../../http/views/booking.ts";
import { checkField, errorSummary, lineField, textField } from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";

/** 予約の内容。place は施設とコート、memberNote は、メンバーの料金のこと */
type Booked = { day: string; hours: string; place: string; price: string; memberNote?: string; fees: string };
const priceRows = ({
  price,
  memberNote,
  fees,
}: Booked) => html`<dt>料金</dt><dd><strong>${price}</strong>${memberNote ? html`<br><span class="sub">${memberNote}</span>` : ""}</dd>
<dt>支払い</dt><dd>当日、施設で支払う</dd>
<dt>キャンセル料</dt><dd>${fees}</dd>`;

/** 名前と電話番号の欄。施設のメンバー（member）なら、登録してあるものを出すだけにする */
const contactFields = (v: {
  member: { name: string; phone: string } | null;
  values: Record<string, string>;
  errors: FieldError[];
  /** 施設の電話番号 */
  phone: string;
  tel: string;
}) =>
  v.member
    ? html`<dl><dt>名前</dt><dd>${v.member.name}</dd><dt>電話番号</dt><dd>${v.member.phone}</dd></dl>
<p class="hint">メンバーとして、施設に登録してある名前と電話番号です。変えるときは、${facilityContact(v)}へご連絡ください。</p>`
    : html`${lineField({ id: "name", label: "名前", value: v.values["name"] ?? "", errors: v.errors, required: true, autocomplete: "name", maxlength: 60 })}
${lineField({ id: "phone", label: "電話番号", value: v.values["phone"] ?? "", errors: v.errors, required: true, type: "tel", inputmode: "tel", autocomplete: "tel-national" })}`;

/**
 * 名前と連絡先を入れ、金額を確かめて確定する。terms は、ここで見せた金額（確定するときに、変わっていないかを確かめる）。
 * チーム名が空のあいだは、CSS で、表に出すかの欄を隠す（空かどうかは、空白の placeholder が出ているかで見分ける）
 */
export const bookBody = (
  v: Booked &
    Parameters<typeof contactFields>[0] & {
      /** 会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面。会員なら null */
      guest: { email: string; change: string } | null;
      action: string;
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
${contactFields(v)}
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
<p>${v.mailed ? "確認のメールを送りました。" : ""}開始の時刻まで、予約の一覧から取り消せます。日時を変えたいときは、${facilityContact(v)}へご連絡ください。</p>
<div class="stack"><a class="btn" href="${v.list}">予約の一覧を見る</a>
<a class="btn btn-plain" href="${v.back}">スケジュールに戻る</a></div>
${v.isGuest ? joinForm : ""}`;
