// 代表者と管理者が、他社から移すお客さんの名簿を取り込み、回ごとに取り消す（docs/booking-staff.md「取り込み」）。
// 確かめている間の名簿は、画面の欄で持ち回り、DB・URL・ログ・画面の題名には出さない
import { Hono } from "hono";
import { z } from "zod";
import { csvFile, toCsv } from "../../domain/csv.ts";
import { memberLabel } from "../../domain/customer.ts";
import { COLUMNS, guessColumns, hasHeadings, MAX_PART, readTable } from "../../domain/import.ts";
import { dateOf } from "../../domain/jst.ts";
import { formatJst } from "../../domain/ua.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { managed } from "../../http/settings.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import { messageBody } from "../../http/views/pages.ts";
import {
  type Checked,
  checkRows,
  isRestored,
  listOf,
  peopleOf,
  readable,
  seenOf,
  sentRows,
  sortOut,
} from "./people.ts";
import { againBody, columnsBody, dataBody, partBody, runBody } from "./views.ts";

export const imports = new Hono<AppEnv>();

const PATH = "/staff/t/:id/import";
const NEXT = "/import/customers";
type Sent = Record<string, string>;

const topOf = (o: OpenedFacility) => `/staff/t/${o.tenant.id}`;
const linksOf = (o: OpenedFacility) => ({
  action: `${topOf(o)}${NEXT}`,
  again: `/staff/login?next=${topOf(o)}/import/confirmed`,
});
const page = (c: C, o: OpenedFacility, body: Html, status: 200 | 400 | 403 = 200) =>
  render(c, "お客さんの名簿を取り込む", body, {
    frame: tenantFrame(c, o, `${topOf(o)}/customers`),
    import: true,
    status,
  });
const statusOf = (errors: FieldError[]) => (errors.length ? 400 : 200);

// ---------- データを渡す ----------

async function dataPage(c: C, o: OpenedFacility, text = "", errors: FieldError[] = []) {
  const runs = (await c.var.store.imports.list(o.tenant.id)).map((run) => ({
    href: `${topOf(o)}/import/runs/${run.id}`,
    at: formatJst(run.createdAt),
    text: run.canceled ? "取り消し済み" : `${run.count} 人`,
  }));
  return page(c, o, dataBody({ ...linksOf(o), values: { text }, errors, max: MAX_PART, runs }), statusOf(errors));
}

imports.get(
  `${PATH}/customers`,
  managed((c, o) => dataPage(c, o), { fresh: true, next: NEXT }),
);

// ---------- 列を合わせる ----------

const MAX_TEXT = 200_000;
const NOBODY = "取り込む人がいません。名簿を、見出しの行から最後の行まで選んで、貼り付け直してください。";
const TOO_MANY = `一度に取り込めるのは、${MAX_PART} 人までです。分けて、貼り付けてください。`;

/** 貼り付けた表の、1 行目が見出しかと、どの列を使うかを聞く。errors が無ければ、見出しから選んでおく */
function columnsPage(c: C, o: OpenedFacility, sent: Sent, errors: FieldError[] = []) {
  const text = sent["text"] ?? "";
  const table = text.length > MAX_TEXT ? [] : readTable(text);
  // 先頭の空の行は、とばす（何行目かは、空の行も数える）
  const top = table.findIndex((cells) => cells.some(Boolean));
  const first = table[top] ?? [];
  const headed = String(top + 1);
  const isHeaded = sent["skip"] ? sent["skip"] === headed : hasHeadings(first);
  const after = table.slice(top + 1).filter((cells) => cells.some(Boolean));
  const people = isHeaded ? after : [first, ...after];
  // 見出しかどうかは、次の画面で選べるので、その後の行だけを数える
  if (text.length > MAX_TEXT || after.length > MAX_PART) return dataPage(c, o, text, errorOn("text", TOO_MANY));
  if (top < 0 || !people.length) return dataPage(c, o, text, errorOn("text", NOBODY));
  const labels = first.map((heading, i) => {
    const sample = people.map((cells) => cells[i]).find(Boolean) ?? "";
    return { value: String(i), label: `${(isHeaded && heading) || `${i + 1} 列目`}（例：${sample.slice(0, 20)}）` };
  });
  const choices = [{ value: "", label: "この表には無い" }, ...labels];
  const heading = {
    id: "skip",
    label: `${headed} 行目「${first.filter(Boolean).join("・").slice(0, 60)}」`,
    choices: [
      { value: headed, label: "見出しなので、取り込まない" },
      { value: String(top), label: "お客さんなので、取り込む" },
    ],
  };
  const guess = { skip: isHeaded ? headed : String(top), ...guessColumns(isHeaded ? first : []) };
  const body = columnsBody({
    ...linksOf(o),
    isHeaded,
    values: errors.length ? sent : guess,
    errors,
    text,
    columns: [heading, ...COLUMNS.map((column) => ({ ...column, choices }))],
  });
  return page(c, o, body, statusOf(errors));
}
const columnErrors = (sent: Sent) => [
  ...errorOn("name", sent["name"] ? null : "名前の列を選んでください。"),
  ...errorOn(
    "phone",
    sent["phone"] || sent["email"] ? null : "電話番号かメールアドレスの、どちらかの列を選んでください。",
  ),
];

// ---------- 確認と結果 ----------

const FIELDS = [
  { id: "name", label: "名前" },
  { id: "phone", label: "電話番号" },
  { id: "email", label: "メールアドレス" },
  { id: "memberUntil", label: "メンバーの期限" },
] as const;
/** 直す欄は、誤りのある欄だけ。名前と電話番号が同じ人は、違うのが名前かもしれないので、名前とアドレスの欄も出す */
const fixOf = ({ row, errors, isTwin }: Checked) => {
  const hasError = (id: string) => errors.some((e) => e.field === `${row.n}-${id}`);
  const isSameName = isTwin && hasError("phone");
  return {
    n: row.n,
    who: row.name,
    errors,
    fields: FIELDS.filter(({ id }) => hasError(id) || (isSameName && id !== "memberUntil")).map(({ id, label }) => ({
      id: `${row.n}-${id}`,
      label,
      value: row[id],
    })),
  };
};
/** 書き出す CSV の 1 行。最後に、理由を付ける */
const leftOf = ({ row, errors }: Checked) => [
  ...listOf([row]).flat(),
  [...new Set(errors.map((e) => e.message))].join(" "),
];
const lineOf = ({ person: { name, phone, email, memberUntil } }: Checked, today: string) =>
  [name, phone, email, memberUntil && memberLabel(memberUntil, today)].filter(Boolean).join("　");

/** 分けた人数。done は、取り込んだ後か（後なら、入った人を数える）。どの行も、上の 3 つのどれか 1 つに入る */
function countsOf({ bad, entered, known, fresh, changed }: ReturnType<typeof sortOut>, done: boolean) {
  const [id, label, people] = done
    ? (["added", "入った人", entered] as const)
    : (["fresh", "新しく入る人", fresh] as const);
  const others = done ? known.length : known.length + entered.length;
  return [
    { id: "total", label: "表の人数", count: people.length + others + bad.length },
    { id, label, count: people.length },
    { id: "restored", label: `${label}のうち、電話番号の先頭の 0 を補った人`, count: people.filter(isRestored).length },
    {
      id: "noPhone",
      label: `${label}のうち、電話番号の無い人（メールアドレスだけの登録）`,
      count: people.filter((v) => !v.person.phone).length,
    },
    { id: "known", label: "もう登録されている人（変えずに、とばします）", count: others },
    { id: "changed", label: "もう登録されている人のうち、前に取り込んだ内容と違う人", count: changed },
    { id: "bad", label: "直しが要る人（直すまで、入りません）", count: bad.length },
  ];
}
const NOT_AGREED = "名簿を使う権限があることを確かめて、印を付けてください。";

/** 送られた回の番号。形が違うか、確かめている間に取り消されていれば（その回には、もう入らない）、新しい番号 */
async function runOf(c: C, o: OpenedFacility, sent: Sent) {
  const run = z.uuid().safeParse(sent["run"]).data;
  const isUsable = run && (sent["do"] === "run" || !(await c.var.store.imports.isCanceled(o.tenant.id, run)));
  return isUsable ? run : crypto.randomUUID();
}

/** 確かめるか、取り込んで（do が run）、その分の画面を出す */
async function partPage(c: C, o: OpenedFacility, sent: Sent) {
  const store = c.var.store.imports;
  const rows = sentRows(sent);
  if (rows.length > MAX_PART) return dataPage(c, o, sent["text"], errorOn("text", TOO_MANY));
  if (!rows.length) return dataPage(c, o, sent["text"], errorOn("text", NOBODY));
  const checked = checkRows(rows, sent["seen"]);
  const good = peopleOf(checked);
  const isRun = sent["do"] === "run";
  const agreed = sent["agreed"] === "1";
  const errors = errorOn("agree", isRun && !agreed ? NOT_AGREED : null);
  const done = isRun && agreed;
  const run = await runOf(c, o, sent);
  const runs = [run, ...(sent["earlier"] ?? "").split(",").filter((id) => id !== run)];
  if (done) await store.add(o.tenant.id, runs, good, staffActor(c, o));
  const found = await store.registered(o.tenant.id, runs, readable(checked));
  const sorted = sortOut(checked, found, runs);
  const { bad, fresh, different } = sorted;
  const href = `${topOf(o)}/import/runs/${run}`;
  // 入れたのに入っていなければ、その回は、もう取り消してある
  if (done && fresh.length) return c.redirect(href);
  const today = dateOf(new Date());
  const body = partBody({
    ...linksOf(o),
    back: `${topOf(o)}/customers`,
    run: { id: run, href },
    done,
    agreed,
    errors,
    part: {
      rows: toCsv(listOf(rows)),
      seen: seenOf(good),
      known: seenOf(sorted.known.map((v) => v.person)),
      left: toCsv(bad.map(leftOf)),
      counts: countsOf(sorted, done),
      fixes: bad.map(fixOf),
      different: different.map(({ n, id }) => ({ n, href: `${topOf(o)}/customers/${id}` })),
      people: fresh.map((v) => lineOf(v, today)),
    },
  });
  return page(c, o, body, statusOf(errors));
}

/** 確かめる画面が持っている、直しが要る行を、1 つの CSV にして返す */
async function leftFile(c: C) {
  const { left } = await c.req.parseBody({ all: true });
  const rows = z.array(z.string()).catch([]).parse([left].flat());
  c.header("content-type", "text/csv; charset=utf-8");
  c.header("content-disposition", "attachment; filename=naosu.csv");
  const headings = csvFile([["行", ...FIELDS.map(({ label }) => label), "理由"]]);
  return c.body(`${headings}${rows.join("\r\n")}\r\n`);
}

imports.post(
  `${PATH}/customers`,
  managed(async (c, o) => {
    const sent = await sentValues(c);
    if (!o.fresh) return page(c, o, againBody({ ...linksOf(o), sent }), 403);
    if (sent["do"] === "left") return leftFile(c);
    if (sent["do"] === "columns") return columnsPage(c, o, sent);
    const errors = sent["rows"] === undefined ? columnErrors(sent) : [];
    if (errors.length) return columnsPage(c, o, sent, errors);
    return partPage(c, o, sent);
  }),
);

/** 取り込みの途中で、新しいタブで本人を確かめ直した人を、元のタブに戻す */
imports.get(
  `${PATH}/confirmed`,
  managed((c, o) => {
    const body = messageBody({
      heading: "本人の確認ができました",
      text: "このタブを閉じて、取り込みの画面に戻り、「続ける」を押してください。",
      href: `${topOf(o)}${NEXT}`,
      link: "はじめから取り込む",
    });
    return page(c, o, body);
  }),
);

// ---------- 取り込んだ回 ----------

const RUN = `${PATH}/runs/:runId`;
const onRun = (run: (c: C, o: OpenedFacility, id: string) => Response | Promise<Response>) => (c: C) => {
  const id = z.uuid().safeParse(c.req.param("runId")).data;
  const next = id ? `/import/runs/${id}` : NEXT;
  return managed((c, o) => (id ? run(c, o, id) : c.notFound()), { fresh: true, next })(c);
};

imports.get(
  RUN,
  onRun(async (c, o, id) => {
    const found = await c.var.store.imports.find(o.tenant.id, id);
    const { count = 0, canceled = false } = found ?? {};
    const kept = canceled ? count : (found?.kept ?? 0);
    const keptText = (verb: string) =>
      kept ? `取り込んだ後に直した人と、予約か申し込みなどのある人の ${kept} 人は、${verb}。` : "";
    const body = runBody({
      heading: canceled ? "この回は、取り消しました" : `${found ? formatJst(found.createdAt) : "いま"}の取り込み`,
      texts: canceled
        ? [keptText("残しました") || "この回で入った人は、もういません。"]
        : [
            `この回で入ったのは、${count} 人です。取り消すと、${count - kept} 人を消します。${keptText("残します")}元には戻せません。`,
            "この後に、ほかの表も取り込んでいると、その表で「もう登録されている人」としてとばした人も、この回で入っていれば消えます。取り消した後に、その表をもう一度取り込んでください。",
          ],
      count,
      action: canceled ? null : `${topOf(o)}/import/runs/${id}`,
      back: `${topOf(o)}${NEXT}`,
    });
    return page(c, o, body);
  }),
);

imports.post(
  RUN,
  onRun(async (c, o, id) => {
    await c.var.store.imports.cancel(o.tenant.id, id, staffActor(c, o));
    return c.redirect(`${topOf(o)}/import/runs/${id}`);
  }),
);
