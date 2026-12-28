// 「数字」の画面（HTML）。数と文は routes.ts が決める
import { html } from "hono/html";
import { dateField, errorSummary, type Filled, valueOf } from "../../http/views/fields.ts";
import type { Html } from "../../http/views/layout.ts";
import { pickItem, type PickOption } from "../../http/views/picks.ts";

/** 数え方の説明（決まりは docs/booking-staff.md「数字」） */
const HOW = {
  usage:
    "予約とイベントで使った時間を、営業時間から休業の時間を引いた時間で割ります。コート 1 面ずつ数えます。来なかった予約の時間も、使った時間に入ります。",
  filled: "イベントに申し込んだ人数を、定員で割ります。中止した回は除きます。大会は、チームの数で数えます。",
  newcomers:
    "この施設で、はじめて受付済みになった人の数です。まとめて取り込んだお客さんと、取り込んだ予約のある人は、数えません。",
  noShow:
    "「来なかった」を付けた件数を、「受付」と「来なかった」を付けた件数の合計で割ります。イベントの申し込みも、1 件と数えます。どちらも付けていないものは、数えません。",
  sales:
    "予約とイベントの申し込みの料金の合計です。取り消した分と来なかった分は、料金の代わりに、決めたキャンセル料を足します。実際に受け取った金額ではありません。",
};

/** link は、押すと開く内訳（開けないなら null） */
type Card = {
  id: keyof typeof HOW;
  label: string;
  value: string;
  note: string;
  link: { href: string; label: string } | null;
};
const figure = ({ value, note }: Pick<Card, "value" | "note">) => html`<p class="big">${value}</p>
<p class="hint">${note}</p>`;
const card = ({ id, label, link, ...v }: Card) => html`<section>
<h2 id="${id}">${label}</h2>
${link ? html`<a href="${link.href}">${figure(v)}<span>${link.label}</span></a>` : figure(v)}
<details><summary aria-describedby="${id}">数え方を見る</summary><p>${HOW[id]}</p></details>
</section>`;

/** 曜日と時間の表。営業していないマスは null。step は、濃さの段（1〜5） */
type Grid = { days: string[]; rows: { hour: number; cells: ({ percent: number; step: number } | null)[] }[] };
/** 色の濃さだけにせず、マスに数字を書く */
const heatTable = ({ days, rows }: Grid) => html`
<p class="hint">数字が大きく、色が濃いほど、混んでいます。「–」は、営業していない時間です。</p>
<table class="heat" aria-labelledby="heat">
<thead><tr><th scope="col">時刻</th>${days.map((day) => html`<th scope="col">${day}</th>`)}</tr></thead>
<tbody>${rows.map(
  ({ hour, cells }) =>
    html`<tr><th scope="row">${hour}時</th>${cells.map((cell) =>
      cell ? html`<td class="rate-${cell.step}">${cell.percent}</td>` : html`<td>–</td>`,
    )}</tr>`,
)}</tbody>
</table>`;

const daysForm = (v: Filled & { base: string; min: string; max: string }) => html`${errorSummary(v.errors)}
<form method="get" action="${v.base}" class="stack" novalidate>
<input type="hidden" name="period" value="days">
<div class="span-of">
${dateField({ ...valueOf(v, "from"), label: "はじめの日", min: v.min, max: v.max })}
${dateField({ ...valueOf(v, "to"), label: "終わりの日", min: v.min, max: v.max })}
</div>
<button type="submit" class="btn">この期間を見る</button>
</form>`;

/**
 * days は、日付を選ぶときの欄（ほかの期間なら null）。shown は、期間の数字（日付に誤りがあれば null）。mail は、週のまとめを受け取るかを選ぶ
 * 画面（選べない人なら null）
 */
export const statsBody = (v: {
  base: string;
  picks: PickOption[];
  days: (Filled & { min: string; max: string }) | null;
  shown: {
    /** 数えている日と、比べている日の文。1 日も終わっていなければ null */
    lead: { now: string; before: string } | null;
    advice: { text: string; label: string; href: string };
    cards: Card[];
    grid: Grid | null;
    /** 表を出せないわけ */
    noGrid: string;
  } | null;
  mail: string | null;
}): Html => html`
<h1>数字</h1>
<nav aria-label="期間"><ul class="picks">${v.picks.map(pickItem)}</ul></nav>
${v.days ? daysForm({ ...v.days, base: v.base }) : ""}
${
  v.shown
    ? html`${v.shown.lead ? html`<p>${v.shown.lead.now}<br>${v.shown.lead.before}</p>` : ""}
<section class="advice"><h2>いちばん見てほしいこと</h2>
<p>${v.shown.advice.text}</p>
<a class="btn" href="${v.shown.advice.href}">${v.shown.advice.label}</a></section>
<div class="figures">${v.shown.cards.map(card)}</div>
<section><h2 id="heat">曜日と時間ごとの稼働率（%）</h2>
${v.shown.grid ? heatTable(v.shown.grid) : html`<p>${v.shown.noGrid}</p>`}</section>`
    : ""
}
${
  v.mail
    ? html`<section class="digest"><h2>週のまとめのメール</h2>
<p>月曜の朝に、先週の数字と、いちばん見てほしいことを、メールで受け取れます。</p>
<a class="btn btn-plain" href="${v.mail}">受け取るかを選ぶ</a></section>`
    : ""
}`;
