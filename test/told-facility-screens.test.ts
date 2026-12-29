// コートの予約・イベントの申し込み・キャンセル待ちを確定する 3 つの画面（src/features/booking）に書く、施設へ伝わるもの。人数を変えた後と、
// 狭い画面での見え方は e2e/27-event-entry.mjs・27-event-wait.mjs。決まりは docs/booking.md「ネットの予約」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fill, span } from "./booking.ts";
import { add, entryOf, NAMES, opened, waitOf } from "./entries.ts";
import { addStaff, rows, sentBy, signIn, staffTab, type Tab, TARO } from "./flows.ts";
import { h, plain, TOP } from "./ledger.ts";
import { BOOK, FORM, mainOf } from "./reserve.ts";

const TOLD = "お名前・電話番号・メールアドレスと、予約の内容は、この施設に伝わります。";
/** アドレスを確かめていない会員に出す文 */
const TOLD_NO_EMAIL = "お名前・電話番号と、予約の内容は、この施設に伝わります。";
const HANAKO = "hanako@example.jp";
const APP =
  "Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 FutsalApp/1.0.0";

/** 確定する 3 つの画面（URL と、確定のボタン）と、ログインした会員 u1（tab）、メールアドレスを確かめた、会員でない人（guest） */
async function asking(t: TestContext) {
  const { app, tab, id, guest } = await opened(t);
  const full = await add(app, { capacity: 1, minimum: null, times: [{ ...span(h(15), h(17)), detail: "" }] });
  fill(app.db, full, 1);
  await signIn(app, guest, HANAKO, "?next=%2Freservations");
  const screens: [url: string, button: string][] = [
    [BOOK, "予約を確定する"],
    [entryOf(id), "申し込む"],
    [waitOf(full), "空いたら知らせる"],
  ];
  return { app, tab, guest, screens };
}
/** 確定のボタンより前に見えている文。閉じていることのある所（名前と電話番号）の中は、見えないものとする */
function above(html: string, button: string) {
  const text = plain(mainOf(html).replaceAll(/<details.*?<\/details>/gs, ""));
  assert.ok(text.includes(button), `「${button}」が無い`);
  return text.slice(0, text.lastIndexOf(button));
}
const count = (text: string, part: string) => text.split(part).length - 1;

test("確定する 3 つの画面には、ボタンの前に、施設へ伝わるものが 1 回ずつ出る。会員でも、会員登録なしでも、アプリでもブラウザでも同じ", async (t) => {
  const { tab, guest, screens } = await asking(t);
  for (const [who, name] of [
    [tab, "会員"],
    [guest, "登録なし"],
  ] as const)
    for (const userAgent of [null, APP]) {
      if (userAgent) who.headers.set("user-agent", userAgent);
      for (const [url, button] of screens) {
        const label = `${name} ${userAgent ? "アプリ" : "ブラウザ"} ${button}`;
        const page = await who.get(url);
        assert.equal(page.status, 200, label);
        assert.equal(count(above(page.text, button), TOLD), 1, label);
        // 入れ直してもらう画面でも同じ
        const refused = await who.post(url, { ...sentBy(page.text), name: "", phone: "" });
        assert.equal(refused.status, 400, label);
        assert.equal(count(above(refused.text, button), TOLD), 1, `${label} 入れ直し`);
      }
    }
});

test("施設のメンバーにも、同じ文が出る（名前と電話番号は、施設に登録してあるもの）", async (t) => {
  const { app, tab, screens } = await asking(t);
  app.db
    .prepare(
      `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "memberUntil", "createdAt")
       VALUES ('m1', 't1', ?, '09000000001', '山田 太郎', '2027-12-31', '')`,
    )
    .run(TARO);
  for (const [url, button] of screens) {
    const { text } = await tab.get(url);
    assert.match(plain(text), /名前と電話番号は、メンバーとして施設に登録してあるものを使います。/);
    assert.equal(count(above(text, button), TOLD), 1, button);
  }
});

/** 3 つの画面で確定した後に、施設のスタッフが見る、そのお客さんの画面 */
async function told({ app, screens }: Awaited<ReturnType<typeof asking>>, who: Tab) {
  for (const [url] of screens) {
    const sent = sentBy((await who.get(url)).text);
    assert.equal((await who.post(url, { ...FORM, ...NAMES, ...sent })).status, 302, url);
  }
  addStaff(app, "s1", "staff@example.jp", "t1", "member");
  const staff = await staffTab(app, "staff@example.jp");
  const [[id] = []] = rows(app, "customer", "id", "name").filter(([, name]) => name === NAMES.name);
  return plain((await staff.get(`${TOP}/customers/${String(id)}`)).text);
}

test("伝わると書いたものは、確定した後に、施設のお客さんの画面に出る", async (t) => {
  for (const [name, email] of [
    ["会員", TARO],
    ["登録なし", HANAKO],
  ] as const)
    await t.test(name, async (s) => {
      const found = await asking(s);
      const shown = await told(found, name === "会員" ? found.tab : found.guest);
      for (const text of [NAMES.name, "09011112222", email, "19:00〜21:00", "エンジョイ個サル"])
        assert.ok(shown.includes(text), `${text}\n${shown}`);
    });
});

test("アドレスを確かめていない会員のアドレスは、施設に伝わらないので、伝わると書かない", async (t) => {
  const found = await asking(t);
  found.app.db.exec('UPDATE "user" SET "emailVerified" = 0');
  for (const [url, button] of found.screens) {
    const text = above((await found.tab.get(url)).text, button);
    assert.deepEqual([count(text, TOLD_NO_EMAIL), count(text, TOLD)], [1, 0], button);
  }
  const shown = await told(found, found.tab);
  assert.match(shown, /電話番号 09011112222 メールアドレス なし/);
  assert.ok(!shown.includes(TARO));
});
