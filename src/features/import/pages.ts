// 取り込みの画面の流れ（データを渡す・列を合わせる・名前を合わせる・どの行にも使うことを決める・確認・結果）。表の種類（sheet.ts の Sheet）によらず、同じ順に進む。
// 確かめている間の表は、画面の欄で持ち回り、DB・URL・ログ・画面の題名には出さない
import { z } from "zod";
import { csvFile } from "../../domain/csv.ts";
import { isFilled, MAX_PARTS } from "../../domain/import.ts";
import { formatJst } from "../../domain/ua.ts";
import type { C } from "../../http/context.ts";
import { sendCsv } from "../../http/csv.ts";
import { errorOn, type FieldError, pageError } from "../../http/fields.ts";
import { sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import { setupLink } from "../../http/views/setup.ts";
import { nameFields } from "./names.ts";
import { RUN_KINDS, runPath } from "./runs.ts";
import { type Common, type Sent, type Sheet, type SheetOf, tableOf } from "./sheet.ts";
import { againBody, columnsBody, commonBody, dataBody, namesBody, partBody, TOO_LONG } from "./views.ts";

export const topOf = (o: OpenedFacility) => `/staff/t/${o.tenant.id}`;
const linksOf = (o: OpenedFacility, { path }: Sheet) => ({
  max: MAX_PARTS[path],
  action: `${topOf(o)}/import/${path}`,
  again: `/staff/login?next=${topOf(o)}/import/confirmed`,
  setup: o.facility.publishedAt ? null : setupLink(topOf(o), false),
});
export const page = (c: C, o: OpenedFacility, { words, menu }: Sheet, body: Html, status: 200 | 400 | 403 = 200) =>
  render(c, words.title, body, { frame: tenantFrame(c, o, `${topOf(o)}${menu}`), import: true, status });
const statusOf = (errors: FieldError[]) => (errors.length ? 400 : 200);

// ---------- データを渡す ----------

/** 列を合わせる画面に送る表の文字数。スクリプトは、見出しと 5 行だけを送る */
const MAX_TEXT = 200_000;
/** 表の列の数。列を合わせる画面は、項目ごとに、どの列も並べるので、多いと画面が大きくなりすぎる */
const MAX_COLUMNS = 300;
const TOO_WIDE = "表の列が多すぎます。使う列だけを選んで、貼り付け直してください。";
/** 1 回に確かめる分の文字数。100 行なら、1 行の平均が 1 万文字まで */
const MAX_LINES = 1_000_000;
/** 確かめた行（rows）の文字数。囲みの引用符が付き、値の中の引用符は 2 つになるので、MAX_LINES の 2 倍より大きくする */
const MAX_ROWS = 2_100_000;
/** 同じ表を前に取り込んだ回の番号の数。1 回が 500 行なので、50 万行分 */
const MAX_RUNS = 1000;
/** 送られる本文のバイト数。日本語は 1 文字が 9 バイトになるので、MAX_ROWS いっぱいの日本語と、ほかの欄が入る大きさにする */
export const MAX_BODY = 20_000_000;
const MANY_RUNS = "取り込んだ回が多すぎます。まだ取り込んでいない行だけを、貼り付け直してください。";
/** 送られたものが多すぎて、読まずに断るわけ。読めるなら null */
function refusalOf({ text = "", rows = "", earlier = "" }: Sent) {
  if (text.length > MAX_LINES || rows.length > MAX_ROWS) return TOO_LONG;
  return earlier.split(",", MAX_RUNS + 1).length > MAX_RUNS ? MANY_RUNS : null;
}

const nothing = ({ nothing: none, table }: Sheet["words"]) =>
  `${none}${table}を、見出しの行から最後の行まで選んで、貼り付け直してください。`;
const tooMany = ({ words, path }: Sheet) =>
  `一度に取り込めるのは、${MAX_PARTS[path]} ${words.unit}までです。分けて、貼り付けてください。`;

/**
 * text は、送られた表。開くだけなら無い。取り込んでいる途中で、コートなどが足りなくなったら（lacks）、案内と一緒に、表を欄に残す（スクリプトは、
 * まだ入っていない行だけを残す）
 */
export async function dataPage(c: C, o: OpenedFacility, sheet: Sheet, text?: string, errors: FieldError[] = []) {
  const runs = (await c.var.store.imports.list(o.tenant.id)).map((run) => ({
    id: run.canceled ? null : run.id,
    href: runPath(o.tenant.id, run.kind, run.id),
    at: formatJst(run.createdAt),
    text: run.canceled ? "取り消し済み" : RUN_KINDS[run.kind].countText(run.count),
  }));
  const { words, path } = sheet;
  const lacks = sheet.lacks(o);
  const lack = lacks ? { text: lacks, href: `${topOf(o)}/settings/courts` } : null;
  const body = dataBody({
    ...linksOf(o, sheet),
    words,
    path,
    top: topOf(o),
    lack,
    isPaused: text !== undefined,
    values: { text: text ?? "" },
    errors,
    runs,
  });
  return page(c, o, sheet, body, statusOf(errors));
}

/** 本文が大きすぎて（MAX_BODY）、読んでいないとき */
export const tooLongPage = (c: C, o: OpenedFacility, sheet: Sheet) =>
  dataPage(c, o, sheet, "", errorOn("text", TOO_LONG));

// ---------- 列を合わせる ----------

/**
 * はじめの max 文字。絵文字の途中（UTF-16 の 2 つの間）で切ると、壊れた文字が出るので、文字の単位で切る。長い文をすべて文字に
 * 分けないように、先に、max 文字が必ず入る長さ（1 文字は UTF-16 で 2 つまで）にする
 */
const firstChars = (text: string, max: number) =>
  Array.from(text.slice(0, max * 2))
    .slice(0, max)
    .join("");
/** 表の 1 行目（top 行目の後。先頭の空の行は、とばす）と、見出しを除いた行。sent の skip は、見出しかを選んだ後なら、見出しまでの行の数 */
function firstOf(table: string[][], { isHeading }: Sheet, { skip }: Sent) {
  const top = table.findIndex(isFilled);
  const first = table[top] ?? [];
  const after = table.slice(top + 1).filter(isFilled);
  const isHeaded = skip ? skip === String(top + 1) : isHeading(first);
  return { top, first, after, isHeaded, rows: isHeaded ? after : [first, ...after] };
}

/**
 * 長すぎて（MAX_TEXT）、列を合わせる画面に出せない表を断るわけ。行も多ければ、行の数を知らせる。スクリプトは、見出しと 5 行だけを、列の数
 * （width）と一緒に送るので、行は多くない。わけを選ぶだけなので、表としては読まずに（計算の時間を使う）、はじめの MAX_TEXT 字の、引用符の外の
 * 行を数える。切ったところで閉じていない引用符は、その後ろごと 1 つの値とする。貼り付けた表（1 行目にタブがある）では、値に「"」が 1 つだけ
 * 入っていることがあるので、囲みの中にタブを許さない（domain/import.ts の TABBED と同じ）
 */
function longError(sheet: Sheet, { text = "", width }: Sent) {
  const head = text.slice(0, MAX_TEXT);
  const quoted = /^[\r\n]*[^\r\n]*\t/.test(head) ? /"[^"\t]*(?:"|$)/g : /"[^"]*(?:"|$)/g;
  const bare = head.replace(quoted, "-");
  const count = bare.split(/[\r\n]+/).filter((row) => /[^\s,]/.test(row)).length;
  return width === undefined && count > MAX_PARTS[sheet.path] + 1 ? tooMany(sheet) : TOO_LONG;
}

/**
 * 選べる列の数。1 行目が題名だけの CSV でも、後の行の列を選べるように、いちばん多い行で数える。多すぎるときだけ、見出しも値も空の、後ろの列を
 * 除く（表の行の全体を選んで写すと、空の列が続くことがあるため）
 */
function widthOf(lines: string[][]) {
  const width = Math.max(...lines.map((cells) => cells.length));
  return width > MAX_COLUMNS ? Math.max(...lines.map((cells) => cells.findLastIndex(Boolean) + 1)) : width;
}

/**
 * 貼り付けた表の、1 行目が見出しかと、どの列を使うかを聞く。errors が無ければ、見出しから選んでおく。長さは、はじめに聞くときだけ
 * 見る（確かめるときに列の誤りがあれば、表の行がすべての列ごと送られていて、長さは refusalOf で見てある）
 */
function columnsPage(c: C, o: OpenedFacility, sheet: Sheet, sent: Sent, errors: FieldError[] = []) {
  const { words, columns, guess } = sheet;
  const text = sent["text"] ?? "";
  if (sent["do"] === "columns" && text.length > MAX_TEXT)
    return dataPage(c, o, sheet, text, errorOn("text", longError(sheet, sent)));
  const { top, first, after, isHeaded, rows } = firstOf(tableOf(sent), sheet, sent);
  const headed = String(top + 1);
  // 見出しかどうかは、次の画面で選べるので、その後の行だけを数える
  if (after.length > MAX_PARTS[sheet.path]) return dataPage(c, o, sheet, text, errorOn("text", tooMany(sheet)));
  if (top < 0 || !rows.length) return dataPage(c, o, sheet, text, errorOn("text", nothing(words)));
  const width = widthOf([first, ...after]);
  if (width > MAX_COLUMNS) return dataPage(c, o, sheet, text, errorOn("text", TOO_WIDE));
  const labels = Array.from({ length: width }, (_, i) => {
    const sample = rows.map((cells) => cells[i]).find(Boolean) ?? "";
    const heading = (isHeaded && first[i]) || `${i + 1} 列目`;
    return { value: String(i), label: `${heading}（例：${firstChars(sample, 20)}）` };
  });
  const choices = [{ value: "", label: "この表には無い" }, ...labels];
  const heading = {
    id: "skip",
    label: `${headed} 行目「${firstChars(first.filter(Boolean).join("・"), 60)}」`,
    choices: [
      { value: headed, label: "見出しなので、取り込まない" },
      { value: String(top), label: `${words.row}なので、取り込む` },
    ],
  };
  const body = columnsBody({
    ...linksOf(o, sheet),
    words,
    isHeaded,
    values: errors.length ? sent : { skip: isHeaded ? headed : String(top), ...guess(isHeaded ? first : []) },
    errors,
    text,
    columns: [heading, ...columns.map((column) => ({ ...column, choices }))],
    next: sheet.groupsOf(o).length ? "names" : "check",
  });
  return page(c, o, sheet, body, statusOf(errors));
}

// ---------- 名前を合わせる ----------

/** 名前が、これより多ければ、列が違っているかもしれないと知らせる */
const MANY_NAMES = 30;
/** 表とその選んだ列を、次の画面に渡す欄 */
const chosenIn = ({ columns }: Sheet, sent: Sent) =>
  ["text", "skip", ...columns.map(({ id }) => id)].map((id) => [id, sent[id] ?? ""]);
/** 表にあるコートなどの名前を、施設のものに合わせる。errors があれば、選んであったもの（sent の欄）を出し直す */
function namesPage<Row>(c: C, o: OpenedFacility, sheet: SheetOf<Row>, sent: Sent, errors: FieldError[] = []) {
  const { words } = sheet;
  const rows = sheet.rowsOf(sent);
  if (!rows.length) return dataPage(c, o, sheet, sent["text"], errorOn("text", nothing(words)));
  const [first, ...others] = sheet.groupsOf(o);
  // 表に列が無く、1 つしか選べないものは、聞かずに決める（はじめのまとまりは、いつも聞く）
  const isAsked = ({ id, choices }: (typeof others)[number]) => Boolean(sent[id]) || choices.length !== 1;
  const asked = [first, ...others.filter(isAsked)].flatMap((group) => group ?? []);
  const only = others.filter((group) => !isAsked(group)).map(({ id, choices }) => [`${id}-`, choices[0]?.id ?? ""]);
  const body = namesBody({
    ...linksOf(o, sheet),
    words,
    errors,
    many: MANY_NAMES,
    kept: [...chosenIn(sheet, sent), ...only],
    groups: asked.map((group) => {
      const names = rows.map((row) => sheet.nameIn(row, group.id));
      return { ...group, fields: nameFields(group, sent, errors.length ? null : names, words) };
    }),
    next: sheet.common ? "common" : "check",
  });
  return page(c, o, sheet, body, statusOf(errors));
}
/** 表に列が無いのに、どの行にも使うものを選んでいない誤り */
const nameErrors = (o: OpenedFacility, sheet: Sheet, sent: Sent) =>
  sheet
    .groupsOf(o)
    .flatMap(({ id, label }) => errorOn(`${id}-`, sent[id] || sent[`${id}-`] ? null : `${label}を選んでください。`));

// ---------- どの行にも使うことを決める ----------

/** 表に無いことを、1 回で決める。選んだ列と、合わせた名前は、そのまま次に渡す */
function commonPage(c: C, o: OpenedFacility, sheet: Sheet, sent: Sent, common: Common, errors: FieldError[] = []) {
  const prefixes = sheet.groupsOf(o).map(({ id }) => `${id}-`);
  const named = Object.entries(sent).filter(([name]) => prefixes.some((prefix) => name.startsWith(prefix)));
  const body = commonBody({
    ...linksOf(o, sheet),
    words: sheet.words,
    errors,
    kept: [...chosenIn(sheet, sent), ...named],
    fields: common.fields(o, sent, errors),
  });
  return page(c, o, sheet, body, statusOf(errors));
}

// ---------- 確認と結果 ----------

const RUN = z.uuid();
/** 送られた回の番号。形が違うか、確かめている間に取り消されていれば（その回には、もう入らない）、新しい番号 */
async function runOf(c: C, o: OpenedFacility, sent: Sent) {
  const run = RUN.safeParse(sent["run"]).data;
  const isUsable = run && (sent["do"] === "run" || !(await c.var.store.imports.isCanceled(o.tenant.id, run)));
  return isUsable ? run : crypto.randomUUID();
}

/** 確かめるか、取り込んで（do が run）、その分の画面を出す */
async function partPage<Row>(c: C, o: OpenedFacility, sheet: SheetOf<Row>, sent: Sent) {
  const { words } = sheet;
  const rows = sheet.rowsOf(sent);
  if (rows.length > MAX_PARTS[sheet.path]) return dataPage(c, o, sheet, sent["text"], errorOn("text", tooMany(sheet)));
  if (!rows.length) return dataPage(c, o, sheet, sent["text"], errorOn("text", nothing(words)));
  const isRun = sent["do"] === "run";
  const agreed = sent["agreed"] === "1";
  const notAgreed = `${words.table}を使う権限があることを確かめて、印を付けてください。`;
  // まとめて決めたものが、確かめている間に使えなくなった（はじめて確かめるときは、receive で見てある）
  const isGone = sent["rows"] !== undefined && Boolean(sheet.common?.errors(o, sent).length);
  const errors = [
    ...errorOn("agree", isRun && words.consent && !agreed ? notAgreed : null),
    ...pageError(isGone ? (sheet.common?.gone ?? null) : null),
  ];
  const done = isRun && !errors.length;
  const run = await runOf(c, o, sent);
  const earlier = (sent["earlier"] ?? "").split(",").filter((id) => id !== run && RUN.safeParse(id).success);
  const runs = [run, ...earlier];
  const href = runPath(o.tenant.id, sheet.path, run);
  const part = await sheet.partOf(c, o, { rows, sent, runs, done });
  if (!part) return c.redirect(href);
  const body = partBody({ ...linksOf(o, sheet), words, run: { id: run, href }, done, agreed, errors, part });
  return page(c, o, sheet, body, statusOf(errors));
}

/** 確かめる画面が持っている、直しが要る行を、1 つの CSV にして返す。行が送られなければ（スクリプトは、手元で足す）、見出しだけ */
async function leftFile(c: C, { headings }: Sheet, sent: Sent) {
  const { left } = await c.req.parseBody({ all: true });
  const rows = z.array(z.string()).catch([]).parse([left].flat());
  return sendCsv(c, "naosu.csv", csvFile([["行", ...headings(sent)]]) + rows.map((row) => `${row}\r\n`).join(""));
}

/** 画面から送られたもの（押したボタンは do）を受け取る */
export async function receive<Row>(c: C, o: OpenedFacility, sheet: SheetOf<Row>) {
  const sent = await sentValues(c);
  if (!o.fresh) return page(c, o, sheet, againBody({ ...linksOf(o, sheet), sent }), 403);
  if (sent["do"] === "left") return leftFile(c, sheet, sent);
  const isFirst = sent["do"] === "columns";
  const refusal = isFirst ? null : refusalOf(sent);
  if (refusal) return dataPage(c, o, sheet, "", errorOn("text", refusal));
  if (sheet.lacks(o)) return dataPage(c, o, sheet, sent["text"] ?? "");
  if (isFirst) return columnsPage(c, o, sheet, sent);
  // 確かめる画面からは、読み取った行が送られる
  if (sent["rows"] !== undefined) return partPage(c, o, sheet, sent);
  const errors = sheet.columnErrors(sent);
  if (errors.length) return columnsPage(c, o, sheet, sent, errors);
  if (sent["do"] === "names") return namesPage(c, o, sheet, sent);
  const unnamed = nameErrors(o, sheet, sent);
  if (unnamed.length) return namesPage(c, o, sheet, sent, unnamed);
  const { common } = sheet;
  if (!common) return partPage(c, o, sheet, sent);
  if (sent["do"] === "common") return commonPage(c, o, sheet, sent, common);
  const wrong = common.errors(o, sent);
  return wrong.length ? commonPage(c, o, sheet, sent, common, wrong) : partPage(c, o, sheet, sent);
}
