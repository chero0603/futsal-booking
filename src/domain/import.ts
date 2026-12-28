// 他社から移すお客さんの名簿と、先の予約と休業の表の読み方（docs/booking-staff.md「取り込み」。イベントは import-events.ts）。表の行の分け方は、画面のスクリプト
// （src/client/import-rules.client.js）も同じ。両者が同じ結果になることは test/import.test.ts が確かめる
import { type CourtRate, DAY_END, MAX_TOTAL, quote } from "./court-rate.ts";
import { plainCell } from "./csv.ts";
import { bareName, type CustomerContent, customersCsv } from "./customer.ts";
import { duration } from "./facility.ts";
import { normalizeField } from "./fields.ts";
import { addDays, daysBetween, timeOf } from "./jst.ts";
import { canEnter, LEDGER_DAYS, lentChecker } from "./ledger.ts";
import { longDate } from "./schedule.ts";

/** 取り込めるもの（"importRun" の "kind"）。お客さんの名簿・予約・休業・イベント */
export const IMPORT_KINDS = ["customers", "bookings", "closures", "events"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/**
 * 1 回の処理で確かめて、入れられる行の数。1 回にかかる CPU を減らすためで（無料プランの上限は 10 ms）、日時・料金・重なりも確かめる
 * ほかのものは、お客さんの半分にする。スクリプトは、この数ずつに分けて送る
 */
export const MAX_PARTS: Record<ImportKind, number> = { customers: 100, bookings: 50, closures: 50, events: 50 };

/** 引用符で囲んだ値。タブとカンマの、どちらで分ける表か、まだ分からないとき。閉じていない「"」の後が長くても、読み切れる形にする */
const QUOTED = /(?<![^,\t\n])"[^"]*(?:""[^"]*)*"(?=[,\t\n])/g;
/** 1 行目（空の行は除く）に、タブがあるか */
const TAB_FIRST = /^\n*[^\n]*\t/;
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

/**
 * 1 行目に、引用符で囲んでいないタブがあれば、表計算ソフトから貼り付けたもの。無ければ CSV。1 行目の全体を囲んだ値にタブがあれば、題名だけ
 * の行のある CSV か、離れた 2 つの「"」のある貼り付けた表なので、囲んだ値の外で決める（タブが無く、カンマがあれば CSV）。どちらもあれば、
 * 次の行で決める（貼り付けた表なら、どの行にもタブがある。CSV なら、値の中に、囲んでいないタブがあるだけのことがある）。貼り付けた表の行と
 * して読んで、次の行が無ければ、1 行だけの貼り付けた表
 */
function isTabbed(text: string) {
  // 囲んだ値は、中のタブと改行を見ないように、始まりの「"」だけにする
  const bare = text.replace(QUOTED, (value) => value.charAt(0));
  if (TAB_FIRST.test(bare)) return true;
  if (!/^\n*"\n/.test(bare) || !TAB_FIRST.test(text)) return false;
  if (!bare.includes(",")) return true;
  const rows = Array.from(text.matchAll(TABBED.records), ([row]) => row).filter((row) => /[\t,]/.test(row));
  return bare.includes("\t") && rows[1]?.includes("\t") !== false;
}

const LINES = /(?<=\n)/;
const widthOf = (row: string) => row.split("\t").length;
/** つなげて読んだ行を、列の数（width）を超えない所で分ける。値の中の改行が多くても遅くならないように、タブの数を足していく */
function split(record: string, width: number) {
  const rows: string[] = [];
  let [from, at, tabs] = [0, 0, 0];
  for (const line of record.split(LINES)) {
    const more = widthOf(line) - 1;
    if (at > from && tabs + more >= width) {
      rows.push(record.slice(from, at));
      [from, tabs] = [at, 0];
    }
    at += line.length;
    tabs += more;
  }
  return [...rows, record.slice(from)];
}
/** 途中に改行の無い、タブのある行 */
const PLAIN = /^[^\t\n]*\t[^\n]*\n$/;
/** 表の行（改行も付いたまま）。sent は、送られた列の数（無ければ 0） */
function recordsOf(text: string, { mark, records }: typeof TABBED, sent: number) {
  const all = Array.from(text.matchAll(records), ([record]) => record);
  if (mark === ",") return all;
  // 貼り付けた表は、どの行も列の数が同じ。それより多い行は、行の終わりの「"」と次の行の始まりの「"」を囲みと読んで、2 人をつなげて
  // いるので、分け直す。列の数は、途中に改行の無い行で数える（無ければ、分けない）
  const width = sent || all.reduce((max, record) => (PLAIN.test(record) ? Math.max(max, widthOf(record)) : max), 0);
  return width > 1 ? all.flatMap((record) => split(record, width)) : all;
}

/**
 * 貼り付けたもの（タブ区切り）か、CSV（カンマ区切り）を、行と値に分ける。書き出した CSV（csv.ts）の値は、元に戻す。width は、画面の
 * スクリプトが表の全体から決めた、列の数（CSV なら 0、貼り付けた表で数えられなければ 1）。表の一部だけでは、どちらの表かも、列の数も、
 * 分からないことがあるため。無ければ、sent だけで決める
 */
export function readTable(sent: string, width?: number) {
  const text = `${sent.replace(/\r\n?/g, "\n")}\n`;
  const rules = (width ?? Number(isTabbed(text))) ? TABBED : COMMAS;
  return recordsOf(text, rules, width ?? 0).map((record) =>
    [...(rules.mark + record.slice(0, -1)).matchAll(rules.cells)].map(([, quoted, plain]) =>
      plainCell(String(quoted?.replaceAll('""', '"') ?? plain)).trim(),
    ),
  );
}

/** 読んだ行（readTable）に、中身があるか。空の値と、カンマと引用符だけの値しか無ければ、空の行とする（画面のスクリプトの isFilled と同じ） */
export const isFilled = (cells: string[]) => cells.some((value) => /[^\s,"]/.test(value));

/** ひな形（/assets/customers.csv）。見出しだけ */
export const CUSTOMERS_CSV = customersCsv([]);

// ---------- 列 ----------

const PERSON = [
  { id: "name", label: "名前" },
  { id: "givenName", label: "名（姓と名の列が分かれているとき）" },
  { id: "phone", label: "電話番号" },
  { id: "email", label: "メールアドレス" },
] as const;
/** 日時とコートの列 */
export const PLACE = [
  { id: "date", label: "日付" },
  { id: "start", label: "始まりの時刻" },
  { id: "end", label: "終わりの時刻" },
  { id: "court", label: "コート" },
] as const;
/** 名簿から使う列 */
export const COLUMNS = [...PERSON, { id: "memberUntil", label: "メンバーの期限" }] as const;
/** 予約の表から使う列 */
export const BOOKING_COLUMNS = [
  ...PLACE,
  ...PERSON,
  { id: "teamName", label: "チーム名" },
  { id: "kind", label: "料金の種類" },
  { id: "price", label: "料金" },
  { id: "memo", label: "メモ" },
] as const;
/** 休業の表から使う列 */
export const CLOSURE_COLUMNS = [...PLACE, { id: "note", label: "理由" }] as const;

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
/** 予約の表の名前。「予約日」（予約を入れた日のことがある）や「合計」のように、違うものかもしれない見出しは、下の一覧に入れない */
const BOOKER = ["予約者名", "予約者氏名"];
const DATE = ["日付", "利用日", "ご利用日", "使用日", "開催日", "利用日時", "ご利用日時"];
const START = ["開始時刻", "開始時間", "開始", "利用開始時刻", "利用開始時間", "始まりの時刻"];
/** 始まりと終わりが、1 つの列にあることが多い見出し。始まりだけの列があれば、そちらを選ぶ */
const HOURS = ["利用時間", "時間帯", "時間"];
const END = ["終了時刻", "終了時間", "終了", "利用終了時刻", "利用終了時間", "終わりの時刻"];
const COURT = ["コート", "コート名", "利用コート"];
const TEAM = ["チーム名", "チーム", "団体名"];
const KIND = ["料金の種類", "料金種別", "料金区分"];
const PRICE = ["料金", "利用料金", "コート料金"];
const MEMO = ["メモ", "備考"];
const NOTE = ["理由", "休業理由", "休業の理由"];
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

/** 1 行目（first）から、headings のうち、はじめに見つかったものの列の番号を引く。同じ見出しが 2 つあれば、どちらか分からないので空 */
export function columnFinder(first: string[]) {
  const texts = first.map(plainHeading);
  return (headings: string[]) => {
    const found = headings.find((text) => texts.includes(text)) ?? "";
    return found && texts.indexOf(found) === texts.lastIndexOf(found) ? String(texts.indexOf(found)) : "";
  };
}

/** 見出しから選んだ、COLUMNS の列の番号（0 から）。無いか、はっきりしなければ空 */
export function guessColumns(first: string[]): Record<(typeof COLUMNS)[number]["id"], string> {
  const at = columnFinder(first);
  const pair = at(FULL_NAME) ? undefined : NAME_PAIRS.find(({ family, given }) => at([family]) && at([given]));
  const isSplit = first.some((text) => FAMILY_NAME.test(plainHeading(text)));
  return {
    name: at(pair ? [pair.family] : isSplit ? FULL_NAME : [...FULL_NAME, ...NAME]),
    givenName: pair ? at([pair.given]) : "",
    phone: at(PHONE),
    email: at(EMAIL),
    memberUntil: at(MEMBER_UNTIL),
  };
}

/** 日時とコートの列の番号 */
export function guessPlace(first: string[]): Record<(typeof PLACE)[number]["id"], string> {
  const at = columnFinder(first);
  return { date: at(DATE), start: at([...START, ...HOURS]), end: at(END), court: at(COURT) };
}
/** guessColumns と同じ。予約の表 */
export function guessBookingColumns(first: string[]): Record<(typeof BOOKING_COLUMNS)[number]["id"], string> {
  const at = columnFinder(first);
  const { name, givenName, phone, email } = guessColumns(first);
  const person = { name: name || at(BOOKER), givenName, phone, email };
  return { ...guessPlace(first), ...person, teamName: at(TEAM), kind: at(KIND), price: at(PRICE), memo: at(MEMO) };
}
/** guessColumns と同じ。休業の表 */
export const guessClosureColumns = (first: string[]): Record<(typeof CLOSURE_COLUMNS)[number]["id"], string> => ({
  ...guessPlace(first),
  note: columnFinder(first)(NOTE),
});

const NAME_HEADINGS = [...FULL_NAME, ...NAME, ...NAME_PAIRS.map(({ family }) => family)];
const USE_HEADINGS = [...NAME_HEADINGS, ...BOOKER, ...DATE, ...START, ...HOURS, ...END];
/** 1 行目に、headings のどれかがあるか */
export const hasOne = (first: string[], headings: string[]) =>
  first.some((text) => headings.includes(plainHeading(text)));
/** 1 行目が見出しらしいか（名前の列の見出しがあるか）。はじめの選択に使うだけで、画面で選び直せる */
export const hasHeadings = (first: string[]) => hasOne(first, NAME_HEADINGS);
/** hasHeadings と同じ。予約と休業の表（名前か日付か時刻の列の見出しがあるか） */
export const hasUseHeadings = (first: string[]) => hasOne(first, USE_HEADINGS);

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

// ---------- 予約のお客さん ----------

/** 予約に入れるお客さん。アドレスは、無ければ null */
type Guest = Pick<CustomerContent, "name" | "phone" | "email">;
/** 同じ人とみなす、登録済みのお客さん（infra/db/customers.ts の sameCustomer で引いたもの）。isNew は、この回で足した人か */
export type Matched = CustomerContent & { id: string; isNew: boolean };
/**
 * 予約を結ぶお客さん。customerId は、これから足す人なら null で、who（その人のいちばん上の行）が同じなら同じ人。known は、引いたときの、
 * 登録してある中身。email は、登録してあるか、これから登録するアドレス
 */
export type Linked = { customerId: string | null; who: string; known: Matched | null } & Pick<
  CustomerContent,
  "email" | "memberUntil"
>;
type Person = Linked & Pick<Matched, "isNew">;

/** 名前（空白は除く）と電話番号。同じなら、同じ人かもしれない */
const contactOf = ({ name, phone }: Guest) => `${phone} ${bareName(name)}`;

/**
 * 登録済みの同じ人が、アドレス sent の行と、まだ同じ人か。前の行でアドレスの決まった人は、電話番号と名前だけでは、もう同じ人としない
 * （メンバーは、行にアドレスが無ければ、同じ人とする）
 */
const isStill = ({ email, memberUntil }: Person, sent: string | null) =>
  !email || email === sent || (!sent && memberUntil !== null);

/**
 * これから入れる行を、お客さんと結ぶ関数を作る。表の上から順に渡す。found は、行目ごとの、登録済みの同じ人。台帳に 1 件ずつ入れたときと同じ
 * になるように、この回で足す人にアドレスが無ければ、後の行のものを登録し（返した人の email が変わる）、その後の行は、それで見分ける。前から
 * いる人の連絡先は変えないが、その人の予約にした行とアドレスが同じ行は、同じ人の予約にする。分けて送るときは、前の分の、アドレスのある行を
 * 先に渡せば、分けないときと同じになる
 */
export function guestLinker(found: Map<string, Matched>) {
  // 登録済みの人の ID・その人の予約にした行のアドレス・これから足す、アドレスの無い人の電話番号と名前で引く
  const byId = new Map<string | null, Person>();
  const byEmail = new Map<string | null, Person>();
  const byContact = new Map<string, Person>();
  return ({ n, ...guest }: Guest & { n: string }): Linked => {
    const [contact, { email }] = [contactOf(guest), guest];
    const own = found.get(n);
    const known = own && (byId.get(own.id) ?? { ...own, customerId: own.id, who: n, known: own });
    const near = byContact.get(contact);
    const person: Person = byEmail.get(email) ??
      (known && isStill(known, email) ? known : undefined) ??
      (near?.email ? undefined : near) ?? {
        customerId: null,
        who: n,
        known: null,
        email: null,
        memberUntil: null,
        isNew: true,
      };
    if (person.isNew) person.email ??= email;
    byId.set(person.customerId, person);
    if (email) byEmail.set(email, person);
    if (!person.customerId && !person.email) byContact.set(contact, person);
    return person;
  };
}

/**
 * 表の行（list）を、結ぶお客さん（guestLinker）が互いに関わるものどうしの束に分け、行の束の名前を返す関数を作る。アドレスか、電話番号と名前が
 * 同じ行（と、それにつながる行）が 1 つの束になる。束のうち 1 行でも入らないと、ほかの行が別の人になることがある。連絡先と名前がどれも同じ
 * 行どうしは、どれが入らなくても、残りは同じ人になるので、1 行ずつの束にする
 */
export function tieFinder(list: Guest[]) {
  const ties = new Map<string, string[]>();
  /** 1 行に、いつも 2 つ。番号の無い人は、名前だけでは同じ人にしないので、アドレスと一緒にする */
  const keysOf = (guest: Guest): [string, string] => {
    const [contact, { phone, email }] = [contactOf(guest), guest];
    return [phone ? contact : `${contact} ${email}`, email ?? `${contact} -`];
  };
  for (const guest of list) {
    const tie = [...new Set(keysOf(guest).flatMap((key) => [key, ...(ties.get(key) ?? [])]))];
    for (const key of tie) ties.set(key, tie);
  }
  return ({ n, ...guest }: Guest & { n: string }) => {
    const tie = ties.get(keysOf(guest)[0]);
    return (tie?.[2] && tie[0]) || n;
  };
}

/**
 * 行の名前（空白は除く）と連絡先の、32 ビットの要約（FNV-1a）。予約と一緒に残し、同じ表をもう一度送ったときに、お客さんが違うかを見分ける。
 * 予約を結んだ人とは、名前も連絡先も違うことがあるので、その人とは比べられない。送られた値そのものは残さない
 */
export const guestMark = ({ name, phone, email }: Guest) =>
  new TextEncoder()
    .encode(JSON.stringify([bareName(name), phone, email]))
    .reduce((mark, byte) => Math.imul(mark ^ byte, 0x01000193), 0);

// ---------- 予約と休業 ----------

/** 直す欄と、わけ */
export type Refusal = { field: string; message: string };
/** 日付と、始まりと終わり（0 時からの分） */
export type Span = { date: string; start: number; end: number };

const DAY = "(?<day>\\d{4}[/.年]\\d\\d?[/.月]\\d\\d?)日?(?: ?\\([日月火水木金土祝・]+\\))?";
const CLOCK =
  "(?<noon>午前|午後|am|pm)? ?(?<hour>\\d\\d?)(?::(?<minute>\\d\\d)(?::00)?|時(?:(?<half>半)|(?<more>\\d\\d?)分?)?)";
/** 日付か時刻か、その両方 */
const MOMENT = new RegExp(`^(?:${DAY}(?:[t ]|(?<=[日)])|$))?(?:${CLOCK} ?(?<after>am|pm)?)?$`);
type Moment = { date: string; time: number | null };

/** 書いてある日付（無ければ空）。無い日なら null（Date は、2027-02-30 を 3 月 2 日にする） */
function dayIn({ day }: Partial<Record<string, string>>) {
  if (!day) return "";
  const date = day.replace(/\D(\d)(?!\d)/g, "-0$1").replace(/\D/g, "-");
  return JSON.stringify(new Date(date)).includes(date) ? date : null;
}
/** 書いてある時刻（0 時からの分。無ければ null）。12 時間の書き方は、表計算ソフトと同じに読む（午前 12:00 は 0:00）。無い時刻なら undefined */
function clockIn({ noon, after, hour, minute, half, more }: Partial<Record<string, string>>) {
  if (!hour) return null;
  const mark = noon ?? after;
  const hours = mark ? (Number(hour) % 12) + (["午後", "pm"].includes(mark) ? 12 : 0) : Number(hour);
  const minutes = half ? 30 : Number(minute ?? more ?? 0);
  const time = hours * 60 + minutes;
  const isWrong = (noon && after) || (mark && Number(hour) > 12) || minutes >= 60 || time > DAY_END;
  return isWrong ? undefined : time;
}
/** 書いてある日付（無ければ空）と時刻（無ければ null）。読めなければ null */
export function readMoment(text: string): Moment | null {
  const found = text.match(MOMENT)?.groups;
  if (!text || !found) return null;
  const [date, time] = [dayIn(found), clockIn(found)];
  return date !== null && time !== undefined ? { date, time } : null;
}
/** 始まりと終わりの間の記号で分ける（日付の「-」は除く） */
const partsIn = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(\d)-(\d\d?)-(?=\d)/g, "$1/$2/")
    .split(/ ?[〜~ー‐–—−-] ?/);
/** 欄に書いてある日時（空なら 0 個、始まりと終わりがあれば 2 個）。読めなければ null */
function momentsIn(text: string) {
  const parts = partsIn(text);
  const moments = parts.flatMap((part) => readMoment(part) ?? []);
  if (parts.join() === "") return [];
  return moments.length === parts.length && parts.length <= 2 ? moments : null;
}

const NO_DAY = { field: "date", message: "日付は、2027/1/5 のように、年から書いてください。" };
const ONE_DAY = { field: "date", message: "何日か続けて休むときは、1 日ずつ、行を分けてください。" };
const noTime = (field: "start" | "end") => ({ field, message: "時刻は、19:00 のように書いてください。" });
const noOther = (field: "start" | "end") => ({ field, message: "始まりと終わりの、両方の時刻を入れてください。" });
const DIFFERENT = { field: "start", message: "同じ行に、違う時刻が書いてあります。どちらかに、そろえてください。" };
const ORDER = {
  field: "end",
  message: "終わりは、始まりより後の時刻にしてください。日をまたぐときは、日ごとに行を分けてください。",
};

/** 「12/29〜1/3」のように、時刻が無く、日付から日付まで書いてあるか */
const isDays = (text: string) =>
  partsIn(text).length > 1 && partsIn(text).every((part) => /^[\d/.年月日]+(?: ?\(.\))?$/.test(part));
const isTimed = ({ time }: Moment) => time !== null;
/** 日付の欄。時刻も書いてあれば、始まり（from）と終わり（to）に分ける */
function readDay(text: string) {
  const moments = momentsIn(text);
  const first = moments?.[0];
  if (!moments || !first?.date || (moments.length > 1 && !moments.every(isTimed))) return null;
  // 日付だけの欄でも、表計算ソフトが 0:00 を付けることがあるので、0:00 だけなら、時刻は無いものとする
  return { date: first.date, from: moments.slice(0, moments.length > 1 || first.time ? 1 : 0), to: moments.slice(1) };
}

/**
 * 日付・始まり・終わりの欄を読む。始まりと終わりが 1 つの欄にあっても、日付の欄に全部あってもよい。読めなければ、直す欄とわけ。
 * canBeDay（休業）なら、時刻がどこにも無いときは 1 日
 */
export function readSpan(sent: Record<keyof Span, string>, canBeDay: boolean): Span | Refusal {
  const day = readDay(sent.date);
  if (!day) return canBeDay && isDays(sent.date) ? ONE_DAY : NO_DAY;
  const { date } = day;
  const [from, to] = [momentsIn(sent.start), momentsIn(sent.end)];
  if (!from?.every(isTimed) || (from[0]?.date || date) !== date) return noTime("start");
  if (!to?.every(isTimed) || to.length > 1) return noTime("end");
  return joinSpan(date, [...day.from, ...from.slice(0, 1)], [...day.to, ...from.slice(1), ...to], canBeDay);
}
/** 書いてあった始まりと終わりを、1 つずつにする。欄によって違えば、どちらかをだまって捨てずに、読めないとする */
function joinSpan(date: string, from: Moment[], to: Moment[], canBeDay: boolean): Span | Refusal {
  const starts = new Set(from.map(({ time }) => Number(time)));
  // 日付の無い 0:00 は、その日の終わり（表計算ソフトは、24:00 を 0:00 と出す）
  const ends = new Set(
    to.map(({ date: on, time }) =>
      on ? daysBetween(timeOf(date, 0), timeOf(on, 0)) * DAY_END + Number(time) : time || DAY_END,
    ),
  );
  if (starts.size > 1 || ends.size > 1) return DIFFERENT;
  const [[start], [end]] = [starts, ends];
  if (canBeDay && start === undefined && end === undefined) return { date, start: 0, end: DAY_END };
  if (start === undefined) return noOther("start");
  if (end === undefined) return noOther("end");
  return start < end && end <= DAY_END ? { date, start, end } : ORDER;
}

/** 金額（8,000円・¥8,000 など）。空なら null、読めないか、上限を超えていれば undefined */
export function readAmount(text: string) {
  const plain = text.normalize("NFKC").replace(/\s/g, "");
  if (!plain) return null;
  if (!/^[¥\\]?(?:\d+|\d{1,3}(?:,\d{3})+)円?$/.test(plain)) return undefined;
  const amount = Number(plain.replace(/\D/g, ""));
  return amount <= MAX_TOTAL ? amount : undefined;
}

const plainName = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
/**
 * 表にある名前と、同じ名前のコート（か料金の種類）の ID。そのまま同じものが無ければ、全角・半角、大文字・小文字、空白、記号の違いは
 * 見ない。1 つに決まらなければ空
 */
export function matchName(name: string, choices: { id: string; name: string }[]) {
  const same = choices.filter((one) => one.name === name);
  const near = choices.filter((one) => plainName(name) && plainName(one.name) === plainName(name));
  const [only, other] = same.length === 1 ? same : near;
  return only && !other ? only.id : "";
}

/** もう終わったか（使っている最中は、終わっていない） */
export const isOver = ({ date, end }: Omit<Span, "start">, now: Date) => timeOf(date, end) <= now;

/** 刻みに合わない時刻のわけ */
export function stepRefusal({ start, end }: Omit<Span, "date">, step: number): Refusal | null {
  if (start % step === 0 && end % step === 0) return null;
  const message = `時刻は、${duration(step)}ごとにしてください（設定の「予約の受け方」で変えられます）。`;
  return { field: "start", message };
}

type Limits = { step: number; today: string };
/** 台帳から入れられる日と、刻みの時刻か。料金より先に見る（料金は 15 分ごとに数えるので） */
function limitRefusal({ date, start, end }: Span, { step, today }: Limits): Refusal | null {
  if (!canEnter(date, today)) {
    const last = longDate(addDays(today, LEDGER_DAYS));
    return { field: "date", message: `今日から 1 年先（${last}）までの日付にしてください。` };
  }
  return stepRefusal({ start, end }, step);
}
const NO_RATE = "この時間の料金がありません。時刻か料金の種類を直すか、先に、設定でコートの料金を足してください。";
/** 予約を入れられないわけ。rates はコートの料金、kind は料金の種類。表に金額が書いてあっても、料金の無い時間には入れない */
export function bookingRefusal(span: Span, { rates, kind, ...limits }: Limits & { rates: CourtRate[]; kind: string }) {
  const isPriced = quote(rates, { ...span, kind, memberUntil: null }) !== null;
  return limitRefusal(span, limits) ?? (isPriced ? null : { field: "start", message: NO_RATE });
}

const NOT_LENT = "この時間は、もともと貸していません。時刻を直すか、1 日休むなら、時刻を空にしてください。";
type Court = { id: string; parts: string[] | null; rates: CourtRate[] };
/**
 * 休業を入れられないわけを返す関数を作る。targets は休むコートで、どれか 1 つでも、使う面をすべて使うコートを、その時間に貸していれば
 * よい（docs/booking-staff.md「休業」）。1 日の休業は、いつでもよい
 */
export function closureChecker(courts: Court[], limits: Limits) {
  const isLent = lentChecker(courts);
  return (targets: Court[], span: Span) => {
    const isDay = span.start === 0 && span.end === DAY_END;
    const isOpen = isDay || targets.some((target) => isLent(target, span));
    return limitRefusal(span, limits) ?? (isOpen ? null : { field: "start", message: NOT_LENT });
  };
}

/**
 * 表の中で、時間の重なる行を見つける。from と to は始まりと終わり（500 行までを総当たりで比べるので、Date でなく数にする）、on は使う面。
 * 返した関数に、表の上から順に、入れられる行を渡すと、前に渡した中に重なる行があればその行を、無ければ null を返す（重なった行は
 * 入らないので、覚えない）。before は、もう確かめた行（比べずに覚える）
 */
export function clashFinder<T extends { from: number; to: number; on: string[] }>(before: T[]) {
  const found = [...before];
  return (own: T) => {
    const other = found.find((v) => v.from < own.to && own.from < v.to && v.on.some((id) => own.on.includes(id)));
    if (!other) found.push(own);
    return other ?? null;
  };
}
