// スタッフの名前と、担当者が使い続けるかの確認（90 日ごと）の画面（src/features/staff、src/http/staff.ts、「今日」の知らせ）。
// 日数の決まりは test/tenant.test.ts、DB は test/tenant-db.test.ts。決まりは docs/rules.md「施設とスタッフ」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { App } from "./app.ts";
import {
  addStaff,
  addTenant,
  MINUTE,
  operations,
  OWNER,
  rows,
  screen,
  signedInStaff,
  staffTab,
  type Tab,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { tenantRoutes } from "./routes.ts";

const DAY = 24 * 60 * MINUTE;
const TENANT = "/staff/t/t1";
const STAFFING = `${TENANT}/settings/staff`;
const ACCOUNT = "/staff/account";
const SATO = "sato@example.jp";
const NEWCOMER = "new@example.jp";

/** 2026-12-11 の 9:00 に、施設 t1「うみ」に、代表者 s1（ログイン中）と、担当者 s2（SATO）が入ったところ */
async function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app, tab } = await signedInStaff(t);
  addStaff(app, "s2", SATO, "t1", "member");
  /** 日を進め、代表者がログインし直す（ログインは 7 日で切れる） */
  const after = (days: number) => {
    t.mock.timers.setTime(T0 + days * DAY);
    return staffTab(app, OWNER);
  };
  return { app, tab, after };
}
const named = (app: App, id: string, name: string) =>
  app.db.prepare('UPDATE "staffUser" SET "name" = ? WHERE "id" = ?').run(name, id);
const invite = (app: App, id: string, tenantId: string, email: string) =>
  app.db
    .prepare(
      `INSERT INTO "tenantInvitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId")
       VALUES (?, ?, ?, 'member', 'pending', '2999-01-01T00:00:00.000Z', ?, 's1')`,
    )
    .run(id, tenantId, email, new Date().toISOString());

/** スタッフの一覧を、1 人 1 行の文にする。ボタンも、並んだ順に入る */
const listed = async (tab: Tab) => {
  const list = /<ul class="entries staff">(.*?)<\/ul>/s.exec((await tab.get(STAFFING)).text)?.[1] ?? "";
  return [...list.matchAll(/<li>(.*?)<\/li>/gs)].map(([, row = ""]) =>
    row
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
};
const joined = (app: App) => rows(app, "tenantMember", "userId", "organizationId").map((row) => row.join(" "));
const nameOf = (app: App, email: string) =>
  app.db.prepare('SELECT "name" FROM "staffUser" WHERE "email" = ?').get(email)?.["name"];

test("招待された人は、参加するときに自分の名前を入れる。入れるまでは参加できない", async (t) => {
  const { app } = await opened(t);
  addTenant(app, "t2", "やま");
  invite(app, "i1", "t1", NEWCOMER);
  const tab = await staffTab(app, NEWCOMER);
  const before = joined(app);
  const page = await tab.get(ACCOUNT);
  assert.equal(page.text.match(/<input id="name"/g)?.length, 1, "名前の欄は 1 つだけ");
  assert.doesNotMatch(page.text, /名前を保存する/);
  for (const [name, error] of [
    ["　 ", "名前を入力してください。"],
    ["あ".repeat(31), "名前は30文字以内で入力してください。"],
  ] as const) {
    const invalid = screen(await tab.post("/staff/invitations/i1/accept", { name }));
    assert.deepEqual([invalid.status, invalid.errors["name"]], [400, error]);
    assert.deepEqual([joined(app), nameOf(app, NEWCOMER)], [before, ""], "参加も、名前の保存もしない");
  }
  assert.equal(
    screen(await tab.post("/staff/invitations/i1/accept", { name: "あ".repeat(31) })).values["name"]?.length,
    31,
  );

  const accepted = await tab.post("/staff/invitations/i1/accept", { name: " 高橋 一 " });
  assert.equal(accepted.location, `${ACCOUNT}?done=joined`);
  assert.equal(nameOf(app, NEWCOMER), "高橋 一");
  assert.equal(joined(app).length, before.length + 1);

  // 名前を入れた人は、次の招待には、そのまま参加できる
  invite(app, "i2", "t2", NEWCOMER);
  const next = await tab.get(ACCOUNT);
  assert.equal(next.text.match(/<input id="name"/g)?.length, 1);
  assert.match(next.text, /名前を保存する/);
  assert.equal((await tab.post("/staff/invitations/i2/accept")).location, `${ACCOUNT}?done=joined`);
  assert.equal(nameOf(app, NEWCOMER), "高橋 一");
});

test("招待が 2 つ以上届いている人が、名前の欄で Enter を押しても、名前を保存するだけで、どの施設にも参加しない", async (t) => {
  const { app } = await opened(t);
  addTenant(app, "t2", "やま");
  invite(app, "i1", "t1", NEWCOMER);
  const tab = await staffTab(app, NEWCOMER);
  /** 名前の欄のあるフォームの、ボタンの送り先。Enter は、最初のボタンを押したことになる */
  const targets = async () => {
    const form =
      /<form[^>]*>(?:(?!<\/form>).)*<input id="name".*?<\/form>/s.exec((await tab.get(ACCOUNT)).text)?.[0] ?? "";
    return [...form.matchAll(/<button type="submit" formaction="([^"]*)"/g)].map((m) => m[1]);
  };
  assert.deepEqual(await targets(), ["/staff/invitations/i1/accept"]);
  invite(app, "i2", "t2", NEWCOMER);
  assert.deepEqual(await targets(), ["/staff/name", "/staff/invitations/i1/accept", "/staff/invitations/i2/accept"]);
  const before = joined(app);
  assert.equal((await tab.post("/staff/name", { name: "高橋 一" })).location, `${ACCOUNT}?done=named`);
  assert.deepEqual([joined(app), nameOf(app, NEWCOMER)], [before, "高橋 一"]);
  // 名前を保存しなくても、入れたまま参加できる
  app.db.exec(`UPDATE "staffUser" SET "name" = '' WHERE "email" = '${NEWCOMER}'`);
  assert.equal((await tab.post("/staff/invitations/i2/accept", { name: "高橋" })).location, `${ACCOUNT}?done=joined`);
  assert.deepEqual([joined(app).length, nameOf(app, NEWCOMER)], [before.length + 1, "高橋"]);
});

test("自分の名前は、あとからアカウントの画面で直せる。直すと、スタッフの一覧に出る", async (t) => {
  const { app, tab } = await opened(t);
  const saved = await tab.post("/staff/name", { name: "店長" });
  assert.equal(saved.location, `${ACCOUNT}?done=named`);
  const page = screen(await tab.get(saved.location ?? ""));
  assert.deepEqual([page.notices, page.values["name"]], [["info: 名前を保存しました。"], "店長"]);
  assert.equal((await listed(tab))[0]?.startsWith(`店長 ${OWNER} 代表者`), true);
  const invalid = screen(await tab.post("/staff/name", { name: "" }));
  assert.deepEqual([invalid.status, invalid.errors["name"]], [400, "名前を入力してください。"]);
  assert.equal(nameOf(app, OWNER), "店長");
  assert.equal((await app.browser().post("/staff/name", { name: "だれか" })).location, `/staff/login?next=${ACCOUNT}`);
});

test("スタッフの一覧に、名前・メールアドレス・役割・残りの日数・最後にログインした日が、1 人 1 行で出る", async (t) => {
  const { app, tab } = await opened(t);
  named(app, "s1", "山田 花子");
  named(app, "s2", "佐藤 次郎");
  assert.deepEqual(await listed(tab), [
    `山田 花子 ${OWNER} 代表者 使える期間 期限なし 最後のログイン 12月11日`,
    `佐藤 次郎 ${SATO} 担当者 使える期間 あと90日 最後のログイン 7日より前 続ける 変更`,
  ]);
  // ログアウトしても、最後にログインした日は残る
  await (await staffTab(app, SATO)).post("/staff/logout");
  assert.match((await listed(tab))[1] ?? "", /最後のログイン 12月11日 /);
});

test("最後にログインした日は、7 日前まで日付で出し、それより前は「7日より前」とだけ出す", async (t) => {
  const { app, after } = await opened(t);
  await staffTab(app, SATO);
  assert.match((await listed(await after(7)))[1] ?? "", /最後のログイン 12月11日 /);
  assert.match((await listed(await after(8)))[1] ?? "", /最後のログイン 7日より前/);
});

test("90 日たった担当者は、その施設の画面を使えなくなる。ほかの施設は使え、代表者が「続ける」を押すと、すぐ使える", async (t) => {
  const { app, after } = await opened(t);
  addTenant(app, "t2", "やま");
  await after(89);
  assert.equal((await (await staffTab(app, SATO)).get("/staff")).location, TENANT);
  const owner = await after(90);
  const sato = await staffTab(app, SATO);
  assert.equal((await sato.get("/staff")).location, ACCOUNT, "使えない施設は、直接は開かない");
  for (const { method, path } of await tenantRoutes("t1")) {
    const stopped = await (method === "GET" ? sato.get(path) : sato.post(path));
    assert.deepEqual([stopped.status, screen(stopped).heading], [403, "この施設の画面は、いま使えません"], path);
  }
  const stopped = await sato.get(TENANT);
  assert.match(stopped.text, /うみで、.*代表者か管理者に、設定の「スタッフ」で「続ける」を押してもらってください/);
  assert.deepEqual(screen(stopped).links, [`${ACCOUNT} アカウントに戻る`]);
  const account = await sato.get(ACCOUNT);
  assert.match(account.text, /うみ<span class="tag">確認待ち<\/span>/);
  assert.doesNotMatch(account.text, /href="\/staff\/t\/t1"/);

  app.db
    .prepare(
      'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
    .run("s2-t2", "t2", "s2", "member", new Date().toISOString());
  assert.equal((await sato.get("/staff/t/t2")).status, 200, "ほかの施設は使える");
  assert.equal((await sato.get(TENANT)).status, 403);

  assert.match((await listed(owner))[1] ?? "", /担当者 使える期間 止まっています .* 続ける 変更$/);
  assert.match((await owner.get(STAFFING)).text, /<strong>止まっています<\/strong>/, "期限の近い人は目立たせる");
  assert.equal((await owner.post(`${STAFFING}/members/s2-t1/renew`)).location, `${STAFFING}?done=renewed`);
  assert.equal((await sato.get(TENANT)).status, 200);
  assert.match((await listed(owner))[1] ?? "", /担当者 使える期間 あと90日 /);
  assert.deepEqual(operations(app, "actorType", "actorId", "action", "targetType", "targetId"), [
    ["staff", "s1", "staff.renew", "staff", "s2"],
  ]);
});

test("止まった担当者が停止中の施設を開いても、停止中の施設として断る", async (t) => {
  const { app, after } = await opened(t);
  await after(90);
  const sato = await staffTab(app, SATO);
  app.db.prepare('UPDATE "tenant" SET "disabledAt" = ?').run(new Date().toISOString());
  assert.equal((await sato.get(TENANT)).status, 404);
  assert.match((await sato.get(ACCOUNT)).text, /うみ<span class="tag">停止中<\/span>/);
});

test("「続ける」は、管理者も押せる。代表者と管理者には無く、送っても断る", async (t) => {
  const { app, tab } = await opened(t);
  addStaff(app, "s3", "admin@example.jp", "t1", "admin");
  const admin = await staffTab(app, "admin@example.jp");
  const renewable = async (by: Tab) => (await listed(by)).map((row) => row.includes("続ける"));
  assert.deepEqual(
    [await renewable(tab), await renewable(admin)],
    [
      [false, true, false],
      [false, true, false],
    ],
  );
  assert.equal((await admin.post(`${STAFFING}/members/s2-t1/renew`)).location, `${STAFFING}?done=renewed`);
  for (const id of ["s1-t1", "s3-t1", "none"])
    assert.equal((await tab.post(`${STAFFING}/members/${id}/renew`)).location, `${STAFFING}?done=refused`, id);
  assert.deepEqual(rows(app, "tenantMember", "userId", "renewedAt"), [
    ["s1", null],
    ["s2", new Date(T0).toISOString()],
    ["s3", null],
  ]);
});

/** 変更の画面の、選べる役割。いま選ばれているものには * を付ける */
const roleChoices = (html: string) =>
  [...html.matchAll(/<option value="(\w+)"( selected)?>/g)].map(([, id, selected]) => `${id}${selected ? "*" : ""}`);

test("役割の変更と解除は、「変更」を押した先の画面で行い、今の役割が選ばれた状態で出る", async (t) => {
  const { app, tab } = await opened(t);
  addStaff(app, "s3", "admin@example.jp", "t1", "admin");
  named(app, "s2", "佐藤 次郎");
  const page = async (by: Tab, id: string) => by.get(`${STAFFING}/members/${id}`);
  const sato = await page(tab, "s2-t1");
  assert.equal(sato.status, 200);
  assert.match(sato.text, /<h2>佐藤 次郎<\/h2>\s*<p>sato@example\.jp<\/p>/);
  assert.deepEqual(roleChoices(sato.text), ["external", "member*", "admin", "owner"]);
  assert.deepEqual(screen(sato).actions, [
    `${STAFFING}/members/s2-t1/role 役割を変更する`,
    `${STAFFING}/members/s2-t1/remove 解除する`,
  ]);
  assert.deepEqual(roleChoices((await page(tab, "s3-t1")).text), ["external", "member", "admin*", "owner"]);
  const admin = await staffTab(app, "admin@example.jp");
  assert.deepEqual(
    roleChoices((await page(admin, "s2-t1")).text),
    ["external", "member*", "admin"],
    "管理者は、代表者にできない",
  );
  // 変えられない人の画面は開かない（最後の代表者、管理者から見た代表者、いない人、ほかの施設の人）
  addTenant(app, "t2", "やま");
  addStaff(app, "s4", "other@example.jp", "t2", "member");
  for (const [by, id] of [
    [tab, "s1-t1"],
    [admin, "s1-t1"],
    [tab, "none"],
    [tab, "s4-t2"],
  ] as const)
    assert.equal((await page(by, id)).location, `${STAFFING}?done=refused`, id);
});

test("役割を変えると、その日から数え直す。同じ役割のまま送っても、何も変えない。変更と解除は、記録に残る", async (t) => {
  const { app, after } = await opened(t);
  const owner = await after(80);
  const change = (role: string) => owner.post(`${STAFFING}/members/s2-t1/role`, { role });
  assert.equal((await change("member")).location, STAFFING);
  assert.match((await listed(owner))[1] ?? "", /担当者 使える期間 あと10日 /);
  assert.deepEqual(operations(app), []);
  assert.equal((await change("admin")).location, `${STAFFING}?done=changed`);
  assert.match((await listed(owner))[1] ?? "", /管理者 使える期間 期限なし /);
  assert.equal((await change("member")).location, `${STAFFING}?done=changed`);
  assert.match((await listed(owner))[1] ?? "", /担当者 使える期間 あと90日 /);
  assert.equal((await owner.post(`${STAFFING}/members/s2-t1/remove`)).location, `${STAFFING}?done=removed`);
  assert.equal((await listed(owner)).length, 1);
  assert.deepEqual(operations(app, "actorId", "action", "targetId"), [
    ["s1", "staff.change_role", "s2"],
    ["s1", "staff.change_role", "s2"],
    ["s1", "staff.remove", "s2"],
  ]);
});

test("自分を担当者にするか解除した人には、開けなくなる設定ではなく、アカウントの画面で知らせる", async (t) => {
  const { app } = await opened(t);
  addStaff(app, "s3", "admin@example.jp", "t1", "admin");
  addStaff(app, "s4", "owner2@example.jp", "t1", "owner");
  const [admin, owner] = [await staffTab(app, "admin@example.jp"), await staffTab(app, "owner2@example.jp")];
  /** 操作した後に開く画面の、知らせと、施設の一覧に出ている役割 */
  const after = async (tab: Tab, path: string, form = {}) => {
    const { location } = await tab.post(`${STAFFING}/members/${path}`, form);
    const page = await tab.get(location ?? "");
    const roles = [...page.text.matchAll(/うみ<\/a><span class="tag">([^<]*)</g)].map((m) => m[1]);
    return [location, page.status, ...screen(page).notices, ...roles];
  };
  const changed = "info: 役割を変更しました。";
  assert.deepEqual(await after(owner, "s4-t1/role", { role: "admin" }), [`${STAFFING}?done=changed`, 200, changed]);
  assert.deepEqual(await after(admin, "s3-t1/role", { role: "member" }), [
    `${ACCOUNT}?done=changed`,
    200,
    changed,
    "担当者",
  ]);
  assert.deepEqual(await after(owner, "s4-t1/remove"), [`${ACCOUNT}?done=left`, 200, "info: 施設から抜けました。"]);
});

test("役割を変えた後の記録に失敗しても、担当者になった人は、すぐ使えなくはならない", async (t) => {
  const { app, after } = await opened(t);
  addStaff(app, "s3", "admin@example.jp", "t1", "admin");
  const owner = await after(100);
  app.hook.before = (sql) => {
    if (sql.includes('INSERT INTO "auditLog"')) throw new Error("D1 の障害");
  };
  assert.equal((await owner.post(`${STAFFING}/members/s3-t1/role`, { role: "member" })).status, 500);
  app.hook.before = () => {};
  assert.match((await listed(owner))[2] ?? "", /担当者 使える期間 あと90日 /);
  assert.equal((await (await staffTab(app, "admin@example.jp")).get(TENANT)).status, 200);
});

test("役割の変更が断られるか、途中で失敗したら、止まっている担当者は、止まったまま。外部スタッフにするときも同じ", async (t) => {
  const { app, after } = await opened(t);
  addStaff(app, "s3", "owner2@example.jp", "t1", "owner");
  const owner = await after(100);
  const sato = await staffTab(app, SATO);
  const change = (role: string) => owner.post(`${STAFFING}/members/s2-t1/role`, { role });
  const isStopped = async () => {
    assert.deepEqual(rows(app, "tenantMember", "role", "renewedAt")[1], ["member", null]);
    assert.equal((await sato.get(TENANT)).status, 403);
  };
  app.hook.before = (sql) => {
    if (sql.startsWith('update "tenantMember"')) throw new Error("D1 の障害");
  };
  for (const role of ["admin", "external"]) assert.equal((await change(role)).status, 500);
  app.hook.before = () => {};
  await isStopped();
  // 画面で確かめた後、Better Auth が確かめる前に、操作している人が担当者に変えられる
  for (const role of ["admin", "external"]) {
    app.hook.before = (sql) => {
      if (sql.includes('"tenantMember"."userId" = ?'))
        app.db.exec(`UPDATE "tenantMember" SET "role" = 'member' WHERE "id" = 's1-t1'`);
    };
    assert.equal((await change(role)).location, `${STAFFING}?done=refused`);
    app.hook.before = () => {};
    app.db.exec(`UPDATE "tenantMember" SET "role" = 'owner' WHERE "id" = 's1-t1'`);
    await isStopped();
  }
  // 変えられたら、その日から数え直す
  assert.equal((await change("external")).location, `${STAFFING}?done=changed`);
  assert.match((await listed(owner)).join(), /外部スタッフ 使える期間 あと90日 /);
});

test("残りが 14 日を切った担当者がいると、代表者と管理者の「今日」に知らせが出る。担当者には出ない", async (t) => {
  const { app, after } = await opened(t);
  named(app, "s2", "佐藤 次郎");
  addStaff(app, "s3", "admin@example.jp", "t1", "admin");
  const notice = async (tab: Tab) =>
    /<p class="alert">(使い続けるかの確認.*?)<a href="([^"]*)">/s.exec((await tab.get(TENANT)).text)?.slice(1);
  assert.equal(await notice(await after(76)), undefined, "あと 14 日");
  const expected = [`使い続けるかの確認が要るスタッフがいます：佐藤 次郎（あと13日）。`, STAFFING];
  assert.deepEqual(await notice(await after(77)), expected);
  assert.deepEqual(await notice(await staffTab(app, "admin@example.jp")), expected);
  assert.equal(await notice(await staffTab(app, SATO)), undefined, "担当者には、ほかの人の状態を出さない");
  addStaff(app, "s5", "new2@example.jp", "t1", "member");
  assert.deepEqual(await notice(await after(90)), [
    "使い続けるかの確認が要るスタッフがいます：佐藤 次郎（止まっています）。",
    STAFFING,
  ]);
});
