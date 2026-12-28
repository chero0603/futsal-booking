// お客さんが見る、施設のページ（HTML）
import { html, raw } from "hono/html";
import { facilityContact, telHref } from "../../http/views/booking.ts";
import { bar, factRows, placeFact, whenFact } from "../../http/views/entry.ts";
import { type EventCard, eventCards } from "../../http/views/event.ts";
import { type Heads, heads } from "../../http/views/heads.ts";
import { icon, type IconName } from "../../http/views/icons.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { pickItem, type PickOption } from "../../http/views/picks.ts";
import { type Board, boardView, MARK_TEXT } from "../../http/views/schedule.ts";
import { type Sign, signList } from "../../http/views/signs.ts";
import { amountNote } from "../../http/views/whole.ts";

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

/** 選択肢の組（はじまり・おわり・コート・料金の種類）。name は、選んだものを入れる URL の値の名前（/assets/schedule.js が使う） */
export type Picks = { name: string; label: string; options: PickOption[] };
const pickGroup = ({ name, label, options }: Picks) => html`<div class="pick"><h3 id="pick-${name}">${label}</h3>
<ul class="picks" aria-labelledby="pick-${name}" data-name="${name}">${options.map(pickItem)}</ul></div>`;

/** 枠を選ぶ所に出すもの。いま選べなければ、そのわけ（text）だけにする */
type Offer =
  | {
      /** 選んだとおりにできずに、変えたこと。無ければ空 */
      changed: string;
      picks: Picks[];
      /** 選んだ種類の注意書き */
      kindNote: string;
      /** 選んだ時間（例: 19:00〜21:00） */
      total: string;
      price: string;
      /** メンバーの料金のこと。知らせることが無ければ空 */
      memberNote: string;
      /** いま予約して取り消すときの、キャンセル料（例: 9,000円（50%））。かからなければ null */
      cancel: string | null;
      /** 確かめる画面 */
      next: string;
    }
  | { text: string };
const paymentNote = (cancel: string | null) =>
  `支払いは当日、施設で。いま予約して取り消${cancel ? `すと、キャンセル料が ${cancel}かかります。` : "しても、キャンセル料はかかりません。"}`;
const offerView = (offer: Offer) =>
  "text" in offer
    ? html`<p role="alert">${offer.text}</p>`
    : html`${alert(offer.changed)}${offer.picks.map(pickGroup)}
${offer.kindNote ? html`<p class="hint">${offer.kindNote}</p>` : ""}
<div class="slot-foot"><p class="total" role="status"><span>${offer.total}</span> <span>${offer.price}</span></p>
<a class="btn" href="${offer.next}">この内容で進む</a></div>
<p class="hint">${offer.memberNote}${paymentNote(offer.cancel)}</p>`;

/** 表の上で、枠を選ぶ所。title は、日付とコート */
type SlotPanel = { title: string; offer: Offer; back: string };
const slotPanel = ({ title, offer, back }: SlotPanel) => html`<section class="slot">
<div class="panel-head"><h2 id="slot-title">${title}</h2><a class="close" href="${back}" aria-label="閉じる">✕</a></div>
${offerView(offer)}</section>`;

/** 前と同じ枠で、次に予約できるものと、確かめる画面 */
type Again = Record<"day" | "hours" | "court" | "href", string>;
const againBox = ({ day, hours, court, href }: Again) => html`<p class="again">
<span><strong>前と同じ枠が、空いています</strong>${day} <span class="keep">${hours}</span>・${court}</span>
<a class="btn btn-small" href="${href}">予約へ</a></p>`;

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
    /** 無ければ null */
    again: Again | null;
    /** 表に出している期間（例: 12月23日〜12月29日） */
    period: Html;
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

/** イベントのページの下の帯: 進むボタンか、進めないわけ。entered は、本人がもう申し込んでいるときだけ */
export type Join =
  | { href: string; icon: IconName; label: string; note: string }
  | { text: string; link?: { href: string; label: string }; entered?: true };
const joinBar = (v: Join) =>
  bar(
    "text" in v
      ? html`<p role="alert">${v.text}</p>${v.link ? html`<a class="btn btn-plain" href="${v.link.href}">${icon("booked")}${v.link.label}</a>` : ""}`
      : html`<a class="btn" href="${v.href}">${icon(v.icon)}${v.label}</a><p class="hint">${v.note}</p>`,
  );

type EventPrice = { kind: string; visitor: string; member: string };
/** kind は、種類を分けないなら空。メンバーの金額は、違うときだけ添える */
const eventPrices = (unit: string, prices: EventPrice[]) =>
  prices.length
    ? html`${prices.map(
        ({ kind, visitor, member }) =>
          html`<strong>${kind && `${kind} `}<span class="keep">${visitor}</span></strong>${member === visitor ? "" : amountNote("メンバー", member)}<br>`,
      )}<span class="sub">${unit}分。当日、施設で払います</span>`
    : "準備しています";

/**
 * イベントのページ。上から、決めるのに要るもの（日時・場所・料金・いまの状態・印）を、アイコンつきで出す。unit は料金の単位（1 人・
 * 1 チーム）、facts は、そのほかの内容、lost は、確かめる間に申し込めなくなったときの知らせ
 */
export const eventBody = (v: {
  facility: Where;
  name: string;
  when: { day: string; hours: string };
  unit: string;
  prices: EventPrice[];
  state: { icon: IconName; text: string; count: string; heads: Heads };
  signs: Sign[];
  about: string;
  facts: { label: string; value: Html | string }[];
  lost: string | null;
  join: Join;
  phone: string;
}): Html => html`
<nav class="crumb" aria-label="いまの場所"><a href="${v.facility.path}">${v.facility.name}</a><span aria-hidden="true">›</span><a href="${v.facility.path}/events">イベント</a></nav>
<div data-fresh>
${alert(v.lost)}
<h1>${v.name}</h1>
<section><dl class="facts">${factRows([
  whenFact(v.when),
  placeFact(
    v.facility.name,
    [v.facility.address, v.facility.access].filter(Boolean),
    html`<a class="map" href="${v.facility.mapUrl}">${icon("map")}地図</a>`,
  ),
  { icon: "yen", label: "料金", content: eventPrices(v.unit, v.prices) },
  {
    icon: v.state.icon,
    label: "いまの状態",
    content: html`<strong>${v.state.text}</strong> <span class="sub keep">${v.state.count}</span>${heads(v.state.heads)}`,
  },
])}</dl></section>
${signList(v.signs)}
${v.about ? html`<p class="lines">${v.about}</p>` : ""}
<dl class="more">${v.facts.map(({ label, value }) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>
<p>質問は、${facilityContact(v.phone)}へ。</p>
${joinBar(v.join)}
</div>`;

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
<dt>電話番号</dt><dd><a href="${telHref(v.phone)}">${v.phone}</a></dd></dl></section>
<section><h2>コート</h2>
<ul class="rows">${v.courts.map(
  (court) =>
    html`<li><div><strong>${court.name}</strong>${court.note ? html`<p class="hint">${court.note}</p>` : ""}</div></li>`,
)}</ul></section>
<section><h2>キャンセル料</h2>
${feeList("コートの予約", v.courtFees)}
${feeList("イベント", v.eventFees)}</section>
</div>`;
