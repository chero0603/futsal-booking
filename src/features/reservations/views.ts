// お客さんが、自分の予約を見て、取り消す画面（HTML）
import { html } from "hono/html";
import { type AfterBooking, calendarTile, shareTile } from "../../http/views/after.ts";
import { bookedHead, endGuest, facilityContact } from "../../http/views/booking.ts";
import { type Checkin, checkinButton } from "../../http/views/checkin.ts";
import { icon, type IconName } from "../../http/views/icons.ts";
import { alert, type Html, openedBy } from "../../http/views/layout.ts";
import { type Push, pushOffer } from "../../http/views/push.ts";
import { dateText } from "../../http/views/whole.ts";

/** 札の状態の 1 つ */
export type State = { icon: IconName; text: Html | string };
type Row = AfterBooking & {
  id: string;
  /** コートか、イベントの種類の絵 */
  icon: IconName;
  day: string;
  hours: string;
  facility: string;
  /** 施設のページ。公開していなければ null */
  page: string | null;
  /** コートか、申し込んだイベントの名前と人数 */
  what: Html | string;
  price: string;
  code: string;
  /** 受付済み・取り消し済み・開催決定など */
  states: State[];
  // 札のボタン。使えないものは null
  checkin: Checkin | null;
  /** 地図のサービスで、施設の場所を開くリンク */
  map: string | null;
  /** 取り消す画面 */
  cancel: string | null;
  /** 同じ施設の、これからのイベントの一覧 */
  events: string | null;
};
/** 札のボタンの、アイコンと文字。about は、どの予約かを書いた所の id */
const tile = (href: string | null, name: IconName, label: string, about: string) =>
  href ? html`<a class="tile" href="${href}" aria-describedby="${about}">${icon(name)}${label}</a>` : "";
const row = (b: Row) => {
  const about = `b-${b.id}`;
  const hasTiles = b.checkin || b.map || b.calendar || b.cancel || b.events;
  return html`<li><div class="ticket">${icon(b.icon)}<p><strong id="${about}">${dateText(b.day)} <span class="keep">${b.hours}</span></strong></p>
<div><p>${b.page ? html`<a href="${b.page}">${b.facility}</a>` : b.facility}</p>
<p class="sub">${b.what}　<span class="keep">${b.price}</span></p>
<p class="sub">受付番号 <span class="keep">${b.code}</span></p>
<div class="states">${b.states.map((state) => html`<p class="state">${icon(state.icon)}${state.text}</p>`)}</div></div>
${b.share ? shareTile(b.share, about) : ""}</div>
${
  hasTiles
    ? html`<div class="tiles">${b.checkin ? checkinButton(b.checkin, { style: "tile", text: html`${icon("qr")}受付`, attrs: html` aria-describedby="${about}"` }) : ""}${tile(b.map, "map", "地図", about)}${b.calendar ? calendarTile(b.calendar, about) : ""}${tile(b.cancel, "close", "取り消す", about)}${tile(b.events, b.icon, "これからのイベント", about)}</div>`
    : ""
}</li>`;
};

/** キャンセル待ちのイベント */
type Wait = {
  id: string;
  day: string;
  hours: string;
  facility: string;
  /** イベントのページ。施設を公開していなければ null */
  page: string | null;
  /** イベントの名前と人数 */
  what: Html;
  /** いまの空き */
  opening: string;
  /** 申し込む画面。空きが無ければ null */
  entry: { href: string; label: string } | null;
  stop: string;
};
const waitRow = (
  w: Wait,
  mark: string,
) => html`<li class="with-actions"><div><strong id="w-${w.id}">${dateText(w.day)} <span class="keep">${w.hours}</span></strong><br>
${w.facility}・${w.page ? html`<a href="${w.page}">${w.what}</a>` : w.what}<br>
<span class="sub">${w.opening}</span></div>
<form method="post" action="${w.stop}" class="actions">${openedBy(mark)}${w.entry ? html`<a class="btn btn-small btn-main" href="${w.entry.href}" aria-describedby="w-${w.id}">${w.entry.label}</a>` : ""}<button type="submit" class="btn btn-small" aria-describedby="w-${w.id}">待つのをやめる</button></form></li>`;

/**
 * tabs は、これからの予約と、これまでの予約。guest は、会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面、mark は、画面を開いた人の
 * 印、switched は、使う人が替わったので見せ直したわけ
 */
export const listBody = (v: {
  guest: { email: string; change: string } | null;
  mark: string;
  switched: string | null;
  notice: string | null;
  push: Push;
  tabs: { href: string; label: string; current: boolean }[];
  waits: Wait[];
  rows: Row[];
  /** rows が無いときの文 */
  none: string;
}): Html => html`
<h1>予約の一覧</h1>
${v.guest ? html`<p class="hint">${v.guest.email} の予約です。<a class="keep" href="${v.guest.change}">別のアドレスにする</a></p>` : ""}
${alert(v.switched)}${alert(v.notice, "info")}${pushOffer(v.push)}
<nav class="tabs" aria-label="いつの予約か">${v.tabs.map(
  (tab) => html`<a href="${tab.href}"${tab.current ? html` aria-current="page"` : ""}>${tab.label}</a>`,
)}</nav>
${v.waits.length ? html`<section><h2>キャンセル待ち</h2><ul class="rows">${v.waits.map((wait) => waitRow(wait, v.mark))}</ul></section>` : ""}
${v.waits.length ? html`<h2>予約</h2>` : ""}${v.rows.length ? html`<ul class="tickets">${v.rows.map(row)}</ul>` : html`<section><p>${v.none}</p></section>`}
<div class="stack"><a class="btn btn-plain" href="/court">施設をさがす</a>${v.guest ? endGuest() : ""}</div>`;

/** 取り消す前に、キャンセル料を確かめる。もう取り消せなければ、施設の連絡先を出す */
export const cancelBody = (v: {
  day: string;
  hours: string;
  place: string;
  code: string;
  price: string;
  notice: string | null;
  /** charge は、いま取り消すときのキャンセル料（かからなければ null）、terms は、ここで見せた内容。取り消せなければ null */
  cancel: { action: string; charge: string | null; terms: string } | null;
  phone: string;
  back: string;
}): Html => html`
<h1>${v.cancel ? "取り消しますか？" : "予約を取り消す"}</h1>
${alert(v.notice)}
<section>${bookedHead(v)}
<dl class="cancel-terms"><dt>受付番号</dt><dd>${v.code}</dd>
<dt>料金</dt><dd>${v.price}</dd>
${v.cancel ? html`<dt>キャンセル料</dt><dd class="big">${v.cancel.charge ?? "かかりません"}</dd>` : ""}</dl>
${v.cancel?.charge ? html`<p>キャンセル料は、施設でお支払いください。</p>` : ""}${
  v.cancel
    ? ""
    : html`<p>開始の時刻を過ぎたので、この画面からは取り消せません。${facilityContact(v.phone)}へご連絡ください。</p>`
}</section>
<div class="stack">${
  v.cancel
    ? html`<form method="post" action="${v.cancel.action}"><input type="hidden" name="terms" value="${v.cancel.terms}">
<button type="submit" class="btn">${icon("close")}取り消す</button></form>`
    : ""
}
<a class="btn btn-plain" href="${v.back}">${v.cancel ? html`${icon("left")}取り消さない` : "予約の一覧に戻る"}</a></div>`;
