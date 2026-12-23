// 「今日」の画面（HTML）
import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";

type Row = {
  id: string;
  hours: string;
  court: string;
  name: string;
  /** 予約の画面 */
  href: string;
  teamName: string;
  price: string;
  code: string;
  /** 受付した後の状態。受付の前なら null */
  state: string | null;
  action: string;
  visits: { value: string; label: string }[];
};

/** 最少の開催人数に足りないイベント。text は、あと何人で開催かと、申し込みの数 */
type ShortEvent = { href: string; name: string; period: string; text: string };

/**
 * 一番上に、足りないイベントを出す。見出しは日付。previous と next は、前の日と次の日（見られない日なら null）、back は、ほかの日を見ているときの今日。
 * expiring は、使い続けるかの確認が要るスタッフの名前と残りの日数、staffing は、確かめる画面
 */
export const todayBody = (v: {
  short: ShortEvent[];
  heading: string;
  expiring: string[];
  staffing: string;
  previous: string | null;
  next: string | null;
  back: string | null;
  bookings: Row[];
}): Html => html`<div data-fresh>
${v.short.map(
  ({ href, name, period, text }) =>
    html`<p class="alert">${period}<br><a href="${href}"><strong>${name}</strong></a> は、<strong>${text}</strong></p>`,
)}
<h1>${v.heading}</h1>
${
  v.expiring.length
    ? html`<p class="alert">使い続けるかの確認が要るスタッフがいます：${v.expiring.join("、")}。<a href="${v.staffing}">スタッフの一覧で確かめる</a></p>`
    : ""
}
<nav class="week" aria-label="ほかの日">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の日</a>` : ""}
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の日</a>` : ""}
${v.back ? html`<a href="${v.back}">今日に戻る</a>` : ""}
</nav>
${v.bookings.length ? html`<ol class="entries visits">${v.bookings.map(row)}</ol>` : html`<p>予約はありません。</p>`}
</div>`;

/** 受付の後は、押したボタンの所に状態の文が来る。続けて 2 回押しても、「戻す」には当たらない */
const row = (b: Row) => html`<li id="b-${b.id}"${b.state ? html` class="done"` : ""}>
<strong>${b.hours}</strong>
<span>${b.court}</span>
<div class="full"><a href="${b.href}" id="n-${b.id}">${b.name}</a>${b.teamName ? html` <span>${b.teamName}</span>` : ""}</div>
<span class="price">${b.price}</span>
<span><small>受付番号</small> ${b.code}</span>
<form method="post" action="${b.action}" class="do">${b.state ? html`<strong>${b.state}</strong>` : ""}${b.visits.map(
  ({ value, label }) =>
    html`<button type="submit" name="visit" value="${value}" class="btn btn-small" aria-describedby="n-${b.id}">${label}</button>`,
)}</form>
</li>`;
