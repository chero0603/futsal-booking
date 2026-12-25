// アプリの中で開く画面と、ほかのアプリで開くものの見分け（docs/app.md）
import assert from "node:assert/strict";
import { test } from "node:test";
import { isInside, shouldGoBack } from "../src/links.ts";

const SERVER = "http://192.0.2.10:8787";
const inside = (url: string) => isInside(url, SERVER);

test("つなぎ先の、お客さんの画面は、アプリの中で開く", () => {
  for (const path of [
    "/",
    "/?place=1",
    "/f/minato",
    "/f/minato/events/1/entry",
    "/reservations#past",
    "/mypage",
    "/r/a",
  ])
    assert.equal(inside(`${SERVER}${path}`), true, path);
  // 名前が似ているだけのもの
  for (const path of ["/f/staff", "/staffing", "/administrator"]) assert.equal(inside(`${SERVER}${path}`), true, path);
});

test("施設のスタッフと、サービス管理者の画面は、ブラウザで開く", () => {
  for (const path of ["/staff", "/staff/login", "/staff/t/minato/schedule?date=2026-12-24", "/admin", "/admin/tenants"])
    assert.equal(inside(`${SERVER}${path}`), false, path);
});

test("地図・カレンダー・電話・メールは、ブラウザか、それぞれのアプリで開く", () => {
  for (const url of [
    "https://www.google.com/maps/search/?api=1&query=35.6,139.7",
    "https://calendar.google.com/calendar/render?action=TEMPLATE",
    "tel:0300000000",
    "mailto:hello@example.com",
  ])
    assert.equal(inside(url), false, url);
});

test("つなぎ先に似ているだけのアドレスは、アプリの中で開かない", () => {
  for (const url of [
    "https://192.0.2.10:8787/",
    "http://192.0.2.10/",
    "http://192.0.2.10:8788/",
    "http://192.0.2.10:8787.example.com/",
    "http://192.0.2.10:8787@example.com/",
    "javascript:alert(1)",
    "about:blank",
    "こわれたアドレス",
  ])
    assert.equal(inside(url), false, url);
});

test("開けなかったとき、1 つ前の画面へ戻るのは、もう残っていない画面か、ほかのアプリで開くものを開こうとしたときだけ。つなぎ先に届かなければ、戻らずに知らせる", () => {
  for (const [description, url, expected] of [
    ["net::ERR_CACHE_MISS", `${SERVER}/f/minato/book`, true],
    ["net::ERR_UNKNOWN_URL_SCHEME", "tel:0300000000", true],
    ["net::ERR_CONNECTION_REFUSED", `${SERVER}/mypage`, false],
    // iPhone では、はじめの画面が開けないと、アドレスが空で届く
    ["Could not connect to the server.", "", false],
  ] as const)
    assert.equal(shouldGoBack({ description, url }, SERVER), expected, `${description} ${url}`);
});
