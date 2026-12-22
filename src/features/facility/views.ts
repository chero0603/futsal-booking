// お客さんが見る、施設のページ（HTML）
import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";

const feeList = (title: string, fees: string[]) => html`<h3>${title}</h3>
${
  fees.length
    ? html`<p>取り消した時期によって、料金の次の割合がかかります。</p>
<ul>${fees.map((fee) => html`<li>${fee}</li>`)}</ul>`
    : html`<p>かかりません。</p>`
}`;

/** コートの料金表。文は src/domain/court-rate.ts の rateLine */
type RateTable = {
  /** この料金のコート */
  courts: string[];
  /** 料金の無い日の区分（例: 月・祝）。無ければ空 */
  closed: string;
  rates: { days: string; hours: string; prices: { kind: string; visitor: string; member: string }[] }[];
};

const rateTable = ({ courts, closed, rates }: RateTable) => html`<h3>${courts.join("・")}</h3>
${
  rates.length
    ? html`<table class="rates"><thead><tr><th scope="col">種類</th><th scope="col">ビジター</th><th scope="col">メンバー</th></tr></thead>
${rates.map(
  (rate) =>
    html`<tbody><tr><th scope="rowgroup" colspan="3">${rate.days} ${rate.hours}</th></tr>${rate.prices.map(
      (price) => html`<tr><th scope="row">${price.kind}</th><td>${price.visitor}</td><td>${price.member}</td></tr>`,
    )}</tbody>`,
)}</table>
${closed ? html`<p>定休日：${closed}</p>` : ""}`
    : html`<p>料金を準備しています。</p>`
}`;

export const facilityBody = (v: {
  /** このページのパス */
  path: string;
  name: string;
  about: string;
  address: string;
  access: string;
  phone: string;
  courts: { name: string; note: string }[];
  rateTables: RateTable[];
  /** 注意書きのある、料金の種類 */
  kindNotes: { name: string; note: string }[];
  /** キャンセル料の段の文（例: 3日前から 50%） */
  courtFees: string[];
  eventFees: string[];
}): Html => html`
<h1>${v.name}</h1>
${v.about ? html`<p class="lines">${v.about}</p>` : ""}
<nav class="tabs" aria-label="施設のページ"><a href="${v.path}" aria-current="page">料金と案内</a></nav>
<section><h2>料金</h2>
<p>1 時間の料金です。15 分ごとに 4 分の 1 ずつ足して計算し、1 円未満は切り捨てます。</p>
${v.rateTables.map(rateTable)}
${v.kindNotes.length ? html`<dl>${v.kindNotes.map((kind) => html`<dt>${kind.name}</dt><dd>${kind.note}</dd>`)}</dl>` : ""}</section>
<section><h2>場所と連絡先</h2>
<dl><dt>住所</dt><dd>${v.address}</dd>
${v.access ? html`<dt>行き方</dt><dd>${v.access}</dd>` : ""}
<dt>電話番号</dt><dd><a href="tel:${v.phone.replaceAll("-", "")}">${v.phone}</a></dd></dl></section>
<section><h2>コート</h2>
<ul class="rows">${v.courts.map(
  (court) =>
    html`<li><div><strong>${court.name}</strong>${court.note ? html`<p class="hint">${court.note}</p>` : ""}</div></li>`,
)}</ul></section>
<section><h2>キャンセル料</h2>
${feeList("コートの予約", v.courtFees)}
${feeList("イベント", v.eventFees)}</section>`;
