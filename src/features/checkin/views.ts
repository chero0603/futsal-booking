// 店頭の QR での受付の画面（HTML）: お客さんの受付と、設定の「受付の QR」
import { html } from "hono/html";
import { endGuest } from "../../http/views/booking.ts";
import { icon } from "../../http/views/icons.ts";
import { alert, type Html, postButton } from "../../http/views/layout.ts";

/** what は、コートか、イベントの名前と人数 */
type Row = {
  id: string;
  hours: string;
  what: string;
  isEvent: boolean;
  price: string;
  state: "ready" | "done" | "missed" | "ended";
};

/** 始まりの時刻の案内 */
const startText = ({ hours, isEvent }: Row) => {
  const start = hours.split("〜")[0];
  return isEvent
    ? html`イベントは <span class="keep">${start} からです。</span>`
    : html`コートには <span class="keep">${start} から入れます。</span>`;
};
/** ここでは受け付けられないわけ */
const REFUSED = {
  missed: "「来なかった」になっています。",
  ended: "終わりの時刻を過ぎたので、受付できません。",
};
/** 状態に合う、受付のボタンか案内 */
function checkinPart(b: Row, action: string) {
  if (b.state === "ready")
    return html`<form method="post" action="${action}"><input type="hidden" name="booking" value="${b.id}">
<button type="submit" class="btn" aria-describedby="b-${b.id}">受付する</button></form>`;
  if (b.state === "done")
    return html`${alert("受付が済みました。", "info")}
<p>支払いは、受付で。${startText(b)}</p>`;
  return html`<p>${REFUSED[b.state]}受付のスタッフに声をかけてください。</p>`;
}
const row = (b: Row, action: string) => html`<section>
<h2 id="b-${b.id}">きょう <span class="keep">${b.hours}</span></h2>
<p>${b.what}　<span class="keep">${b.price}</span></p>
${checkinPart(b, action)}</section>`;

/** guest は、会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面。list は、予約の一覧 */
export const checkinBody = (v: {
  facility: string;
  guest: { email: string; change: string } | null;
  action: string;
  rows: Row[];
  list: string;
}): Html => html`
<h1>受付</h1>
<p>${v.facility}</p>
${v.guest ? html`<p class="hint">${v.guest.email} の予約です。<a class="keep" href="${v.guest.change}">別のアドレスにする</a></p>` : ""}
${
  v.rows.length
    ? v.rows.map((b) => row(b, v.action))
    : html`<section><p>きょうの予約はありません。</p>
<p>電話や窓口で予約した方は、受付のスタッフに声をかけてください。</p></section>`
}
<div class="stack"><a class="btn btn-plain" href="${v.list}">予約の一覧</a>${v.guest ? endGuest() : ""}</div>`;

/** スマホのカメラで、店頭の QR を読む案内。list は、予約の一覧 */
export const guideBody = (list: string): Html => html`
<h1>受付の QR を、<span class="keep">スマホのカメラで</span><span class="keep">読んでください</span></h1>
<section class="qr-guide">${icon("qr")}
<p>施設の入口や受付に貼ってあります。<br>読んで開いた画面で「受付する」を押すと、受付が済みます。</p></section>
<p>読めないときは、受付のスタッフに声をかけてください。</p>
<a class="btn btn-plain" href="${list}">予約の一覧</a>`;

/** 作り直す前の QR で開いたときの案内。page は、施設のページ */
export const goneBody = (page: string): Html => html`
<h1>この QR は、<span class="keep">もう使えません</span></h1>
<p>新しい QR を読むか、受付のスタッフに声をかけてください。</p>
<a class="btn" href="${page}">施設のページを開く</a>`;

/** 貼る紙と、使い方。qr は、QR の絵（qr.ts）。公開ページのアドレスが決まっていなければ null で、決める画面（guide）へ案内する */
export const posterContent = (v: {
  facility: string;
  qr: { size: number; path: string } | null;
  isPublished: boolean;
  renew: string;
  guide: string;
}): Html =>
  v.qr
    ? html`<div class="guide">
<div class="poster"><strong>${v.facility}</strong>
<span>受付は、スマホでできます</span>
<svg viewBox="0 0 ${v.qr.size} ${v.qr.size}" role="img" aria-label="受付の QR" shape-rendering="crispEdges"><path d="${v.qr.path}"/></svg>
<span><span class="keep">カメラで読んで</span><span class="keep">「受付する」を押してください</span></span></div>
<section><h2>使い方</h2>
${v.isPublished ? "" : html`<p>お客さんがこの QR を使えるのは、施設を公開した後です。</p>`}
<p>ブラウザの「印刷」で、紙だけを印刷できます。入口や受付に貼ってください。</p>
<p>お客さんが読んで「受付する」を押すと、「今日」の画面に「受付済み（QR）」と出ます。イベントは、名簿に出ます。</p>
<p>支払いは、これまでどおり受付で。間違えて押された受付は、「戻す」で直せます。</p>
<h3>QR を作り直す</h3>
<p>写真に撮られて外から使われたときは、QR を作り直すと、前の QR は使えなくなります。</p>
<a class="btn btn-line" href="${v.renew}">QR を作り直す</a></section>
</div>`
    : html`<section><h2>受付の QR</h2>
<p>先に、<a href="${v.guide}">施設の案内</a>で、公開ページのアドレスを決めてください。QR には、そのアドレスが入ります。</p></section>`;

/** 作り直す前に、前の QR が使えなくなることを確かめる */
export const renewContent = (v: { action: string; back: string }): Html => html`
<section><h2>QR を作り直しますか</h2>
<p>前の QR は使えなくなります。貼ってある紙は、新しい紙に貼り替えてください。</p>
<div class="stack">
${postButton(v.action, "作り直す", "btn btn-danger")}
<a class="btn btn-plain" href="${v.back}">やめる</a>
</div></section>`;
