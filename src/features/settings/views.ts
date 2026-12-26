// 施設の設定の画面（HTML）
import { html } from "hono/html";
import {
  areaField,
  checkField,
  type Choice,
  choiceField,
  errorSummary,
  type Filled,
  groupField,
  lineField,
  valueOf,
} from "../../http/views/fields.ts";
import { type Html, locateButton, postButton } from "../../http/views/layout.ts";

/** 施設の案内の欄の、長さの上限 */
export const MAX_SLUG = 30;
export const MAX_ABOUT = 500;
export const MAX_CITY = 40;
export const MAX_ADDRESS = 100;
export const MAX_ACCESS = 100;
export const MAX_POINT = 60;
/** コートの名前と説明の、長さの上限 */
export const MAX_COURT_NAME = 20;
export const MAX_COURT_NOTE = 60;

type FormProps = Filled & { base: string };

const SAVE = html`<button type="submit" class="btn">保存する</button>`;

/** 市区町村の欄。名前に当てはまるものが 2 つ以上あれば（cities）、その中から選んでもらう */
const cityField = (v: Filled, cities: Choice[]) => {
  const field = { ...valueOf(v, "city"), label: "市区町村", required: true };
  return cities.length
    ? choiceField({ ...field, value: "", choices: [{ value: "", label: "選んでください" }, ...cities] })
    : lineField({
        ...field,
        hint: "お客さんが、近い施設をさがすのに使います。名前か読みを入れます。例：江東区、こうとうく",
        maxlength: MAX_CITY,
      });
};

/** cities は、入れた市区町村の名前に当てはまるものが 2 つ以上あるときの、選択肢 */
export const guideContent = (v: FormProps & { prefix: string; cities: Choice[] }): Html => html`
${errorSummary(v.errors)}
<form method="post" action="${v.base}" class="stack" novalidate>
${lineField({
  ...valueOf(v, "slug"),
  label: "公開ページのアドレス",
  required: true,
  hint: `${v.prefix} のあとに続く名前です。英小文字・数字・ハイフンで、3〜${MAX_SLUG}文字。例：minato-futsal。あとで変えると、前のアドレスと、印刷した受付の QR では、開けなくなります。`,
  maxlength: MAX_SLUG,
})}
${areaField({ ...valueOf(v, "about"), label: "紹介文", maxlength: MAX_ABOUT })}
${cityField(v, v.cities)}
${lineField({ ...valueOf(v, "address"), label: "住所", required: true, hint: "例：東京都みなと区港町1-2-3", maxlength: MAX_ADDRESS })}
${lineField({ ...valueOf(v, "access"), label: "最寄り駅からの行き方", hint: "例：港町駅の東口から歩いて6分", maxlength: MAX_ACCESS })}
${lineField({
  ...valueOf(v, "point"),
  label: "施設の位置（緯度と経度）",
  hint: "近い順に並べるときと、お客さんのページの「地図で見る」に使います。地図のサービスで写した「35.68124, 139.76712」の形で貼り付けます。入れなければ、市区町村の中心と住所を使います。",
  maxlength: MAX_POINT,
})}
${locateButton({
  field: "point",
  button: html`<button type="button" class="btn btn-line">いまいる場所を使う</button>
<p class="hint">施設にいるときに押します。入れた位置は、「保存する」を押すと登録されます。</p>`,
  otherwise: "地図で写した緯度と経度を、貼り付けてください。",
})}
${lineField({
  ...valueOf(v, "phone"),
  label: "電話番号",
  required: true,
  hint: "公開ページに、入れたままの形で出ます。例：03-0000-0000",
  type: "tel",
  inputmode: "tel",
  maxlength: 20,
})}
${SAVE}
</form>`;

export const rulesContent = (
  v: FormProps & {
    steps: Choice[];
    minLengths: Choice[];
    maxLengths: Choice[];
    maxOpenDays: number;
    maxCloseHours: number;
  },
): Html => html`
${errorSummary(v.errors)}
<form method="post" action="${v.base}/booking" class="stack" novalidate>
${choiceField({
  ...valueOf(v, "step"),
  label: "始まる時刻と長さの刻み",
  hint: "細かくするほど選びやすくなりますが、15分や30分の半端な空きが残ることがあります。",
  choices: v.steps,
})}
${choiceField({ ...valueOf(v, "minMinutes"), label: "いちばん短い時間", hint: "刻みの倍数から選びます。", choices: v.minLengths })}
${choiceField({
  ...valueOf(v, "maxMinutes"),
  label: "ネットでの長さの上限",
  hint: "これより長い予約は、スタッフが入れます。",
  choices: v.maxLengths,
})}
${lineField({
  ...valueOf(v, "openDays"),
  label: "何日先まで受けるか",
  hint: `1〜${v.maxOpenDays} 日`,
  inputmode: "numeric",
  unit: "日先まで",
})}
${lineField({
  ...valueOf(v, "closeHours"),
  label: "いつ締め切るか",
  hint: `0〜${v.maxCloseHours} 時間前。0 なら、始まる時刻まで受けます。`,
  inputmode: "numeric",
  unit: "時間前まで",
})}
${groupField({
  id: "names",
  label: "スケジュール表に出す名前（はじめの値）",
  hint: "予約とイベントの 1 件ごとに変えられ、そちらが優先です。お客さん個人の名前は、どの設定でも出ません。",
  content: [
    checkField({ id: "showTeam", label: "チームの名前を出す", checked: v.values["showTeam"] === "1" }),
    checkField({ id: "showEvent", label: "イベントの名前を出す", checked: v.values["showEvent"] === "1" }),
  ],
})}
${SAVE}
</form>`;

/** コート 1 つ。parts は、つなげて貸すコートが使う面の名前（1 面のコートは null）。priced は、借りられる料金があるか */
type CourtRow = {
  id: string;
  name: string;
  note: string;
  hidden: boolean;
  parts: string[] | null;
  priced: boolean;
};

/** max は、足せるコートの数。kinds は、出している料金の種類の名前 */
export const courtsContent = (v: FormProps & { courts: CourtRow[]; max: number; kinds: string[] }): Html => {
  const { base, courts, max, kinds } = v;
  const top = `${base}/courts`;
  const single = courts.filter((court) => !court.parts);
  const move = (court: CourtRow, i: number) =>
    html`${
      i > 0 ? postButton(`${top}/${court.id}/up`, "上へ", "btn btn-small") : ""
    }${i < courts.length - 1 ? postButton(`${top}/${court.id}/down`, "下へ", "btn btn-small") : ""}`;
  return html`
${errorSummary(v.errors)}
<section><h2>コート</h2>${
    courts.length
      ? html`<ul class="rows">${courts.map(
          (court, i) => html`<li class="with-actions"><div><strong>${court.name}</strong>${
            court.hidden ? html`<span class="tag">隠しています</span>` : ""
          }${court.priced ? "" : html`<span class="tag">料金がありません</span>`}${court.parts ? html`<p class="hint">${court.parts.join("・")} をつなげて使います</p>` : ""}${
            court.note ? html`<p class="hint">${court.note}</p>` : ""
          }</div>
<div class="actions"><a class="btn btn-small" href="${top}/${court.id}/rates">料金</a><a class="btn btn-small" href="${top}/${court.id}">直す</a>${move(court, i)}${
            court.hidden
              ? postButton(`${top}/${court.id}/show`, "また出す", "btn btn-small")
              : postButton(`${top}/${court.id}/hide`, "隠す", "btn btn-small")
          }</div></li>`,
        )}</ul>
<p class="hint">この順に、お客さんの画面に並びます。使わないコートは「隠す」で出なくなります。</p>`
      : html`<p>まだコートがありません。下の欄から足してください。</p>`
  }</section>
<section><h2>料金の種類</h2>
<p>${kinds.join("・")}</p>
<a class="btn btn-line" href="${base}/kinds">料金の種類を直す</a></section>
${
  courts.length >= max
    ? html`<p>コートは ${max} 面まで足せます。</p>`
    : html`<section><h2>コートを足す</h2>
<form method="post" action="${top}" class="stack" novalidate>
${courtFields(v, ["name", "note"], "例：Aコート")}
<button type="submit" class="btn">コートを足す</button>
</form></section>
${single.length < 2 ? "" : joinedCourtForm(v, top, single)}`
}`;
};

const courtFields = (v: Filled, [name, note]: [string, string], example: string) => html`
${lineField({ ...valueOf(v, name), label: "コートの名前", required: true, hint: `${MAX_COURT_NAME}文字まで。${example}`, maxlength: MAX_COURT_NAME })}
${lineField({
  ...valueOf(v, note),
  label: "説明",
  hint: `${MAX_COURT_NOTE}文字まで。広さ・床・屋根など。例：38m×18m、人工芝、屋根あり`,
  maxlength: MAX_COURT_NOTE,
})}`;

const joinedCourtForm = (v: Filled, top: string, single: CourtRow[]) =>
  html`<section><h2>つなげて貸すコートを足す</h2>
<p>何面かをつなげて、1 つの広いコートとして貸すときに足します。どれか 1 面でもふさがっていれば、このコートは予約できません。</p>
<form method="post" action="${top}/joined" class="stack" novalidate>
${courtFields(v, ["joinedName", "joinedNote"], "例：A＋Bコート")}
${groupField({
  id: "parts",
  label: "使う面",
  required: true,
  hint: "2 面以上を選びます。足したあとは変えられません（変えるときは、隠して足し直します）。",
  errors: v.errors,
  content: single.map((court) =>
    checkField({ id: `part-${court.id}`, label: court.name, checked: v.values[`part-${court.id}`] === "1" }),
  ),
})}
<button type="submit" class="btn">つなげて貸すコートを足す</button>
</form></section>`;

export const courtContent = (v: FormProps & { id: string }): Html => html`
${errorSummary(v.errors)}
<section><h2>コートを直す</h2>
<form method="post" action="${v.base}/courts/${v.id}" class="stack" novalidate>
${courtFields(v, ["name", "note"], "例：Aコート")}
${SAVE}
<a class="btn btn-plain" href="${v.base}/courts">やめる</a>
</form></section>`;

const FEE_UNITS = [
  { value: "day", label: "日前から" },
  { value: "hour", label: "時間前から" },
];

const feeRows = ({ values, errors }: Filled, kind: string, title: string, rows: number) => {
  const errorOf = (id: string) => errors.find((e) => e.field === id)?.message;
  /** 数字の欄 1 つ。誤りの文は、段の下にまとめて出す */
  const number = (id: string, row: number, label: string) =>
    html`<input type="text" inputmode="numeric" maxlength="3" id="${id}" name="${id}" aria-label="${row + 1} 段目の${label}"${
      errorOf(id) ? html` aria-invalid="true" aria-describedby="${id}-error"` : ""
    } value="${values[id] ?? ""}">`;
  const row = (i: number) => {
    const id = `${kind}-${i}`;
    const invalid = [`${id}-before`, `${id}-percent`].filter(errorOf);
    return html`<div class="fee">${number(`${id}-before`, i, "時期")}
<select id="${id}-unit" name="${id}-unit" aria-label="${i + 1} 段目の単位">${FEE_UNITS.map(
      (u) =>
        html`<option value="${u.value}"${u.value === values[`${id}-unit`] ? html` selected` : ""}>${u.label}</option>`,
    )}</select>
${number(`${id}-percent`, i, "割合")}<span>%</span></div>
${invalid.map((field) => html`<p class="field-error" id="${field}-error">${errorOf(field)}</p>`)}`;
  };
  return groupField({
    id: `${kind}-fees`,
    label: title,
    errors,
    content: Array.from({ length: rows }, (_, i) => row(i)),
  });
};

/** rows は、設定できる段の数 */
export const feesContent = (v: FormProps & { rows: number }): Html => html`
${errorSummary(v.errors)}
<p>取り消しが遅いほど高くなるように、${v.rows} 段まで決められます。使わない段は、空のままにします。当日からかかる段は「0 日前から」と入れます。</p>
<p>キャンセル料は、お客さんの画面とスタッフの画面に出ます。受け取りは、施設で行ってください。</p>
<form method="post" action="${v.base}/cancel-fees" class="stack" novalidate>
${feeRows(v, "court", "コートの予約", v.rows)}
${feeRows(v, "event", "イベント", v.rows)}
${SAVE}
</form>`;
