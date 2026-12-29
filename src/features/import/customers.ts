// お客さんの名簿の取り込み（docs/booking-staff.md「取り込み」）。行の確かめ方は people.ts
import { toCsv } from "../../domain/csv.ts";
import { memberLabel } from "../../domain/customer.ts";
import { COLUMNS, guessColumns, hasHeadings } from "../../domain/import.ts";
import { dateOf } from "../../domain/jst.ts";
import { ERASE_NOTE } from "../../domain/retention.ts";
import { staffActor } from "../../http/actor.ts";
import { lineField } from "../../http/views/fields.ts";
import {
  type Checked,
  checkRows,
  contactColumns,
  isLost,
  isRestored,
  listOf,
  NEAR_NOTE,
  peopleOf,
  peopleRows,
  readable,
  type Row,
  seenOf,
  sharing,
  sortOut,
} from "./people.ts";
import { reasonOf, type SheetOf } from "./sheet.ts";

const FIELDS = [
  { id: "name", label: "名前" },
  { id: "phone", label: "電話番号" },
  { id: "email", label: "メールアドレス" },
  { id: "memberUntil", label: "メンバーの期限" },
] as const;
/**
 * 直す欄は、誤りのある欄だけ。連絡先が無い人は、メールアドレスの欄も出す。名前と電話番号が同じ人は、違うのが名前かもしれないので、名前と
 * アドレスの欄も出す
 */
const fixOf = ({ row, person, errors, isTwin }: Checked) => {
  const hasError = (id: string) => errors.some((e) => e.field === `${row.n}-${id}`);
  const isSameName = isTwin && hasError("phone");
  const isShown = (id: string) =>
    hasError(id) || (isSameName && id !== "memberUntil") || (isLost(person) && id === "email");
  return {
    n: row.n,
    who: row.name,
    errors,
    fields: FIELDS.filter(({ id }) => isShown(id)).map(({ id, label }) =>
      lineField({ id: `${row.n}-${id}`, label, value: row[id], errors }),
    ),
  };
};
/** 書き出す CSV の 1 行。最後に、理由を付ける */
const leftOf = ({ row, errors }: Checked) => [...listOf([row]).flat(), reasonOf(errors)];
const lineOf = ({ person: { name, phone, email, memberUntil } }: Checked, today: string) =>
  [name, phone, email, memberUntil && memberLabel(memberUntil, today)].filter(Boolean).join("　");

/**
 * 分けた人数。done は、取り込んだ後か（後なら、入った人を数える）、near は、新しく入る人のうち、同じ電話番号の人がもういる人の数。どの行も、
 * 上の 3 つのどれか 1 つに入る
 */
function countsOf({ bad, entered, known, fresh, changed }: ReturnType<typeof sortOut>, done: boolean, near: number) {
  const [id, label, people] = done
    ? (["added", "入った人", entered] as const)
    : (["fresh", "新しく入る人", fresh] as const);
  const others = done ? known.length : known.length + entered.length;
  return [
    { id: "total", label: "表の人数", count: people.length + others + bad.length },
    { id, label, count: people.length },
    {
      id: "restored",
      label: `${label}のうち、電話番号の先頭の 0 を補った人`,
      count: people.filter(({ row, person }) => isRestored(row.phone, person)).length,
    },
    {
      id: "noPhone",
      label: `${label}のうち、電話番号の無い人（メールアドレスだけの登録）`,
      count: people.filter((v) => !v.person.phone).length,
      isRare: true,
    },
    { id: "near", label: `${label}のうち、同じ電話番号の人が、もういる人`, count: near, isRare: true },
    { id: "known", label: "もう登録されている人（変えずに、とばします）", count: others },
    {
      id: "changed",
      label: "もう登録されている人のうち、前に取り込んだ内容と違う人",
      count: changed,
      isRare: true,
    },
    { id: "bad", label: "直しが要る人（直すまで、入りません）", count: bad.length },
  ];
}

export const customers: SheetOf<Row> = {
  path: "customers",
  menu: "/customers",
  lacks: () => null,
  groupsOf: () => [],
  words: {
    title: "お客さんの名簿を取り込む",
    unit: "人",
    one: "人",
    about: "名簿",
    table: "名簿",
    row: "お客さん",
    hint: "エクセルなどの表で、見出しの行から最後の行までを選んでコピーし、下の欄に貼り付けてください。名前のほかに、電話番号かメールアドレスが要ります。",
    nothing: "取り込む人がいません。",
    consent: true,
    erased: ERASE_NOTE,
    fixing: "電話番号とメールアドレスは、どちらかがあれば、もう一方は空にできます。",
  },
  columns: COLUMNS,
  guess: guessColumns,
  isHeading: hasHeadings,
  columnErrors: contactColumns,
  headings: () => [...FIELDS.map(({ label }) => label), "理由"],
  rowsOf: peopleRows,
  nameIn: () => "",
  async partOf(c, o, { rows, sent, runs, done }) {
    const store = c.var.store.imports;
    const checked = checkRows(rows, sent["seen"]);
    const good = peopleOf(checked);
    if (done) await store.add(o.tenant.id, runs, good, staffActor(c, o));
    const found = await store.registered(o.tenant.id, runs, readable(checked));
    const sorted = sortOut(checked, found, runs);
    const { bad, fresh, different } = sorted;
    if (done && fresh.length) return null;
    const near = await sharing(
      c,
      o.tenant.id,
      runs,
      fresh.map((v) => v.person),
    );
    const today = dateOf(new Date());
    const list = `/staff/t/${o.tenant.id}/customers`;
    return {
      rows: toCsv(listOf(rows)),
      seen: seenOf(good),
      known: seenOf(sorted.known.map((v) => v.person)),
      left: toCsv(bad.map(leftOf)),
      entered: sorted.entered.map(({ row }) => row.n),
      counts: countsOf(sorted, done, near.size),
      fixes: bad.map(fixOf),
      different: different.map(({ n, id }) => ({ n, href: `${list}/${id}` })),
      notes: [NEAR_NOTE],
      options: "",
      lists: [
        {
          id: "near",
          label: "同じ電話番号の人が、もういる人を見る",
          texts: fresh.flatMap((v) => (near.has(v.row.n) ? [`${lineOf(v, today)}（${near.get(v.row.n)}）`] : [])),
        },
        { id: "", label: "新しく入る人を見る", texts: fresh.map((v) => lineOf(v, today)) },
      ],
      back: { href: list, label: "お客さんの一覧に戻る" },
    };
  },
};
