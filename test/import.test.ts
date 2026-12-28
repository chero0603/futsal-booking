// お客さんの名簿と、先の予約と休業の表の読み方（src/domain/import.ts）と、イベントの表の読み方（src/domain/import-events.ts）。同じ決まりで行を分ける、画面のスクリプト（src/client/import-rules.client.js）も確かめる。
// 決まりは docs/booking-staff.md「取り込み」。数の多い表は test/import-tables.test.ts、DB は test/import-db.test.ts、画面は test/import-screens.test.ts
import assert from "node:assert/strict";
import type { CourtRate } from "../src/domain/court-rate.ts";
import { toCsv } from "../src/domain/csv.ts";
import { customersCsv } from "../src/domain/customer.ts";
import { CLOSE_HOURS, closeText } from "../src/domain/event.ts";
import {
  BOOKING_COLUMNS,
  bookingRefusal,
  clashFinder,
  closureChecker,
  CLOSURE_COLUMNS,
  COLUMNS,
  CUSTOMERS_CSV,
  guessBookingColumns,
  guessClosureColumns,
  guessColumns,
  guestLinker,
  guestMark,
  hasHeadings,
  hasUseHeadings,
  isoDay,
  isFilled,
  isOver,
  type Matched,
  matchName,
  MAX_PARTS,
  readAmount,
  readSpan,
  readTable,
  restoreZero,
  sameFinder,
  tieFinder,
} from "../src/domain/import.ts";
import {
  courtSets,
  EVENT_COLUMNS,
  headingOf,
  eventChecker,
  guessEventColumns,
  hasEventHeadings,
  plainCount,
  plainFee,
  readClose,
} from "../src/domain/import-events.ts";
import { timeOf } from "../src/domain/jst.ts";
import { decision as test } from "./decision.ts";
import { client, halvesOf } from "./import-client.ts";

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
  // 1 行目に、閉じていない引用符があっても、タブで分ける
  [
    "1 行目が、閉じていない引用符で始まる、貼り付けた表",
    '"山田 太郎\t090\n佐藤\t080\n鈴木\t070',
    [
      ['"山田 太郎', "090"],
      ["佐藤", "080"],
      ["鈴木", "070"],
    ],
  ],
  [
    "1 行目の途中に引用符が 1 つだけある、貼り付けた表",
    '山田 "太郎\t090\n佐藤\t"済"\n鈴木\t070',
    [
      ['山田 "太郎', "090"],
      ["佐藤", "済"],
      ["鈴木", "070"],
    ],
  ],
  [
    "1 行目の始まりと、後の行の終わりが引用符 1 つの、貼り付けた表",
    '"山田 太郎\t090\n佐藤\t080"\n鈴木\t070',
    [
      ['"山田 太郎', "090"],
      ["佐藤", '080"'],
      ["鈴木", "070"],
    ],
  ],
  [
    "1 行目が閉じていない引用符で始まり、後の行に囲んだ値がある、貼り付けた表",
    '"山田 太郎\t090\t東京\n佐藤\t080\t"済"\n鈴木\t070\t"済"み',
    [
      ['"山田 太郎', "090", "東京"],
      ["佐藤", "080", "済"],
      ["鈴木", "070", '"済"み'],
    ],
  ],
  [
    "1 行目の始まりと終わりが引用符 1 つの、貼り付けた表",
    '"\t山田\t"\n佐藤\t鈴木\t田中',
    [
      ['"', "山田", '"'],
      ["佐藤", "鈴木", "田中"],
    ],
  ],
  [
    "1 行目の後の値にだけ、囲んだ改行のある CSV",
    '山田,"1\t2\n3"\n佐藤,\t',
    [
      ["山田", "1\t2\n3"],
      ["佐藤", ""],
    ],
  ],
  [
    "1 行目の始まりと終わりが引用符 1 つで、後の値にカンマがある、貼り付けた表",
    '"山田\t090\t"\n佐藤\t080\t東京, 大阪',
    [
      ['"山田', "090", '"'],
      ["佐藤", "080", "東京, 大阪"],
    ],
  ],
  [
    "1 行目の始まりと終わりが引用符 1 つで、次の行の始まりが、改行とカンマのある値の、貼り付けた表",
    '"山田\t090"\n"東京, 1\n2"\t080\n鈴木\t070',
    [
      ['"山田', '090"'],
      ["東京, 1\n2", "080"],
      ["鈴木", "070"],
    ],
  ],
  [
    "1 行目の始まりが引用符 1 つで、最後の値に、改行・カンマ・引用符 1 つがある、1 行だけの貼り付けた表",
    '"\t"\n1, 2\n3"\t済"',
    [['"', "1, 2\n3", '済"']],
  ],
  ["始まりと終わりが引用符 1 つの、1 行だけの貼り付けた表", '"山田\t090\t"', [['"山田', "090", '"']]],
  [
    "1 行目の囲んだ値に、2 つ続く引用符と、タブがある CSV",
    '山田,"「""1""番」\t2"\n佐藤,3',
    [
      ["山田", '「"1"番」\t2'],
      ["佐藤", "3"],
    ],
  ],
  ["書き出したときに付けた「'」は外す", "'=1+1,'＋81,'山田,''-", [["=1+1", "＋81", "'山田", "''-"]]],
  [
    "元から「'」の付いた値に、書き出したときに付けた「' 」も外す。「'」の続く値は、ほかで作った表のものなので、変えない",
    "名前,メールアドレス\n鈴木,' '+taro@example.jp\n佐藤,'+taro@example.jp\n田中,''+taro@example.jp",
    [
      ["名前", "メールアドレス"],
      ["鈴木", "'+taro@example.jp"],
      ["佐藤", "+taro@example.jp"],
      ["田中", "''+taro@example.jp"],
    ],
  ],
];

test("貼り付けた表と CSV を、行と値に分ける。引用符が閉じていない値があっても、ほかの行を巻き込まない", () => {
  for (const [why, text, expected] of TABLES) assert.deepEqual(readTable(text), expected, why);
});

test("画面のスクリプトは、サーバーと同じ所で、行を分ける", () => {
  for (const [why, text, table] of TABLES) {
    const records = [...client.records(text).rows];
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

/** 空の行を除く。分けて送ると、分ごとに、終わりの改行の後が、空の行になる */
const filled = (rows: string[][]) => rows.filter(isFilled);
/** 画面のスクリプトの送り方のとおりに、at 行目の前で 2 つに分けて読む */
const readParts = (text: string, at: number) =>
  filled(halvesOf(text, at).flatMap(({ part, width }) => readTable(part, width)));

test("見出しの無い表を、どこで 2 つに分けて送っても、列の数を一緒に送れば、つなげて読んだものと同じになる", () => {
  for (const [why, text, table] of TABLES)
    for (const at of client.records(text).rows.keys())
      assert.deepEqual(readParts(text, at), filled(table), `${why} ${at}`);
});

test('最後の分が 2 行だけで、行の終わりと次の行の始まりが「"」でも、列の数を一緒に送れば、2 人のまま', () => {
  const people = Array.from({ length: 100 }, (_, i) => [`人 ${i}`, "090", ""]);
  const last = [
    ["山田", "080", '"'],
    ['"', "070", "済"],
  ];
  const paste = (rows: string[][]) => rows.map((cells) => `${cells.join("\t")}\n`).join("");
  assert.deepEqual(readParts(paste([...people, ...last]), 100), [...people, ...last]);
  // 見出しの値に改行があると、見出しと一緒に送っても、列の数は分からない
  const heading = '"名\n前"\t電話\t備考\n';
  const { rows, width } = client.records(heading + paste([...people, ...last]));
  assert.deepEqual([rows.length, width], [104, 3]);
  assert.deepEqual(filled(readTable([rows[0], ...rows.slice(101)].join(""), width)), [
    ["名\n前", "電話", "備考"],
    ...last,
  ]);
});

test("見出しの無い CSV は、分けて送った分の 1 行目の値にタブがあっても、カンマで分ける", () => {
  const people = [
    ["山田", "090", "1"],
    ["佐藤", "080", "2\t3"],
    ["鈴木", "070", "4"],
  ];
  assert.deepEqual(readParts(people.map((cells) => cells.join()).join("\n"), 1), people);
});

test("送られた列の数より列の多い行があっても、行を足さず、だれも抜けない", () => {
  assert.deepEqual(readTable("山田\t090\t済\n佐藤\t080", 2), [
    ["山田", "090", "済"],
    ["佐藤", "080"],
  ]);
});

test("1 行目が、タブの入った題名だけの CSV も、カンマで分ける。後の値に、タブがあっても（囲んでいなくても）、どこで分けて送っても、列の数を一緒に送れば同じ", () => {
  const title = "会員名簿\t2026年";
  const cases = [
    { text: `\n"${title}"\n名前,電話\n山田,090`, table: [[title], ["名前", "電話"], ["山田", "090"]] },
    { text: `\n"${title}"\n名前,電話\n山\t田,090`, table: [[title], ["名前", "電話"], ["山\t田", "090"]] },
    // 題名に改行があっても、題名の後に、題名の続き（カンマもタブも無い行）があっても同じ
    {
      text: `"${title}\n改訂"\n名前,電話\n山\t田,090`,
      table: [[`${title}\n改訂`], ["名前", "電話"], ["山\t田", "090"]],
    },
    { text: `"${title}"\n改訂\n名前,電話\n山田,\t`, table: [[title], ["改訂"], ["名前", "電話"], ["山田", ""]] },
    // 題名の次の行から、囲んでいないタブがあるもの。どれかの行にタブが無ければ、貼り付けた表ではない
    { text: `"${title}"\n山\t田,090\n佐藤,080`, table: [[title], ["山\t田", "090"], ["佐藤", "080"]] },
    {
      text: `"${title}"\n山\t田,090\n鈴\t木,070\n佐藤,080\n`,
      table: [[title], ["山\t田", "090"], ["鈴\t木", "070"], ["佐藤", "080"]],
    },
    // 題名の次の行から、囲んだ値の中にタブがあるもの
    { text: `"${title}"\n"山\t田",090\n佐藤,080`, table: [[title], ["山\t田", "090"], ["佐藤", "080"]] },
    { text: `"${title}"\n"山\t田",090`, table: [[title], ["山\t田", "090"]] },
  ];
  for (const { text, table } of cases) {
    assert.deepEqual(filled(readTable(text)), table);
    for (const at of client.records(text).rows.keys()) assert.deepEqual(readParts(text, at), table, `${text} ${at}`);
  }
});

test('2 列の表でも、行の終わりの「"」と、次の行の始まりの「"」の間を、1 つの値と読まない', () => {
  assert.deepEqual(readTable('山田\t"\n"\t090\n佐藤\t080'), [
    ["山田", '"'],
    ['"', "090"],
    ["佐藤", "080"],
  ]);
});

test("空の値と、カンマと引用符だけの値しか無い行は、空の行とする。ほかの文字が 1 つでもあれば、人のいる行", () => {
  for (const cells of [[""], ["", ""], ['"', '"'], [",", '",', ""], ["　", "\t"], []])
    assert.equal(isFilled(cells), false);
  for (const cells of [["", "山田"], ['"', "-"], ['"済"'], ["0"], ["'"]]) assert.equal(isFilled(cells), true);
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

const NONE = { name: "", givenName: "", phone: "", email: "", memberUntil: "" };

test("見出しの違う表で、名前・電話番号・メールアドレス・メンバーの期限の列を選ぶ", () => {
  assert.deepEqual(
    COLUMNS.map(({ label }) => label),
    ["名前", "名（姓と名の列が分かれているとき）", "電話番号", "メールアドレス", "メンバーの期限"],
  );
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
    [["氏 名", "【必須】電話番号", "メール"], { name: "氏 名", phone: "【必須】電話番号", email: "メール" }],
    // 当たる列が 2 つあれば、電話番号は携帯、アドレスは「アドレス」、期限は会員のもの
    [["電話番号", "携帯電話", "メール", "メールアドレス"], { phone: "携帯電話", email: "メールアドレス" }],
    [["名前", "有効期限", "会員期限"], { name: "名前", memberUntil: "会員期限" }],
    // 姓と名をつなげた列があれば、それだけでよい
    [["姓", "名", "氏名"], { name: "氏名" }],
    [["名前", "お名前（姓）", "お名前（名）"], { name: "お名前（姓）", givenName: "お名前（名）" }],
    [["名前", "旧姓", "氏名"], { name: "氏名" }],
    [["氏名（カナ）", "名前"], { name: "名前" }],
  ];
  for (const [headings, expected] of cases)
    assert.deepEqual(guessed(headings), { ...NONE, ...expected }, headings.join());
  const known = {
    name: ["氏名", "ご氏名", "姓名", "お客様氏名", "会員氏名", "Full Name"],
    alias: ["名前", "お名前", "お客様名", "顧客名", "会員名", "Name"],
    phone: [
      "携帯電話番号",
      "携帯電話",
      "携帯番号",
      "携帯",
      "Mobile",
      "電話番号",
      "お電話番号",
      "電話",
      "TEL",
      "Phone Number",
      "Phone",
    ],
    email: ["メールアドレス", "Email Address", "Eメール", "E-mail", "メール", "Mail"],
    memberUntil: ["メンバーの期限", "会員期限", "会員有効期限", "有効期限"],
  };
  for (const [id, headings] of Object.entries(known))
    for (const text of headings)
      assert.deepEqual(guessed(["番号", text]), { ...NONE, [id === "alias" ? "name" : id]: text }, text);
  for (const [family, given] of [
    ["姓", "名"],
    ["氏名（姓）", "氏名（名）"],
    ["お名前（姓）", "お名前（名）"],
    ["Last Name", "First Name"],
    ["Family Name", "Given Name"],
  ] as const)
    assert.deepEqual(guessed([given, family]), { ...NONE, name: family, givenName: given }, family);
});

test("本人のものか分からない見出しと、どちらか分からない見出しは、選ばない（画面で選ぶ）", () => {
  const unknown = [
    ["保護者氏名", "緊急連絡先氏名", "代表者名", "Company Name", "氏名（カナ）", "旧姓", "チーム名", "名義", "名"],
    ["緊急連絡先電話番号", "代表者電話番号", "電話番号（緊急）", "母携帯", "勤務先電話", "Parent Phone", "TEL/FAX"],
    ["緊急連絡先メールアドレス", "代表者メールアドレス", "メール（保護者）", "メール配信", "Emergency Contact Email"],
    ["ポイント有効期限", "クーポン期限", "お支払期限", "有効期限開始日", "イベント終了日", "期限の通知"],
  ].flat();
  for (const text of unknown) assert.deepEqual(guessed([text]), NONE, text);
  // 同じ見出しが 2 つ
  assert.deepEqual(guessed(["氏名", "電話番号", "電話番号", "電話"]), { ...NONE, name: "氏名" });
  assert.deepEqual(guessed(["氏名", "氏名", "名前"]), NONE);
  // 姓の列があるのに、名の列が分からない。姓か名だけを、名前にしない
  for (const names of [
    ["姓", "名", "名"],
    ["姓", "姓", "名"],
    ["姓", "名前"],
    ["苗字", "名前"],
    ["名字", "お名前"],
    ["氏", "名前"],
    ["お客様姓", "お客様名"],
    ["Surname", "Name"],
    ["Last Name", "Name"],
    ["Family Name", "Name"],
  ])
    assert.deepEqual(guessed(names), NONE, names.join());
});

test("名前の列の見出しがあれば、1 行目を見出しとする。無ければ、1 人目とする（どちらも、画面で選び直せる）", () => {
  for (const headings of [
    ["名前", "電話番号"],
    ["番号", "お客様名"],
    ["姓", "名", "名", "連絡先"],
    ["氏名", "氏名"],
    ["Last Name", "First Name"],
  ])
    assert.equal(hasHeadings(headings), true, headings.join());
  for (const cells of [
    ["山田 太郎", "090-0000-0001"],
    ["山田 太郎", "", "", "要確認：電話番号"],
    ["山田 太郎", "", "メール"],
    ["春名 杏名", "", "名前の読みを確かめる"],
    ["代表者名", "連絡先"],
    ["", "TEL"],
    [],
  ])
    assert.equal(hasHeadings(cells), false, cells.join());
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

const guest = (name: string, phone: string, email: string | null = null) => ({ name, phone, email });
test("取り込む予約を、お客さんと結ぶ。足す人は、同じ人なら 1 人にし、後の行のアドレスも登録する", () => {
  const [yamada, mailed] = [guest("山田 太郎", "090"), guest("山田 太郎", "090", "a@x")];
  const old: Matched = { id: "c1", ...yamada, memberUntil: null, isNew: false };
  const member = { ...old, email: "a@x", memberUntil: "2027-03-31" };
  const cases: [string, [ReturnType<typeof guest>, Matched?][], string[]][] = [
    ["電話番号と、空白を除いた名前が同じ", [[yamada], [guest("山田太郎", "090")]], ["new 2 -", "new 2 -"]],
    [
      "番号か名前だけが同じ",
      [[yamada], [guest("山田 太郎", "080")], [guest("佐藤", "090")]],
      ["new 2 -", "new 3 -", "new 4 -"],
    ],
    ["アドレスが同じ", [[mailed], [guest("佐藤", "", "a@x")]], ["new 2 a@x", "new 2 a@x"]],
    [
      "番号の無い人どうしは、名前が同じでも別の人",
      [[guest("山田", "", "a@x")], [guest("山田", "", "b@x")]],
      ["new 2 a@x", "new 3 b@x"],
    ],
    [
      "後の行のアドレスを登録し、その後はそれで見分ける",
      [[yamada], [mailed], [guest("佐藤", "", "a@x")]],
      ["new 2 a@x", "new 2 a@x", "new 2 a@x"],
    ],
    [
      "アドレスのある人とは、番号と名前だけでは結ばない",
      [[mailed], [yamada], [yamada]],
      ["new 2 a@x", "new 3 -", "new 3 -"],
    ],
    ["違うアドレス", [[mailed], [guest("山田 太郎", "090", "b@x")]], ["new 2 a@x", "new 3 b@x"]],
    [
      "登録済みの人。前からいる人のアドレスは決めない",
      [
        [mailed, old],
        [yamada, old],
        [guest("山田 太郎", "090", "b@x"), old],
      ],
      ["c1 2 -", "c1 2 -", "c1 2 -"],
    ],
    [
      "前からいる人にした行と、アドレスが同じ",
      [[mailed, old], [guest("佐藤", "", "a@x")], [guest("佐藤", "")]],
      ["c1 2 -", "c1 2 -", "new 4 -"],
    ],
    [
      "同じアドレスの人を先に足すなら、番号と名前が同じ人より先",
      [[guest("佐藤", "", "a@x")], [mailed, old]],
      ["new 2 a@x", "new 2 a@x"],
    ],
    [
      "メンバーは、アドレスがあっても、番号と名前で結ぶ",
      [
        [yamada, member],
        [mailed, member],
      ],
      ["c1 2 a@x 2027-03-31", "c1 2 a@x 2027-03-31"],
    ],
    [
      "足す人のアドレスが決まった後は、番号と名前だけでは結ばない",
      [[yamada], [mailed], [yamada], [yamada]],
      ["new 2 a@x", "new 2 a@x", "new 4 -", "new 4 -"],
    ],
    [
      "同じ番号と名前の、アドレスのある人が間に入っても、アドレスの無い人に結ぶ",
      [[guest("佐藤", "", "a@x")], [yamada], [mailed], [yamada]],
      ["new 2 a@x", "new 3 -", "new 2 a@x", "new 3 -"],
    ],
    [
      "前からいる人と、アドレスだけが同じ行の、番号と名前では結ばない",
      [[mailed, old], [guest("佐藤", "090", "a@x")], [guest("佐藤", "090")]],
      ["c1 2 -", "c1 2 -", "new 4 -"],
    ],
    [
      "この回で足した人にも、後の行のアドレスを登録する",
      [
        [yamada, { ...old, isNew: true }],
        [mailed, { ...old, isNew: true }],
        [yamada, { ...old, isNew: true }],
        [mailed, { ...old, isNew: true }],
      ],
      ["c1 2 a@x", "c1 2 a@x", "new 4 -", "c1 2 a@x"],
    ],
    [
      "アドレスの決まった人と違うアドレス。メンバーなら、アドレスの無い行は同じ人",
      [
        [mailed, { ...old, isNew: true, memberUntil: "2027-03-31" }],
        [guest("山田 太郎", "090", "b@x"), { ...old, isNew: true, memberUntil: "2027-03-31" }],
        [yamada, { ...old, isNew: true, memberUntil: "2027-03-31" }],
      ],
      ["c1 2 a@x 2027-03-31", "new 3 b@x", "c1 2 a@x 2027-03-31"],
    ],
  ];
  for (const [why, list, expected] of cases) {
    const found = new Map(list.flatMap(([, one], i) => (one ? [[`${i + 2}`, one] as const] : [])));
    const link = guestLinker(found);
    const people = list.map(([one], i) => link({ n: `${i + 2}`, ...one }));
    assert.deepEqual(
      people.map(({ customerId, who, email, memberUntil }) =>
        [customerId ?? "new", who, email ?? "-", memberUntil].filter(Boolean).join(" "),
      ),
      expected,
      why,
    );
  }
});

test("前の分の行を先に渡せば、分けて送っても、同じアドレスの行は同じ人になる。登録済みの人は、引いたときの中身も返す", () => {
  const old = { ...guest("山田 太郎", "090"), id: "c1", memberUntil: "2027-03-31", isNew: false };
  const link = guestLinker(new Map([["2", old]]));
  link({ n: "2", ...guest("山田太郎", "090", "a@x") });
  const own = link({ n: "52", ...guest("佐藤", "", "a@x") });
  assert.deepEqual([own.customerId, own.known, own.memberUntil], ["c1", old, "2027-03-31"]);
  const added = link({ n: "53", ...guest("佐藤", "", "b@x") });
  assert.deepEqual([added.customerId, added.known], [null, null]);
});

test("1 行が入らないと、お客さんが変わるかもしれない行を、束にする。連絡先と名前がどれも同じ行どうしは、束にしない", () => {
  const [yamada, mailed] = [guest("山田 太郎", "090"), guest("山田太郎", "090", "a@x")];
  // 同じ文字の行が、同じ束。1 行ずつなら「-」
  const cases: [why: string, list: ReturnType<typeof guest>[], ties: string][] = [
    ["どこも同じでない", [yamada, guest("佐藤", "080", "a@x")], "--"],
    ["連絡先と名前が、どれも同じ", [mailed, mailed, mailed], "---"],
    ["アドレスの無い、同じ人", [yamada, guest("山田太郎", "090")], "--"],
    ["番号と名前が同じで、アドレスは片方だけ", [yamada, mailed, yamada], "aaa"],
    ["番号と名前が同じで、アドレスが違う", [mailed, guest("山田 太郎", "090", "b@x")], "aa"],
    ["アドレスだけが同じ", [mailed, guest("佐藤", "080", "a@x")], "aa"],
    ["アドレスが同じで、番号が無い", [mailed, guest("山田 太郎", "", "a@x")], "aa"],
    ["番号の無い人どうしは、アドレスで分ける", [guest("山田", "", "a@x"), guest("山田", "", "b@x")], "--"],
    ["番号か名前だけが同じ", [yamada, guest("佐藤", "090"), guest("山田 太郎", "080")], "---"],
    [
      "ほかの行をはさんでつながる。関わりのない束とは分ける",
      [yamada, guest("佐藤", "", "a@x"), guest("鈴木", "070"), mailed, guest("鈴木", "070", "b@x"), guest("林", "060")],
      "aabab-",
    ],
  ];
  for (const [why, list, expected] of cases) {
    const rows = list.map((one, i) => ({ n: `${i + 2}`, ...one }));
    const ties = rows.map(tieFinder(list));
    const names = [...new Set(ties.filter((tie, i) => tie !== rows[i]?.n))];
    assert.equal(ties.map((tie, i) => (tie === rows[i]?.n ? "-" : "ab"[names.indexOf(tie)])).join(""), expected, why);
  }
  assert.equal(tieFinder([])({ n: "2", ...yamada }), "2");
});

test("お客さんの要約は、名前か連絡先が違えば変わり、名前の空白では変わらない", () => {
  const sent = guest("山田 太郎", "0900000001", "a@x");
  assert.equal(guestMark(sent), guestMark({ ...sent, name: "山田太郎" }));
  const others = [
    guest("山田 次郎", "0900000001", "a@x"),
    guest("太郎 山田", "0900000001", "a@x"),
    guest("山田 太郎", "0900000010", "a@x"),
    guest("山田 太郎", "", "a@x"),
    guest("山田 太郎", "0900000001", "b@x"),
    guest("山田 太郎", "0900000001"),
    guest("山田 太郎", "0900000001", "null"),
  ];
  const marks = [sent, ...others].map(guestMark);
  assert.equal(new Set(marks).size, marks.length);
  assert.ok(
    marks.every((mark) => mark === (mark | 0)),
    "32 ビット",
  );
});

test("書き出した CSV を読み直すと、元の値に戻る。お客さんの書き出しは、そのまま取り込める", () => {
  const rows = [
    ["2", "=HYPERLINK(1)", "+81", '山田 "太郎"'],
    ["3", "a\tb", "1\n2,3", "＠x"],
    ["09012345678", "00", "0", '="090"'],
  ];
  assert.deepEqual(readTable(toCsv(rows)), rows);
  const people = [
    ["山田 太郎", "09012345678", "taro@example.jp", "2027-03-31"],
    ["佐藤 花子", "0312345678", "", ""],
    // 別の人のアドレス。どちらも、会員登録と、お客さんの画面で入れられる
    ["鈴木 一", "", "+taro@example.jp", ""],
    ["鈴木 二", "", "'+taro@example.jp", ""],
    ["鈴木 三", "", "''+taro@example.jp", ""],
  ];
  const file = customersCsv(people).replace("\uFEFF", "").trimEnd();
  const [headings = [], ...read] = readTable(file);
  assert.deepEqual(read, people);
  assert.equal(hasHeadings(headings), true);
  // 表計算ソフトで開いて、上書きして保存したもの（="090" は、中の文字になる）
  const opened = file.replace(/"=""(\d+)"""/g, "$1").replaceAll('"', "");
  assert.deepEqual(readTable(opened), [headings, ...people]);
  assert.deepEqual(readTable('山田,"=""09012345678"""\n佐藤,="0312345678"\n高橋,09012345678'), [
    ["山田", "09012345678"],
    ["佐藤", "0312345678"],
    ["高橋", "09012345678"],
  ]);
  // 直しが要る人の CSV
  const left = [
    ["行", "名前", "電話番号", "メールアドレス", "メンバーの期限", "理由"],
    ["4", "'-1", "", "'+taro@example.jp", "", "4 行目"],
    ["5", "", "", "+a@example.jp", "", ""],
  ];
  assert.deepEqual(readTable(toCsv(left)), left);
});

test("確かめる画面で持ち回る行は、「'」で始まる値も、書いたときの値に戻る", () => {
  const rows = [
    ["2", "鈴木", "", "'+taro@example.jp", ""],
    ["3", "佐藤", "09012345678", "''+taro@example.jp", "2027-03-31"],
    ["4", "田中", "", "+taro@example.jp", ""],
  ];
  assert.deepEqual(readTable(toCsv(rows)), rows);
});

test("ほかのサービスの名簿と、ひな形に書いたものは、「'」の続く値を、別の値に変えない", () => {
  const values = ["''+taro@example.jp", "'''+taro@example.jp", "''＠a", "''-", "''", "'", "'山田", "+taro@example.jp"];
  for (const heading of [
    ["氏名", "TEL", "メール", "会員期限"],
    ["お名前", "電話番号", "メールアドレス", "メンバーの期限"],
    // お客さんの書き出しと、ひな形と、直しが要る人の CSV と、たまたま同じ見出し
    ["名前", "電話番号", "メールアドレス", "メンバーの期限"],
    ["行", "名前", "電話番号", "メールアドレス", "メンバーの期限", "理由"],
  ])
    for (const mark of [",", "\t"]) {
      const lines = [heading, ...values.map((value) => heading.map(() => value))];
      assert.deepEqual(readTable(lines.map((cells) => cells.join(mark)).join("\n")), lines, heading.join(mark));
    }
  // 見出しの無い名簿
  assert.deepEqual(readTable("鈴木,''+taro@example.jp\n山田,'山田"), [
    ["鈴木", "''+taro@example.jp"],
    ["山田", "'山田"],
  ]);
});

test("「' 」を付ける決まりになる前に書き出した、直しが要る人の CSV も、「'」の続くアドレスを変えない", () => {
  const written = [
    '"行","名前","電話番号","メールアドレス","メンバーの期限","理由"',
    `"2","","","''+taro@example.jp","","2 行目：名前を入力してください。"`,
    `"3","","","'+jiro@example.jp","","3 行目：名前を入力してください。"`,
  ];
  assert.deepEqual(
    readTable(written.join("\r\n")).map((cells) => cells[3]),
    ["メールアドレス", "''+taro@example.jp", "+jiro@example.jp"],
  );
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
  assert.deepEqual(MAX_PARTS, { customers: 100, bookings: 50, closures: 50, events: 50 });
});

// ---------- 予約と休業 ----------

const h = (hour: number, minute = 0) => hour * 60 + minute;

/** 予約の表の見出しから選んだ列の、見出し（選ばなかった列は除く） */
const guessedUse = (guess: (first: string[]) => Record<string, string>, headings: string[]) =>
  Object.fromEntries(Object.entries(guess(headings)).flatMap(([id, at]) => (at ? [[id, headings[Number(at)]]] : [])));

test("予約の表の見出しから、日付・時刻・コート・お客さん・チーム名・種類・料金・メモの列を選ぶ。「予約日」のように、はっきりしない見出しは選ばない", () => {
  assert.deepEqual(
    BOOKING_COLUMNS.map(({ label }) => label),
    [
      "日付",
      "始まりの時刻",
      "終わりの時刻",
      "コート",
      "名前",
      "名（姓と名の列が分かれているとき）",
      "電話番号",
      "メールアドレス",
      "チーム名",
      "料金の種類",
      "料金",
      "メモ",
    ],
  );
  const cases: Record<string, string>[] = [
    {
      date: "利用日",
      start: "開始時刻",
      end: "終了時刻",
      court: "コート名",
      name: "お客様名",
      phone: "TEL",
      email: "メール",
      teamName: "チーム名",
      kind: "料金区分",
      price: "料金",
      memo: "備考",
    },
    { date: "ご利用日", start: "利用時間", court: "利用コート", name: "姓", givenName: "名", memo: "メモ" },
    { date: "日付", start: "時間帯", name: "予約者名" },
    // 予約者名より、いつもの名前の見出しを先に選ぶ
    { name: "氏名" },
  ];
  for (const columns of cases) {
    const headings = ["予約番号", ...Object.values(columns).reverse()];
    assert.deepEqual(guessedUse(guessBookingColumns, headings), columns, headings.join());
  }
  assert.deepEqual(guessedUse(guessBookingColumns, ["予約者名", "氏名"]), { name: "氏名" });
  const known = {
    date: ["日付", "利用日", "ご利用日", "使用日", "開催日", "利用日時", "ご利用日時"],
    start: [
      "開始時刻",
      "開始時間",
      "開始",
      "利用開始時刻",
      "利用開始時間",
      "利用時間",
      "時間帯",
      "時間",
      "始まりの時刻",
    ],
    end: ["終了時刻", "終了時間", "終了", "利用終了時刻", "利用終了時間", "終わりの時刻"],
    court: ["コート", "コート名", "利用コート"],
    name: ["予約者名", "予約者氏名"],
    teamName: ["チーム名", "チーム", "団体名"],
    kind: ["料金の種類", "料金種別", "料金区分"],
    price: ["料金", "利用料金", "コート料金"],
    memo: ["メモ", "備考"],
  };
  for (const [id, headings] of Object.entries(known))
    for (const text of headings)
      assert.deepEqual(guessedUse(guessBookingColumns, ["番号", text]), { [id]: text }, text);
  for (const text of ["予約日", "予約日時", "受付日", "合計", "区分", "人数", "有効期限", "日付（受付）", "支払料金"])
    assert.deepEqual(guessedUse(guessBookingColumns, [text]), {}, text);
  assert.deepEqual(guessedUse(guessBookingColumns, ["日付", "日付", "開始"]), { start: "開始" }, "同じ見出しが 2 つ");
});

test("休業の表の見出しから、日付・時刻・コート・理由の列を選ぶ", () => {
  assert.deepEqual(
    CLOSURE_COLUMNS.map(({ label }) => label),
    ["日付", "始まりの時刻", "終わりの時刻", "コート", "理由"],
  );
  for (const note of ["理由", "休業理由", "休業の理由"]) {
    const columns = { date: "日付", start: "開始", end: "終了", court: "コート", note };
    assert.deepEqual(guessedUse(guessClosureColumns, Object.values(columns)), columns);
  }
  assert.deepEqual(guessedUse(guessClosureColumns, ["備考", "名前", "料金"]), {});
});

test("予約と休業の表は、日付か時刻か名前の見出しがあれば、1 行目を見出しとする", () => {
  for (const headings of [["利用日"], ["コート", "開始時刻"], ["番号", "終了"], ["予約日", "お名前"], ["姓", "名"]])
    assert.equal(hasUseHeadings(headings), true, headings.join());
  for (const cells of [["2027/1/5", "19:00", "コート", "メモ"], ["予約日", "料金"], []])
    assert.equal(hasUseHeadings(cells), false, cells.join());
});

/** 日付・始まり・終わりの欄を読む。読めなければ、直す欄と、わけ */
const read = (date: string, start = "", end = "", canBeDay = false) => readSpan({ date, start, end }, canBeDay);
const FIFTH = "2027-01-05";
const EVENING = { date: FIFTH, start: h(19), end: h(21) };
const NO_DAY = { field: "date", message: "日付は、2027/1/5 のように、年から書いてください。" };
const NO_TIME = "時刻は、19:00 のように書いてください。";
const BOTH = "始まりと終わりの、両方の時刻を入れてください。";
const ORDER = "終わりは、始まりより後の時刻にしてください。日をまたぐときは、日ごとに行を分けてください。";

test("日付と時刻を、よくある書き方から読む。始まりと終わりが 1 つの列にあっても、日付の列に全部あっても読める", () => {
  for (const date of [
    "2027/1/5",
    "2027/01/05",
    "2027-01-05",
    "2027.1.5",
    "２０２７／１／５",
    " 2027年1月5日 ",
    "2027年1月5日(火)",
    "2027年1月5日 （火）",
    "2027/1/5(火・祝)",
    "2027/1/5 0:00",
    "2027/1/5 00:00:00",
    "2027-01-05T00:00:00",
  ])
    assert.deepEqual(read(date, "19:00", "21:00"), EVENING, date);
  const times: Record<string, number> = {
    "19:00": h(19),
    "19：00": h(19),
    "9:00": h(9),
    "09:05": h(9, 5),
    "9:00:00": h(9),
    "0:15": h(0, 15),
    "19時": h(19),
    "19時30分": h(19, 30),
    "19時30": h(19, 30),
    "19時半": h(19, 30),
    "9時5分": h(9, 5),
    午後7時: h(19),
    "午後7:30": h(19, 30),
    "午後 7時半": h(19, 30),
    "午前9:00": h(9),
    "午後12:00": h(12),
    "午前12:15": h(0, 15),
    午後0時: h(12),
    "7:00 PM": h(19),
    "7:00pm": h(19),
    "11:45 AM": h(11, 45),
    "12:00 PM": h(12),
    "PM 7:00": h(19),
    "2027/1/5 19:00": h(19),
    "2027-01-05T19:00:00": h(19),
  };
  for (const [text, start] of Object.entries(times)) {
    const expected = { date: FIFTH, start, end: h(23, 45) };
    assert.deepEqual(read("2027/1/5", text, "23:45"), expected, text);
    if (!text.startsWith("2027")) assert.deepEqual(read(`2027/1/5 ${text}`, "", "23:45"), expected, `日付と ${text}`);
  }
  // 1 つの列に、始まりと終わり
  for (const text of [
    "19:00〜21:00",
    "19:00～21:00",
    "19:00~21:00",
    "19:00-21:00",
    "19:00－21:00",
    "19:00ー21:00",
    "19:00–21:00",
    "19:00—21:00",
    "19:00−21:00",
    "19:00‐21:00",
    "19:00 〜 21:00",
    "19時〜21時",
    "午後7時〜午後9時",
    "2027/1/5 19:00〜2027/1/5 21:00",
    "2027/1/5   19:00  〜  21:00",
    "2027-1-5 19:00-2027-1-5 21:00",
  ]) {
    assert.deepEqual(read("2027/1/5", text), EVENING, text);
    assert.deepEqual(read("2027/1/5(火)", text, "21:00"), EVENING, `${text} と、終わりの列`);
  }
  // 日付の列に、全部
  for (const text of [
    "2027/1/5 19:00〜21:00",
    "2027-01-05 19:00-21:00",
    "2027年1月5日（火）19時〜21時",
    "2027/1/5(火)\n19:00〜21:00",
    "2027/1/5 19:00 - 2027/1/5 21:00",
  ])
    assert.deepEqual(read(text), EVENING, text);
  assert.deepEqual(read("2027/1/5 19:00", "", "21:00"), EVENING, "日付の列に、始まりだけ");
  assert.deepEqual(read("2027/1/5 19:00", "19:00", "21:00"), EVENING, "どちらの列にも、同じ始まり");
  assert.deepEqual(read("2027/1/5 19:00〜21:00", "19:00", "21:00"), EVENING);
  assert.deepEqual(read("2027/1/5 0:00", "0:00", "2:00"), { date: FIFTH, start: 0, end: h(2) });
  // 24:00
  for (const end of ["24:00", "0:00", "午前0時", "2027/1/6 0:00", "2027/01/06 00:00:00"])
    assert.deepEqual(read("2027/1/5", "22:00", end), { date: FIFTH, start: h(22), end: h(24) }, end);
  assert.deepEqual(read("2027/12/31", "22:00", "2028/1/1 0:00"), { date: "2027-12-31", start: h(22), end: h(24) });
  assert.deepEqual(read("2027/1/5 22:00〜2027/1/6 0:00"), { date: FIFTH, start: h(22), end: h(24) });
  assert.deepEqual(read("2028/2/29", "19:00", "21:00"), { date: "2028-02-29", start: h(19), end: h(21) }, "うるう日");
});

test("年の無い日付・無い日（2027/2/30）・時刻だけの数字・日をまたぐ時刻は、読み違えずに、読めないとする", () => {
  for (const date of [
    "",
    "1/5",
    "1月5日",
    "27/1/5",
    "R9.1.5",
    "46027",
    "2027/2/30",
    "2027/2/29",
    "2027/13/1",
    "2027/0/1",
    "2027/1/0",
    "2027/1/32",
    "2027/1",
    "12/29〜1/3",
    "2027/12/29〜2028/1/3",
    "2027/12/29-2027/12/31",
    "2027/1/5 夜",
    "2027/1/5(仮)",
    "2027/1/5 19",
    "2027/1/5 19:00〜21:00〜21:00",
    "2027/1/5 19:00〜2027/1/6",
    "2027/1/5〜2027/1/5 21:00",
    "19:00",
    "x2027/1/5",
  ])
    assert.deepEqual(read(date, "19:00", "21:00"), NO_DAY, date);
  for (const time of [
    "19",
    "2時間",
    "夜",
    "1900",
    "午後19:00",
    "午後13時",
    "13:00 PM",
    "午後7:00 PM",
    "19:60",
    "19時60分",
    "24:15",
    "25:00",
    "19:00:30",
    "19:0",
    "19:000",
    "x19:00",
    "19:00〜",
    "〜21:00",
    "19:00〜21:00〜21:00",
    "19:00から",
    "2027/1/5",
    "2027/2/30 19:00",
  ]) {
    assert.deepEqual(read("2027/1/5", time, "21:00"), { field: "start", message: NO_TIME }, `始まり ${time}`);
    assert.deepEqual(read("2027/1/5", "0:15", time), { field: "end", message: NO_TIME }, `終わり ${time}`);
  }
  assert.deepEqual(read("2027/1/5", "0:15", "19:00〜21:00"), { field: "end", message: NO_TIME }, "終わりの列に、範囲");
  assert.deepEqual(read("2027/1/5", "2027/1/6 19:00", "21:00"), { field: "start", message: NO_TIME }, "違う日の始まり");
  for (const [start, end] of [
    ["19:00", "19:00"],
    ["21:00", "19:00"],
    ["22:00", "1:00"],
    ["24:00", "0:00"],
    ["19:00", "2027/1/6 1:00"],
    ["19:00", "2027/1/4 0:00"],
    ["22:00", "2027/1/7 0:00"],
  ] as const)
    assert.deepEqual(read("2027/1/5", start, end), { field: "end", message: ORDER }, `${start} ${end}`);
  // 片方だけ
  for (const canBeDay of [false, true]) {
    assert.deepEqual(read("2027/1/5", "19:00", "", canBeDay), { field: "end", message: BOTH });
    assert.deepEqual(read("2027/1/5", "", "21:00", canBeDay), { field: "start", message: BOTH });
    assert.deepEqual(read("2027/1/5 19:00", "", "", canBeDay), { field: "end", message: BOTH });
  }
});

test("日付の列に付いた時刻を、だまって捨てない。時刻が 1 つも無ければ、休業は 1 日、予約は入力してもらう", () => {
  // 欄によって、違う時刻
  const different = {
    field: "start",
    message: "同じ行に、違う時刻が書いてあります。どちらかに、そろえてください。",
  };
  assert.deepEqual(read("2027/1/5 9:00", "19:00", "21:00"), different);
  assert.deepEqual(read("2027/1/5 19:00〜20:00", "19:00", "21:00"), different);
  assert.deepEqual(read("2027/1/5", "19:00〜21:00", "22:00"), different);
  assert.deepEqual(read("2027/1/5 0:00〜3:00", "", ""), { date: FIFTH, start: 0, end: h(3) });
  // 時刻の付いた休業が、1 日の休業にならない
  assert.deepEqual(read("2027/1/5 9:00〜12:00", "", "", true), { date: FIFTH, start: h(9), end: h(12) });
  for (const date of ["2027/1/5", "2027/1/5 0:00"]) {
    assert.deepEqual(read(date, " ", " ", true), { date: FIFTH, start: 0, end: h(24) });
    assert.deepEqual(read(date, "", ""), { field: "start", message: BOTH });
  }
  // 何日か続く休業は、1 日ずつの行にしてもらう
  const days = { field: "date", message: "何日か続けて休むときは、1 日ずつ、行を分けてください。" };
  for (const date of [
    "12/29〜1/3",
    "2027/12/29〜2028/1/3",
    "2027-12-29 ~ 2027-12-31",
    "12月29日(水)〜1月3日(月)",
    "12/29 (水) 〜 1/3 (月)",
    "29〜31",
    "2027/12/29-31",
  ]) {
    assert.deepEqual(read(date, "", "", true), days, date);
    assert.deepEqual(read(date, "", ""), NO_DAY, date);
  }
  for (const date of [
    "1/5",
    "2027/2/30",
    "12/29 9:00〜12:00",
    "12/29 9時〜12時",
    "年末〜年始",
    "12/29〜",
    "12/29水〜1/3",
    "2027/2/30(火)",
    "",
  ])
    assert.deepEqual(read(date, "", "", true), NO_DAY, date);
});

test("料金を、円や桁区切りの付いた書き方から読む。空なら料金表の金額にし、読めないものと上限を超えるものは分かる", () => {
  const amounts: Record<string, number> = {
    "8000": 8000,
    "8,000": 8000,
    "8,000円": 8000,
    "8,000 円": 8000,
    "¥8,000": 8000,
    "￥8,000": 8000,
    "\\8,000": 8000,
    "¥ 8,000": 8000,
    "８０００": 8000,
    "0": 0,
    "0円": 0,
    "24,000,000": 24_000_000,
  };
  for (const [text, amount] of Object.entries(amounts)) assert.equal(readAmount(text), amount, text);
  for (const text of ["", " ", "　"]) assert.equal(readAmount(text), null, "空");
  for (const text of [
    "無料",
    "-",
    "8,000円（税込）",
    "8000.5",
    "-8000",
    "¥",
    "円",
    ",",
    "24,000,001",
    "8千円",
    "x8000",
  ])
    assert.equal(readAmount(text), undefined, text);
});

test("表にある名前と同じコートを選ぶ。全角・半角、大文字・小文字、空白、記号の違いは見ない。1 つに決まらなければ、選ばない", () => {
  const courts = [
    { id: "a", name: "Aコート" },
    { id: "b", name: "Ｂ コート" },
    { id: "ab", name: "A＋B" },
    { id: "x1", name: "屋外-1" },
    { id: "x2", name: "屋外 1" },
    { id: "z", name: "①" },
    { id: "s", name: "★" },
  ];
  const cases: Record<string, string> = {
    Aコート: "a",
    "Ａ コート": "a",
    aｺｰﾄ: "a",
    Bコート: "b",
    "A+B": "ab",
    AB: "ab",
    "屋外-1": "x1",
    "屋外 1": "x2",
    屋外1: "",
    "1": "z",
    A: "",
    Cコート: "",
    "★": "s",
    "☆": "",
    "": "",
  };
  for (const [name, id] of Object.entries(cases)) assert.equal(matchName(name, courts), id, name);
});

const PRICE = { visitor: 8000, member: 7000 };
/** 火曜（2027-01-05）の 10〜23 時。学生は 17 時まで */
const RATES: CourtRate[] = [
  { days: [2], start: h(10), end: h(17), prices: { general: PRICE, student: PRICE } },
  { days: [2], start: h(17), end: h(23), prices: { general: PRICE } },
];
const TODAY = "2026-12-23";
/** 今日から 1 年先 */
const LAST = "2027-12-23";
const YEAR = { field: "date", message: "今日から 1 年先（2027年12月23日）までの日付にしてください。" };
const STEP = "時刻は、30分ごとにしてください（設定の「予約の受け方」で変えられます）。";
const NO_RATE = "この時間の料金がありません。時刻か料金の種類を直すか、先に、設定でコートの料金を足してください。";
const refusal = (over: Partial<typeof EVENING> = {}, kind = "general", rates = RATES) =>
  bookingRefusal({ ...EVENING, ...over }, { rates, kind, step: 30, today: TODAY });

test("料金の無い時間・種類の行は、理由が付く", () => {
  assert.equal(refusal(), null);
  assert.equal(refusal({ start: h(10), end: h(23) }), null);
  assert.equal(refusal({ start: h(15), end: h(17) }, "student"), null);
  const none = { field: "start", message: NO_RATE };
  assert.deepEqual(refusal({ start: h(9), end: h(11) }), none, "開く前");
  assert.deepEqual(refusal({ start: h(22), end: h(24) }), none, "閉まった後");
  assert.deepEqual(refusal({ start: h(16), end: h(18) }, "student"), none, "途中から、種類の料金が無い");
  assert.deepEqual(refusal({ date: "2027-01-06" }), none, "定休日");
  assert.deepEqual(refusal({}, "none"), none, "無い種類");
});

test("終わった日時と、1 年より先の行に、理由が付く。いま使っている最中と、ちょうど 1 年先の日は入る", () => {
  const every = RATES.map((rate) => ({ ...rate, days: [1, 2, 3, 4, 5, 6, 7, 8] }));
  assert.equal(refusal({ date: LAST }, "general", every), null);
  assert.deepEqual(refusal({ date: "2027-12-24" }, "general", every), YEAR);
  assert.equal(refusal({ date: TODAY }, "general", every), null);
  const now = timeOf(TODAY, h(20));
  const over = (date: string, end: number) => isOver({ date, end }, now);
  assert.equal(over(TODAY, h(20, 15)), false, "使っている最中");
  assert.equal(over(TODAY, h(20)), true, "ちょうど終わった");
  assert.equal(over(TODAY, h(19)), true);
  assert.equal(over("2026-12-22", h(24)), true);
  assert.equal(over("2026-12-24", h(1)), false);
});

test("施設の刻みに合わない時刻に、理由が付く", () => {
  const step = { field: "start", message: STEP };
  assert.deepEqual(refusal({ start: h(19, 15) }), step);
  assert.deepEqual(refusal({ end: h(20, 45) }), step);
  assert.equal(refusal({ start: h(19, 30), end: h(20) }), null);
  assert.deepEqual(refusal({ start: h(9, 15) }), step, "料金より先に見る");
  const hourly = bookingRefusal(
    { ...EVENING, start: h(19, 30) },
    { rates: RATES, kind: "general", step: 60, today: TODAY },
  );
  assert.match(hourly?.message ?? "", /^時刻は、1時間ごとに/);
});

test("1 日の休業は、料金の無い日にも入れられる。時間を選んだ休業は、つなげて貸すコートだけが開いている時間にも入れられる", () => {
  const court = (id: string, parts: string[] | null, start: number, end: number) => ({
    id,
    parts,
    rates: [{ days: [2], start, end, prices: { general: PRICE } }],
  });
  const [a, b, ab] = [
    court("A", null, h(10), h(12)),
    court("B", null, h(10), h(12)),
    court("AB", ["A", "B"], h(18), h(22)),
  ] as const;
  const c = court("C", null, h(6), h(8));
  const refuse = closureChecker([a, b, ab, c], { step: 30, today: TODAY });
  const at = (targets: Parameters<typeof refuse>[0], start: number, end: number, date = FIFTH) =>
    refuse(targets, { date, start, end });
  const none = {
    field: "start",
    message: "この時間は、もともと貸していません。時刻を直すか、1 日休むなら、時刻を空にしてください。",
  };
  assert.equal(at([a], h(10), h(12)), null);
  assert.equal(at([a], h(18), h(22)), null, "A＋B だけが開いている時間");
  assert.equal(at([ab], h(18), h(20)), null);
  assert.deepEqual(at([ab], h(10), h(12)), none, "A と B は開いていても、つなげては貸していない");
  assert.deepEqual(at([c], h(18), h(20)), none, "ほかの面のコートだけが開いている");
  assert.deepEqual(at([a], h(11), h(13)), none, "途中で閉まる");
  assert.deepEqual(at([a], h(9), h(11)), none, "途中で開く");
  assert.deepEqual(at([a], 0, h(23)), none, "1 日ではない");
  assert.deepEqual(at([a], h(1), h(24)), none, "1 日ではない");
  assert.equal(at([a, b, ab, c], h(6), h(8)), null, "すべてのコートは、どれか 1 つでも貸している時間なら");
  assert.deepEqual(at([a, b, ab, c], h(0), h(1)), none);
  assert.deepEqual(at([a], h(10), h(12), "2027-01-06"), none, "定休日の、時間を選んだ休業");
  assert.equal(at([a], 0, h(24), "2027-01-06"), null, "定休日の、1 日の休業");
  assert.equal(at([a], h(10), h(12)), null, "ほかの曜日を見た後でも、同じ");
  assert.deepEqual(at([a], h(10, 15), h(12)), { field: "start", message: STEP });
  assert.deepEqual(at([a], 0, h(24), "2027-12-24"), YEAR);
});

test("表の中で、同じ面の、時間の重なる行を見つける。前の行どうしだけを比べ、終わりと始まりが同じなら重ならない", () => {
  const use = (n: string, on: string[], start: number, end: number, date = FIFTH) => ({
    n,
    on,
    from: timeOf(date, start).getTime(),
    to: timeOf(date, end).getTime(),
  });
  const cases: [why: string, uses: ReturnType<typeof use>[], clashes: (string | null)[]][] = [
    ["同じ面の、同じ時間", [use("2", ["A"], h(19), h(21)), use("3", ["A"], h(19), h(21))], [null, "2"]],
    ["一部だけ重なる", [use("2", ["A"], h(19), h(21)), use("3", ["A"], h(20), h(22))], [null, "2"]],
    ["前に重なる", [use("2", ["A"], h(19), h(21)), use("3", ["A"], h(18), h(20))], [null, "2"]],
    ["終わりと始まりが同じ", [use("2", ["A"], h(19), h(21)), use("3", ["A"], h(21), h(22))], [null, null]],
    ["始まりと終わりが同じ", [use("2", ["A"], h(19), h(21)), use("3", ["A"], h(17), h(19))], [null, null]],
    ["違う面", [use("2", ["A"], h(19), h(21)), use("3", ["B"], h(19), h(21))], [null, null]],
    ["違う日", [use("2", ["A"], h(19), h(21)), use("3", ["A"], h(19), h(21), "2027-01-06")], [null, null]],
    [
      "つなげて貸すコートの後に、その 1 面",
      [use("2", ["A", "B"], h(19), h(21)), use("3", ["B"], h(20), h(21))],
      [null, "2"],
    ],
    [
      "1 面の後に、つなげて貸すコート",
      [use("2", ["B"], h(19), h(21)), use("3", ["A", "B"], h(20), h(21))],
      [null, "2"],
    ],
    [
      "重なった行は覚えないので、その行とだけ重なる行は、重ならない",
      [use("2", ["A"], h(19), h(21)), use("3", ["A"], h(20), h(22)), use("4", ["A"], h(21), h(22))],
      [null, "2", null],
    ],
  ];
  for (const [why, uses, clashes] of cases) {
    // 1 行目は、前の分で確かめてあっても、いま確かめても、同じ
    for (const from of [0, 1]) {
      const clashOf = clashFinder(uses.slice(0, from));
      assert.deepEqual(
        uses.slice(from).map((one) => clashOf(one)?.n ?? null),
        clashes.slice(from),
        why,
      );
    }
  }
});

// ---------- イベント ----------

test("イベントの表の見出しから、日付・時刻・コート・種類・名前・説明・定員・最少の開催人数・料金・締め切りの列を選ぶ。備考とメモは、お客さんに見える説明には選ばない", () => {
  assert.deepEqual(
    EVENT_COLUMNS.map(({ label }) => label),
    [
      "日付",
      "始まりの時刻",
      "終わりの時刻",
      "コート",
      "種類",
      "イベントの名前",
      "説明（お客さんに見えます）",
      "定員",
      "最少の開催人数",
      "料金（1 人。大会は 1 チーム）",
      "メンバーの料金",
      "申し込みの締め切り",
    ],
  );
  const headings: Record<string, string[]> = {
    date: ["日付", "開催日", "利用日", "開催日時"],
    start: ["開始時刻", "開始", "時間", "開催時間"],
    type: ["種類", "イベントの種類", "イベント種別", "種別"],
    title: ["イベント名", "イベントの名前", "大会名", "タイトル", "名称", "名前"],
    note: ["説明", "イベントの説明", "内容", "詳細"],
    max: ["定員", "募集人数"],
    min: ["最少の開催人数", "最少開催人数", "最低開催人数", "最小開催人数", "最少人数", "最低人数"],
    fee: ["料金", "参加費", "参加料", "ビジター料金"],
    memberFee: ["メンバーの料金", "メンバー料金", "会員料金"],
    deadline: ["申し込みの締め切り", "締め切り", "締切", "申込締切", "申込期限"],
  };
  for (const [id, texts] of Object.entries(headings))
    for (const text of texts) assert.deepEqual(guessedUse(guessEventColumns, ["番号", text]), { [id]: text });
  const all = {
    ...Object.fromEntries(Object.entries(headings).map(([id, [text]]) => [id, text])),
    end: "終了",
    court: "コート",
  };
  assert.deepEqual(guessedUse(guessEventColumns, Object.values(all)), all);
  assert.deepEqual(
    guessedUse(guessEventColumns, ["開催日", "開催日時", "開始", "開催時間"]),
    { date: "開催日", start: "開始" },
    "予約の表と同じ見出しを、先に選ぶ",
  );
  assert.deepEqual(guessedUse(guessEventColumns, ["備考", "メモ", "申込日", "参加人数", "電話番号"]), {});
  // 予約と休業の表では、はっきりしないので選ばない
  assert.deepEqual(guessedUse(guessBookingColumns, ["開催日時", "開催時間"]), {});
});

test("書き出す CSV の見出しは、イベントの表の見出しとして、同じ列に選ばれる", () => {
  const headings = EVENT_COLUMNS.map(headingOf);
  assert.deepEqual(
    guessedUse(guessEventColumns, headings),
    Object.fromEntries(EVENT_COLUMNS.map((column) => [column.id, headingOf(column)])),
  );
  assert.equal(hasEventHeadings(headings), true);
});

test("イベントの表は、日時か、名前か、種類の見出しがあれば、1 行目を見出しとする", () => {
  for (const headings of [["日付"], ["開催日時"], ["開催時間"], ["番号", "大会名"], ["種別"]])
    assert.equal(hasEventHeadings(headings), true, headings.join());
  for (const cells of [["2027/1/5", "19:00", "個人参加", "定員"], ["備考"], []])
    assert.equal(hasEventHeadings(cells), false, cells.join());
  assert.equal(hasUseHeadings(["開催日時", "大会名"]), false, "予約と休業の表では、見出しとしない");
});

test("定員・料金・締め切りを、単位の付いた書き方から読む。「前日」や「10〜15名」は、読み違えずに、読めないとする", () => {
  const counts = { "15": "15", "15名": "15", "15人": "15", "8チーム": "8", "８ 組": "8", " 15 ": "15", "": "" };
  for (const [text, count] of Object.entries(counts)) assert.equal(plainCount(text), count, text);
  for (const text of ["10〜15名", "約15名", "15名以上", "1組2名", "15円"]) assert.equal(plainCount(text), text, text);

  const fees = {
    "1500": "1500",
    "1,500円": "1500",
    "¥1,500": "1500",
    "１，５００円": "1500",
    無料: "0",
    " 無料 ": "0",
    "0円": "0",
    "": "",
  };
  for (const [text, fee] of Object.entries(fees)) assert.equal(plainFee(text), fee, text);
  for (const text of ["一般1500円/学生1000円", "1500円〜", "無料(要予約)", "1,50円"])
    assert.equal(plainFee(text), text, text);

  const start = timeOf(FIFTH, h(19));
  const closes = {
    "3時間前": 3,
    開始の3時間前まで: 3,
    "開始 ３時間前": 3,
    "0時間前": 0,
    開始時刻まで: 0,
    "2日前": 48,
    "２日前まで": 48,
    " 3時間前まで ": 3,
    "1週間前": 168,
    "2027/1/5 18:00": 1,
    "2027年1月5日(火) 18:00まで": 1,
    "2027/1/5  PM6:00": 1,
    "2027/1/5 19:00": 0,
    "2027/1/4 19:00": 24,
  };
  for (const [text, hours] of Object.entries(closes)) assert.equal(readClose(text, start), hours, text);
  const unread = [
    "前日",
    "前日まで",
    "当日",
    "4時間前",
    "4日前",
    "3週間前",
    "3時間前の同じ時刻まで",
    "1週間前までの同じ時刻",
    "3時間後",
    "約3時間前",
    "約開始時刻",
    "開始時刻の後",
    "3時間前（電話）",
    "2027/1/5",
    "18:00",
    "1/5 18:00",
    "2027/1/5 15:00",
    "2027/1/5 20:00",
    "2027/1/5 17:00〜18:00",
    "2027/1/5 18:00 2027/1/5 17:00",
    "まで",
    " まで ",
    "まで まで",
    "開始の",
    "前",
    "-",
  ];
  for (const text of unread) assert.equal(readClose(text, start), undefined, text);
  assert.equal(readClose("2027/1/5", timeOf(FIFTH, 0)), undefined, "日付だけなら、0 時とは読まない");
  for (const text of ["", " "]) assert.equal(readClose(text, start), undefined, "書いていないだけでは、決めない");
  assert.equal(readClose("2027/1/5 18:00", null), null, "始まりが読めなければ、まだ比べない");
  assert.equal(readClose("3時間前", null), 3);
  assert.equal(readClose("前日", null), undefined);
});

test("締め切りは、作る画面の選択肢の文を、どれも読める", () => {
  for (const hours of CLOSE_HOURS) assert.equal(readClose(closeText(hours), null), hours, closeText(hours));
});

/** 1 面のコート（parts は null）か、つなげて貸すコート */
const place = (id: string, parts: string[] | null = null) => ({ id, name: `${id}面`, parts });
const setsOf = (...courts: ReturnType<typeof place>[]) =>
  courtSets(courts).map(({ id, name, on }) => `${id} ${name} ${on.join()}`);

test("使う面の組み合わせは、1 面のコートが 4 つまでなら、すべて選べる。5 つからは、1 面ずつと、つなげて貸すコートと、すべてのコートだけ。どれも、コートの並び順", () => {
  assert.deepEqual(setsOf(place("A")), ["A A面 A"]);
  assert.deepEqual(setsOf(place("A"), place("B"), place("AB", ["B", "A"])), [
    "A A面 A",
    "B B面 B",
    "AB AB面 A,B",
    "A+B A面・B面 A,B",
  ]);
  const four = ["A", "B", "C", "D"].map((id) => place(id));
  assert.deepEqual(
    courtSets(four).map(({ on }) => on.join("")),
    ["A", "B", "C", "D", "AB", "AC", "AD", "BC", "BD", "CD", "ABC", "ABD", "ACD", "BCD", "ABCD"],
  );
  assert.deepEqual(setsOf(...four, place("E"), place("ED", ["E", "D"])).slice(-3), [
    "E E面 E",
    "ED ED面 D,E",
    "A+B+C+D+E すべてのコート A,B,C,D,E",
  ]);
  assert.equal(courtSets([...four, place("E")]).length, 6);
});

test("イベントの行は、作る画面と同じ日時の決まりで確かめる。過ぎた時刻・1 年より先・刻みに合わない時刻・使う面のどれかが営業時間の外なら、わけが付く。つなげて貸すコートでだけ開いている時間も入る", () => {
  const court = (id: string, parts: string[] | null, start: number, end: number) => ({
    ...place(id, parts),
    rates: [{ days: [2, 3], start, end, prices: { general: PRICE } }],
  });
  const courts = [
    court("A", null, h(10), h(14)),
    court("B", null, h(12), h(16)),
    court("AB", ["A", "B"], h(18), h(23)),
  ];
  const refuse = eventChecker(courts, { step: 30, now: timeOf(TODAY, h(12, 10)) });
  const at = (on: string[], start: number, end: number, date = FIFTH) => refuse(on, { date, start, end });
  const closed = (names: string) => ({ field: "start", message: `この時間は、${names}の営業時間の外です。` });
  assert.equal(at(["A"], h(10), h(14)), null);
  assert.equal(at(["A", "B"], h(12), h(14)), null);
  assert.equal(at(["A"], h(18), h(20)), null, "A＋B だけが開いている時間");
  assert.equal(at(["A", "B"], h(18), h(23)), null);
  assert.deepEqual(at(["A", "B"], h(10), h(12)), closed("B面"));
  assert.deepEqual(at(["A", "B"], h(8), h(9)), closed("A面・B面"));
  assert.deepEqual(at(["B"], h(15), h(17)), closed("B面"), "途中で閉まる");
  assert.deepEqual(at(["A"], h(10), h(12), "2027-01-07"), closed("A面"), "定休日");

  // 2026-12-23 は水曜
  const past = { field: "start", message: "過ぎた時刻です。これからの時刻を選んでください。" };
  assert.deepEqual(at(["A"], h(12), h(14), TODAY), past, "始まっている");
  assert.equal(at(["A"], h(12, 30), h(14), TODAY), null);
  const year = { field: "date", message: "日付は、今日から 1 年先までのあいだで入力してください。" };
  assert.deepEqual(at(["A"], h(10), h(12), "2026-12-22"), year);
  assert.deepEqual(at(["A"], h(10), h(12), "2027-12-24"), year);
  assert.deepEqual(at(["A"], h(10), h(12), LAST), closed("A面"), "ちょうど 1 年先の日付は選べる（木曜は定休日）");
  assert.deepEqual(at(["A"], h(10, 15), h(12)), { field: "start", message: STEP });
  assert.deepEqual(at(["A"], h(9, 15), h(12)), { field: "start", message: STEP }, "営業時間より先に見る");
});
