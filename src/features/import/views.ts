// 表を取り込む画面（HTML）。1 画面に 1 つずつ、データを渡す・列を合わせる・確認・結果と進む。
// JavaScript が使えれば /assets/import.js が、ファイルを読み、決まった行数（data-max）ずつ送って、返った画面の data-part を 1 つの画面に
// 並べ、data-sum の数を足す。使えなければ、同じ画面をフォームで送り合う（その行数まで）
import { html, raw } from "hono/html";
import type { FieldError } from "../../http/fields.ts";
import {
  areaField,
  checkField,
  type Choice,
  choiceField,
  errorSummary,
  type Filled,
  groupField,
  valueOf,
} from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";

/** 画面の文で、表の種類ごとに違うところ */
export type Words = {
  title: string;
  /** 数え方と、その 1 つの呼び方（「100 人まで」「直しが要る人」）、まとめた呼び方（「名簿の取り込み」） */
  unit: string;
  one: string;
  about: string;
  /** 表の呼び方と、見出しでない行に入っているもの */
  table: string;
  row: string;
  /** 貼り付けの欄の案内（その上に、先に読むものがあれば intro）と、1 行も無いときの知らせ */
  intro?: string;
  hint: string;
  nothing: string;
  /** 直しが要る行の欄の案内 */
  fixing: string;
  /** 表を使う権限があるかを確かめるか（お客さんの情報が入っているもの） */
  consent: boolean;
  /** お客さんの情報が消える時期（お客さんの情報が入っているもの） */
  erased?: string;
};
/** 表にある名前を、施設のものに合わせる、欄のまとまり。id は表の列、choices は選べるもの */
export type NameGroup = { id: "court" | "kind" | "type"; label: string; choices: { id: string; name: string }[] };
/** そのまとまりの、欄 1 つ。value は、選んであるもの、none は、選ばないときの文、count は、その名前の行の数（分からなければ null） */
export type NameField = { id: string; label: string; count: number | null; value: string; none: string };

const hidden = (name: string, value: string) => html`<input type="hidden" name="${name}" value="${value}">`;
/**
 * max は、1 回に送れる行の数、action は送る先、again は、本人を確かめ直す画面、words は、表の種類ごとに違う文。setup は、残りの作業の一覧に戻る
 * リンク（公開した施設なら null）。出すのは、はじめの画面と、取り込んだ後だけ（途中で離れると、登録する前の表が消えるため）。取り込んだ後も、
 * 直しや続きが残ることがあるので、目立たせない
 */
type Links = { max: number; action: string; again: string; words: Words; setup: Html | null };

/** 回を取り消す画面。開いている名簿が消えないように、新しいタブで開く */
const runLink = (run: string) =>
  html`<a href="${run}" target="_blank">この取り込みを取り消す（新しいタブで開きます）</a>`;

/** 進み具合と、途中で止まったときの知らせ。どちらもスクリプトが出す（refused の文は、サーバーが断ったわけを写す）。run は、取り込んでいる回の画面 */
const progress = ({ again, words: { unit, one } }: Links, run?: string) => html`
<p class="alert info" role="status" data-progress hidden></p>
<div class="alert error" role="alert" data-stop hidden>
<p data-why="offline">通信が切れたか、混み合っていて、途中で止まりました。電波の良い所で、「続ける」を押してください。</p>
<p data-why="stale">ログインから 10 分を過ぎたので、途中で止まりました。先に<a href="${again}" target="_blank">本人の確認をして（新しいタブで開きます）</a>、この画面に戻り、「続ける」を押してください。</p>
${run ? html`<p data-why="refused"></p><p data-entered hidden>ここまでに、<span data-least>少なくとも </span><span class="keep"><b></b> ${unit}</span>が入りました。続けても、同じ${one}が 2 回入ることはありません。やめるときは、入った${one}を取り消せます。<br>${runLink(run)}</p>` : ""}
<button type="button" class="btn" data-resume>続ける</button>
</div>`;

/** 表の文字が多すぎるときの文。読む前にサーバーが断るときと、ブラウザが読み切れないときに出す */
export const TOO_LONG = "表の文字が多すぎます。長い文の入った列（備考など）を除いて、貼り付け直してください。";
const KINDS = [
  { path: "customers", label: "お客さん" },
  { path: "bookings", label: "予約" },
  { path: "closures", label: "休業" },
  { path: "events", label: "イベント" },
];
const TEMPLATE = html`<p>名簿がまだ無ければ、<a href="/assets/customers.csv" download="名簿のひな形.csv">ひな形をダウンロード</a>して、名前などを入れてから、貼り付けてください。</p>`;

/** 表を貼り付ける欄と、CSV を選ぶ欄。スクリプトは、大きすぎて読めない表なら data-large を出す */
const pasteForm = (v: Filled & Links) => html`
${errorSummary(v.errors)}
${progress(v)}
<form method="post" action="${v.action}" class="stack" autocomplete="off" data-import>
${areaField({
  ...valueOf(v, "text"),
  label: `${v.words.table}を貼り付ける`,
  hint: v.words.hint,
})}
<div class="field" data-file hidden><label for="file">または、CSV のファイルを選ぶ</label>
<p class="field-error" id="file-error" hidden>このファイルは読めませんでした。エクセルなどで開いて、表をコピーし、上の欄に貼り付けてください。</p>
<input type="file" id="file" accept=".csv,.tsv,.txt,text/csv" aria-describedby="file-error"></div>
<noscript><p class="hint">一度に ${v.max} ${v.words.unit}まで取り込めます。多いときは、分けて貼り付けてください。</p></noscript>
<p class="alert error" role="alert" data-large hidden>${TOO_LONG}</p>
<button type="submit" name="do" value="columns" class="btn">次へ</button>
</form>`;

const restart = ({ action }: Pick<Links, "action">) => html`<p><a href="${action}">はじめからやり直す</a></p>`;

/** 先に設定で足すものの案内。開くだけならこれだけ、取り込んでいる途中（isPaused）なら、貼り付けの欄と一緒に出す */
type Lack = { text: string; href: string };
function lackNote({ path, lack, isPaused }: { path: string; lack: Lack; isPaused: boolean }) {
  if (!isPaused)
    return html`${alert(lack.text, "info")}<p><a class="btn" href="${lack.href}">設定の「コートと料金」を開く</a></p>`;
  const what = path === "closures" ? "コート" : "コートか料金";
  return html`${alert(`使える${what}が無くなったので、取り込みを止めました。${lack.text}`)}
<p data-kept hidden>まだ入っていない行だけを、下の欄に残してあります。${what}を足すか、隠したものを出してから、「次へ」を押してください。</p>
<p data-fixed hidden>確認の画面で直したところは、下の欄では、直す前のままです。直したものを使うときは、${what}を戻してから、ブラウザの「戻る」で前の画面に戻り、同じボタンをもう一度押してください。もう入った行は、二重に入りません。</p>
<p><a class="btn" href="${lack.href}" target="_blank">設定の「コートと料金」を開く（新しいタブで開きます）</a></p>`;
}

/**
 * データを渡す。top は施設の画面のパス、path は取り込むもの、lack は、先に設定で足すもの、isPaused は、取り込んでいる途中か。runs の id は、取り消して
 * いない回の番号（スクリプトが、もう入った行を、貼り付けの欄から除くのに使う）
 */
export const dataBody = (
  v: Filled &
    Links & {
      top: string;
      path: string;
      lack: Lack | null;
      isPaused: boolean;
      runs: { id: string | null; href: string; at: string; text: string }[];
    },
): Html => html`
<h1>${v.words.title}</h1>
<nav class="tabs" aria-label="取り込むもの">${KINDS.map(
  ({ path, label }) =>
    html`<a href="${v.top}/import/${path}"${path === v.path ? html` aria-current="page"` : ""}>${label}</a>`,
)}</nav>
${v.words.intro ? html`<p>${v.words.intro}</p>` : ""}
${v.words.erased ? html`<p class="hint">${v.words.erased}</p>` : ""}
${v.lack ? lackNote({ ...v, lack: v.lack }) : ""}
${v.lack && !v.isPaused ? "" : pasteForm(v)}
${v.path === "customers" ? TEMPLATE : ""}
${
  v.runs.length
    ? html`<section><h2>これまでの取り込み</h2><ul class="rows">${v.runs.map(
        (run) =>
          html`<li${run.id ? html` data-run="${run.id}"` : ""}><a href="${run.href}">${run.at}</a><span>${run.text}</span></li>`,
      )}</ul></section>`
    : ""
}
${v.setup}`;

/** 1 行目が見出しかと、列を合わせる。isHeaded は、見出しの行があるか、text は、貼り付けた表、next は、次に進むボタンの値 */
export const columnsBody = (
  v: Filled &
    Links & {
      isHeaded: boolean;
      text: string;
      columns: { id: string; label: string; choices: Choice[] }[];
      next: "names" | "check";
    },
): Html => html`
<h1>どの列に、何が入っていますか</h1>
<p>${v.isHeaded ? "見出しから選んであります。違っている所と、「この表には無い」のままの所を、確かめてください。" : `見出しの行が見つからなかったので、はじめの行も、${v.words.row}として取り込みます。見出しなら、選び直してください。それぞれの列も、選んでください。`}</p>
${errorSummary(v.errors)}
${progress(v)}
<form method="post" action="${v.action}" class="stack" autocomplete="off" data-max="${v.max}" data-import>
${hidden("text", v.text)}
${v.columns.map(({ id, label, choices }) => choiceField({ ...valueOf(v, id), label, choices }))}
<button type="submit" name="do" value="${v.next}" class="btn">次へ</button>
</form>
${restart(v)}`;

/**
 * 表にある名前を、施設のものに合わせる。kept は、次に渡す表と、選んだ列。分けて送ったときは、スクリプトが data-names のまとまりごとに、
 * data-name の欄を、同じ名前は 1 つにして集め、行の数（data-rows）を足す。many は、名前がこれより多ければ、列が違うかもしれないと知らせる数、
 * next は、次に進むボタンの値
 */
export const namesBody = (
  v: Links & {
    errors: FieldError[];
    kept: string[][];
    many: number;
    groups: (NameGroup & { fields: NameField[] })[];
    next: "common" | "check";
  },
): Html => {
  const count = v.groups.reduce((sum, { fields }) => sum + fields.length, 0);
  const nameField = ({ choices }: NameGroup, { id, label, count: rows, value, none }: NameField) => html`
<div data-name="${id}" data-rows="${rows ?? ""}">${choiceField({
    id,
    label,
    value,
    errors: v.errors,
    hint: rows === null ? undefined : `${rows} 行`,
    choices: [{ value: "", label: none }, ...choices.map((one) => ({ value: one.id, label: one.name }))],
  })}</div>`;
  return html`
<h1>${v.groups.map(({ label }) => label).join("と")}を合わせてください</h1>
<p>名前が同じものは、選んであります。選んでいない所を、確かめてください。</p>
${errorSummary(v.errors)}
${progress(v)}
<p class="alert info" data-many="${v.many}"${count > v.many ? "" : html` hidden`}>名前が多いときは、列が違っているかもしれません。前の画面に戻って、確かめてください。</p>
<form method="post" action="${v.action}" class="stack" autocomplete="off" data-max="${v.max}" data-import>
${v.kept.map(([name = "", value = ""]) => hidden(name, value))}
${v.groups.map((group) =>
  groupField({
    id: `names-${group.id}`,
    label: group.label,
    content: html`<div class="stack" data-names="${group.id}">${group.fields.map((field) => nameField(group, field))}</div>`,
  }),
)}
<button type="submit" name="do" value="${v.next}" class="btn">次へ</button>
</form>
${restart(v)}`;
};

/** 表に無いことを、どの行にも同じに決める。kept は、次に渡す表と、選んだ列と名前、fields は、決める欄 */
export const commonBody = (v: Links & { errors: FieldError[]; kept: string[][]; fields: Html }): Html => html`
<h1>どの${v.words.one}にも使うことを、選んでください</h1>
<p>表に無いことを、1 回で決めます。どの${v.words.one}にも、同じように付きます。</p>
${errorSummary(v.errors)}
${progress(v)}
<form method="post" action="${v.action}" class="stack" autocomplete="off" data-max="${v.max}" data-import>
${v.kept.map(([name = "", value = ""]) => hidden(name, value))}
${v.fields}
<button type="submit" name="do" value="check" class="btn">次へ</button>
</form>
${restart(v)}`;

/** 直しが要る行。who は、だれの行か（名前） */
type Fix = { n: string; who: string; fields: Html[]; errors: FieldError[] };
/**
 * 確かめた 1 回分。rows・seen・known・left は、一緒に送る値（確かめた行、表の後の方と比べる行、そのうち次の 500 行にも渡すもの、
 * 書き出す CSV の行）。entered は、この回で入った行の番号
 */
export type Part = {
  rows: string;
  seen: string;
  known: string;
  left: string;
  entered: string[];
  /** isRare は、0 なら出さないもの */
  counts: { label: string; id: string; count: number; isRare?: boolean }[];
  fixes: Fix[];
  /** 押す前に知らせること。id は、その数（counts）が 0 なら隠すもの（いつも出すなら空） */
  notes: { id: string; text: string }[];
  /** 押す前に選ぶこと。結果の画面では、選んだものを持ち回る欄 */
  options: Html | "";
  /** この回でもう入っていて、欄の内容と違う行（n 行目）と、入っているものの画面 */
  different: { n: string; href: string }[];
  /** 開いて見る一覧。id は、分けて送ったときに、同じ一覧どうしをまとめるため */
  lists: { id: string; label: string; texts: string[] }[];
  /** 終わった後に開く画面 */
  back: { href: string; label: string };
};
const partSection = (
  { rows, seen, known, left, entered, fixes, different, lists }: Part,
  { unit, one }: Words,
) => html`<div class="stack" data-part data-lines="${entered.join(" ")}">
${hidden("rows", rows)}<input type="hidden" data-seen value="${seen}"><input type="hidden" data-known value="${known}">
${left ? html`<input type="hidden" form="left" name="left" value="${left}">` : ""}
${different.map(({ n, href }) => html`<p class="alert info">${n} 行目の${one}は、もう入っています。いま送った内容とは違うので、<a href="${href}" target="_blank">その${one}の画面（新しいタブで開きます）</a>で確かめて、直してください。</p>`)}
${fixes.map(({ n, who, fields }) => groupField({ id: `row-${n}`, label: `${n} 行目　${who}`, content: fields }))}
${lists.map(({ id, label, texts }) =>
  texts.length
    ? html`<details data-people${id && html`="${id}"`}><summary>${label}<span class="keep">（<b>${texts.length}</b> ${unit}）</span></summary><ul class="rows">${texts.map((text) => html`<li>${text}</li>`)}</ul></details>`
    : "",
)}
</div>`;

/** 確認と、結果（done）。run は、この回の番号と画面、agreed は、権限の確認欄に印が付いているか */
export const partBody = (
  v: Links & {
    run: { id: string; href: string };
    done: boolean;
    agreed: boolean;
    errors: FieldError[];
    part: Part;
  },
): Html => {
  const { counts, back, notes, options } = v.part;
  const { unit, one, table, consent } = v.words;
  /** その人数が 0 なら、隠しておくもの（いくつかに分けて送ったときは、足した人数で、スクリプトが決め直す） */
  const when = (id: string) =>
    html`data-when="${id}"${counts.some((sum) => sum.id === id && sum.count) ? "" : raw(" hidden")}`;
  return html`
<h1>${v.done ? "取り込みました" : "この内容で取り込みますか"}</h1>
${v.done ? "" : alert("まだ登録していません。", "info")}
${progress(v, v.run.href)}
<dl>${counts.map(({ label, id, count, isRare }) => html`<div ${isRare ? when(id) : ""}><dt>${label}</dt><dd class="keep"><b data-sum="${id}">${count}</b> ${unit}</dd></div>`)}</dl>
${errorSummary([...v.part.fixes.flatMap(({ errors }) => errors), ...v.errors])}
<p data-rest hidden>表には、この後に、あと <span class="keep"><b></b> 行</span>あります。${v.done ? "「続きを確かめる」を押してください。" : "この分が終わると、続けて確かめられます。"}</p>
<p ${when("changed")}>前に取り込んだときと内容の違う${one}は、前の内容のままです。いまの内容で入れ直すときは、先に、<a href="${v.action}" target="_blank">「これまでの取り込み」（新しいタブで開きます）</a>から、前の取り込みを取り消してください。</p>
<form method="post" action="${v.action}" class="stack" autocomplete="off" data-max="${v.max}" data-import>
${hidden("run", v.run.id)}
<p ${when("bad")}>直しが要る${one}は、下の欄で直せます。${v.words.fixing}直しが要る${one}が多いときは、列が違っているかもしれません。${
    v.done
      ? "違っていたら、先に、この取り込みを取り消してから、列を選び直してください。"
      : html`<span data-back hidden>前の画面に戻って、確かめてください。</span><noscript>「はじめからやり直す」を押して、確かめてください。</noscript>`
  }</p>
${partSection(v.part, v.words)}
${v.done ? options : ""}
${
  v.done
    ? html`${hidden("agreed", "1")}<button type="submit" name="do" value="run" class="btn btn-plain" ${when("bad")}>直した${one}を取り込む</button>
<p class="alert error" role="alert" data-unsent hidden>欄を直した${one}は、まだ入っていません。先に「直した${one}を取り込む」を押してください。入れずに進むときは、もう一度「続きを確かめる」を押してください。</p>
<button type="submit" name="do" value="next" class="btn" data-next hidden>続きを確かめる</button>`
    : html`<button type="submit" name="do" value="check" class="btn btn-plain" ${when("bad")}>直した内容で、もう一度確かめる</button>
${notes.map(({ id, text }) => html`<p ${id ? when(id) : ""}>${text}</p>`)}
${options}
${consent ? groupField({ id: "agree", label: "取り込む前の確認", errors: v.errors, content: checkField({ id: "agreed", label: `この${table}を使う権限があります`, checked: v.agreed }) }) : ""}
<button type="submit" name="do" value="run" class="btn">取り込む</button>`
}
</form>
<form method="post" action="${v.action}" id="left" ${when("bad")}><p class="alert error" role="alert" data-unsaved hidden>書き出せませんでした。電波の良い所で、もう一度押してください。ログインから 10 分を過ぎているときは、先に<a href="${v.again}" target="_blank">本人の確認をしてください（新しいタブで開きます）</a>。</p>
<button type="submit" name="do" value="left" class="btn btn-plain">直しが要る${one}を、CSV に書き出す</button></form>
${v.done ? html`<p>${runLink(v.run.href)}</p><p><a href="${back.href}">${back.label}</a></p>${v.setup}` : restart(v)}`;
};

/** ログインから 10 分を過ぎて送られたとき。送られた値（sent）を持ったまま、確かめ直してもらう */
export const againBody = (v: Pick<Links, "action" | "again"> & { sent: Record<string, string> }): Html => html`
<h1>もう一度、本人の確認をしてください</h1>
<p>ログインから 10 分を過ぎました。入れた内容は、まだ残っています。先に<a href="${v.again}" target="_blank">本人の確認をして（新しいタブで開きます）</a>、この画面に戻り、「続ける」を押してください。</p>
<form method="post" action="${v.action}" autocomplete="off" data-again>
${Object.entries(v.sent).map(([name, value]) => hidden(name, value))}
<button type="submit" class="btn">続ける</button>
</form>`;

/** 取り込んだ回。count は、入った行の数（途中で止まった画面のスクリプトも読む）、action は、取り消せないなら null */
export const runBody = (v: {
  heading: string;
  texts: string[];
  count: number;
  action: string | null;
  back: { href: string; label: string };
}): Html => html`
<h1>${v.heading}</h1>
${v.texts.map((text) => html`<p data-count="${v.count}">${text}</p>`)}
${v.action ? html`<form method="post" action="${v.action}"><button type="submit" class="btn btn-danger">この取り込みを取り消す</button></form>` : ""}
<p><a href="${v.back.href}">${v.back.label}</a></p>`;
