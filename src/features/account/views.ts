// 退会を確かめる画面（HTML）
import { html } from "hono/html";
import { alert, type Html, openedBy } from "../../http/views/layout.ts";
import { finishBody, type PermissionView, revokedNotice } from "../../http/views/line-permission.ts";
import { ABOUT_DELETION, keptAfterLeaving } from "../../http/views/pages.ts";

/** 残っている予約。place は、施設とコート（かイベントの名前と人数） */
type Row = { day: string; hours: string; place: string };
const row = (v: Row, fee: Html | "" = "") =>
  html`<li><div><strong>${v.day} <span class="keep">${v.hours}</span></strong><br>${v.place}${fee}</div></li>`;

const LINES = [
  "退会すると、会員情報・登録したログイン方法・ログイン中の端末の記録をすべて削除します。",
  "予約した施設からも、お名前・電話番号・メールアドレスを消します。",
  "削除した情報は元に戻せません。もう一度使うときは、新しく会員登録が必要です。",
];

/**
 * 消すものと、残っている予約を確かめる。canceling は、取り消す予約（charge は、いまのキャンセル料。かからなければ null）、total は、
 * その合計、using は、使っている最中で、取り消さない予約。terms は、ここで見せた内容、member は、退会する会員の番号、
 * auditDays は、操作の記録を残す日数、permission は、LINE に出した許可（退会した後の知らせのために、一緒に送る）
 */
export function leaveBody(v: {
  notice: string | null;
  permission: PermissionView;
  canceling: (Row & { charge: string | null })[];
  total: string | null;
  using: Row[];
  terms: string;
  member: string;
  auditDays: number;
  action: string;
  revokeAction: string;
}): Html {
  const button = v.canceling.length ? "すべて取り消して退会する" : "退会する";
  const last = { permission: v.permission, verb: "退会", button };
  const finish = (label: string) => html`
<form method="post" action="${v.action}"><input type="hidden" name="terms" value="${v.terms}"><input type="hidden" name="line" value="${v.permission}">${openedBy(v.member)}
<button type="submit" class="btn btn-danger">${label}</button></form>`;
  return html`
<h1>退会する</h1>
${revokedNotice(last)}${alert(v.notice)}
${
  v.canceling.length
    ? html`<section><h2>取り消す予約</h2>
<p>退会すると、次の予約をすべて取り消します。</p>
<ul class="rows">${v.canceling.map((booking) =>
        row(booking, html`<br><span class="sub">キャンセル料：${booking.charge ?? "かかりません"}</span>`),
      )}</ul>
${v.total ? html`<p class="total">キャンセル料の合計 <span>${v.total}</span></p><p>キャンセル料は、施設でお支払いください。</p>` : ""}</section>`
    : ""
}
${
  v.using.length
    ? html`<section><h2>使っている最中の予約</h2>
<ul class="rows">${v.using.map((booking) => row(booking))}</ul>
<p>この予約は、取り消しません。施設には、だれのものか分からない形で、記録が残ります。</p></section>`
    : ""
}
${LINES.map((line) => html`<p>${line}</p>`)}
<section>${keptAfterLeaving(v.auditDays)}</section>
${finishBody({ ...last, revokeAction: v.revokeAction, member: v.member, finish })}
${ABOUT_DELETION}`;
}
