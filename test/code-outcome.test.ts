// 確認コードの照合の結果の分類（#267。匿名の集計に使う）。画面を通した数え方は test/security-metrics.test.ts で確かめる
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { isCodeUsed, verifyOutcome } from "../src/domain/code-outcome.ts";

test("通った照合は success。会員のいないアドレスの正しいコード（SIGNUP_REQUIRED）も success", () => {
  assert.equal(verifyOutcome(200, undefined), "success");
  assert.equal(verifyOutcome(299, undefined), "success");
  assert.equal(verifyOutcome(400, "SIGNUP_REQUIRED"), "success");
});

test("違うコード・期限切れ・間違えすぎを分ける", () => {
  assert.equal(verifyOutcome(400, "INVALID_OTP"), "mismatch");
  assert.equal(verifyOutcome(400, "OTP_EXPIRED"), "expired");
  assert.equal(verifyOutcome(403, "TOO_MANY_ATTEMPTS"), "limited");
});

test("5xx は、エラーのコードにかかわらず処理の障害（failed）", () => {
  assert.equal(verifyOutcome(500, undefined), "failed");
  assert.equal(verifyOutcome(503, "INVALID_OTP"), "failed");
});

test("分類できない結果は unknown（コードが無い・知らないコード・3xx）", () => {
  assert.equal(verifyOutcome(400, undefined), "unknown");
  assert.equal(verifyOutcome(400, ""), "unknown");
  assert.equal(verifyOutcome(400, "EMAIL_ALREADY_IN_USE"), "unknown");
  assert.equal(verifyOutcome(300, undefined), "unknown");
});

test("使い終わったコードは、合ったものだけ（会員登録へ進むとき・利用を停止した会員なので断ったときも）。違う・期限切れ・間違えすぎ・障害は含まない", () => {
  assert.equal(isCodeUsed(200, undefined), true);
  assert.equal(isCodeUsed(400, "SIGNUP_REQUIRED"), true);
  assert.equal(isCodeUsed(403, "BANNED_USER"), true);
  for (const [status, code] of [
    [400, "INVALID_OTP"],
    [400, "OTP_EXPIRED"],
    [403, "TOO_MANY_ATTEMPTS"],
    [500, undefined],
    [400, undefined],
  ] as const)
    assert.equal(isCodeUsed(status, code), false, code);
});
