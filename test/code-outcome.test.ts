// 確認コードの照合の結果の分類（#267。匿名の集計に使う）。画面を通した数え方は test/security-metrics.test.ts で確かめる
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { isCodeUsed, MATCHED_TOO_LATE, NO_CODE, verifyOutcome } from "../src/domain/code-outcome.ts";

test("通った照合は success。会員のいないアドレスの正しいコード（SIGNUP_REQUIRED）も success", () => {
  assert.equal(verifyOutcome(200, undefined), "success");
  assert.equal(verifyOutcome(299, undefined), "success");
  assert.equal(verifyOutcome(400, "SIGNUP_REQUIRED"), "success");
});

test("違うコード・期限切れ・間違えすぎを分ける", () => {
  assert.equal(verifyOutcome(400, "INVALID_OTP"), "mismatch");
  assert.equal(verifyOutcome(400, NO_CODE), "mismatch", "使えるコードが無い");
  assert.equal(verifyOutcome(400, "OTP_EXPIRED"), "expired");
  assert.equal(verifyOutcome(403, "TOO_MANY_ATTEMPTS"), "limited");
  assert.equal(verifyOutcome(400, MATCHED_TOO_LATE), "limited", "合っていても、間違えすぎた後");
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

test("使い終わったコードは、合ったものだけ。合った後に断ったとき（会員登録へ進む、利用を停止した会員、アドレスの変更で、会員がいないか、アドレスが使われている、間違えすぎた後に合った）も含む", () => {
  assert.equal(isCodeUsed(200, {}), true);
  for (const [status, err] of [
    [403, { code: "SIGNUP_REQUIRED", message: "SIGNUP_REQUIRED" }],
    [403, { code: "BANNED_USER", message: "You have been banned" }],
    [400, { code: "USER_NOT_FOUND", message: "User not found" }],
    [400, { message: "Email already in use" }],
    [400, { code: MATCHED_TOO_LATE }],
  ] as const)
    assert.equal(isCodeUsed(status, err), true, JSON.stringify(err));
});

test("コードが合っていない応答と、合ったかが分からない障害は、使い終わったとみなさない", () => {
  for (const [status, err] of [
    [400, { code: "INVALID_OTP", message: "Invalid OTP" }],
    [400, { code: NO_CODE }],
    [400, { code: "OTP_EXPIRED", message: "OTP expired" }],
    [403, { code: "TOO_MANY_ATTEMPTS", message: "Too many attempts" }],
    [401, { code: "UNAUTHORIZED", message: "Unauthorized" }],
    [403, { code: "SESSION_NOT_FRESH", message: "Session is not fresh" }],
    [400, { code: "INVALID_EMAIL", message: "Invalid email" }],
    [400, { message: "Email is the same" }],
    [500, {}],
    [400, {}],
  ] as const)
    assert.equal(isCodeUsed(status, err), false, `${status} ${JSON.stringify(err)}`);
});
