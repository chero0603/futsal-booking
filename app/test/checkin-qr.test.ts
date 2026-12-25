// 店頭の、受付の QR の見分け（docs/booking-staff.md「店頭の QR での受付」）
import assert from "node:assert/strict";
import { test } from "node:test";
import { isCheckinQr } from "../src/checkin-qr.ts";

const SERVER = "http://192.0.2.10:8787";
const KEY = "0123456789abcdef0123";
const QR = `${SERVER}/f/minato/in/${KEY}`;
const reads = (text: string) => isCheckinQr(text, SERVER);

test("つなぎ先の、どの施設の受付の QR も、受付の QR と分かる", () => {
  for (const slug of ["minato", "minato-futsal-2", "in", "staff"])
    assert.equal(reads(`${SERVER}/f/${slug}/in/${KEY}`), true, slug);
});

test("つなぎ先と違うサーバーのものは、受付の QR ではない", () => {
  for (const origin of [
    "https://192.0.2.10:8787",
    "http://192.0.2.10",
    "http://192.0.2.10:8788",
    "http://192.0.2.10:87870",
    "http://192.0.2.10:8787.example.com",
    "http://192.0.2.10:8787@example.com",
    "https://example.com",
    "//192.0.2.10:8787",
    "",
  ])
    assert.equal(reads(`${origin}/f/minato/in/${KEY}`), false, origin);
});

test("つなぎ先の、ほかの画面のアドレスは、受付の QR ではない", () => {
  for (const path of [
    "",
    "/",
    "/reservations",
    "/f/minato",
    "/f/minato/in/",
    "/f/minato/events/1/entry",
    `/f/minato/in/${KEY}/x`,
    `/f//in/${KEY}`,
    `/x/f/minato/in/${KEY}`,
    "/r/0123456789abcdef0123",
    "/staff/t/minato/settings/checkin",
  ])
    assert.equal(reads(SERVER + path), false, path);
});

test("`..`・エンコード・クエリ・# の付いたものと、施設の名前か合い言葉の形でないものは、受付の QR ではない", () => {
  for (const path of [
    "/f/minato/in/..",
    `/f/../in/${KEY}`,
    `/f/minato/in/${KEY}/../../../../staff`,
    `/staff/../f/minato/in/${KEY}`,
    `/f/minato/in/%30${KEY}`,
    `/f/minato%2Fin/${KEY}`,
    `/f\\minato\\in\\${KEY}`,
    `/f/minato/in/${KEY}?next=/staff`,
    `/f/minato/in/${KEY}#x`,
    `/f/minato/in/${KEY.toUpperCase()}`,
    `/f/MINATO/in/${KEY}`,
    "/f/minato/in/ひみつ",
  ])
    assert.equal(reads(SERVER + path), false, path);
});

test("アドレスでない文字列と、アドレスの前か後ろに何か付いたものは、受付の QR ではない", () => {
  for (const text of [
    "",
    "受付",
    "WIFI:S:minato;T:WPA;P:password;;",
    `javascript:location="${QR}"`,
    ` ${QR}`,
    `${QR}\n`,
    `${QR}\n${QR}`,
    `受付は ${QR}`,
  ])
    assert.equal(reads(text), false, JSON.stringify(text));
});
