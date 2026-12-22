// お客さんが見る、施設のページ（HTML）
import { html, raw } from "hono/html";
import type { Html } from "../../http/views/layout.ts";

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

/** 表のマス。href があれば空き。time は、読み上げる時刻（例: 19時から、19時から21時まで） */
type Cell = { at: string; time: string } & ({ href: string } | { closed: boolean });
type Day = {
  id: string;
  /** 日にち（例: 25）、日付（例: 12月25日）、曜日（例: 金） */
  day: string;
  date: string;
  weekday: string;
  mark: "○" | "△" | "×" | "休";
  /** コートごと（courts の順）の並び。off は定休日 */
  lines: { off: boolean; cells: Cell[] }[];
};
type Board = {
  /** 目盛りの時（例: 10〜22） */
  hours: number[];
  courts: string[];
  days: Day[];
};

const MARK_TEXT = { "○": "空きあり", "△": "残りわずか", "×": "予約できる時間なし", 休: "定休日" };
/** スマホで 1 度に出すコートの数。これより多ければ、組（g1、g2 …）を切り替えて見る */
const GROUP = 4;
const groupOf = (index: number) => Math.floor(index / GROUP) + 1;

const cellView = (cell: Cell, where: string) =>
  "href" in cell
    ? html`<li class="free ${cell.at}"><a href="${cell.href}" aria-label="${where} ${cell.time}、空き">○</a></li>`
    : html`<li class="${cell.closed ? "shut" : "taken"} ${cell.at}"><span class="unseen">${cell.time}、</span>${
        cell.closed ? "休業" : "予約済み"
      }</li>`;

const dayView = ({ id, date, weekday, lines }: Day, courts: string[]) => html`<div class="day" id="${id}">
<h2 class="day-name">${date}<span>（${weekday}）</span></h2>
<div class="courts">${lines.map(
  ({ off, cells }, i) => html`<div class="court g${groupOf(i)}"><h3 class="court-name">${courts[i]}</h3>
<ul class="line">${
    off ? html`<li class="off">定休日</li>` : cells.map((cell) => cellView(cell, `${date}（${weekday}） ${courts[i]}`))
  }</ul></div>`,
)}</div></div>`;

/** スマホで、5 面めから先のコートへ切り替える */
const groupPicker = (courts: string[]) => {
  const starts = courts.flatMap((_, i) => (i % GROUP ? [] : [i]));
  if (starts.length < 2) return "";
  return html`<div class="groups" role="radiogroup" aria-label="表に出すコート">${starts.map((start) => {
    const names = courts.slice(start, start + GROUP);
    const id = `g${groupOf(start)}`;
    return html`<label><input type="radio" name="courts" id="${id}"${start ? "" : raw(" checked")}> ${names[0]}${
      names.length > 1 ? `〜${names.at(-1)}` : ""
    }</label>`;
  })}</div>`;
};

/**
 * スケジュール表。同じ HTML を、CSS（src/http/views/schedule-css.ts）が、スマホでは時間を縦・コートを横に、PC では時間を横・
 * 日付とコートを縦に並べる。board-head（日付とコートの名前）はスマホだけ、hours の「日付」「コート」は PC だけに出る
 */
const boardView = ({ hours, courts, days }: Board) => html`<div class="board h${hours.length}">
<div class="board-head">
<nav class="dates" aria-label="日付">${days.map(
  (day) =>
    html`<a href="#${day.id}"><small>${day.weekday}</small><b>${day.day}<span class="unseen">日、${MARK_TEXT[day.mark]}</span></b><span aria-hidden="true">${day.mark}</span></a>`,
)}</nav>
${groupPicker(courts)}
<div class="court-names" aria-hidden="true"><i></i>${courts.map((name, i) => html`<b class="g${groupOf(i)}">${name}</b>`)}</div>
</div>
<div class="board-body">
<div class="hours" aria-hidden="true"><b>日付</b><b>コート</b>${hours.map((hour) => html`<i>${hour}<span>:00</span></i>`)}</div>
<div class="days">${days.map((day) => dayView(day, courts))}</div>
</div></div>`;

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
