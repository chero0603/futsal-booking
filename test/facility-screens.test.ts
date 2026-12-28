// 施設の設定の画面（src/features/settings）と、お客さんが見る施設のページ（src/features/facility）。決まりは docs/booking.md
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { add } from "./entries.ts";
import { addStaff, addTenant, isChecked, rows, screen, signedInStaff, staffTab, type Tab } from "./flows.ts";
import { NOW } from "./ledger.ts";
import { BOOK, book, checkinKey, umi } from "./reserve.ts";
import { forReview, REVIEW_ON, signInAsReviewer, skipWaits, visitors } from "./review.ts";
import { codeRoutes } from "./routes.ts";

const { settings } = await import("../src/features/settings/routes.ts");
const { rates } = await import("../src/features/rates/routes.ts");
const { poster } = await import("../src/features/checkin/poster.ts");
const { staffing } = await import("../src/features/staff/staffing.ts");
const { tenantLog } = await import("../src/features/staff/log.ts");

const TOP = "/staff/t/t1/settings";
const GUIDE = {
  slug: "umi-futsal",
  about: "海のそばのコートです。\nシャワーがあります。",
  city: "江東区",
  address: "東京都みなと区港町1-2-3",
  access: "港町駅の東口から歩いて6分",
  point: "35.67301, 139.81702",
  phone: "03-0000-0000",
};
const RULES = { step: "30", minMinutes: "60", maxMinutes: "240", openDays: "60", closeHours: "1" };

/** 選ばれている値と、付いているチェック */
const selected = (html: string, id: string) =>
  /<option value="([^"]*)" selected>/.exec(html.split(`<select id="${id}"`)[1]?.split("</select>")[0] ?? "")?.[1];

const courtsOf = (app: App) =>
  app.db
    .prepare('SELECT "id", "name", "note", "hidden", "parts" FROM "court" WHERE "tenantId" = ? ORDER BY "position"')
    .all("t1")
    .map((r) => ({ ...r }));
const names = (app: App) => courtsOf(app).map((court) => court["name"]);
const idOf = (app: App, name: string) =>
  String(courtsOf(app).find((court) => court["name"] === name)?.["id"] ?? assert.fail(`${name} が無い`));
const facilityOf = ({ db }: App) => ({ ...db.prepare('SELECT * FROM "facility" WHERE "tenantId" = ?').get("t1") });

/** 案内と A・B のコートを入れて、公開できるところまで進める */
async function prepared(t: TestContext) {
  const { app, tab } = await signedInStaff(t);
  assert.equal((await tab.post(TOP, GUIDE)).location, `${TOP}?done=saved`);
  for (const name of ["Aコート", "Bコート"]) await tab.post(`${TOP}/courts`, { name, note: "人工芝" });
  return { app, tab };
}

test("はじめの値は、刻み 30 分・いちばん短い時間 1 時間・上限 4 時間で、チームとイベントの名前を出す", async (t) => {
  const { tab } = await signedInStaff(t);
  const { text } = await tab.get(`${TOP}/booking`);
  assert.deepEqual(
    [selected(text, "step"), selected(text, "minMinutes"), selected(text, "maxMinutes")],
    ["30", "60", "240"],
  );
  assert.deepEqual([isChecked(text, "showTeam"), isChecked(text, "showEvent")], [true, true]);
  assert.match(text, /お客さん個人の名前は、どの設定でも出ません/);
});

test("公開するまで、設定のどの画面からも、残りの作業の一覧に戻れる。保存した後は、知らせのすぐ下に、目立つボタンで出る。公開すると、リンクは消える", async (t) => {
  const { app, tab } = await prepared(t);
  const paths = ["", "/booking", "/courts", "/cancel-fees", "/checkin", "/staff"].map((path) => TOP + path);
  paths.push("/staff/t/t1/log", `${TOP}/courts/${idOf(app, "Aコート")}/rates`);
  /** 戻るリンクの、見た目と行き先 */
  const linksAt = async (path: string) =>
    [...(await tab.get(path)).text.matchAll(/<a class="([^"]*)" href="([^"]*)">残りの作業の一覧に戻る<\/a>/g)].map(
      ([, cls, href]) => [cls, href],
    );
  const all = async () => {
    const found = [];
    for (const path of paths) found.push(await linksAt(path));
    return found;
  };
  assert.deepEqual(await all(), Array(8).fill([["btn btn-line setup-link", "/staff/t/t1"]]));
  assert.deepEqual(await linksAt(`${TOP}?done=saved`), [["btn setup-link", "/staff/t/t1"]]);
  assert.deepEqual(await linksAt(`${TOP}?done=failed`), [["btn btn-line setup-link", "/staff/t/t1"]]);
  const { text } = await tab.get(`${TOP}?done=saved`);
  const at = ["保存しました。", "残りの作業の一覧に戻る", "公開する</button>", 'id="slug"'].map((part) =>
    text.indexOf(part),
  );
  assert.ok(at.every((i) => i > 0));
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  );
  // 足りないものがあって、まだ公開できないときも、戻れる
  app.db.exec(`UPDATE "facility" SET "slug" = NULL`);
  assert.match((await tab.get(TOP)).text, /公開する前に、次のものを入れてください。/);
  assert.deepEqual(await all(), Array(8).fill([["btn btn-line setup-link", "/staff/t/t1"]]));
  app.db.prepare(`UPDATE "facility" SET "slug" = ?`).run(GUIDE.slug);
  await tab.post(`${TOP}/publish`);
  assert.deepEqual(await all(), Array(8).fill([]));
});

test("予約の受け方を保存すると、次に開いたときも同じ値が出る", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const sent = { step: "15", minMinutes: "45", maxMinutes: "90", openDays: "９０", closeHours: "0", showEvent: "1" };
  assert.equal((await tab.post(`${TOP}/booking`, sent)).location, `${TOP}/booking?done=saved`);
  const { text } = await tab.get(`${TOP}/booking?done=saved`);
  assert.deepEqual(
    [selected(text, "step"), selected(text, "minMinutes"), selected(text, "maxMinutes")],
    ["15", "45", "90"],
  );
  assert.deepEqual([isChecked(text, "showTeam"), isChecked(text, "showEvent")], [false, true]);
  const { openDays, closeHours } = facilityOf(app);
  assert.deepEqual([openDays, closeHours], [90, 0], "全角の数字も受け取る");
});

test("刻みの倍数でない長さと、いちばん短い時間より短い上限は、欄のそばに誤りを出して保存しない", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const before = facilityOf(app);
  for (const [sent, field, message] of [
    [{ step: "60", minMinutes: "90" }, "minMinutes", "いちばん短い時間は、刻み（1時間）の倍数から選んでください。"],
    [{ step: "30", minMinutes: "45" }, "minMinutes", "いちばん短い時間は、刻み（30分）の倍数から選んでください。"],
    [{ step: "60", maxMinutes: "90" }, "maxMinutes", "長さの上限は、刻み（1時間）の倍数から選んでください。"],
    [
      { minMinutes: "120", maxMinutes: "90" },
      "maxMinutes",
      "長さの上限は、いちばん短い時間（2時間）以上にしてください。",
    ],
    [{ step: "20" }, "step", "一覧から選んでください。"],
    [{ minMinutes: "" }, "minMinutes", "一覧から選んでください。"],
  ] as const) {
    const page = screen(await tab.post(`${TOP}/booking`, { ...RULES, ...sent }));
    assert.equal(page.status, 400);
    assert.deepEqual(page.errors, { [field]: message });
  }
  assert.deepEqual(facilityOf(app), before);
  // 上限は、いちばん短い時間と同じ長さまで縮められる
  assert.equal((await tab.post(`${TOP}/booking`, { ...RULES, maxMinutes: "60" })).status, 302);
});

test("受けるのは 1〜90 日先まで、締め切りは開始の 0〜24 時間前まで。外れた値と、数字でない値は保存しない", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const send = async (over: Record<string, string>) => {
    const page = screen(await tab.post(`${TOP}/booking`, { ...RULES, ...over }));
    return page.status === 302 ? "保存" : Object.values(page.errors)[0];
  };
  for (const [openDays, expected] of [
    ["1", "保存"],
    ["90", "保存"],
    ["0", "受ける期間は、1 以上にしてください。"],
    ["91", "受ける期間は、90 以下にしてください。"],
    ["", "受ける期間を、1〜90 の数字で入力してください。"],
    ["-1", "受ける期間を、1〜90 の数字で入力してください。"],
    ["1.5", "受ける期間を、1〜90 の数字で入力してください。"],
  ] as const)
    assert.equal(await send({ openDays }), expected, openDays);
  for (const [closeHours, expected] of [
    ["0", "保存"],
    ["24", "保存"],
    ["25", "締め切りは、24 以下にしてください。"],
  ] as const)
    assert.equal(await send({ closeHours }), expected, closeHours);
  assert.equal(facilityOf(app)["openDays"], 60);
  assert.equal(facilityOf(app)["closeHours"], 24);
});

test("公開ページのアドレスは、英小文字・数字・ハイフンの 3〜30 文字で、ほかの施設と重ならない", async (t) => {
  const { app, tab } = await signedInStaff(t);
  addTenant(app, "t2", "やま");
  app.db.prepare('UPDATE "facility" SET "slug" = ? WHERE "tenantId" = ?').run("yama", "t2");
  for (const slug of ["", "ab", "-abc", "abc-", "みなと", "a b", "a_b", "a/b", "a".repeat(31), "../abc"]) {
    const page = screen(await tab.post(TOP, { ...GUIDE, slug }));
    assert.equal(page.status, 400, slug);
    assert.match(page.errors["slug"] ?? "", /^英小文字・数字・ハイフンで、3〜30文字にしてください/, slug);
    assert.equal(page.values["slug"], slug, "入力した値は残す");
  }
  const taken = screen(await tab.post(TOP, { ...GUIDE, slug: "yama" }));
  assert.equal(taken.errors["slug"], "このアドレスは、ほかの施設が使っています。別の名前にしてください。");
  assert.equal(taken.values["address"], GUIDE.address, "ほかの欄の入力も残す");
  assert.equal(facilityOf(app)["slug"], null);
  for (const [sent, saved] of [
    ["abc", "abc"],
    ["a".repeat(30), "a".repeat(30)],
    [" Minato-Futsal2 ", "minato-futsal2"],
    ["ａｂｃ", "abc"],
  ] as const) {
    assert.equal((await tab.post(TOP, { ...GUIDE, slug: sent })).status, 302, sent);
    assert.equal(facilityOf(app)["slug"], saved);
  }
});

test("住所と電話番号は必須で、紹介文と行き方は省ける。誤りがあれば、どの欄も保存しない", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const empty = screen(await tab.post(TOP, { ...GUIDE, address: " ", phone: "" }));
  assert.deepEqual(empty.errors, {
    address: "住所を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
  });
  for (const phone of [
    "03-0000-000",
    "03-0000-00000-0",
    "13-0000-0000",
    "03--0000-0000",
    "03-0000-0000-",
    "03(0000)0000",
  ])
    assert.ok(screen(await tab.post(TOP, { ...GUIDE, phone })).errors["phone"], phone);
  for (const [field, max] of [
    ["about", 500],
    ["address", 100],
    ["access", 100],
  ] as const) {
    const page = screen(await tab.post(TOP, { ...GUIDE, [field]: "あ".repeat(max + 1) }));
    assert.match(page.errors[field] ?? "", new RegExp(`は${max}文字以内で入力してください。$`));
  }
  // 文字の向きを変える文字は、画面の見た目と中身を食い違わせる
  assert.match(
    screen(await tab.post(TOP, { ...GUIDE, address: "港\u202e町" })).errors["address"] ?? "",
    /使えない文字/,
  );
  assert.equal(facilityOf(app)["address"], "");

  assert.equal((await tab.post(TOP, { ...GUIDE, about: "", access: "", phone: "０９０ー0000ー0000" })).status, 302);
  const { about, access, phone } = facilityOf(app);
  assert.deepEqual({ about, access, phone }, { about: "", access: "", phone: "090-0000-0000" });
});

test("市区町村は必須で、名前か読みで入れる。都道府県から書いた名前で出し、番号で保存する", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const city = async () => screen(await tab.get(TOP)).values["city"];
  assert.equal(await city(), "");
  assert.equal(screen(await tab.post(TOP, { ...GUIDE, city: " " })).errors["city"], "市区町村を入力してください。");
  for (const sent of ["東京都", "みなと区港町", "港町駅", "14103"]) {
    const page = screen(await tab.post(TOP, { ...GUIDE, city: sent }));
    assert.match(page.errors["city"] ?? "", /^市区町村が見つかりません。/, sent);
    assert.equal(page.values["city"], sent, "入れたものを残す");
  }
  assert.equal(facilityOf(app)["city"], "", "誤りがあれば、保存しない");
  for (const [sent, code, label] of [
    ["江東", "13108", "東京都江東区"],
    ["よこはまし", "14100", "神奈川県横浜市"],
    ["横浜市西区", "14100", "神奈川県横浜市"],
    ["大阪", "27100", "大阪府大阪市"],
    ["東京都府中市", "13206", "東京都府中市"],
  ] as const) {
    assert.equal((await tab.post(TOP, { ...GUIDE, city: sent })).status, 302, sent);
    assert.deepEqual([facilityOf(app)["city"], await city()], [code, label], sent);
  }
  const other = screen(await tab.post(TOP, { ...GUIDE, city: "こうとうく", phone: "" }));
  assert.equal(other.values["city"], "東京都江東区", "ほかの欄の誤りで戻っても、見つけた名前で出す");
  // 市区町村の一覧が変わって、番号が無くなったとき
  app.db.exec(`UPDATE "facility" SET "city" = '22131'`);
  assert.equal(await city(), "");
});

/** 市区町村の選択肢の、番号と名前 */
const cityChoices = (html: string) =>
  [...(html.split('<select id="city"')[1] ?? "").matchAll(/<option value="(\d*)"(?: selected)?>([^<]*)</g)].map(
    ([, code, label]) => `${code} ${label}`.trim(),
  );

test("同じ名前の市区町村が 2 つ以上あれば、都道府県つきの選択肢から選ぶ。選ばずに送れば、名前から入れ直せる", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const asked = await tab.post(TOP, { ...GUIDE, city: "府中市" });
  assert.equal(screen(asked).errors["city"], "「府中市」は 2 つあります。どれかを選んでください。");
  assert.deepEqual(cityChoices(asked.text), ["選んでください", "13206 東京都府中市", "34208 広島県府中市"]);
  assert.equal(screen(await tab.post(TOP, { ...GUIDE, city: "" })).values["city"], "", "文字の欄に戻る");
  const phone = screen(await tab.post(TOP, { ...GUIDE, city: "34208", phone: "" }));
  assert.equal(phone.values["city"], "広島県府中市", "選んだものは、名前で残る");
  assert.equal((await tab.post(TOP, { ...GUIDE, city: "34208" })).location, `${TOP}?done=saved`);
  assert.equal(facilityOf(app)["city"], "34208");
});

test("区の名前だけなら、同じ名前の区がある政令指定都市も選択肢に出し、確かめずに東京都の区とはしない。保存するのは市", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const asked = await tab.post(TOP, { ...GUIDE, city: "港区" });
  assert.equal(screen(asked).errors["city"], "「港区」は 3 つあります。どれかを選んでください。");
  assert.deepEqual(cityChoices(asked.text), [
    "選んでください",
    "13103 東京都港区",
    "23100 愛知県名古屋市港区",
    "27100 大阪府大阪市港区",
  ]);
  const kita = await tab.post(TOP, { ...GUIDE, city: "北区" });
  assert.ok(cityChoices(kita.text).includes("27100 大阪府大阪市北区"));
  assert.equal(facilityOf(app)["city"], "", "選ぶまでは、保存しない");
  for (const [sent, code, label] of [
    ["27100", "27100", "大阪府大阪市"],
    ["東京都港区", "13103", "東京都港区"],
    ["名古屋市港区", "23100", "愛知県名古屋市"],
    ["住之江区", "27100", "大阪府大阪市"],
  ] as const) {
    assert.equal((await tab.post(TOP, { ...GUIDE, city: sent })).location, `${TOP}?done=saved`, sent);
    assert.deepEqual([facilityOf(app)["city"], screen(await tab.get(TOP)).values["city"]], [code, label], sent);
  }
});

test("コートは、足した順に並び、上へ・下へで入れ替わる。端のコートは、それより先へ動かない", async (t) => {
  const { app, tab } = await prepared(t);
  await tab.post(`${TOP}/courts`, { name: "Cコート", note: "" });
  const move = async (name: string, to: "up" | "down") => {
    assert.equal((await tab.post(`${TOP}/courts/${idOf(app, name)}/${to}`)).location, `${TOP}/courts`);
    return names(app);
  };
  assert.deepEqual(names(app), ["Aコート", "Bコート", "Cコート"]);
  assert.deepEqual(await move("Cコート", "up"), ["Aコート", "Cコート", "Bコート"]);
  assert.deepEqual(await move("Aコート", "down"), ["Cコート", "Aコート", "Bコート"]);
  assert.deepEqual(await move("Cコート", "up"), ["Cコート", "Aコート", "Bコート"]);
  assert.deepEqual(await move("Bコート", "down"), ["Cコート", "Aコート", "Bコート"]);
});

test("コートの名前は必須で 20 文字まで、同じ施設の中で重ならない。直すときも同じ", async (t) => {
  const { app, tab } = await prepared(t);
  const before = courtsOf(app);
  const top = `${TOP}/courts`;
  for (const path of [top, `${top}/${idOf(app, "Bコート")}`])
    for (const [sent, field, message] of [
      [{ name: "", note: "" }, "name", "コートの名前を入力してください。"],
      [{ name: "あ".repeat(21), note: "" }, "name", "コートの名前は20文字以内で入力してください。"],
      [{ name: "Dコート", note: "あ".repeat(61) }, "note", "説明は60文字以内で入力してください。"],
      [{ name: " Aコート ", note: "" }, "name", "同じ名前のコートがあります。別の名前にしてください。"],
    ] as const) {
      const page = screen(await tab.post(path, sent));
      assert.equal(page.status, 400);
      assert.deepEqual(page.errors, { [field]: message });
    }
  assert.deepEqual(courtsOf(app), before);
  const id = idOf(app, "Bコート");
  assert.equal((await tab.post(`${top}/${id}`, { name: "Bコート", note: "屋根あり" })).location, `${top}?done=saved`);
  assert.deepEqual(courtsOf(app)[1], { id, name: "Bコート", note: "屋根あり", hidden: 0, parts: null });
  assert.deepEqual(screen(await tab.get(`${top}/${id}`)).values, { name: "Bコート", note: "屋根あり" });
});

test("コートは 30 面まで足せる。それ以上は、欄を出さず、送られても足さない", async (t) => {
  const { app, tab } = await prepared(t);
  for (let i = 3; i <= 30; i++) await tab.post(`${TOP}/courts`, { name: `${i}番`, note: "" });
  assert.equal(names(app).length, 30);
  assert.doesNotMatch((await tab.get(`${TOP}/courts`)).text, /コートを足す/);
  assert.equal((await tab.post(`${TOP}/courts`, { name: "31番", note: "" })).location, `${TOP}/courts?done=failed`);
  assert.equal(names(app).length, 30);
});

test("つなげて貸すコートは、この施設の 1 面のコートを 2 面以上選んで足す", async (t) => {
  const { app, tab } = await prepared(t);
  addTenant(app, "t2", "やま");
  app.db
    .prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)')
    .run("other", "t2", "山コート", 1);
  const [a, b] = [idOf(app, "Aコート"), idOf(app, "Bコート")];
  const join = (joinedName: string, ...parts: string[]) =>
    tab.post(`${TOP}/courts/joined`, {
      joinedName,
      joinedNote: "",
      ...Object.fromEntries(parts.map((id) => [`part-${id}`, "1"])),
    });
  for (const parts of [[], [a], [a, "other"], [a, "none"]]) {
    const page = await join("A＋Bコート", ...parts);
    assert.equal(page.status, 400);
    assert.match(page.text, /使う面を、2 面以上選んでください。/);
    assert.equal(screen(page).values["joinedName"], "A＋Bコート");
    if (parts.length) assert.ok(isChecked(page.text, `part-${a}`), "選んだ面は残す");
  }
  assert.deepEqual(screen(await join("Aコート", a, b)).errors, {
    joinedName: "同じ名前のコートがあります。別の名前にしてください。",
  });
  assert.equal((await join("A＋Bコート", a, b)).location, `${TOP}/courts?done=added`);
  const joined = courtsOf(app).find((court) => court["name"] === "A＋Bコート");
  assert.deepEqual(JSON.parse(String(joined?.["parts"])), [a, b]);
  assert.match((await tab.get(`${TOP}/courts`)).text, /Aコート・Bコート をつなげて使います/);
  // つなげたコートを、さらにつなげることはできない
  assert.equal((await join("全面", a, String(joined?.["id"]))).status, 400);
});

test("キャンセル料は 5 段まで保存でき、空の段は数えない。施設のページには、入れた順によらず、早く始まる段から出す", async (t) => {
  const { app, tab } = await prepared(t);
  const path = `${TOP}/cancel-fees`;
  const row = (kind: string, i: number, unit: string, before: string, percent: string) => ({
    [`${kind}-${i}-unit`]: unit,
    [`${kind}-${i}-before`]: before,
    [`${kind}-${i}-percent`]: percent,
  });
  const five = {
    ...row("court", 0, "day", "3", "５０"),
    ...row("court", 1, "day", "7", "20"),
    ...row("court", 2, "day", "1", "80"),
    ...row("court", 3, "day", "0", "90"),
    ...row("court", 4, "hour", "3", "100"),
  };
  assert.equal(
    (await tab.post(path, { ...five, ...row("event", 0, "day", "", ""), ...row("event", 3, "hour", "24", "100") }))
      .location,
    `${path}?done=saved`,
  );
  await tab.post(`${TOP}/publish`);
  const { text } = await tab.get("/f/umi-futsal/guide");
  assert.deepEqual(
    [...text.matchAll(/<li>([^<]*%)<\/li>/g)].map((m) => m[1]),
    [
      "7日前から 20%",
      "3日前から 50%",
      "前日から 80%",
      "当日から 90%",
      "開始の3時間前から 100%",
      "開始の24時間前から 100%",
    ],
  );
  const reopened = (await tab.get(path)).text;
  const value = (id: string) => new RegExp(`id="${id}"[^>]* value="([^"]*)"`).exec(reopened)?.[1];
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => [
      selected(reopened, `court-${i}-unit`),
      value(`court-${i}-before`),
      value(`court-${i}-percent`),
    ]),
    [
      ["day", "3", "50"],
      ["day", "7", "20"],
      ["day", "1", "80"],
      ["day", "0", "90"],
      ["hour", "3", "100"],
    ],
    "開き直しても、保存した段が出る",
  );

  const saved = facilityOf(app);
  for (const [sent, message] of [
    [row("court", 0, "day", "3", ""), "1 段目の割合を、1〜100 の数字で入力してください。"],
    [row("event", 1, "day", "", "50"), "2 段目の時期を、0〜90 の数字で入力してください。"],
    [row("court", 0, "day", "91", "50"), "1 段目の時期は、90 以下にしてください。"],
    [row("court", 0, "hour", "0", "50"), "1 段目の時期は、1 以上にしてください。"],
    [row("court", 0, "hour", "73", "50"), "1 段目の時期は、72 以下にしてください。"],
    [row("court", 0, "day", "3", "0"), "1 段目の割合は、1 以上にしてください。"],
    [row("court", 0, "day", "3", "101"), "1 段目の割合は、100 以下にしてください。"],
    [
      { ...row("event", 0, "day", "3", "80"), ...row("event", 1, "day", "1", "50") },
      "「前日から」が 50% で、それより前の「3日前から」の 80% より安くなっています。開始に近い段ほど、同じか高い割合にしてください。",
    ],
    [
      { ...row("court", 0, "day", "1", "50"), ...row("court", 1, "day", "1", "50") },
      "「前日から」の段が 2 つあります。1 つにしてください。",
    ],
  ] as const) {
    const page = await tab.post(path, sent);
    assert.equal(page.status, 400, message);
    assert.ok(page.text.includes(`class="field-error" id="`) && page.text.includes(`>${message}</p>`), message);
  }
  assert.deepEqual(facilityOf(app), saved, "誤りがあれば、どちらの段も変えない");
});

test("案内とコートがそろうまで公開できず、公開すると、案内・出しているコート・キャンセル料が出る", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const guest = app.browser();
  const missing = async () =>
    [...(await tab.get(TOP)).text.matchAll(/<li><a href="[^"]*">([^<]*)<\/a><\/li>/g)].map((m) => m[1]);
  const publish = async () => (await tab.post(`${TOP}/publish`)).location;
  assert.deepEqual(await missing(), ["施設の案内（アドレス・市区町村・住所・電話番号）", "コート（1 面から）"]);
  assert.equal(await publish(), `${TOP}?done=failed`);
  await tab.post(TOP, GUIDE);
  assert.deepEqual(await missing(), ["コート（1 面から）"]);
  assert.equal(await publish(), `${TOP}?done=failed`);
  await tab.post(`${TOP}/courts`, { name: "Aコート", note: "" });
  await tab.post(`${TOP}/courts/${idOf(app, "Aコート")}/hide`);
  assert.deepEqual(await missing(), ["コート（1 面から）"], "隠したコートしか無い");
  assert.equal(await publish(), `${TOP}?done=failed`);
  await tab.post(`${TOP}/courts/${idOf(app, "Aコート")}/show`);
  await tab.post(`${TOP}/courts`, { name: "Bコート", note: "屋根あり" });
  await tab.post(`${TOP}/courts`, { name: "使わないコート", note: "" });
  await tab.post(`${TOP}/courts/${idOf(app, "使わないコート")}/hide`);
  assert.deepEqual(await missing(), []);
  const slot = new URLSearchParams({ court: idOf(app, "Aコート"), date: "2026-12-25", start: "1140" });
  const statuses = () =>
    Promise.all(["", "/guide", `?${slot}`].map(async (path) => (await guest.get(`/f/umi-futsal${path}`)).status));
  assert.deepEqual(await statuses(), [404, 404, 404], "公開する前は開けない");
  assert.equal(await publish(), `${TOP}?done=published`);
  assert.deepEqual(await statuses(), [200, 200, 200]);
  const before = "2026-12-01T00:00:00.000Z";
  app.db.prepare('UPDATE "facility" SET "publishedAt" = ?').run(before);
  assert.equal(await publish(), `${TOP}?done=published`, "もう公開していても、できなかったとは知らせない");
  assert.equal(facilityOf(app)["publishedAt"], before, "公開した時刻は変えない");

  const page = await guest.get("/f/umi-futsal/guide");
  assert.equal(screen(page).heading, "うみ");
  for (const text of [GUIDE.about, GUIDE.address, GUIDE.access, "Aコート", "Bコート", "屋根あり", "かかりません。"])
    assert.ok(page.text.includes(text), text);
  assert.match(page.text, /<a href="tel:0300000000">03-0000-0000<\/a>/);
  assert.doesNotMatch(page.text, /使わないコート/);

  app.db.prepare('UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = ?').run(new Date().toISOString(), "t1");
  assert.deepEqual(await statuses(), [404, 404, 404], "停止中の施設は開けない");
  app.db.prepare('UPDATE "tenant" SET "disabledAt" = NULL WHERE "id" = ?').run("t1");
  assert.equal((await tab.post(`${TOP}/unpublish`)).location, `${TOP}?done=unpublished`);
  assert.deepEqual(await statuses(), [404, 404, 404], "公開をやめると開けない");
});

test("公開しているあいだは、出している最後のコートを隠せない。公開をやめれば隠せる", async (t) => {
  const { app, tab } = await prepared(t);
  const operate = async (name: string, operation: string) =>
    (await tab.post(`${TOP}/courts/${idOf(app, name)}/${operation}`)).location;
  const hidden = () => courtsOf(app).map((court) => court["hidden"]);
  await tab.post(`${TOP}/publish`);
  assert.equal(await operate("Aコート", "hide"), `${TOP}/courts?done=hidden`);
  const refused = await operate("Bコート", "hide");
  assert.deepEqual(screen(await tab.get(refused ?? "")).notices, [
    "error: 公開しているあいだは、最後のコートを隠せません。先に、公開をやめてください。",
  ]);
  assert.deepEqual(hidden(), [1, 0]);
  await tab.post(`${TOP}/unpublish`);
  assert.equal(await operate("Bコート", "hide"), `${TOP}/courts?done=hidden`);
  assert.deepEqual(hidden(), [1, 1]);
  assert.equal(await operate("Bコート", "show"), `${TOP}/courts?done=shown`);
  assert.deepEqual(hidden(), [1, 0]);
});

test("操作のあとに、結果の知らせが出る。公開していれば、そのアドレスも出る", async (t) => {
  const { app, tab } = await signedInStaff(t);
  /** 操作を送って移った先の、いま見ているタブと知らせ */
  const after = async (path: string, sent: Record<string, string> = {}) => {
    const { location } = await tab.post(TOP + path, sent);
    const page = await tab.get(location ?? assert.fail(`${path} が移らない`));
    const current = [...page.text.matchAll(/aria-current="page">([^<]*)</g)].map((m) => m[1]);
    return [...current, ...screen(page).notices];
  };
  const [top, courts] = [
    ["その他", "施設の案内"],
    ["その他", "コートと料金"],
  ];
  assert.deepEqual(await after("/publish"), [
    ...top,
    "error: 操作できませんでした。今の状態を確かめて、もう一度お試しください。",
  ]);
  assert.deepEqual(await after("", GUIDE), [...top, "info: 保存しました。"]);
  assert.deepEqual(await after("/courts", { name: "Aコート", note: "" }), [...courts, "info: コートを足しました。"]);
  const court = `/courts/${idOf(app, "Aコート")}`;
  assert.deepEqual(await after(`${court}/hide`), [...courts, "info: コートを隠しました。お客さんの画面には出ません。"]);
  assert.deepEqual(await after(`${court}/show`), [...courts, "info: コートをまた出しました。"]);
  const address = `<a href="${app.bindings.config.baseUrl}/f/umi-futsal">`;
  assert.ok(!(await tab.get(TOP)).text.includes(address));
  assert.deepEqual(await after("/publish"), [...top, "info: 公開しました。下のアドレスで、お客さんが見られます。"]);
  assert.ok((await tab.get(TOP)).text.includes(address));
  assert.deepEqual(await after("/unpublish"), [...top, "info: 公開をやめました。"]);
  // 入力の誤りを出すときは、前の知らせを出さない。知らない値でも出さない
  assert.deepEqual(screen(await tab.post(`${TOP}?done=saved`, { ...GUIDE, slug: "" })).notices, []);
  assert.deepEqual(screen(await tab.get(`${TOP}?done=unknown`)).notices, []);
});

/** 設定のルートを、施設 t1 の実際のパスにする。ルートを足すと、ここにも自動で入る */
const paths = [...settings.routes, ...rates.routes, ...poster.routes, ...staffing.routes, ...tenantLog.routes].map(
  ({ method, path }) => ({
    method,
    path: path
      .replace(":id", "t1")
      .replace(":courtId", "c1")
      .replace(":rateId", "r1")
      .replace(":invitationId", "i1")
      .replace(":memberId", "s2-t1")
      .replace(/:operation\{(\w+).*\}/, "$1"),
  }),
);
const visit = (tab: Tab, { method, path }: { method: string; path: string }) =>
  method === "GET" ? tab.get(path) : tab.post(path, { ...GUIDE, ...RULES, slug: "changed", name: "変更" });
/** 誤りを出した画面を開き直すと、元の画面に移るもの（test/reopen-screens.test.ts） */
const MOVES = ["/staff/t/t1/settings/courts/joined", "/staff/t/t1/settings/staff/invite"];

test("担当者は、設定のどの画面も開けず、保存もできない。管理者は使える", async (t) => {
  assert.ok(paths.length >= 25, "ルートを読めている");
  for (const [role, expected] of [
    ["member", 403],
    ["admin", 200],
  ] as const) {
    const { app, tab } = await signedInStaff(t, role);
    addStaff(app, "s2", "member@example.jp", "t1", "member");
    app.db
      .prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)')
      .run("c1", "t1", "Aコート", 1);
    app.db
      .prepare(
        'INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run("r1", "t1", "c1", "[1]", 600, 720, "{}");
    const state = () => [
      facilityOf(app),
      courtsOf(app),
      rows(app, "courtRate", "id"),
      rows(app, "tenantMember", "userId", "role", "renewedAt"),
    ];
    const before = state();
    for (const route of paths) {
      const res = await visit(tab, route);
      if (role === "member") {
        assert.equal(res.status, expected, `${route.method} ${route.path}`);
        assert.match(res.text, /代表者と管理者だけが使えます/);
      } else if (route.method === "GET")
        assert.equal(res.status, MOVES.includes(route.path) ? 302 : expected, route.path);
      else assert.notEqual(res.status, 403, route.path);
    }
    if (role === "member") assert.deepEqual(state(), before, "何も変わらない");
    const menu = (await tab.get("/staff/t/t1/more")).text;
    assert.equal(/>設定<\/a>/.test(menu), role === "admin", "使えない人のメニューには出さない");
  }
});

test("ほかの施設のスタッフとログインしていない人は、設定のどの画面も開けず、保存もできない", async (t) => {
  const { app } = await prepared(t);
  addTenant(app, "t2", "やま");
  addStaff(app, "s2", "other@example.jp", "t2", "owner");
  const other = await staffTab(app, "other@example.jp");
  const before = [facilityOf(app), courtsOf(app)];
  for (const route of paths) {
    const label = `${route.method} ${route.path}`;
    assert.equal((await visit(other, route)).status, 404, label);
    const { location } = await visit(app.browser(), route);
    assert.match(location ?? "", /^\/staff\/login\?next=\/staff\/t\/t1(\/settings\/staff)?$/, label);
  }
  // 自分の施設の URL に、ほかの施設のコートの ID を入れても、そのコートには届かない
  const court = idOf(app, "Aコート");
  for (const [method, path] of [
    ["GET", `/staff/t/t2/settings/courts/${court}`],
    ["POST", `/staff/t/t2/settings/courts/${court}`],
    ["POST", `/staff/t/t2/settings/courts/${court}/hide`],
    ["POST", `/staff/t/t2/settings/courts/${court}/down`],
    ["GET", `/staff/t/t2/settings/courts/${court}/rates`],
    ["POST", `/staff/t/t2/settings/courts/${court}/rates`],
    ["POST", `/staff/t/t2/settings/courts/${court}/rates/copy`],
  ] as const)
    assert.equal((await visit(other, { method, path })).status, 404, path);
  assert.deepEqual([facilityOf(app), courtsOf(app)], before);
});

test("施設を作ると設定の行も 1 つでき、施設を消すと、設定・コート・料金も消える", (t) => {
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  assert.deepEqual(rows(app, "facility", "tenantId", "slug", "publishedAt"), [["t1", null, null]]);
  app.db
    .prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)')
    .run("c1", "t1", "Aコート", 1);
  app.db
    .prepare(
      'INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run("r1", "t1", "c1", "[1]", 600, 720, "{}");
  app.db.prepare('DELETE FROM "tenant" WHERE "id" = ?').run("t1");
  assert.deepEqual(
    ["facility", "court", "courtRate"].map((name) => rows(app, name, "tenantId")),
    [[], [], []],
  );
});

test("審査用の施設は、審査用の人にだけ見える。ほかの人には、どのページも、無い施設と同じ 404（docs/rules.md「ストアの審査用のログイン」）", async (t) => {
  skipWaits(t);
  const app = umi(t, NOW, REVIEW_ON);
  forReview(app);
  const eventId = await add(app);
  const { reviewer, other } = await visitors(app, true);
  const id = (await book(reviewer)).split("/").at(-1) ?? "";
  // 施設のページのすべて（ルートを足すと、ここにも自動で入る）
  const values: Record<string, string> = { slug: "umi", eventId, id, key: checkinKey(app) };
  const pages = (await codeRoutes())
    .filter(({ path }) => path.startsWith("/f/:slug"))
    .map(({ method, path }) => ({ method, path: path.replaceAll(/:(\w+)/g, (_, name: string) => values[name] ?? "") }));
  assert.ok(pages.length >= 13, "ルートを読めている");
  const guest = app.browser();
  for (const tab of [other, guest]) {
    const missing = await tab.get("/f/none");
    for (const { method, path } of pages) {
      const { status, text } = method === "GET" ? await tab.get(path) : await tab.post(path);
      assert.deepEqual([status, text], [404, missing.text], `${method} ${path}`);
    }
  }
  for (const { path } of pages.filter(({ method }) => method === "GET"))
    assert.notEqual((await reviewer.get(path === "/f/umi/book" ? BOOK : path)).status, 404, path);

  // ログアウトすると、審査用のコードで確かめ直すまで見えない
  await reviewer.post("/logout");
  assert.equal((await reviewer.get("/f/umi")).status, 404);
  assert.equal((await reviewer.get(BOOK)).status, 404);
  t.mock.timers.setTime(NOW.getTime() + 60_000);
  assert.equal((await signInAsReviewer(reviewer)).location, "/mypage");
  assert.equal((await reviewer.get("/f/umi")).status, 200);
});
