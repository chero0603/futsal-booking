// 確認コードの再送の間隔（docs/rules.md「確認コードの再送」）が、まだ使っていないコードがある間だけ残ること。送信と照合が重なるときと、
// 1 つのアドレスに 2 種類のコード（ログインと、メールアドレスの変更）が届いているとき。間隔の長さと上限は test/login.test.ts、
// 送った時刻を調べる SQL は test/codes-db.test.ts。
// 終わりに、コードを使う 4 つの画面（会員・スタッフ・サービス管理者のログインと、メールアドレスの変更）で、届いたコードが障害で消えないことと、
// 3 回間違えたコードが通らないこと。再送の途中の障害は、会員登録と本人確認でも
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { writtenRows } from "./d1.ts";
import {
  addAdmin,
  addMember,
  addOther,
  addStaff,
  addTenant,
  ADMIN,
  answerAs,
  hasSameCode,
  hideCode,
  lastCode,
  OWNER,
  rows,
  screen,
  signedIn,
  signIn,
  signInWith,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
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
    for (const table of ["verification", "staffVerification", "adminVerification", "throttle"])
      app.db.exec(`DELETE FROM "${table}"`);
    app.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(TARO, "u1");
    at(0);
  };
  return { app, tab, at, reset };
}

/** スタッフとサービス管理者のログインのコード */
const loginOf = (who: "staff" | "admin") => ({
  send: (tab: Tab, email: string) => tab.post(`/${who}/login`, { email }),
  resend: (tab: Tab) => tab.post(`/${who}/login/resend`),
  use: (tab: Tab, otp: string) => tab.post(`/${who}/login/verify`, { otp }),
});
/** ログインのコードと、メールアドレスの変更のコード（会員 u1）。send は email に送り、resend は送り直し、use は code を入れて、進んだ先を返す */
const KINDS = {
  login: {
    send: (tab: Tab, email: string) => tab.post("/login/email", { email }),
    resend: (tab: Tab) => tab.post("/login/email/resend"),
    use: (tab: Tab, otp: string) => tab.post("/login/email/verify", { otp }),
  },
  change: {
    send: (tab: Tab, email: string) => tab.post("/email/change", { member: "u1", email }),
    resend: (tab: Tab) => tab.post("/email/change/resend", { member: "u1" }),
    use: (tab: Tab, otp: string) => tab.post("/email/change/verify", { member: "u1", otp }),
  },
  staff: loginOf("staff"),
  admin: loginOf("admin"),
} as const;
type Kind = keyof typeof KINDS;

/**
 * email にコードを送ったすぐ後に、同じアドレスを入れただけの人。間隔の途中なので、コードは送られない。返す関数は、その人の画面に出る、
 * 再送できるまでの秒数
 */
async function watcher(app: App, email: string) {
  const tab = app.browser();
  const sent = app.mails().length;
  assert.equal((await tab.post("/login/email", { email })).location, "/login/email/code?sent=recent");
  assert.equal(app.mails().length, sent);
  return async () => screen(await tab.get("/login/email/code")).wait;
}
/** 割り込めたかと、使っていないコードの数と、画面に出る秒数 */
type Overlap = { isIn: boolean; left: number; wait: number | undefined };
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
    /** 送信か照合の、place 番めの問い合わせの直前に、もう片方を終わりまで動かす */
    const overlap = async (email: string, sendsFirst: boolean, place: number): Promise<Overlap> => {
      reset();
      // メールアドレスの変更は、ログイン中の会員だけができる
      const [mine, other] = kind === "change" ? [tab, tab] : [app.browser(), app.browser()];
      await send(mine, email);
      const otp = lastCode(app);
      const sent = app.mails().length;
      const wait = await watcher(app, email);
      at(30);
      const both = [() => send(other, email), () => use(mine, otp)];
      const [first, second] = sendsFirst ? both : both.toReversed();
      let count = 0;
      app.hook.before = async () => {
        if (count++ === place) await second?.();
      };
      await first?.();
      // 応答の後に続く処理（新しい端末のお知らせ）に割り込むこともある。割り込んだほうが終わるのを待つ
      await app.settle();
      app.hook.before = () => {};
      if (hasSameCode(app, sent, otp)) return overlap(email, sendsFirst, place);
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
        assert.ok(place > 1, `${email} ${place}: 途中に割り込んでいない`);
        assert.ok(seen.has(1), `${email}: 新しいコードが残っていない`);
      }
  });

for (const kind of ["login", "change"] as const)
  test(`再送: 間違えすぎて使えなくなったコードの照合が、どこで重なっても、送り直したと出たら、新しいコードが届いていて、使える（${kind}）`, async (t) => {
    const { app, tab, at, reset } = await people(t);
    const { send, use } = KINDS[kind];
    let isHit = true;
    let place = 0;
    for (; isHit; place++) {
      reset();
      const mine = kind === "change" ? tab : app.browser();
      await send(mine, NEW);
      for (let i = 0; i < 3; i++) assert.equal((await use(mine, wrongCode(app))).status, 400);
      at(31);
      const sent = app.mails().length;
      let count = 0;
      app.hook.before = async () => {
        if (count++ === place) await use(mine, wrongCode(app));
      };
      const res = await KINDS[kind].resend(mine);
      app.hook.before = () => {};
      isHit = count > place;
      assert.deepEqual(screen(res).notices, ["info: コードを再送しました。"], String(place));
      assert.equal(app.mails().length, sent + 1, `${place}: 届いていない`);
      assert.equal((await use(mine, lastCode(app))).status, 302, String(place));
    }
    assert.ok(place > 3, String(place));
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

test("メールアドレスの変更: ほかの会員のアドレスを入れても、間違え続けたとき・期限が切れたとき・再送したときの画面と、D1 への問い合わせは、会員のいないアドレスと同じ", async (t) => {
  const { app, tab, at, reset } = await people(t);
  const seen = async (email: string, arrange: () => unknown, steps: ("wrong" | "resend" | "open")[]) => {
    reset();
    const queries: { sql: string; start: number }[] = [];
    app.hook.before = (sql, batch) => {
      queries.push({ sql: batch?.join(";") ?? sql, start: writtenRows(app.db) });
    };
    const pages = [await KINDS.change.send(tab, email)];
    arrange();
    for (const step of steps)
      pages.push(
        step === "open"
          ? await tab.get("/email/change/code")
          : step === "resend"
            ? await KINDS.change.resend(tab)
            : await KINDS.change.use(tab, wrongCode(app)),
      );
    app.hook.before = () => {};
    const end = writtenRows(app.db);
    return {
      pages: pages.map((res) => ({
        ...screen(res),
        location: res.location,
        headers: [...res.headers.keys()],
        text: hideCode(res.text).replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
        values: { ...screen(res).values, otp: "" },
      })),
      queries: queries.map(({ sql, start }, i) => ({ sql, written: (queries[i + 1]?.start ?? end) - start })),
    };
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

/** コードを送るアドレスと、コードが使えたときに進む先 */
const OWN = {
  login: [TARO, "/mypage"],
  change: [NEW, "/mypage?done=email"],
  staff: [OWNER, "/staff"],
  admin: [ADMIN, "/admin/passkey"],
} as const;

/** kind のコードが使える人に、T0 にコードを送る（start）ところ。変更は、ログイン中の会員だけができる */
async function owner(t: TestContext, kind: Kind) {
  t.mock.method(console, "error", () => {});
  const { app, tab: member, at, reset } = await people(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  addAdmin(app);
  const { send, resend, use } = KINDS[kind];
  const [email, done] = OWN[kind];
  const start = async () => {
    reset();
    const tab = kind === "change" ? member : app.browser();
    await send(tab, email);
    await app.settle();
    return {
      code: lastCode(app),
      wrong: wrongCode(app),
      resend: () => resend(tab),
      use: (otp: string) => use(tab, otp),
      /** コードが使えるか（使ってみる） */
      works: async (otp: string) => (await use(tab, otp)).location === done,
    };
  };
  return { app, at, start };
}

for (const kind of ["login", "change", "staff", "admin"] as const) {
  for (const isRight of [false, true])
    test(`前の${isRight ? "正しい" : "違う"}コードを確かめる途中の、どこで再送が重なって、その後のどこから D1 が失敗しても、届いた新しいコードが使える（${kind}）`, async (t) => {
      const { app, at, start } = await owner(t, kind);
      let overlapped = 0;
      for (let resentAt = 0, isResent = true; isResent; resentAt++)
        for (let failFrom = resentAt, isHit = true; isHit; failFrom++) {
          const { code, wrong, resend, works } = await start();
          const sent = app.mails().length;
          at(31);
          let count = 0;
          let isResending = false;
          app.hook.before = async () => {
            if (isResending) return;
            const place = count++;
            if (place === resentAt) {
              isResending = true;
              await resend();
              isResending = false;
            }
            if (place > failFrom) throw new Error("D1 の失敗");
          };
          const otp = isRight ? code : wrong;
          const isDone = await works(otp);
          app.hook.before = () => {};
          await app.settle();
          if (hasSameCode(app, sent, otp)) {
            failFrom--;
            continue;
          }
          isResent = count > resentAt;
          isHit = count > failFrom + 1;
          // 前のコードで済んだ（変更は、済んだ後の応答だけが失敗することもある）か、済んだ後なので送り直していない
          if (isDone || rows(app, "user", "email").flat().includes(NEW) || app.mails().length === sent) continue;
          overlapped++;
          assert.ok(await works(lastCode(app)), `${resentAt} 番めで再送し、${failFrom} 番めの後から失敗`);
        }
      assert.ok(overlapped > 5, String(overlapped));
    });

  test(`違うコードを 1 回入れた途中の、どこで D1 が失敗しても、届いているコードが使える（${kind}）`, async (t) => {
    const { app, start } = await owner(t, kind);
    for (const isLasting of [false, true]) {
      let place = 0;
      for (let isHit = true; isHit; place++) {
        const { code, wrong, use, works } = await start();
        let count = 0;
        app.hook.before = () => {
          const now = count++;
          if (isLasting ? now >= place : now === place) throw new Error("D1 の失敗");
        };
        await use(wrong);
        app.hook.before = () => {};
        isHit = count > place;
        assert.ok(await works(code), `${place} 番め${isLasting ? "から" : "だけ"}失敗`);
      }
      assert.ok(place > 2, String(place));
    }
  });

  test(`3 回間違えたコードは、続けて送っても、同時に送っても、正しくても通らない。2 回までなら、1 回だけ使える（${kind}）`, async (t) => {
    const { start } = await owner(t, kind);
    for (const wrongs of [0, 1, 2, 3, 4, 10])
      for (const isTogether of [false, true]) {
        const { code, wrong, use, works } = await start();
        const name = `${wrongs} 回${isTogether ? "同時に" : "続けて"}`;
        if (isTogether) await Promise.all(Array.from({ length: wrongs }, () => use(wrong)));
        else for (let i = 0; i < wrongs; i++) assert.equal((await use(wrong)).status, 400, name);
        const passed = await Promise.all([1, 2, 3].map(() => works(code)));
        assert.equal(passed.filter(Boolean).length, wrongs < 3 ? 1 : 0, name);
      }
  });
}

/** 会員登録（LINE）と本人確認で、コードが届いて、もう一度送れるようになった（at 秒たった）ところ。使い終わると会員やログインが替わるので、毎回はじめから行う */
const FROM_START = {
  signup: async (tab: Tab, at: (sec: number) => void) => {
    await signInWith(tab, "line");
    assert.equal((await tab.post("/signup", { username: "はなこ", email: NEW })).location, "/signup/verify");
    at(31);
    return {
      resend: () => tab.post("/signup/resend"),
      use: (otp: string) => tab.post("/signup/verify", { otp }),
      done: "/mypage/area?done=registered",
    };
  },
  reauth: async (tab: Tab, at: (sec: number) => void, app: App) => {
    await signIn(app, tab);
    at(11 * 60);
    assert.match((await tab.get("/email/change")).location ?? "", /^\/reauth/);
    assert.deepEqual(screen(await tab.post("/reauth/email")).notices, ["info: コードを送りました。"]);
    // ログインのコードも、同じ宛先への 1 回と数える（2 回めの後の間隔は 60 秒）
    at(11 * 60 + 61);
    return {
      resend: () => tab.post("/reauth/email"),
      use: (otp: string) => tab.post("/reauth/email/verify", { otp }),
      done: "/reauth/done",
    };
  },
} as const;

/** kind のコードが届いて、もう一度送れるようになったところ（返す関数を呼ぶたびに、はじめから行う） */
async function resendable(t: TestContext, kind: Kind | keyof typeof FROM_START) {
  if (kind !== "signup" && kind !== "reauth") {
    const { app, at, start } = await owner(t, kind);
    return async () => {
      const code = await start();
      at(31);
      return { app, ...code };
    };
  }
  t.mock.method(console, "error", () => {});
  // 登録を終えるときは、途中の情報の期限を、D1 の時計（実際の時刻）でも確かめる
  const base = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: base });
  answerAs(t, { sub: "U-1", name: "はなこ" });
  return async () => {
    const at = (sec: number) => t.mock.timers.setTime(base + sec * SEC);
    at(0);
    const app = startApp(t);
    addMember(app);
    const { resend, use, done } = await FROM_START[kind](app.browser(), at, app);
    return { app, code: lastCode(app), resend, works: async (otp: string) => (await use(otp)).location === done };
  };
}

for (const kind of ["login", "signup", "reauth", "change", "staff", "admin"] as const)
  test(`再送の途中の、どこで D1 が失敗しても、届いているコードか、送り直したコードが使える（${kind}）`, async (t) => {
    const start = await resendable(t, kind);
    /** どちらのコードも使えなくなる位置 */
    const lost: string[] = [];
    for (const isLasting of [false, true]) {
      let place = 0;
      const works = { 前: 0, 新: 0 };
      for (let isHit = true; isHit; place++) {
        const { app, code, resend, works: isUsable } = await start();
        const sent = app.mails().length;
        let count = 0;
        app.hook.before = () => {
          const now = count++;
          if (isLasting ? now >= place : now === place) throw new Error("D1 の失敗");
        };
        await resend();
        app.hook.before = () => {};
        isHit = count > place;
        const isSent = app.mails().length > sent;
        works[isSent ? "新" : "前"]++;
        if (!(await isUsable(isSent ? lastCode(app) : code)))
          lost.push(`${place} 番め${isLasting ? "から" : "だけ"}失敗`);
      }
      assert.ok(works.前 > 0 && works.新 > 0, JSON.stringify(works));
    }
    assert.deepEqual(lost, []);
  });
