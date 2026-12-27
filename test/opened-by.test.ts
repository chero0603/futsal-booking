// 画面を開いた会員と、押したときにログイン中の会員が違うとき（src/http/opened-by.ts）。会員の情報を変えるどの送信も、何も変えずに、いまの
// 会員の画面を見せ直す。会員の画面の送信（src/features の POST）は、ここで総当たりで確かめるか、確かめなくてよい理由を UNCHECKED に書く。
// スタッフとサービス管理者の画面は test/opened-by-staff.test.ts、退会の細かい場合分けは test/mypage.test.ts
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { ICON_MAX_BYTES, ICON_TOO_BIG } from "../src/domain/icon.ts";
import { seal } from "../src/domain/seal.ts";
import type { App } from "./app.ts";
import {
  addAccount,
  addMember,
  addOther,
  answerAs,
  comeBack,
  keeps,
  lastCode,
  MINUTE,
  reopens,
  rows,
  screen,
  sentBy,
  signedIn,
  signIn,
  startAt,
  type Tab,
  TARO,
} from "./flows.ts";
import { codeRoutes } from "./routes.ts";
import { authenticator, openedBy, openerOf, passkeySignIn } from "./webauthn.ts";

const JIRO = "jiro@example.jp";
const NEW = "taro-new@example.jp";
const NOTICE =
  "error: 画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまログインしている方をマイページで確かめて、その方のまま続けるときだけ、もう一度押してください。";
/** 会員情報を変える画面に出す、だれの会員情報か */
const whose = (html: string) =>
  /<div class="callout whose">.*?<span class="sub">この方の会員情報を変えます<\/span><br><strong>(.*?)<\/strong><br>(.*?)<\/span><\/div>/s
    .exec(html)
    ?.slice(1) ?? [];
const TARO_SHOWN = ["たろう", "ta**@example.jp"];
const JIRO_SHOWN = ["じろう", "ji**@example.jp"];

/** 中身が letter ごとに違う PNG */
const icon = (letter: string) =>
  new File([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, letter.charCodeAt(0))], "a.png");

/**
 * 会員 u1（たろう）と u2（じろう）がいて、2 人ともお住まいの地域を登録し、スマホでもログインしている。じろうは、アイコンと LINE も登録して
 * いる。たろうがログインして画面を開く（open）。そのまま、同じブラウザで、たろうがログアウトして、じろうがログインしたところ
 */
async function switched<T>(t: TestContext, open: (tab: Tab, app: App) => Promise<T>) {
  const app = startAt(t);
  addMember(app, { homeArea: "27" });
  addOther(app, { username: "じろう", homeArea: "27" });
  addAccount(app, "line", "u2");
  const phone = app.browser();
  await signIn(app, phone, JIRO);
  const icons = { ...sentBy((await phone.get("/mypage")).text), username: "じろう", icon: icon("j") };
  assert.equal((await phone.upload("/mypage/public-profile", icons)).status, 302);
  await signIn(app, app.browser());
  const tab = app.browser();
  await signIn(app, tab);
  const opened = await open(tab, app);
  await tab.post("/logout");
  await signIn(app, tab, JIRO);
  await app.settle();
  return { app, tab, phone, opened };
}
const page = (path: string) => async (tab: Tab) => {
  const res = await tab.get(path);
  assert.equal(res.status, 200, path);
  return res.text;
};
/** 画面（html）の、action へ送るフォーム */
const formOf = (html: string, action: string) =>
  html.split(`<form method="post" action="${action}"`)[1]?.split("</form>")[0] ?? assert.fail(`${action} へ送れない`);
/** メールアドレスを変える画面を開いて、email にコードを送る */
const changeTo = async (tab: Tab, email: string) =>
  tab.post("/email/change", { ...sentBy(await page("/email/change")(tab)), email });
/** コードの画面を開いて、コードの入力（verify）と再送（resend）のフォームが送る、見えない欄の値を読む */
const codeForms = async (tab: Tab) => {
  const html = await page("/email/change/code")(tab);
  const [verify, resend] = ["verify", "resend"].map((to) => sentBy(formOf(html, `/email/change/${to}`)));
  return { verify: verify ?? {}, resend: resend ?? {} };
};
/** たろうが新しいアドレスを入れて、コードの画面まで進んだ。送り先の Cookie は、ログアウトしても残る */
const codePage = async (tab: Tab, app: App) => {
  assert.equal((await changeTo(tab, NEW)).location, "/email/change/code");
  return { ...(await codeForms(tab)), otp: lastCode(app) };
};

// ---------- 残っていた画面から送る ----------

type Values = Record<string, string | File>;
const PROFILE = "/mypage/public-profile";
/** 画面（path）と、そのフォームの送り先（action）と、入れる値（values）。done は、いまの会員の画面から送ったときに進む先 */
const SCREENS: [name: string, path: string, action: string, values: Values, done: RegExp][] = [
  ["メールアドレスの登録・変更", "/email/change", "/email/change", { email: NEW }, /^\/email\/change\/code$/],
  ["LINE の登録", "/link/line", "/link/line", {}, /line\.me/],
  ["Google の登録", "/link/google", "/link/google", {}, /google\.com/],
  ["LINE の解除", "/unlink/line", "/unlink/line", {}, /\?done=unlinked-line$/],
  ["ユーザーネーム", "/mypage", PROFILE, { username: "たろう" }, /\?done=public-profile/],
  ["アイコンの変更", "/mypage", PROFILE, { username: "じろう", icon: icon("t") }, /\?done=public-profile/],
  ["アイコンの削除", "/mypage", PROFILE, { username: "じろう", removeIcon: "1" }, /\?done=public-profile/],
  ["お住まいの地域", "/mypage/area?pref=13", "/mypage/area", { area: "13" }, /^\/\?done=home-area$/],
  [
    "会員登録を終えた直後の、お住まいの地域",
    "/mypage/area?done=registered&pref=13",
    "/mypage/area?done=registered",
    { area: "13" },
    /^\/mypage\?done=registered$/,
  ],
  ["お住まいの地域を消す", "/mypage/area", "/mypage/area/delete", {}, /\?done=cleared$/],
  ["ほかの端末をログアウト", "/mypage", "/sessions/revoke-others", {}, /\?done=revoked$/],
];
for (const [name, path, action, values, done] of SCREENS)
  test(`${name}: 画面を開いたまま、別の会員がログインした後に、残っていた画面から送ると、何も変えずに、いまの会員の画面を見せ直す。その画面からは続けられる`, async (t) => {
    const { app, tab, phone, opened } = await switched(t, page(path));
    /** 画面（html）のフォームから送る */
    const send = (html: string) => {
      const form = { ...sentBy(formOf(html, action)), ...values };
      return action === PROFILE
        ? tab.upload(action, form)
        : tab.post(action, z.record(z.string(), z.string()).parse(form));
    };
    const [again = ""] = path.split("?");
    assert.equal(reopens(await keeps(app, () => send(opened))), again);
    assert.equal((await phone.get("/mypage")).status, 200, "ほかの端末もログインしたまま");
    const shown = await tab.get(again);
    assert.deepEqual([shown.status, screen(shown).notices], [200, [NOTICE]]);
    // 地域を選ぶボタンは、都道府県を選んだ次の画面にある
    const ready = action.startsWith("/mypage/area?") || values["area"] ? await tab.get(path) : shown;
    assert.match((await send(ready.text)).location ?? "", done);
  });

test("アイコンの変更: 10MB を超える画像でも、別の会員がログインした後に、残っていた画面から送ると、画像のことではなく、会員が替わったことを知らせる。いまの会員の画面から送ると、画像が大きすぎると知らせる", async (t) => {
  const { app, tab, opened } = await switched(t, page("/mypage"));
  const big = new File([new Uint8Array(ICON_MAX_BYTES + 100_000)], "a.png");
  const send = (html: string) =>
    keeps(app, () => tab.upload(PROFILE, { ...sentBy(formOf(html, PROFILE)), username: "たろう", icon: big }));
  // ブラウザは、送る長さをはじめに知らせる。知らせなければ、読みながら数えて止める
  tab.headers.set("content-length", String(big.size + 1000));
  assert.equal(reopens(await send(opened)), "/mypage");
  tab.headers.delete("content-length");
  const shown = await tab.get("/mypage");
  assert.deepEqual(screen(shown).notices, [NOTICE]);
  for (const length of [String(big.size + 1000), null]) {
    if (length) tab.headers.set("content-length", length);
    else tab.headers.delete("content-length");
    const res = await send(shown.text);
    assert.deepEqual([res.status, screen(res).errors["icon"]], [400, ICON_TOO_BIG]);
  }
});

test("メールアドレスの変更のコードの画面: 別の会員がログインした後は、コードの入力・再送・開き直しのどれでも、何も変えずに、いまの会員の画面を見せ直す", async (t) => {
  const { app, tab, opened } = await switched(t, codePage);
  const { verify, resend, otp } = opened;
  t.mock.timers.tick(MINUTE); // 再送できるようになるまで待つ
  for (const [name, send] of [
    ["入力", () => tab.post("/email/change/verify", { ...verify, otp })],
    ["再送", () => tab.post("/email/change/resend", resend)],
    ["開き直し", () => tab.get("/email/change/code")],
    // 画面の番号だけを、いまの会員に書き換えても、送り先が前の会員のものなので使わない
    ["書き換えた入力", () => tab.post("/email/change/verify", { member: "u2", otp })],
    ["書き換えた再送", () => tab.post("/email/change/resend", { member: "u2" })],
  ] as const)
    assert.equal(reopens(await keeps(app, send)), "/email/change", name);
  const shown = await tab.get("/email/change");
  assert.deepEqual([screen(shown).notices, whose(shown.text)], [[NOTICE], JIRO_SHOWN]);
  assert.doesNotMatch(shown.text, /ta\*/, "前の会員の送り先を出さない");
});

test("メールアドレスの変更: 後の会員が自分のコードを送った後に、前の会員のコードの画面から送っても、後の会員のコードは減らず、そのまま使える", async (t) => {
  const { app, tab, opened } = await switched(t, codePage);
  const own = "jiro-new@example.jp";
  assert.equal((await changeTo(tab, own)).location, "/email/change/code");
  const otp = lastCode(app);
  const { verify } = await codeForms(tab);
  t.mock.timers.tick(MINUTE);
  for (let i = 0; i < 4; i++)
    for (const send of [
      () => tab.post("/email/change/verify", { ...opened.verify, otp: opened.otp }),
      () => tab.post("/email/change/resend", opened.resend),
    ])
      assert.equal(reopens(await keeps(app, send)), "/email/change");
  assert.equal((await tab.post("/email/change/verify", { ...verify, otp })).location, "/mypage?done=email");
  assert.deepEqual(rows(app, "user", "id", "email"), [
    ["u1", TARO],
    ["u2", own],
  ]);
});

test("メールアドレスの変更: 会員の番号の無い送り先の Cookie（この形にする前のもの）と、形の違うものは使わず、アドレスを入れる画面に戻す", async (t) => {
  const { app, tab } = await signedIn(t);
  const { verify, resend, otp } = await codePage(tab, app);
  for (const value of [
    NEW,
    JSON.stringify(NEW),
    JSON.stringify({ email: NEW }),
    JSON.stringify({ member: null, email: NEW }),
    JSON.stringify({ member: "u1" }),
    JSON.stringify({ member: "u1", email: "x" }),
    "",
    "{",
  ]) {
    tab.cookies.set("change_email", await seal(app.bindings.secrets.authSecret, "change_email", value));
    t.mock.timers.tick(MINUTE);
    for (const send of [
      () => tab.get("/email/change/code"),
      () => tab.post("/email/change/verify", { ...verify, otp }),
      () => tab.post("/email/change/resend", resend),
    ])
      assert.deepEqual(
        [(await keeps(app, send)).location, tab.cookies.has("switched")],
        ["/email/change", false],
        value,
      );
  }
});

for (const provider of ["line", "google"] as const)
  test(`${provider} の登録: ${provider} の画面に移った後に、別の会員がログインしても、その会員には付かない`, async (t) => {
    answerAs(t, { sub: "taro", name: "たろう", email: "taro@gmail.com", email_verified: true });
    const { app, tab, opened } = await switched(t, async (tab) => {
      const form = sentBy(await page(`/link/${provider}`)(tab));
      return (await tab.post(`/link/${provider}`, form)).location;
    });
    // ログアウトで、途中の情報の Cookie も消えている（ログアウトせずに替わったときは test/oidc.test.ts）
    assert.equal((await comeBack(tab, provider, opened)).location, "/login?error=state_mismatch");
    assert.deepEqual(rows(app, "account", "accountId", "userId"), [["line-1", "u2"]]);
  });

// ---------- だれの会員情報を変えるのか ----------

test("メールアドレスの変更・LINE と Google の登録・顔と指紋の登録の画面に、だれの会員情報を変えるのかが、ユーザーネームと伏せたメールアドレスで出る", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const path of ["/email/change", "/link/line", "/link/google", "/passkeys/add"])
    assert.deepEqual(whose(await page(path)(tab)), TARO_SHOWN, path);
  const invalid = await tab.post("/email/change", { member: "u1", email: "x" });
  assert.deepEqual([invalid.status, whose(invalid.text)], [400, TARO_SHOWN]);
  const { verify, resend } = await codePage(tab, app);
  for (const res of [
    await tab.get("/email/change/code"),
    await tab.post("/email/change/verify", { ...verify, otp: "1" }),
    await tab.post("/email/change/resend", resend),
  ])
    assert.deepEqual(whose(res.text), TARO_SHOWN);
});

// ---------- 顔・指紋（画面のスクリプトが、API を直接呼ぶ） ----------

const REGISTER = "/api/auth/passkey/generate-register-options?name=iPhone";
const VERIFY = "/api/auth/passkey/verify-registration";
const REFUSED = [409, "MEMBER_SWITCHED"];
const answer = ({ status, text }: { status: number; text: string }) => {
  const { code } = z.object({ code: z.string() }).parse(JSON.parse(text));
  return [status, code];
};
const optionsOf = ({ text }: { text: string }): unknown => JSON.parse(text);

test("顔・指紋の登録: 画面を開いたまま、別の会員がログインした後に保存すると、どの途中で替わっていても、保存せずに断る。いまの会員の画面からは保存できる", async (t) => {
  const key = authenticator();
  const { app, tab, opened } = await switched(t, async (tab) => {
    const member = openerOf(await page("/passkeys/add")(tab));
    const res = await openedBy(tab, member, () => tab.get(REGISTER));
    assert.equal(res.status, 200);
    return { member, options: optionsOf(res) };
  });
  const { member, options } = opened;
  assert.equal(member, "u1");
  assert.deepEqual(answer(await keeps(app, () => openedBy(tab, member, () => tab.get(REGISTER)))), REFUSED);
  // 端末が確かめている間に替わった
  const late = () => openedBy(tab, member, () => tab.json(VERIFY, { response: key.register(options) }));
  assert.deepEqual(answer(await keeps(app, late)), REFUSED);

  // 断られたら、画面のスクリプトが、この URL を開く
  assert.equal(reopens(await tab.get("/passkeys/add?switched=1")), "/passkeys/add");
  const shown = await tab.get("/passkeys/add");
  assert.deepEqual([shown.status, screen(shown).notices, whose(shown.text)], [200, [NOTICE], JIRO_SHOWN]);
  const own = openerOf(shown.text);
  const mine = optionsOf(await openedBy(tab, own, () => tab.get(REGISTER)));
  // いまの会員の途中の登録でも、番号が違えば保存しない
  for (const other of [member, null])
    assert.deepEqual(
      answer(await keeps(app, () => openedBy(tab, other, () => tab.json(VERIFY, { response: key.register(mine) })))),
      REFUSED,
    );
  assert.equal((await openedBy(tab, own, () => tab.json(VERIFY, { response: key.register(mine) }))).status, 200);
  assert.deepEqual(rows(app, "passkey", "userId"), [["u2"]]);
  assert.equal(await passkeySignIn(app.browser(), key), 200);
});

test("顔・指紋の登録: 会員の番号が無い・書き換えられた要求は、登録を始めさせない。ログインしていなければ、今までどおり 401", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const member of [null, "", "u2", "U1", "nobody", "u1,u1"])
    assert.deepEqual(
      answer(await keeps(app, () => openedBy(tab, member, () => tab.get(REGISTER)))),
      REFUSED,
      member ?? "",
    );
  for (const member of [null, "u1"]) {
    const guest = app.browser();
    assert.equal((await openedBy(guest, member, () => guest.get(REGISTER))).status, 401);
  }
});

// ---------- 会員の画面の送信の総当たり ----------

/** 開いた会員を確かめなくてよい会員の画面の送信と、その理由 */
const UNCHECKED: [reason: string, routes: string[]][] = [
  [
    "ログイン・本人確認・ログアウト。だれになるかを決めるだけで、ログイン中の会員の情報は変えない",
    [
      "POST /login/email",
      "POST /login/email/verify",
      "POST /login/email/resend",
      "POST /login/:provider{line|google}",
      "POST /reauth/email",
      "POST /reauth/email/verify",
      "POST /reauth/:provider{line|google}",
      "POST /logout",
    ],
  ],
  [
    "会員登録の途中の人の印で確かめる（test/signup-switched.test.ts）",
    ["POST /signup", "POST /signup/verify", "POST /signup/resend", "POST /signup/cancel"],
  ],
  ["画面を開いたときの内容の印（revision）に、会員の番号が入っている（下のテスト）", ["POST /mypage/customer"]],
  [
    "パスキー・予約の番号で送り、ログイン中の会員のものでなければ断る",
    [
      "POST /passkeys/:id{[A-Za-z0-9_-]+}/delete",
      "POST /reservations/:id/cancel",
      "POST /reservations/:id/share",
      "POST /reservations/:id/share/stop",
      "POST /f/:slug/in/:key",
    ],
  ],
  [
    "このスマホで受け取る通知の設定。いまのログインにだけ付き、受け取るのも、いまログイン中の会員",
    ["POST /push", "POST /push/off"],
  ],
  ["はじめに出す場所を、このブラウザの Cookie に覚えるだけで、会員の情報ではない", ["POST /place"]],
  [
    "予約・申し込み・キャンセル待ち。施設と枠が要るので、test/booking-switched-screens.test.ts で確かめる",
    ["POST /f/:slug/book", "POST /f/:slug/events/:eventId/entry", "POST /f/:slug/events/:eventId/wait"],
  ],
  [
    "名簿から移ってきた人の電話番号。施設と名簿が要るので、test/first-phone-screens.test.ts で確かめる",
    ["POST /f/:slug/phone", "POST /f/:slug/phone/skip"],
  ],
  [
    "パスキーの登録とログイン。画面のスクリプトが呼ぶ（下のテスト）。登録は、上のテストで確かめる",
    [
      "POST /api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}",
    ],
  ],
];
const unchecked = UNCHECKED.flatMap(([, routes]) => routes);

/** 会員の画面の送信のすべて */
const memberPosts = async () =>
  [
    ...new Set(
      (await codeRoutes())
        .filter(({ method, path }) => method !== "GET" && !/^\/(staff|admin)(\/|$)/.test(path))
        .map(({ method, path }) => `${method} ${path}`),
    ),
  ].sort();

test("会員の画面の送信は、開いた会員の番号が違っても、無くても、形が違っても、何も変えずに、ログイン中の会員の画面を見せ直す。確かめないものは、理由を UNCHECKED に書く", async (t) => {
  const routes = await memberPosts();
  assert.deepEqual(
    unchecked.filter((route) => !routes.includes(route)),
    [],
    "もう無い送信",
  );
  const checked = routes.filter((route) => !unchecked.includes(route));
  assert.ok(checked.length >= 10, checked.join());
  const { app, tab } = await switched(t, page("/mypage"));
  for (const route of checked) {
    const path = route
      .replace("POST ", "")
      .replaceAll(/:\w+\{(\w+)[^}]*\}/g, "$1")
      .replaceAll(/:\w+/g, "none");
    const locations = new Set<string | null>();
    for (const send of [
      () => tab.post(path),
      ...["u1", "nobody", "", " u2", "U2"].map((member) => () => tab.post(path, { member })),
      () => tab.upload(path, { member: new Blob(["u2"]) }),
      () => tab.json(path, { member: "u2" }),
    ])
      locations.add(reopens(await keeps(app, send)));
    const [location, ...rest] = locations;
    assert.deepEqual(rest, [], `${route}: どれも同じ応答`);
    assert.match(location ?? "", /^\/[a-z/]+$/, `${route}: 開いた会員を確かめていない`);
    const shown = await tab.get(location ?? "");
    assert.deepEqual([shown.status, screen(shown).notices], [200, [NOTICE]], route);
  }
});

test("お客様情報: 別の会員がログインした後に、残っていた画面から保存しても、何も変えない（どちらも、何も登録していない会員どうしでも）", async (t) => {
  const empty = { familyName: null, givenName: null, familyNameKana: null, givenNameKana: null, phoneNumber: null };
  const app = startAt(t);
  addMember(app, empty);
  addOther(app, empty);
  const tab = app.browser();
  await signIn(app, tab);
  const { revision = "" } = screen(await tab.get("/mypage?edit=customer")).values;
  await tab.post("/logout");
  await signIn(app, tab, JIRO);
  const res = await keeps(app, () => tab.post("/mypage/customer", { revision, familyName: "山田" }));
  assert.equal(res.status, 400);
});

test("画面のスクリプトが /api/auth を呼ぶのは、パスキーの登録とログインだけ（ほかの API で会員の情報を変えるなら、開いた会員を確かめる）", () => {
  const dir = new URL("../src/client/", import.meta.url);
  const scripts = readdirSync(dir).map((name) => ({ name, text: readFileSync(new URL(name, dir), "utf8") }));
  assert.deepEqual(
    scripts.filter(({ text }) => text.includes("/api/auth")).map(({ name }) => name),
    ["passkey.client.js"],
  );
  const { text = "" } = scripts.find(({ name }) => name === "passkey.client.js") ?? {};
  assert.deepEqual(
    [...text.matchAll(/\bapi\(\s*"([^"?]*)/g)].map((m) => m[1]),
    [
      "/passkey/generate-register-options",
      "/passkey/verify-registration",
      "/passkey/generate-authenticate-options",
      "/passkey/verify-authentication",
    ],
  );
});
