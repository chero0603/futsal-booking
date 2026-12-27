// 他社から移すお客さんの名簿の読み方（docs/booking-staff.md「取り込み」）。表の行の分け方は、画面のスクリプト
// （src/client/import-rules.client.js）も同じ。両者が同じ結果になることは test/import.test.ts が確かめる
import { bareName, type CustomerContent } from "./customer.ts";
import { isEmail } from "./email.ts";
import { normalizeField } from "./fields.ts";

/** 1 回の処理で確かめて、入れられる人数（Worker の CPU の上限に収めるため）。スクリプトは、これを超えないように分けて送る */
export const MAX_PART = 100;

/** 1 行目（空の行は除く）に、引用符で囲んでいないタブがあれば、表計算ソフトから貼り付けたもの。無ければ CSV */
const isTabbed = (text: string) => /^\n*(?:"[^"]*"|[^"\n])*?\t/.test(text);
/**
 * 行と値の分け方。引用符で囲んだ値の中の改行では、行を分けない。閉じていない引用符は、ただの文字とする。貼り付けたものは、値に「"」が
 * 1 つだけ入っていてもそのまま出てくる（「同上」の意味など）ので、囲みの中にタブを許さない（許すと、離れた行の「"」までを 1 つの値と
 * 読んで、間の人が消える）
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

/** 貼り付けたもの（タブ区切り）か、CSV（カンマ区切り）を、行と値に分ける。toCsv が付けた「'」は外す */
export function readTable(sent: string) {
  const text = `${sent.replace(/\r\n?/g, "\n")}\n`;
  const { mark, records, cells } = isTabbed(text) ? TABBED : COMMAS;
  return [...text.matchAll(records)].map(([record]) =>
    [...(mark + record.slice(0, -1)).matchAll(cells)].map(([, quoted, plain]) =>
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

const MAIL = "(メール|mail)";
/**
 * 表から使う列。headings は、見出し（空白と、全角・半角の違いを除いたもの）がこれに当たれば、はじめから選んでおく。前のものほど先に選ぶ
 * （電話番号が 2 つあれば、携帯のほう）
 */
export const COLUMNS = [
  {
    id: "name",
    label: "名前",
    headings: [/(名前|[氏姓]名|客様名|顧客名|会員名)(\(漢字\))?$/, /^(姓(\(漢字\))?|name)$/],
  },
  { id: "givenName", label: "名（姓と名の列が分かれているとき）", headings: [/^名(\(漢字\))?$/] },
  {
    id: "phone",
    label: "電話番号",
    headings: [new RegExp(`^(?!.*${MAIL}).*(携帯|mobile)`), new RegExp(`^(?!.*${MAIL}).*(電話|tel|phone)`)],
  },
  { id: "email", label: "メールアドレス", headings: [new RegExp(`${MAIL}(アドレス|address)?\\d?(\\(.*\\))?$`)] },
  { id: "memberUntil", label: "メンバーの期限", headings: [/期限|満了/] },
] as const;

const plainHeading = (heading: string) => bareName(heading.normalize("NFKC")).toLowerCase();

/** 見出しから選んだ、COLUMNS の列の番号（0 から）。無ければ空 */
export function guessColumns(first: string[]): Record<string, string> {
  const texts = first.map(plainHeading);
  const chosen = COLUMNS.map(({ id, headings }) => {
    const at = headings.map((heading) => texts.findIndex((text) => heading.test(text))).find((i) => i >= 0);
    return [id, at === undefined ? "" : String(at)] as const;
  });
  const columns = Object.fromEntries(chosen);
  // 名前の列に姓も入っていれば、名の列は足さない
  const isFamilyName = texts.some((text, i) => columns["name"] === String(i) && /^姓(?!名)/.test(text));
  return isFamilyName ? columns : { ...columns, givenName: "" };
}

/** 1 行目が見出しか。連絡先が入っているか、知っている見出しが 1 つも無ければ、もう 1 人目とする（見落とさないように） */
export const hasHeadings = (first: string[]) =>
  !first.some((v) => isEmail(normalizeField("email", v)) || /^\d{9,}$/.test(normalizeField("phone", v))) &&
  Object.values(guessColumns(first)).some(Boolean);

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
