// ほかのタブで何かを終えた後に読み直すアドレスと、続けて届いた頼みの扱い
import assert from "node:assert/strict";
import { test } from "node:test";
import { addressToRefresh, isLogin, oneAtATime } from "../src/bridge.ts";

const SERVER = "http://192.0.2.10:8787";

test("ほかのタブで本人を確かめた後は、ログイン画面の代わりに、その次に進む画面を読み直す。ほかの画面は、そのまま読み直す", () => {
  const code = "/login/email/code?next=%2Freservations";
  for (const [shown, refreshed] of [
    ["/login?next=%2Freservations", "/reservations"],
    ["/login?next=%2Ff%2Fminato%2Fbook%3Fcourt%3DA%26start%3D600", "/f/minato/book?court=A&start=600"],
    ["/login", "/mypage"],
    [code, code],
    ["/reservations#past", "/reservations#past"],
    // つなぎ先の、お客さんの画面のほかへは進まない
    ...["https%3A%2F%2Fexample.com%2F", "%40example.com%2F", "%2Fstaff"].map((next) => {
      const login = `/login?next=${next}`;
      return [login, login];
    }),
  ])
    assert.equal(addressToRefresh(SERVER + shown, SERVER), SERVER + refreshed, shown);
});

test("送った後に、ログイン画面に着いたかを見分ける（退会・登録の取り消し・ログインが切れていたとき）", () => {
  for (const [opened, is] of [
    ["/login?done=deleted", true],
    ["/login?done=signup_cancelled&next=%2Freservations", true],
    ["/login/email/code?next=%2Freservations", false],
    // 退会を断られたとき
    ["/account/delete", false],
    ["/reauth", false],
  ] as const)
    assert.equal(isLogin(SERVER + opened), is, opened);
});

test("スマホの番号を待つ間に、通知のボタンをもう一度押しても、頼むのは 1 回。終わるか、失敗した後は、また頼める", async () => {
  const waiting: { finish: () => void; fail: (reason: Error) => void }[] = [];
  const press = oneAtATime(() => new Promise((finish, fail) => void waiting.push({ finish, fail })));
  const first = press();
  await press();
  assert.equal(waiting.length, 1);
  waiting[0]?.finish();
  await first;
  const second = press();
  assert.equal(waiting.length, 2);
  waiting[1]?.fail(new Error("つながらない"));
  await assert.rejects(second);
  void press();
  assert.equal(waiting.length, 3);
});
