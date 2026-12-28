import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  canRemove,
  otherLoginsPhrase,
  othersToKeep,
  recommendsOtherLogins,
  canUseEmailLogin,
  fullName,
  type LinkedAccount,
  isGmail,
  phoneOf,
  SUSPENDED,
} from "../src/domain/member.ts";
import { appConfig, member } from "./helpers.ts";

const OFF = { transport: "off" } as const;

test("電話番号を登録していない会員は、番号が無いものとして扱う", () => {
  assert.equal(phoneOf(member()), "09011112222");
  for (const phoneNumber of [undefined, null, ""]) assert.equal(phoneOf(member({ phoneNumber })), null);
});

test("お名前は、姓と名を空白でつなげる。片方だけならその文字だけ、どちらも無ければ空にする", () => {
  assert.equal(fullName("山田", "太郎"), "山田 太郎");
  assert.equal(fullName("山田", null), "山田");
  assert.equal(fullName("", "太郎"), "太郎");
  assert.equal(fullName(undefined, null), "");
});

test("メールの送信方法が無い環境では、メールのコードでのログインを使わない", () => {
  assert.equal(canUseEmailLogin(appConfig({ mail: OFF }), member()), false);
});

test("メールのコードでログインできるのは、確認済みのアドレスがあるときだけ", () => {
  assert.equal(canUseEmailLogin(appConfig(), member()), true);
  assert.equal(canUseEmailLogin(appConfig(), member({ emailVerified: false })), false);
});

test("Gmail は、大文字と小文字を区別せずに @gmail.com で終わるアドレスだけ", () => {
  for (const email of ["taro@gmail.com", "Taro@Gmail.COM"]) assert.equal(isGmail(email), true, email);
  for (const email of ["taro@example.jp", "taro@gmail.com.example.jp", "@gmail.com@example.jp", "taro@xgmail.com"])
    assert.equal(isGmail(email), false, email);
});

test("最後のログイン方法は外せない", () => {
  const line: LinkedAccount = { providerId: "line" };
  const google: LinkedAccount = { providerId: "google" };
  const lineOnly = member({ emailVerified: false });

  assert.equal(canRemove(appConfig(), lineOnly, [line], "line"), false, "LINE だけの会員は LINE を外せない");
  assert.equal(canRemove(appConfig(), lineOnly, [line, google], "line"), true, "Google が残れば外せる");
  assert.equal(canRemove(appConfig(), member(), [line], "line"), true, "メールのコードでログインできれば外せる");
  assert.equal(
    canRemove(appConfig({ mail: OFF }), member(), [line], "line"),
    false,
    "メールを送れない環境では、メールアドレスはログイン方法に数えない",
  );
  assert.equal(
    canRemove(appConfig({ providers: { line: true, google: false } }), lineOnly, [line, google], "line"),
    false,
    "設定から外した Google は、残るログイン方法に数えない",
  );
});

test("外すときに残っていなければならないのは、使えるほかの提供元。メールのコードでログインできれば、残っていなくてよい", () => {
  const lineOnly = member({ emailVerified: false });
  assert.deepEqual(othersToKeep(appConfig(), lineOnly, "line"), ["google"]);
  assert.deepEqual(othersToKeep(appConfig(), lineOnly, "google"), ["line"]);
  const noGoogle = appConfig({ providers: { line: true, google: false } });
  assert.deepEqual(othersToKeep(noGoogle, lineOnly, "line"), [], "止めている Google は、残る方法に数えない");
  assert.equal(othersToKeep(appConfig(), member(), "line"), null);
});

test("ログイン方法がメールアドレスだけの会員にだけ、ほかのログイン方法の登録を勧める", () => {
  const line: LinkedAccount = { providerId: "line" };
  assert.equal(recommendsOtherLogins(appConfig(), member(), [], 0), true, "メールアドレスだけ");
  assert.equal(recommendsOtherLogins(appConfig(), member(), [line], 0), false, "LINE もある");
  assert.equal(recommendsOtherLogins(appConfig(), member(), [], 1), false, "パスキーもある");
  assert.equal(
    recommendsOtherLogins(appConfig(), member({ emailVerified: false }), [line], 0),
    false,
    "メールアドレスでログインできない会員（LINE だけ）は対象でない",
  );
  assert.equal(recommendsOtherLogins(appConfig({ mail: OFF }), member(), [], 0), false, "メールを送れない環境");
  assert.equal(
    recommendsOtherLogins(appConfig({ providers: { line: false, google: true } }), member(), [line], 0),
    true,
    "止めている LINE のログイン方法は数えない（使えないため）",
  );
});

test("メールアドレスのほかのログイン方法の名前は、設定済みのものだけを並べる（顔・指紋はいつも使える）", () => {
  assert.equal(otherLoginsPhrase(appConfig()), "顔・指紋、LINE、Google のどれか");
  assert.equal(otherLoginsPhrase(appConfig({ providers: { line: false, google: true } })), "顔・指紋、Google のどれか");
  assert.equal(otherLoginsPhrase(appConfig({ providers: { line: false, google: false } })), "顔・指紋");
});

test("利用停止のコードは、Better Auth の admin プラグインが停止中の会員のログインを断るときのコード", () => {
  // better-auth/dist/plugins/admin/admin.mjs の session.create.before が投げる APIError の code
  assert.equal(SUSPENDED, "BANNED_USER");
});
