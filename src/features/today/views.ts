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

/** 見出しは日付。previous と next は、前の日と次の日（見られない日なら null）、back は、ほかの日を見ているときの今日 */
export const todayBody = (v: {
  heading: string;
  previous: string | null;
  next: string | null;
  back: string | null;
  bookings: Row[];
}): Html => html`
<h1>${v.heading}</h1>
<nav class="week" aria-label="ほかの日">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の日</a>` : ""}
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の日</a>` : ""}
${v.back ? html`<a href="${v.back}">今日に戻る</a>` : ""}
</nav>
${v.bookings.length ? html`<ol class="visits">${v.bookings.map(row)}</ol>` : html`<p>予約はありません。</p>`}`;

const row = (b: Row) => html`<li id="b-${b.id}"${b.state ? html` class="done"` : ""}>
<strong>${b.hours}</strong>
<span>${b.court}</span>
<div class="who"><a href="${b.href}" id="n-${b.id}">${b.name}</a>${b.teamName ? html` <span>${b.teamName}</span>` : ""}</div>
<span class="price">${b.price}</span>
<span><small>受付番号</small> ${b.code}</span>
<form method="post" action="${b.action}">${b.state ? html`<strong>${b.state}</strong>` : ""}${b.visits.map(
  ({ value, label }) =>
    html`<button type="submit" name="visit" value="${value}" class="btn btn-small" aria-describedby="n-${b.id}">${label}</button>`,
)}</form>
</li>`;
