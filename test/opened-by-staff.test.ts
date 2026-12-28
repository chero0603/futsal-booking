// スタッフかサービス管理者が画面を開いた後に、同じブラウザで別の人がログインしたとき（#190）。残っていた画面から、自分のアカウントを変える
// 送信をしても、何も変えずに、いまの人の画面を見せ直す（src/http/opened-by.ts・src/infra/auth-common.ts の refuseSwitched）。会員の画面は
// test/opened-by.test.ts。画面を開いた人を確かめない送信は、理由を付けて UNCHECKED に並べる
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import type { App } from "./app.ts";
import {
  addAdmin,
  addAdminPasskey,
  addStaff,
  addTenant,
  inviteStaff,
  keeps,
  lastCode,
  MINUTE,
  named,
  reopens,
  rows,
  screen,
  sentBy,
  staffTab,
  startAt,
  type Tab,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { codeRoutes } from "./routes.ts";
import { authenticator, openedBy, openerOf, passkeySignIn, registerPasskey } from "./webauthn.ts";

const DAY = 24 * 60 * MINUTE;
const ACCOUNT = "/staff/account";
const [SATO, TANAKA] = ["sato@example.jp", "tanaka@example.jp"];
const [ABE, BABA] = ["abe@example.jp", "baba@example.jp"];
const noticeFor = (email: string) =>
  `error: 画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまは、${email} でログインしています。その方のまま続けるときだけ、もう一度操作してください。`;
/** パスキーの登録の画面に出す、だれのアカウントに登録するか */
const whose = (html: string) =>
  /<div class="callout whose">.*?<span class="sub">このアカウントに登録します<\/span><br><strong>(.*?)<\/strong>/s.exec(
    html,
  )?.[1] ?? null;

/** 同じブラウザで、スタッフか管理者（side）の email の人が、メールのコードでログインし直す */
async function enter(app: App, tab: Tab, side: "staff" | "admin", email: string) {
  app.db.exec('DELETE FROM "throttle"');
  await tab.post(`/${side}/logout`);
  await tab.post(`/${side}/login`, { email });
  await app.settle();
  assert.equal((await tab.post(`/${side}/login/verify`, { otp: lastCode(app) })).status, 302);
}
const page = async (tab: Tab, path: string) => {
  const res = await tab.get(path);
  assert.equal(res.status, 200, path);
  return res.text;
};

/**
 * 施設「うみ」に、スタッフの佐藤（s1・担当者）と田中（s2・代表者）がいる。田中は、スマホでもログインしていて、パスキー key がある。佐藤が
 * ログインして画面を開く（open）。そのまま、同じブラウザで、佐藤がログアウトして、田中がログインしたところ
 */
async function switched<T>(t: TestContext, open: (tab: Tab) => Promise<T>) {
  const app = startAt(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", SATO, "t1", "member");
  addStaff(app, "s2", TANAKA, "t1", "owner");
  named(app, "s1", "佐藤 店長");
  named(app, "s2", "田中 受付");
  const phone = await staffTab(app, TANAKA);
  const key = authenticator();
  assert.equal(await registerPasskey(phone, key, "/staff"), 200);
  const tab = await staffTab(app, SATO);
  const opened = await open(tab);
  await enter(app, tab, "staff", TANAKA);
  await app.settle();
  return { app, tab, phone, key, opened };
}
const names = (app: App) => rows(app, "staffUser", "email", "name");

// ---------- スタッフのアカウントの画面 ----------

for (const [name, action, values, done] of [
  ["自分の名前", "/staff/name", { name: "佐藤 店長" }, "named"],
  ["ほかの端末をログアウト", "/staff/sessions/revoke-others", {}, "revoked"],
] as const)
  test(`${name}: スタッフがアカウントの画面を開いたまま、別のスタッフがログインした後に、残っていた画面から送ると、何も変えずに、いまの人の画面を見せ直す。その画面からは続けられる`, async (t) => {
    const { app, tab, phone, key, opened } = await switched(t, (tab) => page(tab, ACCOUNT));
    const send = (html: string) => tab.post(action, { ...sentBy(html), ...values });
    assert.equal(reopens(await keeps(app, () => send(opened))), ACCOUNT);
    assert.equal((await phone.get("/staff/t/t1")).status, 200, "ほかの端末もログインしたまま");
    assert.equal(await passkeySignIn(app.browser(), key, "/staff"), 200, "パスキーも残る");
    const shown = await tab.get(ACCOUNT);
    assert.deepEqual([shown.status, screen(shown).notices], [200, [noticeFor(TANAKA)]]);
    assert.equal(screen(shown).values["name"], "田中 受付");
    assert.equal((await send(shown.text)).location, `${ACCOUNT}?done=${done}`);
  });

test("ログインから 10 分を過ぎた後でも、残っていた画面からは、本人の確認を求めずに、いまの人の画面を見せ直す", async (t) => {
  const { app, tab, opened } = await switched(t, (tab) => page(tab, ACCOUNT));
  t.mock.timers.setTime(T0 + 2 * DAY);
  for (const action of ["/staff/sessions/revoke-others", "/staff/name"])
    assert.equal(reopens(await keeps(app, () => tab.post(action, { ...sentBy(opened), name: "佐藤" }))), ACCOUNT);
});

test("招待への参加: 名前の無い人が画面を開いたまま、招待された別の人がログインした後に、残っていた画面から参加を押すと、名前も所属も変えずに、いまの人の画面を見せ直す", async (t) => {
  const app = startAt(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", SATO, "t1", "owner");
  inviteStaff(app, "i1", "t1", ABE);
  inviteStaff(app, "i2", "t1", BABA);
  const tab = await staffTab(app, ABE);
  const opened = await page(tab, ACCOUNT);
  await enter(app, tab, "staff", BABA);
  const accept = (id: string, html: string, name: string) =>
    tab.post(`/staff/invitations/${id}/accept`, { ...sentBy(html), name });
  for (const id of ["i1", "i2"])
    assert.equal(reopens(await keeps(app, () => accept(id, opened, "阿部 新人"))), ACCOUNT, id);
  const shown = await tab.get(ACCOUNT);
  assert.deepEqual([screen(shown).notices, screen(shown).values["name"]], [[noticeFor(BABA)], ""]);
  assert.equal((await accept("i2", shown.text, "馬場 新人")).location, `${ACCOUNT}?done=joined`);
  assert.deepEqual(names(app), [
    [SATO, ""],
    [ABE, ""],
    [BABA, "馬場 新人"],
  ]);
});

test("招待への参加: 使えない招待（別の人あて・期限切れ・取り消し済み・停止中の施設・無い招待）では、名前も保存しない", async (t) => {
  const app = startAt(t);
  addTenant(app, "t1", "うみ");
  addTenant(app, "t2", "やま");
  addStaff(app, "s1", SATO, "t1", "owner");
  for (const id of ["ok", "expired", "canceled"]) inviteStaff(app, id, "t1", ABE);
  inviteStaff(app, "other", "t1", BABA);
  inviteStaff(app, "stopped", "t2", ABE);
  app.db.exec(`UPDATE "tenantInvitation" SET "expiresAt" = '2020-01-01T00:00:00.000Z' WHERE "id" = 'expired';
    UPDATE "tenantInvitation" SET "status" = 'canceled' WHERE "id" = 'canceled';
    UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 't2'`);
  const tab = await staffTab(app, ABE);
  const sent = { ...sentBy(await page(tab, ACCOUNT)), name: "阿部 新人" };
  const accept = (id: string) => tab.post(`/staff/invitations/${id}/accept`, sent);
  for (const id of ["other", "expired", "canceled", "stopped", "none"])
    assert.equal((await keeps(app, () => accept(id))).location, `${ACCOUNT}?done=failed`, id);
  assert.equal((await accept("ok")).location, `${ACCOUNT}?done=joined`);
  assert.deepEqual(names(app).at(-1), [ABE, "阿部 新人"]);
});

// ---------- パスキーの登録（画面のスクリプトが、API を直接呼ぶ） ----------

const REFUSED = [409, "MEMBER_SWITCHED"];
const answer = ({ status, text }: { status: number; text: string }) => {
  const { code } = z.object({ code: z.string() }).parse(JSON.parse(text));
  return [status, code];
};
/** side の人の、登録の API を呼ぶ */
const registration = (tab: Tab, side: "staff" | "admin") => {
  const api = `/${side}/api/auth/passkey`;
  return {
    start: (opener: string | null) =>
      openedBy(tab, opener, () => tab.get(`${api}/generate-register-options?name=iPhone`)),
    finish: (opener: string | null, response: unknown) =>
      openedBy(tab, opener, () => tab.json(`${api}/verify-registration`, { response })),
  };
};

/** 招待されたばかりの管理者 2 人（a1・a2）。a1 がコードで入って画面を開いたまま、同じブラウザで a2 がコードで入ったところ */
async function switchedAdmin<T>(t: TestContext, open: (tab: Tab) => Promise<T>) {
  const app = startAt(t);
  addAdmin(app, "a1", ABE);
  addAdmin(app, "a2", BABA);
  const tab = app.browser();
  await enter(app, tab, "admin", ABE);
  const opened = await open(tab);
  await enter(app, tab, "admin", BABA);
  return { app, tab, opened };
}

for (const { who, side, table, ids, emails, setUp, saved } of [
  {
    who: "スタッフ",
    side: "staff",
    table: "staffPasskey",
    ids: ["s1", "s2"],
    emails: [SATO, TANAKA],
    setUp: switched,
    saved: [["s2"], ["s2"]], // 1 つは、スマホで登録したもの
  },
  {
    who: "サービス管理者",
    side: "admin",
    table: "adminPasskey",
    ids: ["a1", "a2"],
    emails: [ABE, BABA],
    setUp: switchedAdmin,
    saved: [["a2"]],
  },
] as const)
  test(`${who}のパスキーの登録: 画面を開いたまま、別の人がログインした後に登録すると、どの途中で替わっていても、登録せずに断る。いまの人の画面からは登録できる`, async (t) => {
    const key = authenticator();
    const { app, tab, opened } = await setUp(t, async (tab) => {
      const html = await page(tab, `/${side}/passkey`);
      const opener = openerOf(html);
      const res = await registration(tab, side).start(opener);
      assert.equal(res.status, 200);
      const options: unknown = JSON.parse(res.text);
      return { opener, to: whose(html), options };
    });
    const { start, finish } = registration(tab, side);
    assert.deepEqual(answer(await keeps(app, () => start(opened.opener))), REFUSED);
    // 端末が確かめている間に替わった
    assert.deepEqual(answer(await keeps(app, () => finish(opened.opener, key.register(opened.options)))), REFUSED);

    assert.deepEqual([opened.to, opened.opener], [emails[0], ids[0]]);
    // 断られたら、画面のスクリプトが、この URL を開く
    assert.equal(reopens(await tab.get(`/${side}/passkey?switched=1`)), `/${side}/passkey`);
    const shown = await tab.get(`/${side}/passkey`);
    assert.deepEqual([shown.status, screen(shown).notices], [200, [noticeFor(emails[1])]]);
    assert.deepEqual([whose(shown.text), openerOf(shown.text)], [emails[1], ids[1]]);
    const mine: unknown = JSON.parse((await start(ids[1])).text);
    // いまの人の途中の登録でも、番号が違うか、無ければ保存しない
    for (const other of [ids[0], null])
      assert.deepEqual(answer(await keeps(app, () => finish(other, key.register(mine)))), REFUSED);
    assert.equal((await finish(ids[1], key.register(mine))).status, 200);
    assert.deepEqual(rows(app, table, "userId"), saved);
    assert.equal(await passkeySignIn(app.browser(), key, `/${side}`), 200);
  });

test("パスキーの登録: 開いた人の番号が無い・書き換えられた要求は、登録を始めさせない。ログインしていなければ、今までどおり 401", async (t) => {
  const { app, tab } = await switched(t, async () => null);
  addAdmin(app, "a1", ABE);
  await enter(app, tab, "admin", ABE);
  for (const [side, id] of [
    ["staff", "s2"],
    ["admin", "a1"],
  ] as const) {
    for (const opener of [null, "", "s1", id.toUpperCase(), `${id},${id}`])
      assert.deepEqual(
        answer(await keeps(app, () => registration(tab, side).start(opener))),
        REFUSED,
        `${side} ${opener}`,
      );
    for (const opener of [null, id]) assert.equal((await registration(app.browser(), side).start(opener)).status, 401);
  }
});

test("スタッフのパスキーの登録: 見せ直す画面で、本人の確認を挟んでも、理由を出す", async (t) => {
  const { app, tab } = await switched(t, async () => null);
  const path = "/staff/passkey";
  t.mock.timers.tick(11 * MINUTE);
  assert.equal(reopens(await tab.get(`${path}?switched=1`)), path);
  const { location } = await tab.get(path);
  assert.equal(location, `/staff/login?next=${path}`);
  assert.equal(screen(await tab.get(location ?? "")).values["email"], TANAKA);
  const code = (await tab.post(location ?? "", { email: TANAKA })).location;
  assert.equal(code, `/staff/login/code?next=${path}`);
  await app.settle();
  const [verify = ""] = screen(await tab.get(code ?? "")).actions;
  const back = await tab.post(verify.split(" ")[0] ?? "", { otp: lastCode(app) });
  assert.equal(back.location, path);
  assert.deepEqual(screen(await tab.get(path)).notices, [noticeFor(TANAKA)]);
});

test("サービス管理者のパスキーの登録: 見せ直すときに、いまの人がもう登録を済ませていれば、理由を添えて、ログインの画面へ案内する", async (t) => {
  const { app, tab } = await switchedAdmin(t, async () => null);
  addAdminPasskey(app, "a2");
  const login = "/admin/login";
  /** 断られたときに、画面のスクリプトが開く URL から、転送をたどる */
  const refused = async (tab: Tab) => {
    const passkey = (await tab.get("/admin/passkey?switched=1")).location;
    assert.equal(passkey, "/admin/passkey");
    return (await tab.get(passkey)).location;
  };
  assert.equal(await refused(tab), login);
  assert.deepEqual(screen(await tab.get(login)).notices, [noticeFor(BABA)]);
  // パスキーでログインしている人
  app.db.exec(`UPDATE "adminSession" SET "passkeyId" = 'passkey-a2'`);
  assert.equal(await refused(tab), login);
  const shown = screen(await tab.get(login));
  assert.deepEqual([shown.heading, shown.notices], ["パスキーで確認", [noticeFor(BABA)]]);
  // ログインしていなければ、理由は出さない
  const guest = app.browser();
  assert.equal(await refused(guest), login);
  assert.deepEqual(screen(await guest.get(login)).notices, []);
});

// ---------- スタッフと管理者の画面の送信の総当たり ----------

/** 施設の番号が URL に入っている送信 */
const inFacility = (paths: string[]) => paths.map((path) => `POST /staff/t/:id/${path}`);
/**
 * 開いた人を確かめなくてよい送信と、その理由。施設の中の送信は、どれも、いまのログインの所属と役割を引き直す。ただし、それだけでは、後の人の
 * アカウントや所属を変えない理由にならないので、何を変えるのかも書く
 */
const UNCHECKED: [reason: string, routes: string[]][] = [
  [
    "ログインとログアウト。だれになるかを決めるだけで、ログイン中の人のアカウントは変えない",
    ["staff", "admin"].flatMap((side) =>
      ["login", "login/resend", "login/verify", "logout"].map((path) => `POST /${side}/${path}`),
    ),
  ],
  [
    "画面のスクリプトが呼ぶ、パスキーの登録とログイン（呼ぶ API は test/opened-by.test.ts）。登録は、上のテストで確かめる",
    ["staff", "admin"].map(
      (side) =>
        `POST /${side}/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}`,
    ),
  ],
  [
    "サービス管理者の仕事。相手は、URL かフォームの管理者・施設・会員で、だれが押しても同じ。自分のアカウントは変えない",
    [
      "POST /admin/admins/invite",
      "POST /admin/admins/:id/:operation{cancel|disable|reset-passkey}",
      "POST /admin/tenants",
      "POST /admin/tenants/:id/invite",
      "POST /admin/tenants/:id/invitations/:invitationId/cancel",
      "POST /admin/tenants/:id/:operation{disable|enable}",
      "POST /admin/members",
      "POST /admin/members/:id/email",
      "POST /admin/members/:id/phone/remove",
      "POST /admin/members/:id/suspend",
      "POST /admin/members/:id/resume",
    ],
  ],
  [
    "施設の予約・休業・イベント・お客さん。変えるのは施設のもので、押した人のアカウントと所属は変えない",
    inFacility([
      "schedule/new",
      "bookings/:bookingId/cancel",
      "bookings/:bookingId/edit",
      "bookings/:bookingId/team-name",
      "bookings/:bookingId/visit",
      "closures/:useId/edit",
      "closures/:useId/remove",
      "customers",
      "customers/csv/:only",
      "customers/new",
      "customers/:customerId/edit",
      "customers/:customerId/merge/:otherId",
      "customers/:customerId/note",
      "events/new",
      "events/:eventId/cancel",
      "events/:eventId/edit",
      "events/:eventId/entries/:entryId/cancel",
      "events/:eventId/entries/:entryId/visit",
      "events/:eventId/entries/new",
      "events/:eventId/message",
      "events/week",
      "events/week/:runId",
      "import/bookings",
      "import/closures",
      "import/customers",
      "import/runs/:runId",
      "stats/:kind{courts|events|cancels|away}/:from/:to",
    ]),
  ],
  [
    "施設の設定。変えるのは施設のもので、押した人のアカウントと所属は変えない",
    inFacility([
      "settings",
      "settings/booking",
      "settings/cancel-fees",
      "settings/checkin/renew",
      "settings/courts",
      "settings/courts/joined",
      "settings/courts/:courtId",
      "settings/courts/:courtId/:operation{up|down|hide|show}",
      "settings/courts/:courtId/rates",
      "settings/courts/:courtId/rates/copy",
      "settings/courts/:courtId/rates/:rateId/delete",
      "settings/kinds",
      "settings/publish",
      "settings/unpublish",
    ]),
  ],
  [
    "施設のスタッフの管理。相手は、URL の所属・招待か、フォームのアドレスで決まる。だれが押しても、同じ人の所属だけが変わる",
    inFacility([
      "settings/staff/invite",
      "settings/staff/invitations/:invitationId/cancel",
      "settings/staff/members/:memberId/renew",
      "settings/staff/members/:memberId/:operation{role|remove}",
    ]),
  ],
];
const unchecked = UNCHECKED.flatMap(([, routes]) => routes);

test("スタッフと管理者の画面の送信は、開いた人の番号が違っても、無くても、形が違っても、何も変えずに、ログイン中の人の画面を見せ直す。確かめないものは、理由を UNCHECKED に書く", async (t) => {
  const routes = [
    ...new Set(
      (await codeRoutes())
        .filter(({ method, path }) => method !== "GET" && /^\/(staff|admin)(\/|$)/.test(path))
        .map(({ method, path }) => `${method} ${path}`),
    ),
  ].sort();
  assert.deepEqual(
    unchecked.filter((route) => !routes.includes(route)),
    [],
    "もう無い送信",
  );
  const checked = routes.filter((route) => !unchecked.includes(route));
  assert.ok(checked.length >= 3, checked.join());
  const { app, tab } = await switched(t, (tab) => page(tab, ACCOUNT));
  for (const route of checked) {
    const path = route.replace("POST ", "").replaceAll(/:\w+/g, "none");
    for (const [label, send] of [
      ["番号が無い", () => tab.post(path, { name: "佐藤" })],
      ...["s1", "nobody", "", " s2", "S2"].map(
        (member) => [member, () => tab.post(path, { member, name: "佐藤" })] as const,
      ),
      ["ファイル", () => tab.upload(path, { member: new Blob(["s2"]) })],
      ["JSON", () => tab.json(path, { member: "s2" })],
    ] as const)
      assert.equal(reopens(await keeps(app, send)), ACCOUNT, `${route} ${label}: 開いた人を確かめていない`);
  }
});
