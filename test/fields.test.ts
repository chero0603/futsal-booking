// 入力欄の整形と検査（src/domain/fields.ts。docs/rules.md「会員登録の流れ」）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { fieldError, lineUsername, normalizeField } from "../src/domain/fields.ts";

test("姓・名: 全角英数を半角に、前後の空白を除き、途中の空白を 1 つにまとめる", () => {
  assert.equal(normalizeField("name", "  山田　 \t花子 "), "山田 花子");
  assert.equal(normalizeField("name", "ＡＢＣ"), "ABC");
  assert.equal(normalizeField("name", "やまだ"), "やまだ");
  for (const value of [null, undefined, 123]) assert.equal(normalizeField("name", value), "");
  assert.equal(fieldError("name", "姓", "山".repeat(30)), null);
  assert.equal(fieldError("name", "姓", "  "), "姓を入力してください。");
  assert.equal(fieldError("name", "名", "あ".repeat(31)), "名は30文字以内で入力してください。");
  for (const value of ["<b>", "山>", "山\u0000田"])
    assert.equal(fieldError("name", "名", value), "名に「<」「>」や制御文字は使えません。", value);
});

test("セイ・メイ: ひらがな・半角カナをカタカナに直してから確かめる（src/domain/kana.ts）", () => {
  assert.equal(normalizeField("kana", "やまだ"), "ヤマダ");
  assert.equal(fieldError("kana", "セイ", "やまだ"), null);
  assert.equal(fieldError("kana", "セイ", "山田"), "セイはカタカナで入力してください。");
});

test("メールアドレス: 前後の空白を除き、全角を半角に、大文字を小文字に直す", () => {
  assert.equal(normalizeField("email", " Taro@Example.COM "), "taro@example.com");
  assert.equal(normalizeField("email", "ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ"), "taro@example.com");
  assert.equal(fieldError("email", "メールアドレス", "Taro@Example.com"), null);
  assert.equal(fieldError("email", "メールアドレス", ""), "メールアドレスを入力してください。");
  assert.equal(
    fieldError("email", "メールアドレス", "taro@example"),
    "メールアドレスは、taro@example.com のような形で入力してください。",
  );
});

test("電話番号: 全角数字を半角に、ハイフン・空白・括弧・+81 を除いてから確かめる", () => {
  assert.equal(normalizeField("phone", "０９０-１２３４-５６７８"), "09012345678");
  assert.equal(normalizeField("phone", "+81 (90) 1234 5678"), "09012345678");
  assert.equal(normalizeField("phone", "03-1234-5678"), "0312345678", "受け付けない番号も、区切りは取り除いて見せる");
  assert.equal(normalizeField("phone", "819012345678"), "09012345678", "+ の無い 81");
  for (const landline of [
    "+81 (0)3-1234-5678",
    "+81 3-1234-5678",
    "＋８１ ０３ １２３４ ５６７８",
    "81 (0)3 1234 5678",
  ])
    assert.equal(normalizeField("phone", landline), "0312345678", landline);
  assert.equal(normalizeField("phone", "+81 00 9012 3456"), "0090123456", "国番号の後の 0 は、1 つだけ除く");
  assert.equal(normalizeField("phone", "81 0123 45678"), "81012345678", "+ が無く、桁が合わない");
  assert.equal(normalizeField("phone", "81 90 1234 5678 90"), "81901234567890", "+ が無く、桁が多い");
  assert.equal(normalizeField("phone", "1+81 90 1234 5678"), "1+819012345678", "国番号は、はじめにあるものだけ");
  assert.equal(normalizeField("phone", "+82 (0)90 1234 5678"), "+8209012345678", "ほかの国の番号は、変えない");
  assert.equal(normalizeField("phone", "81-1234"), "811234", "81 で始まっても、桁が合わなければ国番号とみなさない");
  assert.equal(fieldError("phone", "携帯電話番号", "090-1234-5678"), null);
  assert.equal(fieldError("phone", "携帯電話番号", ""), "携帯電話番号を入力してください。");
  assert.equal(
    fieldError("phone", "携帯電話番号", "03-1234-5678"),
    "携帯電話番号は、070・080・090 で始まる11桁の番号を入力してください。",
  );
});

test("確認コード: 全角数字を半角に直し、空白を除いてから確かめる", () => {
  assert.equal(normalizeField("code", "１２３ ４５６"), "123456");
  assert.equal(fieldError("code", "確認コード", "１２３ ４５６"), null);
  assert.equal(fieldError("code", "確認コード", ""), "確認コードを入力してください。");
  assert.equal(fieldError("code", "確認コード", "12345"), "確認コードは6桁の数字で入力してください。");
});

test("ユーザーネームは空白を整え、絵文字のまとまりを1文字で数える", () => {
  assert.equal(normalizeField("username", "　猫　 ！ "), "猫 ！");
  for (const value of ["あ", "👩‍👩‍👧‍👦".repeat(30), "猫 ☆"]) assert.equal(fieldError("username", "名前", value), null);
  for (const value of ["", "　"])
    assert.equal(fieldError("username", "名前", value), "名前を入力してください。", "空なら、入力を求める");
  for (const value of [
    "\u200b\u200d",
    "\u3164",
    "\u0378", // 未割り当ての文字だけでは、見える名前にならない
    "\u0300",
    "a\n",
    "a\t",
    "a\u2028",
    "a\u202e",
    "a\u2066",
    "<",
    ">",
    "😀".repeat(31),
  ])
    assert.ok(fieldError("username", "名前", value), value);
});

test("ユーザーネーム・施設名・理由は、1 文字に記号を重ねた文が長すぎれば断る。つないで作る絵文字と、記号を重ねる言葉は、30 文字まで入る", () => {
  // つないで作る絵文字は、肌の色を付けた 4 人の家族（UTF-16 で 19）が、いちばん長い
  for (const value of ["👨🏻‍👩🏼‍👧🏽‍👦🏾", "🧑🏻‍❤️‍💋‍🧑🏼", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "か\u3099", "ก็", "क्षि"])
    assert.equal(fieldError("username", "名前", value.repeat(30)), null, value);
  // 1 文字あたり 20、30 文字で 600 まで
  assert.equal(fieldError("username", "名前", `あ${"\u0301".repeat(599)}`), null);
  assert.equal(fieldError("username", "名前", `あ${"\u0301".repeat(600)}`), "名前は30文字以内で入力してください。");
});

test("LINEの名前は、記号を重ねた文字で長くなりすぎる前で切る。はじめの 1 文字が長すぎれば、使わない", () => {
  const piled = `い${"\u0301".repeat(599)}`;
  assert.equal(lineUsername(piled), piled);
  assert.equal(lineUsername(`あ${piled}う`), "あ");
  assert.equal(lineUsername(`${piled}\u0301`), undefined);
  assert.equal(lineUsername("👨🏻‍👩🏼‍👧🏽‍👦🏾".repeat(31)), "👨🏻‍👩🏼‍👧🏽‍👦🏾".repeat(30));
});

test("LINEの名前から禁止文字を除いて絵文字の途中で切らない", () => {
  const end = "👩‍👩‍👧‍👦";
  const prefix = "猫".repeat(29);
  assert.equal(lineUsername(" <" + prefix + ">\n" + end + "犬"), prefix + end);
  assert.equal(lineUsername(prefix + " 犬"), prefix);
  assert.equal(lineUsername(" <\u200b>"), undefined);
  assert.equal(lineUsername(" ね　 こ "), "ね こ");
});
