// 新規登録（LINE・Google）で入れたメールアドレスが会員のものかどうかが、コードの画面から分からないこと（docs/rules.md「会員登録の流れ」）。会員のいる
// アドレスといないアドレスで、同じ操作の応答と、D1 への問い合わせ（書いた行の数も）をまるごと比べる。ログインの画面でも同じアドレスを入れたとき（行き来しても）・
// コードの確かめが重なったとき・途中で障害が起きたとき。重ならないときの文と、持ち主に届くお知らせは test/signup-screens.test.ts
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { maskEmail } from "../src/domain/email.ts";
import { type App, startApp } from "./app.ts";
import { writtenRows } from "./d1.ts";
import { addMember, answerAs, CODE_REFUSED, hideMarks, lastCode, MINUTE, rows, signInWith, TARO } from "./flows.ts";
import { T0 } from "./helpers.ts";

const GUEST = "new@example.jp";

/**
 * 同じ要求 run を 2 つ重ねる。1 つめの first 番めの問い合わせの前で 2 つめを始め、2 つめを next 番めの前まで進めて待たせ、1 つめが終わってから
 * 続ける。どちらの位置にも、問い合わせがあったかを返す
 */
async function twice(app: App, first: number, next: number, run: () => Promise<unknown>) {
  const each = new AsyncLocalStorage<() => unknown>();
  const hits = { first: false, next: false };
  const reached = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let second: Promise<unknown> = Promise.resolve();
  const stopAt = (at: number, stop: () => unknown) => {
    let count = 0;
    return () => (count++ === at ? stop() : undefined);
  };
  app.hook.before = async () => {
    await each.getStore()?.();
  };
  const wait = () => {
    hits.next = true;
    reached.resolve();
    return finished.promise;
  };
  const start = () => {
    hits.first = true;
    second = each.run(stopAt(next, wait), run).finally(() => reached.resolve());
    return reached.promise;
  };
  await each.run(stopAt(first, start), run);
  finished.resolve();
  await second;
  app.hook.before = () => {};
  return hits;
}

/** run の at 番めの問い合わせから後を、すべて失敗させる。そこまで問い合わせがあったかを返す */
async function failFrom(app: App, at: number, run: () => Promise<unknown>) {
  let count = 0;
  app.hook.before = () => {
    if (count++ >= at) throw new Error("D1 の失敗");
  };
  await run();
  app.hook.before = () => {};
  return count > at;
}

/** 違うコード。アドレスを入れた人に届いたかもしれないコードとは、重ならないようにする */
const wrongFor = (app: App) => (app.mails().some(({ subject }) => subject.includes("000000")) ? "111111" : "000000");

/**
 * LINE で会員登録を始めた人。登録の画面と、ログインの画面に、email を入れる。見えた応答（アドレスと、入れた違うコードは伏せる）と、届いた
 * メールの数、問い合わせと、それぞれで書いた行の数を残す
 */
async function visitor(t: TestContext, app: App, email: string) {
  const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
  const tab = app.browser();
  await signInWith(tab, "line");
  answer.mock.restore();
  const before = app.mails().length;
  const seen: object[] = [];
  const miss = () => tab.post("/signup/verify", { otp: wrongFor(app) });
  const resend = () => tab.post("/signup/resend");
  /** 別のタブで、名前を直して送り直す */
  const edit = () => tab.post("/signup", { username: "はなこ2", email });
  /** 登録の画面で、アドレス to を入れる */
  const send = (to: string) => tab.post("/signup", { username: "はなこ", email: to });
  /** ログインの画面でアドレスを入れて、進んだ先 */
  let loginCode = "/login/email/code";
  const steps: Record<string, () => ReturnType<typeof tab.get>> = {
    enter: () => send(email),
    open: () => tab.get("/signup/verify"),
    resend,
    miss,
    cancel: () => tab.post("/signup/cancel"),
    "open:canceled": () => tab.get("/signup"),
    "login:enter": () => tab.post("/login/email", { email }),
    "login:open": () => tab.get(loginCode),
    "login:resend": () => tab.post("/login/email/resend"),
    "login:miss": () => tab.post("/login/email/verify", { otp: wrongFor(app) }),
  };
  /** names（空白で区切り、「*4」なら 4 回）の操作を、順に行う */
  const watch = async (names: string) => {
    for (const step of listed(names)) {
      const queries: { sql: string; start: number }[] = [];
      app.hook.before = (sql, batch) => {
        queries.push({ sql: batch?.join(";") ?? sql, start: writtenRows(app.db) });
      };
      const { status, location, headers, text } = await (steps[step] ?? assert.fail(step))();
      app.hook.before = () => {};
      const end = writtenRows(app.db);
      const isOver = location?.startsWith("/login?") ?? false;
      assert.equal(isOver, step.startsWith("cancel") || step.endsWith(":canceled"), "登録の途中でなくなっている");
      if (step === "login:enter" && location) loginCode = location;
      const shown = hideMarks(text).replaceAll(email, "＊").replaceAll(wrongFor(app), "違うコード");
      seen.push({
        step,
        status,
        location,
        headers: [...headers.keys()],
        text: shown.replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
        mails: app.mails().length - before,
        queries: queries.map(({ sql, start }, i) => ({ sql, written: (queries[i + 1]?.start ?? end) - start })),
      });
    }
  };
  return { seen, watch, miss, resend, edit, send };
}
/** 空白で区切った操作の名前。「miss*4」は、4 つ並べる */
const listed = (names: string) =>
  names.split(" ").flatMap((name) => {
    const [step = "", times = "1"] = name.split("*");
    return Array<string>(Number(times)).fill(step);
  });

/** 本人がログインの画面で頼んだコードを、使わずに残しているか。recent は、その送ったすぐ後なので、会員登録では何も送られない */
type Login = "unused" | "recent";

/** 登録の画面で email を入れて、disturb の中で違うコードを入れ、使えなくなるまで間違えて、送り直す。見えたものを返す */
async function journey(
  t: TestContext,
  app: App,
  email: string,
  login: Login,
  disturb: (miss: () => Promise<unknown>, edit: () => Promise<unknown>) => Promise<unknown>,
) {
  for (const table of ["verification", "throttle"]) app.db.exec(`DELETE FROM "${table}"`);
  t.mock.timers.setTime(T0);
  await app.browser().post("/login/email", { email });
  if (login === "unused") t.mock.timers.setTime(T0 + MINUTE);
  const { seen, watch, miss, edit } = await visitor(t, app, email);
  await watch("enter");
  await disturb(miss, edit);
  await watch("open miss*4");
  // 使えなくなった後。間隔の途中と、明けた後
  await watch("open miss resend enter open");
  t.mock.timers.setTime(T0 + 3 * MINUTE + 1);
  await watch("enter open");
  // 期限が切れた後
  t.mock.timers.setTime(T0 + 9 * MINUTE);
  await watch("open resend miss");
  return seen;
}

/**
 * 会員のいないアドレスと、いるアドレスで、起こりうる見え方が同じこと。disturb は、place 番めの問い合わせを乱し、そこに問い合わせがあったかを
 * 返す。コードの残り方が違うと、問い合わせの数も違うので、位置ごとではなく、どこかで起こりうるものを集めて比べる
 */
async function same(
  t: TestContext,
  login: Login,
  disturb: (app: App, place: number, miss: () => Promise<unknown>, edit: () => Promise<unknown>) => Promise<boolean>,
) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const possible = async (email: string) => {
    const views = new Map<string, object[]>();
    let place = 0;
    for (let isHit = true; isHit; place++) {
      const app = startApp(t);
      addMember(app);
      const seen = await journey(t, app, email, login, async (...run) => {
        isHit = await disturb(app, place, ...run);
      });
      views.set(JSON.stringify(seen), seen);
    }
    assert.ok(place > 8, `${email} ${place}: 途中を乱していない`);
    return [...views].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, seen]) => seen);
  };
  const guest = await possible(GUEST);
  assert.deepEqual(await possible(TARO), guest);
  return guest;
}

for (const [login, name] of [
  ["unused", "ログインのコードも届いている"],
  ["recent", "ログインのコードを送ったすぐ後"],
] as const) {
  // 後のほうは、途中の情報を読んだ後か、確かめる途中まで進めて、先のほうが終わるのを待つ
  for (const next of [1, 6])
    test(`会員登録: コードの確かめが、どこで重なっても、その後の画面は、会員のアドレスでも同じ（${name}、${next}）`, async (t) => {
      let isHeld = false;
      await same(t, login, async (app, first, miss) => {
        const hits = await twice(app, first, next, miss);
        isHeld ||= hits.next;
        return hits.first;
      });
      assert.ok(isHeld, "後のほうを、途中で待たせていない");
    });

  test(`会員登録: コードの確かめの途中の、どこで、別のタブで入力を直しても、その後の画面は、会員のアドレスでも同じ（${name}）`, async (t) => {
    await same(t, login, async (app, place, miss, edit) => {
      let count = 0;
      app.hook.before = async () => {
        if (count++ !== place) return;
        app.hook.before = () => {};
        await edit();
      };
      await miss();
      app.hook.before = () => {};
      return count > place;
    });
  });

  test(`会員登録: コードの確かめの途中で、どこから障害が起きても、その後の画面は、会員のアドレスでも同じ（${name}）`, async (t) => {
    t.mock.method(console, "error", () => {});
    assert.ok((await same(t, login, failFrom)).length > 1, "障害が起きても、見え方が変わっていない");
  });
}

/** 別のタブで直すとき、はじめに入れたアドレス。会員はいない */
const FIRST = "first@example.jp";
for (const how of ["enter", "resend"] as const)
  test(`会員登録: コードを${how === "enter" ? "送っている" : "送り直している"}間の、どこで、別のタブで名前かアドレスを直しても、応答も、その後の画面も、問い合わせの数も、会員のアドレスでも同じ`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    const views = async (email: string) => {
      const found: object[] = [];
      // はじめから email を入れて名前を直すときと、FIRST から email に直すとき
      for (const before of [email, FIRST])
        for (let [place, isHit] = [0, true]; isHit; place++) {
          t.mock.timers.setTime(T0);
          const app = startApp(t);
          addMember(app);
          const { seen, watch, resend, edit, send } = await visitor(t, app, email);
          if (how === "resend") {
            await send(before);
            t.mock.timers.setTime(T0 + 2 * MINUTE);
          }
          const answers: Awaited<ReturnType<typeof resend>>[] = [];
          let count = 0;
          app.hook.before = async () => {
            if (count++ === place) answers.push(await edit());
          };
          answers.push(await (how === "enter" ? send(before) : resend()));
          app.hook.before = () => {};
          isHit = count > place;
          await watch("open miss*4 resend enter open");
          const shown = answers.map(({ status, location, text }) => {
            const hidden = hideMarks(text).replaceAll(email, "＊").replaceAll(maskEmail(email), "＊");
            return { status, location, text: hidden };
          });
          found.push({ place, count, shown, seen });
        }
      return found;
    };
    const guest = await views(GUEST);
    assert.ok(guest.length > 16, String(guest.length));
    assert.deepEqual(await views(TARO), guest);
  });

/**
 * 登録の画面とログインの画面の、操作の並び。「+31」は 31 秒進める（再送の間隔は、1 回目が 30 秒、2 回目が 60 秒。コードは 300 秒で切れる）。
 * owner は、本人が、最後に届いたログインのコードを、自分の端末で使う。owner:late は、登録の画面で間違えすぎた後に使う（会員だけがログインでき、
 * 会員のいないアドレスでは断られる）。前に届いたほうを使うときと、登録の画面から送ったコードをログインの画面で使うときは、待ち秒数の違いを
 * 受け入れているので、比べない（docs/security-risks.md）
 */
const BOTH = {
  ログインの画面で送ったすぐ後: "login:enter enter open miss*4 open resend enter open",
  "ログインの画面で送ったすぐ後に、登録の画面で期限が切れる": "login:enter enter +301 open miss*2",
  "ログインの画面で 2 回間違えてから": "login:enter login:miss*2 enter miss*4",
  ログインの画面で間違えすぎてから: "login:enter login:miss*4 enter miss*4 +31 enter miss*4",
  "ログインの画面で送ってから 2 分後": "login:enter +120 enter miss*4 +181 miss login:miss",
  "登録の画面で送ったすぐ後に、ログインの画面へ": "enter login:enter login:open login:miss*4 miss",
  "登録の画面で送ってから、ログインの画面で期限が切れる": "enter login:enter +301 login:miss*2",
  "登録の画面で間違えすぎてから、ログインの画面へ": "login:enter enter miss*4 login:miss*2",
  "ログインの画面で間違えすぎてから、間隔の途中と、明けた後に入れ直す":
    "login:enter login:open login:miss*4 login:enter login:open +31 login:enter login:open login:enter login:open",
  "登録の画面で間違えすぎてから、ログインの画面に入れる": "enter miss*4 login:enter login:open login:miss",
  "登録の画面で間違えすぎてから、ログインの画面で送り直す":
    "login:enter enter miss*4 +31 login:resend miss login:miss*4 enter miss",
  "登録の画面で送り直してから、先に送ったほうの期限が切れる":
    "login:enter enter +31 resend login:open +270 login:miss miss +31 login:miss miss",
  "登録の画面で間違えすぎてから、入力を直して、間隔の途中と、明けた後に進み直す":
    "login:enter +31 enter miss*3 enter open +61 enter open miss*3 enter open resend",
  登録の画面で間違えてから登録をやめて開き直す: "enter miss resend cancel open:canceled",
  本人がコードを使った後: "login:enter enter miss owner open miss*4 login:enter login:open login:miss",
  "本人がコードを使う前と後に、ログインの画面に入れ直す":
    "login:enter login:enter login:open owner login:open login:enter login:open login:enter login:open login:miss*4",
  "登録の画面で送り直した後に、本人がコードを使う":
    "login:enter +31 enter miss owner open miss login:miss resend miss*4 login:miss",
  "登録の画面で間違えすぎた後に、本人がコードを使う":
    "login:enter enter miss*4 owner:late open login:open miss*2 login:miss enter login:enter login:miss",
  "登録の画面で送り直して、間違えすぎた後に、本人がコードを使う":
    "login:enter +31 enter miss*4 owner:late open login:open miss resend miss*4 login:miss",
  "登録とログインの画面で、合わせて 3 回間違えた後に、本人がコードを使う":
    "login:enter login:miss*2 enter miss owner:late open login:open login:miss*2 resend miss",
};

for (const [name, steps] of Object.entries(BOTH))
  test(`ログインの画面と会員登録の画面に、同じアドレスを入れても、会員のアドレスか分からない（${name}）`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    const views = async (email: string) => {
      t.mock.timers.setTime(T0);
      const app = startApp(t);
      addMember(app);
      const { seen, watch } = await visitor(t, app, email);
      for (const step of listed(steps)) {
        if (step.startsWith("+")) t.mock.timers.setTime(Date.now() + Number(step) * 1000);
        else if (step.startsWith("owner")) {
          const guestNext = step === "owner" ? "/signup" : null;
          assert.equal(await useCode(app, email), email === TARO ? "/mypage" : guestNext, step);
        } else await watch(step);
      }
      return seen;
    };
    const guest = await views(GUEST);
    assert.deepEqual(await views(TARO), guest);
    assert.ok(JSON.stringify(guest).includes(CODE_REFUSED), "間違えていない");
  });

test("本人がコードを使う途中の、どこで登録の画面の 3 回目の間違いが重なっても、待ち秒数から、会員のアドレスか分からない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const possible = async (email: string) => {
    const views = new Set<string>();
    let place = 0;
    for (let isHit = true; isHit; place++) {
      const app = startApp(t);
      addMember(app);
      const owner = app.browser();
      await owner.post("/login/email", { email });
      const otp = lastCode(app);
      const { seen, watch, miss } = await visitor(t, app, email);
      await watch("enter miss*2");
      let count = 0;
      app.hook.before = async () => {
        if (count++ === place) await miss();
      };
      await owner.post("/login/email/verify", { otp });
      app.hook.before = () => {};
      isHit = count > place;
      await watch("open");
      views.add(JSON.stringify(seen.at(-1)));
    }
    assert.ok(place > 8, `${email} ${place}: 途中に重ねていない`);
    return [...views];
  };
  const guest = await possible(GUEST);
  assert.equal(guest.length, 1, "重なる所で、見え方が違う");
  assert.deepEqual(await possible(TARO), guest);
});

/** 本人が、email に最後に届いたログインのコードを、自分の端末のログインの画面で使う。移った先を返す（断られたら null） */
async function useCode(app: App, email: string) {
  const code = app.mails().findLast(({ to, subject }) => to === email && subject.includes("コード"))?.subject;
  const owner = app.browser();
  await owner.post("/login/email", { email });
  const { location } = await owner.post("/login/email/verify", { otp: /\d{6}/.exec(code ?? "")?.[0] ?? "" });
  return location;
}

test("ログインの画面で送ったコードは、登録の画面で同じアドレスを入れた人が、何度間違えて、送り直しても、会員本人が使える", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const app = startApp(t);
  addMember(app);
  const owner = app.browser();
  await owner.post("/login/email", { email: TARO });
  const otp = lastCode(app);
  const { watch } = await visitor(t, app, TARO);
  await watch("enter miss*8");
  t.mock.timers.setTime(T0 + MINUTE);
  await watch("resend miss*4");
  assert.equal((await owner.post("/login/email/verify", { otp })).location, "/mypage");
  assert.deepEqual(rows(app, "session", "userId"), [["u1"]]);
});

test("会員登録: アドレスを入れた後に画面が閉じられても、コードも、会員に送るお知らせも、送り終える", async (t) => {
  for (const [email, subject] of [
    [GUEST, /認証コード/],
    [TARO, /会員登録についてのお知らせ/],
  ] as const) {
    const app = startApp(t);
    addMember(app);
    app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
    const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
    const tab = app.browser();
    await signInWith(tab, "line");
    answer.mock.restore();
    const [started, arrived] = [Promise.withResolvers<void>(), Array<string>()];
    const mail = t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
      started.resolve();
      await setTimeout(20);
      assert.ok(typeof init.body === "string");
      arrived.push(z.object({ Subject: z.string() }).parse(JSON.parse(init.body)).Subject);
      return new Response("{}");
    });
    // 応答は、だれも待っていない。応答の後の処理だけを待つ
    const response = app.answerOnly(() => tab.post("/signup", { username: "はなこ", email }));
    await started.promise;
    await app.settle();
    assert.equal(arrived.length, 1, email);
    assert.match(arrived[0] ?? "", subject);
    assert.equal((await response).location, "/signup/verify");
    mail.mock.restore();
  }
});

test("会員登録: コードの再送の途中の、どこから障害が起きても、その後の画面と、届くメールの数は、会員のアドレスでも同じ", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const views = async (email: string) => {
    const all: object[][] = [];
    for (let isHit = true; isHit; ) {
      t.mock.timers.setTime(T0);
      const app = startApp(t);
      addMember(app);
      const { seen, watch, resend } = await visitor(t, app, email);
      await watch("enter");
      t.mock.timers.setTime(T0 + MINUTE);
      isHit = await failFrom(app, all.length, resend);
      await watch("open miss*4 open");
      t.mock.timers.setTime(T0 + 3 * MINUTE);
      await watch("resend miss");
      all.push(seen);
    }
    return all;
  };
  const guest = await views(GUEST);
  assert.ok(guest.length > 5, `${guest.length}: 途中で失敗させていない`);
  assert.deepEqual(await views(TARO), guest);
});
