// 画面を 1 回開くたびに、D1 に流す文の数。D1 は読んだ行の数で料金が決まり、無料プランでは、1 日の上限に届くと、だれもログインも予約もできない
import assert from "node:assert/strict";
import { test } from "node:test";
import type { App } from "./app.ts";
import { fill, span } from "./booking.ts";
import { add, enter, entryOf, opened as openedEvent, page, waitOf } from "./entries.ts";
import { create, EVENTS, make } from "./events.ts";
import { addMember, addStaff, adminTab, rows, signIn, staffTab, type Tab } from "./flows.ts";
import { h, opened, TOP } from "./ledger.ts";
import { BOOK } from "./reserve.ts";
import { choose } from "./search.ts";
import { putCustomer } from "./twins.ts";

/**
 * いまの数（下の表）から、増えてもよい数。機能を足して 1〜2 文増えるのは止めない。止めたいのは、画面に要らない文が、ライブラリや共通の処理から
 * まとめて流れること（Better Auth の、表の形の確かめは、1 つの認証で 30 文を超える）。超えたら、要る文かを確かめて、要るなら、いまの数を直す
 */
const ROOM = 5;
/** 画面のスクリプトが直接呼ぶ、認証の API */
const PASSKEY = "api/auth/passkey/generate-authenticate-options";
/** 「数字」の内訳で選ぶ期間 */
const DAYS = "2026-12-14/2026-12-20";

/** path を開いて、応答の後の処理も含めて、流れた文 */
async function queriesOf(app: App, tab: Tab, path: string) {
  await app.settle();
  const sent: string[] = [];
  app.hook.before = (sql, batch) => void sent.push(...(batch ?? [sql]));
  const { status } = await tab.get(path);
  await app.settle();
  app.hook.before = () => {};
  assert.equal(status, 200, path);
  return sent;
}

test("画面を開いても、認証の API を呼んでも、表の形を確かめる文は流れず、文の数は、いまの数から大きく増えない。会員・スタッフ・サービス管理者のどれでも同じ", async (t) => {
  const { app, tab: staff } = await opened(t);
  const [guest, member] = [app.browser(), app.browser()];
  addMember(app);
  await signIn(app, member);
  const admin = await adminTab(app);
  addStaff(app, "s2", "daihyo@example.jp", "t1", "owner");
  const owner = await staffTab(app, "daihyo@example.jp");
  const { location } = await staff.post(`${TOP}/customers/new`, { name: "佐藤 花子", phone: "0312345678" });
  const customer = location?.split("?")[0] ?? "";
  putCustomer(app.db, "twin", { phone: "0312345678" });
  const picking = `${TOP}/schedule?customer=${customer.split("/").at(-1)}`;
  const event = await make(staff);
  // 毎週まとめて作ったものは、まとまりの回を読む分だけ増える。まとめて直すか中止する画面でも、回の数では増えない
  await create(staff, { "court-B": "", "court-A": "1", weeks: "12" });
  const weekly = `${EVENTS}/${String(rows(app, "event", "id")[1]?.[0])}`;
  for (const [who, tab, pages] of [
    ["ログインしていない人", guest, { "/login": 0, "/staff/login": 0, "/admin/login": 0, "/f/umi": 4 }],
    ["会員", member, { "/mypage": 8, "/f/umi": 7, "/reservations": 5 }],
    [
      "スタッフ",
      staff,
      {
        [TOP]: 11,
        [`${TOP}/schedule`]: 8,
        [picking]: 9,
        [`${TOP}/customers`]: 6,
        [`${TOP}/customers?lapsed=1`]: 6,
        [customer]: 9,
        [`${customer}/merge/twin`]: 7,
        [`${customer}/edit`]: 6,
        [`${customer}/note`]: 6,
        [`${TOP}/stats`]: 9,
        [`${TOP}/stats/courts/${DAYS}`]: 8,
        [`${TOP}/stats/events/${DAYS}`]: 6,
        [`${TOP}/stats/cancels/${DAYS}`]: 6,
        [`${TOP}/stats/away/${DAYS}`]: 6,
      },
    ],
    [
      "スタッフのイベント",
      staff,
      { [EVENTS]: 6, [`${EVENTS}/recent`]: 6, [`${EVENTS}/ended`]: 6, [`${EVENTS}/week`]: 9 },
    ],
    [
      "スタッフの、1 つのイベント",
      staff,
      {
        [event]: 8,
        [`${event}/edit`]: 6,
        [`${event}/cancel`]: 7,
        [`${event}/message`]: 8,
        [weekly]: 9,
        [`${weekly}/edit`]: 7,
        [`${weekly}/cancel`]: 8,
        [`${weekly}/cancel?scope=after`]: 8,
      },
    ],
    ["代表者", owner, { [`${TOP}/stats/mail`]: 6 }],
    ["サービス管理者", admin, { "/admin": 2, "/admin/tenants": 3 }],
    ["認証の API", guest, { [`/${PASSKEY}`]: 3, [`/staff/${PASSKEY}`]: 3, [`/admin/${PASSKEY}`]: 3 }],
  ] as const)
    for (const [path, now] of Object.entries(pages)) {
      const sent = await queriesOf(app, tab, path);
      const name = `${who}: ${path}`;
      assert.deepEqual(
        sent.filter((sql) => /sqlite_master|sqlite_schema|pragma/i.test(sql)),
        [],
        name,
      );
      assert.ok(sent.length <= now + ROOM, `${name} で ${sent.length} 文:\n${sent.join("\n")}`);
    }
});

test("公開した施設の「今日」では、残りの作業を読まない。公開する前の代表者には、1 文だけ増える", async (t) => {
  const { app, tab: member } = await opened(t);
  addStaff(app, "s2", "daihyo@example.jp", "t1", "owner");
  addStaff(app, "s3", "gaibu@example.jp", "t1", "external");
  const tabs = {
    owner: await staffTab(app, "daihyo@example.jp"),
    member,
    external: await staffTab(app, "gaibu@example.jp"),
  };
  const counts = async () => {
    const sent = [];
    for (const [role, tab] of Object.entries(tabs)) sent.push([role, await queriesOf(app, tab, TOP)] as const);
    return new Map(sent);
  };
  const published = await counts();
  for (const [role, sent] of published) assert.ok(!sent.some((sql) => /unusedSteps|importRun/.test(sql)), role);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  for (const [role, sent] of await counts())
    assert.equal(sent.length - (published.get(role)?.length ?? 0), role === "owner" ? 1 : 0, role);
});

/** 登録なしで本人を確かめた人の読み: 確かめたアドレスと、同じアドレスの会員がいないか */
const GUEST = [/FROM "verification" WHERE "identifier" IN/, /FROM "user" WHERE lower\("email"\)/];

test("登録なしで本人を確かめた人の画面では、本人の読みは、1 回の要求に 1 回まで。フォームの無い画面では、本人を使わなければ、D1 を読まない", async (t) => {
  const { app, id } = await openedEvent(t);
  const full = await add(app, { capacity: 1, minimum: null, times: [{ ...span(h(15), h(17)), detail: "" }] });
  fill(app.db, full, 1);
  const guest = app.browser();
  await signIn(app, guest, "jiro@example.jp", "?next=%2Freservations");
  await choose(guest, { area: "13" });
  const readOnce = async (path: string) => {
    const sent = await queriesOf(app, guest, path);
    const counts = GUEST.map((sql) => sent.filter((text) => sql.test(text)).length);
    assert.ok(Math.max(...counts) <= 1, `${path}: ${counts.join("・")} 回`);
  };
  for (const path of ["/", "/court", "/place", "/f/umi", "/f/umi/events", page(id), BOOK, entryOf(id), waitOf(full)])
    await readOnce(path);
  const booked = await enter(guest, entryOf(id));
  for (const path of [booked, "/reservations", `/reservations/${booked.split("/").at(-1)}/cancel`])
    await readOnce(path);
  for (const path of ["/help/recovery", "/help/delete-account"])
    assert.deepEqual(await queriesOf(app, guest, path), [], path);
});
