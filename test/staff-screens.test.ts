// 施設のスタッフの画面（src/features/staff）: 入口、スタッフの管理、本人の確認、ほかの端末のログアウト、パスキー。
// 担当者とほかの施設の人が設定を開けないことは test/facility-screens.test.ts、招待への参加と施設の停止は test/tenant-screens.test.ts、
// 名前と 90 日ごとの確認は test/staff-renewal-screens.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addStaff,
  addTenant,
  inviteStaff,
  IPHONE,
  lastCode,
  MINUTE,
  operations,
  OWNER,
  rows,
  screen,
  sendOwn,
  signedInStaff,
  staffTab,
  type Tab,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { REVIEW, REVIEW_ON, skipWaits } from "./review.ts";
import { authenticator, type Key, openedBy, passkeySignIn, registerPasskey } from "./webauthn.ts";

const NEWCOMER = "new@example.jp";
const TENANT = "/staff/t/t1";
const MORE = `${TENANT}/more`;

test("ログイン画面の「会員の方はこちら」は、会員のログイン画面を開く", async (t) => {
  const tab = startApp(t).browser();
  const href = /会員の方は<a href="([^"]+)">こちら<\/a>/.exec((await tab.get("/staff/login")).text)?.[1];
  const page = await tab.get(href ?? assert.fail("会員のログイン画面へのリンクが無い"));
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>ログイン・会員登録<\/h1>/);
});

test("メニューの印は、下の階層の画面（入力の誤りを出した画面）でも、いちばん近いリンクに付く", async (t) => {
  const { tab } = await signedInStaff(t);
  /** 「いまの画面」の印が付いたリンクの文言 */
  const current = (page: { text: string }) => [...page.text.matchAll(/aria-current="page">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(current(await tab.get("/staff/t/t1")), ["今日"]);
  const invalid = await tab.post("/staff/t/t1/settings/staff/invite", { email: "", role: "member" });
  assert.equal(invalid.status, 400);
  assert.deepEqual(current(invalid), ["その他", "スタッフ"], "メニューと、設定のタブ");
  assert.deepEqual(current(await tab.get("/staff/passkey")), ["アカウント"], "施設を選ぶ前の画面");
});

test("メニューは 5 つで、数字・設定・使い方・アカウントは「その他」から開ける。設定は、代表者と管理者にだけ出る", async (t) => {
  const { app } = await signedInStaff(t);
  const links = (html: string) =>
    [...html.matchAll(/<a (?:[^>]* )?href="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[2], m[1]]);
  const menuOf = (html: string) => links(/<nav class="menu"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? "");
  const current = (html: string) => /<a href="([^"]*)" aria-current="page">/.exec(html)?.[1];
  for (const role of ["owner", "admin", "member"]) {
    app.db.exec('DELETE FROM "throttle"');
    addStaff(app, role, `${role}-1@example.jp`, "t1", role);
    const tab = await staffTab(app, `${role}-1@example.jp`);
    const { text } = await tab.get(MORE);
    assert.deepEqual(
      menuOf(text),
      [
        ["今日", TENANT],
        ["台帳", `${TENANT}/schedule`],
        ["イベント", `${TENANT}/events`],
        ["お客さん", `${TENANT}/customers`],
        ["その他", MORE],
      ],
      role,
    );
    const numbers = ["数字", `${TENANT}/stats`];
    const others = [
      ["使い方", `${TENANT}/help`],
      ["アカウント", "/staff/account"],
    ];
    const managing = [
      ["設定", `${TENANT}/settings`],
      ["まとめて取り込む", `${TENANT}/import/customers`],
    ];
    assert.deepEqual(
      links(text.split("<main")[1] ?? ""),
      [numbers, ...(role === "member" ? [] : managing), ...others],
      role,
    );
    for (const path of [
      MORE,
      `${TENANT}/stats`,
      `${TENANT}/help`,
      ...(role === "member" ? [] : [`${TENANT}/settings/courts`, `${TENANT}/log`]),
    ]) {
      const page = await tab.get(path);
      assert.equal(page.status, 200, path);
      assert.equal(current(page.text), MORE, path);
    }
    assert.equal(
      /「設定」/.test((await tab.get(`${TENANT}/help`)).text),
      role !== "member",
      "使い方にも、使えるものだけを書く",
    );
  }
});

test("ログインすると、所属が 1 つなら「今日」の画面が、2 つ以上なら施設を選ぶ画面が開く", async (t) => {
  const { app, tab } = await signedInStaff(t, "member");
  const entrance = async () => (await tab.get("/staff")).location;
  assert.equal(await entrance(), "/staff/t/t1");
  /** 選ぶ画面の、施設の名前・役割と、開けるもののリンク */
  const choices = async () => {
    const { text } = await tab.get("/staff/account");
    const [, list = ""] = /<h2>施設を選ぶ<\/h2>(.*?)<\/section>/s.exec(text) ?? [];
    const found = [...list.matchAll(/<li>(.*?)<\/li>/gs)].map(([, row = ""]) => row);
    return found.map((row) => [
      row
        .replace(/<[^>]*>/g, " ")
        .trim()
        .split(/\s+/),
      /href="([^"]*)"/.exec(row)?.[1],
    ]);
  };
  addTenant(app, "t2", "やま");
  app.db.exec(
    `INSERT INTO "tenantMember" SELECT 's1-t2', 't2', "userId", 'admin', "createdAt", "renewedAt" FROM "tenantMember"`,
  );
  assert.equal(await entrance(), "/staff/account");
  assert.deepEqual(await choices(), [
    [["うみ", "担当者"], "/staff/t/t1"],
    [["やま", "管理者"], "/staff/t/t2"],
  ]);
  // 開いた施設の名前が左上に出て、メニューから、施設を選ぶ画面に戻れる
  const { text } = await tab.get("/staff/t/t2");
  assert.match(text, /<a class="brand" href="\/staff\/t\/t2">やま</);
  assert.match(text, /href="\/staff\/t\/t2\/more">その他</);
  assert.match((await tab.get("/staff/t/t2/more")).text, /href="\/staff\/account">アカウント</);
  // 所属が 1 つでも、招待が届いているときと、その施設が停止中のときは、選ぶ画面で知らせる
  app.db.exec(`DELETE FROM "tenantMember" WHERE "organizationId" = 't2'`);
  assert.equal(await entrance(), "/staff/t/t1");
  inviteStaff(app, "i1", "t2", OWNER);
  assert.equal(await entrance(), "/staff/account");
  assert.match((await tab.get("/staff/account")).text, /formaction="\/staff\/invitations\/i1\/accept"/);
  app.db.exec(`DELETE FROM "tenantInvitation"; UPDATE "tenant" SET "disabledAt" = '2026-01-01T00:00:00Z'`);
  assert.equal(await entrance(), "/staff/account");
  assert.deepEqual(await choices(), [[["うみ", "停止中"], undefined]]);
  app.db.exec('DELETE FROM "tenantMember"');
  assert.equal(await entrance(), "/staff/account", "どこにも所属していない");
  assert.equal((await app.browser().get("/staff")).location, "/staff/login?next=/staff");
});

const DAY = 24 * 60 * MINUTE;
const STAFFING = `${TENANT}/settings/staff`;
const LOGIN = `/staff/login?next=${TENANT}`;

test("スタッフがコードでログインしても、同じアドレスを入れただけの人の画面では、再送の間隔が解けない（スタッフかどうかを知らせない）", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  const others = { [OWNER]: app.browser(), "nobody@example.jp": app.browser() };
  for (const [email, tab] of Object.entries(others)) await tab.post("/staff/login", { email });
  await staffTab(app, OWNER);
  const sent = app.mails().length;
  for (const [email, tab] of Object.entries(others)) {
    assert.match((await tab.get("/staff/login/code")).text, /data-wait="30"/, email);
    assert.match(
      screen(await tab.post("/staff/login/resend")).notices.join(),
      /少し前に送ったコードがまだ使えます/,
      email,
    );
  }
  await app.settle();
  assert.equal(app.mails().length, sent);
});

test("スタッフのログインは、使い続けていても、ログインから 7 日で切れる", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { tab } = await signedInStaff(t);
  for (let day = 1; day < 7; day++) {
    t.mock.timers.setTime(T0 + day * DAY);
    assert.equal((await tab.get(TENANT)).status, 200, `${day} 日後`);
  }
  t.mock.timers.setTime(T0 + 7 * DAY - MINUTE);
  assert.equal((await tab.get(TENANT)).status, 200);
  t.mock.timers.setTime(T0 + 7 * DAY + 1000);
  assert.equal((await tab.get(TENANT)).location, LOGIN);
});

test("スタッフの招待・取り消し・続ける・役割の変更・解除は、ログインから 10 分を過ぎたら、確かめ直すまでできない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app, tab } = await signedInStaff(t);
  addStaff(app, "s2", "member@example.jp", "t1", "member");
  await tab.post(`${STAFFING}/invite`, { email: NEWCOMER, role: "member" });
  const invitation = String(rows(app, "tenantInvitation", "id")[0]?.[0]);
  const confirmPath = `/staff/login?next=${STAFFING}`;
  const operations = [
    { path: `${STAFFING}/invite`, form: { email: "another@example.jp", role: "member" } },
    { path: `${STAFFING}/invitations/${invitation}/cancel`, form: {} },
    { path: `${STAFFING}/members/s2-t1/renew`, form: {} },
    { path: `${STAFFING}/members/s2-t1/role`, form: { role: "admin" } },
    { path: `${STAFFING}/members/s2-t1/remove`, form: {} },
  ];
  const state = () => [
    rows(app, "tenantInvitation", "email", "status"),
    rows(app, "tenantMember", "userId", "role", "renewedAt"),
  ];
  const member = `${STAFFING}/members/s2-t1`;
  /** 公開するまで、設定のどの画面にも出る */
  const back = "/staff/t/t1 残りの作業の一覧に戻る";
  const buttons = async () => {
    const { actions, links } = screen(await tab.get(STAFFING));
    return [...actions.map((action) => action.split(" ")[1]), ...links];
  };
  const before = state();
  assert.deepEqual(await buttons(), ["続ける", "招待を取り消す", "招待する", back, `${member} 変更`]);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  for (const { path, form } of operations) assert.equal((await tab.post(path, form)).location, confirmPath, path);
  assert.equal((await tab.get(member)).location, confirmPath, "変更の画面");
  assert.deepEqual(state(), before);
  // 一覧は見られる。ボタンの代わりに、本人の確認へのリンクが出る
  assert.deepEqual(await buttons(), [back, `${confirmPath} 本人の確認をする`]);
  assert.match((await tab.get(STAFFING)).text, /member@example\.jp/);

  // 自分のアドレスが入った画面から、コードで確かめると、元の画面に戻って操作できる
  const confirm = await tab.get(confirmPath);
  assert.equal(screen(confirm).heading, "本人の確認");
  assert.equal(screen(confirm).values["email"], OWNER);
  const [action] = screen(confirm).actions;
  assert.equal(action, `${confirmPath} コードを送る`);
  const code = `/staff/login/code?next=${STAFFING}`;
  assert.equal((await tab.post(confirmPath, { email: OWNER })).location, code);
  assert.deepEqual(screen(await tab.get(code)).actions, [
    `/staff/login/verify?next=${STAFFING} 確認する`,
    `/staff/login/resend?next=${STAFFING} コードを再送する`,
  ]);
  await app.settle();
  assert.equal((await tab.post(`/staff/login/verify?next=${STAFFING}`, { otp: lastCode(app) })).location, STAFFING);
  assert.deepEqual(await buttons(), ["続ける", "招待を取り消す", "招待する", back, `${member} 変更`]);
  assert.equal((await tab.get(member)).status, 200);
  for (const { path, form } of operations)
    assert.match(
      (await tab.post(path, form)).location ?? "",
      /done=(invited|cancelled|renewed|changed|removed)$/,
      path,
    );
});

/** どの操作も断り、スタッフと招待を何も変えない */
async function assertRefused(app: App, tab: Tab, operations: [path: string, form?: Record<string, string>][]) {
  const state = () => [
    rows(app, "tenantMember", "userId", "role", "renewedAt"),
    rows(app, "tenantInvitation", "email", "role", "status"),
  ];
  const before = state();
  for (const [path, form] of operations)
    assert.equal((await tab.post(STAFFING + path, form)).location, `${STAFFING}?done=refused`, path);
  assert.deepEqual(state(), before);
}

test("管理者は、代表者を変えられず、だれかを代表者にすることも、代表者の招待を取り消すこともできない", async (t) => {
  const { app, tab } = await signedInStaff(t, "admin");
  addStaff(app, "s2", "boss@example.jp", "t1", "owner");
  addStaff(app, "s3", "member@example.jp", "t1", "member");
  inviteStaff(app, "i1", "t1", NEWCOMER);
  app.db.exec(`UPDATE "tenantInvitation" SET "role" = 'owner'`);
  assert.doesNotMatch((await tab.get(STAFFING)).text, /<option value="owner"/);
  await assertRefused(app, tab, [
    ["/members/s2-t1/role", { role: "admin" }],
    ["/members/s2-t1/remove"],
    ["/members/s3-t1/role", { role: "owner" }],
    ["/invite", { email: "x@example.jp", role: "owner" }],
    ["/invitations/i1/cancel"],
  ]);
  // 担当者として招待し直して、前の招待を取り消すこともできない
  const again = screen(await tab.post(`${STAFFING}/invite`, { email: NEWCOMER, role: "member" }));
  assert.deepEqual(
    [again.status, again.errors["email"], rows(app, "tenantInvitation", "role", "status")],
    [
      400,
      "この人はすでに招待中です。招待し直すときは、先に招待を取り消してから、もう一度招待してください。",
      [["owner", "pending"]],
    ],
  );
});

test("ほかの施設の人と招待は、一覧に出ず、自分の施設の URL に ID を入れても変えられない。最後の代表者は、解除も役割の変更もできない", async (t) => {
  const { app, tab } = await signedInStaff(t);
  addTenant(app, "t2", "やま");
  addStaff(app, "s2", "member@example.jp", "t2", "member");
  inviteStaff(app, "i2", "t2", NEWCOMER);
  assert.deepEqual((await tab.get(STAFFING)).text.match(/\w+@example\.jp/g), [OWNER]);
  await assertRefused(app, tab, [
    ["/members/s2-t2/role", { role: "admin" }],
    ["/members/s2-t2/renew"],
    ["/members/s2-t2/remove"],
    ["/invitations/i2/cancel"],
    ["/members/s1-t1/role", { role: "admin" }],
    ["/members/s1-t1/remove"],
  ]);
});

test("管理者も、スタッフの招待・続ける・役割の変更・解除ができる。結果は設定の「スタッフ」の上に知らせ、できなければ誤りとして出す", async (t) => {
  const { app, tab } = await signedInStaff(t, "admin");
  addStaff(app, "s2", "member@example.jp", "t1", "member");
  addStaff(app, "s3", "boss@example.jp", "t1", "owner");
  const member = await staffTab(app, "member@example.jp");
  /** 操作の後に開く画面の知らせ */
  const after = async (path: string, form: Record<string, string> = {}) => {
    const { location } = await tab.post(`${STAFFING}${path}`, form);
    return screen(await tab.get(location ?? assert.fail(path))).notices;
  };
  assert.deepEqual(await after("/invite", { email: NEWCOMER, role: "member" }), [
    "info: 招待のメールを送りました。施設の画面のアドレスを、本人に直接伝えてください。",
  ]);
  const invitation = String(rows(app, "tenantInvitation", "id")[0]?.[0]);
  assert.deepEqual(await after(`/invitations/${invitation}/cancel`), ["info: 招待を取り消しました。"]);
  assert.deepEqual(await after("/members/s2-t1/renew"), ["info: 続けて使えるようにしました。"]);
  assert.deepEqual(await after("/members/s2-t1/role", { role: "admin" }), ["info: 役割を変更しました。"]);
  assert.equal((await member.get(TENANT)).status, 200);
  assert.deepEqual(await after("/members/s2-t1/remove"), ["info: スタッフを解除しました。"]);
  assert.equal((await member.get(TENANT)).status, 404, "ログイン中でも、すぐ開けない");
  assert.deepEqual(await after("/members/s3-t1/remove"), [
    "error: 操作できませんでした。今の状態を確かめて、もう一度お試しください。最後の代表者は、解除も役割の変更もできません。",
  ]);
});

test("ログインの後に戻る先は、施設の画面の中だけ。ログインしていない人には、本人の確認ではなくログインの画面を出す", async (t) => {
  const { app } = await signedInStaff(t);
  const guest = app.browser();
  assert.equal(screen(await guest.get(LOGIN)).heading, "施設の画面にログイン");
  assert.equal(screen(await guest.get(LOGIN)).values["email"], "");
  for (const next of ["https://example.com/", "//example.com", "/mypage", "/staff/../mypage"]) {
    const query = `?${new URLSearchParams({ next })}`;
    assert.deepEqual(screen(await guest.get(`/staff/login${query}`)).actions, [
      "/staff/login?next=/staff コードを送る",
    ]);
    assert.equal(
      (await guest.post(`/staff/login${query}`, { email: "x@example.jp" })).location,
      "/staff/login/code?next=/staff",
    );
    app.db.exec('DELETE FROM "throttle"');
  }
});

test("「ほかの端末をログアウト」を押すと、押した端末だけが残り、登録していたパスキーではログインできなくなる", async (t) => {
  const { app, tab } = await signedInStaff(t);
  addStaff(app, "s2", "member@example.jp", "t1", "member");
  const colleague = await staffTab(app, "member@example.jp");
  app.db.exec('DELETE FROM "throttle"');
  const phone = await staffTab(app, OWNER);
  const [mine, theirs] = [authenticator(), authenticator()];
  assert.equal(await registerPasskey(phone, mine, "/staff"), 200);
  assert.equal(await registerPasskey(colleague, theirs, "/staff"), 200);
  assert.equal(await passkeySignIn(app.browser(), mine, "/staff"), 200);
  const page = await tab.get("/staff/account");
  assert.ok(screen(page).actions.includes("/staff/sessions/revoke-others ほかの端末をログアウト"));
  const { location } = await sendOwn(tab, "/staff/sessions/revoke-others");
  assert.deepEqual(screen(await tab.get(location ?? "")).notices, [
    "info: ほかの端末をログアウトし、登録していたパスキーを消しました。",
  ]);
  assert.equal(await passkeySignIn(app.browser(), mine, "/staff"), 401);
  assert.equal(await passkeySignIn(app.browser(), theirs, "/staff"), 200, "ほかのスタッフのパスキーには及ばない");
  assert.equal((await phone.get(TENANT)).location, LOGIN);
  assert.equal((await tab.get(TENANT)).status, 200);
  assert.equal((await colleague.get(TENANT)).status, 200, "ほかのスタッフには及ばない");
  assert.equal((await phone.post("/staff/sessions/revoke-others")).location, "/staff/login?next=/staff/account");
});

test("ログインから 10 分を過ぎた端末（辞めた人が、ログインしたまま持っているものなど）からは、ほかの端末をログアウトできない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app, tab } = await signedInStaff(t);
  app.db.exec('DELETE FROM "throttle"');
  const shop = await staffTab(app, OWNER);
  const key = authenticator();
  assert.equal(await registerPasskey(shop, key, "/staff"), 200);
  t.mock.timers.setTime(T0 + 11 * MINUTE);
  assert.equal((await sendOwn(tab, "/staff/sessions/revoke-others")).location, "/staff/login?next=/staff/account");
  assert.equal((await shop.get(TENANT)).status, 200);
  // 残った人が確かめ直して押せば、その端末が切れる
  assert.equal(await passkeySignIn(shop, key, "/staff"), 200);
  assert.equal((await sendOwn(shop, "/staff/sessions/revoke-others")).location, "/staff/account?done=revoked");
  assert.equal((await tab.get(TENANT)).location, LOGIN);
});

test("同じ端末でログインし直すと（コードでも、パスキーでも）、前のログインは使えなくなる", async (t) => {
  const { app, tab } = await signedInStaff(t);
  const key = authenticator();
  assert.equal(await registerPasskey(tab, key, "/staff"), 200);
  const tokens = () => rows(app, "staffSession", "token").flat();
  const [first] = tokens();
  assert.equal(await passkeySignIn(tab, key, "/staff"), 200);
  const [second, ...others] = tokens();
  assert.deepEqual([second === first, others], [false, []]);
  app.db.exec('DELETE FROM "throttle"');
  await tab.post("/staff/login", { email: OWNER });
  await app.settle();
  await tab.post("/staff/login/verify", { otp: lastCode(app) });
  const [third, ...rest] = tokens();
  assert.deepEqual([third === second, rest], [false, []]);
  assert.equal((await tab.get(TENANT)).status, 200);
});

test("パスキーを登録すると、日時と端末を書いた知らせが、そのアカウントのメールアドレスに届く。登録できなければ届かない", async (t) => {
  const { app, tab } = await signedInStaff(t);
  tab.headers.set("user-agent", IPHONE);
  const register = async (key: Key) => {
    const status = await registerPasskey(tab, key, "/staff");
    await app.settle();
    return status;
  };
  const notices = () => app.mails().filter((mail) => /パスキー/.test(mail.subject));
  assert.notEqual(await register(authenticator("https://example.com")), 200);
  assert.deepEqual(notices(), []);
  assert.equal(await register(authenticator()), 200);
  const [notice, ...rest] = notices();
  assert.deepEqual([notice?.to, rest.length], [OWNER, 0]);
  assert.match(notice?.subject ?? "", /施設】パスキーを登録しました$/);
  assert.match(notice?.text ?? "", /日時：.*（日本時間）\n端末：iPhone・Safari\n/);
});

test("パスキーは、ログインから 10 分以内だけ登録できる。過ぎたら、画面は本人の確認に移り、途中まで進めた登録も受け付けない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app, tab } = await signedInStaff(t);
  const api = "/staff/api/auth/passkey";
  const start = () => openedBy(tab, "s1", () => tab.get(`${api}/generate-register-options`));
  t.mock.timers.setTime(T0 + 10 * MINUTE - 1);
  assert.equal((await tab.get("/staff/passkey")).status, 200);
  assert.equal(await registerPasskey(tab, authenticator(), "/staff"), 200);
  const options: unknown = JSON.parse((await start()).text);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await tab.get("/staff/passkey")).location, "/staff/login?next=/staff/passkey");
  assert.equal((await start()).status, 403);
  const response = authenticator().register(options);
  const finish = () => tab.json(`${api}/verify-registration`, { response });
  assert.equal((await openedBy(tab, "s1", finish)).status, 403);
  assert.equal(rows(app, "staffPasskey", "id").length, 1);
});

test("招待の画面に、共有アカウントは施設のメールアドレスで作り、「担当者」にする案内が出る", async (t) => {
  const { tab } = await signedInStaff(t);
  assert.match(
    (await tab.get(STAFFING)).text,
    /何人かで使う共有アカウントは、施設のメールアドレスで招待し、役割を「担当者」にしてください。/,
  );
});

test("操作の記録の書き込みが失敗しても、作った招待のメールは送る（招待はあるのにメールが届かない状態にしない）", async (t) => {
  const { app, tab } = await signedInStaff(t);
  app.hook.before = (sql) => {
    if (/INSERT INTO "auditLog"/i.test(sql)) throw new Error("記録の書き込みの障害");
  };
  await tab.post(`${STAFFING}/invite`, { email: NEWCOMER, role: "member" }).catch(() => undefined);
  await app.settle();
  assert.equal(app.db.prepare('SELECT 1 FROM "tenantInvitation" WHERE "email" = ?').all(NEWCOMER).length, 1);
  const mail = app.mails().find(({ to }) => to === NEWCOMER);
  assert.equal(mail?.subject, "【テスト会員】施設の担当者への招待");
  assert.match(mail.text, /「うみ」の担当者に招待されました。/);
});

test("スタッフの操作は、スタッフの操作として、対象の種類と端末名つきで記録する", async (t) => {
  const { app, tab } = await signedInStaff(t);
  tab.headers.set("user-agent", IPHONE);
  assert.equal((await tab.post(`${STAFFING}/invite`, { email: NEWCOMER, role: "member" })).status, 302);
  await app.settle();
  const invitation = app.db.prepare('SELECT "id" FROM "tenantInvitation" WHERE "email" = ?').get(NEWCOMER);
  assert.deepEqual(operations(app, "actorId", "actorType", "action", "targetType", "targetId", "tenantId", "device"), [
    ["s1", "staff", "staff.invite", "invitation", invitation?.["id"], "t1", "iPhone・Safari"],
  ]);
});

test("ストアの審査用のログインは、スタッフのログインには使えない。同じアドレスのスタッフには、いつもどおりメールでコードが届く", async (t) => {
  const waits = skipWaits(t);
  const app = startApp(t, REVIEW_ON);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", REVIEW.email, "t1", "owner");
  const tab = app.browser();
  await tab.post("/staff/login", { email: REVIEW.email });
  await app.settle();
  const long = screen(await tab.post("/staff/login/verify", { otp: REVIEW.code }));
  assert.deepEqual([long.status, long.errors], [400, { otp: "確認コードは6桁の数字で入力してください。" }]);
  assert.deepEqual(rows(app, "staffSession", "id"), []);
  assert.deepEqual(waits, [], "待ち時間も変えない");
  assert.equal((await tab.post("/staff/login/verify", { otp: lastCode(app) })).location, "/staff");
  assert.deepEqual(rows(app, "reviewer", "email"), []);
});
