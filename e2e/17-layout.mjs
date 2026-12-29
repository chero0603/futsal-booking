// e2e の項目: 画面の枠（共通のメニューの位置、読む画面と広い画面の幅、横のはみ出し、スタッフの一覧と見出しと台帳の日付の並び、
// 画面の切り替えの動き）。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { B, db, log, resetThrottle } from "./harness.mjs";
import { openAdmin, openPage, STILL, staffLogin } from "./browser.mjs";
import { addEvent } from "./events.mjs";
import { addFacility, fits, folded, fullDate, openCourts } from "./facility.mjs";
import { Client, codeOf, plantSignUp, UA, step, unexpected, waitMail } from "./helpers.mjs";

const MEMBER = "layout-member@example.com";
const STAFF = "layout-staff@example.com";
const HELPER = "layout-helper@example.com";
const now = new Date().toISOString();
db.prepare(
  'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "username") VALUES (?, ?, ?, 1, ?, ?, ?)',
).run("layoutMember01", "", MEMBER, now, now, "さぶろう");
// 途中に空白の無い、いちばん長い名前（30 文字）でも、横にはみ出さない
addFacility("layout", "MinatoEkimaeIndoorFutsalPark01", [
  { email: STAFF, role: "owner" },
  { email: HELPER, role: "external" },
]);
openCourts("layout", ["A", "B"]);
/** イベントの日。人数が足りないので、「今日」にも知らせが出る */
const day = addDays(dateOf(new Date()), 2);
const EVENT = addEvent(
  "layout",
  "cup",
  [19, 21].map((hour) => timeOf(day, hour * 60)),
  {
    title: "冬のカップ",
    type: "tournament",
    courts: ["B"],
    minimum: 6,
    prices: { general: { visitor: 24000, member: 24000 } },
  },
);

const member = new Client(UA.iphone);
await member.loginByEmail(MEMBER);
const staff = new Client(UA.windows);
await staffLogin(staff, STAFF);
await staff.post("/staff/t/layout/settings/staff/invite", { email: "layout-newcomer@example.com", role: "member" });
const helper = new Client(UA.windows);
await staffLogin(helper, HELPER);
// コードの入力を待っているところ（スタッフでないアドレスでも、同じ画面になる）
const entering = new Client(UA.windows);
await entering.post("/staff/login", { email: "layout-nobody@example.com" });
const browser = await chromium.launch();
const admin = await openAdmin(browser, "layout-admin@example.com");

/** client のログイン状態で開いた画面 */
const pageAs = (client) => openPage(browser, {}, client);
const HEIGHT = 780;
const sized = (page, width) => page.setViewportSize({ width, height: HEIGHT });

await step("会員とスタッフの画面の共通のメニューは、PC では上、スマホでは下に出て、いまの画面が分かる", async () => {
  for (const { client, path, label } of [
    { client: undefined, path: "/", label: "参加する" },
    { client: undefined, path: "/court", label: "コート" },
    { client: undefined, path: "/login", label: "ログイン" },
    { client: member, path: "/mypage", label: "マイページ" },
    { client: member, path: "/reservations", label: "予約" },
    { client: undefined, path: "/staff/login", label: "ログイン" },
    { client: entering, path: "/staff/login/code", label: "ログイン" },
    { client: staff, path: "/staff/account", label: "アカウント" },
    { client: staff, path: "/staff/passkey", label: "アカウント" },
    { client: staff, path: "/staff/t/none", label: "アカウント" },
    { client: staff, path: "/staff/t/layout", label: "今日" },
    { client: staff, path: "/staff/t/layout/events", label: "イベント" },
    { client: staff, path: "/staff/t/layout/customers/new", label: "お客さん" },
    { client: staff, path: "/staff/t/layout/more", label: "その他" },
    { client: staff, path: "/staff/t/layout/settings/staff", label: "その他" },
  ]) {
    const page = await pageAs(client);
    await page.goto(B + path);
    const menu = page.getByRole("navigation", { name: "メニュー" });
    assert.equal(await menu.locator('[aria-current="page"]').innerText(), label, path);
    for (const width of [360, 1240]) {
      await sized(page, width);
      const box = await menu.boundingBox();
      if (width === 360) assert.equal(Math.round(box.y + box.height), HEIGHT, `${path}: スマホは画面の下`);
      else assert.ok(box.y + box.height <= 70, `${path}: PC は画面の上`);
      for (const link of await menu.getByRole("link").all())
        assert.ok((await link.boundingBox()).height >= 44, `${path}: 押す所の高さ`);
    }
    // スマホで最後まで送ったとき、最後の内容がメニューに隠れない
    await sized(page, 360);
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const last = await page.locator("main").boundingBox();
    assert.ok(last.y + last.height <= (await menu.boundingBox()).y + 1, `${path}: 内容がメニューに隠れない`);
    await page.context().close();
  }
  // 無い施設の画面
  assert.deepEqual(unexpected(/status of 404/), []);
});

await step(
  "読む画面は 560px、広い画面は 1,560px までで、どの幅でも横にはみ出さず、日付や人数も途中で折れない",
  async () => {
    const read = 560;
    const wide = 1560;
    const screens = [
      {
        page: await pageAs(undefined),
        paths: [
          "/login",
          "/help/recovery",
          "/help/delete-account",
          "/staff/login",
          "/admin/login",
          "/none",
          "/days",
          "/court",
          "/place",
        ],
        most: read,
      },
      {
        page: await pageAs(member),
        paths: ["/mypage", "/mypage?edit=customer", "/email/change", "/passkeys/add", "/reservations"],
        most: read,
      },
      {
        page: await pageAs(staff),
        paths: [
          "/staff/account",
          "/staff/passkey",
          "/staff/t/layout/settings/staff",
          "/staff/t/layout/log",
          "/staff/t/layout/stats/mail",
          "/staff/t/layout/customers/new",
          "/staff/t/layout/more",
          "/staff/t/layout/help",
        ],
        most: read,
      },
      {
        page: await pageAs(staff),
        paths: ["/staff/t/layout", "/staff/t/layout/customers", "/staff/t/layout/stats"],
        most: wide,
      },
      {
        page: await pageAs(helper),
        paths: ["", "/schedule", `/schedule?date=${day}&view=day`, "/events"].map((path) => `/staff/t/layout${path}`),
        most: wide,
      },
      { page: await pageAs(helper), paths: [`/staff/t/layout/events/${EVENT}`], most: read },
      { page: await pageAs(undefined), paths: ["/", "/?type=school", `/court?date=${day}`], most: wide },
      {
        page: admin.page,
        paths: ["/admin", "/admin/tenants", "/admin/tenants/layout", "/admin/members/layoutMember01"],
        most: read,
      },
      { page: admin.page, paths: ["/admin/log"], most: wide },
    ];
    for (const { page, paths, most } of screens)
      for (const path of paths) {
        await page.goto(B + path);
        for (const width of [360, 720, 1240, 1920]) {
          await sized(page, width);
          const { content, main } = await page.evaluate(() => ({
            content: document.documentElement.scrollWidth,
            main: document.querySelector("main").getBoundingClientRect().width,
          }));
          assert.ok(content <= width, `${path} は幅 ${width} で ${content} まではみ出す`);
          assert.equal(main, Math.min(width, most), `${path} の幅 ${width}`);
          assert.deepEqual(await folded(page), [], `${path} は幅 ${width} で、日付や人数が途中で折れる`);
        }
      }
    // 無い画面
    assert.deepEqual(unexpected(/status of 404/), []);
  },
);

await step("スタッフのメニューと、「今日」・「その他」・「使い方」は、幅 320px でも、はみ出さない", async () => {
  for (const [client, labels] of [
    [staff, ["今日", "台帳", "イベント", "お客さん", "その他"]],
    [helper, ["今日", "台帳", "イベント", "その他"]],
  ]) {
    const page = await pageAs(client);
    await sized(page, 320);
    for (const path of ["", "/more", "/help"]) {
      await page.goto(`${B}/staff/t/layout${path}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, path);
      const links = page.getByRole("navigation", { name: "メニュー" }).getByRole("link");
      assert.deepEqual(await links.allInnerTexts(), labels);
      const boxes = await links.evaluateAll((all) =>
        all.map((link) => ({ over: link.scrollWidth > link.clientWidth, right: link.getBoundingClientRect().right })),
      );
      for (const { over, right } of boxes) assert.ok(!over && right <= 320, `${path}: ${JSON.stringify(boxes)}`);
    }
    // やること（人数の足りないイベント）は、文を細く折り返さずに、ボタンを下に出す
    await page.goto(`${B}/staff/t/layout`);
    const todo = page.locator(".tasks li");
    assert.equal(await todo.count(), client === staff ? 1 : 0);
    if (client === staff) {
      const [text, button] = [await todo.locator("div").boundingBox(), await todo.getByRole("link").boundingBox()];
      assert.ok(text.width >= 240 && text.y + text.height <= button.y && button.height >= 48);
    }
    await page.context().close();
  }
});

await step("会員登録の確認コードの画面と、コードを間違えた画面は、案内の時間や回数が途中で折れない", async () => {
  const newcomer = new Client(UA.iphone);
  plantSignUp(newcomer, { username: "ふゆみ", account: { providerId: "line", accountId: "U-layout" } });
  resetThrottle();
  const page = await pageAs(newcomer);
  await page.goto(`${B}/signup`);
  const email = "layout-newcomer-code@example.com";
  const mark = log.length;
  await page.fill("#email", email);
  await page.click("text=確認コードを送る");
  await page.waitForURL(`${B}/signup/verify`);
  /** スマホの幅ごとに見る */
  const fitsPhones = async () => {
    for (const width of [320, 360, 390, 430]) {
      await sized(page, width);
      await fits(page);
    }
  };
  await fitsPhones();
  // 違うコードが、届いたコードと偶然に同じにならないようにする
  const code = codeOf(await waitMail((m) => m.to === email, mark));
  await page.fill("#otp", code === "000000" ? "111111" : "000000");
  await page.click("text=確認する");
  await page.locator("#otp-error").waitFor();
  await fitsPhones();
  await page.context().close();
  assert.deepEqual(unexpected(/status of 400/), []);
});

await step("スタッフの一覧は、PC では 1 人 1 行で、項目が枠の中に重ならずに並ぶ", async () => {
  for (const [name, email] of [
    ["山田 花子", STAFF],
    ["鈴木 健", HELPER],
  ])
    db.prepare('UPDATE "staffUser" SET "name" = ? WHERE "email" = ?').run(name, email);
  const page = await pageAs(staff);
  await sized(page, 1240);
  await page.goto(`${B}/staff/t/layout/settings/staff`);
  const isRow = await page.locator(".staff li").evaluateAll((rows) =>
    rows.map((li) => {
      const frame = li.getBoundingClientRect();
      const boxes = [...li.children].filter((e) => e.textContent.trim()).map((e) => e.getBoundingClientRect());
      const isAligned = new Set(boxes.map((box) => Math.round((box.top + box.bottom) / 2))).size === 1;
      const isApart = boxes.every((box, i) => box.right <= (boxes[i + 1]?.left ?? frame.right));
      return isAligned && isApart && boxes[0].width > 120 && frame.height < 90;
    }),
  );
  assert.deepEqual(isRow, [true, true]);
});

await step("申し込みの無いイベントの画面では、「名簿」の見出しも、ほかの見出しと左端がそろう", async () => {
  const page = await pageAs(staff);
  await page.goto(`${B}/staff/t/layout/events/${EVENT}`);
  await page.getByText("申し込みは、まだありません。").waitFor();
  for (const width of [360, 1240]) {
    await sized(page, width);
    const headings = page.locator("main :is(h1,h2)");
    assert.deepEqual(await headings.allInnerTexts(), ["冬のカップ", "お客さんのページ", "名簿"]);
    const lefts = await headings.evaluateAll((all) => all.map((heading) => heading.getBoundingClientRect().left));
    assert.equal(new Set(lefts).size, 1, `幅 ${width}: ${lefts}`);
  }
});

await step("コートが 1 面だけの台帳でも、PC では日付が 1 行に収まり、マスの縦線が行の下まで届く", async () => {
  const email = "layout-single@example.com";
  addFacility("single", "ひとつフットサル", [{ email, role: "member" }]);
  openCourts("single", ["A"]);
  const single = new Client(UA.windows);
  await staffLogin(single, email);
  const page = await pageAs(single);
  // いちばん長い日付（11月23日（火・祝）など）のある週
  const today = dateOf(new Date());
  const holiday = [0, 1].map((n) => `${Number(today.slice(0, 4)) + n}-11-23`).find((date) => date >= today);
  await page.goto(`${B}/staff/t/single/schedule?date=${holiday}`);
  assert.equal(await page.locator(`#d-${holiday} .day-name`).textContent(), fullDate(holiday));
  /** 日ごとの、行の高さ・縦線の長さと、縦線の、上の時刻の目盛りからのずれ */
  const rows = () =>
    page.locator(".board").evaluate((board) => {
      const left = (e) => e.getBoundingClientRect().left;
      const hour = left(board.querySelector(".hours i"));
      return [...board.querySelectorAll(".day")].map((day) => {
        const line = day.querySelector(".line");
        return [day.clientHeight, line.clientHeight, left(line) - hour];
      });
    });
  for (const width of [720, 1024, 1240]) {
    await sized(page, width);
    assert.deepEqual(await rows(), Array(7).fill([40, 40, 0]), `幅 ${width}`);
    const isOver = await page
      .locator(".day-name, .hours i")
      .evaluateAll((all) => all.some((e) => e.scrollWidth > e.clientWidth));
    assert.equal(isOver, false, `幅 ${width}: 日付か時刻が、となりの列に重なる`);
  }
  await page.evaluate(() => document.documentElement.style.setProperty("--t1", "20px"));
  for (const [day, line] of await rows()) {
    assert.ok(day > 40, "文字を大きくして、日付を折り返す");
    assert.equal(line, day);
  }
});

await step("画面を移るときはなめらかに切り替わり、動きを減らす設定の人には動かさない", async () => {
  for (const [reducedMotion, expected] of [
    ["no-preference", true],
    ["reduce", false],
  ]) {
    // 動きの途中で閉じるとブラウザがエラーを出すので（STILL の説明）、openPage で見張らずに開く
    const page = await (await browser.newContext({ ...STILL, reducedMotion })).newPage();
    await page.addInitScript(() => {
      addEventListener("pagereveal", (event) => (window.moved = Boolean(event.viewTransition)));
    });
    await page.goto(`${B}/login`);
    await page.getByRole("link", { name: "メールアドレスが使えなくなった方" }).click();
    await page.waitForURL(`${B}/help/recovery`);
    // 最初に描くときに決まるので、それまで待つ
    await page.waitForFunction(() => window.moved !== undefined);
    assert.equal(await page.evaluate(() => window.moved), expected, reducedMotion);
    await page.context().close();
  }
});

await browser.close();
