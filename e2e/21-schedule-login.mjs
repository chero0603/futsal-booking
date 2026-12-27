// e2e の項目: 会員が開いているスケジュール表の裏の取り直しと、ログインの期限（src/http/session.ts の getSession）。ブラウザが要求に付ける印で
// 見分けるので、実際のブラウザで確かめる。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { openPage } from "./browser.mjs";
import { addFacility, openCourts, wait, WIDE } from "./facility.mjs";
import { B, db, one, userId } from "./harness.mjs";
import { Client, step, UA } from "./helpers.mjs";

const EMAIL = "schedule.member@example.com";
const PAGE = `${B}/f/toki`;
addFacility("toki", "ときフットサル");
openCourts("toki", ["A"]);
const client = new Client(UA.windows);
await client.signUpByEmail(EMAIL, "表を見る人");

const browser = await chromium.launch();
await step(
  "会員が開いている表を、裏で取り直しても、ログインの期限も Cookie も延びない。次に画面を開くと延びる",
  async () => {
    const page = await openPage(browser, WIDE, client);
    const context = page.context();
    const cookie = async () =>
      (await context.cookies()).find(({ name }) => name === "better-auth.session_token")?.expires;
    const id = userId(EMAIL);
    const expiresAt = () => one('SELECT "expiresAt" FROM "session" WHERE "userId" = ?', id).expiresAt;
    await page.clock.install();
    await page.goto(PAGE);
    // 開いた後に、最後に延びてから 2 日たった
    const [updated, expires] = [-2, 58].map((n) => new Date(Date.now() + n * 86_400_000).toISOString());
    db.prepare('UPDATE "session" SET "updatedAt" = ?, "expiresAt" = ? WHERE "userId" = ?').run(updated, expires, id);
    const before = await cookie();

    const refreshed = page.waitForResponse((res) => res.request().resourceType() === "fetch");
    await wait(page, 60);
    const res = await refreshed;
    assert.match(
      await res.request().headerValue("cookie"),
      /better-auth\.session_token=/,
      "ログインの Cookie は送った",
    );
    assert.doesNotMatch((await res.headerValue("set-cookie")) ?? "", /session_token/);
    assert.deepEqual([expiresAt(), await cookie()], [expires, before]);

    await page.goto(PAGE);
    assert.ok(expiresAt() > expires, "画面を開くと延びる");
    assert.notEqual(await cookie(), before);
  },
);
await browser.close();
