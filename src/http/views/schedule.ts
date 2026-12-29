// スケジュール表の HTML。お客さんの表（features/facility）と、スタッフの台帳（features/ledger）で使う。中身は http/schedule.ts が作る
import { html, raw } from "hono/html";
import type { Html } from "./layout.ts";

/**
 * マスに出すもの。text は見せる文、note はその下の小さな文。mine は、見ている人の予約（目立たせる）。event はイベント。
 * href があれば押せる（外部スタッフの台帳では、イベントのほかは押せない）。current は、いま選んでいるマス。span（0 時からの分）・
 * court（いまのコートの ID）・copyOnly（つかめても、複製しかできないもの。動かせないイベント）は、台帳のスクリプト
 * （/assets/ledger-drag.js）が、つかんで動かすのに使う
 */
export type Shown = {
  text: string;
  note?: string;
  mine?: boolean;
  event?: boolean;
  href?: string;
  current?: boolean;
  span?: { start: number; end: number };
  court?: string;
  copyOnly?: boolean;
};
/** 表のマス。at は位置の class、time は読み上げる時刻（例: 19時から、19時から21時まで） */
type Cell = Shown & { at: string; kind: "free" | "taken" | "shut"; time: string };
type Day = {
  id: string;
  /** 日にち（例: 25）、日付（例: 12月25日）、曜日（例: 金） */
  day: string;
  date: string;
  weekday: string;
  mark: "○" | "△" | "×" | "休";
  /** コートごと（courts の順）の並び。courtId は、行の面。off は定休日。frame は、いま選んでいる時間に重ねる枠の位置の class */
  lines: { courtId: string; off: boolean; cells: Cell[]; frame: string | null }[];
  /** その日の表の下に出すもの（台帳の、取り消した予約と、中止したイベント） */
  below?: Html;
};
export type Board = {
  /** 目盛りの時（例: 10〜22） */
  hours: number[];
  courts: string[];
  days: Day[];
};

export const MARK_TEXT = { "○": "空きあり", "△": "残りわずか", "×": "予約できる時間なし", 休: "定休日" };
/** スマホで 1 度に出すコートの数。これより多ければ、組（g1、g2 …）を切り替えて見る */
const GROUP = 4;
const groupOf = (index: number) => Math.floor(index / GROUP) + 1;

/**
 * where は、日付とコート。空きは文だけでは何の空きか分からないので、読み上げに付ける。ほかの押せるマスの名前は、中の文と同じ。スマホでは、日付や人数を
 * 折らないための見た目（css.ts の NARROW）が名前に空白を足すので、書いておく
 */
const cellView = (cell: Cell, where: string) => {
  const { at, kind, time, text, note, mine, event, href, current, span, court, copyOnly } = cell;
  const isFree = kind === "free";
  const name = isFree ? `${where} ${time}、空き` : [`${time}、`, text, note].filter(Boolean).join(" ");
  const content = html`${isFree && href ? "" : html`<span class="unseen">${time}、${isFree ? "空き" : ""}</span>`}${
    note === undefined ? text : html`<b>${text}</b><small>${note}</small>`
  }`;
  const data = html`${span ? html` data-start="${String(span.start)}" data-end="${String(span.end)}"` : ""}${
    court ? html` data-court="${court}"` : ""
  }${copyOnly ? raw(" data-copy-only") : ""}`;
  return html`<li class="${event ? "event" : kind}${mine ? " mine" : ""} ${at}"${data}>${
    href
      ? html`<a href="${href}" aria-label="${name}"${current ? raw(' aria-current="true"') : ""}>${content}</a>`
      : content
  }</li>`;
};

/** 見出しには、日付を押したときに、/assets/schedule.js がフォーカスを移す */
const dayView = ({ id, date, weekday, lines, below }: Day, courts: string[]) => html`<div class="day" id="${id}">
<h2 class="day-name" tabindex="-1">${date}<span>（${weekday}）</span></h2>
<div class="courts">${lines.map(
  (
    { courtId, off, cells, frame },
    i,
  ) => html`<div class="court g${groupOf(i)}" data-court="${courtId}"><h3 class="court-name" aria-label="${courts[i]}">${courts[i]}</h3>
<ul class="line">${
    off ? html`<li class="off">定休日</li>` : cells.map((cell) => cellView(cell, `${date}（${weekday}） ${courts[i]}`))
  }${frame ? html`<li class="frame ${frame}" aria-hidden="true"></li>` : ""}</ul></div>`,
)}</div>${below ?? ""}</div>`;

/** スマホで、5 面めから先のコートへ切り替える。はじめに出すのは、選んでいる時間の枠がある組 */
const groupPicker = (courts: string[], days: Day[]) => {
  const starts = courts.flatMap((_, i) => (i % GROUP ? [] : [i]));
  if (starts.length < 2) return "";
  const framed = days.flatMap(({ lines }) => lines.flatMap(({ frame }, i) => (frame ? [groupOf(i)] : [])));
  const shown = framed[0] ?? 1;
  return html`<div class="groups" role="radiogroup" aria-label="表に出すコート">${starts.map((start) => {
    const names = courts.slice(start, start + GROUP);
    const group = groupOf(start);
    return html`<label><input type="radio" name="courts" id="g${group}"${group === shown ? raw(" checked") : ""}> ${names[0]}${
      names.length > 1 ? `〜${names.at(-1)}` : ""
    }</label>`;
  })}</div>`;
};

/**
 * スケジュール表。同じ HTML を、CSS（schedule-css.ts）が、スマホでは時間を縦・コートを横に、PC では時間を横・
 * 日付とコートを縦に並べる。board-head（日付とコートの名前）はスマホだけ、hours の「日付」「コート」は PC だけに出る。
 * 開いている間に目盛りが増えても、見ている所が動かないように、目盛りの始まりと数は class に入れず、目盛りには時刻ごとの id を付ける
 * （/assets/schedule.js の isSame）
 */
export const boardView = ({ hours, courts, days }: Board) => html`
<div class="board" data-from="${hours[0]}" data-hours="${hours.length}">
<div class="board-head">
<nav class="dates" aria-label="日付">${days.map(
  (day) =>
    html`<a href="#${day.id}"><small>${day.weekday}</small><b>${day.day}<span class="unseen">日、${MARK_TEXT[day.mark]}</span></b><span aria-hidden="true">${day.mark}</span></a>`,
)}</nav>
${groupPicker(courts, days)}
<div class="court-names" aria-hidden="true"><i></i>${courts.map((name, i) => html`<b class="g${groupOf(i)}">${name}</b>`)}</div>
</div>
<div class="board-body">
<div class="hours" aria-hidden="true"><b>日付</b><b>コート</b>${hours.map((hour) => html`<i id="h${hour}">${hour}<span>:00</span></i>`)}</div>
<div class="days">${days.map((day) => dayView(day, courts))}</div>
</div></div>`;
