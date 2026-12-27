// 確認コードの漏れの確かめ（test/app.ts の assertSafe）が、漏れたときだけ落ちること
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSafe } from "./app.ts";
import { addStaff, addTenant, lastCode, OWNER, startAt } from "./flows.ts";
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
  };
  for (const [where, header] of Object.entries(leaks))
    assert.throws(
      () => assertSafe(new Response(null, { headers: [header] }), false, [CODE]),
      /応答のヘッダーに出ている/,
      where,
    );
});
