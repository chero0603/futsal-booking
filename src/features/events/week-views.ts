// 1 週間分を複製する画面（HTML。週を選ぶ、作る回を確かめる、複製した結果）。流れと文は week.ts、作る回は week-rows.ts
import { html } from "hono/html";
import { clock, DAY_END } from "../../domain/court-rate.ts";
import { fullDate } from "../../domain/schedule.ts";
import type { FieldError } from "../../http/fields.ts";
import { checkField, errorSummary, groupField } from "../../http/views/fields.ts";
import { alert, type Html, postButton } from "../../http/views/layout.ts";
import { type Checked, FIELDS } from "./week-rows.ts";

type Link = { href: string; label: string };
const LEAD = html`<p>選んだ週のイベントと休業を、同じ曜日と時間で、ほかの週にまとめて作ります。申し込んだ人は写りません。お客さんに、メールは送りません。</p>`;
/** もとの週に予約があるときの案内。無ければ出さない。week は、週の呼び方 */
type Bookings = { week: string; count: number; ledger: string };
const bookingsNote = ({ week, count, ledger }: Bookings) =>
  count
    ? html`<p class="callout">${week}には、予約が ${count} 件あります。予約は複製しません。毎週同じお客さんの予約は、台帳でその予約の「複製する」を押し、「毎週くり返す」で回数を選んでください。<br><a href="${ledger}">台帳を開く</a></p>`
    : "";

/**
 * 週を選ぶ。period はもとの週、isNow は、それが今週か、amount はその予定の数（1 つも無ければ null）、weeks は作れる週（1 つも無ければ空）、
 * runs はこれまでの複製
 */
export const weekBody = (v: {
  action: string;
  notice: string | null;
  errors: FieldError[];
  from: string;
  period: string;
  isNow: boolean;
  previous: string | null;
  next: string | null;
  amount: string | null;
  canceled: number;
  bookings: Bookings;
  weeks: { id: string; label: string; checked: boolean }[];
  runs: (Link & { text: string })[];
  back: string;
}): Html => html`
<h1>1 週間分を複製する</h1>
${errorSummary(v.errors)}${alert(v.notice)}
${LEAD}
<h2>どの週を複製しますか</h2>
<p><strong>${v.period}</strong>${v.isNow ? html` <span class="keep">（今週）</span>` : ""}</p>
<nav class="actions" aria-label="週">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の週</a>` : ""}
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の週</a>` : ""}
</nav>
<p>${v.amount ? html`<strong>${v.amount}</strong>` : "この週には、複製できるイベントと休業がありません。"}${v.canceled ? html`<br>中止したイベント ${v.canceled} 回は、複製しません。` : ""}</p>
${bookingsNote(v.bookings)}
${v.amount && !v.weeks.length ? html`<p>この週より後には、作れる週がありません（1 年先まで）。</p>` : ""}
${
  v.amount && v.weeks.length
    ? html`<form method="post" action="${v.action}" class="stack" novalidate>
<input type="hidden" name="from" value="${v.from}">
${groupField({
  id: "to",
  label: "どの週に作りますか（いくつでも選べます）",
  errors: v.errors,
  content: html`<div>${v.weeks.map(checkField)}</div>`,
})}
<button type="submit" name="do" value="check" class="btn">確かめる</button>
</form>`
    : ""
}
${
  v.runs.length
    ? html`<h2>これまでの複製</h2>
<ul class="rows">${v.runs.map(({ href, label, text }) => html`<li class="with-actions"><a href="${href}">${label}</a><br>${text}</li>`)}</ul>`
    : ""
}
<p><a href="${v.back}">イベントの一覧に戻る</a></p>`;

// ---------- 作る回を確かめる ----------

/** 選べる時刻と、面。使えない面（isUsable が false）は、いまその回に付いているときだけ出す */
type Choices = { times: number[]; courts: { id: string; name: string; isUsable: boolean }[] };
/**
 * 時刻の選択肢を作る関数。何十回分も並ぶので、選んである時刻ごとに 1 回だけ組み立てて使い回す（1 回ごとに組み立てると、無料プランの CPU に
 * 収まらないため）
 */
function timePicker(times: number[]) {
  const made = new Map<number, Html>();
  const optionsOf = (chosen: number) => {
    const all = times.includes(chosen) ? times : [...times, chosen].sort((a, b) => a - b);
    return html`${all.map((at) => html`<option value="${at}"${at === chosen ? html` selected` : ""}>${clock(at)}</option>`)}`;
  };
  return (chosen: number) => {
    const options = made.get(chosen) ?? optionsOf(chosen);
    made.set(chosen, options);
    return options;
  };
}
type Picker = ReturnType<typeof timePicker>;

const hoursOf = ({ row: { kind, start, end } }: Checked) =>
  kind === "closure" && start === 0 && end === DAY_END ? "1 日" : `${clock(start)}〜${clock(end)}`;
const placeText = ({ where }: Checked) => (where ? `（${where}）` : "（コートなし）");
/** 回の日時・名前・コート */
const title = (v: Checked) =>
  html`<span>${fullDate(v.row.date)} <span class="keep">${hoursOf(v)}</span> <strong>${v.item?.name ?? "（無くなった予定）"}</strong>${placeText(v)}</span>`;

/** 時間とコートを直す欄。同じ名前の欄がいくつも並ぶので、どの回の欄かを、読み上げに付ける */
function fixFields({ row }: Checked, { courts }: Choices, timesOf: Picker) {
  const time = (id: string, label: string, chosen: number) =>
    html`<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${id}">${timesOf(chosen)}</select></div>`;
  const shown = courts.filter(({ id, isUsable }) => isUsable || row.courtIds.includes(id));
  return html`<details><summary>時間かコートを変える</summary>
<fieldset aria-labelledby="t-${row.n}">
<div class="pair">${time(FIELDS.start(row.n), "はじまり", row.start)}${time(FIELDS.end(row.n), "おわり", row.end)}</div>
<div>${shown.map(({ id, name, isUsable }) => checkField({ id: FIELDS.court(row.n, id), label: isUsable ? name : `${name}（隠しています）`, checked: row.courtIds.includes(id) }))}</div>
</fieldset></details>`;
}

/**
 * 作る回を確かめる。bad は入れられない回、weeks は作る回を週ごとに分けたもの。rest は、この分を作らずに残りの週に進むリンク（残りの週が
 * 無ければ null）、left は、残りを作らずに結果を見るリンク（まだ 1 つも作っていなければ null）
 */
export function checkBody(v: {
  action: string;
  notice: { text: string; kind: "error" | "info" } | null;
  errors: FieldError[];
  /** 数と、まだ作っていないことの文 */
  lines: string[];
  hidden: { from: string; run: string; rest: string; rows: string };
  choices: Choices;
  bad: Checked[];
  badText: string;
  goodText: string;
  weeks: { label: string; entries: Checked[] }[];
  bookings: Bookings;
  rest: string | null;
  left: string | null;
  back: string;
}): Html {
  const timesOf = timePicker(v.choices.times);
  // 直す欄が、どちらの一覧にあっても、そのすぐ下に出す
  const recheck = html`<button type="submit" name="do" value="check" class="btn btn-plain">直した内容で、もう一度確かめる</button>`;
  const badRow = (entry: Checked) => html`<li class="with-actions"><div id="t-${entry.row.n}">${title(entry)}</div>
<p class="field-error">${entry.problem?.message}</p>
<input type="hidden" name="${FIELDS.on(entry.row.n)}" value="">${entry.problem?.canFix ? fixFields(entry, v.choices, timesOf) : ""}</li>`;
  const goodRow = (entry: Checked) => {
    const id = FIELDS.on(entry.row.n);
    return html`<li class="with-actions"><label class="check" id="t-${entry.row.n}"><input type="checkbox" id="${id}" name="${id}" value="1"${entry.mark === "off" ? "" : html` checked`}>${title(entry)}</label>${entry.isEdited ? fixFields(entry, v.choices, timesOf) : ""}</li>`;
  };
  return html`
<h1>作る回を確かめる</h1>
${errorSummary(v.errors)}${v.notice ? alert(v.notice.text, v.notice.kind) : ""}
${v.lines.map((line) => html`<p>${line}</p>`)}
${v.left ? html`<p><a href="${v.left}">残りは作らずに、結果を見る</a></p>` : ""}
${bookingsNote(v.bookings)}
<form method="post" action="${v.action}" class="stack" novalidate>
${Object.entries(v.hidden).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}
${
  v.bad.length
    ? html`<section><h2>入れられない回（${v.badText}）</h2>
<p>そのままなら、作りません。</p>
<ul class="rows">${v.bad.map(badRow)}</ul>
${v.bad.some(({ problem }) => problem?.canFix) ? recheck : ""}
</section>`
    : ""
}
${
  v.weeks.length
    ? html`<section><h2>作る回（${v.goodText}）</h2>
<p>作らない回は、印を外してください。</p>
${v.weeks.map(({ label, entries }) => html`<h3>${label}</h3><ul class="rows">${entries.map(goodRow)}</ul>`)}
${v.weeks.some(({ entries }) => entries.some(({ isEdited }) => isEdited)) ? recheck : ""}
</section>
<button type="submit" name="do" value="create" class="btn">選んだ回を作る</button>`
    : ""
}
</form>
${v.rest ? html`<p><a class="btn btn-plain" href="${v.rest}">作らずに、残りの週に進む</a></p>` : ""}
<p><a href="${v.back}">週を選び直す</a></p>`;
}

// ---------- 結果 ----------

/** 複製した結果と、まとめての取り消し。cancel は、取り消すボタンの上の文（取り消せるものが無ければ null） */
export const runBody = (v: {
  heading: string;
  notice: string | null;
  lines: string[];
  links: Link[];
  cancel: { lines: string[]; action: string } | null;
}): Html => html`
<h1>${v.heading}</h1>
${alert(v.notice, "info")}
${v.lines.map((line) => html`<p>${line}</p>`)}
<div class="actions">${v.links.map(({ href, label }) => html`<a class="btn btn-small" href="${href}">${label}</a>`)}</div>
${
  v.cancel
    ? html`<section><h2>まとめて取り消す</h2>
${v.cancel.lines.map((line) => html`<p>${line}</p>`)}
${postButton(v.cancel.action, "この複製を取り消す", "btn btn-danger")}
</section>`
    : ""
}`;
