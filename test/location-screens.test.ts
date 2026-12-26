// 現在地を場所にするところ（src/features/search/place.ts）と、施設の位置（施設の設定・施設のページ）。決まりは docs/booking.md
// ブラウザで位置を調べて丸めるところは e2e/22-search.mjs、位置情報を使える画面は test/http.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addTenant, screen, signedInStaff, type Tab } from "./flows.ts";
import { names, plain } from "./ledger.ts";
import { choose, HERE, mainOf } from "./search.ts";

/** 公開している施設を足す。id は、施設のページのアドレスにも使う */
function open(app: App, id: string, name: string, city: string, point: [number, number] | [null, null] = [null, null]) {
  addTenant(app, id, name);
  app.db
    .prepare(
      `UPDATE "facility" SET "slug" = ?, "city" = ?, "lat" = ?, "lng" = ?, "address" = '港町1-2-3', "publishedAt" = 'x' WHERE "tenantId" = ?`,
    )
    .run(id, city, ...point, id);
}
/** 江東区（位置を登録したものと、していないもの）と、横浜市に、施設のあるアプリ */
function opened(t: TestContext) {
  const app = startApp(t);
  open(app, "yoko", "よこ", "14100");
  open(app, "koto", "こうとう", "13108");
  open(app, "kiba", "きば", "13108", [35.66912, 139.80655]);
  return app;
}
const TODAY = "2026-12-23";
/** コートの画面に出ている、いまの場所と、施設の札（名前と、行き方・距離） */
async function seen(tab: Tab) {
  const html = await mainOf(tab, `/court?date=${TODAY}`);
  const cards = [...html.matchAll(/<strong>(.*?)<\/strong>\s*<span class="with-sign sub">(.*?)<\/span>/gs)];
  return [
    names(html, /<p class="place">.*?<b>(.*?)<\/b>/gs)[0],
    ...cards.map(([, name, place]) => `${name} ${plain(place ?? "")}`),
  ];
}

test("場所を選ぶ画面のいちばん上に、「いまいる場所」のボタンがある。スクリプトが動くまでは、出さない", async (t) => {
  const { text } = await opened(t).browser().get("/place");
  const [, attrs, body = ""] =
    /<form method="post" action="\/place">\s*<input type="hidden" id="here" name="here">\s*<div class="locate" ([^>]*)>(.*?)<\/div>\s*<ul class="ways">/s.exec(
      text,
    ) ?? [];
  assert.equal(attrs, 'data-locate="here" data-otherwise="下の、ほかの選び方から選んでください。" data-send hidden');
  assert.match(body, /<button type="button" class="way"><svg /);
  assert.equal(plain(body), "いまいる場所 約 1km の粗さで使い、30 分で消えます");
});

test("現在地を受け取ると、近い順に、距離と一緒に出す。登録していない施設は、市区町村の中心から測る", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${TODAY}T05:30Z`) });
  const tab = opened(t).browser();
  await choose(tab, { here: HERE });
  assert.deepEqual(await seen(tab), [
    "いまいる場所の近く",
    "きば 東京都江東区・約 1km 以内",
    "こうとう 東京都江東区・約 1.6km",
    "よこ 神奈川県横浜市・約 31km",
  ]);
  assert.match(await mainOf(tab, "/place"), /<p>いまの場所は、いまいる場所の近くです。江東区のあたりです。<\/p>/);
  // 地域を選び直すと、現在地は忘れる
  const res = await tab.post("/place", { area: "14" });
  assert.ok(res.headers.getSetCookie().some((cookie) => cookie.startsWith("here=;")));
  assert.deepEqual(await seen(tab), ["神奈川県", "よこ 神奈川県横浜市"]);
});

test("現在地は、暗号化した Cookie に 30 分だけ置く。URL とデータベースには残さない", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  const before = app.db.prepare("SELECT total_changes() AS n").get();
  const res = await tab.post("/place", { here: HERE });
  const [cookie = "", ...others] = res.headers.getSetCookie();
  assert.deepEqual(others, []);
  assert.match(cookie, /^here=[\w.-]+; Max-Age=1800; Path=\/; HttpOnly; SameSite=Lax$/);
  assert.doesNotMatch(decodeURIComponent(cookie), /35\.67|139\.8/);
  assert.equal(res.location, "/");
  for (const path of ["/", "/place", "/court"]) {
    const page = await tab.get(path);
    assert.deepEqual([page.status, page.headers.getSetCookie()], [200, []], "見るだけでは、延ばさない");
    assert.doesNotMatch(page.text, /35\.67|139\.8/, path);
  }
  assert.deepEqual(app.db.prepare("SELECT total_changes() AS n").get(), before);
});

test("現在地が読めなければ、同じ画面で選び直してもらう。丸めていない位置は受け取らない", async (t) => {
  const tab = opened(t).browser();
  for (const here of ["", "35.6701, 139.80", "35.67", "江東区"]) {
    const res = await tab.post("/place", { here });
    assert.deepEqual([res.status, res.headers.getSetCookie()], [400, []], here);
    assert.deepEqual(screen(res).notices, ["error: 場所を選べませんでした。もう一度選んでください。"], here);
  }
  tab.cookies.set("here", HERE);
  assert.equal((await tab.get("/")).location, "/place", "暗号化していない値は使わない");
});

test("近くに施設が無ければ、いちばん近い 1 件を出す。施設が 1 つも無ければ、そう伝える", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${TODAY}T05:30Z`) });
  const tab = opened(t).browser();
  await choose(tab, { here: "24.45, 124.20" });
  assert.deepEqual(await seen(tab), ["いまいる場所の近く", "よこ 神奈川県横浜市・約 1918km"]);
  await choose(tab, { here: "-33.87, 151.21" });
  assert.match(
    await mainOf(tab, "/place"),
    /<p>いまの場所は、いまいる場所の近くです。<\/p>/,
    "国外では、市区町村を出さない",
  );

  const empty = startApp(t).browser();
  await choose(empty, { here: HERE });
  assert.match(await mainOf(empty, `/court?date=${TODAY}`), /<p>近くに、まだ施設がありません。<\/p>/);
});

const TOP = "/staff/t/t1/settings";
const GUIDE = { slug: "umi", about: "", city: "江東区", address: "港町1-2-3", access: "", phone: "03-0000-0000" };
const placeOf = ({ db }: App) => ({
  ...db.prepare('SELECT "lat", "lng" FROM "facility" WHERE "tenantId" = ?').get("t1"),
});

test("施設の位置は、緯度と経度を貼り付けて登録し、空にすると消える。形が違えば、保存しない", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const { text } = await tab.get(TOP);
  assert.match(text, /<div class="locate" data-locate="point" data-otherwise="[^"]+" hidden>/, "送るボタンではない");
  assert.match(text, /<button type="button" class="btn btn-line">いまいる場所を使う<\/button>/);
  const save = (point: string) => tab.post(TOP, { ...GUIDE, point });
  assert.equal((await save("35.673012345, 139.817")).location, `${TOP}?done=saved`);
  assert.deepEqual(placeOf(app), { lat: 35.67301, lng: 139.817 });
  assert.equal(screen(await tab.get(TOP)).values["point"], "35.67301, 139.81700");
  for (const point of ["139.817, 35.673", "35.67, 139.81", "江東区港町1-2-3"]) {
    const page = screen(await save(point));
    assert.deepEqual(page.errors, {
      point: "施設の位置は、地図で写した「35.68124, 139.76712」の形で入れてください。",
    });
    assert.equal(page.values["point"], point, "入れたものを残す");
  }
  assert.deepEqual(placeOf(app), { lat: 35.67301, lng: 139.817 });
  assert.equal((await save(" ")).status, 302);
  assert.deepEqual(placeOf(app), { lat: null, lng: null });
  assert.throws(() => app.db.exec('UPDATE "facility" SET "lat" = 35.7'), /CHECK/, "緯度だけでは登録できない");
  assert.equal(screen(await tab.get(TOP)).values["point"], "");
});

test("施設のページから、地図のサービスで場所を開ける。位置があれば位置で、無ければ住所でさがす", async (t) => {
  const tab = opened(t).browser();
  const link = async (path: string) =>
    /<a href="([^"]*)">地図で見る<\/a>/.exec((await tab.get(path)).text)?.[1]?.replaceAll("&amp;", "&");
  const map = "https://www.google.com/maps/search/?api=1&query=";
  assert.equal(await link("/f/kiba/guide"), `${map}35.66912%2C%20139.80655`);
  assert.equal(await link("/f/koto/guide"), `${map}${encodeURIComponent("港町1-2-3")}`);
});
