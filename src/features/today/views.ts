// 「今日」の画面（HTML）
import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";
import { visitForm, type Visits } from "../../http/views/visit.ts";

/** 日時と場所と、予約した人かイベントの名前。href は、その予約かイベントの画面 */
type Head = { hours: string; court: string; name: string; href: string };

/** 最少の開催人数に足りないイベント。text は、あと何人で開催かと、申し込みの数 */
type ShortEvent = { href: string; name: string; period: string; text: string };

/**
 * 一番上に、足りないイベントを出す。見出しは日付。previous と next は、前の日と次の日（見られない日なら null）、back は、ほかの日を見ているときの今日。
 * expiring は、使い続けるかの確認が要るスタッフの名前と残りの日数、staffing は、確かめる画面。rows は、イベントの行（eventRow）と、予約の行（visitRow か glanceRow）
 */
export const todayBody = (v: {
  short: ShortEvent[];
  heading: string;
  expiring: string[];
  staffing: string;
  previous: string | null;
  next: string | null;
  back: string | null;
  rows: Html[];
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
${v.rows.length ? html`<ol class="entries visits">${v.rows}</ol>` : html`<p>予約はありません。</p>`}
</div>`;

/** イベントの行。count は申し込みの数、status は、いまの状態（例: 開催決定・残り 10 人）、roster は、名簿（見せない役割なら null） */
export const eventRow = (b: Head & { count: string; status: string; roster: string | null }): Html => html`<li>
<strong>${b.hours}</strong>
<span>${b.court}</span>
<div class="full"><a href="${b.href}">${b.name}</a></div>
<span class="price">${b.count}</span>
<span>${b.status}</span>
${b.roster ? html`<div class="do"><a class="btn btn-small" href="${b.roster}">名簿</a></div>` : ""}
</li>`;

/** 受け付ける人に見せる、予約の行 */
export const visitRow = (
  b: Head & Visits & { teamName: string; price: string; code: string },
): Html => html`<li id="b-${b.id}"${b.state ? html` class="done"` : ""}>
<strong>${b.hours}</strong>
<span>${b.court}</span>
<div class="full"><a href="${b.href}" id="n-${b.id}">${b.name}</a>${b.teamName ? html` <span>${b.teamName}</span>` : ""}</div>
<span class="price">${b.price}</span>
<span><small>受付番号</small> <span class="keep">${b.code}</span></span>
${visitForm(b)}
</li>`;

/** 外部スタッフに見せる、予約の行。name は、お客さんの表に出しているチーム名か「予約済み」。state は、受付の前なら null */
export const glanceRow = (b: {
  hours: string;
  court: string;
  name: string;
  state: string | null;
}): Html => html`<li${b.state ? html` class="done"` : ""}>
<strong>${b.hours}</strong>
<span>${b.court}</span>
<span class="full">${b.name}</span>
${b.state ? html`<strong class="rest">${b.state}</strong>` : ""}
</li>`;
