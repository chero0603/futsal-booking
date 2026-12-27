// 施設の作成・停止・再開と代表者の招待（src/features/admin/tenants.ts）、招待への参加（src/features/staff/routes.ts）と、
// 停止した施設の画面。DB は test/tenant-db.test.ts、決まりは docs/rules.md「施設とスタッフ」
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORIGIN } from "./app.ts";
import {
  addStaff,
  addTenant,
  adminTab,
  inviteStaff,
  MINUTE,
  named,
  OWNER,
  rows,
  screen,
  sendOwn,
  signedInAdmin,
  signedInStaff,
  staffTab,
  type Tab,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { names, plain } from "./ledger.ts";

const TENANTS = "/admin/tenants";
const ACCOUNT = "/staff/account";
const NEWCOMER = "new@example.jp";
const DAY = 24 * 60 * MINUTE;
const FAILED =
  "error: 参加できませんでした。招待の期限が切れたか、取り消された可能性があります。招待した方にお問い合わせください。";

/** page の画面で label のボタンを押した後に開く画面 */
const pressed = async (tab: Tab, page: string, label: string) => {
  const action = screen(await tab.get(page)).actions.find((one) => one.endsWith(` ${label}`)) ?? assert.fail(label);
  return screen(await tab.get((await tab.post(action.split(" ")[0] ?? "")).location ?? ""));
};
/** 見出し heading の一覧を、1 件 1 行の文にする。ボタンも入る */
const list = async (tab: Tab, page: string, heading: string) => {
  const { text } = await tab.get(page);
  const section = text.split(`<h2>${heading}</h2>`)[1]?.split("</ul>")[0] ?? assert.fail(heading);
  return names(section, /<li[^>]*>(.*?)<\/li>/gs).map((row) => plain(row).replace(/ 期限: .*?日 [\d:]+/, ""));
};

test("管理者は施設を作り、代表者を招待し、招待を取り消せる。施設の画面のアドレスは、メールに書かず、管理画面に出す", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const { location } = await tab.post(TENANTS, { name: "さくらゴルフ" });
  const id = /^\/admin\/tenants\/([\w-]+)\?done=created$/.exec(location ?? "")?.[1] ?? assert.fail("作れない");
  const page = `${TENANTS}/${id}`;
  const created = screen(await tab.get(location ?? ""));
  assert.deepEqual(
    [created.title, created.notices],
    ["さくらゴルフ", ["info: 施設を作成しました。代表者を招待してください。"]],
  );
  assert.ok(
    (await tab.get(TENANTS)).text.includes(`<a href="${page}">さくらゴルフ</a><span class="tag">利用中</span>`),
  );

  const invited = await tab.post(`${page}/invite`, { email: NEWCOMER });
  assert.deepEqual(screen(await tab.get(invited.location ?? "")).notices, [
    "info: 招待のメールを送りました。メールにリンクは入っていないので、施設の画面のアドレスを本人に直接伝えてください。",
  ]);
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [NEWCOMER, "【テスト会員】施設の代表者への招待"]);
  assert.match(mail?.text ?? "", /「さくらゴルフ」の代表者/);
  assert.ok((await tab.get(page)).text.includes(`施設の画面（${ORIGIN}/staff/login）`));
  assert.deepEqual(await list(tab, page, "招待"), [`${NEWCOMER} 代表者 参加待ち 招待を取り消す`]);

  const [action = ""] = screen(await tab.get(page)).actions;
  assert.deepEqual((await pressed(tab, page, "招待を取り消す")).notices, ["info: 招待を取り消しました。"]);
  assert.deepEqual(await list(tab, page, "招待"), [`${NEWCOMER} 代表者 取り消し済み`]);
  const again = await tab.post(action.split(" ")[0] ?? "");
  assert.deepEqual(screen(await tab.get(again.location ?? "")).notices, [
    "error: 操作できませんでした。今の状態を確かめて、もう一度お試しください。",
  ]);
  assert.deepEqual(rows(app, "auditLog", "actorType", "actorId", "action", "targetType", "targetId"), [
    ["admin", "boss", "tenant.create", "tenant", id],
    ["admin", "boss", "tenant.invite", "tenant", id],
    ["admin", "boss", "tenant.cancel_invite", "tenant", id],
  ]);
});

test("管理者は、ストアの審査用の施設を作れる。審査用であることは、一覧と施設の画面と記録で分かり、後からは変えられない", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const wrong = await tab.post(TENANTS, { name: "", review: "1" });
  assert.equal(wrong.status, 400);
  assert.match(
    wrong.text,
    /id="review" name="review" value="1" checked>ストアの審査用の施設にする/,
    "選んだまま直せる",
  );
  const made = async (form: Record<string, string>) => {
    const { location } = await tab.post(TENANTS, form);
    return /^\/admin\/tenants\/([\w-]+)\?done=created$/.exec(location ?? "")?.[1] ?? assert.fail("作れない");
  };
  const [normal, review] = [await made({ name: "さくら" }), await made({ name: "みほん", review: "1" })];
  const list = (await tab.get(TENANTS)).text;
  assert.match(list, />さくら<\/a><span class="tag">利用中<\/span><\/div>/);
  assert.match(list, />みほん<\/a><span class="tag">利用中<\/span><span class="tag">審査用<\/span><\/div>/);
  const heading = async (id: string) =>
    plain(/<h1>(.*?)<\/h1>/.exec((await tab.get(`${TENANTS}/${id}`)).text)?.[1] ?? "");
  assert.deepEqual([await heading(normal), await heading(review)], ["さくら 利用中", "みほん 利用中 審査用"]);
  assert.doesNotMatch((await tab.get(`${TENANTS}/${normal}`)).text, /審査用/, "後から変える所は無い");
  assert.deepEqual(
    rows(app, "auditLog", "action", "targetId", "detail").filter(([action]) => action === "tenant.create"),
    [
      ["tenant.create", normal, null],
      ["tenant.create", review, "ストアの審査用"],
    ],
  );
});

test("管理画面の施設に、スタッフと招待が、役割と状態を付けて並ぶ。取り消せるのは、参加待ちの招待だけ", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  for (const [id, change] of [
    ["i1", ""],
    ["i2", `"expiresAt" = '2026-01-01T00:00:00.000Z'`],
    ["i3", `"status" = 'accepted', "role" = 'admin'`],
    ["i4", `"status" = 'canceled', "role" = 'owner'`],
  ] as const) {
    inviteStaff(app, id, "t1", `${id}@example.jp`);
    if (change) app.db.exec(`UPDATE "tenantInvitation" SET ${change} WHERE "id" = '${id}'`);
  }
  assert.deepEqual(await list(tab, `${TENANTS}/t1`, "スタッフ"), [`${OWNER} 代表者`]);
  assert.deepEqual((await list(tab, `${TENANTS}/t1`, "招待")).toSorted(), [
    "i1@example.jp 担当者 参加待ち 招待を取り消す",
    "i2@example.jp 担当者 期限切れ",
    "i3@example.jp 管理者 参加済み",
    "i4@example.jp 代表者 取り消し済み",
  ]);
});

test("招待は、別のアドレスの人には使えず、期限切れ・取り消し後・参加した後にも使えない", async (t) => {
  const { app, tab: other } = await signedInStaff(t);
  inviteStaff(app, "i1", "t1", NEWCOMER);
  app.db.exec(`UPDATE "tenantInvitation" SET "role" = 'admin'`);
  const newcomer = await staffTab(app, NEWCOMER);
  /** 招待に参加したときの知らせと、施設にいる人の役割 */
  const accept = async (tab: Tab) => {
    const { location } = await sendOwn(tab, "/staff/invitations/i1/accept", { name: "佐藤" });
    return [...screen(await tab.get(location ?? "")).notices, ...rows(app, "tenantMember", "role").flat()];
  };
  const change = (sql: string) => app.db.exec(`UPDATE "tenantInvitation" SET ${sql}`);
  assert.deepEqual(await accept(other), [FAILED, "owner"], "別のアドレス");
  change(`"expiresAt" = '2026-01-01T00:00:00.000Z'`);
  assert.deepEqual(await accept(newcomer), [FAILED, "owner"], "期限切れ");
  assert.doesNotMatch((await newcomer.get(ACCOUNT)).text, /参加する/, "使えない招待は出さない");
  change(`"expiresAt" = '2999-01-01T00:00:00.000Z', "status" = 'canceled'`);
  assert.deepEqual(await accept(newcomer), [FAILED, "owner"], "取り消し後");
  change(`"status" = 'pending'`);
  assert.deepEqual(await accept(newcomer), ["info: 施設に参加しました。", "owner", "admin"]);
  assert.deepEqual(await accept(newcomer), [FAILED, "owner", "admin"], "参加した後");
});

test("スタッフが送った招待は、7 日を過ぎると使えない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app, tab } = await signedInStaff(t);
  await tab.post("/staff/t/t1/settings/staff/invite", { email: NEWCOMER, role: "member" });
  const [[invitation] = []] = rows(app, "tenantInvitation", "id");
  t.mock.timers.setTime(T0 + 7 * DAY - MINUTE);
  const newcomer = await staffTab(app, NEWCOMER);
  /** 招待から time の後に、参加したときの知らせ */
  const accept = async (time: number) => {
    t.mock.timers.setTime(T0 + time);
    const { location } = await sendOwn(newcomer, `/staff/invitations/${String(invitation)}/accept`, { name: "佐藤" });
    return screen(await newcomer.get(location ?? "")).notices;
  };
  assert.deepEqual(await accept(7 * DAY + 1000), [FAILED]);
  assert.deepEqual(await accept(7 * DAY - MINUTE), ["info: 施設に参加しました。"]);
});

test("停止した施設は、ログイン中のスタッフもすぐ開けず、招待しても参加できない。ほかの施設は使え、再開すれば元に戻る", async (t) => {
  const { app, tab: owner } = await signedInStaff(t);
  const admin = await adminTab(app);
  addTenant(app, "t2", "やま");
  app.db.exec(
    `INSERT INTO "tenantMember" SELECT 's1-t2', 't2', "userId", "role", "createdAt", "renewedAt" FROM "tenantMember"`,
  );
  inviteStaff(app, "i1", "t1", NEWCOMER);
  const newcomer = await staffTab(app, NEWCOMER);
  named(app, "s1", "店長");
  const accept = async () => (await sendOwn(newcomer, "/staff/invitations/i1/accept", { name: "佐藤" })).location;
  const opened = async () => [(await owner.get("/staff/t/t1")).status, (await owner.get("/staff/t/t2")).status];
  const page = `${TENANTS}/t1`;
  assert.deepEqual(await opened(), [200, 200]);

  const disabled = await pressed(admin, page, "停止する");
  assert.deepEqual(disabled.notices, ["info: 施設を停止しました。"]);
  assert.deepEqual(disabled.heading, "うみ停止中");
  assert.deepEqual(await opened(), [404, 200]);
  assert.equal(await accept(), `${ACCOUNT}?done=failed`);
  // 停止中は、招待の欄を出さず、送られても招待しない
  assert.match((await admin.get(page)).text, /停止中の施設には招待できません。/);
  assert.ok(!disabled.actions.some((action) => action.startsWith(`${page}/invite `)));
  const sent = app.mails().length;
  assert.equal((await admin.post(`${page}/invite`, { email: "x@example.jp" })).location, `${page}?done=failed`);
  assert.equal(app.mails().length, sent);

  assert.deepEqual((await pressed(admin, page, "再開する")).notices, ["info: 施設を再開しました。"]);
  assert.deepEqual(await opened(), [200, 200]);
  assert.equal(await accept(), `${ACCOUNT}?done=joined`);
});
