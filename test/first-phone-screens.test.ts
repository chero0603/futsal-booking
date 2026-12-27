// 名簿から移ってきた、電話番号の無い人に、先に番号を入れてもらう画面（src/features/first-phone、src/http/first-phone.ts）。
// 書き込みの決まりは test/customer-member-db.test.ts、取り込みの取り消しは test/import-db.test.ts。
// 決まりは docs/rules.md「会員登録の流れ」と docs/booking-staff.md「メンバーの料金」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ICON_MAX_BYTES } from "../src/domain/icon.ts";
import type { Imported } from "../src/domain/import.ts";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { customerStore } from "../src/infra/db/customers.ts";
import { importStore } from "../src/infra/db/imports.ts";
import type { App } from "./app.ts";
import { fill, STAFF } from "./booking.ts";
import { add, entryOf, waitOf } from "./entries.ts";
import {
  addAccount,
  addMember,
  addOther,
  addTenant,
  answerAs,
  comeBack,
  keeps,
  pressLeave,
  reopens,
  rows,
  screen,
  sentBy,
  signIn,
  signInWith,
  type Tab,
  TARO,
} from "./flows.ts";
import { plain } from "./ledger.ts";
import { at, BOOK, checkinKey, enter, FORM, mainOf, termsOf, umi } from "./reserve.ts";
import { authenticator, passkeySignIn, registerPasskey } from "./webauthn.ts";

const GUEST = "hanako@example.jp";
const LIST = "/reservations";
const MYPAGE = "/mypage";
const UNTIL = "2027-03-31";
const HEADING = "電話番号を入れてください";
const ENTER = "登録して進む";
const SKIP = "この施設は使っていません";
/** 施設 slug の、番号を聞く画面。next は、済んだ後に進む画面 */
const askOf = (next: string, slug = "umi") => `/f/${slug}/phone?${new URLSearchParams({ next })}`;
const withNext = (next: string) => `?${new URLSearchParams({ next })}`;

/** 名簿の回。行の番号の順では、「やま」（t2）の人が先になる */
const RUNS: Record<string, string> = { t1: "run", t2: "a-run" };
/** 施設の名簿を取り込む。既定は、電話番号の無い、メンバーの木村さん */
const imports = (app: App, over: Partial<Imported> = {}, tenantId = "t1") =>
  importStore(app.bindings.DB).add(
    tenantId,
    [RUNS[tenantId] ?? ""],
    [{ n: "2", name: "木村 太郎", phone: "", email: TARO, memberUntil: UNTIL, ...over }],
    STAFF,
  );
/** 施設「やま」を公開する */
function addYama(app: App) {
  addTenant(app, "t2", "やま");
  app.db.exec(`UPDATE "facility" SET "slug" = 'yama', "publishedAt" = 'x' WHERE "tenantId" = 't2'`);
}
/** 施設「うみ」の名簿に、番号の無い会員 u1（マイページにも番号が無い）がいて、tab でログインしたところ */
async function opened(t: TestContext, over: Partial<Imported> = {}) {
  const app = umi(t);
  addMember(app, { phoneNumber: null });
  await imports(app, over);
  const tab = app.browser();
  assert.equal((await signIn(app, tab)).location, MYPAGE);
  return { app, tab };
}
const phones = (app: App) => rows(app, "customer", "tenantId", "email", "phone");
/** path を開くと、番号を聞く画面に移る。その画面を返す */
async function asked(tab: Tab, path: string, next = path, slug = "umi") {
  assert.equal((await tab.get(path)).location, askOf(next, slug), path);
  const page = await tab.get(askOf(next, slug));
  assert.deepEqual([page.status, screen(page).heading], [200, HEADING], path);
  return page;
}
/** 番号を聞く画面（page の URL は askOf(next)）から、phone を送る */
const answer = (tab: Tab, page: { text: string }, next: string, phone: string, slug = "umi") =>
  tab.post(askOf(next, slug), { ...sentBy(page.text), phone });

/** 番号を聞く画面（askOf(next)）で「この施設は使っていません」を押す */
async function skip(tab: Tab, next: string) {
  const page = await tab.get(askOf(next));
  const action = `/f/umi/phone/skip${withNext(next)}`;
  assert.ok(screen(page).actions.includes(`${action} ${SKIP}`));
  return tab.post(action, sentBy(page.text));
}

// ---------- いつ出るか ----------

test("番号の無いまま取り込まれた人が、はじめて本人を確かめると、行き先の画面の前に、番号を入れる画面が出る。会員登録をしない人も、どのログイン方法でも同じ", async (t) => {
  // 会員登録の期限は DB の時計でも比べるので、今の時刻で動かす
  const app = umi(t, Date.now());
  const book = at("/book", { date: addDays(dateOf(new Date()), 2) });
  await imports(app);
  // 会員登録をしない人
  const guest = app.browser();
  assert.equal((await signIn(app, guest, TARO, withNext(book))).location, book);
  await asked(guest, book);
  // これから会員になる人。登録の直後の、地域を選ぶ画面の次に出る
  const first = app.browser();
  assert.equal((await signIn(app, first)).location, "/signup");
  const form = sentBy((await first.get("/signup")).text);
  const joined = (await first.upload("/signup", { ...form, username: "たろう" })).location ?? "";
  assert.match(joined, /^\/mypage\/area\?done=registered$/);
  assert.match((await first.get(joined)).text, /href="\/mypage\?done=registered"/);
  await asked(first, "/mypage?done=registered");
  // 会員。メールのコード・LINE・Google・パスキー
  const [[id = ""] = []] = rows(app, "user", "id").map((row) => row.map(String));
  addAccount(app, "line", id);
  addAccount(app, "google", id);
  answerAs(t, { sub: "line-1", name: "たろう" });
  const line = app.browser();
  assert.match((await signInWith(line, "line")).location ?? "", /\/mypage$/);
  await asked(line, MYPAGE);
  answerAs(t, { sub: "google-1", name: "たろう", email: TARO, email_verified: true });
  const google = app.browser();
  const { location } = await google.post(`/login/google${withNext(book)}`);
  assert.ok((await comeBack(google, "google", location)).location?.endsWith(book));
  await asked(google, book);
  const key = authenticator();
  await registerPasskey(line, key);
  const passkey = app.browser();
  assert.equal(await passkeySignIn(passkey, key), 200);
  await asked(passkey, MYPAGE);
  assert.deepEqual(phones(app), [["t1", TARO, ""]]);
});

test("入れるまで、予約・申し込み・キャンセル待ち・予約の一覧・受付・マイページに進めない。開き直しても同じで、送っても何も入らない。ログアウト・退会・ヘルプは使える", async (t) => {
  const { app, tab } = await opened(t);
  const id = await enter(app, 10, 11, { customer: { name: "木村 太郎", phone: "", email: TARO } });
  const [open, full] = [await add(app), await add(app, { courtIds: ["A"], capacity: 4, minimum: null })];
  fill(app.db, full, 4);
  const paths = [BOOK, entryOf(open), waitOf(full), LIST, `/f/umi/in/${checkinKey(app)}`, MYPAGE];
  for (const path of paths) await asked(tab, path);
  await asked(tab, `/f/umi/booked/${id}`);
  const inside = [`${LIST}?view=past`, `${LIST}?done=canceled`, `${LIST}/${id}/cancel`, `${LIST}/${id}/share`];
  for (const path of [...inside, `${MYPAGE}?edit=customer`]) await asked(tab, path);
  // カレンダーのファイルは、開いても画面が変わらないので、一覧に進む
  await asked(tab, `${LIST}/${id}/calendar.ics`, LIST);
  // 名簿に入る前から開いていた画面から送っても、何も変えない
  const sent = { ...FORM, booking: id ?? "" };
  for (const path of paths.filter((path) => ![LIST, MYPAGE].includes(path)))
    assert.equal((await keeps(app, () => tab.post(path, sent))).location, askOf(path), path);
  assert.equal((await keeps(app, () => tab.post(`${LIST}/${id}/cancel`, sent))).location, askOf(LIST));
  const big = new File([new Uint8Array(ICON_MAX_BYTES + 100 * 1024)], "big.png");
  for (const send of [
    () => tab.post(`${MYPAGE}/customer`, { familyName: "x" }),
    () => tab.upload(`${MYPAGE}/public-profile`, { member: "u1", username: "" }),
    () => tab.upload(`${MYPAGE}/public-profile`, { member: "u1", username: "じろう" }),
    () => tab.upload(`${MYPAGE}/public-profile`, { member: "u1", icon: big }),
  ])
    assert.equal((await keeps(app, send)).location, askOf(MYPAGE));
  const again = app.browser();
  await signIn(app, again);
  await asked(again, MYPAGE);

  // 画面から、ログアウト・退会・ヘルプに進める
  const page = await tab.get(askOf(MYPAGE));
  assert.ok(screen(page).actions.includes("/logout ログアウト"));
  for (const href of ["/account/delete", "/help/delete-account"])
    assert.ok(mainOf(page.text).includes(`href="${href}"`), href);
  for (const path of ["/account/delete", "/help/delete-account", "/help/recovery"])
    assert.equal((await tab.get(path)).status, 200, path);
  assert.equal((await again.post("/logout")).status, 302);
  assert.equal((await again.get(MYPAGE)).location, "/login");
  assert.equal((await pressLeave(tab)).status, 302);
  assert.deepEqual(rows(app, "user"), []);
});

test("だれでも見られる画面（ホーム・コート・施設のページ・イベント）は、番号を入れる前でも、いまのまま開ける", async (t) => {
  const { app, tab } = await opened(t);
  const id = await add(app);
  for (const path of ["/?done=home-area", "/court", "/place", "/f/umi", "/f/umi/events", `/f/umi/events/${id}`])
    assert.doesNotMatch((await tab.get(path)).location ?? "", /phone/, path);
});

test("番号のある人・名簿にいない人・ほかの人の番号が無いだけの人・確かめていないアドレスの人・公開していないか停止中の施設の名簿の人には、出ない", async (t) => {
  const app = umi(t);
  addMember(app);
  addOther(app, { emailVerified: 0 });
  addYama(app);
  await imports(app, { phone: "09000000002" });
  await imports(app, { n: "3", email: GUEST });
  await imports(app, { n: "4", email: "jiro@example.jp" });
  await imports(app, {}, "t2");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 't2'`);
  const tab = app.browser();
  await signIn(app, tab);
  const opens = async () => {
    for (const path of [MYPAGE, LIST, BOOK]) assert.equal((await tab.get(path)).status, 200, path);
    // じかに開いても、行き先へ進むだけ
    assert.equal((await tab.get(askOf(LIST))).location, LIST);
  };
  await opens();
  app.db.exec(`UPDATE "facility" SET "publishedAt" = 'x' WHERE "tenantId" = 't2'`);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 't2'`);
  await opens();
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = NULL WHERE "id" = 't2'`);
  await asked(tab, MYPAGE, MYPAGE, "yama");
  // アドレスを確かめていない会員（確かめる前のログインが残っていたとき）
  app.db.exec(`UPDATE "session" SET "userId" = 'u2'`);
  assert.equal((await tab.get(MYPAGE)).status, 200);
  // 本人を確かめていない人は、確かめてから行き先へ進む
  const stranger = app.browser();
  assert.equal((await stranger.get(askOf(BOOK))).location, `/login${withNext(BOOK)}`);
  assert.equal((await stranger.get(askOf(MYPAGE))).location, "/login");
  assert.equal((await stranger.post(askOf(BOOK), { phone: "09000000009" })).location, `/login${withNext(BOOK)}`);
});

// ---------- 入れる ----------

test("画面には、番号を登録する施設の名前と、伏せたアドレスだけが出て、施設に登録してある名前は出ない。マイページの番号があれば、はじめから入っている", async (t) => {
  const { app, tab } = await opened(t);
  const page = await tab.get(askOf(MYPAGE));
  assert.equal(screen(page).title, "電話番号の登録");
  assert.deepEqual(screen(page).values, { phone: "" });
  const text = plain(mainOf(page.text));
  assert.match(text, /うみ/);
  assert.match(text, /ta\*\*@example\.jp/);
  for (const secret of ["木村", TARO, UNTIL]) assert.ok(!page.text.includes(secret), secret);
  app.db.exec(`UPDATE "user" SET "phoneNumber" = '09011112222'`);
  assert.deepEqual(screen(await tab.get(askOf(MYPAGE))).values, { phone: "09011112222" });
});

test("メンバーは、番号を入れると、もともと行くはずだった予約の画面へ進み、そのまま確定できる。番号は、施設の自分の行にだけ入り、記録が残る", async (t) => {
  const { app, tab } = await opened(t);
  await imports(app, { n: "3", name: "木村 花子", email: GUEST });
  const page = await asked(tab, BOOK);
  const wrong = await keeps(app, () => answer(tab, page, BOOK, "090-1111"));
  assert.deepEqual(
    [wrong.status, screen(wrong).errors, screen(wrong).values],
    [400, { phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。" }, { phone: "090-1111" }],
  );
  assert.equal((await answer(tab, page, BOOK, "０９０-1111-3333")).location, BOOK);
  assert.deepEqual(phones(app), [
    ["t1", TARO, "09011113333"],
    ["t1", GUEST, ""],
  ]);
  assert.deepEqual(rows(app, "user", "phoneNumber"), [[null]], "マイページの番号は変えない");
  assert.deepEqual(rows(app, "auditLog", "action", "actorId", "targetId", "detail").at(-1), [
    "customer.add_phone",
    "u1",
    "run-2",
    null,
  ]);

  const book = await tab.get(BOOK);
  assert.equal(book.status, 200);
  const terms = termsOf(book.text);
  assert.match(
    (await tab.post(BOOK, { ...sentBy(book.text), terms, teamName: "" })).location ?? "",
    /^\/f\/umi\/booked\//,
  );
  assert.deepEqual(rows(app, "booking", "customerId", "price"), [["run-2", 14000]], "メンバーの料金で入る");
  for (const path of [LIST, MYPAGE]) assert.equal((await tab.get(path)).status, 200, path);
});

test("会員登録をしない人は、入れた番号が、予約の画面にも入っている。施設に登録してある名前は出ず、名前を入れれば確定できる", async (t) => {
  const app = umi(t);
  await imports(app, { email: GUEST, memberUntil: null });
  const tab = app.browser();
  await signIn(app, tab, GUEST, withNext(BOOK));
  const page = await asked(tab, BOOK);
  assert.ok(screen(page).actions.includes("/logout この端末での確認を終える"), "会員でない人は、確認を終えられる");
  assert.ok(!mainOf(page.text).includes("/account/delete"), "会員でない人に、退会は出さない");
  assert.equal((await answer(tab, page, BOOK, "09011113333")).location, BOOK);
  const book = await tab.get(BOOK);
  assert.deepEqual(screen(book).values, { name: "", phone: "09011113333", teamName: "" });
  assert.ok(!book.text.includes("木村"));
  const sent = { ...FORM, ...sentBy(book.text), name: "鈴木 花子", phone: "09011113333" };
  assert.match((await tab.post(BOOK, sent)).location ?? "", /^\/f\/umi\/booked\//);
  assert.deepEqual(rows(app, "customer", "id", "name", "phone"), [["run-2", "鈴木 花子", "09011113333"]]);
});

test("番号の無い施設が 2 つあれば、1 つずつ聞く。予約の途中なら、その施設を先に聞く。2 つめには、はじめに入れた番号が入っている", async (t) => {
  const { app, tab } = await opened(t);
  addYama(app);
  await imports(app, {}, "t2");
  await asked(tab, MYPAGE, MYPAGE, "yama");
  const first = await asked(tab, BOOK);
  assert.equal((await answer(tab, first, BOOK, "09011113333")).location, BOOK);
  assert.deepEqual(phones(app), [
    ["t1", TARO, "09011113333"],
    ["t2", TARO, ""],
  ]);
  const second = await asked(tab, BOOK, BOOK, "yama");
  assert.deepEqual(screen(second).values, { phone: "09011113333" });
  assert.equal((await answer(tab, second, BOOK, "09011113333", "yama")).location, BOOK);
  assert.equal((await tab.get(BOOK)).status, 200);
});

test("予約の一覧の「これまで」や、取り消す画面を開いて番号を入れると、その画面に戻る。会員でない人が、アドレスを確かめ直すときは、一覧に戻る", async (t) => {
  const { app, tab } = await opened(t);
  await imports(app, { n: "3", email: GUEST });
  const guest = app.browser();
  await signIn(app, guest, GUEST, withNext(LIST));
  const past = `${LIST}?view=past`;
  const page = await asked(guest, past);
  assert.ok(page.text.includes(`href="/login${withNext(LIST)}"`), "別のアドレスにする");
  assert.equal((await answer(guest, page, past, "09011114444")).location, past);
  assert.equal((await app.browser().get(askOf(past))).location, `/login${withNext(LIST)}`);
  const id = await enter(app, 10, 11, { customer: { name: "木村 太郎", phone: "", email: TARO } });
  const cancel = `${LIST}/${id}/cancel`;
  assert.equal((await answer(tab, await asked(tab, cancel), cancel, "09011113333")).location, cancel);
  assert.equal((await tab.get(cancel)).status, 200);
});

test("画面を開いている間に、スタッフが先に番号を入れたら、上書きせずに、行き先へ進む", async (t) => {
  const { app, tab } = await opened(t);
  const page = await asked(tab, MYPAGE);
  app.db.exec(`UPDATE "customer" SET "phone" = '09099999999'`);
  assert.equal((await keeps(app, () => answer(tab, page, MYPAGE, "09011113333"))).location, MYPAGE);
  assert.deepEqual(phones(app), [["t1", TARO, "09099999999"]]);
  assert.equal((await tab.get(MYPAGE)).status, 200);
});

// ---------- この施設は使っていません ----------

test("心当たりが無ければ、番号を渡さずに進める。ほかの端末でも、もう出ない。その施設で予約するときだけ、もう一度聞き、入れれば進める", async (t) => {
  const { app, tab } = await opened(t);
  const id = await add(app);
  const page = await asked(tab, MYPAGE);
  assert.ok(plain(mainOf(page.text)).includes(SKIP));
  assert.equal((await skip(tab, MYPAGE)).location, MYPAGE);
  assert.deepEqual(phones(app), [["t1", TARO, ""]]);
  const other = app.browser();
  await signIn(app, other);
  for (const browser of [tab, other])
    for (const path of [MYPAGE, LIST, `/f/umi/in/${checkinKey(app)}`])
      assert.equal((await browser.get(path)).status, 200, path);

  for (const path of [BOOK, entryOf(id)]) {
    const again = await asked(tab, path);
    assert.ok(!screen(again).actions.some((action) => action.endsWith(SKIP)), "番号が無いと、予約はできない");
    assert.ok(screen(again).links.includes("/f/umi 施設のページに戻る"), path);
  }
  const last = await asked(tab, BOOK);
  assert.equal((await answer(tab, last, BOOK, "09011113333")).location, BOOK);
  assert.equal((await tab.get(BOOK)).status, 200);
});

test("予約の途中で「この施設は使っていません」を押しても、番号を入れずには予約できない", async (t) => {
  const { app, tab } = await opened(t);
  assert.equal((await skip(tab, BOOK)).location, BOOK);
  const again = await asked(tab, BOOK);
  assert.ok(!screen(again).actions.some((action) => action.endsWith(SKIP)));
  assert.equal((await keeps(app, () => tab.post(BOOK, FORM))).location, askOf(BOOK));
});

test("「この施設は使っていません」の後に、スタッフがアドレスを直すと、直したアドレスの人には、はじめから聞く", async (t) => {
  const { app, tab } = await opened(t);
  await skip(tab, MYPAGE);
  const customers = customerStore(app.bindings.DB);
  const before = (await customers.find("t1", "run-2")) ?? assert.fail("お客さんがいない");
  assert.ok(await customers.change("t1", before, { ...before, email: GUEST }, STAFF));
  const guest = app.browser();
  await signIn(app, guest, GUEST, withNext(LIST));
  const page = await asked(guest, LIST);
  assert.ok(plain(mainOf(page.text)).includes(SKIP));
  assert.equal((await tab.get(MYPAGE)).status, 200);
});

// ---------- 使う人が替わったとき・行き先 ----------

test("画面を開いたまま、使う人が替わった後に送ると、番号も「使っていません」も、いまの人のものにしない", async (t) => {
  const { app, tab } = await opened(t);
  addOther(app, { phoneNumber: null });
  await imports(app, { n: "3", name: "木村 次郎", email: "jiro@example.jp" });
  const old = await tab.get(askOf(MYPAGE));
  await tab.post("/logout");
  await signIn(app, tab, "jiro@example.jp");
  const skip = `/f/umi/phone/skip${withNext(MYPAGE)}`;
  for (const send of [
    () => answer(tab, old, MYPAGE, "09011113333"),
    () => tab.post(skip, sentBy(old.text)),
    () => tab.post(skip),
  ])
    assert.equal(reopens(await keeps(app, send)), askOf(MYPAGE));
  const [notice = ""] = screen(await tab.get(askOf(MYPAGE))).notices;
  assert.match(notice, /ログインしている方が替わったようなので、まだ何も変えていません/);
  // 番号を聞かない人に替わったら、行き先の画面で知らせる
  app.db.exec(`UPDATE "customer" SET "phone" = '09099999999' WHERE "email" = 'jiro@example.jp'`);
  assert.equal(reopens(await answer(tab, old, MYPAGE, "09011113333")), askOf(MYPAGE));
  assert.equal((await tab.get(askOf(MYPAGE))).location, MYPAGE);
  assert.match(screen(await tab.get(MYPAGE)).notices[0] ?? "", /ログインしている方が替わったようなので/);
});

test("行き先に、ほかのサイトや、知らない画面を渡しても、会員はマイページへ、会員でない人は予約の一覧へ進む", async (t) => {
  const { app, tab } = await opened(t);
  await imports(app, { n: "3", email: GUEST });
  const guest = app.browser();
  await signIn(app, guest, GUEST, withNext(LIST));
  for (const next of [
    "https://evil.example/",
    "//evil.example",
    "/mypage/../f/umi",
    "/mypage//evil.example",
    "/reservations/../f/umi",
    "",
  ]) {
    assert.ok(screen(await tab.get(askOf(next))).actions.includes(`${askOf(MYPAGE)} ${ENTER}`), next);
    assert.ok(screen(await guest.get(askOf(next))).actions.includes(`${askOf(LIST)} ${ENTER}`), next);
  }
  // 会員だけの画面は、会員でない人の行き先にしない
  assert.ok(screen(await guest.get(askOf(MYPAGE))).actions.includes(`${askOf(LIST)} ${ENTER}`));
  const page = await tab.get(askOf("https://evil.example/"));
  assert.equal((await answer(tab, page, "https://evil.example/", "09011113333")).location, MYPAGE);
});

test("審査用の人には、ふつうの施設の番号を聞かない", async (t) => {
  const { app, tab } = await opened(t);
  app.db.exec(`INSERT INTO "reviewer" ("email", "confirmedAt") VALUES ('${TARO}', 'x')`);
  assert.equal((await tab.get(MYPAGE)).status, 200);
  assert.equal((await tab.get(LIST)).status, 200);
  assert.equal((await tab.get(BOOK)).status, 403);
});
