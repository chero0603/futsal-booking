// 入力欄と、送ったときの誤りの一覧（GOV.UK Design System の形）。
// 欄ごとに ラベル・「必須」・ヒント・誤りの文・入力 の順に並べ、ヒントと誤りの文は aria-describedby で欄に結ぶ。
// 画面では /assets/form.js が欄を離れたときに同じ規則で整形して確かめる（src/domain/fields.ts、src/client/field-rules.client.js）
import { html } from "hono/html";
import { type ErrorHelp, type FieldError, type FieldSpec, PRICE } from "../fields.ts";
import type { Html } from "./layout.ts";

const helpLink = (help: ErrorHelp) => html`${help.text}<a href="${help.href}">${help.label}</a>`;

type FieldProps = {
  id: string;
  label: string;
  hint?: string | undefined;
  required?: boolean;
  /** 送ったときの誤り。このうち、この欄のものを欄のそばに出す */
  errors?: FieldError[] | undefined;
};

/** 欄の値（欄の id から引く。送られたままの値か、保存してある値）と、送ったときの誤り */
export type Filled = { values: Record<string, string>; errors: FieldError[] };
/** 欄 1 つの、id と値と誤り */
export const valueOf = ({ values, errors }: Filled, id: string) => ({ id, value: values[id] ?? "", errors });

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

/**
 * 1 行の欄。unit は、欄の後ろに付ける単位（数字の欄）。type の date は、省いてよい日付（必ず入れるものは dateField）。
 * maxlength は、数字や決まった形の値と、サーバーも同じ数え方をする姓名・カナの欄にだけ付ける。文の欄に付けると、ブラウザが絵文字を
 * 2 文字と数えて途中で止め、長い文の貼り付けを黙って切る。文の長さは、送ったときに確かめて知らせる（http/forms.ts）
 * rule があれば、画面でも、欄を離れたときに確かめる
 */
export const lineField = (
  v: FieldProps &
    Partial<Pick<FieldSpec, "autocomplete" | "inputmode" | "maxlength" | "code" | "rule">> & {
      type?: FieldSpec["type"] | "date";
      value: string;
      unit?: string;
      placeholder?: string;
    },
): Html =>
  fieldFrame(v, (state) => {
    const options = [
      v.placeholder && html` placeholder="${v.placeholder}"`,
      v.autocomplete && html` autocomplete="${v.autocomplete}"`,
      v.inputmode && html` inputmode="${v.inputmode}"`,
      v.maxlength && html` maxlength="${v.maxlength}"`,
      v.code && html` class="code"`,
      v.rule && html` data-rule="${v.rule}" data-label="${v.label}"`,
    ];
    const input = html`<input id="${v.id}" name="${v.id}" type="${v.type ?? "text"}"${options}${state} value="${v.value}">`;
    return v.unit ? html`<div class="with-unit">${input}<span>${v.unit}</span></div>` : input;
  });

/** 決まりのある欄 1 つ（FIELDS） */
export const textField = (spec: FieldSpec, value = "", errors: FieldError[] = []) =>
  lineField({ ...spec, required: !spec.optional, value, errors });

/** 日付の欄。required と min・max は、入力の途中かどうかを、画面のスクリプトが見分けるのにも使う */
export const dateField = (v: FieldProps & { value: string; min: string; max: string }): Html =>
  fieldFrame(
    v,
    (state) =>
      html`<input id="${v.id}" name="${v.id}" type="date" required min="${v.min}" max="${v.max}"${state} value="${v.value}">`,
  );

/** 改行を含む文章の欄 */
export const areaField = (v: FieldProps & { value: string }): Html =>
  fieldFrame(v, (state) => html`<textarea id="${v.id}" name="${v.id}" rows="4"${state}>${v.value}</textarea>`);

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
export const checkField = (v: { id: string; label: Html | string; checked: boolean }): Html =>
  html`<label class="check"><input type="checkbox" id="${v.id}" name="${v.id}" value="1"${v.checked ? html` checked` : ""}>${v.label}</label>`;

/**
 * 種類ごとの料金の欄（読むのは http/forms.ts の readPrices）。label は、種類の名前に続ける文、missing は、金額を入れなかった
 * 種類がどうなるか
 */
export const priceFields = (
  v: Filled & { kinds: { id: string; name: string }[]; label: string; missing: string },
): Html => {
  const amountField = (id: string, label: string) => lineField({ ...valueOf(v, id), ...PRICE, label });
  return html`${v.kinds.map(({ id, name }) =>
    groupField({
      id: `price-${id}`,
      label: `${name}${v.label}`,
      content: html`<div class="pair">${amountField(`price-${id}-visitor`, "ビジター")}${amountField(`price-${id}-member`, "メンバー")}</div>`,
    }),
  )}
<p class="hint">メンバーの欄が空なら、ビジターと同じ金額にします。どちらも入れなかった種類は、${v.missing}</p>`;
};

/** さがす欄（q）と、そのボタン */
export const searchField = (v: {
  label: string;
  value: string;
  maxlength: number;
}) => html`<label for="q">${v.label}</label>
<div><input type="text" id="q" name="q" value="${v.value}" maxlength="${v.maxlength}" enterkeyhint="search" autocomplete="off">
<button type="submit" class="btn">さがす</button></div>`;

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
