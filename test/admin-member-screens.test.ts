// サービス管理者が、会員の連絡先を直す・利用を停止する画面（src/features/admin/members.ts）。会員の検索と、10 分以内の本人の確認は
// test/admin-screens.test.ts、DB は test/member-db.test.ts、停止中のログインは test/auth.test.ts。
// 決まりは docs/rules.md「サービス管理者」「会員の利用停止」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { App } from "./app.ts";
import {
  addMember,
  addOther,
  adminTab,
  IPHONE,
  rows,
  saveCustomer,
  screen,
  signedInAdmin,
  signIn,
  type Tab,
  TARO,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { names, plain } from "./ledger.ts";

const MEMBER = "/admin/members/u1";
const NEW_EMAIL = "taro.new@example.jp";
const REASON = "問い合わせ 1234 本人確認済み";
const FAILED = "error: 操作できませんでした。今の状態を確かめて、もう一度お試しください。";

/** 会員 u1「たろう」が 2 台の端末でログインしているところ。会員 u2 もいる */
async function opened(t: TestContext) {
  const { app, tab } = await signedInAdmin(t);
  tab.headers.set("user-agent", IPHONE);
  addMember(app);
  addOther(app);
  const devices = [app.browser(), app.browser()] as const;
  for (const device of devices) {
    assert.equal((await signIn(app, device)).location, "/mypage");
    app.db.exec('DELETE FROM "throttle"');
  }
  await app.settle();
  /** 会員の画面で操作した後に開く画面の知らせと、届いたメールの宛先・件名。理由は、メールに書かない */
  const operate = async (path: string, form: Record<string, string>) => {
    const sent = app.mails().length;
    const { location } = await tab.post(MEMBER + path, form);
    await app.settle();
    const mails = app.mails().slice(sent);
    for (const { text } of mails) for (const reason of Object.values(form)) assert.ok(!text.includes(reason), reason);
    return [
      ...screen(await tab.get(location ?? assert.fail(path))).notices,
      ...mails.map(({ to, subject }) => `${to} ${subject}`).toSorted(),
    ];
  };
  return { app, tab, devices, operate };
}
/** 管理者の操作の記録: 操作した人・操作・対象の種類と ID・端末・理由 */
const logs = (app: App) =>
  rows(app, "auditLog", "actorType", "actorId", "action", "targetType", "targetId", "device", "reason").flatMap(
    ([type, ...row]) => (type === "admin" ? [row.join(" ")] : []),
  );
/** 会員の画面の、停止した日・理由の欄（出ていなければ空） */
const stopped = async (tab: Tab) =>
  [...(await tab.get(MEMBER)).text.matchAll(/<dt>(停止した[^<]*)<\/dt><dd>(.*?)<\/dd>/g)].map(([, name, value]) => [
    name,
    plain(value ?? ""),
  ]);
const logOf = (action: string, reason = REASON) => `boss ${action} member u1 iPhone・Safari ${reason}`;
const state = (app: App) => [
  rows(app, "user", "email", "phoneNumber", "banned"),
  rows(app, "session", "userId"),
  logs(app),
  app.mails().length,
];

test("理由が無いときと、ほかの会員のメールアドレスのときは、欄に誤りを出し、何も変えない", async (t) => {
  const { app, tab } = await opened(t);
  const before = state(app);
  const errors = async (path: string, form: Record<string, string>) => {
    const page = screen(await tab.post(MEMBER + path, form));
    assert.equal(page.status, 400, path);
    return page.errors;
  };
  const blank = "理由を入力してください。";
  assert.deepEqual(await errors("/email", { email: NEW_EMAIL, reason: "" }), { reason: blank });
  assert.deepEqual(await errors("/phone/remove", { phoneReason: "　" }), { phoneReason: blank });
  for (const path of ["/suspend", "/resume"])
    assert.deepEqual(await errors(path, { suspendReason: "" }), { suspendReason: blank });
  for (const email of ["jiro@example.jp", "JIRO@example.jp"])
    assert.deepEqual(await errors("/email", { email, reason: REASON }), {
      email: "このメールアドレスは、ほかの会員が使っています。別のメールアドレスを入力してください。",
    });
  assert.deepEqual(state(app), before);
  const hints = names(
    (await tab.get(MEMBER)).text,
    /id="(\w+)-hint">[^<]*お名前・連絡先などの個人情報は書かないでください/g,
  );
  assert.deepEqual(hints, ["reason", "phoneReason", "suspendReason"]);
  assert.equal((await tab.get("/admin/members/none")).status, 404);
});

test("通知を送信待ちに入れられなければ、連絡先を直さず、記録もしない（知らせの届かない書き換えを残さない）", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await opened(t);
  const before = state(app);
  // 送信待ちへの書き込みだけを失敗させる（batch の途中でも効くよう、DB のトリガーで止める）
  app.db.exec(
    `CREATE TRIGGER "fail_outbox" BEFORE INSERT ON "mailOutbox" BEGIN SELECT RAISE(ABORT, '送信待ちの保存の障害'); END`,
  );
  for (const path of ["/email", "/phone/remove"])
    assert.equal(
      (await tab.post(MEMBER + path, { email: NEW_EMAIL, reason: REASON, phoneReason: REASON })).status,
      500,
    );
  assert.deepEqual(state(app), before);
});

test("メールアドレスを書き換えると、会員の端末はすべてログアウトし、前と新しいアドレスに知らせる。会員は新しいアドレスでログインできる", async (t) => {
  const { app, devices, operate } = await opened(t);
  assert.deepEqual(await operate("/email", { email: "TARO.NEW@example.jp", reason: REASON }), [
    "info: メールアドレスを書き換え、ログイン中の端末をすべてログアウトしました。前と新しいアドレスに知らせました。",
    `${NEW_EMAIL} 【テスト会員】運営がメールアドレスを変更しました`,
    `${TARO} 【テスト会員】運営がメールアドレスを変更しました`,
  ]);
  for (const device of devices) assert.equal((await device.get("/mypage")).location, "/login");
  assert.equal((await signIn(app, devices[0], NEW_EMAIL)).location, "/mypage");
  assert.deepEqual(logs(app), [logOf("member.change_email")]);
});

test("書き換える前のアドレスが、確かめていないものなら、そこには知らせない。そのアドレスでは、この会員としてログインできない", async (t) => {
  const { app, devices, operate } = await opened(t);
  app.db.exec(`UPDATE "user" SET "emailVerified" = 0 WHERE "id" = 'u1'`);
  const [, ...mails] = await operate("/email", { email: NEW_EMAIL, reason: REASON });
  assert.deepEqual(mails, [`${NEW_EMAIL} 【テスト会員】運営がメールアドレスを変更しました`]);
  assert.equal((await signIn(app, devices[0], TARO)).location, "/signup");
  assert.equal((await signIn(app, devices[1], NEW_EMAIL)).location, "/mypage");
});

test("電話番号を外すと、会員に知らせる。会員はマイページをそのまま使え、同じ番号を登録し直せる", async (t) => {
  const { app, devices, operate } = await opened(t);
  assert.deepEqual(await operate("/phone/remove", { phoneReason: REASON }), [
    "info: 電話番号を外し、確認済みのアドレスに知らせました。",
    `${TARO} 【テスト会員】運営が電話番号の登録を外しました`,
  ]);
  assert.deepEqual(await operate("/phone/remove", { phoneReason: REASON }), [FAILED], "2 回目は何もしない");
  assert.match((await devices[0].get("/mypage")).text, /<dt>電話番号<\/dt><dd>未登録<\/dd>/);
  assert.equal((await saveCustomer(devices[0], {})).location, "/mypage?done=customer#customer");
  assert.deepEqual(rows(app, "user", "phoneNumber")[0], ["09011112222"]);
  assert.deepEqual(logs(app), [logOf("member.remove_phone")]);
});

test("利用を停止すると、会員の端末はすべてログアウトし、会員に知らせる。電話番号はその人のもののまま、再開すると元に戻る", async (t) => {
  const { app, tab, devices, operate } = await opened(t);
  const me = async () => {
    const { status, text } = await devices[0].get("/api/me");
    return [status, text];
  };
  const before = await me();
  assert.equal(before[0], 200);
  assert.deepEqual(await operate("/suspend", { suspendReason: REASON }), [
    "info: 利用を停止し、ログイン中の端末をすべてログアウトしました。確認済みのアドレスに知らせました。",
    `${TARO} 【テスト会員】会員情報の利用を停止しました`,
  ]);
  for (const device of devices) assert.equal((await device.get("/api/me")).status, 401);
  const page = screen(await tab.get(MEMBER));
  assert.equal(page.heading, "たろう利用停止中");
  assert.ok(page.actions.includes(`${MEMBER}/resume 利用を再開する`));
  assert.ok(!page.actions.some((action) => action.startsWith(`${MEMBER}/suspend `)), "停止のフォームは出さない");
  assert.deepEqual(await operate("/suspend", { suspendReason: REASON }), [FAILED], "2 回目は何もしない");

  const other = app.browser();
  assert.equal((await signIn(app, other, "jiro@example.jp")).location, "/mypage");
  const taken = screen(await saveCustomer(other, { phone: "09011112222" }));
  assert.match(taken.errors["phone"] ?? "", /ほかの会員情報で登録されています/);

  assert.deepEqual(await operate("/resume", { suspendReason: "確認済み 5678" }), [
    "info: 利用を再開し、確認済みのアドレスに知らせました。",
    `${TARO} 【テスト会員】会員情報の利用を再開しました`,
  ]);
  assert.equal((await signIn(app, devices[0])).location, "/mypage");
  assert.deepEqual(await me(), before);
  assert.deepEqual(logs(app), [logOf("member.suspend"), logOf("member.resume", "確認済み 5678")]);
  // 理由は、操作の記録の画面に出る
  const shown = names((await tab.get("/admin/log?role=admin")).text, /<li>(.*?)<\/li>/gs).map(plain);
  assert.match(shown[0] ?? "", /^会員の利用を再開 .* 対象の ID: u1 理由: 確認済み 5678$/);
});

test("停止中の会員の画面には、停止した日と理由を出す。再開すると消え、停止し直すと、新しい日と理由になる", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app, tab, operate } = await opened(t);
  assert.deepEqual(await stopped(tab), [], "停止する前");
  await operate("/suspend", { suspendReason: REASON });
  assert.deepEqual(await stopped(tab), [
    ["停止した日", "2026年12月11日"],
    ["停止した理由", REASON],
  ]);
  await operate("/resume", { suspendReason: "確認済み 5678" });
  assert.deepEqual(await stopped(tab), [], "再開した後");
  assert.ok(!(await tab.get(MEMBER)).text.includes(REASON));

  // 日本時間の夜 12 時を過ぎて、停止し直す（本人の確認は 10 分で切れるので、入り直す）
  t.mock.timers.setTime(Date.parse("2026-12-11T15:00:00Z"));
  const later = await adminTab(app, "boss2", "boss2@example.jp");
  await later.post(`${MEMBER}/suspend`, { suspendReason: "問い合わせ 9999" });
  assert.deepEqual(await stopped(later), [
    ["停止した日", "2026年12月12日"],
    ["停止した理由", "問い合わせ 9999"],
  ]);
});

test("理由を残す前に停止した会員の画面は、理由が無くても開き、操作の記録で確かめるよう案内する", async (t) => {
  const { app, tab } = await opened(t);
  app.db.exec(`UPDATE "user" SET "banned" = 1 WHERE "id" = 'u1'`);
  assert.deepEqual(await stopped(tab), [
    ["停止した日と理由", "残っていません。下の「この会員の操作の記録」で確かめてください。"],
  ]);
  assert.equal(screen(await tab.get(MEMBER)).heading, "たろう利用停止中");
});

test("停止から 1 年たった会員は、会員の画面を開くと、探さなくても並び、その会員の画面にも、消すかどうかを決めるよう出る。連絡先は伏せる", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app, tab, operate } = await opened(t);
  await operate("/suspend", { suspendReason: REASON });
  const NOTE = "利用停止中の会員の情報は、自動では消えません。残すか消すかを、1 人ずつ決めてください。";
  /** 日本時間の at に、入り直して開いた、会員の画面と、会員 u1 の画面の「停止した日」 */
  const openedAt = async (at: string, id: string) => {
    t.mock.timers.setTime(Date.parse(at));
    const later = await adminTab(app, id, `${id}@example.jp`);
    const { text } = await later.get("/admin/members");
    const listed = /<h2>停止から 1 年たった会員<\/h2>(.*?)<\/section>/s.exec(text)?.[1] ?? null;
    return [listed && plain(listed), (await stopped(later))[0]?.[1]];
  };
  assert.doesNotMatch((await tab.get("/admin/members")).text, /1 年たった/);
  assert.deepEqual(await openedAt("2027-12-10T23:59:00+09:00", "boss2"), [null, "2026年12月11日"]);
  assert.deepEqual(await openedAt("2027-12-11T00:00:00+09:00", "boss3"), [
    `${NOTE} たろう 利用停止中 山田 太郎 ta**@example.jp 090****2222 ID: u1`,
    `2026年12月11日 停止から 1 年たちました。${NOTE}`,
  ]);
});
