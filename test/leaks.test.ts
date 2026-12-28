// 確認コードの漏れの確かめ（test/app.ts。応答のヘッダーと本文）が、漏れたときだけ落ちること
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSafe } from "./app.ts";
import { addMember, addStaff, addTenant, lastCode, OWNER, signedIn, startAt, TARO, wrongCode } from "./flows.ts";
import { REVIEW } from "./review.ts";

/** スタッフのログインの Cookie の期限（7 日）の秒数と、同じ並びのコード */
const CODE = "604800";
const ATTRIBUTES = "Path=/; HttpOnly; SameSite=Lax";

test("スタッフのログインの Cookie の期限（7 日の秒数）と、確認コードの並びが同じでも、漏れたと取り違えない", async (t) => {
  // コードは乱数なので、同じように漏れを確かめる、ストアの審査用のコードをこの並びにする
  const app = startAt(t, { secrets: { review: { email: REVIEW.email, code: CODE } } });
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  const tab = app.browser();
  await tab.post("/staff/login", { email: OWNER });
  await app.settle();
  const { location, headers } = await tab.post("/staff/login/verify", { otp: lastCode(app) });
  assert.equal(location, "/staff");
  assert.match(headers.getSetCookie().join("\n"), new RegExp(`; Max-Age=${CODE};`));
});

test("Cookie の期限は、属性の並びの途中でも最後でも、確認コードと取り違えない", () => {
  for (const cookie of [`a=x; Max-Age=${CODE}; ${ATTRIBUTES}`, `a=x; ${ATTRIBUTES}; max-age=${CODE}`])
    assertSafe(new Response(null, { headers: { "set-cookie": cookie } }), false, [CODE]);
});

test("確認コードが、応答のヘッダーのどこに漏れても落ちる。Cookie の期限と同じ並びのコードでも", () => {
  const leaks: Record<string, [name: string, value: string]> = {
    転送先: ["location", `/login/email/code?otp=${CODE}`],
    "転送先（アドレスの形）": ["location", `/login?next=%2Fverify%2F${CODE}`],
    "Cookie の値": ["set-cookie", `otp=${CODE}; Max-Age=${CODE}; ${ATTRIBUTES}`],
    "Cookie の値（アドレスの形）": ["set-cookie", `otp=taro%3A${CODE}; Max-Age=${CODE}; ${ATTRIBUTES}`],
    "Cookie の値に、期限と同じ形で": ["set-cookie", `otp=x%3B%20Max-Age%3D${CODE}; ${ATTRIBUTES}`],
    "Cookie の名前": ["set-cookie", `${CODE}=x; Max-Age=${CODE}; ${ATTRIBUTES}`],
    "Cookie のほかの属性": ["set-cookie", `otp=x; Max-Age=${CODE}; Path=/verify/${CODE}; HttpOnly; SameSite=Lax`],
    ほかのヘッダー: ["x-code", CODE],
    "アドレスの形を、重ねて変えたもの": ["location", `/login?next=%252Fverify%253Fotp%253D${CODE}`],
    "JSON の改行のすぐ後": ["x-data", `{"text":"\\n${CODE}"}`],
    数字もアドレスの形: ["location", `/verify/${CODE.replace(/\d/g, "%3$&")}`],
  };
  for (const [where, header] of Object.entries(leaks))
    assert.throws(
      () => assertSafe(new Response(null, { headers: [header] }), false, [CODE]),
      /応答のヘッダーに出ている/,
      where,
    );
});

// 審査用のコードは、16 文字以上なら、数字だけとは限らない（docs/rules.md「ストアの審査用のログイン」）
for (const code of [REVIEW.code, "Store-Review-Code"])
  test(`その要求で送っていない確認コードが、応答の本文に出たら落ちる。審査用のコード（${code}）でも、アドレスの形でも。名前に % が入っただけなら落ちない`, async (t) => {
    const { app, tab } = await signedIn(t, {}, { secrets: { review: { email: REVIEW.email, code } } });
    await app.browser().post("/login/email", { email: TARO });
    /** 会員のユーザーネームを name にして、マイページを開く（わざと漏らす） */
    const show = (name: string) => {
      app.db.prepare('UPDATE "user" SET "username" = ?').run(name);
      return tab.get("/mypage");
    };
    for (const name of [...["", "%2F", "%252F", "%25"].map((before) => before + lastCode(app)), code])
      await assert.rejects(show(name), /応答の本文に/, name);
    // 途中で替えるか、使うのをやめても、前のコードを探す
    for (const review of [{ email: REVIEW.email, code: "98765432109876543210" }, undefined]) {
      app.bindings.secrets.review = review;
      await assert.rejects(show(code), /応答の本文に/, review?.code);
    }
    const { status, text } = await show("成功率100%ab");
    assert.deepEqual([status, text.includes("成功率100%ab")], [200, true]);
  });

test("確認コードが、JSON の改行などのすぐ後に漏れても落ちる", async (t) => {
  const { app, tab } = await signedIn(t);
  await app.browser().post("/login/email", { email: TARO });
  const code = lastCode(app);
  tab.headers.set("x-opened-by", "u1");
  /** 会員のアドレスを email にして、パスキーの登録の準備（JSON）を受け取る（わざと漏らす） */
  const show = (email: string) => {
    app.db.prepare('UPDATE "user" SET "email" = ?').run(email);
    return tab.get("/api/auth/passkey/generate-register-options");
  };
  for (const before of ["\n", "\t", "\u0001"])
    await assert.rejects(show(before + code), /応答の本文に/, JSON.stringify(before));
  assert.match((await show("\n\u0001taro")).text, /"name":"\\n\\u0001taro"/);
});

test("断った画面が、利用者の送った確認コードを欄に戻しても、漏れたと取り違えない", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  for (let i = 0; i < 3; i++) await tab.post("/login/email/verify", { otp: wrongCode(app) });
  const { status, text } = await tab.post("/login/email/verify", { otp: lastCode(app) });
  assert.equal(status, 400, "3 回間違えた後なので、合っていても断る");
  assert.match(text, new RegExp(`value="${lastCode(app)}"`));
});
