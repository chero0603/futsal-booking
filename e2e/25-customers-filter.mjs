// e2e の項目: スタッフが、お客さんを札で絞り込み、文字と組み合わせ、代表者が、その人たちだけを CSV に書き出す。scripts/e2e.mjs が順に読む。
// 場合分け（続きのページ・10 分を過ぎたとき・役割ごと・分けたファイル）は test/customer-screens.test.ts、CSV の決まりは test/csv.test.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addFacility, fits, openAs, openCourts, PHONE, press, WIDE } from "./facility.mjs";
import { B, db, q } from "./harness.mjs";
import { step } from "./helpers.mjs";

const OWNER = "kishi-owner@example.com";
const STAFF = "kishi-member@example.com";
addFacility("kishi", "きしフットサル", [
  { email: OWNER, role: "owner" },
  { email: STAFF, role: "member" },
]);
openCourts("kishi", ["A"]);

const browser = await chromium.launch();
await step("札で絞り込み、文字と組み合わせ、絞り込んだ人だけを CSV に書き出せる", async () => {
  const today = dateOf(new Date());
  const people = [
    ["岸 一郎", "0312345678", { until: today, caution: "", ago: 0 }],
    ["岸 二郎", "09000000002", { until: addDays(today, 60), caution: "", ago: 70 }],
    ["浜 三郎", "09000000003", { until: null, caution: "声が大きい", ago: 70 }],
  ];
  for (const [i, [name, phone, { until, caution, ago }]] of people.entries()) {
    const id = `kishi-${i}`;
    db.prepare(
      `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "memberUntil", "caution", "createdAt")
       VALUES (?, 'kishi', ?, ?, ?, ?, ?)`,
    ).run(id, name, phone, until, caution, new Date(Date.now() - i * 1000).toISOString());
    db.prepare(
      `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName",
         "showName", "code", "status", "createdAt")
       VALUES (?, 'kishi', 'kishi-A', ?, ?, ?, 'general', 8000, '[]', '', 0, ?, 'arrived', '')`,
    ).run(
      id,
      id,
      ...[10 + i, 11 + i].map((hour) => timeOf(addDays(today, -ago), hour * 60).toISOString()),
      `7990000${i}`,
    );
  }
  // 会員でなく、長く使っていない人
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES ('kishi-3', 'kishi', '沖 四郎', '09000000004', '2020-01-01T00:00:00.000Z')`,
  ).run();
  const list = "/staff/t/kishi/customers";
  const { page: phone } = await openAs(browser, OWNER, { ...PHONE, viewport: { width: 390, height: 844 } });
  const names = () => phone.locator(".people a").allInnerTexts();
  /** 札を押し、選ばれるのを待つ */
  async function pick(label, query) {
    await press(phone, label);
    await phone.locator(".picks [aria-current=true]", { hasText: label }).waitFor();
    assert.equal(phone.url(), B + list + query);
    await fits(phone);
  }
  await phone.goto(B + list);
  await phone.getByRole("button", { name: "全員（4 人）を、CSV に書き出す" }).waitFor();
  for (const [label, query, expected] of [
    ["注意あり", "?caution=1", ["浜 三郎"]],
    ["60 日来ていない", "?lapsed=1", ["岸 二郎", "浜 三郎"]],
    ["今月で期限が切れる", "?expiring=1", ["岸 一郎"]],
    ["30 日以内に消える", "?erasing=1", ["沖 四郎"]],
    ["メンバー", "?member=1", ["岸 一郎", "岸 二郎"]],
  ]) {
    await pick(label, query);
    assert.deepEqual(await names(), expected, label);
  }

  // 文字と組み合わせる。文字は、URL に残さない
  await phone.getByLabel("名前・電話番号・メールアドレス").fill("一郎");
  await press(phone, "さがす");
  await phone.getByText("メンバーのうち、「一郎」が入っている人は、1 人です。").waitFor();
  assert.deepEqual([await names(), phone.url()], [["岸 一郎"], B + list]);
  const [file] = await Promise.all([phone.waitForEvent("download"), press(phone, "この 1 人を、CSV に書き出す")]);
  assert.equal(file.suggestedFilename(), `okyakusan-${today}.csv`);
  const csv = await readFile(await file.path(), "utf8");
  assert.ok(csv.startsWith("\uFEFF"), "Excel で文字化けしない印");
  assert.match(csv, /岸 一郎.*"=""0312345678""".*\r\n/);
  assert.doesNotMatch(csv, /二郎|三郎|四郎/);
  assert.deepEqual(
    q(`SELECT "action", "detail" FROM "auditLog" WHERE "tenantId" = 'kishi' AND "action" = 'customer.export'`).map(
      (v) => ({ ...v }),
    ),
    [{ action: "customer.export", detail: "メンバーのうち、さがした人、1 人" }],
  );
  // 札を外しても、文字は残る
  await press(phone, "メンバー");
  await phone.getByText("「一郎」が入っているお客さんは、1 人です。").waitFor();
  await phone.setViewportSize({ width: 320, height: 640 });
  await fits(phone);

  const { page: clerk } = await openAs(browser, STAFF, WIDE);
  await clerk.goto(`${B}${list}?member=1`);
  await clerk.getByText("メンバーは、2 人です。").waitFor();
  assert.equal(await clerk.getByText("CSV").count(), 0);
});
await browser.close();
