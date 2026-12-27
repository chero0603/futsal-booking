// 他社から移すお客さんの名簿の読み方（docs/booking-staff.md「取り込み」）。表の行の分け方は、画面のスクリプト
// （src/client/import-rules.client.js）も同じ。両者が同じ結果になることは test/import.test.ts が確かめる
import type { CustomerContent } from "./customer.ts";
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

/** 式として動く文字（全角も）。表計算ソフトは、これで始まる値を式として計算する */
const FORMULA = "[=+\\-@＝＋－＠]";
const ESCAPED = new RegExp(`^'(?=${FORMULA})`);
const UNESCAPED = new RegExp(`^(?=${FORMULA})`);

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

/** 貼り付けたもの（タブ区切り）か、CSV（カンマ区切り）を、行と値に分ける。toCsv が付けた「'」は外す */
export function readTable(sent: string) {
  const text = `${sent.replace(/\r\n?/g, "\n")}\n`;
  const rules = isTabbed(text) ? TABBED : COMMAS;
  return recordsOf(text, rules).map((record) =>
    [...(rules.mark + record.slice(0, -1)).matchAll(rules.cells)].map(([, quoted, plain]) =>
      String(quoted?.replaceAll('""', '"') ?? plain)
        .replace(ESCAPED, "")
        .trim(),
    ),
  );
}

/** CSV にする。式として動く文字で始まる値には、「'」を付けて、ただの文字にする */
export const toCsv = (rows: string[][]) =>
  rows.map((cells) => cells.map((v) => `"${v.replace(UNESCAPED, "'").replaceAll('"', '""')}"`).join(",")).join("\r\n");

/** 表計算ソフトで、文字化けせずに開ける CSV のファイル */
export const csvFile = (rows: string[][]) => `\uFEFF${toCsv(rows)}\r\n`;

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
 * 見出しの全体が words のとき（後ろに番号が付いてもよい）。一部だけで選ぶと、緊急連絡先・代表者の電話・ポイントの期限など、本人のものではない
 * 列を選び、ほかの人にメールを送ってしまう。はっきりしない見出しは選ばず、画面で選んでもらう
 */
const heading = (words: string) => new RegExp(`^(${words})\\d?$`);
const WHO = "(お客様?|顧客|会員|ご?本人|customer|member)の?[おご]?";
/** 本人のものだと書いてある見出しを、先に選ぶ */
const ownOf = (words: string) => [heading(`${WHO}(${words})`), heading(`[おご]?(${words})`)];
const contactOf = (words: string) => [...ownOf(words), heading(`[おご]?(連絡先|登録)(${words})`)];

const FULL_NAME = ownOf("氏名|姓名|fullname");
const NAME = [heading(`${WHO}(名|名前|name)`), heading("お?(名前|name)")];
/** 姓の列の見出しの終わりと、対になる名の列の見出しの終わり */
const FAMILY_NAMES = [
  { family: ["姓", "氏"], given: ["名"] },
  { family: ["苗字", "名字"], given: ["名", "名前"] },
  { family: ["lastname", "familyname"], given: ["firstname", "givenname"] },
];
/** 姓の列の見出しの始まり */
const FAMILY_OWNER = new RegExp(`^(${WHO}|お?名前|氏名)?$`);
const NUMBER = "(番号|number|no)?";
/** 電話番号が 2 つあれば、携帯のほう */
const PHONE = [
  ...contactOf(`(携帯|mobile)(電話|phone)?${NUMBER}|(電話|tel)${NUMBER}\\d?携帯`),
  ...contactOf(`(自宅)?(電話|tel|phone)${NUMBER}(自宅)?`),
];
const EMAIL = contactOf("(携帯|pc)?(e?(メール|mail)(アドレス|address)?|メアド|アドレス)(携帯|pc)?");
const UNTIL = "(契約|有効)?(期限|満了)(終了)?日?|(契約|有効)(期間)?終了日";
const MEMBER_UNTIL = [heading(`(${WHO}|メンバーの?)(証の?)?(${UNTIL}|(期間)?終了日)`), heading(UNTIL)];

/** 見出しから、記号と空白、全角・半角の違い、「（必須）」などを除く */
const plainHeading = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, "")
    .replace(/漢字|必須|任意/g, "");

/** texts のうち、headings の前のものから探して、はじめに当たったもの */
const firstOf = (headings: RegExp[], texts: string[]) =>
  headings.map((words) => texts.find((text) => words.test(text))).find((text) => text);

/** 姓の列なら、同じ書き方で対になる名の列の見出し（姓と名、お客様姓とお客様名、苗字と名前など） */
function givenNamesFor(text: string) {
  for (const { family, given } of FAMILY_NAMES) {
    const end = family.find((name) => text.endsWith(name));
    const owner = text.slice(0, -(end?.length ?? 0));
    if (end && FAMILY_OWNER.test(owner)) return given.map((name) => owner + name);
  }
  return null;
}

/** 名前の列の見出し。姓の列があれば、対になる名の列の見出しも付ける。無いか、はっきりしなければ空 */
function namesIn(texts: string[]) {
  const full = firstOf(FULL_NAME, texts);
  if (full) return [full];
  const families = texts.flatMap((family) => {
    const names = givenNamesFor(family);
    return names ? [{ family, given: names.find((name) => texts.includes(name)) }] : [];
  });
  // 姓の列だけを選ぶと、名前が姓だけになる
  if (!families.length) return [firstOf(NAME, texts)];
  return families.flatMap(({ family, given }) => (given ? [family, given] : []));
}

/** 見出しから選んだ、COLUMNS の列の番号（0 から）。無いか、はっきりしなければ空 */
export function guessColumns(first: string[]): Record<(typeof COLUMNS)[number]["id"], string> {
  const texts = first.map(plainHeading);
  /** 同じ見出しが 2 つあれば、どちらか分からない */
  const at = (text = "") =>
    text && texts.indexOf(text) === texts.lastIndexOf(text) ? String(texts.indexOf(text)) : "";
  const [name, givenName] = namesIn(texts);
  const isSure = at(name) && (at(givenName) || !givenName);
  return {
    name: isSure ? at(name) : "",
    givenName: isSure ? at(givenName) : "",
    phone: at(firstOf(PHONE, texts)),
    email: at(firstOf(EMAIL, texts)),
    memberUntil: at(firstOf(MEMBER_UNTIL, texts)),
  };
}

/** 連絡先が入っている値（「090-1111-1111（携帯）」のように、ほかの文字が付いていても） */
const hasContact = (value: string) => /[@＠]/.test(value) || /\d{9}/.test(normalizeField("phone", value));
const HEADINGS = [...FULL_NAME, ...NAME, ...PHONE, ...EMAIL, ...MEMBER_UNTIL];
/** 本人のものか分からず、はじめからは選ばない列の見出しの終わり（代表者名など） */
const OTHER_HEADING = /(氏名|者名|名前|電話番号|アドレス|name|phone|email)$/;
/**
 * 1 行目が見出しか。連絡先が入っているか、見出しの言葉が 1 つも無ければ、もう 1 人目とする（見落とさないように）。列をはじめから選べたかでは
 * 決めない
 */
export const hasHeadings = (first: string[]) =>
  !first.some(hasContact) &&
  first
    .map(plainHeading)
    .some((text) => OTHER_HEADING.test(text) || givenNamesFor(text) || HEADINGS.some((words) => words.test(text)));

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
