// イベントの内容の欄（HTML）。作る・直す画面と、表からの取り込みの「どのイベントにも使うこと」の画面で、同じものを使う。欄の値の決まりは
// src/http/event-form.ts
import { html } from "hono/html";
import {
  areaField,
  checkField,
  type Choice,
  choiceField,
  type Filled,
  groupField,
  lineField,
  valueOf,
} from "./fields.ts";
import { type Sign, signIcon } from "./signs.ts";

/** 名前と説明の長さの上限 */
export const MAX_NAME = 30;
export const MAX_ABOUT = 1000;
/** 定員の上限（桁の打ち間違いを止める） */
export const MAX_COUNT = 999;

/** 選べるもの（event-form.ts の EVENT_CHOICES） */
export type ContentChoices = { levels: (Sign & { value: string })[]; marks: Sign[]; deadlines: Choice[] };

export const nameField = (v: Filled) =>
  lineField({ ...valueOf(v, "name"), label: "名前", required: true, maxlength: MAX_NAME });
export const aboutField = (v: Filled) =>
  areaField({
    ...valueOf(v, "about"),
    label: "説明",
    hint: "対象や持ち物など。お客さんに見えます。",
    maxlength: MAX_ABOUT,
  });

/** レベルか印の札 1 つ。押して選ぶ */
const signPick = (
  type: "radio" | "checkbox",
  v: { id: string; name: string; value: string; checked: boolean; sign: Sign },
) =>
  html`<label><input type="${type}" id="${v.id}" name="${v.name}" value="${v.value}"${v.checked ? html` checked` : ""}>${signIcon(v.sign.id)}${v.sign.label}</label>`;
/** レベル（1 つ）と、印（いくつでも） */
export const signFields = ({ values, errors, levels, marks }: Filled & ContentChoices) => html`
${groupField({
  id: "level",
  label: "レベル",
  errors,
  content: html`<div class="sign-picks">${levels.map((sign) =>
    signPick("radio", {
      id: `level-${sign.id}`,
      name: "level",
      value: sign.value,
      checked: values["level"] === sign.value,
      sign,
    }),
  )}</div>`,
})}
${groupField({
  id: "marks",
  label: "印",
  hint: "あてはまるものを、いくつでも選べます。お客さんの一覧に、アイコンと一緒に出ます。",
  content: html`<div class="sign-picks">${marks.map((sign) =>
    signPick("checkbox", { id: sign.id, name: sign.id, value: "1", checked: Boolean(values[sign.id]), sign }),
  )}</div>`,
})}`;

/** 人数かチームの数を入れる欄 */
const COUNT = { inputmode: "numeric", maxlength: String(MAX_COUNT).length } as const;
export const capacityField = (v: Filled) =>
  lineField({ ...valueOf(v, "capacity"), ...COUNT, label: "定員", hint: "大会は、チームの数です。", required: true });
export const minimumField = (v: Filled) =>
  lineField({
    ...valueOf(v, "minimum"),
    ...COUNT,
    label: "最少の開催人数",
    hint: "この人数に届くと「開催決定」と出し、後で減っても変えません。足りない回は、開始の 3 日前から「今日」の画面で知らせます（中止するかは、スタッフが決めます）。空なら、はじめから「開催決定」と出します。",
  });
export const deadlineField = (v: Filled & Pick<ContentChoices, "deadlines"> & { hint?: string | undefined }) =>
  choiceField({ ...valueOf(v, "closeHours"), label: "申し込みの締め切り", hint: v.hint, choices: v.deadlines });
export const showField = ({ values }: Filled) => html`
${checkField({ id: "showName", label: "スケジュール表とイベントの一覧に出す", checked: Boolean(values["showName"]) })}
<p class="hint">外すと、表では「予約済み」になり、一覧にも出ません。リンクを知っている人だけが開けます。</p>`;
