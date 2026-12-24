// お名前の読み（セイ・メイ）の整形と検査（docs/rules.md「必須はメールアドレスとユーザーネームだけにする」）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { fieldError } from "../src/domain/fields.ts";
import { normalizeKana } from "../src/domain/kana.ts";

test("ひらがなはカタカナに、半角カナは全角に直す（ゔ・濁点・長音を含む）", () => {
  for (const [input, expected] of [
    ["やまだ", "ヤマダ"],
    ["ﾔﾏﾀﾞ", "ヤマダ"],
    ["ゔぃくとりあ", "ヴィクトリア"],
    ["ゆうこ", "ユウコ"],
    ["ジョー", "ジョー"],
    ["ジョン・スミス", "ジョン・スミス"],
    ["ﾀﾛｰ", "タロー"],
  ] as const) {
    assert.equal(normalizeKana(input), expected, input);
    assert.equal(fieldError("kana", "セイ", input), null, input);
  }
});

test("前後の空白を除き、途中の空白は 1 つにまとめる（全角の空白も）", () => {
  assert.equal(normalizeKana("  ヤマダ  "), "ヤマダ");
  assert.equal(normalizeKana("メアリー　　アン"), "メアリー アン");
  assert.equal(fieldError("kana", "メイ", "メアリー　　アン"), null, "途中の空白は受け付ける");
});

test("カタカナでない文字は受け付けず、欄の名前と直し方を出す", () => {
  for (const input of ["山田", "yamada", "ヤマダ1", "ヤマダ!", "<ヤマダ>", "山田ヤマダ"])
    assert.equal(fieldError("kana", "セイ", input), "セイはカタカナで入力してください。", input);
});

test("空なら入力を求め、31 文字以上なら 30 文字以内を求める", () => {
  for (const input of ["", "   ", undefined, 123])
    assert.equal(fieldError("kana", "メイ", input), "メイを入力してください。");
  assert.equal(fieldError("kana", "セイ", "ア".repeat(30)), null, "30 文字は受け付ける");
  assert.equal(fieldError("kana", "セイ", "ア".repeat(31)), "セイは30文字以内で入力してください。");
});
