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

export const facilityBody = (v: {
  name: string;
  about: string;
  address: string;
  access: string;
  phone: string;
  courts: { name: string; note: string }[];
  /** キャンセル料の段の文（例: 3日前から 50%） */
  courtFees: string[];
  eventFees: string[];
}): Html => html`
<h1>${v.name}</h1>
${v.about ? html`<p class="lines">${v.about}</p>` : ""}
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
