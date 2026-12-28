// アプリで通知を受け取る設定にしたスマホ（src/infra/db/push-devices.ts）が、送る相手として残る間。ログインに結ぶので、ログインが終わると、
// いっしょに外れる（docs/booking.md「スマホの通知」）。設定する画面は test/push-device-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { memberStore } from "../src/infra/db/members.ts";
import { pushDeviceStore } from "../src/infra/db/push-devices.ts";
import type { App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import {
  addMember,
  addOther,
  answerAs,
  lastCode,
  MINUTE,
  pressLeave,
  rows,
  signedIn,
  signIn,
  signInWith,
  startAt,
  type Tab,
  TARO,
} from "./flows.ts";
import { T0 } from "./helpers.ts";

const DAY = 24 * 60 * MINUTE;
const PHONE = `ExponentPushToken[${"a".repeat(22)}]`;
const TABLET = `ExponentPushToken[${"b".repeat(22)}]`;

const turnOn = async (tab: Tab, token: string) =>
  assert.equal((await tab.post("/push", { token })).location, "/mypage#push");
/** 送る相手のスマホと、その会員 */
const devices = ({ db }: App) =>
  db
    .prepare(
      'SELECT d."token", s."userId" FROM "pushDevice" d LEFT JOIN "session" s ON s."id" = d."sessionId" ORDER BY d."token"',
    )
    .all()
    .map((row) => [row["token"], row["userId"]]);

/** 会員 u1 が、スマホとタブレットで受け取っているところ */
async function receiving(t: TestContext) {
  const { app, tab } = await signedIn(t);
  await turnOn(tab, PHONE);
  const tablet = app.browser();
  await signIn(app, tablet);
  await turnOn(tablet, TABLET);
  assert.deepEqual(devices(app), [
    [PHONE, "u1"],
    [TABLET, "u1"],
  ]);
  return { app, tab, tablet };
}

test("もう一度受け取る設定にしても、1 台は 1 つのまま。番号が変わったら、新しい番号だけが残る", async (t) => {
  const { app, tab } = await signedIn(t);
  await turnOn(tab, PHONE);
  await turnOn(tab, PHONE);
  assert.deepEqual(devices(app), [[PHONE, "u1"]]);
  await turnOn(tab, TABLET);
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("受け取るのをやめるか、ログアウトすると、そのスマホだけが外れる", async (t) => {
  const { app, tab, tablet } = await receiving(t);
  assert.equal((await tablet.post("/push/off")).location, "/mypage#push");
  assert.deepEqual(devices(app), [[PHONE, "u1"]]);
  await turnOn(tablet, TABLET);
  await tab.post("/logout");
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("ほかの端末をログアウトすると、押したスマホだけが残る", async (t) => {
  const { app, tab } = await receiving(t);
  await tab.post("/sessions/revoke-others", { member: "u1" });
  assert.deepEqual(devices(app), [[PHONE, "u1"]]);
});

test("退会するか、利用を停止されると、その会員のスマホは、どれも外れる。ほかの会員のスマホは残る", async (t) => {
  const OTHER = `ExponentPushToken[${"c".repeat(22)}]`;
  const stop = ({ bindings }: App) =>
    memberStore(bindings.DB).setSuspended("u1", true, { type: "admin", id: "a1", device: "" }, "理由", null);
  const leave = async (_: App, tab: Tab) => assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  for (const end of [stop, leave]) {
    await t.test(end.name, async (s) => {
      const { app, tab } = await receiving(s);
      addOther(app);
      const jiro = app.browser();
      await signIn(app, jiro, "jiro@example.jp");
      await turnOn(jiro, OTHER);
      await end(app, tab);
      assert.deepEqual(devices(app), [[OTHER, "u2"]]);
    });
  }
});

test("ログインの期限が切れたスマホは、毎日の掃除で外れる", async (t) => {
  const { app, tab } = await signedIn(t);
  await turnOn(tab, PHONE);
  t.mock.timers.setTime(T0 + 59 * DAY);
  await cleanup(app.bindings.DB);
  assert.deepEqual(devices(app), [[PHONE, "u1"]]);
  t.mock.timers.setTime(T0 + 61 * DAY);
  await cleanup(app.bindings.DB);
  assert.deepEqual(devices(app), []);
});

/** 重要な操作の前の本人確認で、コードを送るところまで（ログインから 10 分たっている） */
async function askCode(t: TestContext, tab: Tab) {
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await tab.get("/email/change")).location, "/reauth");
  assert.equal((await tab.post("/reauth/email")).status, 200);
}

test("本人確認のコードが通った直後に通信が切れても、その後にログアウトすると、そのスマホは外れる", async (t) => {
  // 続きの画面（/reauth/done）を開けなかった後に、すること
  const nexts = {
    "本人確認をやめて、ログアウトする": async (_: TestContext, tab: Tab) =>
      assert.equal((await tab.get("/reauth/cancel")).location, "/mypage"),
    "マイページのタブに移って、ログアウトする": async (_: TestContext, tab: Tab) =>
      assert.equal((await tab.get("/mypage")).status, 200),
    "ほかの画面を開かずに、ログアウトする": async () => {},
    "3 日後に開いて、ログアウトする": async (s: TestContext, tab: Tab) => {
      s.mock.timers.setTime(T0 + 3 * DAY);
      assert.equal((await tab.get("/mypage")).status, 200);
      assert.equal(tab.cookies.has("reauth_intent"), false, "期限を過ぎた続きの操作は、片付けたら忘れる");
    },
  };
  for (const [name, next] of Object.entries(nexts))
    await t.test(name, async (s) => {
      const { app, tab } = await receiving(s);
      await askCode(s, tab);
      const passed = await tab.post("/reauth/email/verify", { otp: lastCode(app) });
      assert.equal(passed.location, "/reauth/done");
      const kept = passed.headers.getSetCookie().map((c) => /^(\w+).*Max-Age=(\d+)/.exec(c)?.slice(1));
      assert.deepEqual(
        kept.find((c) => c?.[0] === "reauth_intent")?.[1],
        `${(60 * DAY) / 1000}`,
        "ログインと同じだけ残す",
      );
      await next(s, tab);
      await tab.post("/logout");
      assert.deepEqual(devices(app), [[TABLET, "u1"]]);
      assert.equal(rows(app, "session", "id").length, 1, "タブレットのログインだけが残る");
    });
});

test("本人確認のコードが通った直後に通信が切れ、本人確認をやり直しても、その後にログアウトすると、そのスマホは外れる", async (t) => {
  const { app, tab } = await receiving(t);
  await askCode(t, tab);
  await tab.post("/reauth/email/verify", { otp: lastCode(app) });
  t.mock.timers.setTime(T0 + 12 * MINUTE);
  assert.equal((await tab.get("/reauth")).status, 200);
  await tab.post("/reauth/email");
  await tab.post("/reauth/email/verify", { otp: lastCode(app) });
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
  assert.equal(rows(app, "session", "id").length, 2, "スマホとタブレットのログインが 1 つずつ");
  await tab.post("/logout");
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("本人確認の 10 分の期限の直前にコードを送っても、続きの画面へ進める。その後にログアウトすると、そのスマホは外れる", async (t) => {
  const { app, tab } = await receiving(t);
  await askCode(t, tab);
  t.mock.timers.setTime(T0 + 15 * MINUTE);
  await tab.post("/reauth/email");
  t.mock.timers.setTime(T0 + 20 * MINUTE - 1000);
  await tab.post("/reauth/email/verify", { otp: lastCode(app) });
  t.mock.timers.setTime(T0 + 20 * MINUTE + 1000);
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
  assert.deepEqual(devices(app), [
    [PHONE, "u1"],
    [TABLET, "u1"],
  ]);
  await tab.post("/logout");
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("同じスマホで、別の会員が受け取る設定にすると、前の会員のお知らせは、そのスマホに送らない", async (t) => {
  const { app, tab } = await signedIn(t);
  await turnOn(tab, PHONE);
  addOther(app);
  const jiro = app.browser();
  await signIn(app, jiro, "jiro@example.jp");
  await turnOn(jiro, PHONE);
  assert.deepEqual(devices(app), [[PHONE, "u2"]]);
  // 前の会員のログインが後から終わっても、いまの会員の設定は残る
  await tab.post("/logout");
  assert.deepEqual(devices(app), [[PHONE, "u2"]]);
});

/** 会員 u1 が、スマホとタブレットで、画面からログインして受け取り、ログアウトせずに使い終えたところ */
async function leftBehind(t: TestContext) {
  const app = startAt(t);
  addMember(app);
  addOther(app);
  const phone = app.browser();
  const tablet = app.browser();
  await signIn(app, phone);
  await turnOn(phone, PHONE);
  t.mock.timers.setTime(T0 + 2 * MINUTE);
  await signIn(app, tablet);
  await turnOn(tablet, TABLET);
  t.mock.timers.setTime(T0 + 5 * MINUTE);
  return { app, phone };
}
const loseLogin = (tab: Tab) => assert.ok(tab.cookies.delete("better-auth.session_token"));

test("ログアウトせずに使い終えたスマホで、別の会員がログインすると、前の会員のスマホは外れる", async (t) => {
  for (const [name, before] of [
    ["ログインしたまま", () => {}],
    ["ログインの Cookie だけが消えた後", loseLogin],
  ] as const)
    await t.test(name, async (s) => {
      const { app, phone } = await leftBehind(s);
      before(phone);
      await signIn(app, phone, "jiro@example.jp");
      assert.deepEqual(devices(app), [[TABLET, "u1"]]);
    });
});

/** スマホのログインの期限が切れる（Cookie は残る） */
const expireLogin = (_: Tab, app: App) =>
  app.db
    .prepare(
      `UPDATE "session" SET "expiresAt" = ? WHERE "id" = (SELECT "sessionId" FROM "pushDevice" WHERE "token" = ?)`,
    )
    .run(new Date(T0).toISOString(), PHONE);

/** ログインしていない人が、本人を確かめる。新しい人なので、会員にはならない */
const IDENTIFY = {
  "登録なしの予約のために、メールのコードで": (app: App, tab: Tab) =>
    signIn(app, tab, "guest@example.jp", "?next=%2Freservations"),
  "会員登録のために、LINE で": (_: App, tab: Tab, t: TestContext) => {
    answerAs(t, { sub: "U-9", name: "はなこ" });
    return signInWith(tab, "line");
  },
};
for (const [how, identify] of Object.entries(IDENTIFY)) {
  for (const [name, lose] of [
    ["ログインの Cookie だけが消えた", loseLogin],
    ["ログインの期限が切れた", expireLogin],
  ] as const)
    test(`${name}スマホで、会員でない人が、${how}本人を確かめると、前の会員のスマホは外れる`, async (t) => {
      const { app, phone } = await leftBehind(t);
      lose(phone, app);
      await identify(app, phone, t);
      assert.ok(phone.cookies.has("signup"));
      assert.deepEqual(devices(app), [[TABLET, "u1"]]);
    });

  test(`会員がログインしているスマホで、会員でない人が、${how}本人を確かめても、会員は受け取り続ける`, async (t) => {
    const { app, phone } = await leftBehind(t);
    await identify(app, phone, t);
    assert.ok(phone.cookies.has("signup"));
    assert.equal((await phone.get("/mypage")).status, 200);
    assert.deepEqual(devices(app), [
      [PHONE, "u1"],
      [TABLET, "u1"],
    ]);
  });

  test(`前の会員のスマホを外せなくても、${how}本人を確かめられ、診断ログに残す`, async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const { app, phone } = await leftBehind(t);
    loseLogin(phone);
    // ログインが使えるかを読むときの失敗も、同じ
    app.hook.before = (sql) => {
      if (/^DELETE FROM "pushDevice"|^select .* from "session"/.test(sql)) throw new Error("D1 の障害");
    };
    await identify(app, phone, t);
    app.hook.before = () => {};
    assert.equal((await phone.get("/signup")).status, 200);
    assert.match(String(errors.mock.calls[0]?.arguments[0]), /"event":"push\.leave_failed"/);
  });
}

test("ログインの Cookie だけが消えたスマホで、同じ会員がログインし直すと、受け取る設定は続き、ログアウトすると外れる", async (t) => {
  const { app, phone } = await leftBehind(t);
  loseLogin(phone);
  await signIn(app, phone);
  assert.deepEqual(devices(app), [
    [PHONE, "u1"],
    [TABLET, "u1"],
  ]);
  await phone.post("/logout");
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("ログインし直したスマホの設定は、新しいログインに移るので、「ほかの端末をログアウト」を押しても、前のログインの期限が過ぎても、届く", async (t) => {
  const { app, phone } = await leftBehind(t);
  loseLogin(phone);
  await signIn(app, phone);
  assert.equal((await phone.post("/sessions/revoke-others", { member: "u1" })).location, "/mypage?done=revoked");
  assert.deepEqual(devices(app), [[PHONE, "u1"]]);

  t.mock.timers.setTime(T0 + 30 * DAY);
  loseLogin(phone);
  await signIn(app, phone);
  t.mock.timers.setTime(T0 + 61 * DAY);
  await cleanup(app.bindings.DB);
  assert.deepEqual(devices(app), [[PHONE, "u1"]]);
});

test("本人確認かログインの応答が届かず、前のログインのまま使い続けても、届き続ける", async (t) => {
  for (const [name, again] of [
    [
      "本人確認",
      async (s: TestContext, app: App, phone: Tab) => {
        await askCode(s, phone);
        return phone.post("/reauth/email/verify", { otp: lastCode(app) });
      },
    ],
    ["もう一度ログイン", (_: TestContext, app: App, phone: Tab) => signIn(app, phone)],
  ] as const)
    await t.test(name, async (s) => {
      const { app, phone } = await leftBehind(s);
      const login = phone.cookies.get("better-auth.session_token") ?? assert.fail();
      assert.match((await again(s, app, phone)).location ?? "", /^\/(reauth\/done|mypage)$/);
      phone.cookies.set("better-auth.session_token", login);
      s.mock.timers.setTime(T0 + 30 * DAY);
      await phone.get("/court");
      s.mock.timers.setTime(T0 + 61 * DAY);
      await cleanup(app.bindings.DB);
      assert.deepEqual(devices(app), [[PHONE, "u1"]]);
    });
});

/** 期限の切れていないログインに付いていて、通知を送る相手になる、会員 u1 のスマホ */
const live = ({ bindings }: App) => pushDeviceStore(bindings.DB).of(TARO);

test("ログインしたまま、もう一度ログインした後に、予約の一覧だけを開き続けても、前のログインの期限が過ぎた後まで届く", async (t) => {
  const { app, phone } = await leftBehind(t);
  assert.equal((await signIn(app, phone)).location, "/mypage");
  for (let day = 5; day <= 65; day += 5) {
    t.mock.timers.setTime(T0 + day * DAY);
    assert.equal((await phone.get("/reservations")).status, 200, `${day} 日目`);
    assert.ok((await live(app)).includes(PHONE), `${day} 日目`);
  }
  await cleanup(app.bindings.DB);
  assert.deepEqual([devices(app), await live(app)], [[[PHONE, "u1"]], [PHONE]]);
  await phone.post("/logout");
  assert.deepEqual(devices(app), []);
});

test("受け取るのをやめたスマホは、もう一度ログインして使い続けても、受け取る設定に戻らない", async (t) => {
  const { app, phone } = await leftBehind(t);
  await signIn(app, phone);
  await phone.post("/push/off");
  t.mock.timers.setTime(T0 + 5 * DAY);
  await phone.get("/reservations");
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("ログインの期限を延ばすときに、受け取る設定を移せなくても、画面は開き、端末の記録は延びる。診断ログに残し、次に延ばす日に移す", async (t) => {
  const { app, phone } = await leftBehind(t);
  await signIn(app, phone);
  /** 設定が、いちばん新しいログインに付いているか */
  const isMoved = () => {
    const [sessions, [[owner] = []]] = [
      rows(app, "session", "id").flat(),
      rows(app, "pushDevice", "sessionId", "token").filter(([, token]) => token === PHONE),
    ];
    return owner === sessions.at(-1);
  };
  const seenAt = () => rows(app, "knownDevice", "lastSeenAt").flat().map(String).toSorted().at(-1);
  const errors = t.mock.method(console, "error", () => {});
  app.hook.before = (sql) => {
    if (sql.startsWith('UPDATE "pushDevice"')) throw new Error("D1 の障害");
  };
  t.mock.timers.setTime(T0 + 5 * DAY);
  assert.equal((await phone.get("/reservations")).status, 200);
  assert.equal(isMoved(), false);
  assert.deepEqual(
    errors.mock.calls.map(({ arguments: [line] }) => /"event":"([^"]*)"/.exec(String(line))?.[1]),
    ["device.touch_failed"],
  );
  assert.equal(seenAt(), new Date(T0 + 5 * DAY).toISOString());
  app.hook.before = () => {};
  t.mock.timers.setTime(T0 + 7 * DAY);
  assert.equal((await phone.get("/reservations")).status, 200);
  assert.deepEqual([isMoved(), errors.mock.callCount()], [true, 1]);
});

/** スマホの前のログインに、設定がもう 1 つ残っているところ（ログインし直したときに移すようになる前からのもの） */
async function leftTwice(t: TestContext) {
  const { app, phone } = await leftBehind(t);
  app.db
    .prepare('UPDATE "pushDevice" SET "deviceIdHash" = (SELECT "deviceIdHash" FROM "pushDevice" WHERE "token" = ?)')
    .run(PHONE);
  return { app, phone };
}

test("前のログインに残った設定と、いまのログインの設定が、同じスマホに 1 つずつあっても、本人確認の後に画面を開け、いまの番号だけが残る", async (t) => {
  const { app, phone } = await leftTwice(t);
  await askCode(t, phone);
  await phone.post("/reauth/email/verify", { otp: lastCode(app) });
  assert.equal((await phone.get("/reauth/done")).location, "/email/change");
  assert.equal((await phone.get("/mypage")).status, 200);
  assert.deepEqual(devices(app), [[PHONE, "u1"]]);
  await phone.post("/logout");
  assert.deepEqual(devices(app), []);
});

test("前のログインの設定といまのログインの設定が、同じスマホに 1 つずつあっても、ログインの期限を延ばすたびに失敗を残さず、いまの設定が続く", async (t) => {
  const { app, phone } = await leftTwice(t);
  const errors = t.mock.method(console, "error", () => {});
  for (const day of [5, 10]) {
    t.mock.timers.setTime(T0 + day * DAY);
    assert.equal((await phone.get("/reservations")).status, 200);
  }
  assert.equal(errors.mock.callCount(), 0);
  assert.deepEqual(devices(app), [
    [PHONE, "u1"],
    [TABLET, "u1"],
  ]);
});

test("前のログインの設定が 2 つ残っていたら、ログインし直したときに、新しい方が移る", async (t) => {
  const { app, phone } = await leftTwice(t);
  loseLogin(phone);
  await signIn(app, phone);
  await phone.post("/sessions/revoke-others", { member: "u1" });
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("ログインし直した瞬間に、ほかの端末からログアウトされても、エラーにしない", async (t) => {
  const { app, phone } = await leftBehind(t);
  loseLogin(phone);
  app.hook.before = (sql) => {
    if (sql.startsWith('UPDATE "pushDevice"'))
      app.db.exec('DELETE FROM "session" WHERE "rowid" = (SELECT max("rowid") FROM "session")');
  };
  assert.equal((await signIn(app, phone)).location, "/mypage");
  app.hook.before = () => {};
  assert.equal((await phone.get("/mypage")).location, "/login");
});

test("残った設定を外せなくても、ログアウトは済み、診断ログに残す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { app, phone } = await leftBehind(t);
  app.hook.before = (sql) => {
    if (sql.startsWith('DELETE FROM "pushDevice"')) throw new Error("D1 の障害");
  };
  assert.equal((await phone.post("/logout")).location, "/");
  assert.equal(phone.cookies.has("better-auth.session_token"), false);
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /"event":"push\.leave_failed"/);
});

test("本人確認をして、ログインの行が替わっても、受け取る設定は続く。その後にログアウトすると外れる", async (t) => {
  const { app, tab } = await receiving(t);
  const sessions = () => rows(app, "session", "id").flat();
  const before = sessions();
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await tab.get("/email/change")).location, "/reauth");
  await tab.post("/reauth/email");
  await tab.post("/reauth/email/verify", { otp: lastCode(app) });
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
  assert.deepEqual(
    sessions().map((id) => before.includes(id)),
    [true, false],
    "タブレットのログインはそのままで、スマホのログインは新しくなる",
  );
  assert.deepEqual(devices(app), [
    [PHONE, "u1"],
    [TABLET, "u1"],
  ]);
  await tab.post("/logout");
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("本人確認を終える瞬間に、ほかの端末からログアウトされていたら、エラーにせず、ログイン画面に戻す", async (t) => {
  const { app, tab } = await receiving(t);
  const before = JSON.stringify(rows(app, "session", "id").flat());
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  await tab.get("/email/change");
  await tab.post("/reauth/email");
  await tab.post("/reauth/email/verify", { otp: lastCode(app) });
  // Better Auth は、ほかの端末のログインを 1 つずつ消す。新しいログインが、本人確認の前のものより先に消えたところ
  const revoke = app.db.prepare('DELETE FROM "session" WHERE "id" NOT IN (SELECT "value" FROM json_each(?))');
  beforeBatch(app, "pushDevice", () => revoke.run(before));
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
  assert.equal((await tab.get("/email/change")).location, "/login");
  assert.deepEqual(devices(app), [[TABLET, "u1"]]);
});

test("受け取る設定にする間に、ほかの端末からログアウトされていたら、送る相手に残さない", async (t) => {
  const { app, tab } = await signedIn(t);
  beforeBatch(app, 'INTO "pushDevice"', () => app.db.exec('DELETE FROM "session"'));
  await turnOn(tab, PHONE);
  assert.deepEqual(devices(app), []);
});
