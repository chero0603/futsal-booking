// お客さんの名簿の読み方（src/domain/import.ts）。同じ決まりで行を分ける、画面のスクリプト（src/client/import-rules.client.js）も確かめる。
// 決まりは docs/booking-staff.md「取り込み」。DB は test/import-db.test.ts、画面は test/import-screens.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { z } from "zod";
import {
  COLUMNS,
  csvFile,
  CUSTOMERS_CSV,
  guessColumns,
  hasHeadings,
  isoDay,
  MAX_PART,
  readTable,
  restoreZero,
  sameFinder,
  toCsv,
} from "../src/domain/import.ts";
import { decision as test } from "./decision.ts";

const source = readFileSync(new URL("../src/client/import-rules.client.js", import.meta.url), "utf8");
const sandbox: Record<string, unknown> = { TextDecoder };
runInNewContext(source, sandbox);
const client = z
  .object({
    records: z.custom<(text: string) => string[]>((v) => typeof v === "function"),
    decode: z.custom<(bytes: Uint8Array) => string | null>((v) => typeof v === "function"),
  })
  .parse(sandbox["importRules"]);

const PASTED = "名前\t電話番号\t備考\n";
/** 表（貼り付けたものか、CSV）と、読んだ値 */
const TABLES: [why: string, text: string, rows: string[][]][] = [
  ["貼り付けた表", "名前\t電話\n山田 太郎\t090\n", [["名前", "電話"], ["山田 太郎", "090"], [""]]],
  [
    "CSV",
    '名前,電話\r\n"山田, 太郎",090',
    [
      ["名前", "電話"],
      ["山田, 太郎", "090"],
    ],
  ],
  [
    "改行が CR だけ",
    "名前,電話\r山田,090",
    [
      ["名前", "電話"],
      ["山田", "090"],
    ],
  ],
  [
    "値の前後の空白",
    "名前\t電話\n 山田　\t 090 ",
    [
      ["名前", "電話"],
      ["山田", "090"],
    ],
  ],
  [
    "空の値",
    ",,\n,a,",
    [
      ["", "", ""],
      ["", "a", ""],
    ],
  ],
  [
    "表計算ソフトの、値の中の改行と引用符",
    `${PASTED}山田\t090\t"東京都\n1-2-3 ""A"" 棟"\n佐藤\t080\t`,
    [
      ["名前", "電話番号", "備考"],
      ["山田", "090", '東京都\n1-2-3 "A" 棟'],
      ["佐藤", "080", ""],
    ],
  ],
  [
    "CSV の、値の中の改行・引用符・カンマ・タブ",
    '名前,備考\n山田,"1\n2 ""3"", 4\t5"\n佐藤,',
    [
      ["名前", "備考"],
      ["山田", '1\n2 "3", 4\t5'],
      ["佐藤", ""],
    ],
  ],
  // 「同上」の「"」や、閉じていない引用符があっても、間の人が消えない
  [
    "引用符 1 つの値が、離れた 2 行にある",
    `${PASTED}山田\t090\t"\n佐藤\t080\t\n鈴木\t070\t"\n田中\t060\t`,
    [
      ["名前", "電話番号", "備考"],
      ["山田", "090", '"'],
      ["佐藤", "080", ""],
      ["鈴木", "070", '"'],
      ["田中", "060", ""],
    ],
  ],
  // 行の終わりと、次の行の始まりが「"」でも、間の人が消えない
  [
    "引用符 1 つの値が、行の終わりと次の行の始まりにある",
    `チーム\t名前\t備考\nA\t山田\t"\n"\t佐藤\t"\n"\t鈴木\t"済\n5"\t田中\t"1\n2"\n`,
    [
      ["チーム", "名前", "備考"],
      ["A", "山田", '"'],
      ['"', "佐藤", '"'],
      ['"', "鈴木", '"済'],
      ['5"', "田中", "1\n2"],
      [""],
    ],
  ],
  [
    "どの行にも、改行の入った値がある",
    '山田\t"1 行目\n2 行目"\t090\n\n佐藤\t"3 行目\n4 行目"\t080',
    [["山田", "1 行目\n2 行目", "090"], [""], ["佐藤", "3 行目\n4 行目", "080"]],
  ],
  [
    "値の中に、タブと改行のある CSV",
    '名前,備考\n山田,"1\t2"\n佐藤,"3\t4\n5\t6\t7"',
    [
      ["名前", "備考"],
      ["山田", "1\t2"],
      ["佐藤", "3\t4\n5\t6\t7"],
    ],
  ],
  [
    "1 行目の始まりが引用符 1 つの、貼り付けた表",
    '"\t山田\n"\t佐藤',
    [
      ['"', "山田"],
      ['"', "佐藤"],
    ],
  ],
  [
    "閉じていない引用符で始まる値",
    `${PASTED}山田\t090\t"未確認\n佐藤\t080\t"済"\n鈴木\t070\t"済"み`,
    [
      ["名前", "電話番号", "備考"],
      ["山田", "090", '"未確認'],
      ["佐藤", "080", "済"],
      ["鈴木", "070", '"済"み'],
    ],
  ],
  [
    "CSV の、閉じた後に文字が続く引用符",
    'a,"b"c\n"d"e,"f"',
    [
      ["a", '"b"c'],
      ['"d"e', "f"],
    ],
  ],
  [
    "CSV の、閉じていない引用符",
    'a,"b\nc,d',
    [
      ["a", '"b'],
      ["c", "d"],
    ],
  ],
  [
    "見出しの値の中にタブのある CSV",
    '"名\t前",電話\n山田,090',
    [
      ["名\t前", "電話"],
      ["山田", "090"],
    ],
  ],
  [
    "見出しの値の中に改行のある、貼り付けた表",
    '"名\n前"\t電話\n山田\t090',
    [
      ["名\n前", "電話"],
      ["山田", "090"],
    ],
  ],
  ["先頭に空の行のある、貼り付けた表", "\n\n名前\t電話\n山田\t090", [[""], [""], ["名前", "電話"], ["山田", "090"]]],
  [
    "2 行目より後にだけタブのある CSV",
    "名前,備考\n山田,a\tb",
    [
      ["名前", "備考"],
      ["山田", "a\tb"],
    ],
  ],
  ["書き出したときに付けた「'」は外す", "'=1+1,'＋81,'山田,''-", [["=1+1", "＋81", "'山田", "''-"]]],
];

test("貼り付けた表と CSV を、行と値に分ける。引用符が閉じていない値があっても、ほかの行を巻き込まない", () => {
  for (const [why, text, expected] of TABLES) assert.deepEqual(readTable(text), expected, why);
});

test("画面のスクリプトは、サーバーと同じ所で、行を分ける", () => {
  for (const [why, text, table] of TABLES) {
    const records = [...client.records(text)];
    const rows = readTable(text);
    assert.deepEqual(rows, table, why);
    assert.equal(records.length, rows.length, why);
    // どこで 2 つに分けて送っても、つなげて読んだものと同じ（タブか、カンマかが分かるように、1 行目はいつも送る）
    const [first = "", ...others] = records;
    for (let i = 0; i < others.length; i++) {
      const sent = [others.slice(0, i), others.slice(i)].flatMap((part) => readTable([first, ...part].join("")));
      const people = sent.filter((row) => JSON.stringify(row) !== '[""]');
      const heading = rows[0] ?? [];
      const expected = [heading, ...rows.slice(1, i + 1), heading, ...rows.slice(i + 1)];
      assert.deepEqual(
        people,
        expected.filter((row) => JSON.stringify(row) !== '[""]'),
        `${why} ${i}`,
      );
    }
  }
});

test("CSV のファイルは、UTF-8・Shift_JIS・UTF-16 のどれでも読める。文字でないファイルは、読めないと分かる", () => {
  const text = "名前,備考\n髙橋,①";
  const utf16 = (isLittle: boolean) => {
    const bytes = new DataView(new ArrayBuffer((text.length + 1) * 2));
    for (let i = 0; i <= text.length; i++) bytes.setUint16(i * 2, `\uFEFF${text}`.charCodeAt(i), isLittle);
    return new Uint8Array(bytes.buffer);
  };
  const sjis = "96 bc 91 4f 2c 94 f5 8d 6c 0a fb fc 8b b4 2c 87 40".split(" ").map((byte) => Number.parseInt(byte, 16));
  const files = {
    "UTF-8": new TextEncoder().encode(text),
    "UTF-8（BOM あり）": new TextEncoder().encode(`\uFEFF${text}`),
    "UTF-16 LE": utf16(true),
    "UTF-16 BE": utf16(false),
    Shift_JIS: Uint8Array.from(sjis),
  };
  for (const [name, bytes] of Object.entries(files)) assert.equal(client.decode(bytes), text, name);
  // エクセルのファイル（.xlsx）の始まりと、どの文字コードでもないもの
  assert.equal(client.decode(Uint8Array.from([0x50, 0x4b, 3, 4, 0x14, 0, 6, 0])), null);
  assert.equal(client.decode(Uint8Array.from([0x82, 0xff, 0xfd])), null);
});

/** 見出しから選んだ列の、見出し */
function guessed(headings: string[]) {
  const columns = guessColumns(headings);
  assert.equal(typeof columns, "object");
  return Object.fromEntries(Object.entries(columns).map(([id, at]) => [id, at && headings[Number(at)]]));
}

test("見出しの違う表で、名前・電話番号・メールアドレス・メンバーの期限の列を選ぶ。似た名前の列は選ばない", () => {
  assert.deepEqual(
    COLUMNS.map(({ label }) => label),
    ["名前", "名（姓と名の列が分かれているとき）", "電話番号", "メールアドレス", "メンバーの期限"],
  );
  const NONE = { name: "", givenName: "", phone: "", email: "", memberUntil: "" };
  const cases: [string[], Partial<typeof NONE>][] = [
    [
      ["店舗名", "お客様名", "フリガナ", "TEL", "メール配信", "メールアドレス", "会員期限"],
      { name: "お客様名", phone: "TEL", email: "メールアドレス", memberUntil: "会員期限" },
    ],
    [
      ["姓", "名", "セイ", "メイ", "携帯電話", "E-mail"],
      { name: "姓", givenName: "名", phone: "携帯電話", email: "E-mail" },
    ],
    [
      ["会員番号", "氏名（漢字）", "氏名（カナ）", "電話番号１", "ﾒｰﾙｱﾄﾞﾚｽ", "有効期限"],
      { name: "氏名（漢字）", phone: "電話番号１", email: "ﾒｰﾙｱﾄﾞﾚｽ", memberUntil: "有効期限" },
    ],
    [["氏名カナ", "氏名", "電話"], { name: "氏名", phone: "電話" }],
    [["名前", "電話番号※", "期限切れ"], { name: "名前", phone: "電話番号※" }],
    [["番号", "メモ"], {}],

    // 携帯のメールは、電話番号ではない
    [["名前", "携帯メールアドレス", "電話番号"], { name: "名前", email: "携帯メールアドレス", phone: "電話番号" }],
    [["名前", "携帯アドレス", "電話番号"], { name: "名前", email: "携帯アドレス", phone: "電話番号" }],
    [["名前", "PCメール", "メール（携帯）"], { name: "名前", email: "PCメール" }],
    [["名前", "メール（携帯）"], { name: "名前", email: "メール（携帯）" }],
    // 電話番号の列が 2 つあれば、携帯のほう
    [["氏 名", "自宅電話", "携帯電話"], { name: "氏 名", phone: "携帯電話" }],
    [["Name", "Phone", "Mobile", "Email Address"], { name: "Name", phone: "Mobile", email: "Email Address" }],
    [["名前", "電話番号1", "電話番号2（携帯）"], { name: "名前", phone: "電話番号2（携帯）" }],
    [["名前", "電話番号（自宅）", "登録メアド"], { name: "名前", phone: "電話番号（自宅）", email: "登録メアド" }],
    [["Full Name", "Tel Number", "契約満了日"], { name: "Full Name", phone: "Tel Number", memberUntil: "契約満了日" }],
    [
      ["ご氏名（必須）", "ご連絡先電話番号", "Eメール"],
      { name: "ご氏名（必須）", phone: "ご連絡先電話番号", email: "Eメール" },
    ],

    // 本人のものだと書いてある列を先に選び、そうでないと分かる列は選ばない
    [["本人氏名", "代表者メールアドレス", "本人メールアドレス"], { name: "本人氏名", email: "本人メールアドレス" }],
    [["お客様のお名前", "メール", "会員メール"], { name: "お客様のお名前", email: "会員メール" }],
    [["名前", "連絡先電話", "お電話"], { name: "名前", phone: "お電話" }],
    [["保護者携帯", "氏名", "電話番号"], { name: "氏名", phone: "電話番号" }],
    [["Name", "Emergency Contact Email", "Email"], { name: "Name", email: "Email" }],
    [["氏名", "ポイント有効期限", "会員期限"], { name: "氏名", memberUntil: "会員期限" }],
    [["氏名", "有効期限", "メンバーの期限"], { name: "氏名", memberUntil: "メンバーの期限" }],
    [["氏名", "期限", "会員証の有効期限"], { name: "氏名", memberUntil: "会員証の有効期限" }],
    [["名前", "有効期限開始日", "有効期限終了日"], { name: "名前", memberUntil: "有効期限終了日" }],
    [["名前", "契約開始日", "契約期間終了日"], { name: "名前", memberUntil: "契約期間終了日" }],
    [["名前", "終了日", "会員期間終了日"], { name: "名前", memberUntil: "会員期間終了日" }],
    // 同じ見出しが 2 つあれば、どちらか分からない
    [["氏名", "電話番号", "緊急連絡先", "電話番号", "メール"], { name: "氏名", email: "メール" }],

    // 姓と名は、同じ書き方で対になっているときだけ選ぶ。姓と名をつなげた列があれば、それだけでよい
    [["姓", "名", "氏名"], { name: "氏名" }],
    [["姓名", "名"], { name: "姓名" }],
    [["姓", "顧客名", "名"], { name: "姓", givenName: "名" }],
    [["名前", "姓（漢字）", "名（漢字）"], { name: "姓（漢字）", givenName: "名（漢字）" }],
    [["旧姓", "姓", "名"], { name: "姓", givenName: "名" }],
    [["お客様姓", "お客様名", "名"], { name: "お客様姓", givenName: "お客様名" }],
    [["本人姓", "会員姓", "会員名"], { name: "会員姓", givenName: "会員名" }],
    [["お名前（姓）", "お名前（名）"], { name: "お名前（姓）", givenName: "お名前（名）" }],
    [["【必須】氏名（姓）", "【必須】氏名（名）"], { name: "【必須】氏名（姓）", givenName: "【必須】氏名（名）" }],
    [["名字", "名前"], { name: "名字", givenName: "名前" }],
    [["氏", "名"], { name: "氏", givenName: "名" }],
    [["保護者姓", "保護者名", "電話"], { phone: "電話" }],
    [["苗字", "名前"], { name: "苗字", givenName: "名前" }],
    [["苗字", "名前", "名"], { name: "苗字", givenName: "名" }],
    [["Last Name", "First Name"], { name: "Last Name", givenName: "First Name" }],
    [["Given Name", "Family Name"], { name: "Family Name", givenName: "Given Name" }],
    [["姓", "名前", "電話"], { phone: "電話" }],
    [["姓", "名", "名", "電話"], { phone: "電話" }],
    [["姓", "姓", "名", "電話"], { phone: "電話" }],
    [["氏名", "氏名", "名前", "電話"], { phone: "電話" }],
    [["苗字", "名", "名", "名前", "電話"], { phone: "電話" }],
    [["会員姓", "名", "電話"], { phone: "電話" }],
  ];
  for (const [headings, expected] of cases)
    assert.deepEqual(guessed(headings), { ...NONE, ...expected }, headings.join());
  // 本人のものか分からない見出しは、どれも選ばない（画面で選んでもらう）
  const unknown = [
    [
      "保護者氏名",
      "緊急連絡先氏名",
      "連絡先氏名",
      "代表者名",
      "Company Name",
      "氏名（カナ）",
      "旧姓",
      "チーム名",
      "名義",
    ],
    ["緊急連絡先電話番号", "代表者電話番号", "契約者携帯", "電話番号（緊急）", "母携帯", "勤務先電話", "Parent Phone"],
    ["電話は夜に", "電話連絡の希望", "TEL/FAX", "緊急連絡先メールアドレス", "メール（保護者）", "メール配信"],
    ["Emergency Contact Email", "IPアドレス", "ポイント有効期限", "クーポン期限", "お支払期限", "登録期限"],
    ["有効期限開始日", "イベント終了日", "終了日", "期限の通知"],
  ].flat();
  for (const text of unknown) assert.deepEqual(guessed([text]), NONE, text);
});

test("1 行目が見出しかを見分ける。迷えば 1 人目とする", () => {
  assert.equal(hasHeadings(["名前", "電話番号"]), true);
  assert.equal(hasHeadings(["", "TEL"]), true);
  assert.equal(hasHeadings(["山田 太郎", "090-0000-0001"]), false);
  assert.equal(hasHeadings(["山田 太郎", "901234567"]), false);
  assert.equal(hasHeadings(["山田 太郎", "info@hotel.example.jp"]), false, "アドレスに「tel」が入っていても");
  assert.equal(hasHeadings(["山田 太郎", "1234-5678"]), false, "短い番号でも");
  assert.equal(hasHeadings(["名前", "12345678"]), true);
  // 列をはじめから選べなくても、見出しは見出し（1 人目と数えると、100 人の表が 101 人になる）
  for (const headings of [
    ["姓", "名", "名", "連絡先"],
    ["電話番号", "電話番号"],
    ["会員姓", "カナ"],
    ["代表者名", "連絡先"],
    ["保護者氏名", "カナ"],
    ["保護者のお名前", "カナ"],
    ["チーム", "代表者電話番号"],
    ["Company Name", "Contact"],
    ["Contact", "Parent Phone"],
    ["Contact", "Company Email"],
    ["チーム", "代表者メールアドレス"],
  ])
    assert.equal(hasHeadings(headings), true, headings.join());
  const people = [
    ["山田 太郎", "901234567", "期限"],
    ["山田 太郎", "090-1111-1111（携帯）"],
    ["山田 太郎", "TEL 03-1111-1111"],
    ["山田 太郎", "03-1111-1111 / 03-1111-1112", "電話は夜に"],
    ["山田 太郎", "", "期限切れ"],
    ["春名 杏名", "", "名前の読みを確かめる"],
    ["山田 太郎", "taro＠example.jp", "メール"],
  ];
  for (const person of people) assert.equal(hasHeadings(person), false, person.join());
  assert.equal(hasHeadings([]), false);
});

test("表計算ソフトで消えた、電話番号の先頭の 0 を補う。番号でなくなるものは、そのまま", () => {
  const cases = {
    "901234567": "0901234567",
    "312345678": "0312345678",
    "120123456": "0120123456",
    "9012345678": "09012345678",
    "80-1234-5678": "08012345678",
    "7012345678": "07012345678",
    "5012345678": "05012345678",
    "1234567890": "1234567890",
    "9112345678": "9112345678",
    "012345678": "012345678",
    "0312345678": "0312345678",
    "090-1234-5678": "09012345678",
    "+81 90 1234 5678": "09012345678",
    "12345678": "12345678",
    "90123456789": "90123456789",
    x901234567: "x901234567",
    "": "",
  };
  for (const [sent, phone] of Object.entries(cases)) assert.equal(restoreZero(sent), phone, sent);
});

test("期限の日付を、よくある書き方から読む。期間や、日付でないものは、読み違えずにそのまま返す", () => {
  const same = ["2027/3/31", "2027-03-31", "2027.3.31", "2027年3月31日", "２０２７／３／３１", " 2027/03/31 "];
  const timed = ["2027/3/31 0:00", "2027/3/31 00:00:00", "2027-03-31T00:00:00", "2027年3月31日(水)", "2027/3/31（水）"];
  for (const text of [...same, ...timed]) assert.equal(isoDay(text), "2027-03-31", text);
  assert.equal(isoDay("2027/4/1"), "2027-04-01");
  for (const text of [
    "2026/4/1〜2027/3/31",
    "2026/4/1-2027/3/31",
    "2026-04-01 ~ 2027-03-31",
    "2026年4月1日から1年",
    "2027.3.31.5",
    "2027/3/310",
    "2027/3/31 0:00x",
    "27/3/31",
    "12027/3/31",
    "R9.3.31",
    "46477",
    "無期限",
    "",
  ])
    assert.equal(isoDay(text), text.normalize("NFKC"), text);
});

test("表の中の同じ人を見つける。アドレスか、電話番号と名前が同じ人。アドレスが違えば、別の人", () => {
  const seen = (n: string, name: string, phone: string, email = "") => ({ n, name, phone, email });
  const cases: [why: string, people: ReturnType<typeof seen>[], twins: (string | null)[]][] = [
    ["アドレスが同じ", [seen("2", "山田", "", "a@x"), seen("3", "佐藤", "090", "a@x")], [null, "2"]],
    ["番号と名前が同じ", [seen("2", "山田", "090"), seen("3", "山田", "090")], [null, "2"]],
    ["番号だけが同じ", [seen("2", "山田", "090"), seen("3", "佐藤", "090")], [null, null]],
    ["名前だけが同じ", [seen("2", "山田", "", "a@x"), seen("3", "山田", "", "b@x")], [null, null]],
    ["片方だけアドレスがある", [seen("2", "山田", "090", "a@x"), seen("3", "山田", "090")], [null, "2"]],
    ["もう片方だけアドレスがある", [seen("2", "山田", "090"), seen("3", "山田", "090", "a@x")], [null, "2"]],
    ["アドレスが違う", [seen("2", "山田", "090", "a@x"), seen("3", "山田", "090", "b@x")], [null, null]],
    [
      "アドレスの同じ人を、番号と名前の同じ人より先に見る",
      [seen("2", "山田", "090"), seen("3", "佐藤", "", "a@x"), seen("4", "山田", "090", "a@x")],
      [null, null, "3"],
    ],
    [
      "同じ人とした行は、覚えない",
      [seen("2", "山田", "090"), seen("3", "山田", "090", "a@x"), seen("4", "佐藤", "080", "a@x")],
      [null, "2", null],
    ],
    [
      "はじめの人のまま",
      [seen("2", "山田", "090", "a@x"), seen("3", "山田", "090", "b@x"), seen("4", "山田", "090")],
      [null, null, "2"],
    ],
  ];
  for (const [why, people, twins] of cases) {
    const twinOf = sameFinder();
    assert.equal(typeof twinOf, "function");
    assert.deepEqual(
      people.map((person) => twinOf(person)?.n ?? null),
      twins,
      why,
    );
  }
});

test("CSV に書き出すと、式として動く文字で始まる値が、ただの文字になる。読み直すと、元の値に戻る", () => {
  assert.equal(
    toCsv([
      ["=1+1", "+81", "-1", "@a"],
      ["＝1", "＋81", "－1", "＠a"],
      ['a"b', "a=b", "", "1\n2"],
    ]),
    `"'=1+1","'+81","'-1","'@a"\r\n"'＝1","'＋81","'－1","'＠a"\r\n"a""b","a=b","","1\n2"`,
  );
  const rows = [
    ["2", "=HYPERLINK(1)", "+81", '山田 "太郎"'],
    ["3", "a\tb", "1\n2,3", "＠x"],
  ];
  assert.deepEqual(readTable(toCsv(rows)), rows);
  // 表計算ソフトが UTF-8 と分かるように、BOM を付ける
  assert.equal(csvFile([["a"], ["b"]]), '\uFEFF"a"\r\n"b"\r\n');
});

test("ひな形の見出しは、そのまま読める", () => {
  assert.equal(CUSTOMERS_CSV, '\uFEFF"名前","電話番号","メールアドレス","メンバーの期限"\r\n');
  const first = ["名前", "電話番号", "メールアドレス", "メンバーの期限"];
  assert.deepEqual(readTable(CUSTOMERS_CSV.replace("\uFEFF", "")), [first, [""]]);
  assert.equal(hasHeadings(first), true);
  assert.deepEqual(guessed(first), {
    name: "名前",
    givenName: "",
    phone: "電話番号",
    email: "メールアドレス",
    memberUntil: "メンバーの期限",
  });
  assert.equal(MAX_PART, 100);
});
