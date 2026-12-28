// 料金の種類と、コートの料金の画面（HTML）
import { html } from "hono/html";
import {
  checkField,
  type Choice,
  choiceField,
  errorSummary,
  type Filled,
  groupField,
  lineField,
  priceFields,
  valueOf,
} from "../../http/views/fields.ts";
import { type Html, postButton } from "../../http/views/layout.ts";

/** 種類の名前と注意書きの長さの上限 */
export const MAX_NAME = 10;
export const MAX_NOTE = 60;

const kindField = (v: Filled, id: string, label: string, hideable: boolean) =>
  groupField({
    id: `kind-${id}`,
    label,
    errors: v.errors,
    content: [
      lineField({
        ...valueOf(v, `kind-${id}-name`),
        label: "名前",
        hint: `${MAX_NAME}文字まで。例：学生`,
      }),
      lineField({
        ...valueOf(v, `kind-${id}-note`),
        label: "注意書き",
        hint: `${MAX_NOTE}文字まで。料金表と、予約するときに出ます。例：受付で学生証をお見せください`,
      }),
      hideable
        ? checkField({
            id: `kind-${id}-hidden`,
            label: "隠す（お客さんが選べないようにする）",
            checked: v.values[`kind-${id}-hidden`] === "1",
          })
        : html``,
    ],
  });

/** seen は、画面を開いたときの一覧（保存するときに一緒に送る）。max は、足せる種類の数 */
export const kindsContent = (
  v: Filled & { base: string; seen: string; kinds: { id: string; name: string }[]; max: number },
): Html => html`
${errorSummary(v.errors)}
<h2>料金の種類</h2>
<p>「一般」「学生」のように、使う人によって料金を分けるときに足します。${v.max} つまで足せます。種類は消せません。使わなくなったら、隠してください。</p>
<form method="post" action="${v.base}/kinds" class="stack" novalidate>
<input id="seen" type="hidden" name="seen" value="${v.seen}">
${v.kinds.map((kind) => kindField(v, kind.id, kind.name, true))}
${v.kinds.length < v.max ? kindField(v, "new", "種類を足す", false) : ""}
<button type="submit" class="btn">保存する</button>
<a class="btn btn-plain" href="${v.base}/courts">コートの一覧に戻る</a>
</form>`;

/** 登録してある料金 1 つ。文は src/domain/court-rate.ts の rateLine */
type RateRow = {
  id: string;
  days: string;
  hours: string;
  prices: { kind: string; visitor: string; member: string }[];
};

type RatesProps = Filled & {
  base: string;
  /** このコートの料金の画面 */
  path: string;
  court: string;
  rates: RateRow[];
  /** 料金の無い曜日（例: 月・火）。無ければ空 */
  closed: string;
  closedOnHolidays: boolean;
  days: Choice[];
  starts: Choice[];
  ends: Choice[];
  kinds: { id: string; name: string }[];
  /** 料金を写せる、ほかのコート */
  sources: Choice[];
};

export const ratesContent = (v: RatesProps): Html => html`
${errorSummary(v.errors)}
<section><h2>${v.court}の料金</h2>${
  v.rates.length
    ? html`<ul class="rows">${v.rates.map(
        (rate) =>
          html`<li><div><strong>${rate.days} <span class="keep">${rate.hours}</span></strong>${rate.prices.map(
            (price) =>
              html`<p class="hint">${price.kind}：ビジター <span class="keep">${price.visitor}</span>、メンバー <span class="keep">${price.member}</span></p>`,
          )}</div>${postButton(`${v.path}/${rate.id}/delete`, "消す", "btn btn-small")}</li>`,
      )}</ul>`
    : html`<p>まだ料金がありません。料金を入れるまで、このコートは借りられません。</p>`
}
${v.rates.length && v.closed ? html`<p>${v.closed}は、料金が無いので定休日になります。</p>` : ""}
${v.closedOnHolidays ? html`<p>「祝」の料金が無いので、祝日は休みになります。</p>` : ""}
<p class="hint">料金のある時間が、このコートの営業時間になります。</p></section>
<section><h2>料金を足す</h2>
<form method="post" action="${v.path}" class="stack" novalidate>
${groupField({
  id: "days",
  label: "曜日",
  required: true,
  hint: "祝日は、曜日によらず「祝」の料金だけを使います。",
  errors: v.errors,
  content: html`<div class="choices">${v.days.map((day) =>
    checkField({ id: `day-${day.value}`, label: day.label, checked: v.values[`day-${day.value}`] === "1" }),
  )}</div>`,
})}
<div class="pair">
${choiceField({ ...valueOf(v, "start"), label: "はじまり", choices: v.starts })}
${choiceField({ ...valueOf(v, "end"), label: "おわり", choices: v.ends })}
</div>
${priceFields({ ...v, label: "の 1 時間の料金", missing: "この時間には選べません。" })}
<button type="submit" class="btn">料金を足す</button>
</form></section>
${
  v.sources.length
    ? html`<section><h2>ほかのコートの料金を写す</h2>
<form method="post" action="${v.path}/copy" class="stack">
${choiceField({
  id: "from",
  label: "写すもとのコート",
  hint: v.rates.length ? "いまの料金は消えて、選んだコートの料金に入れ替わります。" : undefined,
  value: "",
  choices: v.sources,
})}
<button type="submit" class="btn btn-line">料金を写す</button>
</form></section>`
    : ""
}
<a class="btn btn-plain" href="${v.base}/courts">コートの一覧に戻る</a>`;
