// 他社から移すお客さんの名簿の読み方（docs/booking-staff.md「取り込み」）。表の行の分け方は、画面のスクリプト
// （src/client/import-rules.client.js）も同じ。両者が同じ結果になることは test/import.test.ts が確かめる
import { csvFile, givenCell, plainCell } from "./csv.ts";
import { type CustomerContent, EXPORTED_HEADINGS } from "./customer.ts";
import { normalizeField } from "./fields.ts";

/** 1 回の処理で確かめて、入れられる人数（Worker の CPU の上限に収めるため）。スクリプトは、これを超えないように分けて送る */
export const MAX_PART = 100;

/** 1 行目（空の行は除く）に、引用符で囲んでいないタブがあれば、表計算ソフトから貼り付けたもの。無ければ CSV */
const isTabbed = (text: string) => /^\n*(?:"[^"]*"|[^"\n]|"(?=\t))*?\t/.test(text);
/**
 * 行と値の分け方。引用符で囲んだ値の中の改行では、行を分けない。閉じていない引用符は、ただの文字とする。貼り付けたものは、値に「"」が
 * 1 つだけ入っていてもそのまま出てくる（「同上」の意味など）。離れた行の「"」までを 1 つの値と読むと、間の人が消えるので、囲みの中に
 * タブを許さず、recordsOf でも確かめる
 */
const TABBED = {
  mark: "\t",
  records: /(?:(?<![^\t\n])"(?:[^"\t]|"")*"(?=[\t\n])|[^\n])*\n/g,
  cells: /\t(?:"((?:[^"\t]|"")*)"(?=\t|$)|([^\t]*))/g,
};
const COMMAS = {
  mark: ",",
  records: /(?:(?<![^,\n])"(?:[^"]|"")*"(?=[,\n])|[^\n])*\n/g,
  cells: /,(?:"((?:[^"]|"")*)"(?=,|$)|([^,]*))/g,
};

const LINES = /(?<=\n)/;
const widthOf = (row: string) => row.split("\t").length;
/** 表の行（改行も付いたまま） */
function recordsOf(text: string, { mark, records }: typeof TABBED) {
  const all = [...text.matchAll(records)].map(([record]) => record);
  if (mark === ",") return all;
  // 貼り付けた表は、どの行も列の数が同じ。それより多い行は、行の終わりの「"」と次の行の始まりの「"」を囲みと読んで、2 人をつなげて
  // いるので、列の数を超えない所で分け直す。列の数は、途中に改行の無い行で数える（無ければ、分けない）
  const width = all.reduce((max, record) => (/^.*\t.*\n$/.test(record) ? Math.max(max, widthOf(record)) : max), 0);
  if (!width) return all;
  return all.flatMap((record) =>
    record.split(LINES).reduce<string[]>((rows, line) => {
      const joined = (rows.at(-1) ?? "") + line;
      return widthOf(joined) > width ? [...rows, line] : [...rows.slice(0, -1), joined];
    }, []),
  );
}

/** 貼り付けたもの（タブ区切り）か、CSV（カンマ区切り）を、行と値に分ける。値は、書いてあるまま */
function cellsOf(sent: string) {
  const text = `${sent.replace(/\r\n?/g, "\n")}\n`;
  const rules = isTabbed(text) ? TABBED : COMMAS;
  return recordsOf(text, rules).map((record) =>
    [...(rules.mark + record.slice(0, -1)).matchAll(rules.cells)].map(([, quoted, plain]) =>
      String(quoted?.replaceAll('""', '"') ?? plain),
    ),
  );
}

/** 直しが要る人を書き出す CSV の見出し */
export const LEFT_HEADINGS = ["行", "名前", "電話番号", "メールアドレス", "メンバーの期限", "理由"];
/** はじめの行の見出しから、このサービスで書き出した CSV と分かるか。表計算ソフトで列を足したり、並べ替えたりしていてもよい */
const isWritten = (first: string[] | undefined) =>
  [EXPORTED_HEADINGS, LEFT_HEADINGS].some((headings) => headings.every((text) => first?.includes(text)));

/** 取り込む表を読む。このサービスで書き出した CSV なら、値を元に戻す。ほかの表の値は、別の人のものに変えないように読む（csv.ts の givenCell） */
export function readTable(sent: string) {
  const table = cellsOf(sent);
  const isOurs = isWritten(table.find((cells) => cells.some((cell) => cell.trim())));
  const plain = isOurs ? plainCell : givenCell;
  return table.map((cells) => cells.map((cell) => plain(cell).trim()));
}
/** toCsv で書いた行（見出しは無い。確かめる画面の欄で持ち回る）を読む */
export const readRows = (rows: string) => cellsOf(rows).map((cells) => cells.map((cell) => plainCell(cell).trim()));

/** ひな形（/assets/customers.csv）。見出しだけ */
export const CUSTOMERS_CSV = csvFile([["名前", "電話番号", "メールアドレス", "メンバーの期限"]]);

// ---------- 列 ----------

/** 表から使う列 */
export const COLUMNS = [
  { id: "name", label: "名前" },
  { id: "givenName", label: "名（姓と名の列が分かれているとき）" },
  { id: "phone", label: "電話番号" },
  { id: "email", label: "メールアドレス" },
  { id: "memberUntil", label: "メンバーの期限" },
] as const;

/**
 * はじめから選ぶ見出し（plainHeading で、記号などを除いた全体が、これと同じもの）。前のものほど先に選ぶ。ここに無い見出しは、緊急連絡先・
 * 代表者の電話・ポイントの期限など、本人のものではないことがあり、ほかの人にメールを送ってしまうので、画面で選んでもらう
 */
const FULL_NAME = ["氏名", "ご氏名", "姓名", "お客様氏名", "会員氏名", "fullname"];
const NAME = ["名前", "お名前", "お客様名", "顧客名", "会員名", "name"];
const MOBILE = ["携帯電話番号", "携帯電話", "携帯番号", "携帯", "mobile"];
const PHONE = [...MOBILE, "電話番号", "お電話番号", "電話番号1", "電話", "tel", "phonenumber", "phone"];
const EMAIL = ["メールアドレス", "emailaddress", "eメール", "email", "メール", "mail"];
const MEMBER_UNTIL = ["メンバーの期限", "会員期限", "会員有効期限", "有効期限"];
/** 姓の列と、対になる名の列 */
const NAME_PAIRS = [
  { family: "姓", given: "名" },
  { family: "氏名姓", given: "氏名名" },
  { family: "お名前姓", given: "お名前名" },
  { family: "lastname", given: "firstname" },
  { family: "familyname", given: "givenname" },
];
/** 姓の列かもしれない見出し。あれば、「名前」の列に、名だけが入っているかもしれない */
const FAMILY_NAME = /姓|苗字|名字|氏(?!名)|surname|lastname|familyname/;

/** 見出しから、記号と空白、全角・半角の違い、「（必須）」などを除く */
const plainHeading = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, "")
    .replace(/漢字|必須|任意/g, "");

/** 見出しから選んだ、COLUMNS の列の番号（0 から）。無いか、はっきりしなければ空 */
export function guessColumns(first: string[]): Record<(typeof COLUMNS)[number]["id"], string> {
  const texts = first.map(plainHeading);
  /** headings のうち、はじめに見つかったものの列。同じ見出しが 2 つあれば、どちらか分からない */
  const at = (headings: string[]) => {
    const found = headings.find((text) => texts.includes(text)) ?? "";
    return found && texts.indexOf(found) === texts.lastIndexOf(found) ? String(texts.indexOf(found)) : "";
  };
  const pair = at(FULL_NAME) ? undefined : NAME_PAIRS.find(({ family, given }) => at([family]) && at([given]));
  const isSplit = texts.some((text) => FAMILY_NAME.test(text));
  return {
    name: at(pair ? [pair.family] : isSplit ? FULL_NAME : [...FULL_NAME, ...NAME]),
    givenName: pair ? at([pair.given]) : "",
    phone: at(PHONE),
    email: at(EMAIL),
    memberUntil: at(MEMBER_UNTIL),
  };
}

const NAME_HEADINGS = [...FULL_NAME, ...NAME, ...NAME_PAIRS.map(({ family }) => family)];
/** 1 行目が見出しらしいか（名前の列の見出しがあるか）。はじめの選択に使うだけで、画面で選び直せる */
export const hasHeadings = (first: string[]) => first.map(plainHeading).some((text) => NAME_HEADINGS.includes(text));

// ---------- 値 ----------

/** 表計算ソフトで消えた、電話番号の先頭の 0 を補う */
export const restoreZero = (phone: string) => normalizeField("phone", phone).replace(/^(?=([1-9]|[5-9]0)\d{8}$)/, "0");

/**
 * 日付（2027/3/31・2027年3月31日(水)・2027.3.31 と、後ろに時刻の付いたもの）を 2027-03-31 の形にする。ほかの形（期間など）は、読み違えない
 * ように、そのまま返す
 */
export const isoDay = (text: string) =>
  text
    .normalize("NFKC")
    .trim()
    .replace(
      /^(\d{4})\D(\d\d?)\D(\d\d?)日?(\([日月火水木金土]\))?([ T]\d\d?:\d\d(:\d\d)?)?$/,
      (_, year: string, month: string, day: string) => [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-"),
    );

/** 確かめ終わった、表の n 行目の人。電話番号が無ければ空 */
export type Imported = CustomerContent & { n: string };

/** 表の n 行目の人の、見分けるのに使う値（名前は空白を除く。無い連絡先は空） */
type Seen = { n: string; phone: string; name: string; email: string };
/**
 * 表の中の同じ人を見つける（docs/booking-staff.md「同じ人の見分け方」。infra/db/customers.ts の registeredRow と同じ決まり）。返した関数に、
 * 表の上から順に人を渡すと、前に渡した中に同じ人がいればその人を、いなければ null を返す
 */
export function sameFinder() {
  const found = new Map<string, Seen>();
  return (person: Seen) => {
    const { phone, name, email } = person;
    const contact = phone && `${phone} ${name}`;
    const near = found.get(contact);
    const twin = found.get(email) ?? (email && near?.email ? undefined : near);
    if (twin) return twin;
    for (const key of [contact, email]) if (key && !found.has(key)) found.set(key, person);
    return null;
  };
}
