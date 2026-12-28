// スタッフが、イベントを一覧から選ぶ画面（HTML。これからの一覧、終わったイベント、前のイベントから作る）。文は routes.ts・new.ts が決める
import { html } from "hono/html";
import { searchField } from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { dotted } from "../../http/views/whole.ts";
import { MAX_NAME } from "./views.ts";

type Row = {
  id: string;
  href: string;
  /** 複製する画面。見るだけの役割なら null */
  copy: string | null;
  day: string;
  hours: string;
  name: string;
  /** 種類とコート */
  place: string;
  /** 申し込みの数 */
  count: string;
  /** 最少の開催人数。決めていなければ null */
  minimum: number | null;
  status: string;
  /** 待っている組の数。無ければ空 */
  waiting: string;
  /** お客さんの表と一覧に出さないか */
  hidden: boolean;
};
const row = (v: Row) => html`<li>
<strong class="full">${v.day} <span class="keep">${v.hours}</span></strong>
<div class="full" id="n-${v.id}"><a href="${v.href}">${v.name}</a>${v.hidden ? html` <span class="tag">表に出さない</span>` : ""}</div>
<span class="full">${v.place}</span>
<span>${v.count}${v.minimum === null ? "" : html`<span class="unit">（最少 ${v.minimum}）</span>`}</span>
<span>${dotted(v.status)}${v.waiting ? html`　<span class="unit">待ち ${v.waiting}</span>` : ""}</span>
${v.copy ? html`<div class="do"><a class="btn btn-small" href="${v.copy}" aria-describedby="n-${v.id}">複製する</a></div>` : ""}
</li>`;
const listOf = (rows: Row[], none: string) =>
  rows.length ? html`<ol class="entries events">${rows.map(row)}</ol>` : html`<p>${none}</p>`;

/**
 * これからのイベント。links は、イベントを作る画面と、1 週間分を複製する画面と、終わったイベントの一覧（使えない役割なら null。そのときは、終わったイベントを
 * 見られる台帳 ledger を案内する）
 */
export const eventsBody = (v: {
  links: { create: string; week: string; ended: string } | null;
  ledger: string;
  notice: string | null;
  rows: Row[];
}): Html => html`
<h1>イベント</h1>
${alert(v.notice, "info")}
${
  v.links
    ? html`<div class="actions"><a class="btn btn-small" href="${v.links.create}">イベントを作る</a><a class="btn btn-small" href="${v.links.week}">1 週間分を複製する</a><a class="btn btn-small" href="${v.links.ended}">終わったイベントを見る</a></div>
<p>これからのイベントです。</p>`
    : html`<p>これからのイベントです。終わったものは、<a href="${v.ledger}">台帳</a>のその日の表から開けます。</p>`
}
${listOf(v.rows, "これからのイベントは、ありません。")}`;

/** 終わったイベント。newer と older は、前と後のページ（無ければ null）。back は、これからのイベントの一覧 */
export const endedBody = (v: { rows: Row[]; newer: string | null; older: string | null; back: string }): Html => html`
<h1>終わったイベント</h1>
<p>新しい順です。中止したものも出ます。</p>
${listOf(v.rows, "終わったイベントは、ありません。")}
${
  v.newer || v.older
    ? html`<div class="actions">${v.newer ? html`<a class="btn btn-small" href="${v.newer}">新しいほうに戻る</a>` : ""}${v.older ? html`<a class="btn btn-small" href="${v.older}">もっと前を見る</a>` : ""}</div>`
    : ""
}
<p><a href="${v.back}">イベントの一覧に戻る</a></p>`;

/**
 * 前のイベントから作る。base はこの画面、fresh は、はじめから作る画面。text は、さがした文字（さがしていなければ空）、lead は、何を
 * 出しているか
 */
export const recentBody = (v: {
  base: string;
  fresh: string;
  ended: string;
  back: string;
  text: string;
  lead: string;
  cards: Pick<Row, "href" | "name" | "day" | "hours" | "place">[];
}): Html => html`
<h1>前のイベントから作る</h1>
<p>選ぶと、同じ内容の入った画面が開きます。日付を選ぶだけで作れます。</p>
<div class="actions"><a class="btn btn-small" href="${v.fresh}">はじめから作る</a></div>
<form method="get" action="${v.base}" class="find" role="search">
${searchField({ label: "前のイベントを、名前でさがす", value: v.text, maxlength: MAX_NAME })}
</form>
<p>${v.lead}${v.text ? html` <a class="keep" href="${v.base}">さがすのをやめる</a>` : ""}</p>
${
  v.cards.length
    ? html`<ul class="cards">${v.cards.map(
        ({ href, name, day, hours, place }) =>
          html`<li><a href="${href}"><strong>${name}</strong><p>${day} <span class="keep">${hours}</span></p><p>${place}</p></a></li>`,
      )}</ul>`
    : html`<p>1 年より前のイベントは、「<a href="${v.ended}">終わったイベント</a>」から複製できます。</p>`
}
<p><a href="${v.back}">イベントの一覧に戻る</a></p>`;
