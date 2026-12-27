// お客さんの画面（src/features/customers）。見分け方と DB は test/customer-member-db.test.ts、料金の決まりは test/booking.test.ts。
// 決まりは docs/booking-staff.md「お客さんとメンバー」
import assert from "node:assert/strict";
import { test } from "node:test";
import { type App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import { addMember, addStaff, addTenant, press, rows, screen, staffTab, TARO as EMAIL, type Tab } from "./flows.ts";
import { book, names, opened, plain, TOP } from "./ledger.ts";
import { codeRoutes } from "./routes.ts";

const LIST = `${TOP}/customers`;
const NEW = `${LIST}/new`;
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
/** 1 人の画面を開いて、欄を直して送る */
async function save(tab: Tab, path: string, over: Record<string, string> = {}) {
  const { text } = await tab.get(path);
  return tab.post(path, { ...fieldsOf(text), do: "save", ...over });
}
const unescape = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
/** 画面の欄を、そのまま送る値 */
const fieldsOf = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<input [^>]*name="(\w+)"[^>]*value="([^"]*)"/g)].map(
      ([, name = "", value = ""]) => [name, unescape(value)] as const,
    ),
  );
const saved = (app: App) => rows(app, "customer", "name", "phone", "email", "memberUntil");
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
  const current = (html: string) => names(html, /<a href="([^"]*)" aria-current="page">/g);
  for (const role of ["owner", "admin"]) {
    addStaff(app, role, `t1-${role}@example.jp`, "t1", role);
    const other = await staffTab(app, `t1-${role}@example.jp`);
    for (const url of [LIST, NEW, path]) assert.equal((await other.get(url)).status, 200, `${role} ${url}`);
  }
  for (const url of [LIST, NEW, path]) assert.deepEqual(current((await tab.get(url)).text), [LIST], url);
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

test("一覧も、さがした結果も、50 人まで出して、ほかにもいることを知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const insert = app.db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, 't1', '山田', ?, 'x')`,
  );
  for (let i = 0; i < 50; i++) insert.run(`c${i}`, `090${i}`);
  const count = (html: string) => list(html).length;
  const all = async () => (await tab.get(LIST)).text;
  const found = async () => (await search(tab, "山田")).text;
  assert.deepEqual([count(await all()), lead(await all())], [50, "予約か登録の新しい順に出しています。"]);
  assert.match(lead(await found()), /^「山田」が入っているお客さんは、50 人です。/);
  insert.run("c50", "09050");
  assert.deepEqual([count(await all()), count(await found())], [50, 50]);
  assert.match(
    lead(await all()),
    /^予約か登録の新しい順に、50 人まで出しています。ほかの人は、上の欄でさがしてください。/,
  );
  assert.match(lead(await found()), /^「山田」が入っているお客さんを、50 人まで出しています。/);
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
  assert.match(lead(many), /^今月で期限が切れるメンバーを、50 人まで出しています。期限を直すと、続きの人が出ます。/);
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
  assert.deepEqual(page.values, {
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

test("名前・連絡先・メンバーの期限を直せる。変えたことだけが、操作の記録に残る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  assert.doesNotMatch((await tab.get(path)).text, /メンバーから外す/);
  const changed = await save(tab, path, { name: "山田 次郎", phone: "03-1234-5678", email: "jiro@example.jp" });
  assert.equal(changed.location, `${path}?done=saved`);
  assert.deepEqual(screen(await tab.get(`${path}?done=saved`)).notices, ["info: 保存しました。"]);
  await save(tab, path, { memberUntil: UNTIL });
  assert.deepEqual(saved(app), [["山田 次郎", "0312345678", "jiro@example.jp", UNTIL]]);
  assert.match((await tab.get(path)).text, /<p>メンバー（2027年3月31日まで）<\/p>/);
  await save(tab, path, { memberUntil: "2026-12-22" });
  // 「メンバーから外す」は、期限の切れた人にも出す。期限の欄に何が入っていても、期限を空にする
  assert.match((await tab.get(path)).text, /<p>期限切れ（2026年12月22日まで）<\/p>.*メンバーから外す/s);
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
  const { text } = await tab.get(path);
  assert.doesNotMatch(text, /name="email"/);
  assert.match(plain(text), new RegExp(`メールアドレス 確認済み ${EMAIL} 会員登録のアドレスです。`));
  assert.equal((await save(tab, path, { email: "other@example.jp" })).status, 400);
  await save(tab, path, { memberUntil: UNTIL });
  assert.deepEqual(saved(app), [["山田 太郎", "09012345678", EMAIL, UNTIL]]);
  // まだアドレスを確かめていない会員にも、入れられる欄は出さない
  app.db.exec(`UPDATE "customer" SET "email" = NULL`);
  const unverified = await tab.get(path);
  assert.doesNotMatch(unverified.text, /name="email"/);
  assert.match(plain(unverified.text), / メールアドレス 会員ですが、まだアドレスを確かめていません。 /);
});

test("登録なしで予約した後に会員になった人のアドレスも、スタッフには変えられない。画面を開いた後になったときも同じ", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab, { email: EMAIL });
  app.db.exec(`UPDATE "customer" SET "emailUsed" = 1`);
  const before = { ...fieldsOf((await tab.get(path)).text), do: "save", email: "other@example.jp" };
  addMember(app);
  const stale = await tab.post(path, before);
  assert.equal(stale.status, 400);
  for (const { text } of [stale, await tab.get(path)]) {
    assert.doesNotMatch(text, /name="email"/);
    assert.match(plain(text), new RegExp(`メールアドレス 確認済み ${EMAIL} 会員登録のアドレスです。`));
  }
  assert.equal((await save(tab, path, { email: "other@example.jp" })).status, 400);
  assert.deepEqual(saved(app), [["山田 太郎", "09012345678", EMAIL, null]]);
});

test("見ている間に情報が変わっていたら、上書きせずに、いまの内容を出す。二重に送ったときは、保存できたものとする", async (t) => {
  const { app, tab } = await opened(t);
  const path = await add(tab);
  const sent = { ...fieldsOf((await tab.get(path)).text), do: "save", phone: "0312345678" };
  await save(tab, path, { memberUntil: UNTIL });
  const before = [saved(app), audit(app)];
  const stale = await tab.post(path, sent);
  const page = screen(stale);
  assert.deepEqual(
    [page.status, page.notices],
    [400, ["error: 見ている間に、お客さんの情報が変わりました。いまの内容を出したので、もう一度直してください。"]],
  );
  assert.deepEqual([page.values["phone"], page.values["memberUntil"]], ["09012345678", UNTIL]);
  assert.deepEqual([saved(app), audit(app)], before);
  // 出し直した画面からなら、保存できる
  const again = { ...fieldsOf(stale.text), do: "save", phone: "0312345678" };
  assert.equal((await tab.post(path, again)).location, `${path}?done=saved`);
  const after = [saved(app), audit(app)];
  assert.equal((await tab.post(path, again)).location, `${path}?done=saved`);
  assert.deepEqual([saved(app), audit(app)], after);
});

test("確かめてから書き込むまでの間に変わったときも、上書きしない。その間に退会した人は、見つからない", async (t) => {
  for (const [sql, status] of [
    [`UPDATE "customer" SET "phone" = '09099999999'`, 400],
    [`UPDATE "customer" SET "phone" = '', "name" = '', "email" = NULL, "memberUntil" = NULL`, 404],
  ] as const) {
    const { app, tab } = await opened(t);
    const path = await add(tab);
    const sent = { ...fieldsOf((await tab.get(path)).text), do: "save", name: "山田 次郎" };
    beforeBatch(app, "UPDATE OR IGNORE", () => app.db.exec(sql));
    assert.equal((await tab.post(path, sent)).status, status);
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
  const fields = fieldsOf((await tab.get(path)).text);

  // ほかの施設のスタッフは、どの画面も操作も 404。自分の施設の URL に、ほかの施設のお客さんの ID を入れても 404
  const routes = (await codeRoutes()).filter((route) => route.path.startsWith("/staff/t/:id/customers"));
  assert.equal(routes.length, 6);
  const urls = routes.flatMap(({ method, path: route }) =>
    ["t1", "t2"].map((tenant) => ({ method, url: route.replace(":id", tenant).replace(":customerId", id) })),
  );
  for (const { method, url } of urls.filter((v) => v.url.includes("/t1/") || v.url.includes(id))) {
    const res = await (method === "GET" ? other.get(url) : other.post(url, { ...fields, do: "save", name: "x" }));
    assert.equal(res.status, 404, `${method} ${url}`);
    assert.doesNotMatch(res.text, /山田|0901234|taro@/);
  }
  const theirs = `/staff/t/t2/customers`;
  assert.deepEqual(list((await other.get(theirs)).text), []);
  assert.deepEqual(list((await other.post(theirs, { q: "山田" })).text), []);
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
  for (const url of [LIST, NEW, path]) {
    assert.match((await guest.get(url)).location ?? "", /^\/staff\/login\?next=/, url);
    assert.match((await guest.post(url, { ...TARO, q: "山田" })).location ?? "", /^\/staff\/login\?next=/, url);
  }
  assert.deepEqual(saved(app), before);
});
