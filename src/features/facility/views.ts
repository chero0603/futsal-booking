// お客さんが見る、施設のページ（HTML）
import { html, raw } from "hono/html";
import type { Html } from "../../http/views/layout.ts";
import { type Board, boardView, MARK_TEXT } from "../../http/views/schedule.ts";

type Head = {
  name: string;
  /** 施設のページのパス（/f/<名前>） */
  path: string;
};
const TABS = [
  ["", "スケジュール"],
  ["/guide", "料金と案内"],
] as const;
/** 施設の名前と、タブ */
const head = (v: Head, current: (typeof TABS)[number][0]) => html`<h1>${v.name}</h1>
<nav class="tabs" aria-label="施設のページ">${TABS.map(
  ([path, label]) =>
    html`<a href="${v.path}${path}"${path === current ? raw(' aria-current="page"') : ""}>${label}</a>`,
)}</nav>`;

export const scheduleBody = (
  v: Head & {
    /** 表に出している期間（例: 12月23日〜12月29日） */
    period: string;
    /** 前の週と次の週へのリンク。無ければ null */
    previous: string | null;
    next: string | null;
    board: Board;
    /** 予約を受ける、いちばん先の日と、開始の何時間前まで受けるか */
    last: string;
    closeHours: number;
  },
): Html => html`
${head(v, "")}
<nav class="week" aria-label="週">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の週</a>` : ""}
<strong>${v.period}</strong>
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の週</a>` : ""}
</nav>
${boardView(v.board)}
<p class="hint">○ は、始められる時間です。押すと、その枠を選べます。${v.last}まで、${
  v.closeHours ? `開始の${v.closeHours}時間前まで` : "開始の時刻まで"
}受け付けます。</p>
<p class="hint marks">日付の下の印は、${Object.entries(MARK_TEXT)
  .map(([mark, text]) => `${mark} ${text}`)
  .join("、")}です。</p>`;

/** 表で選んだ枠。ネットの予約ができるまでは、電話を案内する */
export const slotBody = (v: {
  name: string;
  when: string;
  court: string;
  /** まだ空いているか */
  free: boolean;
  phone: string;
  tel: string;
  /** 表に戻るリンク */
  back: string;
}): Html => html`
<h1>${v.name}</h1>
<section><h2>${v.when}</h2>
<dl><dt>コート</dt><dd>${v.court}</dd></dl>
${
  v.free
    ? html`<p>空いています。ネットの予約は準備中です。電話で予約してください。</p>
<a class="btn" href="tel:${v.tel}">${v.phone} に電話する</a>`
    : html`<p role="alert">この時間は、空いていません。表に戻って、ほかの時間を選んでください。</p>`
}</section>
<a class="btn btn-plain" href="${v.back}">スケジュールに戻る</a>`;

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

export const guideBody = (
  v: Head & {
    about: string;
    address: string;
    access: string;
    phone: string;
    tel: string;
    courts: { name: string; note: string }[];
    rateTables: RateTable[];
    /** 注意書きのある、料金の種類 */
    kindNotes: { name: string; note: string }[];
    /** キャンセル料の段の文（例: 3日前から 50%） */
    courtFees: string[];
    eventFees: string[];
  },
): Html => html`
${head(v, "/guide")}
${v.about ? html`<p class="lines">${v.about}</p>` : ""}
<div class="guide">
<section><h2>料金</h2>
<p>1 時間の料金です。15 分ごとに 4 分の 1 ずつ足して計算し、1 円未満は切り捨てます。</p>
${v.rateTables.map(rateTable)}
${v.kindNotes.length ? html`<dl>${v.kindNotes.map((kind) => html`<dt>${kind.name}</dt><dd>${kind.note}</dd>`)}</dl>` : ""}</section>
<section><h2>場所と連絡先</h2>
<dl><dt>住所</dt><dd>${v.address}</dd>
${v.access ? html`<dt>行き方</dt><dd>${v.access}</dd>` : ""}
<dt>電話番号</dt><dd><a href="tel:${v.tel}">${v.phone}</a></dd></dl></section>
<section><h2>コート</h2>
<ul class="rows">${v.courts.map(
  (court) =>
    html`<li><div><strong>${court.name}</strong>${court.note ? html`<p class="hint">${court.note}</p>` : ""}</div></li>`,
)}</ul></section>
<section><h2>キャンセル料</h2>
${feeList("コートの予約", v.courtFees)}
${feeList("イベント", v.eventFees)}</section>
</div>`;
