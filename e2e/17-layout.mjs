// e2e の項目: 画面の枠（共通のメニューの位置、読む画面と広い画面の幅、横のはみ出し、画面の切り替えの動き）。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { B, db } from "./harness.mjs";
import { enterAdminCode, openPasskeyBrowser, registerAdminPasskey, staffLogin } from "./browser.mjs";
import { Client, UA, step } from "./helpers.mjs";

const MEMBER = "layout-member@example.com";
const STAFF = "layout-staff@example.com";
const ADMIN = "layout-admin@example.com";
const now = new Date().toISOString();
db.prepare(
  'INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "username") VALUES (?, ?, ?, 1, ?, ?, ?)',
).run("layoutMember01", "", MEMBER, now, now, "さぶろう");
db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(
  "layout",
  // 途中に空白の無い、いちばん長い名前（30 文字）でも、横にはみ出さない
  "MinatoEkimaeIndoorFutsalPark01",
  "layout",
  now,
);
db.prepare(
  'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
).run("layout-staff", "", STAFF, now, now);
db.prepare(
  'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
).run("layout-owner", "layout", "layout-staff", "owner", now);
db.prepare(
  'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, 0, ?, ?, ?)',
).run("layout-admin", ADMIN, ADMIN, new Date(Date.now() + 3600_000).toISOString(), now, now);

const member = new Client(UA.iphone);
await member.loginByEmail(MEMBER);
const staff = new Client(UA.windows);
await staffLogin(staff, STAFF);
// コードの入力を待っているところ（スタッフでないアドレスでも、同じ画面になる）
const entering = new Client(UA.windows);
await entering.post("/staff/login", { email: "layout-nobody@example.com" });
const browser = await chromium.launch();
const admin = await openPasskeyBrowser(browser);
await enterAdminCode(admin.page, ADMIN);
await registerAdminPasskey(admin.page);

/** client のログイン状態で画面を開くブラウザ */
async function pageAs(client, options = {}) {
  const context = await browser.newContext({ locale: "ja-JP", ...options });
  if (client) await context.addCookies([...client.cookies].map(([name, value]) => ({ name, value, url: B })));
  return context.newPage();
}
const HEIGHT = 780;
const sized = (page, width) => page.setViewportSize({ width, height: HEIGHT });

await step("会員とスタッフの画面の共通のメニューは、PC では上、スマホでは下に出て、いまの画面が分かる", async () => {
  for (const { client, path, label } of [
    { client: undefined, path: "/", label: "さがす" },
    { client: undefined, path: "/area/13", label: "さがす" },
    { client: undefined, path: "/login", label: "ログイン" },
    { client: member, path: "/mypage", label: "マイページ" },
    { client: member, path: "/reservations", label: "予約の一覧" },
    { client: undefined, path: "/staff/login", label: "ログイン" },
    { client: entering, path: "/staff/login/code", label: "ログイン" },
    { client: staff, path: "/staff/account", label: "アカウント" },
    { client: staff, path: "/staff/passkey", label: "アカウント" },
    { client: staff, path: "/staff/t/none", label: "アカウント" },
    { client: staff, path: "/staff/t/layout", label: "今日" },
    { client: staff, path: "/staff/t/layout/events", label: "イベント" },
    { client: staff, path: "/staff/t/layout/customers/new", label: "お客さん" },
    { client: staff, path: "/staff/t/layout/settings/staff", label: "設定" },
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
});

await step("読む画面は 560px、広い画面は 1,560px までで、どの幅でも横にはみ出さない", async () => {
  const read = 560;
  const wide = 1560;
  const screens = [
    {
      page: await pageAs(undefined),
      paths: ["/login", "/help/recovery", "/staff/login", "/admin/login", "/none"],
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
        "/staff/t/layout/customers/new",
      ],
      most: read,
    },
    { page: await pageAs(staff), paths: ["/staff/t/layout", "/staff/t/layout/customers"], most: wide },
    { page: await pageAs(undefined), paths: ["/", "/area/13", "/area/13108", "/search?q=府中市"], most: wide },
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
      }
    }
});

await step("画面を移るときはなめらかに切り替わり、動きを減らす設定の人には動かさない", async () => {
  for (const [reducedMotion, expected] of [
    ["no-preference", true],
    ["reduce", false],
  ]) {
    const page = await pageAs(undefined, { reducedMotion });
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
