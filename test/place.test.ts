// 緯度と経度を文から読むことと、距離（src/domain/place.ts。docs/booking.md「施設をさがす」）
import assert from "node:assert/strict";
import { distance, distanceText, mapUrl, pointText, readPoint, readRoughPoint } from "../src/domain/place.ts";
import { decision as test } from "./decision.ts";

const point = (lat: number, lng: number) => ({ lat, lng });

test("距離は、2 つの場所のまっすぐな長さ。100m の刻み", () => {
  /** 球面三角法の余弦定理での答え（別の求め方） */
  const expected = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
    const sin = (degree: number) => Math.sin((degree * Math.PI) / 180);
    const cos = (degree: number) => Math.cos((degree * Math.PI) / 180);
    return 6371 * Math.acos(sin(a.lat) * sin(b.lat) + cos(a.lat) * cos(b.lat) * cos(b.lng - a.lng));
  };
  for (const [a, b] of [
    [point(35.681, 139.767), point(34.702, 135.495)],
    [point(43.062, 141.354), point(26.212, 127.681)],
    [point(35, 139), point(36, 139)],
    [point(35, 139), point(35, 140)],
    [point(35.673, 139.817), point(35.669, 139.478)],
  ] as const) {
    const km = distance(a, b);
    assert.ok(Math.abs(km - expected(a, b)) <= 0.0501, `${km} と ${expected(a, b)}`);
    assert.equal(km, distance(b, a));
    assert.equal(km, Number(km.toFixed(1)));
  }
  assert.equal(distance(point(35, 139), point(35, 139)), 0);
});

test("距離の文は、10km までは 100m の刻み、その先は 1km の刻み。1km に満たなければ、細かい数字を出さない", () => {
  for (const [km, text] of [
    [0, "約 1km 以内"],
    [0.9, "約 1km 以内"],
    [1, "約 1.0km"],
    [1.2, "約 1.2km"],
    [9.9, "約 9.9km"],
    [10, "約 10km"],
    [12.4, "約 12km"],
    [12.5, "約 13km"],
    [1434.2, "約 1434km"],
  ] as const)
    assert.equal(distanceText(km), text);
});

test("地図のサービスで写した緯度と経度を読む。約 1m の細かさにそろえる", () => {
  for (const [text, lat, lng] of [
    ["35.68124, 139.76712", 35.68124, 139.76712],
    ["35.681,139.767", 35.681, 139.767],
    ["(35.68123620000001, 139.76712479999998)", 35.68124, 139.76712],
    ["35.68124° N, 139.76712° E", 35.68124, 139.76712],
    ["北緯35.68124度 東経139.76712度", 35.68124, 139.76712],
    ["３５．６８１２４、１３９．７６７１２", 35.68124, 139.76712],
    // 日本の北・南・西・東の端より、少し外まで
    ["45.999, 153.999", 45.999, 153.999],
    ["20.001, 122.001", 20.001, 122.001],
  ] as const)
    assert.deepEqual(readPoint(text), point(lat, lng), text);
});

test("登録した位置の文は、そのまま読み直せる。終わりが 0 でも、短くしない", () => {
  for (const [at, text] of [
    [point(35.68124, 139.76712), "35.68124, 139.76712"],
    [point(35.7, 139.9), "35.70000, 139.90000"],
    [point(35, 140), "35.00000, 140.00000"],
  ] as const) {
    assert.equal(pointText(at), text);
    assert.deepEqual(readPoint(text), at);
  }
});

test("緯度と経度の形でないもの・100m より粗いもの・日本の外は、読まない", () => {
  for (const text of [
    "",
    "江東区",
    "35.68124",
    "35.68, 139.76",
    "35, 139",
    "139.76712, 35.68124",
    "35.68124, 139.76712, 12.345",
    `35°40'52.4"N 139°46'01.6"E`,
    "46.000, 140.000",
    "20.000, 140.000",
    "35.000, 122.000",
    "35.000, 154.000",
    "40.71278, 74.00594",
  ])
    assert.equal(readPoint(text), null, text);
});

test("現在地は、小数第 2 位（約 1km の粗さ）に丸めたものだけを受け取る", () => {
  assert.deepEqual(readRoughPoint("35.68, 139.77"), point(35.68, 139.77));
  assert.deepEqual(readRoughPoint("-33.87, 151.21"), point(-33.87, 151.21));
  assert.deepEqual(readRoughPoint("5.00, -0.10"), point(5, -0.1));
  for (const text of [
    "",
    "35.681, 139.77",
    "35.68, 139.767",
    "35.6, 139.77",
    "35.68, 139.7",
    "35, 139",
    "35.68,139.77",
    " 35.68, 139.77",
    "35.68, 139.77 ",
    "135.68, 139.77",
    "35.68, 1139.77",
    "35x68, 139.77",
    "35.68, 139x77",
    ".68, 139.77",
    "35.68, .77",
  ])
    assert.equal(readRoughPoint(text), null, text);
});

test("地図のリンクは、登録した位置で開く。登録していなければ、住所でさがす", () => {
  const map = (query: string) => `https://www.google.com/maps/search/?api=1&query=${query}`;
  assert.equal(mapUrl({ point: point(35.68124, 139.76712), address: "港町1-2-3" }), map("35.68124%2C%20139.76712"));
  assert.equal(mapUrl({ point: null, address: "港町 1&2" }), map("%E6%B8%AF%E7%94%BA%201%262"));
});
