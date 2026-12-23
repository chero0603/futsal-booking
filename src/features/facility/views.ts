// お客さんが見る、施設のページ（HTML）
import { html, raw } from "hono/html";
import { facilityContact } from "../../http/views/booking.ts";
import { type EventDetails, eventDetails } from "../../http/views/event.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { pickItem, type PickOption } from "../../http/views/picks.ts";
import { type Board, boardView, MARK_TEXT } from "../../http/views/schedule.ts";

type Head = {
  name: string;
  /** 施設のページのパス（/f/<名前>） */
  path: string;
};
const TABS = [
  ["", "スケジュール"],
  ["/events", "イベント"],
  ["/guide", "料金と案内"],
] as const;
/** 施設の名前と、タブ */
const head = (v: Head, current: (typeof TABS)[number][0]) => html`<h1>${v.name}</h1>
<nav class="tabs" aria-label="施設のページ">${TABS.map(
  ([path, label]) =>
    html`<a href="${v.path}${path}"${path === current ? raw(' aria-current="page"') : ""}>${label}</a>`,
)}</nav>`;

/** 選択肢の組（はじまり・おわり・コート・料金の種類） */
export type Picks = { id: string; label: string; options: PickOption[] };
const pickGroup = ({ id, label, options }: Picks) => html`<div class="pick"><h3 id="pick-${id}">${label}</h3>
<ul class="picks" aria-labelledby="pick-${id}">${options.map(pickItem)}</ul></div>`;

/** 表の上で、枠を選ぶ所 */
type SlotPanel = {
  /** 日付とコート */
  title: string;
  /** null なら、もう空いていない */
  offer: {
    /** 選んだとおりにできずに、変えたこと。無ければ空 */
    changed: string;
    picks: Picks[];
    /** 選んだ種類の注意書き */
    kindNote: string;
    hours: string;
    price: string;
    /** メンバーの料金のこと。知らせることが無ければ空 */
    memberNote: string;
    /** いま予約して取り消すときの、キャンセル料（例: 9,000円（50%））。かからなければ null */
    cancel: string | null;
    next: string;
  } | null;
  back: string;
};
const slotPanel = ({ title, offer, back }: SlotPanel) => html`<section class="slot">
<div class="panel-head"><h2 id="slot-title">${title}</h2><a class="close" href="${back}" aria-label="閉じる">✕</a></div>
${
  offer
    ? html`${alert(offer.changed)}${offer.picks.map(pickGroup)}
${offer.kindNote ? html`<p class="hint">${offer.kindNote}</p>` : ""}
<div class="slot-foot"><p class="total" role="status"><span>${offer.hours}</span> <span>${offer.price}</span></p>
<a class="btn" href="${offer.next}">この内容で進む</a></div>
<p class="hint">${offer.memberNote}支払いは当日、施設で。いま予約して取り消${
        offer.cancel ? `すと、キャンセル料が ${offer.cancel}かかります。` : "しても、キャンセル料はかかりません。"
      }</p>`
    : html`<p role="alert">この時間は、空いていません。表から、ほかの時間を選んでください。</p>`
}</section>`;

/**
 * 施設のページのスケジュール。枠を選ぶ所（slotPanel）は、/assets/schedule.js が、表の上の窓（dialog）に移す。スクリプトが
 * 動かなければ、表の上に並ぶ。data-fresh は、開いている間、同じスクリプトが新しくする所
 */
export const scheduleBody = (
  v: Head & {
    /** 選んだ枠が取れなかったときの知らせと、その日へのリンク */
    lost: { text: string; date: string; href: string } | null;
    /** 枠を選んでいなければ null */
    slot: SlotPanel | null;
    /** 表に出している期間（例: 12月23日〜12月29日） */
    period: string;
    /** 前の週と次の週へのリンク。無ければ null */
    previous: string | null;
    next: string | null;
    board: Board;
    /** 表に、イベントがあるか */
    hasEvents: boolean;
    /** 予約を受ける、いちばん先の日と、開始の何時間前まで受けるか */
    last: string;
    closeHours: number;
  },
): Html => html`
${head(v, "")}
${v.lost ? html`<p class="alert error" role="alert">${v.lost.text}<a href="${v.lost.href}">${v.lost.date}</a>の、ほかの時間かコートを選んでください。</p>` : ""}
${v.slot ? slotPanel(v.slot) : ""}
<dialog class="sheet" aria-labelledby="slot-title"></dialog>
<div data-fresh>
<nav class="week" aria-label="週">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の週</a>` : ""}
<strong>${v.period}</strong>
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の週</a>` : ""}
</nav>
${boardView(v.board)}
<p class="hint">○ は、始められる時間です。押すと、その枠を選べます。${v.last}まで、${
  v.closeHours ? `開始の${v.closeHours}時間前まで` : "開始の時刻まで"
}受け付けます。${v.hasEvents ? "イベントは、名前を押すと、内容が出ます。" : ""}</p>
<p class="hint marks">日付の下の印は、${Object.entries(MARK_TEXT)
  .map(([mark, text]) => `${mark} ${text}`)
  .join("、")}です。</p>
</div>`;

/** イベントの札。status は、いまの状態（例: あと 3 人で開催）。place は種類とコート、price は料金（例: 1 人 1,000円から） */
type EventCard = { href: string; name: string; status: string; period: string; place: string; price: string };
const eventCard = (
  card: EventCard,
) => html`<li><a href="${card.href}"><strong>${card.name}</strong> <span class="tag">${card.status}</span>
<p>${card.period}</p>
<p>${card.place}</p>${card.price ? html`<p>${card.price}</p>` : ""}</a></li>`;

/** イベントの一覧。types は種類で絞り込む札、none は、1 つも無いときの文 */
export const eventsBody = (v: Head & { types: PickOption[]; cards: EventCard[]; none: string }): Html => html`
${head(v, "/events")}
<nav aria-label="イベントの種類"><ul class="picks">${v.types.map(pickItem)}</ul></nav>
${v.cards.length ? html`<ul class="cards">${v.cards.map(eventCard)}</ul>` : html`<p>${v.none}</p>`}`;

/** イベントのページ。facility は、施設の名前とパス */
export const eventBody = (
  v: EventDetails & { facility: Head; name: string; status: string; phone: string; tel: string },
): Html => html`
<nav class="crumb" aria-label="いまの場所"><a href="${v.facility.path}">${v.facility.name}</a><span aria-hidden="true">›</span><a href="${v.facility.path}/events">イベント</a></nav>
<h1>${v.name}</h1>
<p class="big">${v.status}</p>
${eventDetails(v)}
<p>質問は、${facilityContact(v)}へ。</p>`;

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

const PRICES = { visitor: "ビジター", member: "メンバー" };
/** 料金表に出す料金 */
type Prices = readonly (keyof typeof PRICES)[];

const rateTable = ({ courts, closed, rates }: RateTable, shown: Prices) => html`<h3>${courts.join("・")}</h3>
${
  rates.length
    ? html`<table class="rates"><thead><tr><th scope="col">種類</th>${shown.map((name) => html`<th scope="col">${PRICES[name]}</th>`)}</tr></thead>
${rates.map(
  (rate) =>
    html`<tbody><tr><th scope="rowgroup" colspan="${shown.length + 1}">${rate.days} ${rate.hours}</th></tr>${rate.prices.map(
      (price) => html`<tr><th scope="row">${price.kind}</th>${shown.map((name) => html`<td>${price[name]}</td>`)}</tr>`,
    )}</tbody>`,
)}</table>
${closed ? html`<p>定休日：${closed}</p>` : ""}`
    : html`<p>料金を準備しています。</p>`
}`;

export const guideBody = (
  v: Head & {
    about: string;
    address: string;
    /** 地図のサービスで、施設の場所を開くリンク */
    mapUrl: string;
    access: string;
    phone: string;
    tel: string;
    courts: { name: string; note: string }[];
    rateTables: RateTable[];
    prices: Prices;
    /** メンバーの料金のこと。知らせることが無ければ空 */
    memberNote: string;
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
${v.memberNote ? html`<p>${v.memberNote}</p>` : ""}
${v.rateTables.map((table) => rateTable(table, v.prices))}
${v.kindNotes.length ? html`<dl>${v.kindNotes.map((kind) => html`<dt>${kind.name}</dt><dd>${kind.note}</dd>`)}</dl>` : ""}</section>
<section><h2>場所と連絡先</h2>
<dl><dt>住所</dt><dd>${v.address}<br><a href="${v.mapUrl}">地図で見る</a></dd>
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
