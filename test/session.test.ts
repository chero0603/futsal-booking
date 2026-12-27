import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { cookieOptions, deviceCookieName, INTENT_COOKIE, isFresh, LOGIN_AGE_SEC } from "../src/domain/session.ts";
import { appConfig, T0 } from "./helpers.ts";

test("ログインは 60 日続く", () => {
  assert.equal(LOGIN_AGE_SEC, 5_184_000);
});

test("10分ルール: ログインから 10 分未満なら重要な操作を受け付け、10 分たったら本人確認を求める", () => {
  assert.equal(isFresh(new Date(T0 - 599_999), T0), true);
  assert.equal(isFresh(new Date(T0 - 600_000), T0), false);
});

test("HTTPS で公開しているときは、端末の識別 Cookie に __Host- を付ける", () => {
  assert.equal(deviceCookieName(appConfig({ secure: true })), "__Host-mdev");
  assert.equal(deviceCookieName(appConfig({ secure: false })), "mdev");
});

test("本人確認の続きの Cookie の名前は、docs/security.md の表のとおり", () => {
  assert.equal(INTENT_COOKIE, "reauth_intent");
});

test("アプリが置く Cookie は HttpOnly・SameSite=Lax・Path=/ で、https では Secure を付ける", () => {
  assert.deepEqual(cookieOptions(appConfig({ secure: true }), 600), {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 600,
  });
  assert.deepEqual(cookieOptions(appConfig({ secure: false })), {
    httpOnly: true,
    secure: false,
    sameSite: "Lax",
    path: "/",
  });
});
