// 取り込みの表の読み方（src/domain/import.ts）と、画面のスクリプトの行の分け方が、数の多い表でも合うこと。1 つずつの表は test/import.test.ts。
// 変異の計測では、test/import.test.ts が変異の数だけ流れるので、時間のかかるものを、ここに分けている
import assert from "node:assert/strict";
import { test } from "node:test";
import { isFilled, readTable } from "../src/domain/import.ts";
import { client, clientAfter, halvesOf } from "./import-client.ts";

/** 空の行を除く。分けて送ると、分ごとに、終わりの改行の後が、空の行になる */
const filled = (rows: string[][]) => rows.filter(isFilled);
/** 画面のスクリプトの送り方のとおりに、at 行目の前で 2 つに分けて読む */
const readParts = (text: string, at: number) =>
  filled(halvesOf(text, at).flatMap(({ part, width }) => readTable(part, width)));

test("引用符・改行・タブ・カンマの、どの組み合わせの表でも、画面とサーバーは同じ所で行を分け、2 つに分けて送っても同じに読む", () => {
  const values = {
    "\t": ["山田", "", '"', '"山', "a,b", '"1\n2"'],
    ",": ["山田", '"', '"1\n2"', '"a,b"', "a\tb", '"p\tq"'],
  };
  for (const [mark, cells] of Object.entries(values)) {
    const lines = cells.flatMap((a) => cells.map((b) => a + mark + b));
    for (const first of lines)
      for (const second of lines)
        for (const third of lines.filter((_, i) => i % 9 === 0)) {
          const text = [first, second, third].join("\n");
          const { rows, width } = client.records(text);
          const whole = readTable(text);
          assert.equal(rows.length, whole.length, JSON.stringify(text));
          for (let at = 1; at < rows.length; at++)
            assert.deepEqual(readParts(text, at), filled(whole), JSON.stringify([text, at, width]));
        }
  }
});

test("1 行目が、題名だけの CSV か、始まりと終わりが引用符 1 つの貼り付けた表でも、後の行のどの組み合わせでも、画面とサーバーは同じに分け、2 つに分けて送っても同じに読む", () => {
  const cells = ["山田", "", '"', '"1\n2"', '"1, 2\n3"', "a\tb", '"a,b"'];
  const lines = ["\t", ","].flatMap((mark) => cells.flatMap((a) => cells.map((b) => a + mark + b)));
  for (const title of ['"会員名簿\t2026年"', '"\t"', '"\t済\t"'])
    for (const first of lines)
      for (const second of lines) {
        const text = [title, first, second].join("\n");
        const { rows } = client.records(text);
        const whole = readTable(text);
        assert.equal(rows.length, whole.length, JSON.stringify(text));
        for (let at = 1; at < rows.length; at++)
          assert.deepEqual(readParts(text, at), filled(whole), JSON.stringify([text, at]));
      }
});

test("値の中の改行が多くても、行の数に見合う時間で読む", () => {
  const long = '山田\t"' + "あ\n".repeat(100_000) + '"\t090\n佐藤\t\t080';
  const start = performance.now();
  const [first, second] = readTable(long);
  const { rows } = client.records(long);
  assert.ok(performance.now() - start < 5000);
  assert.deepEqual([first?.[2], second, rows.length], ["090", ["佐藤", "", "080"], 2]);
});

test("1 行にタブが多く、値の中に改行があっても、文字の数に見合う時間で読む", () => {
  const tabs = "\t".repeat(100_000);
  const wide = `山田${tabs}"1\n2"\t090\n佐藤${tabs}\t080`;
  const start = performance.now();
  const [first = [], second = []] = readTable(wide);
  const { rows, width } = client.records(wide);
  assert.ok(performance.now() - start < 1000);
  assert.deepEqual([rows.length, width, first.length, second.length], [2, 100_002, 100_002, 100_002]);
  assert.deepEqual(
    [first.slice(-2), second.slice(-2)],
    [
      ["1\n2", "090"],
      ["", "080"],
    ],
  );
});

test("1 行が大きすぎて、正規表現が、例外にせずにその行をとばすブラウザ（Safari）でも、残りの行だけを読んだことにせず、例外にする", () => {
  const long = "あ".repeat(1_000);
  // 1,000 字を超える行をとばす。1 行も残らなければ、null を返す
  const safari = clientAfter(`
    const { match } = String.prototype;
    String.prototype.match = function (pattern) {
      const rows = match.call(this, pattern)?.filter((row) => row.length < 1_000);
      return rows?.length ? rows : null;
    };
  `);
  for (const text of [`名前,備考\n山田,${long}\n`, `名前\t備考\n山田\t${long}\n`, long]) {
    assert.throws(() => safari.records(text), { name: "RangeError", message: "大きすぎて読めない行がある" });
    assert.equal(client.records(text).rows.join(""), `${text}\n`);
  }
  for (const text of ["名前,備考\r\n山田,メモ\r\n", "名前\t備考\n山田\t\n", ""])
    assert.deepEqual([...safari.records(text).rows], [...client.records(text).rows]);
});
