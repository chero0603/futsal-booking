// お客さんが見る、施設のページ（HTML）
import { html, raw } from "hono/html";
import { facilityContact } from "../../http/views/booking.ts";
import { type EventCard, eventCards, type EventDetails, eventDetails } from "../../http/views/event.ts";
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

/**
 * 選択肢の組（はじまり・おわり・コート・料金の種類か、イベントの人数）。name は、選んだものを入れる URL の値の名前（/assets/schedule.js
 * が使う）、note は、label に添える小さな文
 */
export type Picks = { name: string; label: string; note?: string; options: PickOption[] };
const pickGroup = (
  { name, label, note, options }: Picks,
  layout: "pick" | "count",
) => html`<div class="${layout}"><h3 id="pick-${name}">${label}${note ? html` <small>${note}</small>` : ""}</h3>
<ul class="picks" aria-labelledby="pick-${name}" data-name="${name}">${options.map(pickItem)}</ul></div>`;

/** 選ぶ所に出すもの。いま選べなければ、そのわけ（text）だけにする */
export type Offer =
  | {
      /** 選んだとおりにできずに、変えたこと。無ければ空 */
      changed?: string;
      picks: Picks[];
      /** 選んだ種類の注意書き */
      kindNote: string;
      /** 選んだもの（例: 19:00〜21:00、合計 2人） */
      total: string;
      price: string;
      /** メンバーの料金のこと。知らせることが無ければ空 */
      memberNote: string;
      /** いま予約して取り消すときの、キャンセル料（例: 9,000円（50%））。かからなければ null */
      cancel: string | null;
      /** 満員のイベントなら、キャンセル待ちのこと。進むと、申し込まずに、待つことになる */
      waiting: string | null;
      /** 確かめる画面。まだ進めなければ、そのわけ（error） */
      next: { href: string } | { error: string };
    }
  /** entered は、本人がもう申し込んでいるときだけ */
  | { text: string; link?: { href: string; label: string }; entered?: true };
const paymentNote = (cancel: string | null) =>
  `支払いは当日、施設で。いま予約して取り消${cancel ? `すと、キャンセル料が ${cancel}かかります。` : "しても、キャンセル料はかかりません。"}`;
const offerView = (offer: Offer, layout: Parameters<typeof pickGroup>[1]) =>
  "text" in offer
    ? html`<p role="alert">${offer.text}</p>${offer.link ? html`<p><a href="${offer.link.href}">${offer.link.label}</a></p>` : ""}`
    : html`${alert(offer.changed)}${offer.picks.map((picks) => pickGroup(picks, layout))}
${offer.kindNote ? html`<p class="hint">${offer.kindNote}</p>` : ""}
<div class="slot-foot"><p class="total" role="status"><span>${offer.total}</span> <span>${offer.price}</span></p>
${"error" in offer.next ? html`<p role="alert">${offer.next.error}</p>` : html`<a class="btn" href="${offer.next.href}">${offer.waiting ? "キャンセル待ちに登録する" : "この内容で進む"}</a>`}</div>
<p class="hint">${offer.memberNote}${offer.waiting ?? paymentNote(offer.cancel)}</p>`;

/** 選んだイベントの内容。place は種類とコート、count は申し込みの数、waiting は待っている組の数（無ければ空）、page はイベントのページ */
type EventLead = {
  day: string;
  hours: string;
  place: string;
  status: string;
  count: string;
  waiting: string;
  about: string;
  page: string;
};
const eventLead = (
  v: EventLead,
) => html`<p><strong>${v.day} <span class="keep">${v.hours}</span></strong><br>${v.place}<br>
<strong>${v.status}</strong>（申し込み ${v.count}${v.waiting ? html`、<span class="keep">待っている人 ${v.waiting}</span>` : ""}）</p>
${v.about ? html`<p class="lines">${v.about}</p>` : ""}
<p><a href="${v.page}">締め切りと料金表を見る</a></p>`;

/** 表の上で、枠か、イベントに申し込む人数を選ぶ所 */
type SlotPanel = {
  /** 日付とコートか、イベントの名前 */
  title: string;
  /** イベントを選んだときだけ */
  event?: EventLead;
  offer: Offer;
  back: string;
};
const slotPanel = ({ title, event, offer, back }: SlotPanel) => html`<section class="slot">
<div class="panel-head"><h2 id="slot-title">${title}</h2><a class="close" href="${back}" aria-label="閉じる">✕</a></div>
${event ? eventLead(event) : ""}${offerView(offer, event ? "count" : "pick")}</section>`;

/** 前と同じ枠で、次に予約できるものと、確かめる画面 */
type Again = Record<"day" | "hours" | "court" | "href", string>;
const againBox = ({ day, hours, court, href }: Again) => html`<p class="again">
<span><strong>前と同じ枠が、空いています</strong>${day} <span class="keep">${hours}</span>・${court}</span>
<a class="btn btn-small" href="${href}">予約へ</a></p>`;

/**
 * 施設のページのスケジュール。枠かイベントを選ぶ所（slotPanel）は、/assets/schedule.js が、表の上の窓（dialog）に移す。スクリプトが
 * 動かなければ、表の上に並ぶ。data-fresh は、開いている間、同じスクリプトが新しくする所
 */
export const scheduleBody = (
  v: Head & {
    /** 選んだ枠が取れなかったときの知らせと、その日へのリンク */
    lost: { text: string; date: string; href: string } | null;
    /** 枠もイベントも選んでいなければ null */
    slot: SlotPanel | null;
    /** 無ければ null */
    again: Again | null;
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
${v.again ? againBox(v.again) : ""}
<nav class="week" aria-label="週">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の週</a>` : ""}
<strong>${v.period}</strong>
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の週</a>` : ""}
</nav>
${boardView(v.board)}
<p class="hint">○ は、始められる時間です。押すと、その枠を選べます。${v.last}まで、${
  v.closeHours ? `開始の${v.closeHours}時間前まで` : "開始の時刻まで"
}受け付けます。${v.hasEvents ? "イベントは、名前を押すと、申し込めます。" : ""}</p>
<p class="hint marks">日付の下の印は、${Object.entries(MARK_TEXT)
  .map(([mark, text]) => `${mark} ${text}`)
  .join("、")}です。</p>
</div>`;

/** イベントの一覧。types は種類で絞り込む札、none は、1 つも無いときの文 */
export const eventsBody = (v: Head & { types: PickOption[]; cards: EventCard[]; none: string }): Html => html`
${head(v, "/events")}
<nav aria-label="イベントの種類"><ul class="picks">${v.types.map(pickItem)}</ul></nav>
${eventCards(v)}`;

/** 施設の場所。mapUrl は、地図のサービスで開くリンク、access は行き方（決めていなければ空） */
type Where = Head & { address: string; mapUrl: string; access: string };
/** 場所と行き方の行（dl の中） */
const whereRows = (
  label: string,
  place: Html | string,
  { mapUrl, access }: Where,
) => html`<dt>${label}</dt><dd>${place}<br><a href="${mapUrl}">地図で見る</a></dd>
${access ? html`<dt>行き方</dt><dd>${access}</dd>` : ""}`;

/** イベントのページ。lost は、確かめる間に申し込めなくなったときの知らせ */
export const eventBody = (
  v: EventDetails & {
    facility: Where;
    name: string;
    status: string;
    lost: string | null;
    offer: Offer;
    phone: string;
    tel: string;
  },
): Html => html`
<nav class="crumb" aria-label="いまの場所"><a href="${v.facility.path}">${v.facility.name}</a><span aria-hidden="true">›</span><a href="${v.facility.path}/events">イベント</a></nav>
<div data-fresh>
${alert(v.lost)}
<h1>${v.name}</h1>
<p class="big">${v.status}</p>
${eventDetails(v)}
<dl>${whereRows("場所", html`${v.facility.name}<br>${v.facility.address}`, v.facility)}</dl>
<section class="slot" id="entry"><h2>申し込む</h2>
${offerView(v.offer, "count")}</section>
</div>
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
  v: Where & {
    about: string;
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
<dl>${whereRows("住所", v.address, v)}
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
