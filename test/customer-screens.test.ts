// お客さんの画面（src/features/customers）。見分け方と DB は test/customer-member-db.test.ts、料金の決まりは test/booking.test.ts。
// 決まりは docs/booking-staff.md「お客さんとメンバー」
import assert from "node:assert/strict";
import { test } from "node:test";
import { readTable } from "../src/domain/import.ts";
import { timeOf } from "../src/domain/jst.ts";
import { type App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import { enter, filled, make, publicPath } from "./events.ts";
import {
  addMember,
  addStaff,
  addTenant,
  button,
  keeps,
  lastCode,
  MINUTE,
  OWNER,
  press,
  rows,
  screen,
  signIn,
  staffTab,
  TARO as EMAIL,
  type Tab,
  withoutRandom,
} from "./flows.ts";
import { book, FRIDAY, h, names, opened, PHONE, plain, select, send, TOP } from "./ledger.ts";
import { at as reserveAt, book as reserve } from "./reserve.ts";
import { codeRoutes } from "./routes.ts";

const LIST = `${TOP}/customers`;
const NEW = `${LIST}/new`;
const CSV = `${LIST}/csv`;
const TARO = { name: "山田 太郎", phone: "090-1234-5678", email: "", memberUntil: "" };
const UNTIL = "2027-03-31";

/** お客さんを足して、その画面のパスを返す */
async function add(tab: Tab, over: Partial<typeof TARO> = {}) {
  const { location, text } = await tab.post(NEW, { ...TARO, ...over });
  return /^(.*)\?done=added$/.exec(location ?? "")?.[1] ?? assert.fail(`足せない: ${plain(text)}`);
}
/** 一覧の 1 人ずつの文 */
const list = (html: string) =>
  names(html.split('<ol class="entries people">')[1] ?? "", /<li>(.*?)<\/li>/gs).map((row) => plain(row));
const lead = (html: string) => plain(/<\/div>\s*<p>(.*?)<\/p>/s.exec(html)?.[1] ?? assert.fail("一覧でない"));
const search = async (tab: Tab, q: string) => tab.post(LIST, { q });
/** 一覧に出ている人の名前（空白の前まで） */
const shown = (html: string) => list(html).map((row) => row.split(" ")[0]);
type Use = [date: string, minutes: number, status: "booked" | "arrived" | "noShow" | "canceled", on?: "event"];
/** 施設 t1 のお客さんを、DB に足す。uses は、使った日・始まり（日本時間の分）・受付の状態と、コートでなくイベントか */
function put({ db }: App, id: string, v: { name?: string; until?: string; caution?: string; uses?: Use[] } = {}) {
  const { name = id, until = null, caution = "", uses = [] } = v;
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "memberUntil", "caution", "createdAt")
     VALUES (?, 't1', ?, '09000000001', ?, ?, 'x')`,
  ).run(id, name, until, caution);
  for (const [i, [date, start, status, on]] of uses.entries()) {
    const span = [timeOf(date, start), timeOf(date, start + 60)].map((at) => at.toISOString());
    const use = `${id}-${i}`;
    if (on) {
      db.prepare(
        `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "prices", "closeHours", "showName")
         VALUES (?, 't1', 'pickup', '個サル', '', '[]', ?, ?, 20, '{}', 0, 1)`,
      ).run(use, ...span);
      db.prepare(
        `INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "customerId", "counts", "people", "price", "fees", "code", "status", "createdAt")
         VALUES (?1, 't1', ?1, ?2, '{}', 1, 1, '[]', ?1, ?3, 'x')`,
      ).run(use, id, status);
    } else
      db.prepare(
        `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName", "code", "status", "createdAt")
         VALUES (?1, 't1', 'A', ?2, ?3, ?4, 'general', 1, '[]', '', 0, ?1, ?5, 'x')`,
      ).run(use, id, ...span, status);
  }
}
/** 一覧の画面（html）の札を押す。欄の文字も一緒に送られる */
async function pick(tab: Tab, html: string, label: string, q = fieldsOf(html)["q"] ?? "") {
  const form =
    /<form method="post" action="[^"]*" class="find".*?<\/form>/s.exec(html)?.[0] ?? assert.fail("一覧でない");
  const value = new RegExp(`name="pick" value="(\\w*)"[^>]*>${label}<`).exec(form)?.[1] ?? assert.fail(label);
  return tab.post(LIST, { ...fieldsOf(form), q, pick: value });
}
/** 選ばれている札 */
const picked = (html: string) => names(html, /<button type="submit" name="pick" [^>]*aria-current="true">(.*?)</g);
/** 移った先があれば、開く */
const follow = async (tab: Tab, res: Awaited<ReturnType<Tab["get"]>>) =>
  res.location === null ? res : tab.get(res.location);
/** 1 人の画面（path）の、連絡先とメンバーの期限を直す画面と、メモと注意を書く画面 */
const editOf = (path: string) => `${path}/edit`;
const noteOf = (path: string) => `${path}/note`;
/** 連絡先とメンバーの期限を直す画面を開いて、欄を直して送る */
async function save(tab: Tab, path: string, over: Record<string, string> = {}) {
  const { text } = await tab.get(editOf(path));
  return tab.post(editOf(path), { ...fieldsOf(text), do: "save", ...over });
}
/** 一番上の、来店の要約（名前の見出しの、すぐ下の 1 行） */
const summaryOf = (html: string) =>
  (/<h1>[^<]*<\/h1>\s*<p>(.*?)<\/p>/s.exec(html)?.[1] ?? assert.fail("要約が無い")).replace(/<[^>]*>/g, "");
const unescape = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
/** 画面の欄を、そのまま送る値 */
const fieldsOf = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<input [^>]*name="(\w+)"[^>]*value="([^"]*)"/g)].map(
      ([, name = "", value = ""]) => [name, unescape(value)] as const,
    ),
  );
const saved = (app: App) => rows(app, "customer", "name", "phone", "email", "memberUntil");
/** 書いてあるメモと注意 */
const notes = (app: App) => rows(app, "customer", "note", "caution");
/** メモと注意を書く画面から、ブラウザがそのまま送る値（改行は CRLF になる） */
const noteFields = (html: string, path: string) =>
  Object.fromEntries(
    Object.entries(filled(html, noteOf(path))).map(([name, value]) => [
      name,
      unescape(value).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("\n", "\r\n"),
    ]),
  );
/** メモと注意を書く画面を開いて、欄を直して送る */
const writeNote = async (tab: Tab, path: string, over: { note?: string; caution?: string }) =>
  tab.post(noteOf(path), { ...noteFields((await tab.get(noteOf(path))).text, path), ...over });
/** 帯で出ている注意（1 つずつ） */
const cautions = (html: string) => names(html, /<p class="caution">(.*?)<\/p>/gs);
const audit = (app: App) =>
  rows(app, "auditLog", "action", "actorType", "actorId", "tenantId", "detail")
    .filter(([action]) => String(action).startsWith("customer."))
    .map((row) => row.filter((value) => value !== null && value !== undefined).join(" / "));

test("お客さんの一覧に、予約か登録の新しい順に、連絡先・予約の数・チーム名・メンバーの期限・メモが出る", async (t) => {
  const { tab } = await opened(t);
  const none = await tab.get(LIST);
  assert.equal(screen(none).heading, "お客さん");
  assert.equal(lead(none.text), "お客さんは、まだいません。予約が入ると、ここに出ます。");

  const hanako = await add(tab, { name: "佐藤 花子", phone: "0312345678", memberUntil: UNTIL });
  t.mock.timers.tick(1000);
  await add(tab, { name: "鈴木 次郎", phone: "09000000003", memberUntil: "2026-12-22" });
  t.mock.timers.tick(1000);
  await book(tab, { teamName: "みなとFC", memo: "ビブスを貸す" });
  const { text } = await tab.get(LIST);
  assert.deepEqual(list(text), [
    "山田 太郎 09000000001 予約 1 回 チーム みなとFC ビジター メモ ビブスを貸す",
    "鈴木 次郎 09000000003 予約 0 回 期限切れ（2026年12月22日まで）",
    "佐藤 花子 0312345678 予約 0 回 メンバー（2027年3月31日まで）",
  ]);
  assert.equal(lead(text), "予約か登録の新しい順に出しています。");
  assert.match(text, new RegExp(`<a href="${hanako}">佐藤 花子</a>`));
});

test("どの役割でも使える。メニューの「お客さん」は、その下の画面でも、選ばれているように見える", async (t) => {
  const { app, tab } = await opened(t, "member");
  const path = await add(tab);
  const urls = [LIST, NEW, path, editOf(path), noteOf(path)];
  const current = (html: string) => names(html, /<a href="([^"]*)" aria-current="page">/g);
  for (const role of ["owner", "admin"]) {
    addStaff(app, role, `t1-${role}@example.jp`, "t1", role);
    const other = await staffTab(app, `t1-${role}@example.jp`);
    for (const url of urls) assert.equal((await other.get(url)).status, 200, `${role} ${url}`);
  }
  for (const url of urls) assert.deepEqual(current((await tab.get(url)).text), [LIST], url);
});

test("名前・電話番号・メールアドレスの一部で、お客さんを探せる。さがした文字は、URL に残さない", async (t) => {
  const { tab } = await opened(t);
  await add(tab, { email: "taro@example.jp" });
  await add(tab, { name: "佐藤 花子", phone: "0312345678" });
  const found = async (q: string) => {
    const res = await search(tab, q);
    assert.deepEqual([res.status, res.location, fieldsOf(res.text)["q"]], [200, null, q.trim()]);
    return list(res.text).map((row) => row.split(" ")[0]);
  };
  assert.deepEqual(await found("山田太郎"), ["山田"]);
  assert.deepEqual(await found("花"), ["佐藤"]);
  assert.deepEqual(await found("03-1234"), ["佐藤"]);
  assert.deepEqual(await found(" TARO@ "), ["山田"]);
  assert.equal(lead((await search(tab, "花")).text), "「花」が入っているお客さんは、1 人です。 さがすのをやめる");
  const none = await search(tab, "<b>");
  assert.deepEqual(list(none.text), []);
  assert.match(none.text, /「&lt;b&gt;」が入っているお客さんは、いません。/);
  assert.equal((await search(tab, " ")).location, LIST, "空なら、一覧に戻る");
});

test("一覧も、さがした結果も、人数が出て、50 人を超えた分も続けて見られる", async (t) => {
  const { app, tab } = await opened(t);
  for (let i = 0; i < 50; i++) put(app, `c${i}`, { name: `山田 ${i}` });
  const all = await tab.get(LIST);
  assert.deepEqual([list(all.text).length, lead(all.text)], [50, "予約か登録の新しい順に出しています。"]);
  assert.match(
    lead((await search(tab, "山田")).text),
    /^「山田」が入っているお客さんは、50 人です。 さがすのをやめる$/,
  );
  assert.doesNotMatch(all.text, /人目を見る/);

  for (let i = 50; i < 101; i++) put(app, `c${i}`, { name: `山田 ${i}` });
  const ORDER = "予約か登録の新しい順に、";
  for (const [who, first, clear] of [
    ["お客さん", await tab.get(LIST), ""],
    ["「山田」が入っているお客さん", await search(tab, "山田"), " さがすのをやめる"],
  ] as const) {
    assert.equal(lead(first.text), `${who}は、101 人です。${ORDER}1〜50 人目を出しています。${clear}`);
    assert.doesNotMatch(first.text, /1〜50 人目を見る/);
    const second = await button(tab, first.text, "51〜100 人目を見る")();
    // 文字でさがしたときだけ、その場で出す（文字を URL に残さない）
    assert.equal(second.location, clear ? null : `${LIST}?page=2`);
    const middle = await follow(tab, second);
    assert.equal(lead(middle.text), `${who}は、101 人です。${ORDER}51〜100 人目を出しています。${clear}`);
    const last = await follow(tab, await button(tab, middle.text, "101 人目を見る")());
    assert.equal(lead(last.text), `${who}は、101 人です。${ORDER}101 人目を出しています。${clear}`);
    assert.deepEqual(names(last.text, /name="page" value="(\d+)"/g), ["2"], "前のページだけ");
    const pages = [first, middle, last].map(({ text }) => names(text, /<a href="[^"]*\/customers\/(c\d+)">/g));
    assert.deepEqual(
      pages.map((page) => page.length),
      [50, 50, 1],
    );
    assert.equal(new Set(pages.flat()).size, 101, "重なりも抜けも無い");
    const back = await follow(tab, await button(tab, middle.text, "1〜50 人目を見る")());
    assert.equal(lead(back.text), lead(first.text));
    assert.equal(back.location, null);
  }
});

test("見ている間に人が減って、続きのページが空になったら、1 ページめを出す", async (t) => {
  const { app, tab } = await opened(t);
  for (let i = 0; i < 51; i++) put(app, `c${i}`, { name: "山田", caution: "大声" });
  const [all, found, cautious] = [
    await tab.get(LIST),
    await search(tab, "山田"),
    await tab.get(`${LIST}?caution=1`),
  ].map(({ text }) => button(tab, text, "51 人目を見る"));
  app.db.exec(`DELETE FROM "customer" WHERE "id" = 'c0'`);
  for (const [next, expected] of [
    [all, /^予約か登録の新しい順に出しています。$/],
    [found, /^「山田」が入っているお客さんは、50 人です。/],
    [cautious, /^注意のあるお客さんは、50 人です。/],
  ] as const) {
    const { status, text } = await follow(tab, (await next?.()) ?? assert.fail());
    assert.equal(status, 200);
    assert.match(lead(text), expected);
    assert.equal(list(text).length, 50);
  }
  app.db.exec('DELETE FROM "customer"');
  assert.match(lead((await tab.get(`${LIST}?page=2`)).text), /^お客さんは、まだいません。/);
});

test("メンバー・今月で期限が切れる・60 日来ていない・注意あり で絞り込める。退会した人は出ない", async (t) => {
  const { app, tab } = await opened(t);
  // 期限: きのう・今日・月の終わり・来月
  put(app, "きのうまで", { until: "2026-12-22" });
  put(app, "今日まで", { until: "2026-12-23" });
  put(app, "月末まで", { until: "2026-12-31", caution: "大声" });
  put(app, "来月まで", { until: "2027-01-01" });
  // 60 日前は 10/24。日付は日本時間で数える
  put(app, "60日前", { uses: [["2026-10-24", h(23, 45), "arrived"]] });
  put(app, "59日前", { uses: [["2026-10-25", 0, "arrived"]] });
  put(app, "60日前のイベント", { uses: [["2026-10-24", h(10), "arrived", "event"]] });
  put(app, "59日前のイベント", { uses: [["2026-10-25", 0, "arrived", "event"]] });
  put(app, "前はコートで最近はイベント", {
    uses: [
      ["2026-01-10", h(10), "arrived"],
      ["2026-12-01", h(10), "arrived", "event"],
    ],
  });
  put(app, "前はイベントで最近はコート", {
    uses: [
      ["2026-01-10", h(10), "arrived", "event"],
      ["2026-12-01", h(10), "arrived"],
    ],
  });
  // 前に来て、最近は来ていない。先の予約も、来なかったのも、取り消したのも、受付の付け忘れも、来たとは数えない
  put(app, "前に来た", {
    caution: "遅刻",
    uses: [
      ["2026-01-10", h(10), "arrived"],
      ["2026-12-01", h(10), "noShow"],
      ["2026-12-02", h(10), "canceled", "event"],
      ["2026-12-03", h(10), "booked"],
      ["2026-12-04", h(10), "booked", "event"],
      ["2026-12-30", h(10), "booked"],
    ],
  });
  put(app, "来たことがない", { uses: [["2026-01-10", h(10), "noShow"]] });
  put(app, "予約だけ", { uses: [["2026-01-10", h(10), "booked", "event"]] });
  // 会員が退会すると、行は残り、名前と期限と注意が消える
  addMember(app);
  put(app, "退会した人", { until: UNTIL, caution: "大声", uses: [["2026-01-10", h(10), "arrived"]] });
  app.db.exec(`UPDATE "customer" SET "userId" = 'u1' WHERE "id" = '退会した人'`);
  assert.equal(shown((await tab.get(LIST)).text).length, 14);
  app.db.exec(`DELETE FROM "user"`);

  const all = await tab.get(LIST);
  assert.equal(shown(all.text).length, 13);
  assert.deepEqual(names(all.text, /<button type="submit" name="pick" [^>]*>(.*?)</g), [
    "メンバー",
    "今月で期限が切れる",
    "60 日来ていない",
    "注意あり",
  ]);
  assert.deepEqual(picked(all.text), []);
  for (const [label, path, people, text] of [
    ["メンバー", "?member=1", ["今日まで", "月末まで", "来月まで"], "メンバーは、3 人です。"],
    ["今月で期限が切れる", "?expiring=1", ["今日まで", "月末まで"], "今月で期限が切れるメンバーは、2 人です。"],
    [
      "60 日来ていない",
      "?lapsed=1",
      ["60日前", "60日前のイベント", "前に来た"],
      "60 日来ていないお客さんは、3 人です。",
    ],
    ["注意あり", "?caution=1", ["月末まで", "前に来た"], "注意のあるお客さんは、2 人です。"],
  ] as const) {
    const { location } = await pick(tab, all.text, label);
    assert.equal(location, `${LIST}${path}`);
    const found = await tab.get(location ?? "");
    assert.deepEqual(new Set(shown(found.text)), new Set(people), label);
    assert.equal(lead(found.text), `${text} すべてのお客さんを出す`);
    assert.deepEqual(picked(found.text), [label]);
    const note = "「受付」を付けた予約とイベントの日から数えます。一度も付けていない人は、入れていません。";
    assert.equal(found.text.includes(note), label === "60 日来ていない");
  }
  app.db.exec('DELETE FROM "customer"');
  for (const [name, text] of [
    ["member", "メンバーは、いません。"],
    ["lapsed", "60 日来ていないお客さんは、いません。"],
    ["caution", "注意のあるお客さんは、いません。"],
  ]) {
    const none = (await tab.get(`${LIST}?${name}=1`)).text;
    assert.equal(lead(none), `${text} すべてのお客さんを出す`);
    // 受付を使っていない施設では、いつも 0 人になるので、わけを出す
    assert.equal(none.includes("「受付」を付けた予約とイベントの日から数えます。"), name === "lapsed");
  }
});

test("絞り込みは、文字での検索と組み合わせられる。さがした文字は URL に残さず、絞り込みは残る。もう一度押すと外れる", async (t) => {
  const { app, tab } = await opened(t);
  put(app, "a", { name: "山田 一", until: UNTIL });
  put(app, "b", { name: "山田 二", caution: "大声" });
  put(app, "c", { name: "佐藤 三", until: UNTIL, caution: "大声" });
  const ids = (html: string) => new Set(names(html, /\/customers\/(\w)">/g));

  const first = await pick(tab, (await tab.get(LIST)).text, "メンバー", " 山田 ");
  assert.deepEqual([first.status, first.location, fieldsOf(first.text)["q"]], [200, null, "山田"]);
  assert.deepEqual(ids(first.text), new Set(["a"]));
  assert.equal(lead(first.text), "メンバーのうち、「山田」が入っている人は、1 人です。 すべてのお客さんを出す");
  // 「さがす」を押しても、絞り込みは残る
  const other = await tab.post(LIST, { ...fieldsOf(first.text), q: "佐藤" });
  assert.deepEqual([ids(other.text), picked(other.text)], [new Set(["c"]), ["メンバー"]]);
  // ほかの札を押すと、入れ替わる。同じ札を押すと外れ、文字は残る
  const cautious = await pick(tab, first.text, "注意あり");
  assert.deepEqual([ids(cautious.text), picked(cautious.text)], [new Set(["b"]), ["注意あり"]]);
  const none = await tab.post(LIST, { ...fieldsOf(cautious.text), q: "鈴木" });
  assert.match(lead(none.text), /^注意のあるお客さんのうち、「鈴木」が入っている人は、いません。/);
  const off = await pick(tab, cautious.text, "注意あり");
  assert.deepEqual([off.location, ids(off.text), picked(off.text)], [null, new Set(["a", "b"]), []]);
  // 文字を消してさがすと、絞り込みだけになる。それも外すと、全員
  const only = await tab.post(LIST, { ...fieldsOf(cautious.text), q: " " });
  assert.equal(only.location, `${LIST}?caution=1`);
  assert.equal((await pick(tab, (await tab.get(`${LIST}?caution=1`)).text, "注意あり")).location, LIST);
});

test("知らない絞り込みと、使えない page では、全員の 1 ページめを出す", async (t) => {
  const { app, tab } = await opened(t);
  for (let i = 0; i < 51; i++) put(app, `c${i}`);
  const first = lead((await tab.get(LIST)).text);
  for (const query of [
    "?member=x",
    "?other=1",
    "?toString=1",
    "?page=0",
    "?page=x",
    "?page=1.5",
    "?page=1e99",
    "?page=-1",
  ])
    assert.equal(lead((await tab.get(LIST + query)).text), first, query);
  for (const sent of [{ pick: "other" }, { only: "toString" }, { page: "x" }, { page: "1e99" }, {}]) {
    assert.equal((await tab.post(LIST, sent)).location, LIST, JSON.stringify(sent));
    const { status, text } = await tab.post(LIST, { q: "c", ...sent });
    assert.deepEqual([status, list(text).length, picked(text)], [200, 50, []], JSON.stringify(sent));
  }
});

test("今月で期限が切れるメンバーだけを出せる。今日から月の終わりまでに切れる人で、もう切れた人と、来月の人は出ない", async (t) => {
  const { app, tab } = await opened(t);
  const EXPIRING = `${LIST}?expiring=1`;
  const all = `<a class="keep" href="${LIST}">すべてのお客さんを出す</a>`;
  const none = await tab.get(EXPIRING);
  assert.equal(lead(none.text), "今月で期限が切れるメンバーは、いません。 すべてのお客さんを出す");
  for (const [i, until] of ["2026-12-22", "2026-12-23", "2026-12-31", "2027-01-01", ""].entries())
    await add(tab, { name: `客${i}`, phone: `0900000010${i}`, memberUntil: until });
  const { text } = await tab.get(EXPIRING);
  assert.deepEqual(new Set(list(text).map((row) => row.split(" ")[0])), new Set(["客1", "客2"]));
  assert.equal(lead(text), "今月で期限が切れるメンバーは、2 人です。 すべてのお客さんを出す");
  assert.ok(text.includes(all));
  assert.equal(list((await tab.get(`${LIST}?expiring=x`)).text).length, 5, "知らない値なら、すべて");
  const insert = app.db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "memberUntil", "createdAt") VALUES (?, 't1', '山田', ?, '2026-12-30', 'x')`,
  );
  for (let i = 0; i < 49; i++) insert.run(`c${i}`, `090${i}`);
  const many = (await tab.get(EXPIRING)).text;
  assert.equal(list(many).length, 50);
  assert.equal(
    lead(many),
    "今月で期限が切れるメンバーは、51 人です。予約か登録の新しい順に、1〜50 人目を出しています。 すべてのお客さんを出す",
  );
  const { location } = await button(tab, many, "51 人目を見る")();
  assert.equal(location, `${EXPIRING}&page=2`);
  assert.equal(list((await tab.get(location ?? "")).text).length, 1);
});

// ---------- CSV に書き出す ----------

const HEADINGS = "名前,電話番号,メールアドレス,メンバーの期限";
/** 返ってきた CSV の、見出しと行（値は「,」でつなぐ） */
function fileOf({ status, headers, text }: Awaited<ReturnType<Tab["get"]>>) {
  assert.deepEqual([status, headers.get("content-type")], [200, "text/csv; charset=utf-8"]);
  assert.equal(headers.get("cache-control"), "no-store");
  const name = /^attachment; filename=([\w.-]+)$/.exec(headers.get("content-disposition") ?? "")?.[1];
  return { name, lines: readTable(text.replace(/^\uFEFF/, "").trimEnd()).map((cells) => cells.join()) };
}
/** 書き出すボタンの文と、本人の確認のリンク */
const csvButtons = (html: string) => [
  ...names(html, /<button type="submit" name="part"[^>]*>(.*?)</g),
  ...names(html, /<a class="btn[^>]*>(本人の.*?)</g),
];
const exports = (app: App) => audit(app).filter((line) => line.startsWith("customer.export"));
const BY = "customer.export / staff / s1 / t1";
const CHECK = "本人の確認をして、CSV に書き出す";

for (const role of ["owner", "admin"])
  test(`代表者と管理者は、絞り込んだ人だけを CSV に書き出せる。書き出したことが、操作の記録に残る（${role}）`, async (t) => {
    const { app, tab } = await opened(t, role);
    assert.deepEqual(csvButtons((await tab.get(LIST)).text), [], "だれもいなければ、出さない");
    await add(tab, { email: "taro@example.jp", memberUntil: UNTIL });
    t.mock.timers.tick(1000);
    await add(tab, { name: "=山田 花子", phone: "0312345678" });
    t.mock.timers.tick(1000);
    await add(tab, { name: "佐藤 一", phone: "09000000003", memberUntil: UNTIL });
    const [TARO_LINE, HANAKO_LINE, SATO_LINE] = [
      `山田 太郎,09012345678,taro@example.jp,${UNTIL}`,
      "=山田 花子,0312345678,,",
      `佐藤 一,09000000003,,${UNTIL}`,
    ];
    for (const [screenOf, label, lines, detail] of [
      [() => tab.get(LIST), "全員（3 人）を、CSV に書き出す", [TARO_LINE, HANAKO_LINE, SATO_LINE], "全員、3 人"],
      [() => tab.get(`${LIST}?member=1`), "この 2 人を、CSV に書き出す", [TARO_LINE, SATO_LINE], "メンバー、2 人"],
      [() => search(tab, "山田"), "この 2 人を、CSV に書き出す", [TARO_LINE, HANAKO_LINE], "さがした人、2 人"],
      [
        () => tab.post(LIST, { q: "山田", only: "member" }),
        "この 1 人を、CSV に書き出す",
        [TARO_LINE],
        "メンバーのうち、さがした人、1 人",
      ],
    ] as const) {
      const { text } = await screenOf();
      assert.deepEqual(csvButtons(text), [label]);
      const file = await button(tab, text, label)();
      assert.deepEqual(fileOf(file), { name: "okyakusan-2026-12-23.csv", lines: [HEADINGS, ...lines] });
      assert.equal(exports(app).at(-1), `${BY} / ${detail}`);
      // 先頭の 0 が残り、式として動かない（決まりの全体は test/csv.test.ts・customer.test.ts）
      assert.match(file.text, /"=""0\d+"""/);
      assert.doesNotMatch(file.text, /"=山田/);
    }
    assert.equal(exports(app).length, 4);
    const { text } = await tab.get(`${TOP}/log`);
    assert.match(plain(text), /お客さんを CSV に書き出す 施設 メンバーのうち、さがした人、1 人/);
  });

test("担当者には、書き出すボタンが出ず、開いても、送っても断る。中身も記録も出さない", async (t) => {
  const { app, tab } = await opened(t, "member");
  await add(tab, { memberUntil: UNTIL });
  for (const { text } of [await tab.get(LIST), await search(tab, "山田"), await tab.get(`${LIST}?member=1`)]) {
    assert.equal(list(text).length, 1);
    assert.deepEqual(csvButtons(text), []);
    assert.doesNotMatch(text, /csv/i);
  }
  await keeps(app, async () => {
    for (const only of ["all", "member"])
      for (const res of [await tab.get(`${CSV}/${only}`), await tab.post(`${CSV}/${only}`, { q: "山田", part: "1" })]) {
        assert.deepEqual([res.status, res.headers.get("content-type")], [403, "text/html; charset=UTF-8"]);
        assert.match(res.text, /代表者と管理者だけが使えます。/);
        assert.doesNotMatch(res.text, /山田|0901234/);
      }
  });
  // 本人の確認の前なら、先に確かめてもらい、その後で断る
  t.mock.timers.tick(11 * MINUTE);
  assert.equal((await tab.post(`${CSV}/all`)).location, `/staff/login?next=${CSV}/all`);
  assert.deepEqual(exports(app), []);
});

test("ログインから 10 分を過ぎたら、ボタンの代わりに本人の確認を案内し、送られても書き出さない。確かめると、同じ絞り込みの一覧に戻って、書き出せる", async (t) => {
  const { app, tab } = await opened(t, "owner");
  await add(tab, { memberUntil: UNTIL });
  await add(tab, { name: "佐藤 一" });
  const kept = await tab.get(`${LIST}?member=1`);
  t.mock.timers.tick(10 * MINUTE - 1);
  assert.deepEqual(csvButtons((await tab.get(LIST)).text), ["全員（2 人）を、CSV に書き出す"], "10 分になる前");
  t.mock.timers.tick(1);

  const hint = "本人の確認の後に、もう一度さがしてください。";
  const found = await search(tab, "山田");
  assert.deepEqual([csvButtons(found.text), found.text.includes(hint)], [[CHECK], true]);
  assert.ok(found.text.includes(`href="${CSV}/all"`));
  const late = await tab.get(`${LIST}?member=1`);
  assert.deepEqual([csvButtons(late.text), late.text.includes(hint)], [[CHECK], false]);
  const href = /href="([^"]*\/csv\/member)"/.exec(late.text)?.[1] ?? assert.fail("リンクが無い");

  // 開いたままの画面から送っても、書き出さない。さがした文字は、URL に出ない
  const next = `/staff/login?next=${CSV}/member`;
  await keeps(app, async () => {
    assert.equal((await button(tab, kept.text, "この 1 人を、CSV に書き出す")()).location, next);
    assert.equal((await tab.post(`${CSV}/member`, { q: "山田" })).location, next);
    assert.equal((await tab.get(href)).location, next);
  });

  // 確かめると、元のリンクから、同じ絞り込みの一覧に戻る
  const again = app.browser();
  assert.equal((await again.get(href)).location, next);
  assert.equal((await again.post(next, { email: OWNER })).location, `/staff/login/code?next=${href}`);
  await app.settle();
  assert.equal((await again.post(`/staff/login/verify?next=${href}`, { otp: lastCode(app) })).location, href);
  const back = await again.get(href);
  assert.equal(back.location, `${LIST}?member=1`);
  const file = await button(again, (await again.get(`${LIST}?member=1`)).text, "この 1 人を、CSV に書き出す")();
  assert.deepEqual(fileOf(file).lines, [HEADINGS, `山田 太郎,09012345678,,${UNTIL}`]);
  assert.equal((await again.get(`${CSV}/all`)).location, LIST);
  for (const only of ["x", "toString", "Member"])
    for (const res of [await again.get(`${CSV}/${only}`), await again.post(`${CSV}/${only}`)])
      assert.equal(res.status, 404, only);
  t.mock.timers.tick(11 * MINUTE);
  assert.equal((await again.get(`${CSV}/x`)).location, `/staff/login?next=${LIST}`, "知らない値は、戻り先に入れない");
});

/** 施設 t1 に、番号の無いお客さんを足す文（値は、ID・名前・登録の日時） */
const crowdOf = ({ db }: App) =>
  db.prepare(`INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, 't1', ?, '', ?)`);

test("1,000 人を超えたら、ファイルを分ける。合わせると、重なりも抜けも無い", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const insert = crowdOf(app);
  app.db.exec("BEGIN");
  // いちばん新しい人を、表の途中に入れる（ファイルの分け方が、表に入れた順でなく、登録の順になるかを見る）
  insert.run("c0", "いちばん新しい人", "2");
  for (let i = 1; i < 1000; i++) insert.run(`c${i}`, `客${i}`, `${1000 + (i % 7)}`);
  app.db.exec("COMMIT");
  assert.deepEqual(csvButtons((await tab.get(LIST)).text), ["全員（1,000 人）を、CSV に書き出す"]);
  insert.run("last", "いちばん古い人", "0");
  const { text } = await tab.get(LIST);
  assert.equal(lead(text), "お客さんは、1,001 人です。予約か登録の新しい順に、1〜50 人目を出しています。");
  const labels = ["1 つめ（1,000 人）を、CSV に書き出す", "2 つめ（1 人）を、CSV に書き出す"];
  assert.deepEqual(csvButtons(text), labels);
  const note = "1 つのファイルに、1,000 人ずつ入ります。画面を開き直したら、1 つめから書き出してください。";
  assert.ok(text.includes(`<p>${note}</p>`));
  const files = [];
  for (const label of labels) files.push(fileOf(await button(tab, text, label)()));
  assert.deepEqual(
    files.map(({ name, lines }) => [name, lines.length]),
    [
      ["okyakusan-2026-12-23.csv", 1001],
      ["okyakusan-2026-12-23-2.csv", 2],
    ],
  );
  assert.equal(new Set(files.flatMap(({ lines }) => lines)).size, 1002, "見出しと、1,001 人");
  assert.equal(files[0]?.lines[1], "いちばん古い人,,,");
  assert.deepEqual(files[1]?.lines, [HEADINGS, "いちばん新しい人,,,"]);
  assert.deepEqual(exports(app), [`${BY} / 全員、1,000 人`, `${BY} / 全員、1 人`]);
});

test("分けたファイルを順に書き出す間に、人が減っても増えても、残っている人は、どれか 1 つのファイルに必ず出る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addMember(app);
  const insert = crowdOf(app);
  app.db.exec("BEGIN");
  // 100 人ずつ、同じ時刻に登録する（取り込みと同じ）。ファイルの境目は、同じ時刻の人たちの途中に来る
  const register = (i: number) =>
    insert.run(`c${i}`, `客${i}`, new Date(Date.UTC(2026, 0, 1 + Math.floor((i + 50) / 100))).toISOString());
  for (let i = 0; i < 2000; i++) register(i);
  app.db.exec("COMMIT");
  const counts = (html: string) => csvButtons(html).map((label) => /（(.*?)）/.exec(label)?.[1]);
  assert.deepEqual(counts((await tab.get(LIST)).text), ["1,000 人", "1,000 人"], "空のファイルは作らない");
  register(2000);
  const { text } = await tab.get(LIST);
  assert.deepEqual(counts(text), ["1,000 人", "1,000 人", "1 人"]);
  const [first = "", ...rest] = csvButtons(text);
  const linesOf = async (label: string) => fileOf(await button(tab, text, label)()).lines.slice(1);
  const one = await linesOf(first);
  assert.equal(one.length, 1000);
  const nameOf = (line = "") => line.split(",")[0] ?? "";
  const [gone, last] = [nameOf(one[0]), nameOf(one.at(-1))];
  // 1 つめに入った人が退会し、1 つめの終わりの人の行が消え（取り込みの取り消し）、新しい人が増える
  app.db.prepare(`UPDATE "customer" SET "userId" = 'u1' WHERE "name" = ?`).run(gone);
  app.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  app.db.prepare('DELETE FROM "customer" WHERE "name" = ?').run(last);
  assert.equal(rows(app, "customer", "name").filter(([name]) => name !== "").length, 1999);
  await add(tab, { name: "新しい人" });
  const others = [];
  for (const label of rest) others.push(await linesOf(label));
  assert.deepEqual(
    others.map(({ length }) => length),
    [1000, 2],
  );
  const all = [...one, ...others.flat()].map(nameOf);
  assert.deepEqual(new Set(all), new Set([...Array.from({ length: 2001 }, (_, i) => `客${i}`), "新しい人"]));
  assert.equal(all.length, 2002, "重なりも無い");
});

test("押すまでの間に、1 つのファイルに入らない人数に増えていたら、だれも抜かさないように、書き出さずに、分け直した一覧を出す", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const insert = crowdOf(app);
  app.db.exec("BEGIN");
  insert.run("other", "当てはまらない人", "0");
  for (let i = 0; i < 1000; i++) insert.run(`c${i}`, `客${i}`, "1");
  app.db.exec("COMMIT");
  const join = () => app.db.exec(`UPDATE "customer" SET "memberUntil" = '${UNTIL}' WHERE "id" <> 'other'`);
  join();
  const pages = [(await tab.get(`${LIST}?member=1`)).text, (await search(tab, "客")).text];
  insert.run("c1000", "客1000", "2");
  join();
  const labels = ["1 つめ（1,000 人）を、CSV に書き出す", "2 つめ（1 人）を、CSV に書き出す"];
  for (const page of pages) {
    const [label = "", ...none] = csvButtons(page);
    assert.deepEqual(none, []);
    const res = await keeps(app, button(tab, page, label));
    assert.deepEqual(screen(res).notices, [
      "error: 書き出せませんでした。画面を開いた後に、当てはまるお客さんが増えました。もう一度、1 つめから書き出してください。",
    ]);
    assert.deepEqual([res.status, csvButtons(res.text)], [200, labels]);
    // 出し直した一覧のボタンは、同じ人たちを書き出す
    const files = [];
    for (const each of labels) files.push(fileOf(await button(tab, res.text, each)()).lines.length - 1);
    assert.deepEqual(files, [1000, 1]);
  }
});

test("押すまでの間に、当てはまる人がいなくなっていたら、ファイルの代わりに一覧を出す。記録も残さない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  put(app, "a", { name: "山田", until: UNTIL });
  const [member, found] = [await tab.get(`${LIST}?member=1`), await tab.post(LIST, { q: "山田", only: "member" })];
  app.db.exec('UPDATE "customer" SET "memberUntil" = NULL');
  await keeps(app, async () => {
    const label = "この 1 人を、CSV に書き出す";
    assert.equal((await button(tab, member.text, label)()).location, `${LIST}?member=1`);
    const res = await button(tab, found.text, label)();
    assert.deepEqual([res.status, res.location], [200, null]);
    assert.match(lead(res.text), /^メンバーのうち、「山田」が入っている人は、いません。/);
    // 分けたファイルの、後ろが空になったとき
    assert.equal((await tab.post(`${CSV}/all`, { part: "2", from: "x b" })).location, LIST);
  });
});

test("お客さんを追加すると、その人の画面が開き、だれが追加したかが、操作の記録に残る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { name: " 山田　太郎 ", email: "Taro@Example.jp", memberUntil: UNTIL });
  assert.deepEqual(saved(app), [["山田 太郎", "09012345678", "taro@example.jp", UNTIL]]);
  const page = screen(await tab.get(`${path}?done=added`));
  assert.deepEqual(
    [page.heading, page.title, page.notices],
    ["山田 太郎 様", "お客さん", ["info: お客さんを追加しました。"]],
    "名前は、ブラウザの履歴に残る題名には出さない",
  );
  assert.deepEqual(screen(await tab.get(editOf(path))).values, {
    name: "山田 太郎",
    phone: "09012345678",
    email: "taro@example.jp",
    memberUntil: UNTIL,
  });
  await add(tab, { name: "佐藤 花子" });
  assert.deepEqual(audit(app), [
    "customer.create / staff / s1 / t1",
    "customer.change_member / staff / s1 / t1 / なし → 2027年3月31日",
    "customer.create / staff / s1 / t1",
  ]);
});

test("名前と電話番号は必須。誤りがあれば、欄のそばに出して、入れた値を残し、追加も保存もしない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  const before = [saved(app), audit(app)];
  const wrong = { name: " ", phone: "1234", email: "taro", memberUntil: "2027-02-30" };
  const errors = {
    name: "名前を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
    email: "メールアドレスは、taro@example.com のような形で入力してください。",
    memberUntil: "メンバーの期限は、2027/3/31 のような日付で入力してください。",
  };
  for (const res of [await tab.post(NEW, wrong), await save(tab, path, wrong)]) {
    const page = screen(res);
    assert.deepEqual([page.status, page.errors], [400, errors]);
    assert.deepEqual(page.values, { ...wrong, name: "" });
  }
  assert.deepEqual([saved(app), audit(app)], before);
});

test("同じ人が、もう登録されていれば、追加せずに、その人の画面を案内する。二重に送っても、1 人のまま", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { email: "taro@example.jp", memberUntil: UNTIL });
  const before = [saved(app), audit(app)];
  const twice = await tab.post(NEW, { ...TARO, email: "taro@example.jp", memberUntil: UNTIL });
  assert.equal(twice.location, `${path}?done=added`);
  const help = (html: string) => /<p class="field-help"><a href="([^"]*)">(.*?)<\/a>/.exec(html)?.slice(1);
  const same = await tab.post(NEW, { ...TARO, name: "山田 花子", email: "taro@example.jp" });
  assert.deepEqual(
    [same.status, screen(same).errors],
    [400, { email: "同じメールアドレスのお客さんが、もう登録されています。" }],
  );
  assert.deepEqual(help(same.text), [path, "山田 太郎 様の画面を開く"]);
  assert.equal(screen(same).values["name"], "山田 花子");
  const phone = await tab.post(NEW, TARO);
  assert.deepEqual(
    [phone.status, screen(phone).errors],
    [400, { phone: "同じ名前と電話番号のお客さんが、もう登録されています。" }],
  );
  assert.deepEqual(help(phone.text), [path, "山田 太郎 様の画面を開く"]);
  assert.deepEqual([saved(app), audit(app)], before);

  // 直すときも、ほかの人と同じアドレスにはできない
  const other = await add(tab, { name: "佐藤 花子" });
  const taken = await save(tab, other, { email: "taro@example.jp" });
  assert.deepEqual(
    [taken.status, screen(taken).errors],
    [400, { email: "同じメールアドレスのお客さんが、もう登録されています。" }],
  );
  assert.deepEqual(help(taken.text), [path, "山田 太郎 様の画面を開く"]);
  // 名前と番号は、同じにできる。同じ人がほかにいても、直せる
  assert.equal((await save(tab, other, { ...TARO, email: "" })).location, `${other}?done=saved`);
  assert.equal((await save(tab, path, { email: "new@example.jp" })).location, `${path}?done=saved`);
});

test("1 人の画面に、その人の予約が、新しい日から順に、状態・チーム名・メモと出る。予約の画面を開ける", async (t) => {
  const { app, tab } = await opened(t);
  const first = await book(tab, { teamName: "みなとFC", memo: "ビブスを貸す\n5 番まで" });
  const second = await book(tab, { start: "600", end: "660", price: "8000", quoted: "8000" });
  const third = await book(tab, { start: "720", end: "780", price: "8000", quoted: "8000" });
  await book(tab, {
    court: "B",
    phone: "09000000002",
    known: "09000000002",
    name: "佐藤 花子",
    price: "18000",
    quoted: "18000",
  });
  await press(tab, third, "お客さんの連絡で、規定どおり取り消す");
  const id = String(rows(app, "customer", "id")[0]?.[0]);
  const bookings = async () => {
    const { text } = await tab.get(`${LIST}/${id}`);
    const part = text.split("<h2>予約</h2>")[1] ?? "";
    return { rows: names(part, /<li>(.*?)<\/li>/gs).map(plain), links: names(part, /<a href="([^"]*bookings[^"]*)"/g) };
  };
  assert.deepEqual(await bookings(), {
    rows: [
      "2026年12月25日（金） 19:00〜21:00 Aコート 16,000円 チーム みなとFC メモ ビブスを貸す 5 番まで",
      "2026年12月25日（金） 12:00〜13:00 Aコート 8,000円 取り消し（キャンセル料 4,000円）",
      "2026年12月25日（金） 10:00〜11:00 Aコート 8,000円",
    ],
    links: [first, third, second],
  });
  t.mock.timers.setTime(new Date("2026-12-25T09:30:00+09:00").getTime());
  await tab.post(`${second}/visit`, { visit: "arrived,booked" });
  assert.equal((await bookings()).rows[2], "2026年12月25日（金） 10:00〜11:00 Aコート 8,000円 受付済み");
  const none = await tab.get(await add(tab, { name: "鈴木 次郎" }));
  assert.match(none.text, /<h2>予約<\/h2><p>予約はありません。<\/p>/);
});

test("1 人の画面の一番上に、来店の回数・最後に来た日・来なかった回数・メンバーの期限が、1 行で出る。イベントの申し込みも数える", async (t) => {
  const { app, tab } = await opened(t);
  const hour = (at: number) => ({ start: String(h(at)), end: String(h(at + 1)), price: "7000", quoted: "7000" });
  const path = await add(tab, { phone: PHONE, memberUntil: UNTIL });
  // 金曜: 受付済みの予約と、来なかった予約と、取り消した予約。木曜: 受付済みのイベント。来週: 先の予約
  const visited = await book(tab, hour(10));
  const missed = await book(tab, hour(11));
  await press(tab, await book(tab, hour(12)), "施設の都合で、0円で取り消す");
  await book(tab, { ...hour(10), date: "2027-01-01" });
  const event = await make(tab, { date: "2026-12-24" });
  enter(app, event, 2, "arrived");
  app.db.exec(`UPDATE "eventEntry" SET "customerId" = (SELECT "id" FROM "customer" WHERE "phone" = '${PHONE}')`);
  assert.equal(
    summaryOf((await tab.get(path)).text),
    "来店 1 回・最後は 2026年12月24日・来なかった 0 回・メンバー（2027年3月31日まで）",
  );
  t.mock.timers.setTime(timeOf(FRIDAY, h(20)).getTime());
  await press(tab, `${TOP}?date=${FRIDAY}`, "受付", visited);
  await press(tab, `${TOP}?date=${FRIDAY}`, "来なかった", missed);
  const { text } = await tab.get(path);
  assert.equal(summaryOf(text), "来店 2 回・最後は 2026年12月25日・来なかった 1 回・メンバー（2027年3月31日まで）");
  assert.ok(text.indexOf("来店 2 回") < text.indexOf("予約を入れる"), "ボタンより上");
  // 知らせが出ていても、要約は名前のすぐ下
  assert.match(summaryOf((await tab.get(`${path}?done=saved`)).text), /^来店 2 回/);
  const none = await tab.get(await add(tab, { name: "鈴木 次郎", phone: "09000000003" }));
  assert.equal(summaryOf(none.text), "来店 0 回・来なかった 0 回・ビジター");
});

test("「電話をかける」は、その人の番号で電話を開くリンク。電話番号の無い人には出ない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { phone: "03-1234-5678", email: "taro@example.jp" });
  const calls = (html: string) => names(html, /<a [^>]*href="(tel:[^"]*)"/g);
  const has = await tab.get(path);
  assert.ok(screen(has).links.includes("tel:0312345678 電話をかける"));
  assert.match(plain(has.text), / 電話番号 0312345678 メールアドレス taro@example\.jp /);
  app.db.exec(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES ('c1', 't1', '佐藤', '', 'x')`,
  );
  const none = await tab.get(`${LIST}/c1`);
  assert.deepEqual([calls(none.text), none.text.includes("電話をかける")], [[], false]);
  assert.match(plain(none.text), / 電話番号 なし メールアドレス なし /);
});

test("お客さんの画面には、直す欄が無い。連絡先とメンバーの期限は、別の画面で直し、終わるとお客さんの画面へ戻る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { memberUntil: UNTIL });
  const page = await tab.get(path);
  assert.doesNotMatch(page.text, /<form|<input|<textarea/);
  assert.ok(screen(page).links.includes(`${editOf(path)} 連絡先とメンバーの期限を直す`));
  const guide = plain((await tab.get(`${TOP}/help`)).text);
  assert.match(guide, /その人を開き、「連絡先とメンバーの期限を直す」を押します。/, "「使い方」も、同じ手順");
  const before = saved(app);
  assert.equal((await tab.post(path, { ...TARO, do: "save", name: "x" })).status, 404, "前の送り先は、もう無い");
  assert.deepEqual(saved(app), before);
  const edit = await tab.get(editOf(path));
  const { heading, title, links, actions, values } = screen(edit);
  assert.deepEqual(
    { heading, title, links, actions, values },
    {
      heading: "連絡先とメンバーの期限を直す",
      title: "お客さんを直す",
      links: [`${path} やめる`],
      actions: [`${editOf(path)} 保存する`],
      values: { name: "山田 太郎", phone: "09012345678", email: "", memberUntil: UNTIL },
    },
    "名前は、題名には出さない",
  );
  assert.match(plain(edit.text), / 山田 太郎 様 /);
  assert.equal((await save(tab, path, { name: "山田 次郎" })).location, `${path}?done=saved`);
  assert.equal((await save(tab, path, { do: "leave" })).location, `${path}?done=left`);
  assert.deepEqual(saved(app), [["山田 次郎", "09012345678", null, null]]);
});

test("メモは 500 文字まで、注意は 50 文字まで書ける。1 文字でも多ければ、欄のそばで知らせ、入れた文を残し、何も保存しない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  const own = await tab.get(path);
  assert.match(plain(own.text), / お客さんのメモ メモはありません。 メモと注意を書く /);
  const first = screen(await tab.get(noteOf(path)));
  assert.deepEqual(
    [first.heading, first.title, first.links, first.actions],
    ["メモと注意を書く", "お客さんのメモ", [`${path} やめる`], [`${noteOf(path)} 保存する`]],
  );
  // 絵文字も 1 文字と数える。メモの改行は残り、注意の改行は、空白になる
  const note = `角を好む\n${"😀".repeat(495)}`;
  const caution = `大声 の苦情${"😀".repeat(44)}`;
  // maxlength は「😀」を 2 文字と数えるので、付けると、上限まで入力できない
  assert.doesNotMatch((await tab.get(noteOf(path))).text, / maxlength=/);
  const written = await writeNote(tab, path, { note, caution: caution.replace(" ", "\r\n") });
  assert.equal(written.location, `${path}?done=noted`);
  assert.deepEqual(notes(app), [[note, caution]]);
  const page = await tab.get(`${path}?done=noted`);
  assert.deepEqual(screen(page).notices, ["info: メモと注意を保存しました。"]);
  assert.ok(page.text.includes(`<p class="lines">${note}</p>`));
  assert.ok(screen(page).links.includes(`${noteOf(path)} メモと注意を直す`));

  const before = [notes(app), audit(app)];
  const long = { note: `${note}x`, caution: `${caution}x` };
  const refused = await writeNote(tab, path, long);
  assert.deepEqual(
    [refused.status, screen(refused).errors],
    [400, { note: "メモは500文字以内で入力してください。", caution: "注意は50文字以内で入力してください。" }],
  );
  const { note: sentNote, caution: sentCaution } = noteFields(refused.text, path);
  assert.deepEqual([sentNote?.replaceAll("\r\n", "\n"), sentCaution], [long.note, long.caution]);
  assert.deepEqual([notes(app), audit(app)], before);
});

test("2 人分がまとまって、メモか注意が上限を超えた後も、もう片方だけを直せる。超えたほうを直すときは、縮めるまで保存しない", async (t) => {
  const { app, tab } = await opened(t);
  addMember(app);
  const member = app.browser();
  await signIn(app, member);
  await reserve(member);
  const path = `${LIST}/${String(rows(app, "customer", "id")[0]?.[0])}`;
  await writeNote(tab, path, { note: "あ".repeat(250), caution: "い".repeat(25) });
  const other = await add(tab, { email: "new@example.jp" });
  await writeNote(tab, other, { note: "う".repeat(250), caution: "え".repeat(25) });
  app.db.prepare('UPDATE "user" SET "email" = ?').run("new@example.jp");
  const note = `${"あ".repeat(250)}\n${"う".repeat(250)}`;
  const caution = `${"い".repeat(25)}、${"え".repeat(25)}`;
  assert.deepEqual(notes(app), [[note, caution]]);

  // どちらも超えたまま、片方だけを縮められる
  assert.equal((await writeNote(tab, path, { caution: "大声の苦情あり" })).location, `${path}?done=noted`);
  assert.deepEqual(notes(app), [[note, "大声の苦情あり"]]);
  const sent = { note: `${note}お`, caution: "遅刻が多い" };
  const refused = await writeNote(tab, path, sent);
  assert.deepEqual(screen(refused).errors, { note: "メモは500文字以内で入力してください。" });
  // 誤りで出し直した画面でも、もとに戻せば、直していないものとする
  const again = noteFields(refused.text, path);
  assert.equal(again["note"], sent.note.replaceAll("\n", "\r\n"));
  const long = { ...again, caution: "お".repeat(51), note: note.replaceAll("\n", "\r\n") };
  assert.deepEqual(screen(await tab.post(noteOf(path), long)).errors, {
    caution: "注意は50文字以内で入力してください。",
  });
  assert.deepEqual(notes(app), [[note, "大声の苦情あり"]]);
  assert.equal((await tab.post(noteOf(path), { ...long, caution: "遅刻が多い" })).location, `${path}?done=noted`);
  assert.deepEqual(notes(app), [[note, "遅刻が多い"]]);

  app.db.prepare('UPDATE "customer" SET "caution" = ?').run(caution);
  assert.equal((await writeNote(tab, path, { note: "靴を貸す" })).location, `${path}?done=noted`);
  assert.deepEqual(notes(app), [["靴を貸す", caution]]);
  // 見ていた文を偽って送っても、上限を超える文は書けない
  const forged = { note: "か".repeat(501), caution: "\u202e" };
  await tab.post(noteOf(path), { ...forged, seenNote: forged.note, seenCaution: forged.caution });
  assert.deepEqual(notes(app), [["靴を貸す", caution]]);
});

test("メモと注意は、空にして保存すると消える。HTML の記号を書いても、文字のまま出る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  await writeNote(tab, path, { note: '<b>"角"</b>&amp;', caution: "<script>" });
  const { text } = await tab.get(path);
  assert.ok(text.includes('<p class="lines">&lt;b&gt;&quot;角&quot;&lt;/b&gt;&amp;amp;</p>'));
  assert.deepEqual(cautions(text), ["注意：&lt;script&gt;"]);
  assert.equal((await writeNote(tab, path, { note: " \r\n ", caution: " " })).location, `${path}?done=noted`);
  assert.deepEqual(notes(app), [["", ""]]);
  const empty = await tab.get(path);
  assert.deepEqual(cautions(empty.text), []);
  assert.match(plain(empty.text), / お客さんのメモ メモはありません。 メモと注意を書く /);
});

test("注意は、お客さんの画面・台帳の予約・イベントの名簿に、「注意：」の付いた帯で出る。書いていない人には出ない", async (t) => {
  const { app, tab } = await opened(t);
  const hour = (at: number) => ({ start: String(h(at)), end: String(h(at + 1)), price: "8000", quoted: "8000" });
  const event = await make(tab, { date: FRIDAY, start: String(h(15)), end: String(h(17)) });
  for (const people of [1, 2]) enter(app, event, people);
  const path = await add(tab, { phone: PHONE });
  const id = path.split("/").at(-1) ?? "";
  app.db.prepare(`UPDATE "eventEntry" SET "customerId" = ? WHERE "people" = 1`).run(id);
  const own = await book(tab, hour(10));
  const canceled = await book(tab, hour(11));
  await press(tab, canceled, "施設の都合で、0円で取り消す");
  const other = await book(tab, { ...hour(12), phone: "09000000002", known: "09000000002", name: "佐藤 花子" });
  const pages = [path, own, canceled, event];
  for (const url of pages) assert.deepEqual(cautions((await tab.get(url)).text), [], url);

  await writeNote(tab, path, { note: "5 番コートを好む", caution: "大声の苦情あり" });
  for (const url of pages) assert.deepEqual(cautions((await tab.get(url)).text), ["注意：大声の苦情あり"], url);
  assert.deepEqual(cautions((await tab.get(other)).text), []);
  // 名簿では、その人の行にだけ、名前のそばに出る。受付は、いつもどおり押せる
  const roster = async () => {
    const list = (await tab.get(event)).text.split('<ol class="entries visits roster">')[1] ?? "";
    return names(list, /<li id="e-[^>]*>(.*?)<\/li>/gs).map(plain);
  };
  t.mock.timers.setTime(timeOf(FRIDAY, h(15)).getTime());
  assert.deepEqual(
    (await roster()).map((row) => row.replace(/受付番号 \S+ \S+/, "受付番号")).sort((a, b) => a.length - b.length),
    [
      "申し込んだ人 09000000000 2人 0円 受付番号 受付 来なかった 取り消す",
      "山田 太郎 注意：大声の苦情あり 09000000001 1人 0円 受付番号 受付 来なかった 取り消す",
    ],
  );
  const entry = String(app.db.prepare(`SELECT "id" FROM "eventEntry" WHERE "people" = 1`).get()?.["id"]);
  await press(tab, event, "受付", `${event}/entries/${entry}/`);
  assert.match((await roster()).find((row) => row.startsWith("山田")) ?? "", /注意：大声の苦情あり .* 受付済み 戻す/);
  // お客さんのメモは、お客さんの画面にだけ出る
  for (const url of [own, event, TOP]) assert.doesNotMatch((await tab.get(url)).text, /5 番コートを好む/, url);
});

const CLASH =
  "error: 見ている間に、ほかの人も直していました。ほかの人が書いた文を、欄の下に出しました。残す文を確かめて、もう一度「保存する」を押してください。";
/** 欄の下に出る、ほかの人が書いた文 */
const others = (html: string) => names(html, /<p class="callout lines">(.*?)<\/p>/gs);

test("見ている間にほかの人が注意を変えていても、自分がメモだけを直したなら、どちらも残る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  await writeNote(tab, path, { note: "角を好む", caution: "遅刻が多い" });
  const mine = noteFields((await tab.get(noteOf(path))).text, path);
  await writeNote(tab, path, { caution: "大声の苦情あり" });
  assert.equal((await tab.post(noteOf(path), { ...mine, note: "靴を貸す" })).location, `${path}?done=noted`);
  assert.deepEqual(notes(app), [["靴を貸す", "大声の苦情あり"]]);
  assert.deepEqual(audit(app).slice(1), [
    "customer.change / staff / s1 / t1 / メモ、注意",
    "customer.change / staff / s1 / t1 / 注意",
    "customer.change / staff / s1 / t1 / メモ",
  ]);
});

test("見ている間にほかの人が同じ欄を変えていたら、上書きせず、いまの内容を並べて出し、書いた文は残す。もう一度押すと保存できる。二重に送ったときは、保存できたものとする", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  await writeNote(tab, path, { note: "角を好む\r\n靴は 27 cm", caution: "遅刻が多い" });
  const old = noteFields((await tab.get(noteOf(path))).text, path);
  await writeNote(tab, path, { note: "ほかの人のメモ", caution: "" });
  const before = [notes(app), audit(app)];
  const clash = await tab.post(noteOf(path), { ...old, note: "自分のメモ", caution: "自分の注意" });
  assert.deepEqual([clash.status, screen(clash).notices], [400, [CLASH]]);
  assert.deepEqual(others(clash.text), ["ほかの人が、空にしました。", "ほかの人が書いた文：ほかの人のメモ"]);
  const kept = noteFields(clash.text, path);
  assert.deepEqual([kept["note"], kept["caution"]], ["自分のメモ", "自分の注意"]);
  assert.deepEqual([notes(app), audit(app)], before);

  assert.equal((await tab.post(noteOf(path), kept)).location, `${path}?done=noted`);
  assert.deepEqual(notes(app), [["自分のメモ", "自分の注意"]]);
  const after = audit(app);
  assert.equal((await tab.post(noteOf(path), kept)).location, `${path}?done=noted`, "二重に送った");
  assert.deepEqual([notes(app), audit(app)], [[["自分のメモ", "自分の注意"]], after]);

  // 片方の欄だけがぶつかれば、その欄の下にだけ出す。見ていた内容が届かなくても、黙って上書きしない
  const one = await tab.post(noteOf(path), { ...old, note: "別のメモ" });
  assert.deepEqual([one.status, others(one.text)], [400, ["ほかの人が書いた文：自分のメモ"]]);
  assert.equal(noteFields(one.text, path)["caution"], "自分の注意", "直していない欄は、いまの内容");
  const bare = await tab.post(noteOf(path), { note: "見ずに書いたメモ", caution: "自分の注意" });
  assert.deepEqual([bare.status, others(bare.text)], [400, ["ほかの人が書いた文：自分のメモ"]]);
  assert.deepEqual([notes(app), audit(app)], [[["自分のメモ", "自分の注意"]], after]);
});

test("文字数の誤りで出し直した後でも、その前にほかの人が変えたことを見逃さない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  const old = noteFields((await tab.get(noteOf(path))).text, path);
  await writeNote(tab, path, { caution: "大声の苦情あり" });
  const long = await tab.post(noteOf(path), { ...old, caution: "あ".repeat(51) });
  assert.deepEqual(Object.keys(screen(long).errors), ["caution"]);
  const again = await tab.post(noteOf(path), { ...noteFields(long.text, path), caution: "短くした注意" });
  assert.deepEqual([again.status, screen(again).notices], [400, [CLASH]]);
  assert.deepEqual(others(again.text), ["ほかの人が書いた文：大声の苦情あり"]);
  assert.deepEqual(notes(app), [["", "大声の苦情あり"]]);
});

test("メモを確かめてから書き込むまでに変わったときも、上書きしない。その間に退会した人は、見つからない", async (t) => {
  const mine = { note: "自分のメモ", caution: "" };
  for (const { sql, status, left } of [
    { sql: `UPDATE "customer" SET "note" = 'ほかの人のメモ'`, status: 400, left: ["ほかの人のメモ", ""] },
    { sql: `UPDATE "customer" SET "caution" = '大声'`, status: 302, left: ["自分のメモ", "大声"] },
    { sql: `UPDATE "customer" SET "name" = '', "phone" = ''`, status: 404, left: ["", ""] },
  ]) {
    const { app, tab } = await opened(t);
    const path = await add(tab);
    beforeBatch(app, 'SET "note"', () => app.db.exec(sql));
    assert.equal((await writeNote(tab, path, mine)).status, status, sql);
    assert.deepEqual(notes(app), [left], sql);
    assert.equal(audit(app).length, status === 302 ? 2 : 1, sql);
    t.mock.timers.reset();
  }
});

test("メモと注意は、本人の画面にも、本人へのメールにも、操作の記録にも出ない。記録には、変えたことだけが残る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addMember(app);
  const member = app.browser();
  await signIn(app, member);
  const booked = await reserve(member);
  const event = await make(tab, { date: FRIDAY, start: String(h(15)), end: String(h(17)) });
  const [id] = rows(app, "customer", "id")[0] ?? [];
  const path = `${LIST}/${String(id)}`;
  enter(app, event, 1);
  app.db.prepare(`UPDATE "eventEntry" SET "customerId" = ?`).run(String(id));
  await writeNote(tab, path, { note: "角を好む", caution: "大声の苦情" });
  await writeNote(tab, path, { note: "" });
  await writeNote(tab, path, { caution: "料金でもめた" });
  assert.deepEqual(rows(app, "customer", "userId", "note", "caution")[0], ["u1", "", "料金でもめた"]);
  await writeNote(tab, path, { note: "角を好む" });

  const secret = /角を好む|料金でもめた|大声の苦情|注意：/;
  const reads = async (url: string) => {
    const { status, text } = await member.get(url);
    assert.equal(status, 200, url);
    assert.doesNotMatch(text, secret, url);
    return text;
  };
  const own = await reads("/reservations");
  assert.match(own, /うみ/, "予約が出ている");
  const opens = hrefs(own).filter((href) => /^\/(reservations|f)\//.test(href));
  assert.ok(opens.length > 1, "予約と申し込みの画面へのリンク");
  for (const url of [
    ...opens,
    booked,
    "/mypage",
    "/mypage?edit=customer",
    "/account/delete",
    "/f/umi",
    publicPath(event),
  ])
    await reads(url);
  await reads(reserveAt("/book", { start: String(h(10)), end: String(h(12)) }));

  await press(tab, `${TOP}/bookings/${booked.split("/").at(-1)}`, "施設の都合で、0円で取り消す");
  await app.settle();
  const mails = app.mails().filter(({ to }) => to === EMAIL);
  assert.ok(
    mails.some(({ subject }) => /取り消/.test(subject)),
    "取り消しのメールを送った",
  );
  assert.doesNotMatch(JSON.stringify(app.mails()), secret);

  const operation = `customer.change / staff / s1 / t1`;
  assert.deepEqual(audit(app), [
    `${operation} / メモ、注意`,
    `${operation} / メモ`,
    `${operation} / 注意`,
    `${operation} / メモ`,
  ]);
  assert.doesNotMatch(JSON.stringify(app.db.prepare(`SELECT * FROM "auditLog"`).all()), secret);
  const log = (await tab.get(`${TOP}/log`)).text;
  assert.match(log, /お客さんの情報を変更/);
  assert.doesNotMatch(log, secret);
});

/** 「予約を入れる」で選んだ人の、台帳の上に出る知らせ */
const picking = (name: string) => `info: ${name} 様の予約を入れます。空いている所を押してください。`;
/** お客さんの画面（path）の「予約を入れる」の行き先 */
const bookingLink = async (tab: Tab, path: string) =>
  screen(await tab.get(path))
    .links.find((link) => link.endsWith(" 予約を入れる"))
    ?.split(" ")[0] ?? assert.fail("「予約を入れる」が無い");
/** 画面（html）のリンクの行き先（ページの中の位置は除く） */
const hrefs = (html: string) => names(html, /<a [^>]*href="([^"#]*)/g).map((href) => href.replaceAll("&amp;", "&"));
/** 台帳（html）の、金曜の hour 時からの A コートの空きの行き先 */
const freeAt = (html: string, hour: number) =>
  hrefs(html).find((href) => href.includes(`/schedule/new?court=A&date=${FRIDAY}&start=${h(hour)}`)) ??
  assert.fail(`${hour} 時が空いていない`);
/** 予約を入れる欄の、お客さんの所 */
const bookingFields = (html: string) => {
  const { name, phone, email, teamName } = screen({ ...EMPTY, text: html }).values;
  return { name, phone, email, teamName, found: /id="found"[^>]*>([^<]*)</.exec(html)?.[1] };
};
const EMPTY = { status: 200, location: null, headers: new Headers(), text: "" };
/** 開いた欄（html）を、ブラウザと同じように、そのまま送る。over は、ボタンと、変えた所 */
function submit(tab: Tab, html: string, over: Record<string, string>) {
  const [action = ""] = names(html, /<form method="post" action="([^"]*)"[^>]* data-draft/g).map(unescape);
  const chosen = ["start", "end", "court", "kind", "weeks"].map((id) => [id, select(html, id).value ?? ""] as const);
  return tab.post(action, { ...fieldsOf(html), ...Object.fromEntries(chosen), memo: "", ...over });
}

test("「予約を入れる」を押すと、名前・電話番号・メールアドレスの入った欄で、台帳の空きを選べる。入れた予約は、その人のものになる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { phone: PHONE, email: "taro@example.jp" });
  await book(tab, { teamName: "みなとFC", email: "taro@example.jp" });
  const link = await bookingLink(tab, path);
  const ledger = await tab.get(link);
  assert.deepEqual([ledger.status, screen(ledger).notices], [200, [picking("山田 太郎")]]);
  assert.match(ledger.text, new RegExp(`<a href="${path}">お客さんの画面に戻る</a>`));
  const page = await tab.get(freeAt(ledger.text, 10));
  assert.deepEqual(bookingFields(page.text), {
    name: "山田 太郎",
    phone: PHONE,
    email: "taro@example.jp",
    teamName: "みなとFC",
    found: "登録済みのお客さんです。",
  });
  assert.deepEqual(screen(page).notices, [], "欄を開いたら、空きを選ぶ案内は出さない（狭い画面では、表が隠れる）");
  const done = await submit(tab, page.text, { do: "book" });
  assert.match(done.location ?? "", /^\/staff\/t\/t1\/bookings\/[^?]*\?done=booked#/, "1 回押せば入る");
  assert.equal(rows(app, "customer", "id").length, 1, "同じ人の行に入る");
  const own = names((await tab.get(path)).text.split("<h2>予約</h2>")[1] ?? "", /<li>(.*?)<\/li>/gs).map(plain);
  assert.deepEqual(
    own.map((row) => row.split(" ").slice(1, 3).join(" ")),
    ["19:00〜21:00 Aコート", "10:00〜12:00 Aコート"],
  );
});

test("お客さんを選んだ台帳は、週を移っても、1 日の表にしても、表の予約を開いて閉じても、その人のまま。予約を入れると解ける。電話番号も名前も URL に出ない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { phone: PHONE, email: "taro@example.jp" });
  const customer = `customer=${path.split("/").at(-1)}`;
  const taken = await book(tab, { phone: "09000000002", known: "09000000002", name: "佐藤 花子" });
  const canceled = await book(tab, { start: String(h(15)), end: String(h(16)), price: "8000", quoted: "8000" });
  await press(tab, canceled, "施設の都合で、0円で取り消す");
  const { location: made } = await send(tab, { do: "close", start: String(h(12)), end: String(h(13)) });
  const closed = made?.split("?")[0] ?? "";
  /** 移った先でも、その人のままになるリンク */
  const kept = (html: string) => hrefs(html).filter((href) => href.includes(customer));
  const first = (await tab.get(await bookingLink(tab, path))).text;
  const day = kept(first).find((href) => href.includes("view=day")) ?? assert.fail("「日」が無い");
  const next = kept(first).find((href) => href.includes("date=2026-12-30")) ?? assert.fail("「次の週」が無い");
  const daily = (await tab.get(`${day.replace(/date=[^&]*/, `date=${FRIDAY}`)}`)).text;
  const week = kept(daily).find((href) => href.includes(`date=${FRIDAY}`) && !href.includes("view=day"));
  for (const url of [next, day, week ?? assert.fail("「週」が無い")])
    assert.deepEqual(screen(await tab.get(url)).notices, [picking("山田 太郎")], url);

  // 押しまちがえても、閉じれば、その人のまま。開いた画面の、直す・複製する・取り消すには引き継がない
  for (const [html, view] of [
    [first, ""],
    [daily, "&view=day"],
  ] as const)
    for (const used of [taken, canceled, closed]) {
      const href = kept(html).find((url) => url.startsWith(`${used}?`)) ?? assert.fail(`${used}${view}`);
      const { text } = await tab.get(href);
      const [close] = hrefs(/<div class="panel-head".*?<\/div>/s.exec(text)?.[0] ?? "");
      const back = await tab.get(close ?? assert.fail("閉じるが無い"));
      assert.deepEqual(screen(back).notices, [picking("山田 太郎")], href);
      assert.equal(close?.includes("view=day"), view !== "", href);
      const panel = /<aside.*?<\/aside>/s.exec(text)?.[0] ?? "";
      assert.deepEqual(kept(panel), [close], "閉じるリンクだけ");
      assert.doesNotMatch(panel, new RegExp(`action="[^"]*${customer}`));
    }

  // 別の空きを押し直しても、欄を変えても、その人のまま。閉じても、その人のまま
  const page = await tab.get(freeAt(first, 10));
  const other = await submit(tab, page.text, { do: "draft", date: "2026-12-26" });
  assert.equal(bookingFields((await tab.get(freeAt(page.text, 11))).text).name, "山田 太郎");
  for (const { text } of [page, other]) {
    const [close = ""] = hrefs(/<div class="panel-head".*?<\/div>/s.exec(text)?.[0] ?? "");
    assert.deepEqual(screen(await tab.get(close)).notices, [picking("山田 太郎")]);
  }
  // 予約を入れると、ふつうの台帳に戻る
  const people = saved(app);
  const { location } = await submit(tab, page.text, { do: "book" });
  assert.deepEqual(kept((await tab.get(location ?? "")).text), []);
  assert.deepEqual(
    [...hrefs(first), ...hrefs(page.text), location].filter((url) =>
      /0900|%E5%B1%B1|taro/.test(withoutRandom(url ?? "")),
    ),
    [],
  );
  assert.deepEqual(saved(app), people);
});

test("お客さんを選んでいる間に、表でほかの人の予約をつかんで複製しても、複製はもとの人のもの。閉じれば、選んだ人のまま", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { phone: PHONE, email: "taro@example.jp" });
  const customer = path.split("/").at(-1) ?? "";
  const other = { phone: "09000000002", known: "09000000002", name: "佐藤 花子", email: "hanako@example.jp" };
  const taken = await book(tab, other);
  // 表のスクリプト（src/client/ledger-drag.client.js）は、予約のリンクの URL に、置いた先を足して開く
  const to = { date: FRIDAY, start: String(h(10)), end: String(h(12)) };
  const page = (await tab.get(`${taken}/copy?${new URLSearchParams({ customer, ...to })}`)).text;
  const hanako = { name: "佐藤 花子", phone: "09000000002", email: "hanako@example.jp" };
  const draft = (await submit(tab, page, { do: "draft" })).text;
  for (const html of [page, draft]) {
    const { name, phone, email } = bookingFields(html);
    assert.deepEqual({ name, phone, email }, hanako);
  }
  const [close = ""] = hrefs(/<div class="panel-head".*?<\/div>/s.exec(draft)?.[0] ?? "");
  assert.deepEqual(screen(await tab.get(close)).notices, [picking("山田 太郎")]);
  assert.match((await submit(tab, draft, { do: "book" })).location ?? "", /done=booked/);
  assert.deepEqual(
    app.db
      .prepare(`SELECT p."name" FROM "booking" b JOIN "customer" p ON p."id" = b."customerId"`)
      .all()
      .map((v) => v["name"]),
    ["佐藤 花子", "佐藤 花子"],
  );
});

test("予約を入れる欄で、選んだ人の名前か電話番号を別の人に変えると、その人のメールアドレスは残らない。戻せば、また入る。手で直したアドレスは残る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { phone: PHONE, email: "taro@example.jp" });
  const page = (await tab.get(freeAt((await tab.get(await bookingLink(tab, path))).text, 10))).text;
  const change = async (html: string, over: Record<string, string>) =>
    (await submit(tab, html, { do: "draft", ...over })).text;
  const emailOf = (html: string) => bookingFields(html).email;
  const renamed = await change(page, { name: "山田 花子" });
  assert.deepEqual(
    [emailOf(renamed), bookingFields(renamed).found],
    ["", "同じ番号で、山田 太郎 様が登録されています。"],
  );
  assert.equal(emailOf(await change(renamed, { name: "山田　太郎" })), "taro@example.jp");
  const moved = await change(page, { phone: "09000000002" });
  assert.equal(emailOf(moved), "");
  assert.equal(emailOf(await change(moved, { phone: PHONE })), "taro@example.jp");
  assert.equal(emailOf(await change(moved, { name: "山田 太郎" })), "", "同じ名前でも、番号が違えば、別の人");
  for (const email of ["", "hanako@example.jp"])
    assert.equal(emailOf(await change(page, { email, memo: "x" })), email, "手で直したもの");
  assert.equal(emailOf(await change(await change(page, { email: "" }), { name: "山田 花子" })), "");

  // 欄が変わるのを待たずに押しても、入れずに見せる。もう一度押すと、別の人の行に入る
  const pressed = await submit(tab, page, { do: "book", name: "山田 花子" });
  assert.deepEqual([pressed.status, pressed.location, emailOf(pressed.text)], [200, null, ""]);
  assert.match((await submit(tab, pressed.text, { do: "book" })).location ?? "", /done=booked/);
  assert.deepEqual(saved(app), [
    ["山田 太郎", PHONE, "taro@example.jp", null],
    ["山田 花子", PHONE, null, null],
  ]);
  // 欄を開いている間に退会した人のアドレスも、残さない
  app.db.exec(`UPDATE "customer" SET "name" = '', "phone" = '', "email" = NULL WHERE "email" IS NOT NULL`);
  assert.equal(emailOf(await change(page, {})), "");
});

test("同じ番号の別の人がいれば、知らせる。選んだ人の名前は変わらない", async (t) => {
  const { tab } = await opened(t);
  const path = await add(tab, { phone: PHONE });
  t.mock.timers.tick(1000);
  await add(tab, { name: "山田 花子", phone: PHONE });
  const page = await tab.get(freeAt((await tab.get(await bookingLink(tab, path))).text, 10));
  const { name, phone, found } = bookingFields(page.text);
  assert.deepEqual([name, phone, found], ["山田 太郎", PHONE, "同じ番号で、山田 花子 様が登録されています。"]);
});

test("電話番号の無い人は、名前とメールアドレスだけが入る。無い人・退会した人・ほかの施設の人の ID では、ふつうの台帳が出る", async (t) => {
  const { app, tab } = await opened(t);
  addTenant(app, "t2", "かわ");
  const insert = app.db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "createdAt") VALUES (?, ?, ?, '', ?, 'x')`,
  );
  insert.run("nophone", "t1", "佐藤 花子", "hanako@example.jp");
  insert.run("left", "t1", "", null);
  insert.run("theirs", "t2", "田中 四葉", "yotsuba@example.jp");
  const ledger = (await tab.get(await bookingLink(tab, `${LIST}/nophone`))).text;
  const page = (await tab.get(freeAt(ledger, 10))).text;
  assert.deepEqual(bookingFields(page), {
    name: "佐藤 花子",
    phone: "",
    email: "hanako@example.jp",
    teamName: "",
    found: "",
  });
  // 番号を入れても、同じ人のまま。その人の行に入る
  const typed = (await submit(tab, page, { do: "draft", phone: PHONE })).text;
  const { email, found } = bookingFields(typed);
  assert.deepEqual([email, found], ["hanako@example.jp", "登録済みのお客さんです。"]);
  assert.match((await submit(tab, typed, { do: "book" })).location ?? "", /done=booked/);
  assert.deepEqual(saved(app)[0], ["佐藤 花子", PHONE, "hanako@example.jp", null]);
  assert.equal(saved(app).length, 3);

  for (const id of ["none", "left", "theirs", "", "%22%3E%3Cb%3E"]) {
    const res = await tab.get(`${TOP}/schedule?customer=${id}`);
    assert.deepEqual([res.status, screen(res).notices], [200, []], id);
    assert.doesNotMatch(res.text, /お客さんの画面に戻る|田中|yotsuba|customer="/, id);
    const form = await tab.get(`${TOP}/schedule/new?court=A&date=${FRIDAY}&start=${h(11)}&customer=${id}`);
    const { name, phone, email: none } = bookingFields(form.text);
    assert.deepEqual([form.status, name, phone, none], [200, "", "", ""], id);
  }
  // コートがまだ無ければ、押せる空きが無いので、案内も出さない
  app.db.exec(`DELETE FROM "courtUse"; DELETE FROM "booking"; DELETE FROM "courtRate"; DELETE FROM "court"`);
  assert.deepEqual(screen(await tab.get(`${TOP}/schedule?customer=nophone`)).notices, []);
});

test("名前・連絡先・メンバーの期限を直せる。変えたことだけが、操作の記録に残る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  assert.doesNotMatch((await tab.get(editOf(path))).text, /メンバーから外す/);
  const changed = await save(tab, path, { name: "山田 次郎", phone: "03-1234-5678", email: "jiro@example.jp" });
  assert.equal(changed.location, `${path}?done=saved`);
  assert.deepEqual(screen(await tab.get(`${path}?done=saved`)).notices, ["info: 保存しました。"]);
  await save(tab, path, { memberUntil: UNTIL });
  assert.deepEqual(saved(app), [["山田 次郎", "0312345678", "jiro@example.jp", UNTIL]]);
  assert.match(summaryOf((await tab.get(path)).text), /・メンバー（2027年3月31日まで）$/);
  await save(tab, path, { memberUntil: "2026-12-22" });
  // 「メンバーから外す」は、期限の切れた人にも出す。期限の欄に何が入っていても、期限を空にする
  assert.match(summaryOf((await tab.get(path)).text), /・期限切れ（2026年12月22日まで）$/);
  assert.match((await tab.get(editOf(path))).text, /メンバーから外す/);
  const left = await save(tab, path, { do: "leave", memberUntil: "まちがい" });
  assert.equal(left.location, `${path}?done=left`);
  assert.deepEqual(screen(await tab.get(`${path}?done=left`)).notices, ["info: メンバーから外しました。"]);
  assert.deepEqual(saved(app), [["山田 次郎", "0312345678", "jiro@example.jp", null]]);
  await save(tab, path);
  assert.deepEqual(audit(app), [
    "customer.create / staff / s1 / t1",
    "customer.change / staff / s1 / t1 / 名前、電話番号、メールアドレス",
    "customer.change_member / staff / s1 / t1 / なし → 2027年3月31日",
    "customer.change_member / staff / s1 / t1 / 2027年3月31日 → 2026年12月22日",
    "customer.change_member / staff / s1 / t1 / 2026年12月22日 → なし",
  ]);
});

test("会員が確かめたアドレスは、スタッフには変えられない。ほかの所は直せる", async (t) => {
  const { app, tab } = await opened(t);
  addMember(app);
  const path = await add(tab, { email: EMAIL });
  app.db.exec(`UPDATE "customer" SET "userId" = 'u1'`);
  const { text } = await tab.get(editOf(path));
  assert.doesNotMatch(text, /name="email"/);
  assert.match(plain(text), new RegExp(`メールアドレス 確認済み ${EMAIL} 会員登録のアドレスです。`));
  assert.equal((await save(tab, path, { email: "other@example.jp" })).status, 400);
  await save(tab, path, { memberUntil: UNTIL });
  assert.deepEqual(saved(app), [["山田 太郎", "09012345678", EMAIL, UNTIL]]);
  // まだアドレスを確かめていない会員にも、入れられる欄は出さない
  app.db.exec(`UPDATE "customer" SET "email" = NULL`);
  const unverified = await tab.get(editOf(path));
  assert.doesNotMatch(unverified.text, /name="email"/);
  assert.match(plain(unverified.text), / メールアドレス 会員ですが、まだアドレスを確かめていません。 /);
});

test("登録なしで予約した後に会員になった人のアドレスも、スタッフには変えられない。画面を開いた後になったときも同じ", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { email: EMAIL });
  app.db.exec(`UPDATE "customer" SET "emailUsed" = 1`);
  const before = { ...fieldsOf((await tab.get(editOf(path))).text), do: "save", email: "other@example.jp" };
  addMember(app);
  const stale = await tab.post(editOf(path), before);
  assert.equal(stale.status, 400);
  for (const { text } of [stale, await tab.get(editOf(path))]) {
    assert.doesNotMatch(text, /name="email"/);
    assert.match(plain(text), new RegExp(`メールアドレス 確認済み ${EMAIL} 会員登録のアドレスです。`));
  }
  assert.equal((await save(tab, path, { email: "other@example.jp" })).status, 400);
  assert.deepEqual(saved(app), [["山田 太郎", "09012345678", EMAIL, null]]);
});

test("見ている間に情報が変わっていたら、上書きせずに、いまの内容を出す。二重に送ったときは、保存できたものとする", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  const sent = { ...fieldsOf((await tab.get(editOf(path))).text), do: "save", phone: "0312345678" };
  await save(tab, path, { memberUntil: UNTIL });
  const before = [saved(app), audit(app)];
  const stale = await tab.post(editOf(path), sent);
  const page = screen(stale);
  assert.deepEqual(
    [page.status, page.notices],
    [400, ["error: 見ている間に、お客さんの情報が変わりました。いまの内容を出したので、もう一度直してください。"]],
  );
  assert.deepEqual([page.values["phone"], page.values["memberUntil"]], ["09012345678", UNTIL]);
  assert.deepEqual([saved(app), audit(app)], before);
  // 出し直した画面からなら、保存できる
  const again = { ...fieldsOf(stale.text), do: "save", phone: "0312345678" };
  assert.equal((await tab.post(editOf(path), again)).location, `${path}?done=saved`);
  const after = [saved(app), audit(app)];
  assert.equal((await tab.post(editOf(path), again)).location, `${path}?done=saved`);
  assert.deepEqual([saved(app), audit(app)], after);
});

test("確かめてから書き込むまでの間に変わったときも、上書きしない。その間に退会した人は、見つからない", async (t) => {
  for (const [sql, status] of [
    [`UPDATE "customer" SET "phone" = '09099999999'`, 400],
    [`UPDATE "customer" SET "phone" = '', "name" = '', "email" = NULL, "memberUntil" = NULL`, 404],
  ] as const) {
    const { app, tab } = await opened(t);
    const path = await add(tab);
    const sent = { ...fieldsOf((await tab.get(editOf(path))).text), do: "save", name: "山田 次郎" };
    beforeBatch(app, "UPDATE OR IGNORE", () => app.db.exec(sql));
    assert.equal((await tab.post(editOf(path), sent)).status, status);
    assert.deepEqual(audit(app), ["customer.create / staff / s1 / t1"]);
    assert.notEqual(saved(app)[0]?.[0], "山田 次郎");
    t.mock.timers.reset();
  }
});

test("ほかの施設のお客さんは、見えず、変えられない。自分の施設でないお客さんの画面も、開けない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { email: "taro@example.jp" });
  addTenant(app, "t2", "かわ");
  addStaff(app, "s2", "other@example.jp", "t2", "owner");
  const other = await staffTab(app, "other@example.jp");
  const id = path.split("/").at(-1) ?? "";
  const before = [saved(app), audit(app)];
  const fields = { ...fieldsOf((await tab.get(editOf(path))).text), note: "x", caution: "x" };

  // ほかの施設のスタッフは、どの画面も操作も 404。自分の施設の URL に、ほかの施設のお客さんの ID を入れても 404
  const routes = (await codeRoutes()).filter((route) => route.path.startsWith("/staff/t/:id/customers"));
  assert.equal(routes.length, 11);
  const urls = routes.flatMap(({ method, path: route }) =>
    ["t1", "t2"].map((tenant) => ({
      method,
      url: route.replace(":id", tenant).replace(":customerId", id).replace(":only", "all"),
    })),
  );
  for (const { method, url } of urls.filter((v) => v.url.includes("/t1/") || v.url.includes(id))) {
    const res = await (method === "GET" ? other.get(url) : other.post(url, { ...fields, do: "save", name: "x" }));
    assert.equal(res.status, 404, `${method} ${url}`);
    assert.doesNotMatch(res.text, /山田|0901234|taro@/);
  }
  const theirs = `/staff/t/t2/customers`;
  assert.deepEqual(list((await other.get(theirs)).text), []);
  assert.deepEqual(list((await other.post(theirs, { q: "山田" })).text), []);
  assert.equal((await other.post(`${theirs}/csv/all`)).location, theirs, "書き出す人がいない");
  assert.deepEqual([saved(app), audit(app)], before);
  // 同じ人を、それぞれの施設で登録できる
  const res = await other.post(`${theirs}/new`, { ...TARO, email: "taro@example.jp" });
  assert.match(res.location ?? "", /^\/staff\/t\/t2\/customers\/[\w-]+\?done=added$/);
});

test("ログインしていない人は、お客さんの画面を開けず、送っても何も変わらない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  const before = saved(app);
  const guest = app.browser();
  assert.match((await guest.get(path)).location ?? "", /^\/staff\/login\?next=/);
  for (const url of [LIST, NEW, `${CSV}/all`, editOf(path), noteOf(path)]) {
    assert.match((await guest.get(url)).location ?? "", /^\/staff\/login\?next=/, url);
    const sent = { ...TARO, q: "山田", note: "x", caution: "x" };
    assert.match((await guest.post(url, sent)).location ?? "", /^\/staff\/login\?next=/, url);
  }
  assert.deepEqual(saved(app), before);
});
