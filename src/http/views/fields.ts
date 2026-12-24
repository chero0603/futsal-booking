// 入力欄と、送ったときの誤りの一覧（GOV.UK Design System の形）。
// 欄ごとに ラベル・「必須」・ヒント・誤りの文・入力 の順に並べ、ヒントと誤りの文は aria-describedby で欄に結ぶ。
// 画面では /assets/form.js が欄を離れたときに同じ規則で整形して確かめる（src/domain/fields.ts、src/client/field-rules.client.js）
import { html } from "hono/html";
import { type ErrorHelp, type FieldError, FIELDS, type FieldSpec } from "../fields.ts";
import type { Html } from "./layout.ts";

const helpLink = (help: ErrorHelp) => html`${help.text}<a href="${help.href}">${help.label}</a>`;

/** 欄の決まりによって付ける入力の属性（自動入力・キーボードの種類・長さ・確認コードの見た目） */
const inputOptions = (spec: Pick<FieldSpec, "autocomplete" | "inputmode" | "maxlength" | "code">) =>
  html`${spec.autocomplete ? html` autocomplete="${spec.autocomplete}"` : ""}${spec.inputmode ? html` inputmode="${spec.inputmode}"` : ""}${spec.maxlength ? html` maxlength="${spec.maxlength}"` : ""}${spec.code ? html` class="code"` : ""}`;

type FieldProps = {
  id: string;
  label: string;
  hint?: string | undefined;
  required?: boolean;
  /** 送ったときの誤り。このうち、この欄のものを欄のそばに出す */
  errors?: FieldError[] | undefined;
};

/** 欄の枠。control は、読み上げのための属性（state）を付けて、入力を描く */
function fieldFrame(
  { id, label, hint, required = false, errors = [] }: FieldProps,
  control: (state: Html) => Html,
): Html {
  const found = errors.find((e) => e.field === id);
  const error = found?.message ?? null;
  const state = html`${required ? html` aria-required="true"` : ""} aria-describedby="${hint ? `${id}-hint ` : ""}${id}-error"${error ? html` aria-invalid="true"` : ""}`;
  return html`<div class="field${error ? " field-invalid" : ""}">
<label for="${id}">${label}${required ? html`<span class="req">必須</span>` : ""}</label>
${hint ? html`<p class="hint" id="${id}-hint">${hint}</p>` : ""}
<p class="field-error" id="${id}-error"${error ? "" : html` hidden`}>${error ?? ""}</p>
${control(state)}
${found?.help ? html`<p class="field-help">${helpLink(found.help)}</p>` : ""}
</div>`;
}

/** 決まりのある欄 1 つ（FIELDS）。画面でも、欄を離れたときに確かめる */
export function textField(spec: FieldSpec, value: string | undefined, errors: FieldError[] = []): Html {
  const { id, label, hint } = spec;
  return fieldFrame(
    { id, label, hint, required: !spec.optional, errors },
    (state) =>
      html`<input id="${id}" name="${id}" type="${spec.type ?? "text"}"${inputOptions(spec)} data-rule="${spec.rule}" data-label="${label}"${state} value="${value ?? ""}">`,
  );
}

/** 1 行の欄。unit は、欄の後ろに付ける単位（数字の欄）。type の date は、省いてよい日付（必ず入れるものは dateField） */
export const lineField = (
  v: FieldProps &
    Pick<FieldSpec, "autocomplete" | "inputmode" | "maxlength"> & {
      type?: FieldSpec["type"] | "date";
      value: string;
      unit?: string;
      placeholder?: string;
    },
): Html =>
  fieldFrame(v, (state) => {
    const input = html`<input id="${v.id}" name="${v.id}" type="${v.type ?? "text"}"${v.placeholder ? html` placeholder="${v.placeholder}"` : ""}${inputOptions(v)}${state} value="${v.value}">`;
    return v.unit ? html`<div class="with-unit">${input}<span>${v.unit}</span></div>` : input;
  });

/** 日付の欄。required と min・max は、入力の途中かどうかを、画面のスクリプトが見分けるのにも使う */
export const dateField = (v: FieldProps & { value: string; min: string; max: string }): Html =>
  fieldFrame(
    v,
    (state) =>
      html`<input id="${v.id}" name="${v.id}" type="date" required min="${v.min}" max="${v.max}"${state} value="${v.value}">`,
  );

/** 改行を含む文章の欄 */
export const areaField = (v: FieldProps & { value: string; maxlength: number }): Html =>
  fieldFrame(
    v,
    (state) =>
      html`<textarea id="${v.id}" name="${v.id}" rows="4" maxlength="${v.maxlength}"${state}>${v.value}</textarea>`,
  );

/** いくつかの欄の組。errors のうち、組（id）のものを上に出す */
export function groupField(v: FieldProps & { content: Html | Html[] }): Html {
  const error = v.errors?.find((e) => e.field === v.id)?.message;
  return html`<fieldset id="${v.id}"${error ? html` class="group-invalid" aria-describedby="${v.id}-error"` : ""}><legend>${v.label}${v.required ? html`<span class="req">必須</span>` : ""}</legend>
${v.hint ? html`<p class="hint">${v.hint}</p>` : ""}
${error ? html`<p class="field-error" id="${v.id}-error">${error}</p>` : ""}
${v.content}
</fieldset>`;
}

export type Choice = { value: string; label: string; disabled?: boolean };

/** 1 つを選ぶ欄 */
export const choiceField = (v: FieldProps & { value: string; choices: Choice[] }): Html =>
  fieldFrame(
    v,
    (state) =>
      html`<select id="${v.id}" name="${v.id}"${state}>${v.choices.map(
        (o) =>
          html`<option value="${o.value}"${o.value === v.value ? html` selected` : ""}${o.disabled ? html` disabled` : ""}>${o.label}</option>`,
      )}</select>`,
  );

/** 付けるか外すかの欄 */
export const checkField = (v: { id: string; label: string; checked: boolean }): Html =>
  html`<label class="check"><input type="checkbox" id="${v.id}" name="${v.id}" value="1"${v.checked ? html` checked` : ""}>${v.label}</label>`;

/**
 * 種類ごとの料金の欄（読むのは http/forms.ts の readPrices）。label は、種類の名前に続ける文、values は、欄の id から引く値。
 * missing は、金額を入れなかった種類がどうなるか
 */
export const priceFields = (v: {
  kinds: { id: string; name: string }[];
  label: string;
  missing: string;
  values: Record<string, string>;
  errors: FieldError[];
}): Html => {
  const amountField = (id: string, label: string) =>
    lineField({
      id,
      label,
      inputmode: "numeric",
      maxlength: 9,
      unit: "円",
      value: v.values[id] ?? "",
      errors: v.errors,
    });
  return html`${v.kinds.map(({ id, name }) =>
    groupField({
      id: `price-${id}`,
      label: `${name}${v.label}`,
      content: html`<div class="pair">${amountField(`price-${id}-visitor`, "ビジター")}${amountField(`price-${id}-member`, "メンバー")}</div>`,
    }),
  )}
<p class="hint">メンバーの欄が空なら、ビジターと同じ金額にします。どちらも入れなかった種類は、${v.missing}</p>`;
};

/** 当サービスの確認コードを通したアドレスは送信欄にしない */
export const verifiedEmailField = (email: string) =>
  html`<dl class="field verified-email"><dt>メールアドレス<span class="tag">確認済み</span></dt><dd>${email}</dd></dl>`;

/** 送ったときの誤りの一覧。ページの上に出し、欄に結び付く誤りは、その欄へのリンクにする（/assets/form.js がフォーカスを移す） */
export function errorSummary(errors: FieldError[]): Html | string {
  if (!errors.length) return "";
  return html`<div class="error-summary" role="alert" tabindex="-1" data-error-summary>
<p class="error-summary-title">入力内容を確かめてください</p>
<ul>${errors.map((e) =>
    e.field
      ? html`<li><a href="#${e.field}">${e.message}</a></li>`
      : html`<li>${e.message}${e.help ? html` ${helpLink(e.help)}` : ""}</li>`,
  )}</ul>
</div>`;
}

export type NameValues = { familyName?: string; givenName?: string };
export type KanaValues = { familyNameKana?: string; givenNameKana?: string };

/** 姓・名を横に並べる */
export const nameFields = (v: NameValues, errors: FieldError[] = []) => html`<div class="pair">
${textField(FIELDS.familyName, v.familyName, errors)}
${textField(FIELDS.givenName, v.givenName, errors)}
</div>`;

/** セイ・メイを横に並べる（ひらがなで入力してもカタカナに直す。src/domain/kana.ts） */
export const kanaFields = (v: KanaValues, errors: FieldError[] = []) => html`<div class="pair">
${textField(FIELDS.familyNameKana, v.familyNameKana, errors)}
${textField(FIELDS.givenNameKana, v.givenNameKana, errors)}
</div>`;
