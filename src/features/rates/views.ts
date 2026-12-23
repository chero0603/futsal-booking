// 料金の種類と、コートの料金の画面（HTML）
import { html } from "hono/html";
import type { FieldError } from "../../http/fields.ts";
import { checkField, type Choice, choiceField, errorSummary, groupField, lineField } from "../../http/views/fields.ts";
import { type Html, postButton } from "../../http/views/layout.ts";

/** 送られたままの値か、保存してある値（欄の id から引く） */
type Values = Record<string, string>;

const kindField = (id: string, label: string, values: Values, errors: FieldError[], hideable: boolean) =>
  groupField({
    id: `kind-${id}`,
    label,
    errors,
    content: [
      lineField({
        id: `kind-${id}-name`,
        label: "名前",
        hint: "10文字まで。例：学生",
        maxlength: 10,
        value: values[`kind-${id}-name`] ?? "",
        errors,
      }),
      lineField({
        id: `kind-${id}-note`,
        label: "注意書き",
        hint: "60文字まで。料金表と、予約するときに出ます。例：受付で学生証をお見せください",
        maxlength: 60,
        value: values[`kind-${id}-note`] ?? "",
        errors,
      }),
      hideable
        ? checkField({
            id: `kind-${id}-hidden`,
            label: "隠す（お客さんが選べないようにする）",
            checked: values[`kind-${id}-hidden`] === "1",
          })
        : html``,
    ],
  });

/** seen は、画面を開いたときの一覧（保存するときに一緒に送る）。max は、足せる種類の数 */
export const kindsContent = (v: {
  base: string;
  seen: string;
  values: Values;
  errors: FieldError[];
  kinds: { id: string; name: string }[];
  max: number;
}): Html => html`
${errorSummary(v.errors)}
<h2>料金の種類</h2>
<p>「一般」「学生」のように、使う人によって料金を分けるときに足します。${v.max} つまで足せます。種類は消せません。使わなくなったら、隠してください。</p>
<form method="post" action="${v.base}/kinds" class="stack" novalidate>
<input id="seen" type="hidden" name="seen" value="${v.seen}">
${v.kinds.map((kind) => kindField(kind.id, kind.name, v.values, v.errors, true))}
${v.kinds.length < v.max ? kindField("new", "種類を足す", v.values, v.errors, false) : ""}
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

type RatesProps = {
  base: string;
  /** このコートの料金の画面 */
  path: string;
  court: string;
  values: Values;
  errors: FieldError[];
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
          html`<li><div><strong>${rate.days} ${rate.hours}</strong>${rate.prices.map(
            (price) => html`<p class="hint">${price.kind}：ビジター ${price.visitor}、メンバー ${price.member}</p>`,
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
${choiceField({ id: "start", label: "はじまり", value: v.values["start"] ?? "", choices: v.starts, errors: v.errors })}
${choiceField({ id: "end", label: "おわり", value: v.values["end"] ?? "", choices: v.ends, errors: v.errors })}
</div>
${v.kinds.map((kind) =>
  groupField({
    id: `price-${kind.id}`,
    label: `${kind.name}の 1 時間の料金`,
    content: html`<div class="pair">${priceField(v, kind.id, "visitor", "ビジター")}${priceField(v, kind.id, "member", "メンバー")}</div>`,
  }),
)}
<p class="hint">メンバーの欄が空なら、ビジターと同じ金額にします。どちらも入れなかった種類は、この時間には選べません。</p>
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

const priceField = (v: RatesProps, kind: string, who: "visitor" | "member", label: string) => {
  const id = `price-${kind}-${who}`;
  return lineField({
    id,
    label,
    inputmode: "numeric",
    maxlength: 9,
    unit: "円",
    value: v.values[id] ?? "",
    errors: v.errors,
  });
};
