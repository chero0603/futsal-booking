// e2e の項目: 施設の中でのスタッフの管理（招待・取り消し・役割の変更・解除）と役割ごとの可否、最後の代表者、
// ほかの施設への書き換え、複数の施設の切り替え、スタッフの名前と一覧、90 日ごとの確認、操作の記録。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { dateOf } from "../src/domain/jst.ts";
import { dayText } from "../src/domain/schedule.ts";
import { staffLogin, staffMail } from "./browser.mjs";
import { openAs, PHONE, press, unexpected, WIDE } from "./facility.mjs";
import { ageSessions, B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { Client, codeOf, UA, step, waitMail } from "./helpers.mjs";

const OWNER = "umi-owner@example.com";
const ADMIN = "umi-admin@example.com";
const MEMBER = "umi-member@example.com";
const NEWCOMER = "umi-new@example.com";
const SATO = "umi-sato@example.com";
const YAMA_OWNER = "yama-owner@example.com";

// 施設「うみ」（代表者・管理者・担当者）と「やま」（代表者と、うみの担当者）
const iso = new Date().toISOString();
/** 所属の ID（アドレスを含めない） */
const memberId = (tenant, email) => `${tenant}-${email.split("@")[0]}`;
const staffId = (email) => one('SELECT "id" FROM "staffUser" WHERE "email" = ?', email)?.id;
for (const [id, name] of [
  ["umi", "うみ"],
  ["yama", "やま"],
])
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(id, name, id, iso);
for (const [email, name] of [
  [OWNER, "山田 花子"],
  [ADMIN, "鈴木 健"],
  [MEMBER, "高橋 一"],
  [YAMA_OWNER, "田中 三郎"],
])
  db.prepare(
    'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  ).run(email.split("@")[0], name, email, iso, iso);
const join = (tenant, email, role) =>
  db
    .prepare(
      'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
    .run(memberId(tenant, email), tenant, staffId(email), role, iso);
join("umi", OWNER, "owner");
join("umi", ADMIN, "admin");
join("umi", MEMBER, "member");
join("yama", YAMA_OWNER, "owner");
join("yama", MEMBER, "member");

const roleOf = (tenant, email) =>
  one('SELECT "role" FROM "tenantMember" WHERE "organizationId" = ? AND "userId" = ?', tenant, staffId(email))?.role;
const pending = (email) =>
  one('SELECT "id" FROM "tenantInvitation" WHERE "email" = ? AND "status" = ? ORDER BY rowid DESC', email, "pending")
    ?.id;
/** 施設の設定の「スタッフ」のパス。"/umi/invite" なら、施設 umi の招待 */
const staffing = (path) => path.replace(/^\/(\w+)/, "/staff/t/$1/settings/staff");
/** スタッフの管理の操作。転送先の done の値を返す */
const act = async (client, path, form = {}) => (await client.post(staffing(path), form)).location?.split("done=")[1];

const owner = new Client(UA.windows);
const admin = new Client(UA.windows);
const member = new Client(UA.iphone);
await staffLogin(owner, OWNER);
await staffLogin(admin, ADMIN);
await staffLogin(member, MEMBER);

await step("代表者と管理者は、スタッフの一覧・招待・招待の取り消し・役割の変更・解除ができる", async () => {
  const page = (await admin.get(staffing("/umi"))).text;
  for (const email of [OWNER, ADMIN, MEMBER]) assert.match(page, new RegExp(email));
  const mark = log.length;
  assert.equal(await act(admin, "/umi/invite", { email: NEWCOMER, role: "member" }), "invited");
  const mail = await waitMail((m) => m.to === NEWCOMER && /施設の担当者への招待/.test(m.subject), mark);
  assert.match(mail.body, /「うみ」の担当者/);
  assert.equal(await act(owner, `/umi/invitations/${pending(NEWCOMER)}/cancel`), "cancelled");
  assert.equal(pending(NEWCOMER), undefined);

  assert.equal(await act(admin, `/umi/members/${memberId("umi", MEMBER)}/role`, { role: "admin" }), "changed");
  assert.equal(roleOf("umi", MEMBER), "admin");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", MEMBER)}/role`, { role: "member" }), "changed");
  assert.equal(roleOf("umi", MEMBER), "member");

  assert.equal(await act(admin, "/umi/invite", { email: NEWCOMER, role: "admin" }), "invited");
  const newcomer = new Client(UA.iphone);
  await staffLogin(newcomer, NEWCOMER);
  assert.equal(
    (await newcomer.post(`/staff/invitations/${pending(NEWCOMER)}/accept`, { name: "鈴木" })).location,
    "/staff/account?done=joined",
  );
  assert.equal(roleOf("umi", NEWCOMER), "admin");
  assert.equal((await newcomer.get("/staff/t/umi")).status, 200);

  const id = one('SELECT "id" FROM "tenantMember" WHERE "userId" = ?', staffId(NEWCOMER)).id;
  assert.equal(await act(admin, `/umi/members/${id}/remove`), "removed");
  assert.equal(roleOf("umi", NEWCOMER), undefined);
  // 解除されたスタッフは、ログイン中でもすぐ使えない
  assert.equal((await newcomer.get("/staff/t/umi")).status, 404);
});

await step(
  "招待・取り消し・続ける・役割の変更・解除は、ログインから 10 分を過ぎたら、確かめ直してから行う",
  async () => {
    assert.equal(await act(owner, "/umi/invite", { email: NEWCOMER, role: "member" }), "invited");
    const invitation = pending(NEWCOMER);
    ageSessions(staffId(OWNER), "staffSession");
    const login = `/staff/login?next=${staffing("/umi")}`;
    for (const { path, form } of [
      { path: "/umi/invite", form: { email: "umi-late@example.com", role: "member" } },
      { path: `/umi/invitations/${invitation}/cancel`, form: {} },
      { path: `/umi/members/${memberId("umi", MEMBER)}/renew`, form: {} },
      { path: `/umi/members/${memberId("umi", MEMBER)}/role`, form: { role: "admin" } },
      { path: `/umi/members/${memberId("umi", MEMBER)}/remove`, form: {} },
    ])
      assert.equal((await owner.post(staffing(path), form)).location, login, path);
    assert.deepEqual([pending("umi-late@example.com"), pending(NEWCOMER)], [undefined, invitation]);
    assert.equal(roleOf("umi", MEMBER), "member");
    const page = (await owner.get(staffing("/umi"))).text;
    assert.match(page, new RegExp(MEMBER), "一覧は見られる");
    assert.doesNotMatch(page, />招待する<|>続ける<|>変更<|>招待を取り消す</);
    assert.match(page, new RegExp(`href="${login.replace("?", "\\?")}">本人の確認をする`));

    resetThrottle();
    const mark = log.length;
    assert.equal((await owner.post(login, { email: OWNER })).location, login.replace("login", "login/code"));
    const otp = codeOf(await staffMail(OWNER, mark));
    assert.equal((await owner.post(login.replace("login", "login/verify"), { otp })).location, staffing("/umi"));
    assert.equal(await act(owner, `/umi/invitations/${invitation}/cancel`), "cancelled");
  },
);

await step("「ほかの端末をログアウト」を押すと、押した端末だけが残り、そのアカウントのパスキーも消える", async () => {
  const phone = new Client(UA.iphone);
  await staffLogin(phone, OWNER);
  for (const id of [OWNER, ADMIN].map(staffId))
    db.prepare(
      `INSERT INTO "staffPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp")
       VALUES (?1, 'k', ?1, ?1, 0, 'singleDevice', 0)`,
    ).run(id);
  assert.match((await owner.get("/staff/account")).text, /ほかの端末をログアウト/);
  assert.equal((await owner.post("/staff/sessions/revoke-others")).location, "/staff/account?done=revoked");
  assert.equal((await phone.get("/staff/t/umi")).location, "/staff/login?next=/staff/t/umi");
  assert.equal((await owner.get("/staff/t/umi")).status, 200);
  assert.equal((await admin.get("/staff/t/umi")).status, 200, "ほかのスタッフには及ばない");
  const left = q('SELECT "userId" FROM "staffPasskey" WHERE "userId" IN (?, ?)', staffId(OWNER), staffId(ADMIN));
  assert.deepEqual(
    left.map((row) => row.userId),
    [staffId(ADMIN)],
  );
});

await step("担当者は、スタッフの一覧も見られず、招待・取り消し・続ける・役割の変更・解除ができない", async () => {
  assert.equal((await member.get(staffing("/umi"))).status, 403);
  assert.doesNotMatch((await member.get("/staff/t/umi")).text, /招待する|続ける|変更|>設定</);
  assert.equal(await act(admin, "/umi/invite", { email: NEWCOMER, role: "member" }), "invited");
  for (const [path, form] of [
    ["/umi/invite", { email: "umi-late@example.com", role: "member" }],
    [`/umi/invitations/${pending(NEWCOMER)}/cancel`],
    [`/umi/members/${memberId("umi", MEMBER)}/renew`],
    [`/umi/members/${memberId("umi", ADMIN)}/role`, { role: "member" }],
    [`/umi/members/${memberId("umi", ADMIN)}/remove`],
  ])
    assert.equal((await member.post(staffing(path), form)).status, 403, path);
  assert.equal(pending("umi-late@example.com"), undefined);
  assert.ok(pending(NEWCOMER));
  assert.equal(roleOf("umi", ADMIN), "admin");
});

await step("管理者は、代表者の変更・解除も、誰かを代表者にすることもできない", async () => {
  const page = (await admin.get(staffing("/umi"))).text;
  assert.doesNotMatch(page, /<option value="owner">/, "代表者を選べない");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "admin" }), "refused");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", OWNER)}/remove`), "refused");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", MEMBER)}/role`, { role: "owner" }), "refused");
  assert.equal(await act(admin, "/umi/invite", { email: "umi-boss@example.com", role: "owner" }), "refused");
  assert.equal(pending("umi-boss@example.com"), undefined);
  assert.deepEqual([roleOf("umi", OWNER), roleOf("umi", MEMBER)], ["owner", "member"]);
  // 代表者として招待中の人を招待し直して、代表者の招待を取り消すこともできない
  assert.equal(await act(owner, "/umi/invite", { email: "umi-boss@example.com", role: "owner" }), "invited");
  const boss = pending("umi-boss@example.com");
  const retry = await admin.post(staffing("/umi/invite"), { email: "umi-boss@example.com", role: "member" });
  assert.equal(retry.status, 400);
  assert.match(retry.text, /先に招待を取り消してから/);
  assert.equal(pending("umi-boss@example.com"), boss);
  assert.equal(one('SELECT "role" FROM "tenantInvitation" WHERE "id" = ?', boss).role, "owner");
});

await step("最後の代表者は、解除も役割の変更もできない", async () => {
  assert.equal(await act(owner, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "admin" }), "refused");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", OWNER)}/remove`), "refused");
  assert.equal(roleOf("umi", OWNER), "owner");
  // ほかに代表者がいれば、変えられる
  assert.equal(await act(owner, `/umi/members/${memberId("umi", ADMIN)}/role`, { role: "owner" }), "changed");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "admin" }), "changed");
  assert.equal(await act(admin, `/umi/members/${memberId("umi", OWNER)}/role`, { role: "owner" }), "changed");
  assert.equal(await act(owner, `/umi/members/${memberId("umi", ADMIN)}/role`, { role: "admin" }), "changed");
  assert.deepEqual([roleOf("umi", OWNER), roleOf("umi", ADMIN)], ["owner", "admin"]);
});

await step("URL や ID を書き換えても、ほかの施設の情報は見えず、変更もできない", async () => {
  const other = await admin.get(staffing("/yama"));
  assert.equal(other.status, 404);
  assert.equal((await admin.get("/staff/t/yama")).status, 404);
  assert.doesNotMatch(other.text, new RegExp(YAMA_OWNER));
  assert.equal((await admin.post(staffing(`/yama/members/${memberId("yama", MEMBER)}/remove`))).status, 404);
  assert.equal(await act(admin, `/umi/members/${memberId("yama", MEMBER)}/remove`), "refused");
  assert.equal(await act(admin, `/umi/members/${memberId("yama", MEMBER)}/role`, { role: "admin" }), "refused");
  assert.equal(roleOf("yama", MEMBER), "member");
  const yama = new Client(UA.windows);
  await staffLogin(yama, YAMA_OWNER);
  assert.equal(await act(yama, "/yama/invite", { email: "yama-new@example.com", role: "member" }), "invited");
  const invitation = pending("yama-new@example.com");
  assert.equal(await act(admin, `/umi/invitations/${invitation}/cancel`), "refused");
  assert.equal(pending("yama-new@example.com"), invitation);
});

await step("複数の施設に所属する人は、アカウントの画面で、使う施設を切り替えられる", async () => {
  assert.equal((await member.get("/staff")).location, "/staff/account");
  const account = (await member.get("/staff/account")).text;
  for (const [id, name] of [
    ["umi", "うみ"],
    ["yama", "やま"],
  ]) {
    assert.match(account, new RegExp(`href="/staff/t/${id}">${name}</a><span class="tag">担当者`));
    const page = await member.get(`/staff/t/${id}`);
    assert.equal(page.status, 200);
    assert.match(page.text, new RegExp(`<a class="brand" href="/staff/t/${id}">${name}<`));
    assert.match(page.text, /href="\/staff\/account">アカウント</);
  }
});

const browser = await chromium.launch();
const problems = [];
const LIST = `${B}${staffing("/umi")}`;
const { page } = await openAs(browser, OWNER, problems, WIDE);
/** スタッフの一覧の、1 人の行 */
const row = (email) => page.locator(".staff li").filter({ hasText: email });
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
/** 参加してから days 日たち、まだ 1 度も続けていないことにする */
const joinedAgo = (tenant, email, days) =>
  db
    .prepare('UPDATE "tenantMember" SET "createdAt" = ?, "renewedAt" = NULL WHERE "id" = ?')
    .run(daysAgo(days), memberId(tenant, email));

await step("招待された人は、参加するときに自分の名前を入れる。あとからアカウントの画面で直せる", async () => {
  assert.equal(await act(admin, "/umi/invite", { email: SATO, role: "member" }), "invited");
  const sato = await openAs(browser, SATO, problems, PHONE);
  await sato.page.goto(`${B}/staff`);
  await press(sato.page, "参加する");
  const error = sato.page.locator("#name-error");
  await error.filter({ hasText: "名前を入力してください。" }).waitFor();
  assert.equal(roleOf("umi", SATO), undefined, "名前を入れるまでは、参加できない");
  await sato.page.getByLabel("名前").fill("佐藤 次郎");
  await press(sato.page, "参加する");
  await sato.page.waitForURL(`${B}/staff/account?done=joined`);
  assert.equal(roleOf("umi", SATO), "member");

  assert.equal(await sato.page.getByLabel("名前").inputValue(), "佐藤 次郎");
  await sato.page.getByLabel("名前").fill("佐藤 二郎");
  await press(sato.page, "名前を保存する");
  await sato.page.waitForURL(`${B}/staff/account?done=named`);
  await sato.page.getByText("名前を保存しました。").waitFor();
  assert.equal(await sato.page.getByLabel("名前").inputValue(), "佐藤 二郎");
});

await step(
  "スタッフの一覧に、名前・メールアドレス・役割・残りの日数・最後にログインした日が、1 人 1 行で出る",
  async () => {
    db.prepare('UPDATE "staffUser" SET "lastLoginAt" = ? WHERE "email" = ?').run(daysAgo(8), MEMBER);
    await page.goto(LIST);
    const login = `最後のログイン ${dayText(dateOf(new Date()))}`;
    assert.equal(
      await textOf(row(OWNER)),
      `山田 花子 ${OWNER} 代表者 使える期間 期限なし ${login}`,
      "最後の代表者は、変えられない",
    );
    assert.equal(await textOf(row(SATO)), `佐藤 二郎 ${SATO} 担当者 使える期間 あと90日 ${login} 続ける 変更`);
    assert.equal(
      await textOf(row(MEMBER)),
      `高橋 一 ${MEMBER} 担当者 使える期間 あと90日 最後のログイン 7日より前 続ける 変更`,
    );
    // PC では、1 人の項目が、枠の中に、重ならずに横 1 列に並ぶ
    const isRow = await page.locator(".staff li").evaluateAll((rows) =>
      rows.map((li) => {
        const frame = li.getBoundingClientRect();
        const boxes = [...li.children].filter((e) => e.textContent.trim()).map((e) => e.getBoundingClientRect());
        const isAligned = new Set(boxes.map((box) => Math.round((box.top + box.bottom) / 2))).size === 1;
        const isApart = boxes.every((box, i) => box.right <= (boxes[i + 1]?.left ?? frame.right));
        return isAligned && isApart && boxes[0].width > 120 && frame.height < 90;
      }),
    );
    assert.ok(isRow.length >= 4 && isRow.every(Boolean), isRow.join());
    await page.setViewportSize(PHONE.viewport);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "スマホで横にはみ出さない",
    );
    await page.setViewportSize(WIDE.viewport);
  },
);

await step("役割の変更と解除は、「変更」を押した先の画面で行い、今の役割が選ばれた状態で出る", async () => {
  /** 「変更」の画面を開き、選ばれている役割を返す */
  const change = async () => {
    await row(SATO).getByRole("link", { name: "変更", exact: true }).click();
    await page.getByRole("heading", { name: "佐藤 二郎" }).waitFor();
    return page.getByLabel("役割").inputValue();
  };
  assert.equal(await page.locator(".staff select").count(), 0, "一覧では変えない");
  assert.equal(await change(), "member");
  await page.getByLabel("役割").selectOption({ label: "管理者" });
  await press(page, "役割を変更する");
  await page.waitForURL(`${LIST}?done=changed`);
  assert.match(await textOf(row(SATO)), /管理者 使える期間 期限なし/);
  assert.equal(await change(), "admin");
  await press(page, "解除する");
  await page.waitForURL(`${LIST}?done=removed`);
  assert.equal(await row(SATO).count(), 0);
  assert.equal(roleOf("umi", SATO), undefined);
});

await step(
  "90 日たった担当者は、その施設の画面だけを使えなくなる。代表者か管理者が「続ける」を押すと、すぐ使える",
  async () => {
    joinedAgo("umi", MEMBER, 90);
    const stopped = await member.get("/staff/t/umi");
    assert.equal(stopped.status, 403);
    assert.match(stopped.text, /この施設の画面は、いま使えません/);
    assert.match((await member.get("/staff/account")).text, /うみ<span class="tag">確認待ち/);
    assert.equal((await member.get("/staff/t/yama")).status, 200, "ほかの施設は使える");

    await page.goto(LIST);
    assert.match(await textOf(row(MEMBER)), /担当者 使える期間 止まっています/);
    await row(MEMBER).getByRole("button", { name: "続ける", exact: true }).click();
    await page.waitForURL(`${LIST}?done=renewed`);
    assert.match(await textOf(row(MEMBER)), /担当者 使える期間 あと90日/);
    assert.equal((await member.get("/staff/t/umi")).status, 200);

    joinedAgo("umi", MEMBER, 200);
    assert.equal((await member.get("/staff/t/umi")).status, 403);
    assert.match((await admin.get(staffing("/umi"))).text, />続ける</);
    assert.equal(await act(admin, `/umi/members/${memberId("umi", MEMBER)}/renew`), "renewed");
    assert.equal((await member.get("/staff/t/umi")).status, 200);
  },
);

await step("残りが 14 日を切った担当者がいると、代表者と管理者の「今日」に知らせが出る。続けると消える", async () => {
  const notice = page.locator(".alert").filter({ hasText: "使い続けるかの確認" });
  joinedAgo("umi", MEMBER, 76);
  await page.goto(`${B}/staff/t/umi`);
  assert.equal(await notice.count(), 0, "あと 14 日");
  joinedAgo("umi", MEMBER, 77);
  await page.reload();
  assert.equal(
    await textOf(notice),
    "使い続けるかの確認が要るスタッフがいます：高橋 一（あと13日）。スタッフの一覧で確かめる",
  );
  assert.match((await admin.get("/staff/t/umi")).text, /高橋 一（あと13日）/);
  assert.doesNotMatch((await member.get("/staff/t/umi")).text, /使い続けるかの確認/, "担当者には出ない");
  await notice.getByRole("link").click();
  await page.waitForURL(LIST);
  await row(MEMBER).getByRole("button", { name: "続ける", exact: true }).click();
  await page.waitForURL(`${LIST}?done=renewed`);
  await page.goto(`${B}/staff/t/umi`);
  assert.equal(await notice.count(), 0);
  assert.deepEqual(unexpected(problems), [], "ブラウザのエラー（CSP 違反を含む）がない");
  await browser.close();
});

await step("招待・招待の取り消し・続ける・役割の変更・解除が、操作した人と一緒に操作の記録に残る", async () => {
  const rows = q(
    `SELECT DISTINCT "actorId", "action" FROM "auditLog" WHERE "action" LIKE 'staff.%' ORDER BY "actorId", "action"`,
  ).map((r) => `${r.actorId} ${r.action}`);
  for (const row of [
    `${staffId(ADMIN)} staff.invite`,
    `${staffId(OWNER)} staff.cancel_invite`,
    `${staffId(ADMIN)} staff.renew`,
    `${staffId(OWNER)} staff.renew`,
    `${staffId(ADMIN)} staff.change_role`,
    `${staffId(ADMIN)} staff.remove`,
  ])
    assert.ok(rows.includes(row), row);
  assert.equal(q('SELECT 1 FROM "auditLog" WHERE "actorId" = ?', staffId(MEMBER)).length, 0, "断った操作は記録しない");
  assert.equal(q('SELECT 1 FROM "auditLog" WHERE "targetId" LIKE ?', "%@%").length, 0, "アドレスは残さない");
});
