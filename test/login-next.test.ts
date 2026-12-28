// 予約の途中か、予約の一覧か店頭の QR での受付を開くときに、ログインか会員登録をした後で、その画面へ戻るところ（src/http/session.ts の nextOf・withNext）。
// どの方法でも戻れて、ほかの画面へは送らないことを確かめる。予約の画面は test/booking-screens.test.ts、一覧は
// test/reservation-screens.test.ts、受付は test/checkin-screens.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  answerAs,
  comeBack,
  failAt,
  lastCode,
  QUIT,
  pendingRows,
  rows,
  screen,
  signedIn,
  signIn,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";

/** 選んだ枠の画面 */
const BOOK = "/f/umi/book?court=A&date=2026-12-25&start=1140&end=1260&kind=general";
const NEXT = `next=${encodeURIComponent(BOOK)}`;
/** 画面のフォームの送り先 */
const actions = (res: Awaited<ReturnType<Tab["get"]>>) => screen(res).actions.map((action) => action.split(" ")[0]);

test("予約の途中なら、ログイン画面は「予約する方の確認」になり、どの方法も、選んだ枠へ戻る", async (t) => {
  const terms = "https://example.jp/terms";
  const tab = startApp(t, { config: { termsUrl: terms } }).browser();
  const page = await tab.get(`/login?${NEXT}`);
  const { title, heading, notices } = screen(page);
  assert.deepEqual([title, heading, notices], ["予約する方の確認", "予約する方の確認", []]);
  assert.match(page.text, /会員でない方も、メールアドレスだけで予約できます。会員登録は要りません。/);
  assert.match(page.text, /会員の方は、次の方法でも/);
  assert.ok(page.text.includes(`続けると、<a href="${terms}">利用規約</a>に同意したものとみなします。`));
  assert.doesNotMatch(page.text, /会員登録になります/);
  assert.deepEqual(actions(page), [`/login/email?${NEXT}`, `/login/line?${NEXT}`, `/login/google?${NEXT}`]);
  assert.ok(page.text.includes(`data-passkey="login" data-next="${BOOK.replaceAll("&", "&amp;")}"`), "顔・指紋");
  // ログイン中なら、そのまま枠へ。予約した後の画面（1 時間たって開き直した、会員でない人が通る）へも戻れる
  const { tab: member } = await signedIn(t);
  for (const next of [BOOK, "/f/umi/booked/0c4e035b-2c54"])
    assert.equal((await member.get(`/login?${new URLSearchParams({ next })}`)).location, next);
});

test("メールのコードでログインすると、選んだ枠へ戻る。コードを直しても、送り直しても、忘れない", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  assert.deepEqual(actions(await tab.post(`/login/email?${NEXT}`, { email: "x" }))[0], `/login/email?${NEXT}`);
  const code = `/login/email/code?${NEXT}`;
  assert.equal((await tab.post(`/login/email?${NEXT}`, { email: TARO })).location, code);
  const forms = [`/login/email/verify?${NEXT}`, `/login/email/resend?${NEXT}`];
  const back = `href="/login?${NEXT}">戻る</a>`;
  for (const page of [
    await tab.get(code),
    await tab.post(`/login/email/resend?${NEXT}`),
    await tab.post(`/login/email/verify?${NEXT}`, { otp: wrongCode(app) }),
  ]) {
    assert.deepEqual(actions(page), forms);
    assert.ok(page.text.includes(back));
  }
  assert.equal((await tab.post(`/login/email/verify?${NEXT}`, { otp: lastCode(app) })).location, BOOK);
  // 送り先を忘れたブラウザと、利用を停止された会員は、ログイン画面へ戻す。どちらも、枠は忘れない
  const fresh = app.browser();
  assert.equal((await fresh.get(code)).location, `/login?${NEXT}`);
  app.db.exec('UPDATE "user" SET "banned" = 1');
  app.db.exec('DELETE FROM "throttle"');
  await fresh.post(`/login/email?${NEXT}`, { email: TARO });
  const refused = await fresh.post(`/login/email/verify?${NEXT}`, { otp: lastCode(app) });
  assert.equal(refused.location, `/login?error=BANNED_USER&${NEXT}`);
});

test("コードを入れる画面を、ほかのタブで本人を確かめた後に開き直すと、次の画面へ進む。会員でない人でも同じ", async (t) => {
  const app = startApp(t);
  addMember(app);
  const next = new URLSearchParams({ next: "/reservations" });
  for (const email of [TARO, "guest@example.jp"]) {
    const tab = app.browser();
    await tab.post(`/login/email?${next}`, { email });
    const code = `/login/email/code?${next}`;
    assert.equal((await tab.get(code)).status, 200, "まだなら、コードを入れる画面のまま");
    await tab.post(`/login/email/verify?${NEXT}`, { otp: lastCode(app) });
    // 次の画面へ移すのは、スクリプト（src/client/confirmed.client.js。「戻る」で開いたときは、前の画面へ戻す。e2e の 24-booking.mjs）
    const page = await tab.get(code);
    assert.deepEqual([page.status, screen(page).heading], [200, "確認は済んでいます"], email);
    assert.ok(page.text.includes('<a class="btn" href="/reservations">次へ進む</a>'), email);
    assert.ok(page.text.includes('<script src="/assets/confirmed.js?'), email);
    assert.equal((await tab.get("/reservations")).status, 200, email);
  }
});

test("本人を確かめた直後に「戻る」を押すと、1 回で、アドレスを入れる画面まで戻る。「進む」なら、選んだ枠の画面に進み、また「戻る」で戻れる", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await signIn(app, tab, "guest@example.jp", `?${NEXT}`);
  // 「戻る」で、コードを入れる画面が、もう一度開かれる（ブラウザは、サーバーから読み直す）
  const page = await tab.get(`/login/email/code?${NEXT}`);
  assert.equal(page.location, null, "選んだ枠の画面へ進ませない");
  const link = /<a class="btn" href="([^"]+)">次へ進む/.exec(page.text)?.[1]?.replaceAll("&amp;", "&");
  const source = readFileSync(new URL("../src/client/confirmed.client.js", import.meta.url), "utf8");
  /**
   * ブラウザの、履歴の中のこの画面（1 番め）。印（state）は、読み直しても残る。isTelling は、どの画面から来たかを教えるブラウザか。そのとき、開き方に
   * 添える from は、来た画面の番号
   */
  const entry = (isTelling = false) => {
    const activation: { from: { index: number } | null } = { from: null };
    const come = (from: number | null) => (activation.from = from === null ? null : { index: from });
    const done: string[] = [];
    const history: { state: unknown; [name: string]: unknown } = {
      state: null,
      replaceState: (state: unknown) => {
        history.state = state;
      },
      back: () => done.push("前の画面"),
      forward: () => done.push("次の画面"),
    };
    let show: (event: { persisted: boolean }) => void = () => {};
    return {
      done,
      /** 画面を読み込む。type は、開き方。スクリプトの後に、ブラウザが画面を出す */
      load: (type: string, from: number | null = null) => {
        come(from);
        runInNewContext(source, {
          ...(isTelling ? { navigation: { activation, currentEntry: { index: 1 } } } : {}),
          performance: { getEntriesByType: () => [{ type }] },
          history,
          location: { replace: (to: string) => done.push(to) },
          document: { querySelector: () => ({ href: link }) },
          addEventListener: (name: string, listener: typeof show) => {
            assert.equal(name, "pageshow");
            show = listener;
          },
        });
        show({ persisted: false });
      },
      /** 読み込まずに、前に開いた画面をそのまま出す（bfcache） */
      restore: (from: number | null = null) => {
        come(from);
        show({ persisted: true });
      },
    };
  };
  for (const type of ["navigate", "reload"]) {
    const { done, load } = entry();
    load(type);
    assert.deepEqual(done, [BOOK], type);
  }
  // 「戻る」「進む」「戻る」の順。どちらで来たかを、ブラウザは教えない
  const ways = ["前の画面", "次の画面", "前の画面"];
  const loaded = entry();
  for (const _ of ways) loaded.load("back_forward");
  assert.deepEqual(loaded.done, ways);
  const kept = entry();
  kept.load("back_forward");
  kept.restore();
  kept.restore();
  assert.deepEqual(kept.done, ways, "ブラウザが、画面を残していたとき");

  // 来た画面を教えるブラウザ。「戻る」の後に、履歴の一覧から、この画面を飛ばして、選んだ枠の画面（2 番め）へ進んでいても、「戻る」1 回で戻る。
  // 教えないとき（ほかのサイトから来たなど。null か -1）は、印で見分ける
  for (const [froms, expected] of [
    [
      [2, 2, 0, 2],
      ["前の画面", "前の画面", "次の画面", "前の画面"],
    ],
    [[null, -1, null], ways],
  ] as const) {
    const [read, left] = [entry(true), entry(true)];
    for (const from of froms) read.load("back_forward", from);
    assert.deepEqual(read.done, expected, froms.join());
    left.load("back_forward", froms[0]);
    for (const from of froms.slice(1)) left.restore(from);
    assert.deepEqual(left.done, expected, `${froms.join()}（ブラウザが、画面を残していたとき）`);
  }
});

test("本人を確かめた後に、別のアドレスにコードを送り、入れないまま 10 分を過ぎたら、ログイン画面からやり直す。前のアドレスのままは進まない", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await signIn(app, tab, "first@example.jp", `?${NEXT}`);
  await tab.post(`/login/email?${NEXT}`, { email: "second@example.jp" });
  const code = `/login/email/code?${NEXT}`;
  assert.match((await tab.get(code)).text, /se\*+@example\.jp/);
  // 10 分で、ブラウザが Cookie を消す（期限は test/http.test.ts）
  tab.cookies.delete("otp_email");
  assert.equal((await tab.get(code)).location, `/login?${NEXT}`);
});

test("LINE・Google でログインすると、選んだ枠へ戻る。相手の画面でやめても、始められなくても、忘れない", async (t) => {
  const app = startApp(t);
  addMember(app);
  for (const provider of ["line", "google"] as const) {
    addAccount(app, provider);
    const tab = app.browser();
    const canceled = await tab.post(`/login/${provider}?${NEXT}`);
    const back = await failAt(tab, provider, canceled.location, QUIT[provider]);
    assert.equal(back.location, `/login?${NEXT}&error=${QUIT[provider]}`);
    const page = await tab.get(back.location ?? "");
    assert.deepEqual(actions(page), [`/login/email?${NEXT}`, `/login/line?${NEXT}`, `/login/google?${NEXT}`]);

    answerAs(t, { sub: `${provider}-1`, name: "x", email: TARO, email_verified: true });
    const started = await tab.post(`/login/${provider}?${NEXT}`);
    assert.equal((await comeBack(tab, provider, started.location)).location, BOOK, provider);
  }
  const off = startApp(t, { secrets: { line: undefined } }).browser();
  assert.equal((await off.post(`/login/line?${NEXT}`)).location, `/login?error=unknown&${NEXT}`);
});

/** ユーザーネームとメールアドレスを入れて、会員登録を済ませる */
async function register(app: App, tab: Tab, email: string) {
  assert.equal((await tab.post("/signup", { username: "はなこ", email })).location, "/signup/verify");
  return tab.post("/signup/verify", { otp: lastCode(app) });
}

test("会員でない人は、メールのコードを確かめると、会員登録をせずに、選んだ枠へ進む", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await tab.post(`/login/email?${NEXT}`, { email: "mail@example.jp" });
  assert.equal((await tab.post(`/login/email/verify?${NEXT}`, { otp: lastCode(app) })).location, BOOK);
  assert.deepEqual([rows(app, "user"), rows(app, "session")], [[], []]);
  assert.deepEqual(pendingRows(app, "value"), [['{"email":"mail@example.jp"}']]);
  // 後から会員登録をしても、途中で始めた予約には戻らない
  assert.equal((await tab.post("/signup", { username: "はなこ" })).location, "/mypage/area?done=registered");
});

test("LINE・Google から会員登録を始めても、済めば、お住まいの地域の画面を 1 回はさんで、選んだ枠へ戻る", async (t) => {
  const app = startApp(t);
  for (const provider of ["line", "google"] as const) {
    const tab = app.browser();
    answerAs(t, { sub: `${provider}-new`, name: "x", email: `${provider}@example.jp`, email_verified: true });
    const started = await tab.post(`/login/${provider}?${NEXT}`);
    const { location } = await comeBack(tab, provider, started.location);
    assert.equal((await tab.get(location ?? "")).location, "/signup", provider);
    const area = (await register(app, tab, `${provider}@example.jp`)).location ?? "";
    assert.equal(area, `/mypage/area?done=registered&${NEXT}`, provider);
    assert.ok(
      (await tab.get(area)).text.includes(`href="${BOOK.replaceAll("&", "&amp;")}">あとで決める</a>`),
      provider,
    );
  }
  assert.equal(rows(app, "user").length, 2);
});

/** LINE で会員登録を始めたところ */
async function signingUp(t: TestContext, app: App) {
  const tab = app.browser();
  answerAs(t, { sub: "line-new", name: "x" });
  const { location } = await comeBack(tab, "line", (await tab.post(`/login/line?${NEXT}`)).location);
  await tab.get(location ?? "");
  return tab;
}

test("会員登録をやめても、登録済みと分かっても、ログインし直せば選んだ枠へ戻る", async (t) => {
  const app = startApp(t);
  const quit = await signingUp(t, app);
  assert.equal((await quit.post("/signup/cancel")).location, `/login?done=signup_cancelled&${NEXT}`);

  // コードを確かめるまでに、同じアドレスの会員ができた
  const late = await signingUp(t, app);
  await late.post("/signup", { username: "はなこ", email: TARO });
  addMember(app);
  const taken = `/login?error=signup_registered&${NEXT}`;
  assert.equal((await late.post("/signup/verify", { otp: lastCode(app) })).location, taken);
  assert.deepEqual(actions(await late.get(taken))[0], `/login/email?${NEXT}`);
});

test("予約の一覧を開くときは、ログイン画面が「予約した方の確認」になり、どの方法でも、一覧へ進む", async (t) => {
  const LIST = "/reservations";
  const next = `next=${encodeURIComponent(LIST)}`;
  const { app, tab: member } = await signedIn(t);
  assert.equal((await member.get(`/login?${next}`)).location, LIST);
  const tab = app.browser();
  assert.equal((await tab.get(LIST)).location, `/login?${next}`);
  const page = await tab.get(`/login?${next}`);
  assert.deepEqual([screen(page).title, screen(page).heading], ["予約した方の確認", "予約した方の確認"]);
  assert.match(
    page.text,
    /<p>会員でない方も、予約したときのメールアドレスだけで、予約の一覧を開けます。会員登録は要りません。<\/p>/,
  );
  assert.match(page.text, /会員の方は、次の方法でも/);
  assert.deepEqual(actions(page), [`/login/email?${next}`, `/login/line?${next}`, `/login/google?${next}`]);
  assert.ok(page.text.includes(`data-passkey="login" data-next="${LIST}"`), "顔・指紋");
  await tab.post(`/login/email?${next}`, { email: TARO });
  assert.equal((await tab.post(`/login/email/verify?${next}`, { otp: lastCode(app) })).location, LIST);
  addAccount(app, "line");
  answerAs(t, { sub: "line-1", name: "x" });
  const line = app.browser();
  const started = await line.post(`/login/line?${next}`);
  assert.equal((await comeBack(line, "line", started.location)).location, LIST);
});

test("予約の途中でなければ、登録の途中の情報に戻り先を残さず、マイページへ進む", async (t) => {
  const app = startApp(t);
  const tab = await signingUp(t, app);
  // 予約の途中で始めた登録の Cookie が残っていても、別の登録を始めれば、そちらに従う
  await tab.post("/login/email", { email: "new@example.jp" });
  await tab.post("/login/email/verify", { otp: lastCode(app) });
  assert.equal((await tab.post("/signup", { username: "はなこ" })).location, "/mypage/area?done=registered");
});

test("コートとイベントを予約する画面・予約の一覧・受付の画面のほかは、戻り先として受け付けない", async (t) => {
  const { tab: member } = await signedIn(t);
  const app = startApp(t);
  addMember(app);
  addAccount(app, "line");
  answerAs(t, { sub: "line-1", name: "x" });
  for (const next of [
    "https://evil.example/f/umi/book?a=1",
    "//evil.example/f/umi/book?a=1",
    "/\\evil.example/f/umi/book?a=1",
    "/f/umi/book?a=1\n//evil.example",
    "/f/umi/book",
    "/f/umi/book?a=1#x",
    "/f/umi?a=1",
    "/f/umi/booked/",
    "/f/umi/booked/a?b=1",
    "/f/umi/booked/../a",
    "/f/../admin/book?a=1",
    "/f/UMI/book?a=1",
    "/x/f/umi/book?a=1",
    "/f/umi/events/e1?a=1",
    "/f/umi/events/e1/entry",
    "/f/umi/events/e1/entry?a=1#x",
    "/f/umi/events/e1/wait",
    "/f/umi/events/e1/waits?a=1",
    "/f/umi/events//entry?a=1",
    "/f/umi/events/../entry?a=1",
    "/f/umi/events/e1/x/entry?a=1",
    "//evil.example/f/umi/events/e1/entry?a=1",
    "/reservations/x/cancel",
    "/reservations?view=past",
    "//evil.example/reservations",
    "//evil.example/f/umi/in/0123456789abcdef0123",
    "/f/umi/in/",
    "/f/umi/in/0123456789abcdef0123/x",
    "/f/umi/in/0123456789abcdef0123?a=1",
    "/f/umi/in/0123456789abcdef0123\n//evil.example",
    "/f/umi/in/..",
    "/f/UMI/in/0123456789abcdef0123",
    "/x/f/umi/in/0123456789abcdef0123",
    "/mypage",
    "",
  ]) {
    const query = new URLSearchParams({ next });
    const page = await app.browser().get(`/login?${query}`);
    assert.equal(screen(page).heading, "ログイン・会員登録", next);
    assert.match(page.text, /初めての方は、そのまま会員登録になります。/);
    assert.deepEqual(actions(page), ["/login/email", "/login/line", "/login/google"], next);
    assert.match(page.text, /data-passkey="login" data-next="\/mypage"/);
    assert.equal((await member.get(`/login?${query}`)).location, "/mypage", next);
    const tab = app.browser();
    const started = await tab.post(`/login/line?${query}`);
    assert.equal((await comeBack(tab, "line", started.location)).location, "/mypage", next);
  }
  const tab = app.browser();
  const evil = "next=https%3A%2F%2Fevil.example%2Ff%2Fumi%2Fbook%3Fa%3D1";
  assert.equal((await tab.post(`/login/email?${evil}`, { email: TARO })).location, "/login/email/code");
  assert.equal((await tab.post(`/login/email/verify?${evil}`, { otp: lastCode(app) })).location, "/mypage");
});
