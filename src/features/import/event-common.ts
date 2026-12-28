// イベントの表に無いことを、どのイベントにも同じに決める画面の欄と、その確かめ方（docs/booking-staff.md「取り込み」）。欄と決まりは、イベントを
// 作る画面と同じもの（src/http/views/event-fields.ts・src/http/event-form.ts）を使う。決めたもののうち、名前・説明・定員・最少の開催人数・
// 締め切りは、行の値に入れて、行ごとに直せるようにする（events.ts の rowsOf）。ほかは、確認と結果の画面の、隠した欄で持ち回る（kept）
import { html } from "hono/html";
import type { CourtRate } from "../../domain/court-rate.ts";
import { countError, type EventContent } from "../../domain/event.ts";
import { MARK_IDS } from "../../domain/event-signs.ts";
import { EVENT_CHOICES, readContent, readType } from "../../http/event-form.ts";
import { errorOn, type FieldError, pageError } from "../../http/fields.ts";
import { isGone, readPrices } from "../../http/forms.ts";
import { shownKinds } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import {
  aboutField,
  capacityField,
  deadlineField,
  minimumField,
  nameField,
  showField,
  signFields,
} from "../../http/views/event-fields.ts";
import { checkField, groupField, priceFields } from "../../http/views/fields.ts";
import type { Html } from "../../http/views/layout.ts";
import type { Common, Sent } from "./sheet.ts";

/** 表の列が無いときに、代わりにまとめて決める欄。画面に出す順 */
export const COMMON_OF = { title: "name", note: "about", max: "capacity", min: "minimum" } as const;

/** 料金の決め方。表に料金の列があれば（isByTable）、行に書いてある料金で申し込める種類（pays）、無ければ、どの行にも使う料金（prices） */
export type Payment = {
  isByTable: boolean;
  pays: ReturnType<typeof shownKinds>;
  prices: CourtRate["prices"];
};
export function readPayment(o: OpenedFacility, sent: Sent): Payment & { errors: FieldError[] } {
  const kinds = shownKinds(o);
  const isByTable = Boolean(sent["fee"]);
  const nothing = { isByTable, pays: [], prices: {} };
  const [prefix, ends] = isByTable ? ["pays-", [""]] : ["price-", ["-visitor", "-member"]];
  const own = kinds.flatMap(({ id }) => ends.map((end) => `${prefix}${id}${end}`));
  if (isGone(sent, prefix, own))
    return {
      ...nothing,
      errors: pageError("料金を入れた種類に、使えなくなったものがあります。確かめてください。"),
    };
  if (!isByTable) return { ...nothing, ...readPrices(kinds, sent) };
  const pays = kinds.filter(({ id }) => sent[`pays-${id}`]);
  return {
    ...nothing,
    pays,
    errors: errorOn("pays", pays.length ? null : "表の料金で申し込める人を、1 つ以上選んでください。"),
  };
}

/** 表の料金で申し込める人。料金の種類が 1 つだけなら、聞かずに決める */
function paysField({ values, errors, kinds }: Parameters<typeof priceFields>[0]): Html {
  const [first, ...others] = kinds;
  if (first && !others.length) return html`<input type="hidden" name="pays-${first.id}" value="1">`;
  return groupField({
    id: "pays",
    label: "表の料金で申し込める人",
    required: true,
    hint: "印を付けた種類の人が、表に書いてある料金で申し込めます。付けない種類の人は、申し込めません。料金は、後から変えられません。",
    errors,
    content: kinds.map(({ id, name }) =>
      checkField({ id: `pays-${id}`, label: name, checked: Boolean(values[`pays-${id}`]) }),
    ),
  });
}

/** 欄。表に列のあるものは聞かない。はじめの値は、イベントを作る画面と同じ */
function fields(o: OpenedFacility, sent: Sent, errors: FieldError[]): Html {
  const usual = { level: "", closeHours: "1", showName: o.facility.showEvent ? "1" : "" };
  const v = { values: errors.length ? sent : usual, errors, ...EVENT_CHOICES };
  const prices = { ...v, kinds: shownKinds(o), label: "の料金", missing: "申し込めません。" };
  return html`
${sent["title"] ? "" : nameField(v)}
${signFields(v)}
${sent["note"] ? "" : aboutField(v)}
${sent["max"] ? "" : capacityField(v)}
${sent["min"] ? "" : minimumField(v)}
${deadlineField({ ...v, hint: sent["deadline"] ? "表に書いていないイベントに使います。" : undefined })}
${showField(v)}
${
  sent["fee"]
    ? paysField(prices)
    : html`<section><h2>料金</h2><div class="stack">
<p class="hint">1 人の料金です。大会は、1 チームの料金です。後から変えられません。</p>
${priceFields(prices)}
</div></section>`
}`;
}

/** 名前を合わせる画面で選んだ、イベントの種類の 1 つめ */
function typeIn(sent: Sent) {
  const [, id = ""] = Object.entries(sent).find(([name, value]) => name.startsWith("type-") && value) ?? [];
  const type = readType(id);
  return "value" in type ? type.value : null;
}
/** まとめて決めた内容の誤り。表に列のあるものは、行ごとに見る（events.ts） */
function contentErrors(sent: Sent): FieldError[] {
  const { content, errors } = readContent(sent);
  const inTable = Object.entries(COMMON_OF).flatMap(([column, id]) => (sent[column] ? [id] : []));
  const own = errors.filter(({ field }) => !inTable.some((id) => id === field));
  const type = typeIn(sent);
  const isCounted = !own.length && type && !sent["max"] && !sent["min"];
  const count = isCounted ? countError(type, content, 0) : null;
  return count ? [count] : own;
}

export const COMMON: Common = {
  fields,
  errors: (o, sent) => [
    // 確認の画面からは、行に入れたものの代わりに、持ち回っている欄だけを見る
    ...(sent["rows"] === undefined
      ? contentErrors(sent)
      : readContent(sent).errors.filter(({ field }) => field === "level")),
    ...readPayment(o, sent).errors,
  ],
  gone: "料金を入れた種類に、使えなくなったものがあります。「はじめからやり直す」を押して、決め直してください。",
};

const KEPT = ["fee", "level", ...MARK_IDS, "showName"];
/** まとめて決めたもののうち、行に入れないもの。確認と結果の画面で持ち回る。fee（料金の列があるか）は、書き出す CSV の見出しにも要る */
export const kept = (sent: Sent): Html => html`
${Object.entries(sent)
  .filter(([name]) => KEPT.includes(name) || /^(?:price|pays)-/.test(name))
  .map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}
<input type="hidden" form="left" name="fee" value="${sent["fee"] ?? ""}">`;
/** どのイベントにも付ける、レベルと印と、表に出すか */
export const signsIn = (sent: Sent): Pick<EventContent, "showName" | "level" | (typeof MARK_IDS)[number]> => {
  const { level, alone, ball, bib, shoes, showName } = readContent(sent).content;
  return { level, alone, ball, bib, shoes, showName };
};
