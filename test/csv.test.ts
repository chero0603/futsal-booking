// 書き出す CSV の決まり（src/domain/csv.ts。docs/security-staff.md「登録・認証の守り」）。
// お客さんの書き出しは test/customer.test.ts、取り込みで読むところは test/import.test.ts
import assert from "node:assert/strict";
import { csvFile, plainCell, toCsv } from "../src/domain/csv.ts";
import { decision as test } from "./decision.ts";

/** CSV にした値を、CSV の読み手（引用符を外すだけ）が受け取る形 */
const cell = (value: string) => /^"(.*)"$/s.exec(toCsv([[value]]))?.[1]?.replaceAll('""', '"') ?? assert.fail(value);

test("CSV に書き出すと、式として動く文字で始まる値が、ただの文字になる", () => {
  assert.equal(
    toCsv([
      ["=1+1", "+81", "-1", "@a"],
      ["＝1", "＋81", "－1", "＠a"],
      ['a"b', "a=b", "", "1\n2"],
    ]),
    `"'=1+1","'+81","'-1","'@a"\r\n"'＝1","'＋81","'－1","'＠a"\r\n"a""b","a=b","","1\n2"`,
  );
  // 表計算ソフトが UTF-8 と分かるように、BOM を付ける
  assert.equal(csvFile([["a"], ["b"]]), '\uFEFF"a"\r\n"b"\r\n');
});

test("先頭が 0 の、数字だけの値は、表計算ソフトが数にしても 0 が落ちない形にする。ほかの値は、そのまま", () => {
  assert.equal(
    toCsv([["09012345678", "0312345678", "00"]]),
    '"=""09012345678""","=""0312345678""","=""00"""',
    "値が数字だけなので、式としては、その文字を出すだけ",
  );
  for (const value of ["0", "10", "0a", "a0", "090-1234-5678", "090\n1", "1\n090", "０９０", "2027-03-31", ""])
    assert.equal(cell(value), value, value);
});

test("CSV にした値は、読み戻すと元に戻る", () => {
  const values = [
    "0",
    "00",
    "0a",
    "０９０",
    "09012345678",
    '="090"',
    "'090",
    "=1+1",
    "＠a",
    // 元から「'」の付いた値は、付いていない値（"+81@a"）と、違うものになる
    "+81@a",
    "'+81@a",
    "''+81@a",
    "'＠a",
    `'="090"`,
    "' '+81@a",
    "' ' '+81@a",
    "' +81@a",
    "''",
    'a"b,c',
    "1\n2",
    "👨‍👩‍👧",
    "",
  ];
  // 「'」と空白と、式として動く文字の、どの並びでも
  const signs = Array.from({ length: 5 }).reduce<string[]>(
    (found) => ["", ...found.flatMap((rest) => ["'", " ", "+", "a"].map((sign) => sign + rest))],
    [""],
  );
  for (const value of [...values, ...signs]) {
    assert.equal(plainCell(cell(value)), value, value);
    assert.doesNotMatch(cell(value), /^[+@＠]|^=(?!"0\d+"$)/, value);
  }
  // 書き出した形でないものは、外さない
  for (const value of ["'a", '="a"', '="0"', '="090', '="090"&A1', '="1"', "a'=1"])
    assert.equal(plainCell(value), value, value);
});

test("元から「'」の付いた値は、ほかで作った表の、「'」の続く値と見分けられるように、「' 」を付けて書く", () => {
  assert.equal(toCsv([["'+81@a", "'=1+1", "' '+81@a"]]), `"' '+81@a","' '=1+1","' ' '+81@a"`);
  // 式として動く文字が続かなければ、そのまま
  assert.equal(toCsv([["'a", "''+81@a", "' +81@a", "''"]]), `"'a","''+81@a","' +81@a","''"`);
});

test("ほかで作った表の値は、式として動く文字の前に「'」が 1 つだけ付いていれば外し、ほかは変えない", () => {
  for (const [value, expected] of [
    ["'+81@a", "+81@a"],
    ["'＠a", "＠a"],
    ['="090"', "090"],
    ["'a", "'a"],
    ["''+81@a", "''+81@a"],
    ["'''+81@a", "'''+81@a"],
    ["''＠a", "''＠a"],
    ["a''=1", "a''=1"],
    ["' +81@a", "' +81@a"],
    ["' 'a", "' 'a"],
    ["'  '+81@a", "'  '+81@a"],
    ["", ""],
  ] as const)
    assert.equal(plainCell(value), expected, value);
});
