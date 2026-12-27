// 画面での整形・検査（src/client/field-rules.client.js）と、サーバーでの整形・検査（src/domain/fields.ts）が、
// 同じ入力に同じ結果を返すこと。画面の規則はブラウザ用のスクリプトなので、node:vm で動かして globalThis に置いたものを使う
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decision as test } from "./decision.ts";
import { runInNewContext } from "node:vm";
import { z } from "zod";
import { type FieldRule, fieldError, MAX_LENGTH, normalizeField } from "../src/domain/fields.ts";

const source = readFileSync(new URL("../src/client/field-rules.client.js", import.meta.url), "utf8");
const sandbox: Record<string, unknown> = {};
runInNewContext(source, sandbox);
const clientSchema = z.object({
  normalizeField: z.custom<(rule: FieldRule, value: string) => string>((v) => typeof v === "function"),
  fieldError: z.custom<(rule: FieldRule, label: string, value: string, max: number) => string | null>(
    (v) => typeof v === "function",
  ),
});
const client = clientSchema.parse(sandbox["memberAuthFields"]);

const INPUTS: Record<FieldRule, [label: string, values: string[]]> = {
  username: [
    "名前",
    [
      "",
      "　",
      "Ａ　 猫",
      "👩‍👩‍👧‍👦".repeat(30),
      "<",
      ">",
      "a\n",
      "a\u202e",
      "\u200b",
      "\ue000",
      "\u0600",
      "\ud800",
      "猫\u0378",
    ],
  ],
  name: ["姓", ["", " ", "山田", "  山田　 花子 ", "ＡＢＣ", "<b>", "a\u0007b", "あ".repeat(30), "あ".repeat(31)]],
  kana: [
    "セイ",
    ["", "やまだ", "ﾔﾏﾀﾞ", "ゔぃくとりあ", "ジョン・スミス", "メアリー　　アン", "山田", "yamada", "ア".repeat(31)],
  ],
  email: [
    "メールアドレス",
    [
      "",
      " Taro@Example.COM ",
      "ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ",
      "taro@example",
      "a b@example.com",
      "@example.com",
      `${"a".repeat(242)}@example.com`,
      `${"a".repeat(243)}@example.com`,
    ],
  ],
  phone: [
    "携帯電話番号",
    [
      "",
      "09012345678",
      "090-1234-5678",
      "０９０ １２３４ ５６７８",
      "+81 (90) 1234 5678",
      "81 90 1234 5678",
      "+81 (0)90-1234-5678",
      "81 (0)90 1234 5678",
      "＋81 90-1234-5678",
      "＋８１（０）90-1234-5678",
      "+81 (0)3-1234-5678",
      "81 (0)3 1234 5678",
      "+81 (0) 090 1234 5678",
      "+82 (0)90 1234 5678",
      "81-1234",
      "03-1234-5678",
      "050-1234-5678",
      "abc",
    ],
  ],
  code: ["確認コード", ["", "123456", "１２３ ４５６", "12345", "1234567", "12a456", "1234567890123456"]],
  codeOrReview: [
    "確認コード",
    [
      "",
      "123456",
      "１２３ ４５６",
      "12345",
      "1234567",
      "123456789012345",
      "1234567890123456",
      "ａｂｃ４ 5678 9012 3456",
    ],
  ],
};

const RULES: FieldRule[] = ["username", "name", "kana", "email", "phone", "code", "codeOrReview"];

test("画面とサーバーで、整形と誤りの文が同じになる", () => {
  for (const rule of RULES) {
    const [label, values] = INPUTS[rule];
    for (const value of values) {
      assert.equal(client.normalizeField(rule, value), normalizeField(rule, value), `${rule}: ${value} の整形`);
      const message = client.fieldError(rule, label, value, MAX_LENGTH);
      assert.equal(message, fieldError(rule, label, value), `${rule}: ${value} の検査`);
    }
  }
});

test("Intl.Segmenter がないブラウザーでも既存の入力補助と名前の検査を続ける", () => {
  const old: Record<string, unknown> = { Intl: {} };
  runInNewContext(source, old);
  const rules = clientSchema.parse(old["memberAuthFields"]);
  assert.equal(rules.normalizeField("phone", "０９０-１２３４-５６７８"), "09012345678");
  assert.ok(rules.fieldError("email", "メール", "a", MAX_LENGTH));
  assert.ok(rules.fieldError("username", "名前", "<猫>", MAX_LENGTH));
});

// 文字データが古いブラウザーには、新しく追加された文字（例: Unicode 15 の「𛄲」U+1B132）が未割り当てに見え、
// 文字の区切り方も変わる（例: Unicode 15.1 の結合子音）。今の文字データで未割り当ての U+0378 は、そのブラウザーにとっての
// 新しい文字と同じ扱いになる。画面がサーバーより厳しくならないよう、これらは送信時にサーバーが決める（Issue #208 の補足）
test("ブラウザーが知らない文字だけの名前と文字数は、画面では拒否せず送信時にサーバーが決める", () => {
  for (const value of ["\u0378", "😀".repeat(31), "猫".repeat(30) + "\u0378", "क्ष".repeat(31)]) {
    assert.equal(client.fieldError("username", "名前", value, MAX_LENGTH), null, value);
    assert.ok(fieldError("username", "名前", value), value);
  }
});
