// 施設の設定の画面（HTML）
import { html } from "hono/html";
import type { FieldError } from "../../http/fields.ts";
import { areaField, checkField, type Choice, choiceField, errorSummary, lineField } from "../../http/views/fields.ts";
import { alert, type Html, postButton } from "../../http/views/layout.ts";

/** 送られたままの値か、保存してある値（欄の id から引く） */
type Values = Record<string, string>;
type FormProps = { base: string; values: Values; errors: FieldError[] };

const TABS = [
  { path: "", label: "施設の案内" },
  { path: "/booking", label: "予約の受け方" },
  { path: "/courts", label: "コート" },
  { path: "/cancel-fees", label: "キャンセル料" },
] as const;
export type TabPath = (typeof TABS)[number]["path"];

/** 設定の画面の外枠: タブ、知らせ、公開の状態。base は設定の画面のパス */
export const settingsBody = (v: {
  base: string;
  tab: TabPath;
  notice: string | null;
  failed: boolean;
  /** 公開しているページのアドレス。公開していなければ null */
  publicUrl: string | null;
  /** 公開する前に入れるもの */
  missing: { path: TabPath; label: string }[];
  content: Html;
}): Html => html`
<h1>設定</h1>
<nav class="tabs" aria-label="設定の種類">${TABS.map(
  (t) => html`<a href="${v.base}${t.path}"${t.path === v.tab ? html` aria-current="page"` : ""}>${t.label}</a>`,
)}</nav>
${alert(v.notice, v.failed ? "error" : "info")}
<section>${publishing(v)}</section>
${v.content}`;

const publishing = (v: Pick<Parameters<typeof settingsBody>[0], "base" | "publicUrl" | "missing">) =>
  v.publicUrl
    ? html`<h2>公開しています</h2>
<p><a href="${v.publicUrl}">${v.publicUrl}</a></p>
${postButton(`${v.base}/unpublish`, "公開をやめる", "btn btn-small")}`
    : html`<h2>まだ公開していません</h2>
${
  v.missing.length
    ? html`<p>公開する前に、次のものを入れてください。</p>
<ul>${v.missing.map((m) => html`<li><a href="${v.base}${m.path}">${m.label}</a></li>`)}</ul>`
    : html`<p>公開すると、お客さんが施設のページを開けるようになります。</p>
${postButton(`${v.base}/publish`, "公開する")}`
}`;

const SAVE = html`<button type="submit" class="btn">保存する</button>`;

export const guideContent = ({ base, values, errors, prefix }: FormProps & { prefix: string }): Html => html`
${errorSummary(errors)}
<form method="post" action="${base}" class="stack" novalidate>
${lineField({
  id: "slug",
  label: "公開ページのアドレス",
  required: true,
  hint: `${prefix} のあとに続く名前です。英小文字・数字・ハイフンで、3〜30文字。例：minato-futsal。あとで変えると、前のアドレスでは開けなくなります。`,
  maxlength: 30,
  value: values["slug"] ?? "",
  errors,
})}
${areaField({ id: "about", label: "紹介文", maxlength: 500, value: values["about"] ?? "", errors })}
${lineField({
  id: "address",
  label: "住所",
  required: true,
  hint: "例：東京都みなと区港町1-2-3",
  maxlength: 100,
  value: values["address"] ?? "",
  errors,
})}
${lineField({
  id: "access",
  label: "最寄り駅からの行き方",
  hint: "例：港町駅の東口から歩いて6分",
  maxlength: 100,
  value: values["access"] ?? "",
  errors,
})}
${lineField({
  id: "phone",
  label: "電話番号",
  required: true,
  hint: "公開ページに、入れたままの形で出ます。例：03-0000-0000",
  type: "tel",
  inputmode: "tel",
  maxlength: 20,
  value: values["phone"] ?? "",
  errors,
})}
${SAVE}
</form>`;

export const rulesContent = ({
  base,
  values,
  errors,
  steps,
  minLengths,
  maxLengths,
  maxOpenDays,
  maxCloseHours,
}: FormProps & {
  steps: Choice[];
  minLengths: Choice[];
  maxLengths: Choice[];
  maxOpenDays: number;
  maxCloseHours: number;
}): Html => html`
${errorSummary(errors)}
<form method="post" action="${base}/booking" class="stack" novalidate>
${choiceField({
  id: "step",
  label: "始まる時刻と長さの刻み",
  hint: "細かくするほど選びやすくなりますが、15分や30分の半端な空きが残ることがあります。",
  value: values["step"] ?? "",
  choices: steps,
  errors,
})}
${choiceField({
  id: "minMinutes",
  label: "いちばん短い時間",
  hint: "刻みの倍数から選びます。",
  value: values["minMinutes"] ?? "",
  choices: minLengths,
  errors,
})}
${choiceField({
  id: "maxMinutes",
  label: "ネットでの長さの上限",
  hint: "これより長い予約は、スタッフが入れます。",
  value: values["maxMinutes"] ?? "",
  choices: maxLengths,
  errors,
})}
${lineField({
  id: "openDays",
  label: "何日先まで受けるか",
  hint: `1〜${maxOpenDays} 日`,
  inputmode: "numeric",
  unit: "日先まで",
  value: values["openDays"] ?? "",
  errors,
})}
${lineField({
  id: "closeHours",
  label: "いつ締め切るか",
  hint: `0〜${maxCloseHours} 時間前。0 なら、始まる時刻まで受けます。`,
  inputmode: "numeric",
  unit: "時間前まで",
  value: values["closeHours"] ?? "",
  errors,
})}
<fieldset><legend>スケジュール表に出す名前（はじめの値）</legend>
${checkField({ id: "showTeam", label: "チームの名前を出す", checked: values["showTeam"] === "1" })}
${checkField({ id: "showEvent", label: "イベントの名前を出す", checked: values["showEvent"] === "1" })}
<p class="hint">予約とイベントの 1 件ごとに変えられ、そちらが優先です。お客さん個人の名前は、どの設定でも出ません。</p>
</fieldset>
${SAVE}
</form>`;

/** コート 1 つ。parts は、つなげて貸すコートが使う面の名前（1 面のコートは null） */
type CourtRow = { id: string; name: string; note: string; hidden: boolean; parts: string[] | null };

/** max は、足せるコートの数 */
export const courtsContent = ({
  base,
  values,
  errors,
  courts,
  max,
}: FormProps & { courts: CourtRow[]; max: number }): Html => {
  const top = `${base}/courts`;
  const single = courts.filter((court) => !court.parts);
  const move = (court: CourtRow, i: number) =>
    html`${
      i > 0 ? postButton(`${top}/${court.id}/up`, "上へ", "btn btn-small") : ""
    }${i < courts.length - 1 ? postButton(`${top}/${court.id}/down`, "下へ", "btn btn-small") : ""}`;
  return html`
${errorSummary(errors)}
<section><h2>コート</h2>${
    courts.length
      ? html`<ul class="rows">${courts.map(
          (court, i) => html`<li class="with-actions"><div><strong>${court.name}</strong>${
            court.hidden ? html`<span class="tag">隠しています</span>` : ""
          }${court.parts ? html`<p class="hint">${court.parts.join("・")} をつなげて使います</p>` : ""}${
            court.note ? html`<p class="hint">${court.note}</p>` : ""
          }</div>
<div class="actions"><a class="btn btn-small" href="${top}/${court.id}">直す</a>${move(court, i)}${
            court.hidden
              ? postButton(`${top}/${court.id}/show`, "また出す", "btn btn-small")
              : postButton(`${top}/${court.id}/hide`, "隠す", "btn btn-small")
          }</div></li>`,
        )}</ul>
<p class="hint">この順に、お客さんの画面に並びます。使わないコートは「隠す」で出なくなります。</p>`
      : html`<p>まだコートがありません。下の欄から足してください。</p>`
  }</section>
${
  courts.length >= max
    ? html`<p>コートは ${max} 面まで足せます。</p>`
    : html`<section><h2>コートを足す</h2>
<form method="post" action="${top}" class="stack" novalidate>
${courtFields({ name: "name", note: "note" }, "例：Aコート", values, errors)}
<button type="submit" class="btn">コートを足す</button>
</form></section>
${single.length < 2 ? "" : joinedCourtForm(top, single, values, errors)}`
}`;
};

const courtFields = (
  ids: { name: string; note: string },
  example: string,
  values: Values,
  errors: FieldError[],
) => html`
${lineField({
  id: ids.name,
  label: "コートの名前",
  required: true,
  hint: `20文字まで。${example}`,
  maxlength: 20,
  value: values[ids.name] ?? "",
  errors,
})}
${lineField({
  id: ids.note,
  label: "説明",
  hint: "60文字まで。広さ・床・屋根など。例：38m×18m、人工芝、屋根あり",
  maxlength: 60,
  value: values[ids.note] ?? "",
  errors,
})}`;

const joinedCourtForm = (top: string, single: CourtRow[], values: Values, errors: FieldError[]) => {
  const error = errors.find((e) => e.field === "parts")?.message;
  return html`<section><h2>つなげて貸すコートを足す</h2>
<p>何面かをつなげて、1 つの広いコートとして貸すときに足します。どれか 1 面でもふさがっていれば、このコートは予約できません。</p>
<form method="post" action="${top}/joined" class="stack" novalidate>
${courtFields({ name: "joinedName", note: "joinedNote" }, "例：A＋Bコート", values, errors)}
<fieldset id="parts"${error ? html` class="group-invalid" aria-describedby="parts-error"` : ""}><legend>使う面<span class="req">必須</span></legend>
<p class="hint">2 面以上を選びます。足したあとは変えられません（変えるときは、隠して足し直します）。</p>
${error ? html`<p class="field-error" id="parts-error">${error}</p>` : ""}
${single.map((court) =>
  checkField({ id: `part-${court.id}`, label: court.name, checked: values[`part-${court.id}`] === "1" }),
)}
</fieldset>
<button type="submit" class="btn">つなげて貸すコートを足す</button>
</form></section>`;
};

export const courtContent = ({ base, values, errors, id }: FormProps & { id: string }): Html => html`
${errorSummary(errors)}
<section><h2>コートを直す</h2>
<form method="post" action="${base}/courts/${id}" class="stack" novalidate>
${courtFields({ name: "name", note: "note" }, "例：Aコート", values, errors)}
${SAVE}
<a class="btn btn-plain" href="${base}/courts">やめる</a>
</form></section>`;

const FEE_UNITS = [
  { value: "day", label: "日前から" },
  { value: "hour", label: "時間前から" },
];

const feeRows = (kind: string, title: string, rows: number, values: Values, errors: FieldError[]) => {
  const errorOf = (id: string) => errors.find((e) => e.field === id)?.message;
  const whole = errorOf(`${kind}-fees`);
  /** 数字の欄 1 つ。誤りの文は、段の下にまとめて出す */
  const number = (id: string, row: number, label: string) =>
    html`<input type="text" inputmode="numeric" maxlength="3" id="${id}" name="${id}" aria-label="${row + 1} 段目の${label}"${
      errorOf(id) ? html` aria-invalid="true" aria-describedby="${id}-error"` : ""
    } value="${values[id] ?? ""}">`;
  return html`<fieldset id="${kind}-fees"${whole ? html` class="group-invalid" aria-describedby="${kind}-fees-error"` : ""}><legend>${title}</legend>
${whole ? html`<p class="field-error" id="${kind}-fees-error">${whole}</p>` : ""}
${Array.from({ length: rows }, (_, i) => {
  const id = `${kind}-${i}`;
  const invalid = [`${id}-before`, `${id}-percent`].filter(errorOf);
  return html`<div class="fee">${number(`${id}-before`, i, "時期")}
<select id="${id}-unit" name="${id}-unit" aria-label="${i + 1} 段目の単位">${FEE_UNITS.map(
    (u) =>
      html`<option value="${u.value}"${u.value === values[`${id}-unit`] ? html` selected` : ""}>${u.label}</option>`,
  )}</select>
${number(`${id}-percent`, i, "割合")}<span>%</span></div>
${invalid.map((field) => html`<p class="field-error" id="${field}-error">${errorOf(field)}</p>`)}`;
})}
</fieldset>`;
};

/** rows は、設定できる段の数 */
export const feesContent = ({ base, values, errors, rows }: FormProps & { rows: number }): Html => html`
${errorSummary(errors)}
<p>取り消しが遅いほど高くなるように、${rows} 段まで決められます。使わない段は、空のままにします。当日からかかる段は「0 日前から」と入れます。</p>
<p>キャンセル料は、お客さんの画面とスタッフの画面に出ます。受け取りは、施設で行ってください。</p>
<form method="post" action="${base}/cancel-fees" class="stack" novalidate>
${feeRows("court", "コートの予約", rows, values, errors)}
${feeRows("event", "イベント", rows, values, errors)}
${SAVE}
</form>`;
