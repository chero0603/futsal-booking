// 名簿から移ってきた、電話番号の無い人に、番号を入れてもらう画面（HTML）
import { html } from "hono/html";
import { CUSTOMER_PHONE } from "../../http/fields.ts";
import { endGuest } from "../../http/views/booking.ts";
import { errorSummary, type Filled, lineField, valueOf } from "../../http/views/fields.ts";
import { alert, type Html, memberButton, openedBy, postButton } from "../../http/views/layout.ts";
import { ABOUT_DELETION } from "../../http/views/pages.ts";

/** 施設の名簿にあることと、心当たりが無いときの進み方。施設がアドレスを打ち間違えると、別の人が開くので、登録してある名前は出さない */
export const firstPhoneBody = (
  v: Filled & {
    facility: { name: string; path: string };
    /** 確かめたアドレス（伏せ字）。確かめていない会員なら null */
    email: string | null;
    /** 会員でない人が、アドレスを確かめ直す画面。会員なら null */
    guest: { change: string } | null;
    /** 画面を開いた人の印 */
    mark: string;
    /** 使う人が替わったので、見せ直したわけ */
    switched: string | null;
    action: string;
    /** 「この施設は使っていません」の送り先。もう押していて、予約のために聞き直すときは null */
    skip: string | null;
  },
): Html => html`
<h1>電話番号を入れてください</h1>
${errorSummary(v.errors)}${alert(v.switched)}
<section><h2>${v.facility.name}</h2>
<p>${
  v.skip
    ? html`この施設の名簿に、あなた${v.email ? html`のメールアドレス（<span class="keep">${v.email}</span>）` : ""}の登録がありますが、電話番号がありません。`
    : html`この施設は「使っていません」とのことでしたが、予約には、電話番号の登録が要ります。`
}施設からの連絡に使います。${v.guest ? html`<a class="keep" href="${v.guest.change}">別のアドレスにする</a>` : ""}</p>
<form method="post" action="${v.action}" class="stack" novalidate>
${lineField({ ...valueOf(v, "phone"), ...CUSTOMER_PHONE, hint: "この施設にだけ伝わります。", autocomplete: "tel-national" })}
${openedBy(v.mark)}
<button type="submit" class="btn">登録して進む</button>
</form></section>
${
  v.skip
    ? html`<section><h2>心当たりが無いとき</h2>
<p>施設が、アドレスを間違えて登録したのかもしれません。電話番号を伝えずに進めます。</p>
${memberButton(v.skip, "この施設は使っていません", v.mark, "btn btn-line")}</section>`
    : ""
}
<div class="stack">${v.skip ? "" : html`<a class="btn btn-plain" href="${v.facility.path}">施設のページに戻る</a>`}${v.guest ? endGuest() : postButton("/logout", "ログアウト", "btn btn-plain")}</div>
${v.guest ? "" : html`${ABOUT_DELETION}<p class="small"><a href="/account/delete">退会する</a></p>`}`;
