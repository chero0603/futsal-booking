// 「数字」の内訳の画面（HTML）。数と文は details-pages.ts が決める
import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";

type Link = { href: string; label: string };

/** 「CSV に書き出す」。post は送り先、login は先に本人を確かめる画面、refused は書き出せないわけ（link は、代わりに書き出せる画面） */
export type Export = { post: string } | { login: string } | { refused: string; link: Link | null };
function exportPart(v: Export) {
  if ("refused" in v)
    return html`<p>${v.refused}</p>
${v.link ? html`<div class="actions"><a class="btn btn-small" href="${v.link.href}">${v.link.label}</a></div>` : ""}`;
  return html`<div class="actions">${
    "post" in v
      ? html`<form method="post" action="${v.post}"><button type="submit" class="btn btn-small">CSV に書き出す</button></form>`
      : html`<a class="btn btn-small" href="${v.login}">本人の確認をして、CSV に書き出す</a>`
  }</div>`;
}

/**
 * 内訳の画面に出すもの。lead は、期間などの文（1 つずつ、行を分ける）。csv は、書き出せない人と、出すものが無いときは null。pages は、
 * 続きのあるときの、何件目かの文と、前と次のページ（1 ページに収まれば null）。how は、数え方の説明
 */
export type DetailBody = {
  heading: string;
  lead: string[];
  csv: Export | null;
  content: Html;
  pages: { text: string; links: Link[] } | null;
  how: string[];
  back: Link;
};
export const detailBody = ({ heading, lead, csv, content, pages, how, back }: DetailBody): Html => html`
<h1>${heading}</h1>
<p>${lead.map((text, i) => html`${i ? html`<br>` : ""}${text}`)}</p>
${csv ? exportPart(csv) : ""}
${csv && pages && !("refused" in csv) ? html`<p class="hint">この画面に出ていない分も入ります。</p>` : ""}
${content}
${
  pages
    ? html`<p>${pages.text}</p>
<div class="actions">${pages.links.map(({ href, label }) => html`<a class="btn btn-small" href="${href}">${label}</a>`)}</div>`
    : ""
}
${how.length ? html`<details class="how"><summary>数え方を見る</summary>${how.map((text) => html`<p>${text}</p>`)}</details>` : ""}
<div class="stack"><a class="btn btn-plain" href="${back.href}">${back.label}</a></div>`;

/** 大きな数と、その下の文 */
type Total = { value: string; notes: string[] };
const totalPart = ({ value, notes }: Total) => html`<div class="whole"><p class="big">${value}</p>
${notes.map((note) => html`<p class="hint">${note}</p>`)}</div>`;

/** 並びの 1 行。href があれば、名前を押せる。value は、右に出す数（無ければ空） */
type Row = { name: string; href?: string; notes: string[]; value: string };
const row = ({ name, href, notes, value }: Row) => html`<li>
<div>${href ? html`<a href="${href}">${name}</a>` : name}${notes.map((note) => html`<p class="hint">${note}</p>`)}</div>
${value ? html`<strong class="keep">${value}</strong>` : ""}</li>`;
/** note は、並びの前に置く文 */
export const listSection = (v: { id?: string; heading?: string; total?: Total; note?: string; rows: Row[] }) => html`
<section${v.id ? html` id="${v.id}"` : ""}>${v.heading ? html`<h2>${v.heading}</h2>` : ""}
${v.total ? totalPart(v.total) : ""}
${v.note ? html`<p>${v.note}</p>` : ""}
${v.rows.length ? html`<ol class="rows ranks">${v.rows.map(row)}</ol>` : ""}</section>`;

/** 件数の表。heads は、列の見出し */
type Counts = { heads: string[]; rows: { label: string; counts: number[] }[] };
/** table が null なら、表の代わりに none の文を出す（それも空なら、見出しと total だけ） */
export const countSection = (v: {
  id: string;
  heading: string;
  total?: Total;
  table: Counts | null;
  none: string;
}) => html`
<section><h2 id="${v.id}">${v.heading}</h2>
${v.total ? totalPart(v.total) : ""}
${
  v.table
    ? html`<table class="sums" aria-labelledby="${v.id}">
<thead><tr>${v.table.heads.map((head) => html`<th scope="col">${head}</th>`)}</tr></thead>
<tbody>${v.table.rows.map(
        ({ label, counts }) =>
          html`<tr><th scope="row">${label}</th>${counts.map((n) => html`<td>${n.toLocaleString("ja-JP")}</td>`)}</tr>`,
      )}</tbody></table>`
    : v.none
      ? html`<p>${v.none}</p>`
      : ""
}</section>`;
