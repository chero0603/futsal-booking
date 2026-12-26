// お客さんが、自分の予約を見て、取り消す画面（HTML）
import { html } from "hono/html";
import { afterActions, type AfterBooking } from "../../http/views/after.ts";
import { bookedHead, endGuest, facilityContact } from "../../http/views/booking.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { type Push, pushOffer } from "../../http/views/push.ts";

type Row = {
  id: string;
  day: string;
  hours: string;
  facility: string;
  /** 施設のページ。公開していなければ null */
  page: string | null;
  /** コートか、申し込んだイベントの名前 */
  what: string;
  price: string;
  code: string;
  /** 受付が済んだ・取り消し済みなど。無ければ null */
  state: string | null;
  after: AfterBooking;
  /** 取り消す画面。もう取り消せなければ null */
  cancel: string | null;
};
const row = (
  b: Row,
) => html`<li class="with-actions"><div><strong id="b-${b.id}">${b.day} <span class="keep">${b.hours}</span></strong><br>
${b.page ? html`<a href="${b.page}">${b.facility}</a>` : b.facility}・${b.what}<br>
<span class="sub">料金 ${b.price}　<span class="keep">受付番号 ${b.code}</span>${b.state ? html`<br>${b.state}` : ""}</span></div>
${
  b.after.share || b.after.calendar || b.cancel
    ? html`<div class="actions">${afterActions(b.after, `b-${b.id}`)}${b.cancel ? html`<a class="btn btn-small btn-danger-outline" href="${b.cancel}" aria-describedby="b-${b.id}">取り消す</a>` : ""}</div>`
    : ""
}</li>`;

/** キャンセル待ちのイベント */
type Wait = {
  id: string;
  day: string;
  hours: string;
  facility: string;
  /** イベントのページ。施設を公開していなければ null */
  page: string | null;
  /** イベントの名前と人数 */
  what: string;
  /** いまの空き */
  opening: string;
  /** 申し込む画面。空きが無ければ null */
  entry: { href: string; label: string } | null;
  stop: string;
};
const waitRow = (
  w: Wait,
) => html`<li class="with-actions"><div><strong id="w-${w.id}">${w.day} <span class="keep">${w.hours}</span></strong><br>
${w.facility}・${w.page ? html`<a href="${w.page}">${w.what}</a>` : w.what}<br>
<span class="sub">${w.opening}</span></div>
<form method="post" action="${w.stop}" class="actions">${w.entry ? html`<a class="btn btn-small btn-main" href="${w.entry.href}" aria-describedby="w-${w.id}">${w.entry.label}</a>` : ""}<button type="submit" class="btn btn-small" aria-describedby="w-${w.id}">待つのをやめる</button></form></li>`;

/** tabs は、これからの予約と、これまでの予約。guest は、会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面 */
export const listBody = (v: {
  guest: { email: string; change: string } | null;
  notice: string | null;
  push: Push;
  /** 店頭の QR を読むボタンを出すか（アプリの中だけ。押すと、アプリがカメラを開く） */
  canScan: boolean;
  tabs: { href: string; label: string; current: boolean }[];
  waits: Wait[];
  rows: Row[];
  /** rows が無いときの文 */
  none: string;
}): Html => html`
<h1>予約の一覧</h1>
${v.guest ? html`<p class="hint">${v.guest.email} の予約です。<a class="keep" href="${v.guest.change}">別のアドレスにする</a></p>` : ""}
${alert(v.notice, "info")}${pushOffer(v.push)}
${v.canScan ? html`<div class="stack"><button type="button" class="btn" data-app='{"type":"scan"}'>店頭の QR で受付</button></div>` : ""}
<nav class="tabs" aria-label="いつの予約か">${v.tabs.map(
  (tab) => html`<a href="${tab.href}"${tab.current ? html` aria-current="page"` : ""}>${tab.label}</a>`,
)}</nav>
${v.waits.length ? html`<section><h2>キャンセル待ち</h2><ul class="rows">${v.waits.map(waitRow)}</ul></section>` : ""}
<section>${v.waits.length ? html`<h2>予約</h2>` : ""}${v.rows.length ? html`<ul class="rows">${v.rows.map(row)}</ul>` : html`<p>${v.none}</p>`}</section>
<div class="stack"><a class="btn btn-plain" href="/court">施設をさがす</a>${v.guest ? endGuest : ""}</div>`;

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
<h1>予約を取り消す</h1>
${alert(v.notice)}
<section>${bookedHead(v)}
<dl><dt>受付番号</dt><dd>${v.code}</dd>
<dt>料金</dt><dd>${v.price}</dd>
${v.cancel ? html`<dt>キャンセル料</dt><dd class="big">${v.cancel.charge ?? "かかりません"}</dd>` : ""}</dl>
${
  v.cancel
    ? html`${v.cancel.charge ? html`<p>キャンセル料は、施設でお支払いください。</p>` : ""}
<form method="post" action="${v.cancel.action}"><input type="hidden" name="terms" value="${v.cancel.terms}">
<button type="submit" class="btn btn-danger">取り消しを確定する</button></form>`
    : html`<p>開始の時刻を過ぎたので、この画面からは取り消せません。${facilityContact(v.phone)}へご連絡ください。</p>`
}</section>
<a class="btn btn-plain" href="${v.back}">${v.cancel ? "やめる" : "予約の一覧に戻る"}</a>`;
