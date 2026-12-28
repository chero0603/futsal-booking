// 外部スタッフ（施設の外の人）の画面。開けるのは「今日」・台帳・イベントを見る画面だけで、お客さんの名前と連絡先は、どこにも出ない。
// 役割の決まりは test/tenant.test.ts、決まりは docs/rules.md「施設とスタッフ」。横にはみ出さないことは e2e/17-layout.mjs
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { codeText } from "../src/domain/booking.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { waitStore } from "../src/infra/db/waits.ts";
import type { App } from "./app.ts";
import { fill, log, noMail } from "./booking.ts";
import { create, EVENTS, make, seen } from "./events.ts";
import { addStaff, OWNER, press, rows, screen, sentBy, signedInStaff, staffTab, type Tab, sendOwn } from "./flows.ts";
import {
  addCourts,
  book,
  calledOffOn,
  canceledOn,
  cells,
  FORM,
  FRIDAY,
  h,
  names,
  NOW,
  opened,
  panelOf,
  plain,
  send,
  TOP,
} from "./ledger.ts";
import { ask, SENT } from "./messages.ts";
import { codeRoutes } from "./routes.ts";

const EXTERNAL = "gaibu@example.jp";
const REFUSED =
  "外部スタッフが使えるのは、「今日」・台帳・イベントを見る画面だけです。必要なときは、代表者か管理者に頼んでください。";
const MENU = ["今日", "台帳", "イベント", "その他"];

/** 外部スタッフが開ける画面 */
const OPEN = [
  "GET /staff/t/:id",
  "GET /staff/t/:id/schedule",
  "GET /staff/t/:id/events",
  "GET /staff/t/:id/events/:eventId",
  "GET /staff/t/:id/more",
  "GET /staff/t/:id/help",
];
/** 外部スタッフが開けない画面と、できない操作。ルートを足したら、OPEN とこの一覧のどちらかに書き足す（書くまで落ちる） */
const CLOSED = [
  "GET /staff/t/:id/log",
  "GET /staff/t/:id/bookings/:bookingId",
  "GET /staff/t/:id/bookings/:bookingId/cancel",
  "GET /staff/t/:id/bookings/:bookingId/copy",
  "GET /staff/t/:id/bookings/:bookingId/edit",
  "POST /staff/t/:id/bookings/:bookingId/cancel",
  "POST /staff/t/:id/bookings/:bookingId/edit",
  "POST /staff/t/:id/bookings/:bookingId/team-name",
  "POST /staff/t/:id/bookings/:bookingId/visit",
  "GET /staff/t/:id/closures/:useId",
  "GET /staff/t/:id/closures/:useId/copy",
  "GET /staff/t/:id/closures/:useId/edit",
  "GET /staff/t/:id/closures/:useId/remove",
  "POST /staff/t/:id/closures/:useId/edit",
  "POST /staff/t/:id/closures/:useId/remove",
  "GET /staff/t/:id/customers",
  "GET /staff/t/:id/customers/:customerId",
  "GET /staff/t/:id/customers/:customerId/edit",
  "GET /staff/t/:id/customers/:customerId/merge/:otherId",
  "GET /staff/t/:id/customers/:customerId/note",
  "GET /staff/t/:id/customers/csv/:only",
  "GET /staff/t/:id/customers/new",
  "POST /staff/t/:id/customers",
  "POST /staff/t/:id/customers/:customerId/edit",
  "POST /staff/t/:id/customers/:customerId/merge/:otherId",
  "POST /staff/t/:id/customers/:customerId/note",
  "POST /staff/t/:id/customers/csv/:only",
  "POST /staff/t/:id/customers/new",
  "GET /staff/t/:id/events/:eventId/cancel",
  "GET /staff/t/:id/events/:eventId/copy",
  "GET /staff/t/:id/events/:eventId/edit",
  "GET /staff/t/:id/events/:eventId/entries/:entryId/cancel",
  "GET /staff/t/:id/events/:eventId/entries/new",
  "GET /staff/t/:id/events/:eventId/message",
  "GET /staff/t/:id/events/ended",
  "GET /staff/t/:id/events/new",
  "GET /staff/t/:id/events/recent",
  "GET /staff/t/:id/events/week",
  "GET /staff/t/:id/events/week/:runId",
  "POST /staff/t/:id/events/:eventId/cancel",
  "POST /staff/t/:id/events/:eventId/edit",
  "POST /staff/t/:id/events/:eventId/entries/:entryId/cancel",
  "POST /staff/t/:id/events/:eventId/entries/:entryId/visit",
  "POST /staff/t/:id/events/:eventId/entries/new",
  "POST /staff/t/:id/events/:eventId/message",
  "POST /staff/t/:id/events/new",
  "POST /staff/t/:id/events/week",
  "POST /staff/t/:id/events/week/:runId",
  "GET /staff/t/:id/import/bookings",
  "GET /staff/t/:id/import/closures",
  "GET /staff/t/:id/import/confirmed",
  "GET /staff/t/:id/import/customers",
  "GET /staff/t/:id/import/events",
  "GET /staff/t/:id/import/runs/:runId",
  "POST /staff/t/:id/import/bookings",
  "POST /staff/t/:id/import/closures",
  "POST /staff/t/:id/import/customers",
  "POST /staff/t/:id/import/events",
  "POST /staff/t/:id/import/runs/:runId",
  "GET /staff/t/:id/schedule/new",
  "POST /staff/t/:id/schedule/new",
  "GET /staff/t/:id/settings",
  "GET /staff/t/:id/settings/booking",
  "GET /staff/t/:id/settings/cancel-fees",
  "GET /staff/t/:id/settings/checkin",
  "GET /staff/t/:id/settings/checkin/renew",
  "GET /staff/t/:id/settings/courts",
  "GET /staff/t/:id/settings/courts/:courtId",
  "GET /staff/t/:id/settings/courts/:courtId/rates",
  "GET /staff/t/:id/settings/courts/joined",
  "GET /staff/t/:id/settings/kinds",
  "GET /staff/t/:id/settings/staff",
  "GET /staff/t/:id/settings/staff/invite",
  "GET /staff/t/:id/settings/staff/members/:memberId",
  "POST /staff/t/:id/settings",
  "POST /staff/t/:id/settings/booking",
  "POST /staff/t/:id/settings/cancel-fees",
  "POST /staff/t/:id/settings/checkin/renew",
  "POST /staff/t/:id/settings/courts",
  "POST /staff/t/:id/settings/courts/:courtId",
  "POST /staff/t/:id/settings/courts/:courtId/:operation{up|down|hide|show}",
  "POST /staff/t/:id/settings/courts/:courtId/rates",
  "POST /staff/t/:id/settings/courts/:courtId/rates/:rateId/delete",
  "POST /staff/t/:id/settings/courts/:courtId/rates/copy",
  "POST /staff/t/:id/settings/courts/joined",
  "POST /staff/t/:id/settings/kinds",
  "POST /staff/t/:id/settings/publish",
  "POST /staff/t/:id/settings/staff/invitations/:invitationId/cancel",
  "POST /staff/t/:id/settings/staff/invite",
  "POST /staff/t/:id/settings/staff/members/:memberId/:operation{role|remove}",
  "POST /staff/t/:id/settings/staff/members/:memberId/renew",
  "POST /staff/t/:id/settings/unpublish",
  "POST /staff/t/:id/setup",
  "GET /staff/t/:id/stats",
  "GET /staff/t/:id/stats/mail",
  "POST /staff/t/:id/stats/mail",
  "GET /staff/t/:id/stats/:kind{courts|events|cancels|away}/:from/:to",
  "POST /staff/t/:id/stats/:kind{courts|events|cancels|away}/:from/:to",
];

/** 外部スタッフの画面の HTML に、1 つも出てはいけないもの（名前・電話番号・メールアドレス・表に出さないチーム名・自由に書いた文・お客さんのメモと注意） */
const SECRETS =
  "山田 太郎 鈴木 花子 佐藤 次郎 高橋 三郎 田中 四葉 09000000001 09000000002 09000000003 09000000004 09000000005 taro-guest hanako-guest jiro-guest saburo-guest yotsuba-guest ないしょFC ビブス 工事 角を好む 大声の苦情".split(
    " ",
  );
const assertHidden = (html: string, label: string) => {
  for (const secret of SECRETS) assert.ok(!html.includes(secret), `${label} に「${secret}」が出る`);
};
const TARO = { email: "taro-guest@example.jp", memo: "ビブスを貸す" };
const HANAKO = {
  phone: "09000000002",
  known: "09000000002",
  name: "鈴木 花子",
  email: "hanako-guest@example.jp",
  memo: "ビブスを貸す",
};
const JIRO = { phone: "09000000003", known: "09000000003", name: "佐藤 次郎", email: "jiro-guest@example.jp" };
/** イベントに申し込んだ人と、キャンセル待ちの人 */
const SABURO = { phone: "09000000004", name: "高橋 三郎", email: "saburo-guest@example.jp", userId: null };
const YOTSUBA = { phone: "09000000005", name: "田中 四葉", email: "yotsuba-guest@example.jp", userId: null };
const hour = (start: number) => ({ start: String(h(start)), end: String(h(start + 1)), price: "8000", quoted: "8000" });

/** 金曜の A コートに、チーム名を出す予約・出さない予約・チーム名の無い予約が、B コートに 2 人が申し込んだイベントと休業が、1 つずつある施設 */
async function filled(t: TestContext) {
  const { app, tab } = await opened(t, "owner");
  addStaff(app, "s2", EXTERNAL, "t1", "external");
  const shown = await book(tab, { ...TARO, ...hour(10), teamName: "みなとFC" });
  const hidden = await book(tab, { ...HANAKO, ...hour(12), teamName: "ないしょFC" });
  await tab.post(`${hidden}/team-name`, { show: "" });
  const plainOne = await book(tab, { ...JIRO, ...hour(14) });
  const event = await make(tab);
  const entry = {
    event: await seen(app, lastPart(event)),
    customer: SABURO,
    counts: { general: 2 },
    price: 3000,
    fees: [],
  };
  assert.ok(await entryStore(app.bindings.DB).add("t1", entry, log(), noMail));
  const { location } = await send(tab, { do: "close", court: "B", ...hour(10), note: "鈴木さんの工事" });
  const closure = /^(\/staff\/t\/t1\/closures\/[^?#]*)\?done=closed/.exec(location ?? "")?.[1] ?? assert.fail("休業");
  app.db.exec(`UPDATE "customer" SET "note" = '角を好む', "caution" = '大声の苦情'; DELETE FROM "throttle"`);
  return { app, tab, external: await staffTab(app, EXTERNAL), paths: { shown, hidden, plainOne, event, closure } };
}
type Filled = Awaited<ReturnType<typeof filled>>;
const lastPart = (path: string) => path.split("/").at(-1) ?? "";
const friday = (query = "") => `${TOP}/schedule?date=${FRIDAY}${query}`;

test("施設の画面のすべてのルートに、外部スタッフが開けるかどうかを決めてある", async () => {
  const routes = (await codeRoutes())
    .map(({ method, path }) => `${method} ${path}`)
    .filter((route) => / \/staff\/t\//.test(route));
  assert.deepEqual([...new Set(routes)].sort(), [...OPEN, ...CLOSED].sort());
});

/** ルートを、施設 t1 に実際にあるもののパスにする */
function pathOf(app: App, { paths }: Pick<Filled, "paths">, route: string) {
  const ids: Record<string, string> = {
    id: "t1",
    bookingId: lastPart(paths.shown),
    useId: lastPart(paths.closure),
    eventId: lastPart(paths.event),
    entryId: String(rows(app, "eventEntry", "id")[0]?.[0]),
    customerId: String(rows(app, "customer", "id")[0]?.[0]),
    otherId: String(rows(app, "customer", "id")[1]?.[0]),
    courtId: "A",
    rateId: String(rows(app, "courtRate", "id")[0]?.[0]),
    memberId: "s3-t1",
    runId: crypto.randomUUID(),
    only: "all",
    from: addDays(FRIDAY, -14),
    to: addDays(FRIDAY, -8),
    invitationId: String(rows(app, "tenantInvitation", "id")[0]?.[0]),
  };
  const [method = "", pattern = ""] = route.split(" ");
  const path = pattern
    .replace(/:\w+\{(\w+)[^}]*\}/, "$1")
    .replaceAll(/:(\w+)/g, (_, name: string) => ids[name] ?? assert.fail(`${name} を決めていない`));
  return { method, path };
}
/** 外部スタッフが触れてはいけない表の、すべての行 */
const everything = ({ db }: App) =>
  "booking courtUse customer event eventEntry eventWait importRun facility court courtRate tenant tenantMember tenantInvitation auditLog mailOutbox weeklyMail eventMessage"
    .split(" ")
    .map((name) => db.prepare(`SELECT * FROM "${name}"`).all());

test("外部スタッフは、見る画面のほかは、どのルートを開いても、送っても 403 で、何も変わらない", async (t) => {
  const made = await filled(t);
  const { app, tab } = made;
  addStaff(app, "s3", "member@example.jp", "t1", "member");
  await tab.post(`${TOP}/settings/staff/invite`, { email: "new@example.jp", role: "member" });
  // 受け付けられる時刻にする（操作できないのが、時刻のせいにならないように）
  t.mock.timers.setTime(timeOf(FRIDAY, h(11)).getTime());
  // スタッフを変える操作は、ログインから 10 分以内でないと、だれでもログインへ移るので、ログインし直す
  app.db.exec('DELETE FROM "throttle"');
  const external = await staffTab(app, EXTERNAL);
  /** 担当者以上の画面にあるボタンの値（外部スタッフが操作できないのが、値のせいにならないように） */
  const pressed = async (path: string, name: string) =>
    names((await tab.get(path)).text, new RegExp(` name="${name}" value="([^"]*)"`, "g"))[0] ?? assert.fail(path);
  const { path: canceling } = pathOf(app, made, "GET /staff/t/:id/events/:eventId/entries/:entryId/cancel");
  const values = {
    booking: { visit: await pressed(TOP, "visit"), fee: await pressed(made.paths.shown, "fee") },
    entry: { visit: await pressed(made.paths.event, "visit"), fee: await pressed(canceling, "fee") },
    remove: await pressed(made.paths.closure, "remove"),
  };
  const before = everything(app);
  const form = {
    ...FORM,
    ...hour(20),
    remove: values.remove,
    show: "1",
    role: "owner",
    q: "山田",
    email: "x@example.jp",
    note: "x",
    caution: "x",
    receive: "1",
    unused: "events",
    // 自分の設定の画面（stats/mail）が、開いた人を確かめるため
    member: "s2",
  };
  for (const route of CLOSED) {
    const { method, path } = pathOf(app, made, route);
    const sent = { ...form, ...(route.includes("/entries/") ? values.entry : values.booking) };
    const res = method === "GET" ? await external.get(path) : await external.post(path, sent);
    assert.equal(res.status, 403, route);
    assert.equal(screen(res).heading, "この画面は使えません", route);
    assert.ok(plain(res.text).includes(REFUSED), route);
    assert.match(res.text, /<a [^>]*href="\/staff\/t\/t1">施設の画面に戻る<\/a>/, route);
    assertHidden(res.text, route);
  }
  assert.deepEqual(everything(app), before);
  for (const route of OPEN) {
    const { path } = pathOf(app, made, route);
    const res = await external.get(path);
    assert.equal(res.status, 200, route);
    assertHidden(res.text, route);
    const menu = /<nav class="menu"[^>]*>(.*?)<\/nav>/s.exec(res.text)?.[1] ?? assert.fail("メニューが無い");
    assert.deepEqual(names(menu, /<a [^>]*>([^<]*)</g), MENU, route);
    // 使えない画面へのリンクを出さない
    for (const link of new Set(names(res.text, /href="(\/staff\/t\/[^"?#]*)/g)))
      assert.equal((await external.get(link)).status, 200, `${route} の ${link}`);
  }
});

/** 「今日」の行 */
const visits = (html: string) =>
  names(/<ol class="entries visits">(.*?)<\/ol>/s.exec(html)?.[1] ?? "", /<li[^>]*>(.*?)<\/li>/gs).map(plain);
/** 見るだけの画面に、押して変えるものが無いこと。ログアウトなどは、アカウントの画面にある */
const assertReadOnly = (html: string, label: string) =>
  assert.doesNotMatch(
    html,
    /<form|<button|<input|#roster|\/(bookings|closures|customers|entries|settings|edit|copy|cancel|message|new)\b/,
    label,
  );

/** 「今日」のイベントの行 */
const EVENT = "19:00〜21:00 Bコート エンジョイ個サル 2 / 15人 あと 6 人で開催";

test("「今日」の予約には、時刻・コート・表に出しているチーム名・受付の状態だけが出て、ボタンもリンクも無い。イベントは、名簿を開けない", async (t) => {
  const { app, tab, external, paths } = await filled(t);
  const today = async (query = "") => (await external.get(`${TOP}${query}`)).text;
  assert.deepEqual(visits(await today(`?date=${FRIDAY}`)), [
    "10:00〜11:00 Aコート みなとFC",
    "12:00〜13:00 Aコート 予約済み",
    "14:00〜15:00 Aコート 予約済み",
    EVENT,
  ]);
  t.mock.timers.setTime(timeOf(FRIDAY, h(15)).getTime());
  await press(tab, TOP, "受付", paths.shown);
  await press(tab, TOP, "来なかった", paths.hidden);
  app.db
    .prepare(`UPDATE "booking" SET "status" = 'arrived', "arrivedBy" = 'customer' WHERE "id" = ?`)
    .run(lastPart(paths.plainOne));
  const text = await today();
  assert.deepEqual(visits(text), [
    "10:00〜11:00 Aコート みなとFC 受付済み",
    "12:00〜13:00 Aコート 予約済み 来なかった",
    "14:00〜15:00 Aコート 予約済み 受付済み（QR）",
    EVENT,
  ]);
  for (const html of [text, await today(`?date=${FRIDAY}`), await today("?date=2026-12-26")]) {
    assertHidden(html, "今日");
    assertReadOnly(html, "今日");
    // やることと、イベントの申し込みと受付の数は、施設の中の人にだけ出る
    assert.doesNotMatch(html, /やること|今はありません|来た人の受付|申し込み \d+ 件/);
  }
  // 予約の番号・受付番号・料金も、渡さない
  for (const [id, code] of [...rows(app, "booking", "id", "code"), ...rows(app, "eventEntry", "id", "code")])
    for (const value of [String(id), String(code), codeText(String(code))])
      assert.ok(!text.includes(value), `「今日」に ${value} が出る`);
  assert.doesNotMatch(text, /受付番号|\d円|キャンセル料/);
  assert.match(text, /<p class="count">予約 3 件（受付済み 2 件）・イベント 1 件<\/p>/);
  // 同じ日を、施設の中の人が見ると、これまでどおり名前とボタンが出る
  const inside = (await tab.get(TOP)).text;
  assert.match(inside, /やること 1 件/);
  assert.equal(visits(inside).at(-1), `${EVENT} 名簿 来た人の受付が、まだ 1 件`);
  assert.match(
    visits(inside)[0] ?? "",
    /^10:00〜11:00 Aコート 山田 太郎 みなとFC 注意：大声の苦情 8,000円 受付番号 \d{4} \d{4} 受付済み 戻す$/,
  );
});

test("台帳には、お客さんの表と同じものだけが出る。空きも予約も押せず、つかむためのスクリプトも読み込まない", async (t) => {
  const { external, tab, paths } = await filled(t);
  for (const query of ["", "&view=day"]) {
    const { text } = await external.get(friday(query));
    const [a, b] = [cells(text, 0), cells(text, 1)];
    const uses = (line: string[]) => line.filter((cell) => !cell.endsWith("空き"));
    assert.deepEqual(uses(a), [
      "10時から11時まで、 みなとFC",
      "12時から13時まで、 予約済み",
      "14時から15時まで、 予約済み",
    ]);
    assert.deepEqual(uses(b), ["10時から11時まで、 休業", "19時から21時まで、 エンジョイ個サル 2 / 15人"]);
    assert.ok(a.includes("11時から、空き"), "空きは、読み上げでも分かる");
    assertHidden(text, `台帳${query}`);
    assertReadOnly(text, `台帳${query}`);
    const table = text.split('<div class="board-body">')[1] ?? assert.fail("表が無い");
    assert.deepEqual(names(table, /<a [^>]*href="([^"]*)"/g), [paths.event], "押せるのは、イベントだけ");
    assert.doesNotMatch(
      text,
      /\/(ledger|ledger-drag|form|field-rules)\.js|by-mouse|<li [^>]*data-(start|court|copy-only)|aria-label="[^"]*空き/,
    );
    assert.match(text, /<div data-fresh>\s*<nav class="week"/, "開いたままの表は、新しくなる");
    assert.match(text, /\/assets\/schedule\.js/);
    assert.match(text, /<h1>台帳<\/h1>\s*<p>見るだけの台帳です。/);
    assert.doesNotMatch(text, /<aside/, "選んだものの欄も無い");
  }
  const inside = (await tab.get(friday())).text;
  assert.match(inside, /\/assets\/ledger\.js/);
  assert.match(inside, /\/assets\/ledger-drag\.js/);
  assert.ok(cells(inside, 0).includes("10時から11時まで、 山田 太郎 みなとFC"));
  assert.match(inside, /aria-label="[^"]* 11時から、空き"[^>]*><\/a>/, "押せる空きは、名前だけで読み上げる");
  assert.match(plain(panelOf(inside)), /^使い方 空いている所を押すと/);
});

test("台帳の URL にお客さんの ID を付けても、外部スタッフには名前が出ない。その人の行も読まない", async (t) => {
  const { app, tab, external } = await filled(t);
  const id = String(rows(app, "customer", "id")[0]?.[0]);
  /** 外部スタッフが url を開いた画面と、流れた文 */
  const reads = async (url: string) => {
    const sent: string[] = [];
    app.hook.before = (sql, batch) => void sent.push(...(batch ?? [sql]));
    const { text } = await external.get(url);
    app.hook.before = () => {};
    return { text, sent };
  };
  for (const query of ["", "&view=day"]) {
    const url = friday(`${query}&customer=${id}`);
    const { text, sent } = await reads(url);
    assert.deepEqual(sent, (await reads(friday(query))).sent, "付けないときと、読むものが同じ");
    assertHidden(text, url);
    assertReadOnly(text.replaceAll(`customer=${id}`, ""), url);
    assert.doesNotMatch(text, /予約を入れます|お客さんの画面/);
    assert.match((await tab.get(url)).text, /山田 太郎 様の予約を入れます。/, "施設の中の人には出る");
  }
});

test("台帳の取り消した予約は、外部スタッフには、時刻とコートだけが出る。名前・チーム名・キャンセル料・予約の ID は出ず、押せない", async (t) => {
  const { external, tab, paths } = await filled(t);
  assert.equal(canceledOn((await external.get(friday())).text), null);
  await press(tab, paths.shown, "お客さんの連絡で、規定どおり取り消す");
  await press(tab, paths.hidden, "お客さんの連絡で、規定どおり取り消す");
  for (const query of ["", "&view=day"]) {
    const { text } = await external.get(friday(query));
    assert.deepEqual(canceledOn(text), ["10:00〜11:00 Aコート", "12:00〜13:00 Aコート"]);
    assertHidden(text, `台帳${query}`);
    assertReadOnly(text, `台帳${query}`);
    assert.doesNotMatch(text, /みなとFC|キャンセル料|\d円/);
    for (const path of [paths.shown, paths.hidden]) assert.ok(!text.includes(lastPart(path)), "予約の ID");
  }
  assert.deepEqual(canceledOn((await tab.get(friday())).text), [
    "10:00〜11:00 Aコート 山田 太郎 キャンセル料 4,000円",
    "12:00〜13:00 Aコート 鈴木 花子 キャンセル料 4,000円",
  ]);
});

test("台帳の中止したイベントは、外部スタッフには、取り消した予約と同じく、時刻とコートだけが出る。名前・イベントの ID は出ず、押せない", async (t) => {
  const { external, tab, paths } = await filled(t);
  assert.equal(calledOffOn((await external.get(friday())).text), null);
  await press(tab, `${paths.event}/cancel`, "中止する");
  for (const query of ["", "&view=day"]) {
    const { text } = await external.get(friday(query));
    assert.deepEqual(calledOffOn(text), ["19:00〜21:00 Bコート"]);
    assertHidden(text, `台帳${query}`);
    assertReadOnly(text, `台帳${query}`);
    assert.doesNotMatch(text, /エンジョイ個サル|キャンセル料|\d円/);
    assert.ok(!text.includes(lastPart(paths.event)), "イベントの ID");
  }
  assert.deepEqual(calledOffOn((await tab.get(friday())).text), ["19:00〜21:00 Bコート エンジョイ個サル"]);
});

test("イベントは、一覧と内容を見られるが、作る・直す・複製する・中止するボタンは出ない", async (t) => {
  const { app, external, tab, paths } = await filled(t);
  const hidden = await make(tab, { name: "合宿の回", date: "2026-12-26", showName: "" });
  const list = (await external.get(EVENTS)).text;
  assert.deepEqual(names(list, /<li>\s*<strong[^>]*>.*?<a href="([^"]*)">/gs), [paths.event, hidden]);
  assert.match(list, /<a href="\/staff\/t\/t1\/schedule">台帳<\/a>のその日の表から開けます/);
  assert.doesNotMatch(list, /\/events\/(recent|week|ended)|複製する|終わったイベントを見る/);
  const page = await external.get(paths.event);
  assert.equal(screen(page).heading, "エンジョイ個サル");
  assert.match(plain(page.text), /申し込み 2 \/ 15人/);
  await press(tab, `${hidden}/cancel`, "中止する");
  for (const html of [list, page.text, (await external.get(hidden)).text]) {
    assertHidden(html, "イベント");
    assertReadOnly(html, "イベント");
    assert.doesNotMatch(html, /class="btn/);
  }
  assert.equal((await external.get(`${EVENTS}/none`)).status, 404);
  assert.deepEqual(screen(await tab.get(EVENTS)).links, [
    `${EVENTS}/recent イベントを作る`,
    `${EVENTS}/week 1 週間分を複製する`,
    `${EVENTS}/ended 終わったイベントを見る`,
    `${paths.event}/copy 複製する`,
    `${hidden}/copy 複製する`,
  ]);
  assert.deepEqual(screen(await tab.get(paths.event)).links, [
    `${paths.event}/edit 直す`,
    `${paths.event}/copy 複製する`,
    `${paths.event}/cancel 中止する`,
    `${paths.event}/entries/new 申し込みを足す`,
    `${paths.event}/message 申し込んだ人に連絡する`,
    `${paths.event}/entries/${String(rows(app, "eventEntry", "id")[0]?.[0])}/cancel 取り消す`,
  ]);
});

test("毎週まとめて作ったイベントでは、外部スタッフにも、前と次の回へのリンクが出る。直すことも中止することもできない", async (t) => {
  const { app, external, tab } = await filled(t);
  await create(tab, { date: "2026-12-26", weeks: "2" });
  const ids = rows(app, "event", "id", "seriesId").flatMap(([id, seriesId]) => (seriesId ? [String(id)] : []));
  const [first, second] = ids.map((id) => `${EVENTS}/${id}`);
  const page = await external.get(first ?? "");
  assert.match(page.text, /<p>毎週のイベント（全 2 回の 1 回め）<\/p>/);
  assert.deepEqual(screen(page).links, [`${second} 次の回 1月2日（土）`]);
  assertHidden(page.text, "毎週のイベント");
  assertReadOnly(page.text, "毎週のイベント");
  for (const action of ["edit", "cancel"]) {
    assert.equal((await external.get(`${first}/${action}?scope=after`)).status, 403);
    assert.equal((await external.post(`${first}/${action}`, { scope: "after", seen: "" })).status, 403);
  }
  assert.deepEqual(rows(app, "event", "canceledAt").flat(), [null, null, null]);
});

test("イベントの名簿とキャンセル待ちの人は、外部スタッフには出ない。申し込みの数と、待っている組の数だけが見える", async (t) => {
  const { app, external, tab, paths } = await filled(t);
  const eventId = lastPart(paths.event);
  fill(app.db, eventId, 13);
  const wait = { eventId, customer: YOTSUBA, counts: { general: 1 } };
  assert.ok(await waitStore(app.bindings.DB).add("t1", wait, log()));
  const { text } = await external.get(paths.event);
  assert.match(plain(text), /満員 .*申し込み 15 \/ 15人 キャンセル待ち 1 組/);
  assertHidden(text, "満員のイベント");
  assertReadOnly(text, "満員のイベント");
  assert.doesNotMatch(text, /名簿|<h2>キャンセル待ち/);
  const inside = plain((await tab.get(paths.event)).text);
  assert.match(inside, /名簿 .*高橋 三郎 注意：大声の苦情 09000000004 .*キャンセル待ち .*田中 四葉 09000000005 1人/);
  // 中止した後の、電話で知らせる人の一覧も出ない
  app.db.exec(`UPDATE "customer" SET "email" = NULL WHERE "name" = '高橋 三郎'`);
  await press(tab, `${paths.event}/cancel`, "中止する");
  assert.match(plain((await tab.get(paths.event)).text), /電話で知らせる人 .*高橋 三郎 09000000004 2人/);
  const canceled = (await external.get(paths.event)).text;
  assertHidden(canceled, "中止したイベント");
  assert.doesNotMatch(canceled, /電話で知らせる人/);
});

test("外部スタッフは、申し込んだ人に連絡できない。担当者の確かめる画面にある値を、そのまま送っても同じ", async (t) => {
  const { app, external, tab, paths } = await filled(t);
  const { text } = await ask(tab, paths.event);
  const [seen = assert.fail("印が無い")] = names(text, /name="seen" value="([^"]*)"/g);
  const sent = { ...sentBy(text), seen };
  const before = everything(app);
  for (const over of [{}, { do: "back" }, { key: "", seen: "" }]) {
    const page = await external.post(`${paths.event}/message`, { ...sent, ...over });
    assert.deepEqual([page.status, screen(page).heading], [403, "この画面は使えません"]);
    assertHidden(page.text, "断った画面");
  }
  assert.deepEqual(everything(app), before);
  assert.match((await tab.post(`${paths.event}/message`, sent)).location ?? "", SENT, "担当者なら、同じ値で送れる");
});

test("コートがまだ無い施設の台帳では、外部スタッフに、足すボタンを出さない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { app, tab } = await signedInStaff(t, "external");
  const { text } = await tab.get(`${TOP}/schedule`);
  assert.match(text, /<p>代表者か管理者に頼んでください。<\/p>/);
  assertReadOnly(text, "台帳");
  addCourts(app);
  assert.match((await tab.get(`${TOP}/schedule`)).text, /class="board/);
});

const STAFFING = `${TOP}/settings/staff`;
const roleOf = (app: App, id: string) => rows(app, "tenantMember", "userId", "role").find(([user]) => user === id)?.[1];
/** 届いている招待に参加する */
async function join(app: App, email: string) {
  app.db.exec('DELETE FROM "throttle"');
  const tab = await staffTab(app, email);
  const [invitation] = names((await tab.get("/staff/account")).text, /formaction="([^"]*)"/g);
  assert.equal((await sendOwn(tab, invitation ?? "", { name: "外の人" })).location, "/staff/account?done=joined");
  return tab;
}

for (const role of ["owner", "admin"])
  test(`外部スタッフの招待・取り消し・変更・解除ができる（${role}）`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const { app, tab } = await signedInStaff(t, role);
    const act = async (path: string, form: Record<string, string> = {}) =>
      (await tab.post(`${STAFFING}${path}`, form)).location?.split("done=")[1];
    const page = (await tab.get(STAFFING)).text;
    const roles = /<select id="role"[^>]*>(.*?)<\/select>/s.exec(page)?.[1] ?? "";
    const choices = names(roles, /<option [^>]*>([^<]*)</g);
    assert.deepEqual(choices, ["外部スタッフ", "担当者", "管理者", ...(role === "owner" ? ["代表者"] : [])]);
    assert.deepEqual(names(roles, /<option value="(\w+)" selected/g), ["member"], "はじめに選ばれているのは、担当者");
    assert.match(page, /外部スタッフは、Web の制作会社や大会を手伝う人など、施設の外の人に使います。/);
    assert.match(page, /お客さんの名前と連絡先は見られません。/);
    assert.match(page, /担当者と外部スタッフは、参加した日か、[^<]*90 日で止まります。/);

    assert.equal(await act("/invite", { email: EXTERNAL, role: "external" }), "invited");
    const mail = app.mails().at(-1);
    assert.equal(mail?.subject, "【テスト会員】施設の外部スタッフへの招待");
    assert.match(mail.text, /「うみ」の外部スタッフに招待されました。/);
    const [first] = rows(app, "tenantInvitation", "id", "role");
    assert.deepEqual(first?.[1], "external");
    assert.match((await tab.get(STAFFING)).text, /gaibu@example\.jp<span class="tag">外部スタッフ<\/span>/);
    assert.equal(await act(`/invitations/${String(first?.[0])}/cancel`), "cancelled");

    await act("/invite", { email: EXTERNAL, role: "external" });
    const external = await join(app, EXTERNAL);
    const id = String(rows(app, "staffUser", "id", "email").find(([, email]) => email === EXTERNAL)?.[0]);
    const member = String(rows(app, "tenantMember", "id", "userId").find(([, user]) => user === id)?.[0]);
    assert.equal(roleOf(app, id), "external");
    assert.match((await external.get("/staff/account")).text, /うみ<\/a><span class="tag">外部スタッフ<\/span>/);
    assert.equal((await external.get(`${TOP}/customers`)).status, 403);
    // 担当者にすると、すぐお客さんを見られるようになり、戻すと、すぐ見られなくなる
    assert.equal(await act(`/members/${member}/role`, { role: "member" }), "changed");
    assert.equal((await external.get(`${TOP}/customers`)).status, 200);
    assert.equal(await act(`/members/${member}/role`, { role: "external" }), "changed");
    assert.equal((await external.get(`${TOP}/customers`)).status, 403);
    assert.equal(await act(`/members/${member}/renew`), "renewed");
    assert.equal(await act(`/members/${member}/remove`), "removed");
    assert.equal((await external.get(TOP)).status, 404);
  });

test("送られた役割が知らない値なら、できることのいちばん少ない外部スタッフとして招待する", async (t) => {
  const { app, tab } = await signedInStaff(t);
  for (const [i, form] of [{ role: "boss" }, { role: "" }, {}].entries())
    assert.match(
      (await tab.post(`${STAFFING}/invite`, { email: `new-${i}@example.jp`, ...form })).location ?? "",
      /invited/,
    );
  assert.deepEqual(rows(app, "tenantInvitation", "role"), [["external"], ["external"], ["external"]]);
});

test("招待の画面が誤りで出し直されても、選んだ役割のまま（担当者に戻ると、お客さんの情報を見られる人として招待してしまう）", async (t) => {
  const { tab } = await signedInStaff(t);
  const again = async (email: string) => {
    const res = await tab.post(`${STAFFING}/invite`, { email, role: "external" });
    return [res.status, screen(res).values["email"], names(res.text, /<option value="(\w+)" selected/g)];
  };
  assert.deepEqual(await again("gaibu@example"), [400, "gaibu@example", ["external"]], "アドレスの打ち間違い");
  await tab.post(`${STAFFING}/invite`, { email: EXTERNAL, role: "external" });
  assert.deepEqual(await again(EXTERNAL), [400, EXTERNAL, ["external"]], "もう招待している人");
});

test("外部スタッフも、90 日ごとに「続ける」を押さないと止まる。押すと、すぐ使える", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { app } = await signedInStaff(t);
  addStaff(app, "s2", EXTERNAL, "t1", "external");
  app.db.exec(`UPDATE "staffUser" SET "name" = '外の人' WHERE "id" = 's2'`);
  const after = async (days: number, email: string): Promise<Tab> => {
    t.mock.timers.setTime(NOW.getTime() + days * 864e5);
    app.db.exec('DELETE FROM "throttle"');
    return staffTab(app, email);
  };
  assert.equal((await (await after(89, EXTERNAL)).get(TOP)).status, 200);
  const owner = await after(89, OWNER);
  assert.match((await owner.get(TOP)).text, /使い続けるかの確認が要るスタッフがいます：外の人（あと1日）/);
  const external = await after(90, EXTERNAL);
  for (const path of [TOP, `${TOP}/schedule`, EVENTS]) assert.equal((await external.get(path)).status, 403, path);
  assert.match((await external.get("/staff/account")).text, /うみ<span class="tag">確認待ち/);
  assert.equal((await owner.post(`${STAFFING}/members/s2-t1/renew`)).location?.split("?")[0], "/staff/login");
  assert.equal(
    (await (await after(90, OWNER)).post(`${STAFFING}/members/s2-t1/renew`)).location,
    `${STAFFING}?done=renewed`,
  );
  assert.equal((await external.get(TOP)).status, 200);
});
