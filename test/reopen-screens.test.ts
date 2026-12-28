// 誤りや知らせを出した画面は、アドレスがフォームの送り先のままなので、読み込み直すか、履歴から開き直すと、そのアドレスが GET で開く。「ページが
// 見つかりません」にせず、元の画面へ戻すこと（#249）。どの経路にも、開き直す先があるか、画面を返さない（押すだけで移る）かの、どちらかにする
import assert from "node:assert/strict";
import { test } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addAdmin,
  ADMIN,
  addMember,
  addStaff,
  addTenant,
  answerAs,
  inviteStaff,
  keeps,
  lastCode,
  MINUTE,
  OWNER,
  screen,
  sendOwn,
  signedIn,
  signedInAdmin,
  signedInStaff,
  signInWith,
  staffTab,
  startAt,
  type Tab,
  TARO,
} from "./flows.ts";
import { codeRoutes } from "./routes.ts";

/** 押すだけで、いつもほかの画面へ移る（画面を返さない）ので、開き直す先が要らない送り先 */
const ONLY_MOVES = [
  "/account/delete/revoke",
  "/admin/admins/:id/:operation{cancel|disable|reset-passkey}",
  "/admin/logout",
  "/admin/tenants/:id/:operation{disable|enable}",
  "/admin/tenants/:id/invitations/:invitationId/cancel",
  "/f/:slug/phone/skip",
  "/login/:provider{line|google}",
  "/logout",
  "/mypage/area/delete",
  "/push",
  "/push/off",
  "/reauth/:provider{line|google}",
  "/reservations/:id/share/stop",
  "/reservations/waits/:eventId/stop",
  "/sessions/revoke-others",
  "/signup/cancel",
  "/staff/logout",
  "/staff/sessions/revoke-others",
  "/staff/t/:id/bookings/:bookingId/team-name",
  "/staff/t/:id/bookings/:bookingId/visit",
  "/staff/t/:id/events/:eventId/entries/:entryId/visit",
  "/staff/t/:id/settings/courts/:courtId/:operation{up|down|hide|show}",
  "/staff/t/:id/settings/courts/:courtId/rates/:rateId/delete",
  "/staff/t/:id/settings/courts/:courtId/rates/copy",
  "/staff/t/:id/settings/publish",
  "/staff/t/:id/settings/staff/invitations/:invitationId/cancel",
  "/staff/t/:id/settings/staff/members/:memberId/:operation{role|remove}",
  "/staff/t/:id/settings/staff/members/:memberId/renew",
  "/staff/t/:id/settings/unpublish",
  "/staff/t/:id/setup",
  "/unlink/line/revoke",
];

test("送った結果の画面を開き直せない（GET の無い）送り先は、押すだけでほかの画面へ移るものだけ", async () => {
  const routes = await codeRoutes();
  const opens = new Set(routes.flatMap(({ method, path }) => (method === "GET" ? [path] : [])));
  const posts = new Set(routes.flatMap(({ method, path }) => (method === "POST" ? [path] : [])));
  assert.deepEqual([...posts].filter((path) => !opens.has(path)).sort(), [...ONLY_MOVES].sort());
});

/**
 * 結果の画面（アドレスは path）を、読み込み直したところ。何も変えず（コードも送らず、Cookie も変えず）、to へ移る。移った先の画面と、開き直して
 * から出るまでの問い合わせの数も返す
 */
async function reload(app: App, tab: Tab, path: string, to: string) {
  let queries = 0;
  app.hook.before = () => {
    queries++;
  };
  const { moved, page } = await keeps(app, async () => {
    const moved = await tab.get(path);
    return { moved, page: await tab.get(to) };
  });
  app.hook.before = () => {};
  assert.deepEqual([moved.location, moved.headers.getSetCookie()], [to, []], path);
  assert.equal(page.status, 200, path);
  return { queries, ...screen(page) };
}

/** コードでのログイン。emails は、コードを使えるアドレスと、使えないアドレス */
const CODE_LOGINS = [
  { who: "お客さん", path: "/login/email", emails: [TARO, "hanako@example.jp"], next: "?next=%2Freservations" },
  { who: "スタッフ", path: "/staff/login", emails: [OWNER, "stranger@example.jp"], next: "?next=/staff/account" },
  { who: "サービス管理者", path: "/admin/login", emails: [ADMIN, "stranger@example.jp"], next: "?next=/admin/passkey" },
];
for (const { who, path, emails, next } of CODE_LOGINS)
  test(`${who}のログイン: コードの再送か確かめの後に開き直すと、コードを送らずに、コードを入れる画面に戻り、戻り先も引き継ぐ。使えるアドレスでもそうでなくても、同じに見える`, async (t) => {
    const app = startAt(t);
    addMember(app);
    addTenant(app, "t1", "うみ");
    addStaff(app, "s1", OWNER, "t1", "owner");
    addAdmin(app);
    for (const query of ["", next]) {
      const seen = [];
      for (const email of emails) {
        app.db.exec('DELETE FROM "throttle"');
        const tab = app.browser();
        const code = `${path}/code${query}`;
        assert.equal((await tab.post(path + query, { email })).location, code);
        const resent = await tab.post(`${path}/resend${query}`);
        assert.equal(resent.status, 200);
        const afterResend = await reload(app, tab, `${path}/resend${query}`, code);
        const wrong = await tab.post(`${path}/verify${query}`, { otp: "1" });
        assert.equal(wrong.status, 400);
        const afterVerify = await reload(app, tab, `${path}/verify${query}`, code);
        assert.equal(afterVerify.heading, "認証コードの入力");
        seen.push({ afterResend, afterVerify });
        // 使えるアドレスなら、戻った画面から、届いているコードで進める
        if (email !== emails[0]) continue;
        await app.settle();
        const [verify = ""] = afterVerify.actions;
        const { location } = await tab.post(verify.split(" ")[0] ?? "", { otp: lastCode(app) });
        assert.match(location ?? "", /^\/(mypage|reservations|staff|staff\/account|admin\/passkey)$/);
      }
      assert.deepEqual(seen[1], seen[0]);
      // アドレスを入れていない人は、はじめの画面へ
      const guest = app.browser();
      for (const last of ["/resend", "/verify"]) {
        const { location } = await guest.get(path + last + query);
        assert.equal(location, `${path}/code${query}`);
        assert.equal((await guest.get(location ?? "")).location, `${path.replace(/\/email$/, "")}${query}`);
      }
    }
  });

test("メールアドレスの変更: コードの再送か確かめの後に開き直すと、コードを入れる画面に戻り、届いているコードで変えられる。ログインしていなければ、ログイン画面へ", async (t) => {
  const { app, tab } = await signedIn(t);
  const code = "/email/change/code";
  assert.equal((await tab.post("/email/change", { member: "u1", email: "new@example.jp" })).location, code);
  assert.equal((await tab.post("/email/change/resend", { member: "u1" })).status, 200);
  await reload(app, tab, "/email/change/resend", code);
  assert.equal((await tab.post("/email/change/verify", { member: "u1", otp: "1" })).status, 400);
  await reload(app, tab, "/email/change/verify", code);
  const done = await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) });
  assert.equal(done.location, "/mypage?done=email");
  const guest = app.browser();
  assert.equal((await guest.get((await guest.get("/email/change/resend")).location ?? "")).location, "/login");
});

test("会員登録: コードの再送の後に開き直すと、コードを入れる画面に戻り、届いているコードで登録できる", async (t) => {
  const app = startApp(t); // 登録の期限は、DB の時計でも比べるので、時計を止めない
  const tab = app.browser();
  answerAs(t, { sub: "S-1", name: "花子" });
  await signInWith(tab, "line");
  const verify = "/signup/verify";
  assert.equal((await tab.post("/signup", { username: "はなこ", email: "hanako@example.jp" })).location, verify);
  assert.equal((await tab.post("/signup/resend")).status, 200);
  const page = await reload(app, tab, "/signup/resend", verify);
  assert.ok(page.actions.some((action) => action.startsWith(`${verify} `)));
  assert.equal((await tab.post(verify, { otp: lastCode(app) })).location, "/mypage/area?done=registered");
  const guest = app.browser();
  assert.equal((await guest.get((await guest.get("/signup/resend")).location ?? "")).location, "/login");
});

test("本人確認: コードを送った後か確かめた後に開き直すと、本人確認の画面に戻り、続きの操作に進める", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.tick(10 * MINUTE);
  assert.equal((await tab.get("/email/change")).location, "/reauth");
  assert.equal((await tab.post("/reauth/email")).status, 200);
  await reload(app, tab, "/reauth/email", "/reauth");
  assert.equal((await tab.post("/reauth/email/verify", { otp: "1" })).status, 400);
  const page = await reload(app, tab, "/reauth/email/verify", "/reauth");
  assert.equal(page.heading, "本人確認");
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
});

test("マイページ: お客様情報とアイコンの誤りを出した画面を開き直すと、マイページに戻る。ログインしていなければ、ログイン画面へ", async (t) => {
  const { app, tab } = await signedIn(t);
  const guest = app.browser();
  assert.equal((await tab.post("/mypage/customer", { revision: "x" })).status, 400);
  assert.equal((await tab.upload("/mypage/public-profile", { member: "u1", username: "" })).status, 400);
  for (const [path, to] of [
    ["/mypage/customer", "/mypage?edit=customer#customer"],
    ["/mypage/public-profile", "/mypage"],
  ] as const) {
    assert.equal((await reload(app, tab, path, to)).title, "マイページ");
    assert.equal((await guest.get((await guest.get(path)).location ?? "")).location, "/login");
  }
});

test("スタッフ: 名前・招待への参加・貸し切りのコート・招待の誤りを出した画面を開き直すと、元の画面に戻る。使えない人には、元の画面を開いたときと同じ", async (t) => {
  const { app, tab } = await signedInStaff(t);
  inviteStaff(app, "i1", "t1", OWNER);
  const SETTINGS = "/staff/t/t1/settings";
  const invalid = [
    [await sendOwn(tab, "/staff/name", { name: "" }), "/staff/name", "/staff/account"],
    [
      await sendOwn(tab, "/staff/invitations/i1/accept", { name: "" }),
      "/staff/invitations/i1/accept",
      "/staff/account",
    ],
    [await tab.post(`${SETTINGS}/courts/joined`), `${SETTINGS}/courts/joined`, `${SETTINGS}/courts`],
    [await tab.post(`${SETTINGS}/staff/invite`, { email: "x" }), `${SETTINGS}/staff/invite`, `${SETTINGS}/staff`],
  ] as const;
  addStaff(app, "s2", "member@example.jp", "t1", "member");
  const member = await staffTab(app, "member@example.jp");
  for (const [sent, path, to] of invalid) {
    assert.equal(sent.status, 400, path);
    await reload(app, tab, path, to);
    for (const other of [member, app.browser()]) {
      const follow = async (at: string) => {
        const res = await other.get(at);
        const end = res.location === to ? await other.get(to) : res;
        return [end.status, end.location, screen(end).heading];
      };
      assert.deepEqual(await follow(path), await follow(to), path);
    }
  }
});

test("サービス管理者: 招待と会員の操作の誤りを出した画面を開き直すと、元の画面に戻る。ログインしていないか、確認から 10 分を過ぎた人は、確かめてから元の画面へ", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { app, tab } = await signedInAdmin(t);
  addTenant(app, "t1", "うみ");
  addMember(app);
  const pages = [
    ["/admin/admins/invite", "/admin/admins"],
    ["/admin/tenants/t1/invite", "/admin/tenants/t1"],
    ...["email", "phone/remove", "suspend", "resume"].map((path) => [`/admin/members/u1/${path}`, "/admin/members/u1"]),
  ].map(([path = "", to = ""]) => ({ path, to }));
  for (const { path, to } of pages) {
    assert.equal((await tab.post(path, { email: "x" })).status, 400, path);
    await reload(app, tab, path, to);
  }
  t.mock.timers.tick(11 * MINUTE);
  for (const who of [tab, app.browser()])
    for (const { path, to } of pages) {
      const { location } = await who.get(path);
      assert.deepEqual([location, (await who.get(to)).location], Array(2).fill(`/admin/login?next=${to}`), path);
    }
});
