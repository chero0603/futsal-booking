// 確認コードの再送の間隔（docs/rules.md「確認コードの再送」）が、まだ使っていないコードがある間だけ残ること。送信と照合が重なるときと、
// 1 つのアドレスに 2 種類のコード（ログインと、メールアドレスの変更）が届いているとき。間隔の長さと上限は test/login.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { codeStore } from "../src/infra/db/codes.ts";
import { throttleStore } from "../src/infra/db/throttle.ts";
import type { App } from "./app.ts";
import { memoryD1, rowsOf } from "./d1.ts";
import { addOther, answerAs, lastCode, rows, screen, signedIn, signInWith, type Tab, TARO } from "./flows.ts";
import { T0 } from "./helpers.ts";

const NEW = "new@example.jp";
const JIRO = "jiro@example.jp";
const SEC = 1000;

/** 会員 u1（TARO）がログインしていて、ほかの会員 JIRO がいるところ。reset は、コードと回数の記録を消して、時計を戻す */
async function people(t: TestContext, over: Parameters<typeof addOther>[1] = {}) {
  const { app, tab } = await signedIn(t);
  addOther(app, over);
  const at = (sec: number) => t.mock.timers.setTime(T0 + sec * SEC);
  const reset = () => {
    app.hook.before = () => {};
    for (const table of ["verification", "throttle"]) app.db.exec(`DELETE FROM "${table}"`);
    app.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(TARO, "u1");
    at(0);
  };
  return { app, tab, at, reset };
}

/** ログインのコードと、メールアドレスの変更のコード。send は email に送り、use は code を入れて、進んだ先を返す */
const KINDS = {
  login: {
    send: (tab: Tab, email: string) => tab.post("/login/email", { email }),
    use: (tab: Tab, otp: string) => tab.post("/login/email/verify", { otp }),
  },
  change: {
    send: (tab: Tab, email: string) => tab.post("/email/change", { email }),
    use: (tab: Tab, otp: string) => tab.post("/email/change/verify", { otp }),
  },
} as const;
type Kind = keyof typeof KINDS;

/**
 * email にコードを送ったすぐ後に、同じアドレスを入れただけの人。間隔の途中なので、コードは送られない。返す関数は、その人の画面に出る、
 * 再送できるまでの秒数
 */
async function watcher(app: App, email: string) {
  const tab = app.browser();
  const sent = app.mails().length;
  assert.equal((await tab.post("/login/email", { email })).location, "/login/email/code");
  assert.equal(app.mails().length, sent);
  return async () => screen(await tab.get("/login/email/code")).wait;
}
/** まだ使っていない、email へのコードの数 */
const unused = (app: App, email: string) =>
  rows(app, "verification", "identifier").filter(([name]) => new RegExp(`-otp-(.+:)?${email}$`).test(String(name)))
    .length;

for (const [kind, emails] of [
  ["login", [TARO, JIRO, NEW]],
  ["change", [NEW]],
] as const)
  test(`再送の間隔: 新しいコードの送信と、前のコードの照合が、どこで重なっても、使っていないコードがある間だけ残る（${kind}）`, async (t) => {
    const { app, tab, at, reset } = await people(t, { banned: 1 });
    const { send, use } = KINDS[kind];
    /** 送信か照合の、place 番めの問い合わせの直前に、もう片方を終わりまで動かす。割り込めたかと、使っていないコードの数と、秒数を返す */
    const overlap = async (email: string, sendsFirst: boolean, place: number) => {
      reset();
      // メールアドレスの変更は、ログイン中の会員だけができる
      const [mine, other] = kind === "change" ? [tab, tab] : [app.browser(), app.browser()];
      await send(mine, email);
      const otp = lastCode(app);
      const wait = await watcher(app, email);
      at(30);
      const both = [() => send(other, email), () => use(mine, otp)];
      const [first, second] = sendsFirst ? both : both.toReversed();
      let count = 0;
      app.hook.before = async () => {
        if (count++ === place) await second?.();
      };
      await first?.();
      app.hook.before = () => {};
      return { isIn: count > place, left: unused(app, email), wait: await wait() };
    };
    for (const email of emails)
      for (const sendsFirst of [true, false]) {
        let place = 0;
        const seen = new Set<number>();
        for (let r = await overlap(email, sendsFirst, 0); r.isIn; r = await overlap(email, sendsFirst, ++place)) {
          // 変更が先に済み、今と同じアドレスになると、コードは送れない（送れなかったときも、間隔は空ける）
          if (r.left || kind === "login") assert.equal(r.wait, r.left ? 60 : 0, `${email} ${sendsFirst} ${place}`);
          seen.add(r.left);
        }
        assert.ok(place > 5, `${email} ${place}: 途中に割り込んでいない`);
        assert.ok(seen.has(1), `${email}: 新しいコードが残っていない`);
      }
  });

for (const sent of [
  ["change", "login"],
  ["login", "change"],
] as const)
  for (const used of [sent, sent.toReversed()])
    test(`再送の間隔: 同じアドレスの 2 種類のコードは、使っていないほうを送った時刻から数え、どちらも使えば待たない（送る順 ${sent.join("・")}、使う順 ${used.join("・")}）`, async (t) => {
      const { app, tab, at } = await people(t);
      const tabs = { change: tab, login: app.browser() };
      const codes = new Map<Kind, { otp: string; at: number }>();
      let wait = async () => 0;
      for (const [i, kind] of sent.entries()) {
        at(30 * i);
        assert.equal((await KINDS[kind].send(tabs[kind], NEW)).status, 302);
        codes.set(kind, { otp: lastCode(app), at: 30 * i });
        wait = await watcher(app, NEW);
      }
      at(31);
      assert.equal(await wait(), 59);
      for (const kind of used) {
        assert.equal((await KINDS[kind].use(tabs[kind], codes.get(kind)?.otp ?? "")).status, 302);
        codes.delete(kind);
        const [left] = codes.values();
        assert.equal(await wait(), left ? 60 - (31 - left.at) : 0, kind);
      }
    });

test("再送の間隔: ほかの会員が、そのアドレスへの変更のコードを使わずに残していても、見える秒数は、会員・利用を停止した会員・会員のいないアドレスで同じ", async (t) => {
  const { app, tab, at, reset } = await people(t);
  const seen = async (email: string, banned: number) => {
    reset();
    app.db.prepare('UPDATE "user" SET "banned" = ? WHERE "id" = ?').run(banned, "u2");
    await KINDS.change.send(tab, email);
    const wait = await watcher(app, email);
    const waits = [await wait()];
    at(30);
    const own = app.browser();
    await KINDS.login.send(own, email);
    waits.push(await wait());
    at(31);
    assert.equal((await KINDS.login.use(own, lastCode(app))).status, 302);
    waits.push(await wait(), screen(await tab.get("/email/change/code")).wait);
    return waits;
  };
  assert.deepEqual(await seen("nobody@example.jp", 0), [30, 60, 29, 29]);
  assert.deepEqual(await seen(JIRO, 0), [30, 60, 29, 29], "会員");
  assert.deepEqual(await seen(JIRO, 1), [30, 60, 29, 29], "利用を停止した会員");
});

test("再送の間隔: ほかの人が、LINE での会員登録でそのアドレスを入れていても、持ち主がコードを使い終わった後に見える秒数は、会員・利用を停止した会員・会員のいないアドレスで同じ", async (t) => {
  const { app, at, reset } = await people(t);
  answerAs(t, { sub: "U-1", name: "はなこ" });
  const seen = async (email: string, banned: number, ownerFirst: boolean) => {
    reset();
    app.db.prepare('UPDATE "user" SET "banned" = ? WHERE "id" = ?').run(banned, "u2");
    const [own, other] = [app.browser(), app.browser()];
    await signInWith(other, "line");
    assert.ok(other.cookies.has("signup"));
    const signUp = () => other.post("/signup", { username: "はなこ", email });
    const steps = [() => KINDS.login.send(own, email), signUp];
    if (!ownerFirst) steps.reverse();
    await steps[0]?.();
    at(30);
    await steps[1]?.();
    const wait = async () => screen(await other.get("/signup/verify")).wait;
    const waits = [await wait()];
    at(31);
    // 会員なら自分で送ったコード、会員がいなければ、後から届いたほうのコードが使える
    const otp = app.mails().findLast(({ to, subject }) => to === email && /コード/.test(subject))?.subject;
    assert.equal((await KINDS.login.use(own, /コード (\d{6})/.exec(otp ?? "")?.[1] ?? "")).status, 302);
    waits.push(await wait());
    return waits;
  };
  for (const ownerFirst of [true, false]) {
    assert.deepEqual(await seen("nobody@example.jp", 0, ownerFirst), [60, 0]);
    assert.deepEqual(await seen(JIRO, 0, ownerFirst), [60, 0], `会員 ${ownerFirst}`);
    assert.deepEqual(await seen(JIRO, 1, ownerFirst), [60, 0], `利用を停止した会員 ${ownerFirst}`);
  }
});

test("メールアドレスの変更: ほかの会員のアドレスを入れても、間違え続けたとき・期限が切れたとき・再送したときの画面は、会員のいないアドレスと同じ", async (t) => {
  const { app, tab, at, reset } = await people(t);
  const seen = async (email: string, arrange: () => unknown, steps: ("wrong" | "resend" | "open")[]) => {
    reset();
    const pages = [await KINDS.change.send(tab, email)];
    arrange();
    for (const step of steps)
      pages.push(
        step === "open"
          ? await tab.get("/email/change/code")
          : step === "resend"
            ? await tab.post("/email/change/resend")
            : await KINDS.change.use(tab, "000000"),
      );
    return pages.map((res) => ({
      ...screen(res),
      location: res.location,
      headers: [...res.headers.keys()],
      text: res.text.replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
    }));
  };
  for (const [name, arrange, steps] of [
    ["間違える", () => {}, ["open", ...Array<"wrong">(5).fill("wrong"), "resend", "open"]],
    ["期限が切れる", () => at(5 * 60 + 1), ["wrong", "wrong", "resend", "wrong", "open"]],
    ["再送する", () => at(31), ["wrong", "resend", ...Array<"wrong">(5).fill("wrong"), "open"]],
  ] as const) {
    const free = await seen("nobody@example.jp", arrange, [...steps]);
    assert.deepEqual(await seen(JIRO, arrange, [...steps]), free, name);
  }
  assert.deepEqual(
    app.mails().filter(({ to }) => to === JIRO),
    [],
    "ほかの会員には、何も届かない",
  );
});

const LIMIT = { windowSec: 3600, max: 5, minGapSec: [30, 60, 120] };
/** email に、T0 に 1 回送った記録と、codes（識別子と、送った時刻（T0 からのミリ秒））のある DB */
async function sentCodes(email: string, codes: [string, number][]) {
  const d1 = memoryD1();
  const throttle = throttleStore(d1.binding);
  await throttle.take([{ key: "k", limit: LIMIT }], T0);
  const add = d1.db.prepare(
    `INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, 'v', ?, ?, ?)`,
  );
  for (const [name, ms] of codes) {
    const iso = (at: number) => new Date(at).toISOString();
    add.run(name, name, iso(T0 + ms + 5 * 60 * SEC), iso(T0 + ms), iso(T0 + ms));
  }
  return {
    ...d1,
    codes: codeStore(d1.binding),
    /** T0 に送ったコードを使い終わった後の、最後に送った時刻（T0 からのミリ秒） */
    afterUse: async () => {
      await throttle.endGap("k", LIMIT, T0, email);
      return Number(rowsOf(d1, "throttle", "lastAt")[0]?.[0]) - T0;
    },
  };
}

test("使っていないコードを送った時刻は、ミリ秒まで合う。ほかのアドレスのコードと、会員のアドレスにだけ作る、お知らせのコードは数えない", async () => {
  const ended = -120 * SEC;
  const cases: [string, [string, number][], number][] = [
    ["無い", [], ended],
    ["ログイン", [[`sign-in-otp-${NEW}`, -30_001]], -30_001],
    ["変更", [[`change-email-otp-aB3:${NEW}`, -31_999]], -31_999],
    [
      "いちばん後",
      [
        [`change-email-otp-u1:${NEW}`, -60_000],
        [`change-email-otp-u2:${NEW}`, -30_457],
        [`sign-in-otp-${NEW}`, -90_000],
      ],
      -30_457,
    ],
    ["お知らせ", [[`email-verification-otp-${NEW}`, -30_000]], ended],
    [
      "ほかのアドレス",
      [
        [`sign-in-otp-x${NEW}`, -30_000],
        [`change-email-otp-u1:x${NEW}`, -30_000],
        [`change-email-otp-u1:${NEW}x`, -30_000],
      ],
      ended,
    ],
    ["期限の切れた古いコード", [[`sign-in-otp-${NEW}`, -3 * 24 * 60 * 60 * SEC]], ended],
  ];
  for (const [name, codes, expected] of cases)
    assert.equal(await (await sentCodes(NEW, codes)).afterUse(), expected, name);
  // どのミリ秒でも、丸めでずれない
  for (let ms = 0; ms < 1000; ms += 7)
    assert.equal(
      await (await sentCodes(NEW, [[`sign-in-otp-${NEW}`, ms - 60_000]])).afterUse(),
      ms - 60_000,
      String(ms),
    );
});

test("使ったコードを送った時刻: 変更のコードは、頼んだ会員のものだけ。ログインのコードは、その後に、お知らせのために作ったコードがあれば、その時刻", async () => {
  const { codes } = await sentCodes(NEW, [
    [`sign-in-otp-${NEW}`, 1],
    [`change-email-otp-aB3:${NEW}`, 2],
    [`sign-in-otp-${TARO}`, 3],
    [`email-verification-otp-${TARO}`, 4],
  ]);
  assert.equal(await codes.sentAt({ email: NEW }), T0 + 1);
  assert.equal(await codes.sentAt({ email: NEW, changedBy: "aB3" }), T0 + 2);
  assert.equal(await codes.sentAt({ email: NEW, changedBy: "ab3" }), null);
  assert.equal(await codes.sentAt({ email: TARO }), T0 + 4);
  assert.equal(await codes.sentAt({ email: JIRO }), null);
});

test("使っていないコードは、索引で引く（ほかのアドレスのコードと、登録の途中の情報を読まない）", async () => {
  const { hook, db, codes, afterUse } = await sentCodes(NEW, []);
  const plan: string[] = [];
  hook.before = (sql) => {
    for (const row of db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()) plan.push(String(row["detail"]));
  };
  await codes.sentAt({ email: NEW });
  await afterUse();
  const read = plan.filter((step) => /^(SCAN|SEARCH) verification\b/.test(step));
  assert.ok(read.length >= 3);
  for (const step of read) assert.match(step, /^SEARCH .*verification_identifier_idx/);
});
