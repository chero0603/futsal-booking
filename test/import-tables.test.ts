// 取り込みの表の読み方（src/domain/import.ts）と、画面のスクリプトの行の分け方が、数の多い表でも合うこと。1 つずつの表は test/import.test.ts。
// 変異の計測では、test/import.test.ts が変異の数だけ流れるので、時間のかかるものを、ここに分けている
import assert from "node:assert/strict";
import { test } from "node:test";
import { isFilled, readTable } from "../src/domain/import.ts";
import { client, halvesOf } from "./import-client.ts";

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

test("値の中の改行が多くても、行の数に見合う時間で読む", () => {
  const long = '山田\t"' + "あ\n".repeat(100_000) + '"\t090\n佐藤\t\t080';
  const start = performance.now();
  const [first, second] = readTable(long);
  const { rows } = client.records(long);
  assert.ok(performance.now() - start < 5000);
  assert.deepEqual([first?.[2], second, rows.length], ["090", ["佐藤", "", "080"], 2]);
});
