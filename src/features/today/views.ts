// 「今日」の画面（HTML）
import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";
import { cautionBand, visitForm, type Visits } from "../../http/views/visit.ts";
import { dotted } from "../../http/views/whole.ts";

/** 日時と場所と、予約した人かイベントの名前。href は、その予約かイベントの画面 */
type Head = { hours: string; court: string; name: string; href: string };

/** 「やること」の 1 件。text は、何が起きているか、href と label は、進めるボタン。id は、増えても減っても、ほかの行と入れ替わらないように付ける */
export type Todo = { id: string; text: string; href: string; label: string };
const todoList = (todos: Todo[]) => html`<section class="tasks">
<h2>やること${todos.length ? ` ${todos.length} 件` : ""}</h2>
${
  todos.length
    ? html`<ul class="rows">${todos.map(
        ({ id, text, href, label }) =>
          html`<li id="t-${id}"><div>${text}</div><a class="btn btn-small" href="${href}">${label}</a></li>`,
      )}</ul>`
    : html`<p>今はありません。</p>`
}
</section>`;

/**
 * 一番上に、公開するまでの一覧（setup）と、やること（todos）を出す（出さないなら null）。見出しは日付。previous と next は、前の日と次の日
 * （見られない日なら null）、back は、ほかの日を見ているときの今日。count は、その日の件数。rows は、イベントの行（eventRow）と、予約の行
 * （visitRow か glanceRow）
 */
export const todayBody = (v: {
  setup: Html | null;
  todos: Todo[] | null;
  heading: string;
  previous: string | null;
  next: string | null;
  back: string | null;
  count: string;
  rows: Html[];
}): Html => html`<div data-fresh>
${v.setup}
${v.todos && todoList(v.todos)}
<div id="day">
<h1>${v.heading}</h1>
<nav class="week" aria-label="ほかの日">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の日</a>` : ""}
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の日</a>` : ""}
${v.back ? html`<a href="${v.back}">今日に戻る</a>` : ""}
</nav>
<p class="count">${v.count}</p>
${v.rows.length ? html`<ol class="entries visits">${v.rows}</ol>` : html`<p>予約はありません。</p>`}
</div>
</div>`;

/**
 * イベントの行。count は申し込みの数、status は、いまの状態（例: 開催決定・残り 10 人）、roster は、名簿（見せない役割なら null）、left は、受付の
 * 前の申し込みの数
 */
export const eventRow = (
  b: Head & { count: string; status: string; roster: string | null; left: number },
): Html => html`<li>
<strong>${b.hours}</strong>
<span>${b.court}</span>
<div class="full"><a href="${b.href}">${b.name}</a></div>
<span class="price keep">${b.count}</span>
<span>${dotted(b.status)}</span>
${b.roster ? html`<div class="do"><a class="btn btn-small" href="${b.roster}">名簿</a>${b.left ? html` <span>来た人の受付が、まだ ${b.left} 件</span>` : ""}</div>` : ""}
</li>`;

/** 受け付ける人に見せる、予約の行。code は、受付番号（情報を消したお客さんなら null） */
export const visitRow = (
  b: Head & Visits & { teamName: string; caution: string; price: string; code: string | null },
): Html => html`<li id="b-${b.id}"${b.state ? html` class="done"` : ""}>
<strong>${b.hours}</strong>
<span>${b.court}</span>
<div class="full"><a href="${b.href}" id="n-${b.id}">${b.name}</a>${b.teamName ? html` <span>${b.teamName}</span>` : ""}${cautionBand(b.caution)}</div>
<span class="price">${b.price}</span>
<span>${b.code ? html`<small>受付番号</small> <span class="keep">${b.code}</span>` : ""}</span>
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
