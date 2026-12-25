// 画面からアプリへの知らせの読み取り
import assert from "node:assert/strict";
import { test } from "node:test";
import { readMessage } from "../src/bridge.ts";

const SERVER = "http://192.0.2.10:8787";
const read = (message: unknown, from = `${SERVER}/f/minato`) => readMessage(JSON.stringify(message), from, SERVER);

test("つなぎ先の画面からの、開いた・送ったの知らせを読む", () => {
  assert.deepEqual(read({ type: "sent" }), { type: "sent" });
  assert.deepEqual(read({ type: "opened", url: `${SERVER}/reservations` }), {
    type: "opened",
    url: `${SERVER}/reservations`,
  });
  // Android では、送ってきた画面のアドレスが、オリジンだけで届く
  assert.deepEqual(read({ type: "sent" }, SERVER), { type: "sent" });
});

test("開き直すアドレスから、前の操作の知らせ（?done=）を外す。会員登録の直後の地域の画面では、次に進む画面が決まるので、残す", () => {
  const joined = "/mypage/area?done=registered&next=%2Freservations";
  for (const [shown, reopened] of [
    ["/reservations?done=canceled", "/reservations"],
    ["/mypage?done=customer#customer", "/mypage#customer"],
    ["/?done=home-area&date=2026-12-26&show=event", "/?date=2026-12-26&show=event"],
    [joined, joined],
  ])
    assert.deepEqual(read({ type: "opened", url: SERVER + shown }), { type: "opened", url: SERVER + reopened }, shown);
});

test("ログイン画面を開き直すときは、その次に進む画面を開く（ほかのタブで本人を確かめていれば、そのまま使える）。コードを入れる画面は、そのまま開く", () => {
  const code = "/login/email/code?next=%2Freservations";
  for (const [shown, reopened] of [
    ["/login?next=%2Freservations", "/reservations"],
    ["/login?next=%2Ff%2Fminato%2Fbook%3Fcourt%3DA%26start%3D600", "/f/minato/book?court=A&start=600"],
    ["/login", "/mypage"],
    ["/login?done=deleted", "/mypage"],
    [code, code],
    // つなぎ先の、お客さんの画面のほかへは進まない
    ...["https%3A%2F%2Fexample.com%2F", "%40example.com%2F", "%2Fstaff"].map((next) => {
      const login = `/login?next=${next}`;
      return [login, login];
    }),
  ])
    assert.deepEqual(read({ type: "opened", url: SERVER + shown }), { type: "opened", url: SERVER + reopened }, shown);
});

test("ほかのサイトの画面と、画面の中のほかのサイトの枠からの知らせは、読まない", () => {
  for (const from of ["https://example.com/", "https://challenges.cloudflare.com", "about:blank", ""])
    assert.equal(read({ type: "sent" }, from), null, from);
});

test("開いた画面として受け取るのは、つなぎ先の、お客さんの画面だけ", () => {
  for (const url of ["https://example.com/", `${SERVER}/staff`, "/reservations", 1, undefined])
    assert.equal(read({ type: "opened", url }), null, String(url));
});

test("決まった形でないものは、読まない", () => {
  for (const data of ["", "sent", "null", "1", "[]", '{"type":"other"}', "{"])
    assert.equal(readMessage(data, SERVER, SERVER), null, data);
});
