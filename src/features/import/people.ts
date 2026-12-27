// 名簿のうち、1 回に確かめる分（100 人まで）を読む。画面の欄で持ち回る値は、送られてくるたびに、ここで確かめ直す
import { bareName } from "../../domain/customer.ts";
import { normalizeField } from "../../domain/fields.ts";
import { type Imported, isoDay, readRows, readTable, restoreZero, sameFinder } from "../../domain/import.ts";
import type { C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { CUSTOMER_RULES } from "../../http/forms.ts";

const ITEMS = ["name", "phone", "email", "memberUntil"] as const;
type Item = (typeof ITEMS)[number];
/** 表の n 行目の人。値は、表に書いてあるまま */
export type Row = { n: string } & Record<Item, string>;
type Sent = Record<string, string>;

/**
 * 貼り付けた表の、選んだ列（sent の、列の番号）の値。見出しまでの skip 行と、空の行は除く。スクリプトが分けて送る続きの行は、表の first 行目から
 */
function pickRows(sent: Sent): Row[] {
  const skip = Number(sent["skip"]);
  const first = Number(sent["first"] ?? skip + 1);
  return readTable(sent["text"] ?? "")
    .slice(skip)
    .flatMap((cells, i) => {
      const at = (id: string) => (sent[id] ? (cells[Number(sent[id])] ?? "") : "");
      const name = [at("name"), at("givenName")].filter(Boolean).join(" ");
      const row = { n: `${first + i}`, name, phone: at("phone"), email: at("email"), memberUntil: at("memberUntil") };
      return cells.some(Boolean) ? [row] : [];
    });
}
/** 確かめる画面の欄（rows。listOf で書いたもの）の行を、直す欄（id は「行目-項目」）の値で直したもの */
const keptRows = (sent: Sent): Row[] =>
  readRows(sent["rows"] ?? "").map(([n = "", ...cells]) => {
    const of = (id: Item) => sent[`${n}-${id}`]?.trim() ?? cells[ITEMS.indexOf(id)] ?? "";
    return { n, name: of("name"), phone: of("phone"), email: of("email"), memberUntil: of("memberUntil") };
  });
export const sentRows = (sent: Sent) =>
  (sent["rows"] === undefined ? pickRows(sent) : keptRows(sent)).filter(({ n }) => /^\d+$/.test(n));
export const listOf = (rows: Row[]) => rows.map((row) => [row.n, ...ITEMS.map((id) => row[id])]);

const NO_CONTACT = "電話番号かメールアドレスの、どちらかを入力してください。";

/** 確かめた行。errors が無ければ、person を入れられる。isTwin は、誤りが、表の前の方の人と同じことだけか */
export type Checked = { row: Row; person: Imported; errors: FieldError[]; isTwin: boolean };

/** 1 行を、お客さんの画面と同じ決まりで読む。電話番号だけは、メールアドレスがあれば、無くてもよい */
function readRow(row: Row): Checked {
  const read = (id: Item, value: string) => CUSTOMER_RULES[id].normalize(value);
  const person = {
    n: row.n,
    name: read("name", row.name),
    phone: read("phone", restoreZero(row.phone)),
    email: read("email", row.email),
    memberUntil: read("memberUntil", isoDay(row.memberUntil)),
  };
  const isLost = !person.phone && !person.email;
  const errors = ITEMS.flatMap((id) => {
    const problem = id === "phone" && !person.phone ? null : CUSTOMER_RULES[id].problem(person[id]);
    const message = isLost && (id === "phone" || id === "email") ? NO_CONTACT : problem;
    return errorOn(`${row.n}-${id}`, message && `${row.n} 行目：${message}`);
  });
  const { email, memberUntil } = person;
  return { row, person: { ...person, email: email || null, memberUntil: memberUntil || null }, errors, isTwin: false };
}

const ONE_ONLY = "同じ人なら、このままで、1 人だけ入ります。";
/** その行が、同じ表の at 行目の人と同じだという誤り。byEmail は、アドレスが同じか（違えば、名前と電話番号が同じ） */
const twinError = (n: string, at: string, byEmail: boolean) =>
  errorOn(
    `${n}-${byEmail ? "email" : "phone"}`,
    `${n} 行目：${at} 行目の人と、${byEmail ? "メールアドレス" : "名前と電話番号"}が同じです。${ONE_ONLY}`,
  );

/**
 * 行を 1 つずつ確かめる。seen は、表の前の方にいた人（seenOf で書いたもの）。同じ 500 行の人と、それより前の、取り込む前から登録されていた人
 * （前の回で入った人は、DB で分かる）
 */
export function checkRows(rows: Row[], seen = ""): Checked[] {
  const twinOf = sameFinder();
  for (const line of seen.split("\n")) {
    const [n = "", phone = "", name = "", email = ""] = line.split("\t");
    twinOf({ n, phone, name, email });
  }
  return rows.map((row) => {
    const checked = readRow(row);
    const { person, errors } = checked;
    const email = person.email ?? "";
    const twin = errors.length ? null : twinOf({ ...person, name: bareName(person.name), email });
    if (!twin) return checked;
    return { ...checked, errors: twinError(row.n, twin.n, email !== "" && email === twin.email), isTwin: true };
  });
}
/** 入れられる人 */
export const peopleOf = (checked: Checked[]) => checked.flatMap((v) => (v.errors.length ? [] : [v.person]));
/** 値が正しい人（表の前の方の人と同じ人も。もう入っているかもしれないので、DB で確かめる） */
export const readable = (checked: Checked[]) =>
  checked.flatMap((v) => (v.errors.length && !v.isTwin ? [] : [v.person]));
/** 入れられる人を、表の次の分を確かめるときに渡す形にする（空白を除いた名前と連絡先には、タブも改行も入らない） */
export const seenOf = (good: Imported[]) =>
  good.map(({ n, phone, name, email }) => [n, phone, bareName(name), email ?? ""].join("\t")).join("\n");

/** 表計算ソフトで消えた、電話番号の先頭の 0 を補ったか */
export const isRestored = ({ row, person }: Checked) => person.phone !== normalizeField("phone", row.phone);

type Registered = Awaited<ReturnType<C["var"]["store"]["imports"]["registered"]>>[number];
/** 取り込んだ人の ID（回-行目）から、行目を引く。会員の行にまとまった人は、ほかの ID になっているので、null */
const lineOf = ({ id, importId }: Registered) =>
  importId && id.startsWith(`${importId}-`) ? id.slice(importId.length + 1) : null;

type Place = { place: "bad" | "entered" | "known" | "fresh"; line?: string; staleId?: string | null };
/**
 * 確かめた行が、もう登録されている人（own。いなければ undefined）と比べて、どれか。runs は、同じ表を取り込んだ回（この回が先頭。前の回は、
 * 前の方の 500 行か、列を選び直す前の、同じ行）
 * - bad: 直しが要る。同じ表の別の行（line 行目）の人が、もう入っているときも含める
 * - entered: この回で入った（前の方の行を後から直して、同じ人になっても、入ったまま）
 * - known: ほかで、もう登録されている
 * - fresh: まだ登録されていない
 */
function placeOf({ row, errors, isTwin }: Checked, own: Registered | undefined, runs: string[]): Place {
  const line = own && runs.includes(own.importId ?? "") ? lineOf(own) : null;
  const isOwnLine = line === row.n;
  if (errors.length && !(isTwin && isOwnLine)) return { place: "bad" };
  if (!own) return { place: "fresh" };
  if (line && !isOwnLine) return { place: "bad", line };
  // その行の人が、いま送られた内容と違うまま、もう入っているか
  const isStale = isOwnLine && !own.isSame;
  return { place: own.importId === runs[0] ? "entered" : "known", staleId: isStale ? own.id : null };
}

/**
 * 確かめた行を、もう登録されている人（found）と比べて分ける（placeOf）。different は、この回でもう入っていて、いま送られた内容と違う人
 * （返事が届かなかった後に、直して送り直したときなど）と、そのお客さんの ID。changed は、前の回でもう入っていて、内容の違う人数
 */
export function sortOut(checked: Checked[], found: Registered[], runs: string[]) {
  const registered = new Map(found.map((v) => [v.n, v]));
  const sorted: Record<Place["place"], Checked[]> = { bad: [], entered: [], known: [], fresh: [] };
  const different: { n: string; id: string }[] = [];
  let changed = 0;
  for (const v of checked) {
    const { n } = v.row;
    const own = registered.get(n);
    const { place, line, staleId } = placeOf(v, own, runs);
    sorted[place].push(line ? { ...v, errors: twinError(n, line, own?.byEmail ?? false), isTwin: true } : v);
    if (staleId && place === "entered") different.push({ n, id: staleId });
    if (staleId && place === "known") changed += 1;
  }
  return { ...sorted, different, changed };
}
