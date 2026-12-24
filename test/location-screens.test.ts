// 現在地からさがす画面（src/features/search の /near）と、施設の位置（施設の設定・施設のページ）。決まりは docs/booking.md
// ブラウザで位置を調べて丸めるところは e2e/22-search.mjs、位置情報を使える画面は test/http.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addTenant, screen, signedInStaff } from "./flows.ts";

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
const HERE = "35.67, 139.80";
const cards = (html: string) =>
  [...html.matchAll(/<strong>([^<]*)<\/strong>(?: <span class="tag">([^<]*)<\/span>)?/g)].map((m) => `${m[1]} ${m[2]}`);

test("さがす画面に、現在地からさがすボタンがある。スクリプトが動くまでは、出さない", async (t) => {
  const { text } = await opened(t).browser().get("/");
  assert.match(
    text,
    /<form method="post" action="\/near">\s*<input type="hidden" id="here" name="here">\s*<div class="locate" data-locate="here" data-otherwise="[^"]+" data-send hidden>\s*<button type="button" class="btn btn-line">現在地からさがす<\/button>/,
  );
});

test("現在地を受け取ると、近い順に、距離と一緒に出す。登録していない施設は、市区町村の中心から測る", async (t) => {
  const tab = opened(t).browser();
  assert.equal((await tab.post("/near", { here: HERE })).location, "/near");
  const page = await tab.get("/near");
  assert.deepEqual(
    [page.status, screen(page).title, screen(page).heading],
    [200, "現在地の近く", "現在地の近く（江東区のあたり）"],
  );
  assert.deepEqual(cards(page.text), ["きば 約 1km 以内", "こうとう 約 1.6km", "よこ 約 31km"]);
  assert.match(page.text, /<nav class="crumb"[^>]*><a href="\/">全国<\/a>/);
  assert.match(page.text, /<a href="\/" aria-current="page">さがす<\/a>/, "メニューでは「さがす」の中");
});

test("現在地は、暗号化した Cookie に 30 分だけ置く。URL とデータベースには残さない", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  const before = app.db.prepare("SELECT total_changes() AS n").get();
  const res = await tab.post("/near", { here: HERE });
  const [cookie = "", ...others] = res.headers.getSetCookie();
  assert.deepEqual(others, []);
  assert.match(cookie, /^here=[\w.-]+; Max-Age=1800; Path=\/; HttpOnly; SameSite=Lax$/);
  assert.doesNotMatch(decodeURIComponent(cookie), /35\.67|139\.8/);
  assert.equal(res.location, "/near");
  const page = await tab.get("/near");
  assert.deepEqual(page.headers.getSetCookie(), [], "見るだけでは、延ばさない");
  assert.doesNotMatch(page.text, /35\.67|139\.8/);
  assert.deepEqual(app.db.prepare("SELECT total_changes() AS n").get(), before);
});

test("現在地が無いか、読めないときは、さがす画面へ。丸めていない位置は受け取らない", async (t) => {
  const tab = opened(t).browser();
  assert.equal((await tab.get("/near")).location, "/");
  for (const here of ["", "35.6701, 139.80", "35.67", "江東区"]) {
    const res = await tab.post("/near", { here });
    assert.deepEqual([res.location, res.headers.getSetCookie()], ["/", []], here);
  }
  assert.equal((await tab.post("/near")).location, "/");
  tab.cookies.set("here", HERE);
  assert.equal((await tab.get("/near")).location, "/", "暗号化していない値は使わない");
});

test("近くに施設が無ければ、いちばん近い 1 件を出す。施設が 1 つも無ければ、そう伝える", async (t) => {
  const tab = opened(t).browser();
  await tab.post("/near", { here: "24.45, 124.20" });
  const far = await tab.get("/near");
  assert.equal(screen(far).heading, "現在地の近く（石垣市のあたり）");
  assert.match(far.text, /<h2>いちばん近い施設<\/h2>/);
  assert.deepEqual(cards(far.text), ["よこ 約 1918km"]);
  await tab.post("/near", { here: "-33.87, 151.21" });
  assert.equal(screen(await tab.get("/near")).heading, "現在地の近く", "国外では、市区町村を出さない");

  const empty = startApp(t).browser();
  await empty.post("/near", { here: HERE });
  const none = await empty.get("/near");
  assert.match(none.text, /<p>まだ施設がありません。<\/p>/);
  assert.doesNotMatch(none.text, /いちばん近い施設|距離は/);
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
