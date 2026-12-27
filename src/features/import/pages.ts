// 取り込みの画面の流れ（データを渡す・列を合わせる・確認・結果）。表の種類（sheet.ts の Sheet）によらず、同じ順に進む。
// 確かめている間の表は、画面の欄で持ち回り、DB・URL・ログ・画面の題名には出さない
import { z } from "zod";
import { csvFile, MAX_PART, readTable } from "../../domain/import.ts";
import { formatJst } from "../../domain/ua.ts";
import type { C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import type { Sent, Sheet, SheetOf } from "./sheet.ts";
import { againBody, columnsBody, dataBody, partBody } from "./views.ts";

export const topOf = (o: OpenedFacility) => `/staff/t/${o.tenant.id}`;
const linksOf = (o: OpenedFacility, { path }: Sheet) => ({
  action: `${topOf(o)}/import/${path}`,
  again: `/staff/login?next=${topOf(o)}/import/confirmed`,
});
export const page = (c: C, o: OpenedFacility, { words, menu }: Sheet, body: Html, status: 200 | 400 | 403 = 200) =>
  render(c, words.title, body, { frame: tenantFrame(c, o, `${topOf(o)}${menu}`), import: true, status });
const statusOf = (errors: FieldError[]) => (errors.length ? 400 : 200);

// ---------- データを渡す ----------

const MAX_TEXT = 200_000;
const nothing = ({ nothing: none, table }: Sheet["words"]) =>
  `${none}${table}を、見出しの行から最後の行まで選んで、貼り付け直してください。`;
const tooMany = ({ unit }: Sheet["words"]) =>
  `一度に取り込めるのは、${MAX_PART} ${unit}までです。分けて、貼り付けてください。`;

export async function dataPage(c: C, o: OpenedFacility, sheet: Sheet, text = "", errors: FieldError[] = []) {
  const runs = (await c.var.store.imports.list(o.tenant.id)).map((run) => ({
    href: `${topOf(o)}/import/runs/${run.id}`,
    at: formatJst(run.createdAt),
    text: run.canceled ? "取り消し済み" : `${run.count} 人`,
  }));
  const { words } = sheet;
  const body = dataBody({ ...linksOf(o, sheet), words, values: { text }, errors, max: MAX_PART, runs });
  return page(c, o, sheet, body, statusOf(errors));
}

// ---------- 列を合わせる ----------

/** 貼り付けた表の、1 行目が見出しかと、どの列を使うかを聞く。errors が無ければ、見出しから選んでおく */
function columnsPage(c: C, o: OpenedFacility, sheet: Sheet, sent: Sent, errors: FieldError[] = []) {
  const { words, columns, guess, isHeading } = sheet;
  const text = sent["text"] ?? "";
  const table = text.length > MAX_TEXT ? [] : readTable(text);
  // 先頭の空の行は、とばす（何行目かは、空の行も数える）
  const top = table.findIndex((cells) => cells.some(Boolean));
  const first = table[top] ?? [];
  const headed = String(top + 1);
  const isHeaded = sent["skip"] ? sent["skip"] === headed : isHeading(first);
  const after = table.slice(top + 1).filter((cells) => cells.some(Boolean));
  const rows = isHeaded ? after : [first, ...after];
  // 見出しかどうかは、次の画面で選べるので、その後の行だけを数える
  if (text.length > MAX_TEXT || after.length > MAX_PART)
    return dataPage(c, o, sheet, text, errorOn("text", tooMany(words)));
  if (top < 0 || !rows.length) return dataPage(c, o, sheet, text, errorOn("text", nothing(words)));
  const labels = first.map((heading, i) => {
    const sample = rows.map((cells) => cells[i]).find(Boolean) ?? "";
    return { value: String(i), label: `${(isHeaded && heading) || `${i + 1} 列目`}（例：${sample.slice(0, 20)}）` };
  });
  const choices = [{ value: "", label: "この表には無い" }, ...labels];
  const heading = {
    id: "skip",
    label: `${headed} 行目「${first.filter(Boolean).join("・").slice(0, 60)}」`,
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
  });
  return page(c, o, sheet, body, statusOf(errors));
}

// ---------- 確認と結果 ----------

/** 送られた回の番号。形が違うか、確かめている間に取り消されていれば（その回には、もう入らない）、新しい番号 */
async function runOf(c: C, o: OpenedFacility, sent: Sent) {
  const run = z.uuid().safeParse(sent["run"]).data;
  const isUsable = run && (sent["do"] === "run" || !(await c.var.store.imports.isCanceled(o.tenant.id, run)));
  return isUsable ? run : crypto.randomUUID();
}

/** 確かめるか、取り込んで（do が run）、その分の画面を出す */
async function partPage<Row>(c: C, o: OpenedFacility, sheet: SheetOf<Row>, sent: Sent) {
  const { words } = sheet;
  const rows = sheet.rowsOf(sent);
  if (rows.length > MAX_PART) return dataPage(c, o, sheet, sent["text"], errorOn("text", tooMany(words)));
  if (!rows.length) return dataPage(c, o, sheet, sent["text"], errorOn("text", nothing(words)));
  const isRun = sent["do"] === "run";
  const agreed = sent["agreed"] === "1";
  const notAgreed = `${words.table}を使う権限があることを確かめて、印を付けてください。`;
  const errors = errorOn("agree", isRun && !agreed ? notAgreed : null);
  const done = isRun && agreed;
  const run = await runOf(c, o, sent);
  const runs = [run, ...(sent["earlier"] ?? "").split(",").filter((id) => id !== run)];
  const href = `${topOf(o)}/import/runs/${run}`;
  const part = await sheet.partOf(c, o, { rows, sent, runs, done });
  if (!part) return c.redirect(href);
  const body = partBody({ ...linksOf(o, sheet), words, run: { id: run, href }, done, agreed, errors, part });
  return page(c, o, sheet, body, statusOf(errors));
}

/** 確かめる画面が持っている、直しが要る行を、1 つの CSV にして返す */
async function leftFile(c: C, { headings }: Sheet) {
  const { left } = await c.req.parseBody({ all: true });
  const rows = z.array(z.string()).catch([]).parse([left].flat());
  c.header("content-type", "text/csv; charset=utf-8");
  c.header("content-disposition", "attachment; filename=naosu.csv");
  return c.body(`${csvFile([["行", ...headings, "理由"]])}${rows.join("\r\n")}\r\n`);
}

/** 画面から送られたもの（押したボタンは do）を受け取る */
export async function receive<Row>(c: C, o: OpenedFacility, sheet: SheetOf<Row>) {
  const sent = await sentValues(c);
  if (!o.fresh) return page(c, o, sheet, againBody({ ...linksOf(o, sheet), sent }), 403);
  if (sent["do"] === "left") return leftFile(c, sheet);
  if (sent["do"] === "columns") return columnsPage(c, o, sheet, sent);
  const errors = sent["rows"] === undefined ? sheet.columnErrors(sent) : [];
  if (errors.length) return columnsPage(c, o, sheet, sent, errors);
  return partPage(c, o, sheet, sent);
}
