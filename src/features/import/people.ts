// 名簿のうち、1 回に確かめる分（100 人まで）を読む。画面の欄で持ち回る値は、送られてくるたびに、ここで確かめ直す
import { bareName } from "../../domain/customer.ts";
import { normalizeField } from "../../domain/fields.ts";
import { type Imported, isoDay, restoreZero, sameFinder } from "../../domain/import.ts";
import type { C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { CUSTOMER_RULES } from "../../http/forms.ts";
import { lineError, type Sent, sentRows } from "./sheet.ts";

const ITEMS = ["name", "phone", "email", "memberUntil"] as const;
type Item = (typeof ITEMS)[number];
/** 表の n 行目の人。値は、表に書いてあるまま */
export type Row = { n: string } & Record<Item, string>;

/** 送られた行（画面の欄で持ち回るものは、listOf で書いたもの） */
export const peopleRows = (sent: Sent) =>
  sentRows(
    sent,
    ITEMS,
    (n, of): Row => ({
      n,
      name: of("name"),
      phone: of("phone"),
      email: of("email"),
      memberUntil: of("memberUntil"),
    }),
  );
export const listOf = (rows: Row[]) => rows.map((row) => [row.n, ...ITEMS.map((id) => row[id])]);

/** 名前と連絡先の列を選んでいない誤り */
export const contactColumns = (sent: Sent) => [
  ...errorOn("name", sent["name"] ? null : "名前の列を選んでください。"),
  ...errorOn(
    "phone",
    sent["phone"] || sent["email"] ? null : "電話番号かメールアドレスの、どちらかの列を選んでください。",
  ),
];

const NO_CONTACT = "電話番号かメールアドレスの、どちらかを入力してください。";
const CONTACT = ["name", "phone", "email"] as const;
type Contact = { n: string } & Record<(typeof CONTACT)[number], string>;
/** 連絡先が 1 つも無いか。誤りは、電話番号の欄だけに付く（readContact）ので、画面では、メールアドレスの欄も、いっしょに出す */
export const isLost = ({ phone, email }: { phone: string; email: string | null }) => !phone && !email;
/**
 * 名前と連絡先を、お客さんの画面と同じ決まりで読む。電話番号だけは、メールアドレスがあれば、無くてもよい。どちらも無ければ、同じ誤りが 2 つ
 * 並ばないように、電話番号の欄だけに付ける。無い連絡先は空
 */
export function readContact(row: Contact) {
  const person: Contact = {
    n: row.n,
    name: CUSTOMER_RULES.name.normalize(row.name),
    phone: CUSTOMER_RULES.phone.normalize(restoreZero(row.phone)),
    email: CUSTOMER_RULES.email.normalize(row.email),
  };
  const noPhone = isLost(person) ? NO_CONTACT : null;
  const errors = CONTACT.flatMap((id) => {
    const problem = id === "phone" && !person.phone ? noPhone : CUSTOMER_RULES[id].problem(person[id]);
    return lineError(row.n, id, problem);
  });
  return { person, errors };
}
/** 表計算ソフトで消えた、電話番号の先頭の 0 を補ったか。phone は、表に書いてあるまま */
export const isRestored = (phone: string, person: Pick<Contact, "phone">) =>
  person.phone !== normalizeField("phone", phone);

/** 確かめた行。errors が無ければ、person を入れられる。isTwin は、誤りが、表の前の方の人と同じことだけか */
export type Checked = { row: Row; person: Imported; errors: FieldError[]; isTwin: boolean };

function readRow(row: Row): Checked {
  const { person, errors } = readContact(row);
  const { normalize, problem } = CUSTOMER_RULES.memberUntil;
  const memberUntil = normalize(isoDay(row.memberUntil));
  return {
    row,
    person: { ...person, email: person.email || null, memberUntil: memberUntil || null },
    errors: [...errors, ...lineError(row.n, "memberUntil", problem(memberUntil))],
    isTwin: false,
  };
}

const ONE_ONLY = "同じ人なら、このままで、1 人だけ入ります。";
/** その行が、同じ表の at 行目の人と同じだという誤り。byEmail は、アドレスが同じか（違えば、名前と電話番号が同じ） */
const twinError = (n: string, at: string, byEmail: boolean) =>
  lineError(
    n,
    byEmail ? "email" : "phone",
    `${at} 行目の人と、${byEmail ? "メールアドレス" : "名前と電話番号"}が同じです。${ONE_ONLY}`,
  );

/** 表の前の分から渡された人（seenOf で書いた行） */
export const seenIn = (lines: string[]) =>
  lines.map((line) => {
    const [n = "", phone = "", name = "", email = ""] = line.split("\t");
    return { n, phone, name, email };
  });
/**
 * 行を 1 つずつ確かめる。seen は、表の前の方にいた人（seenOf で書いたもの）。同じ 500 行の人と、それより前の、取り込む前から登録されていた人
 * （前の回で入った人は、DB で分かる）
 */
export function checkRows(rows: Row[], seen = ""): Checked[] {
  const twinOf = sameFinder();
  for (const person of seenIn(seen.split("\n"))) twinOf(person);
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
export const seenOf = (good: Omit<Imported, "memberUntil">[]) =>
  good.map(({ n, phone, name, email }) => [n, phone, bareName(name), email ?? ""].join("\t")).join("\n");

/** 同じ電話番号の人がもういる人（sharing）が、1 人でもいるときに出す文（"near" の数が 0 なら隠す） */
export const NEAR_NOTE = {
  id: "near",
  text: "同じ電話番号の人がもういても、名前などが違えば、別の人として足します。同じ人なら、取り込んだ後に、お客さんの画面で、1 人にまとめてください。",
};
/**
 * これから足す人のうち、同じ電話番号の人がもういる人の行目と、だれがもういるかの文。番号は、家族やチームで使うことがあり、それだけでは同じ人と
 * 決めないので（docs/booking-staff.md「同じ人の見分け方」）、知らせるだけにする
 */
export async function sharing(c: C, tenantId: string, runs: string[], people: { n: string; phone: string }[]) {
  const found = people.length ? await c.var.store.imports.samePhone(tenantId, runs, people) : [];
  return new Map(found.map(({ n, name, others }) => [n, `もういる人：${name}${others ? ` ほか ${others} 人` : ""}`]));
}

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
