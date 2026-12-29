// 施設の画面の操作の記録（/staff/t/:id/log。docs/rules.md「施設とスタッフ」の「操作の記録を残す。」）。代表者と管理者が、
// 自分の施設の記録だけを見る。担当者・ほかの施設・ログインしていない人が開けないことは test/facility-screens.test.ts も確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import { auditLogStore } from "../src/infra/db/audit-log.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { tenantStore } from "../src/infra/db/tenants.ts";
import type { App } from "./app.ts";
import { DAILY, runCron } from "./cron.ts";
import { create, filled, idOf, make, seen } from "./events.ts";
import {
  addMember,
  addStaff,
  addTenant,
  MINUTE,
  named,
  OWNER,
  press,
  pressLeave,
  rows,
  screen,
  sendOwn,
  sentBy,
  signIn,
  staffTab,
  type Tab,
  TARO,
} from "./flows.ts";
import { book, h, opened, plain, send, TOP } from "./ledger.ts";
import { book as reserve } from "./reserve.ts";
import { putCustomer } from "./twins.ts";

const LOG = `${TOP}/log`;
const STAFFING = `${TOP}/settings/staff`;
const DEVICE = "Mac・Chrome";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const BOSS: Actor = { type: "admin", id: "boss-id", device: DEVICE };

/** 記録の行（新しい順）。文と、対象の画面へのリンク */
const shown = (html: string) =>
  [...(/<ol class="entries log">(.*?)<\/ol>/s.exec(html)?.[1] ?? "").matchAll(/<li>(.*?)<\/li>/gs)].map(
    ([, row = ""]) => ({
      text: [...row.matchAll(/<(span|strong)[^>]*>(.*?)<\/\1>/gs)].map(([, , cell = ""]) => plain(cell)).join(" / "),
      href: /href="([^"]*)"/.exec(row)?.[1] ?? null,
    }),
  );
const texts = async (tab: Tab, path = LOG) => shown((await tab.get(path)).text).map(({ text }) => text);

/** 記録を直接置く（i 分前） */
function addLog({ db }: App, i: number, over: Record<string, string | null> = {}) {
  const row = {
    id: `l${i}`,
    actorId: "s1",
    actorType: "staff",
    action: "booking.create",
    targetType: "booking",
    targetId: `b${i}`,
    tenantId: "t1",
    device: DEVICE,
    detail: null,
    createdAt: new Date(Date.now() - i * MINUTE).toISOString(),
    ...over,
  };
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "auditLog" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(...Object.values(row));
}

test("代表者と管理者が、いつ・だれが・何を・対象・端末を、新しい順に見られる。対象の画面を開け、お客さんの名前と連絡先は出ない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  named(app, "s1", "山田 花子");
  tab.headers.set("user-agent", MAC);
  const path = await book(tab, {
    name: "佐藤 太郎",
    phone: "09012345678",
    known: "09012345678",
    email: "sato@example.jp",
    teamName: "はとば",
  });
  t.mock.timers.tick(MINUTE);
  await press(tab, path, "施設の都合で、0円で取り消す");
  t.mock.timers.tick(MINUTE);
  await send(tab, { do: "close", start: String(h(10)), end: String(h(12)), note: "佐藤様の大会" });
  t.mock.timers.tick(MINUTE);
  const customer = (await tab.post(`${TOP}/customers/new`, { name: "鈴木 次郎", phone: "09000000003" })).location;
  t.mock.timers.tick(MINUTE);
  const event = (await create(tab)).location;

  addStaff(app, "s2", "kanri@example.jp", "t1", "admin");
  const manager = await staffTab(app, "kanri@example.jp");
  for (const viewer of [tab, manager]) {
    const page = await viewer.get(LOG);
    assert.equal(page.status, 200);
    assert.deepEqual(shown(page.text), [
      {
        text: `2026年12月23日 14:34 / 山田 花子 / イベントを作成 / イベント Bコート 2026-12-25 19:00〜21:00 / 端末 ${DEVICE}`,
        href: event?.split("?")[0],
      },
      {
        text: `2026年12月23日 14:33 / 山田 花子 / お客さんを追加 / お客さん / 端末 ${DEVICE}`,
        href: customer?.split("?")[0],
      },
      {
        text: `2026年12月23日 14:32 / 山田 花子 / 休業を入れる / 施設 Aコート 2026-12-25 10:00〜12:00 / 端末 ${DEVICE}`,
        href: null,
      },
      {
        text: `2026年12月23日 14:31 / 山田 花子 / 予約を取り消し / 予約 施設の都合、キャンセル料 8,000円 → 0円 / 端末 ${DEVICE}`,
        href: path,
      },
      {
        text: `2026年12月23日 14:30 / 山田 花子 / 予約を入れる / 予約 Aコート 2026-12-25 19:00〜21:00 / 端末 ${DEVICE}`,
        href: path,
      },
    ]);
    assert.doesNotMatch(page.text, /佐藤|鈴木|0901234|0900000|sato@|はとば/);
  }
  for (const { href } of shown((await tab.get(LOG)).text))
    if (href !== null) assert.equal((await tab.get(href)).status, 200, href);
});

test("イベントの申し込みを、受け付け、取り消した記録からは、そのイベントの名簿の、その人の行が開く。お客さんが申し込んだことは出ない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  named(app, "s1", "山田 花子");
  tab.headers.set("user-agent", MAC);
  const path = await make(tab);
  const customer = { userId: null, email: "sato@example.jp", name: "佐藤 太郎", phone: "09012345678" };
  const entry = { event: await seen(app, idOf(path)), customer, counts: { general: 2 }, price: 3000, fees: [] };
  const guest: Actor = { type: "guest", id: "", device: DEVICE };
  assert.ok(await entryStore(app.bindings.DB).add("t1", entry, { actor: guest, detail: "2 人" }, () => null));
  const id = String(rows(app, "eventEntry", "id")[0]?.[0]);
  t.mock.timers.setTime(Date.parse("2026-12-25T10:30:00.000Z"));
  await press(tab, path, "受付");
  t.mock.timers.tick(MINUTE);
  await press(tab, `${path}/entries/${id}/cancel`, "施設の都合で取り消す");
  const { text } = await tab.get(LOG);
  assert.deepEqual(shown(text).slice(0, 2), [
    {
      text: `2026年12月25日 19:31 / 山田 花子 / 申し込みを取り消し / イベントの申し込み 施設の都合、キャンセル料 0円 / 端末 ${DEVICE}`,
      href: `${path}#e-${id}`,
    },
    {
      text: `2026年12月25日 19:30 / 山田 花子 / 申し込みの受付の状態を変更 / イベントの申し込み 受付済み / 端末 ${DEVICE}`,
      href: `${path}#e-${id}`,
    },
  ]);
  assert.equal(shown(text).length, 3, "あとの 1 つは、イベントの作成");
  assert.doesNotMatch(text, /佐藤|0901234|sato@/);
  assert.match((await tab.get(path)).text, new RegExp(`<li id="e-${id}"`));
});

test("設定のタブの最後に「操作の記録」が並び、開くと、メニューの「設定」とそのタブに印が付く。担当者は開けない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const tabs = (html: string) =>
    [
      ...(/<nav class="tabs"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? "").matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g),
    ].map(([, href, label]) => `${href} ${label}`);
  const settings = tabs((await tab.get(`${TOP}/settings`)).text);
  assert.deepEqual(settings.slice(-2), [`${STAFFING} スタッフ`, `${LOG} 操作の記録`]);
  const { text } = await tab.get(LOG);
  assert.deepEqual(tabs(text), settings);
  assert.deepEqual(
    [...text.matchAll(/aria-current="page">([^<]*)</g)].map((m) => m[1]),
    ["その他", "操作の記録"],
  );
  assert.match(text, /<p>記録はありません。<\/p>/);

  addStaff(app, "s2", "tanto@example.jp", "t1", "member");
  const refused = await (await staffTab(app, "tanto@example.jp")).get(LOG);
  assert.equal(refused.status, 403);
  assert.equal(screen(refused).heading, "この画面は使えません");
});

test("スタッフと招待は、だれのことかが分かるように出す。解除した人も名前で、アカウントが無ければ、分からないと出す", async (t) => {
  const { app, tab } = await opened(t, "owner");
  named(app, "s1", "山田 花子");
  tab.headers.set("user-agent", MAC);
  addStaff(app, "s2", "ken@example.jp", "t1", "member");
  named(app, "s2", "鈴木 健");
  const did = async (path: string, form: Record<string, string> = {}) => {
    assert.match((await tab.post(`${STAFFING}${path}`, form)).location ?? "", /done=(?!refused)/, path);
    t.mock.timers.tick(1000);
  };
  const invited = () => String(rows(app, "tenantInvitation", "id").at(-1)?.[0]);
  await did("/invite", { email: "new@example.jp", role: "member" });
  await did(`/invitations/${invited()}/cancel`);
  await did("/members/s2-t1/role", { role: "admin" });
  await did("/members/s2-t1/remove");
  await did("/invite", { email: "ken@example.jp", role: "admin" });
  const what = async () => (await texts(tab)).map((text) => text.split(" / ").slice(1, 4).join(" / "));
  assert.deepEqual(await what(), [
    "山田 花子 / スタッフを招待 / ken@example.jp（管理者）",
    "山田 花子 / スタッフを解除 / 鈴木 健",
    "山田 花子 / スタッフの役割を変更 / 鈴木 健",
    "山田 花子 / スタッフの招待を取り消し / new@example.jp（担当者）",
    "山田 花子 / スタッフを招待 / new@example.jp（担当者）",
  ]);

  const ken = await staffTab(app, "ken@example.jp");
  assert.match((await sendOwn(ken, `/staff/invitations/${invited()}/accept`)).location ?? "", /done=joined/);
  assert.equal((await what())[0], "山田 花子 / スタッフを招待 / 鈴木 健（管理者）", "参加したら、名前で出す");

  // 解除された人が、いたときに行った操作
  addLog(app, 1, { actorId: "s2" });
  addLog(app, 2, { actorId: "gone", action: "staff.remove", targetType: "staff", targetId: "gone" });
  addLog(app, 3, { action: "staff.invite", targetType: "invitation", targetId: "gone" });
  addLog(app, 4, { targetId: "s2" });
  assert.deepEqual((await what()).slice(-4), [
    "鈴木 健 / 予約を入れる / 予約",
    "（名前の分からないスタッフ） / スタッフを解除 / （名前の分からないスタッフ）",
    "山田 花子 / スタッフを招待 / 招待",
    "山田 花子 / 予約を入れる / 予約",
  ]);
});

test("外れたスタッフの名前は、自動の削除を動かしていても、記録が残る 1 年の間は出る。記録が消えると、その人の情報も消える", async (t) => {
  const { app, tab } = await opened(t, "owner");
  app.bindings.config.autoErase = "on";
  t.mock.method(console, "log", () => {});
  addStaff(app, "s2", "ken@example.jp", "t1", "member");
  named(app, "s2", "鈴木 健");
  // 1 年より前から使っていない人を、今日解除する。前の日の操作の記録もある
  app.db.exec(`UPDATE "staffUser" SET "lastLoginAt" = '2025-01-01T00:00:00.000Z' WHERE "id" = 's2'`);
  addLog(app, 24 * 60, { actorId: "s2" });
  assert.match((await tab.post(`${STAFFING}/members/s2-t1/remove`)).location ?? "", /done=removed/);
  /** days 日たった夜の処理の後の、記録に出る人と、残っているスタッフ */
  const after = async (days: number) => {
    t.mock.timers.tick(days * 24 * 60 * MINUTE);
    await runCron(app, DAILY, Date.now());
    const lines = await texts(await staffTab(app, OWNER));
    return [lines.map((text) => text.split(" / ").slice(1, 4).join(" / ")), rows(app, "staffUser", "id").flat()];
  };
  const removed = "（名前の分からないスタッフ） / スタッフを解除 / 鈴木 健";
  const did = "鈴木 健 / 予約を入れる / 予約";
  assert.deepEqual(await after(1), [
    [removed, did],
    ["s1", "s2"],
  ]);
  assert.deepEqual(await after(363), [
    [removed, did],
    ["s1", "s2"],
  ]);
  assert.deepEqual(await after(1), [[removed], ["s1", "s2"]]);
  assert.deepEqual(await after(1), [[], ["s1"]]);
});

test("招待したアドレスの人が、ほかの施設のスタッフでも、この施設に参加するまで、名前もアカウントがあることも分からない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addTenant(app, "t2", "やま");
  addStaff(app, "s2", "yama@example.jp", "t2", "owner");
  named(app, "s2", "隣 四郎");
  const invitee = async () => {
    const { text } = await tab.get(LOG);
    assert.doesNotMatch(text, /隣 四郎/);
    return shown(text).map((row) => row.text.split(" / ").slice(2, 4).join(" "));
  };
  await tab.post(`${STAFFING}/invite`, { email: "yama@example.jp", role: "member" });
  assert.deepEqual(await invitee(), ["スタッフを招待 yama@example.jp（担当者）"]);
  t.mock.timers.tick(1000);
  await tab.post(`${STAFFING}/invitations/${String(rows(app, "tenantInvitation", "id")[0]?.[0])}/cancel`);
  assert.deepEqual(await invitee(), [
    "スタッフの招待を取り消し yama@example.jp（担当者）",
    "スタッフを招待 yama@example.jp（担当者）",
  ]);
});

test("お客さんが退会したか、ほかの行とまとまって行が無くなると、その人の記録はリンクにならない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  named(app, "s1", "山田 花子");
  const add = async (name: string, email = "") => {
    t.mock.timers.tick(MINUTE);
    const { location } = await tab.post(`${TOP}/customers/new`, { name, phone: "09000000003", email });
    return location?.split("?")[0] ?? assert.fail(name);
  };
  addMember(app);
  const other = "jiro@example.jp";
  addMember(app, { id: "u2", email: other, phoneNumber: null });
  /** 会員 u2 の行。u2 がアドレスを変えると、変えた先のアドレスの行がここにまとまる */
  putCustomer(app.db, "二郎の行", { userId: "u2", email: other, phone: "" });

  const kept = await add("鈴木 残る");
  await add("鈴木 退会", TARO);
  const twin = await add("鈴木 重複");
  await add("鈴木 移る", "moved@example.jp");
  /** お客さんを足した記録の、対象とリンク（新しい順） */
  const added = async () => {
    const { text } = await tab.get(LOG);
    assert.doesNotMatch(text, /鈴木|0900000|@example/);
    return shown(text)
      .filter((row) => row.text.includes("お客さんを追加"))
      .map((row) => [row.text.split(" / ")[3], row.href]);
  };
  const before = await added();
  assert.deepEqual(
    before.map(([target, href]) => [target, typeof href]),
    Array.from({ length: 4 }, () => ["お客さん", "string"]),
  );

  const member = app.browser();
  await signIn(app, member);
  assert.equal((await pressLeave(member)).location, "/login?done=deleted");
  const merge = `${kept}/merge/${idOf(twin)}`;
  const { text: pair } = await tab.get(merge);
  assert.equal((await tab.post(merge, { ...filled(pair, merge), ...sentBy(pair) })).location, `${kept}?done=merged`);
  app.db.exec(`UPDATE "user" SET "email" = 'moved@example.jp' WHERE "id" = 'u2'`);
  assert.deepEqual(await added(), [
    ["お客さん", null],
    ["お客さん", null],
    ["お客さん", null],
    ["お客さん", kept],
  ]);
  for (const { href } of shown((await tab.get(LOG)).text))
    if (href !== null) assert.equal((await tab.get(href)).status, 200, href);
});

test("もういないお客さんの番号は、1 日たった記録から、毎日の掃除で消え、種類だけが出て、リンクにならない。いまいる人の番号と、まとめた記録の「消えたほうの番号」は、その人がいる間は残る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  named(app, "s1", "山田 花子");
  const add = async (name: string, email = "") => {
    t.mock.timers.tick(MINUTE);
    const { location } = await tab.post(`${TOP}/customers/new`, { name, phone: "09000000003", email });
    return location?.split("?")[0] ?? assert.fail(name);
  };
  addMember(app);
  const [kept, twin] = [await add("鈴木 残る"), await add("鈴木 重複")];
  await add("鈴木 退会", TARO);
  const note = await tab.get(`${kept}/note`);
  const written = { ...filled(note.text, `${kept}/note`), ...sentBy(note.text), note: "左利き" };
  t.mock.timers.tick(MINUTE);
  assert.equal((await tab.post(`${kept}/note`, written)).location, `${kept}?done=noted`);
  const merge = `${kept}/merge/${idOf(twin)}`;
  const { text: pair } = await tab.get(merge);
  t.mock.timers.tick(MINUTE);
  assert.equal((await tab.post(merge, { ...filled(pair, merge), ...sentBy(pair) })).location, `${kept}?done=merged`);
  const member = app.browser();
  await signIn(app, member);
  assert.equal((await pressLeave(member)).location, "/login?done=deleted");

  /** お客さんへの操作の記録（古い順）: 操作・対象の番号・内容 */
  const saved = () =>
    rows(app, "auditLog", "targetType", "action", "targetId", "detail").flatMap(([type, ...row]) =>
      type === "customer" ? [row] : [],
    );
  const id = idOf(kept);
  const before = saved();
  const [, , [, leaver] = []] = before;
  assert.deepEqual(before, [
    ["customer.create", id, null],
    ["customer.create", idOf(twin), null],
    ["customer.create", leaver, null],
    ["customer.change", id, "メモ"],
    ["customer.merge", id, `消えたほうの ID ${idOf(twin)}`],
  ]);
  const nextDay = async () => {
    t.mock.timers.tick(24 * 60 * MINUTE + 1);
    await runCron(app, DAILY);
    return saved();
  };
  await runCron(app, DAILY);
  assert.deepEqual(saved(), before, "1 日たっていない");
  const merged = [before[0], ["customer.create", "", null], ["customer.create", "", null], ...before.slice(3)];
  assert.deepEqual(await nextDay(), merged);

  /** 画面に出る、お客さんへの操作の、対象と内容と、リンク（古い順） */
  const seenRows = async () =>
    shown((await (await staffTab(app, OWNER)).get(LOG)).text)
      .filter(({ text }) => text.includes(" / お客さん"))
      .map(({ text, href }) => [text.split(" / ")[3], href])
      .toReversed();
  assert.deepEqual(await seenRows(), [
    ["お客さん", kept],
    ["お客さん", null],
    ["お客さん", null],
    ["お客さん メモ", kept],
    [`お客さん 消えたほうの ID ${idOf(twin)}`, kept],
  ]);

  // まとめて残った人も消えたら、消えたほうの番号も消す
  app.db.exec('DELETE FROM "customer"');
  assert.deepEqual(await nextDay(), [
    ["customer.create", "", null],
    ["customer.create", "", null],
    ["customer.create", "", null],
    ["customer.change", "", "メモ"],
    ["customer.merge", "", null],
  ]);
  assert.deepEqual(await seenRows(), [
    ["お客さん", null],
    ["お客さん", null],
    ["お客さん", null],
    ["お客さん メモ", null],
    ["お客さん", null],
  ]);
});

test("続けてまとめても、まとめた記録の「消えたほうの番号」は、残った人の記録として、その人がいる間は残る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const add = async (name: string) => {
    t.mock.timers.tick(MINUTE);
    const { location } = await tab.post(`${TOP}/customers/new`, { name, phone: "09000000003" });
    return location?.split("?")[0] ?? assert.fail(name);
  };
  const [first, second, third] = [await add("鈴木 一"), await add("鈴木 二"), await add("鈴木 三")];
  for (const [kept, gone] of [
    [second, first],
    [third, second],
  ] as const) {
    const merge = `${kept}/merge/${idOf(gone)}`;
    const { text } = await tab.get(merge);
    t.mock.timers.tick(MINUTE);
    assert.equal((await tab.post(merge, { ...filled(text, merge), ...sentBy(text) })).location, `${kept}?done=merged`);
  }
  /** まとめた記録の、対象の番号と内容（古い順） */
  const merged = () =>
    rows(app, "auditLog", "action", "targetId", "detail").flatMap(([action, ...row]) =>
      action === "customer.merge" ? [row] : [],
    );
  const nextDay = async () => {
    t.mock.timers.tick(24 * 60 * MINUTE + 1);
    await runCron(app, DAILY);
    return merged();
  };
  const gone = [first, second].map((path) => [idOf(third), `消えたほうの ID ${idOf(path)}`]);
  assert.deepEqual([merged(), await nextDay()], [gone, gone]);
  app.db.exec(`DELETE FROM "customer" WHERE "id" = '${idOf(third)}'`);
  assert.deepEqual(await nextDay(), [
    ["", null],
    ["", null],
  ]);
});

test("サービス管理者がその施設に行った操作は、「運営」として出る。だれかと、理由は、HTML にも入れない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?)',
    )
    .run(BOSS.id, "管理 太郎", "boss@example.jp", now, now);
  const store = tenantStore(app.bindings.DB);
  const after = (minutes: number) => new Date(Date.now() + minutes * MINUTE);
  assert.ok(await store.invite("t1", "daihyo@example.jp", BOSS, after(1)));
  assert.ok(await store.cancelInvite("t1", String(rows(app, "tenantInvitation", "id")[0]?.[0]), BOSS, after(2)));
  assert.ok(await store.setDisabled("t1", true, BOSS, after(3)));
  assert.ok(await store.setDisabled("t1", false, BOSS, after(4)));
  addLog(app, 0, {
    actorType: "admin",
    action: "tenant.create",
    targetType: "tenant",
    targetId: "t1",
    reason: "問い合わせ 1234",
  });
  const { text } = await tab.get(LOG);
  assert.deepEqual(
    shown(text).map((row) => row.text.split(" / ").slice(1).join(" / ")),
    ["施設を再開", "施設を停止", "施設の招待を取り消し", "施設の代表者を招待", "施設を作成"].map(
      (action) => `運営 / ${action} / 施設 / 端末 ${DEVICE}`,
    ),
  );
  assert.doesNotMatch(text, /boss|管理 太郎|\b1234\b|daihyo/);

  // 新しく作った施設の記録には、作ったところから残る。サービス管理者の番号がスタッフと同じでも、そのスタッフの名前は読まない
  named(app, "s1", "山田 花子");
  const id = await store.create({ name: "やま", review: false }, { ...BOSS, id: "s1" });
  assert.deepEqual(
    (await auditLogStore(app.bindings.DB).ofTenant(id, 1)).entries.map((e) => [e.action, e.actor, e.targetId]),
    [["施設を作成", null, id]],
  );
});

test("ほかの施設の記録と、会員がネットで行った操作は出ない。その予約をスタッフが取り消した記録は出る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  named(app, "s1", "山田 花子");
  tab.headers.set("user-agent", MAC);
  addMember(app);
  const member = app.browser();
  await signIn(app, member);
  await reserve(member);
  assert.equal(rows(app, "booking", "id").length, 1);
  assert.deepEqual(await texts(tab), []);
  await press(tab, `${TOP}/bookings/${String(rows(app, "booking", "id")[0]?.[0])}`, "施設の都合で、0円で取り消す");
  assert.deepEqual(
    (await texts(tab)).map((text) => text.split(" / ").slice(1, 3)),
    [["山田 花子", "予約を取り消し"]],
  );

  addTenant(app, "t2", "やま");
  addStaff(app, "s2", "yama@example.jp", "t2", "owner");
  const other = await staffTab(app, "yama@example.jp");
  assert.equal((await other.get(LOG)).status, 404);
  assert.deepEqual(await texts(other, "/staff/t/t2/log"), []);
  const mine = await tab.get(LOG);
  await other.post("/staff/t/t2/customers/new", { name: "鈴木 次郎", phone: "09000000003" });
  assert.equal((await texts(other, "/staff/t/t2/log")).length, 1);
  assert.equal((await tab.get(LOG)).text, mine.text, "うみの画面は変わらない");
});

test("50 件ずつ出し、前と新しい記録へ進める。同じ時刻の記録は、後に残したものが上に出る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  for (let i = 0; i < 50; i++) addLog(app, i);
  const targets = (html: string) => shown(html).map(({ href }) => href?.split("/").at(-1));
  const links = (html: string) =>
    [...html.matchAll(/<p><a href="([^"]*)">(.*?)<\/a><\/p>/g)].map(([, href, text]) => `${href} ${text}`);
  const full = (await tab.get(LOG)).text;
  assert.deepEqual([targets(full).length, links(full)], [50, []], "ちょうど 50 件なら、続きは無い");
  addLog(app, 50);
  addLog(app, 51, { createdAt: new Date(Date.now() - 50 * MINUTE).toISOString() });
  const first = (await tab.get(LOG)).text;
  assert.deepEqual(
    targets(first),
    Array.from({ length: 50 }, (_, i) => `b${i}`),
  );
  assert.deepEqual(links(first), [`${LOG}?page=2 前の記録`]);
  const second = (await tab.get(`${LOG}?page=2`)).text;
  assert.deepEqual(targets(second), ["b51", "b50"]);
  assert.deepEqual(links(second), [`${LOG}?page=1 新しい記録`]);
  for (const wrong of ["0", "-1", "x", "1.5"])
    assert.deepEqual(targets((await tab.get(`${LOG}?page=${wrong}`)).text), targets(first), wrong);
});

test("記録は、施設を消しても残る", async (t) => {
  const { app } = await opened(t, "owner");
  app.db.exec('DELETE FROM "auditLog"');
  addTenant(app, "t2", "やま");
  addLog(app, 0, { tenantId: "t2" });
  app.db.exec(`DELETE FROM "tenant" WHERE "id" = 't2'`);
  assert.deepEqual(rows(app, "auditLog", "id"), [["l0"]]);
});

test("施設ごとの記録は、索引を使って新しい順に読む（並べ替えのために、全部を読まない）", async (t) => {
  const { app } = await opened(t, "owner");
  const sent: string[] = [];
  app.hook.before = (sql) => {
    sent.push(sql);
  };
  await auditLogStore(app.bindings.DB).ofTenant("t1", 1);
  const plan = app.db
    .prepare(`EXPLAIN QUERY PLAN ${sent.join(";")}`)
    .all("t1", 51, 0)
    .map((r) => String(r["detail"]));
  assert.equal(plan[0], "SEARCH l USING INDEX auditLog_tenantId_createdAt_idx (tenantId=?)");
  assert.deepEqual(
    plan.filter((step) => !step.startsWith("SEARCH ")),
    [],
  );
});
