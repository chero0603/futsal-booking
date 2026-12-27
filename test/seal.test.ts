// Cookie に置く値の暗号化（src/domain/seal.ts）。中身は利用者にも読めず、書き換え・別の Cookie への付け替えでは読めない
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { seal as encrypt, signOf as sign, unseal } from "../src/domain/seal.ts";

// 正常な入力の暗号化と署名は必ず成功する。Web Crypto は呼出し元のスタックがない例外を返すことがある。
const failed = (error: unknown) => assert.fail(String(error));
const seal = (...args: Parameters<typeof encrypt>) => encrypt(...args).catch(failed);
const signOf = (...args: Parameters<typeof sign>) => sign(...args).catch(failed);

const SECRET = "test-secret-value-0123456789abcdef";

test("暗号化した値は、同じ秘密と同じ名前で元に戻せ、中身は読めない", async () => {
  const value = JSON.stringify({ email: "taro@example.jp", phone: "09011112222" });
  const sealed = await seal(SECRET, "onboard", value);
  assert.equal(await unseal(SECRET, "onboard", sealed), value);
  for (const part of ["taro", "example", "09011112222"]) assert.ok(!sealed.includes(part), part);
  assert.match(sealed, /^[A-Za-z0-9_-]+$/, "Cookie にそのまま置ける文字だけ");
  assert.notEqual(await seal(SECRET, "onboard", value), sealed, "同じ値でも毎回違う");
});

test("書き換えた値・別の名前の Cookie・別の秘密・壊れた値は、読めない（null）", async () => {
  const sealed = await seal(SECRET, "otp_email", "taro@example.jp");
  assert.ok(sealed);
  const flipped = `${sealed.slice(0, -2)}${sealed.at(-2) === "A" ? "B" : "A"}${sealed.at(-1)}`;
  assert.equal(await unseal(SECRET, "otp_email", flipped), null, "書き換え");
  assert.equal(await unseal(SECRET, "email_change", sealed), null, "別の名前の Cookie");
  assert.equal(await unseal("another-secret-value-0123456789", "otp_email", sealed), null, "別の秘密");
  for (const broken of ["", "abc", "!!!", "taro@example.jp"]) {
    assert.equal(await unseal(SECRET, "otp_email", broken), null, broken);
  }
});

test("どの長さの値も、Cookie にそのまま置ける文字だけになり、元に戻せる", async ({ mock }) => {
  // ふつうの base64 なら先頭が +/ になるバイト列で、- と _ に変わることを必ず通す。
  let sequence = 0;
  mock.method(crypto, "getRandomValues", (bytes: Uint8Array) => bytes.fill(255).fill(251, 0, 1).fill(sequence++, -1));
  for (const value of ["", "a", "ab", "abc"]) {
    const sealed = await seal(SECRET, "onboard", value);
    assert.match(sealed, /^-_/);
    assert.match(sealed, /^[A-Za-z0-9_-]+$/, `${value.length} 文字`);
    assert.equal(await unseal(SECRET, "onboard", sealed), value);
  }
});

test("前に暗号化した値を読める（鍵の作り方を変えると、入力の途中の人の Cookie が読めなくなる）", async () => {
  assert.equal(
    await unseal(SECRET, "onboard", "Z-rhNrS8op2tbuqJPClFb2O9Fmm2uQRbl64bLdglDD8c8iT0l0f53yrgjA"),
    "taro@example.jp",
  );
});

test("署名の鍵は、暗号化の鍵とは別に、秘密から決まる", async () => {
  assert.equal(await signOf(SECRET, "taro@example.jp"), "783pITGRrGg9uN3LMYDGep9aTWVUJ-tGCi4wJUtkWgg");
});

test("署名は、同じ秘密と同じ値なら、いつも同じ。値が違えば違い、値は読めない。秘密を知らなければ、同じものを作れない", async () => {
  const value = "taro@example.jp";
  const signed = await signOf(SECRET, value);
  assert.match(signed, /^[\w-]{43}$/);
  assert.equal(await signOf(SECRET, value), signed);
  for (const other of ["jiro@example.jp", "taro@example.j", ""])
    assert.notEqual(await signOf(SECRET, other), signed, other);
  assert.notEqual(await signOf("another-secret-value-0123456789", value), signed, "別の秘密");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  assert.notEqual(
    new Uint8Array(digest).toBase64({ alphabet: "base64url", omitPadding: true }),
    signed,
    "ただのハッシュ",
  );
});
