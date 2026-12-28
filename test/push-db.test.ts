// 予約のお知らせを、メールといっしょに、会員のスマホの通知でも送る所（src/infra/notification-outbox.ts・push.ts）。どれを、だれのスマホに、何回
// 送るかと、送れなかったときのこと。書く内容は test/push-text.test.ts、スマホの登録は test/push-device-db.test.ts。決まりは docs/booking.md
// 「スマホの通知」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { linkOf } from "../app/src/links.ts";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { fill } from "./booking.ts";
import { MAILING, runCron } from "./cron.ts";
import { enter, entryOf, NAMES, opened, page, waitOf } from "./entries.ts";
import { EVENTS, idOf } from "./events.ts";
import {
  addMember,
  addOther,
  addStaff,
  MINUTE,
  press,
  rows,
  saveCustomer,
  signIn,
  staffTab,
  type Tab,
  TARO,
} from "./flows.ts";
import { until } from "./helpers.ts";
import { h, SAME, TOP } from "./ledger.ts";
import { book, enter as add, termsOf } from "./reserve.ts";

const pushToken = (name: string) => `ExponentPushToken[${name.repeat(22)}]`;
const [PHONE, TABLET, OTHER] = [pushToken("x"), pushToken("y"), pushToken("z")];
const EXPO = "https://exp.host/--/api/v2/push/send";
/** Expo のアクセストークン（ダミーの値） */
const ACCESS = "dummy-expo-access-token";
const MAILPIT = "http://localhost:8025/api/v1/send";
/** Expo に送る通知。ほかの項目が付いていたら落とす */
const messageSchema = z.strictObject({
  to: z.string(),
  title: z.string(),
  body: z.string(),
  data: z.strictObject({ url: z.string() }),
  sound: z.literal("default"),
  priority: z.literal("high"),
  channelId: z.literal("default"),
  ttl: z.number(),
});
type Message = z.infer<typeof messageSchema>;
type Reply = (messages: Message[], signal: AbortSignal | null | undefined) => Promise<Response>;

/** 送った順の返事。error を返したスマホ（番号）には、届かなかったことにする */
const answer =
  (errors: Record<string, string> = {}): Reply =>
  async (messages) =>
    Response.json({
      data: messages.map(({ to }) => {
        const error = errors[to];
        return error
          ? { status: "error", message: `"${to}" に届かない`, details: { error } }
          : { status: "ok", id: to };
      }),
    });

/**
 * 外の送り先の代わり。通知は Expo（sent に入れ、要求に付いた Authorization を keys に入れる）、メールは、送信方法を mailpit にしたときだけ
 * 届く（mailed に件名を入れる）
 */
function outside(t: TestContext) {
  const o: {
    sent: Message[];
    keys: (string | null)[];
    mailed: string[];
    expo: Reply;
    mailpit: () => Promise<Response>;
  } = {
    sent: [],
    keys: [],
    mailed: [],
    expo: answer(),
    mailpit: async () => new Response(),
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body: unknown = JSON.parse(z.string().parse(init.body));
    if (url === MAILPIT) {
      o.mailed.push(z.object({ Subject: z.string() }).parse(body).Subject);
      return o.mailpit();
    }
    const headers = new Headers(init.headers);
    assert.deepEqual([url, init.method, headers.get("content-type")], [EXPO, "POST", "application/json"]);
    o.keys.push(headers.get("authorization"));
    const messages = z.array(messageSchema).parse(body);
    o.sent.push(...messages);
    return o.expo(messages, init.signal);
  });
  return o;
}

/** 会員 u1 が、スマホとタブレットで受け取る設定にし、施設「うみ」のスタッフもログインしたところ。id は、金曜 19〜21 時のイベント */
async function receiving(t: TestContext) {
  const found = await opened(t);
  const { app, tab } = found;
  app.bindings.config.push = "expo";
  await tab.post("/push", { token: PHONE });
  const tablet = app.browser();
  t.mock.timers.tick(MINUTE);
  await signIn(app, tablet);
  await tablet.post("/push", { token: TABLET });
  addStaff(app, "s1", "staff@example.jp", "t1", "member");
  const staff = await staffTab(app, "staff@example.jp");
  await app.settle();
  return { ...found, staff, out: outside(t), before: app.mails().length };
}
type Receiving = Awaited<ReturnType<typeof receiving>>;

/** 1 分ごとの処理を、いまの時刻に動かす */
const everyMinute = (app: App) => runCron(app, MAILING, Date.now());

/** スタッフが、金曜 19〜21 時の予約を、2 時間のまま start 時からに動かし、お客さんに知らせる */
async function move({ app, staff }: Receiving, booked: string, start: number, version = 1) {
  const change = { ...SAME, start: String(h(start)), end: String(h(start + 2)), version: String(version) };
  const { location } = await staff.post(`${TOP}/bookings/${idOf(booked)}/edit`, change);
  assert.match(location ?? "", /done=changed-mailed/);
  await app.settle();
}
const wait = async (tab: Tab, id: string) =>
  assert.equal((await tab.post(waitOf(id), NAMES)).location, "/reservations?done=waiting");
/** ほかの人が、定員まで申し込む。その申し込みの ID を返す */
function fillUp({ db }: App, id: string) {
  fill(db, id, 15);
  return String(db.prepare(`SELECT "id" FROM "eventEntry" WHERE "people" = 15`).get()?.["id"]);
}
/** 会員 u1 に、この間に届いたメールの件名（サービス名を除く） */
const subjects = ({ app, before }: Receiving) =>
  app
    .mails()
    .slice(before)
    .filter(({ to }) => to === TARO)
    .map(({ subject }) => subject.replace("【テスト会員】", ""));
const devices = (app: App) => rows(app, "pushDevice", "token").flat();
/** ログに出た誤りの行（console.error を、t.mock.method で置き換えたもの）と、その名前 */
type Errors = { mock: { calls: { arguments: unknown[] }[] } };
const linesOf = ({ mock }: Errors) => mock.calls.map(({ arguments: [line] }) => String(line));
const eventsOf = (errors: Errors) => linesOf(errors).map((line) => /"event":"([^"]*)"/.exec(line)?.[1]);

const WHEN = "2026年12月25日（金） 19:00〜21:00";
const DAY = 24 * 60 * 60;
/** 通知も送るとき */
const CASES: Record<
  string,
  { run: (o: Receiving, t: TestContext) => Promise<unknown>; title: string; body: string; ttl?: number; toEvent?: true }
> = {
  前の日のお知らせ: {
    run: async ({ app, tab }, t) => {
      await book(tab);
      t.mock.timers.setTime(timeOf("2026-12-24", h(18)).getTime());
      await everyMinute(app);
    },
    title: "明日の予約のお知らせ（12月25日 19:00から）",
    body: `うみ・Aコート\n${WHEN}`,
    // 当日になると古くなるので、0 時までに届かなければ、届けない
    ttl: 6 * 60 * 60,
  },
  "前の日のお知らせ（イベント）": {
    run: async ({ app, tab, id }, t) => {
      await enter(tab, entryOf(id, { general: 2 }));
      t.mock.timers.setTime(timeOf("2026-12-24", h(18)).getTime());
      await everyMinute(app);
    },
    title: "明日の予約のお知らせ（12月25日 19:00から）",
    body: `うみ・エンジョイ個サル\n${WHEN}`,
    ttl: 6 * 60 * 60,
  },
  施設による予約の変更: {
    run: async (o) => move(o, await book(o.tab), 10),
    title: "予約の内容が変わりました",
    body: "うみ・Aコート\n2026年12月25日（金） 10:00〜12:00",
  },
  施設による予約の取り消し: {
    run: async ({ tab, staff }) =>
      press(staff, `${TOP}/bookings/${idOf(await book(tab))}`, "お客さんの連絡で、0円で取り消す"),
    title: "予約を取り消しました",
    body: `うみ・Aコート\n${WHEN}`,
  },
  施設による申し込みの取り消し: {
    run: async ({ tab, staff, id }) => {
      const entered = await enter(tab, entryOf(id, { general: 2 }));
      await press(staff, `${EVENTS}/${id}/entries/${idOf(entered)}/cancel`, "お客さんの連絡で、0円で取り消す");
    },
    title: "予約を取り消しました",
    body: `うみ・エンジョイ個サル\n${WHEN}`,
  },
  "イベントの中止（申し込んだ人）": {
    run: async ({ tab, staff, id }) => {
      await enter(tab, entryOf(id));
      await press(staff, `${EVENTS}/${id}/cancel`, "中止する");
    },
    title: "イベントが中止になりました",
    body: `うみ・エンジョイ個サル\n${WHEN}`,
  },
  "イベントの中止（待っている人）": {
    run: async ({ app, tab, staff, id }) => {
      fillUp(app, id);
      await wait(tab, id);
      await press(staff, `${EVENTS}/${id}/cancel`, "中止する");
    },
    title: "イベントが中止になりました",
    body: `うみ・エンジョイ個サル\n${WHEN}`,
  },
  キャンセル待ちの空き: {
    run: async ({ app, tab, staff, id }) => {
      const held = fillUp(app, id);
      await wait(tab, id);
      await press(staff, `${EVENTS}/${id}/entries/${held}/cancel`, "施設の都合で取り消す");
    },
    title: "イベントに空きが出ました",
    body: `うみ・エンジョイ個サル\n${WHEN}`,
    toEvent: true,
  },
  "キャンセル待ちの空き（本人の取り消し）": {
    run: async ({ app, tab, id }) => {
      addOther(app);
      const other = app.browser();
      await signIn(app, other, "jiro@example.jp");
      const entered = await enter(other, entryOf(id, { general: 5 }));
      fill(app.db, id, 10);
      await wait(tab, id);
      await cancelOwn(other, entered);
    },
    title: "イベントに空きが出ました",
    body: `うみ・エンジョイ個サル\n${WHEN}`,
    toEvent: true,
  },
};

test("前の日のお知らせ、施設による変更と取り消し、イベントの中止、キャンセル待ちの空きを、受け取る設定のどのスマホにも、1 回だけ知らせる", async (t) => {
  for (const [name, { run, title, body, ttl = DAY, toEvent }] of Object.entries(CASES))
    await t.test(name, async (s) => {
      const o = await receiving(s);
      const { app, tab, id, out } = o;
      await run(o, s);
      await app.settle();
      const url = toEvent ? page(id) : "/reservations";
      const shared = { title, body, data: { url }, sound: "default", priority: "high", channelId: "default", ttl };
      assert.deepEqual(
        out.sent.toSorted((a, b) => a.to.localeCompare(b.to)),
        [PHONE, TABLET].map((to) => ({ to, ...shared })),
      );
      assert.equal(subjects(o).at(-1), title, "メールも届く");
      // 押すと、アプリが、「予約」のタブに予約の一覧を、「参加する」のタブにイベントを開く
      assert.deepEqual(linkOf(url), { tab: toEvent ? "/" : "/reservations", page: url });
      assert.equal((await tab.get(url)).status, 200);
      s.mock.timers.tick(MINUTE);
      await everyMinute(app);
      assert.equal(out.sent.length, 2);
    });
});

/** 本人が取り消す。entered は、予約した後の画面のパス */
async function cancelOwn(tab: Tab, entered: string) {
  const path = `/reservations/${idOf(entered)}/cancel`;
  assert.equal(
    (await tab.post(path, { terms: termsOf((await tab.get(path)).text) })).location,
    "/reservations?done=canceled",
  );
}

test("予約と申し込みの確認、本人の取り消し、確認コード、会員情報の変更、新しい端末のログインは、メールだけで知らせる", async (t) => {
  const o = await receiving(t);
  const { app, tab, id, out } = o;
  await cancelOwn(tab, await book(tab));
  await cancelOwn(tab, await enter(tab, entryOf(id)));
  await saveCustomer(tab, { phone: "09055556666" });
  t.mock.timers.tick(MINUTE);
  await signIn(app, app.browser());
  await app.settle();
  assert.deepEqual(
    subjects(o)
      .map((subject) => subject.replace(/\d{6}/, "123456"))
      .toSorted(),
    [
      "予約を受け付けました",
      "予約を受け付けました",
      "予約を取り消しました",
      "予約を取り消しました",
      "会員情報を変更しました",
      "新しい端末またはブラウザからログインがありました",
      "認証コード 123456",
    ].toSorted(),
  );
  assert.deepEqual(out.sent, []);
});

test("Expo のアクセストークンがあれば、画面の操作の後でも、1 分ごとの処理でも、Expo への要求に付ける。無ければ、付けずに送る", async (t) => {
  const o = await receiving(t);
  const { app, tab, out } = o;
  const booked = await book(tab);
  await move(o, booked, 10);
  assert.deepEqual([out.keys, out.sent.length], [[null], 2]);
  app.bindings.secrets.expoAccessToken = ACCESS;
  await move(o, booked, 11, 2);
  t.mock.timers.setTime(timeOf("2026-12-24", h(18)).getTime());
  await everyMinute(app);
  assert.deepEqual([out.keys, out.sent.length], [[null, `Bearer ${ACCESS}`, `Bearer ${ACCESS}`], 6]);
});

test("通知を送れなくても、メールは届く。通知は、送り直さない。残すのは、送れなかったことだけで、スマホの番号と Expo のアクセストークンはログに出さない", async (t) => {
  /** 断るわけに、番号とトークンが入っているとき */
  const reason = (messages: Message[]) => `${messages[0]?.to} Bearer ${ACCESS}`;
  const failures: Record<string, Reply> = {
    "トークンの誤りか、付け忘れで断った": async (messages) =>
      Response.json({ errors: [{ code: "UNAUTHORIZED", message: reason(messages) }] }, { status: 401 }),
    "トークンの誤りか、付け忘れで断った（JSON でない）": async (messages) =>
      new Response(reason(messages), { status: 401 }),
    "Expo が断った": async (messages) => Response.json({ errors: [{ message: messages[0]?.to }] }, { status: 400 }),
    つながらない: async (messages) => {
      throw new TypeError(`Network connection lost. ${reason(messages)}`);
    },
    返事が読めない: async () => new Response("<html>"),
    返事の形が違う: async () => Response.json({ data: { status: "ok" } }),
  };
  for (const [name, reply] of Object.entries(failures))
    await t.test(name, async (s) => {
      const o = await receiving(s);
      const { app, tab, out } = o;
      app.bindings.secrets.expoAccessToken = ACCESS;
      const booked = await book(tab);
      const errors = s.mock.method(console, "error", () => {});
      out.expo = reply;
      await move(o, booked, 10);
      assert.equal(subjects(o).at(-1), "予約の内容が変わりました");
      assert.deepEqual([rows(app, "mailOutbox", "id"), out.sent.length], [[], 2]);
      assert.deepEqual(eventsOf(errors), ["notification.push_failed"]);
      assert.doesNotMatch([...linesOf(errors), ...app.printed].join("\n"), /ExponentPushToken|dummy-expo/);
      assert.deepEqual(devices(app), [PHONE, TABLET]);
      out.expo = answer();
      s.mock.timers.tick(60 * MINUTE);
      await everyMinute(app);
      assert.equal(out.sent.length, 2);
    });
});

test("Expo が返事をしなくても、どの人へのメールも待たずに送り終える。通知は、5 秒で打ち切る", {
  timeout: 20_000,
}, async (t) => {
  const o = await receiving(t);
  const { app, tab, staff, id, out } = o;
  await enter(tab, entryOf(id));
  // 会員は 7 人。外への接続は、返事を待つものが 6 本あると、次が待たされる
  const others = ["b", "c", "d", "e", "f", "g"].map((name) => ({
    email: `${name}@example.jp`,
    token: pushToken(name),
  }));
  for (const [i, { email, token }] of others.entries()) {
    addMember(app, { id: `m${i}`, email, phoneNumber: null });
    const other = app.browser();
    await signIn(app, other, email);
    await other.post("/push", { token });
    await enter(other, entryOf(id));
  }
  await app.settle();
  const errors = t.mock.method(console, "error", () => {});
  const limit = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms: number) => (ms === 5000 ? limit.signal : new AbortController().signal));
  let waiting = 0;
  out.expo = async (_, signal) => {
    waiting++;
    if (signal && !signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve));
    waiting--;
    throw signal?.reason;
  };
  const before = app.mails().length;
  await app.answerOnly(() => press(staff, `${EVENTS}/${id}/cancel`, "中止する"));
  const sending = app.settle();
  // 全員にメールを送り終えて、通知が 1 本、返事を待っているところ
  await until(
    () => app.mails().length > before + others.length && !rows(app, "mailOutbox", "id").length && waiting > 0,
  );
  assert.deepEqual(
    app
      .mails()
      .slice(before)
      .map(({ to }) => to)
      .toSorted(),
    [...others.map(({ email }) => email), TARO].toSorted(),
  );
  assert.deepEqual([rows(app, "mailOutbox", "id"), errors.mock.callCount()], [[], 0]);
  assert.equal(waiting, 1, "返事を待つ通知は、1 本だけにする。ためると、メールの接続まで待たされる");
  const asked = out.sent.length;
  limit.abort(new DOMException("", "TimeoutError"));
  await sending;
  assert.equal(out.sent.length, asked, "答えない Expo に、続けて送らない");
  assert.deepEqual(eventsOf(errors), ["notification.push_failed"]);
});

test("前の通知の返事を待つ間に日付が変わったら、前の日のお知らせの通知は、もう送らない", async (t) => {
  const { app, tab, out } = await receiving(t);
  await book(tab);
  addMember(app, { id: "m1", email: "b@example.jp", phoneNumber: null });
  const phone = app.browser();
  await signIn(app, phone, "b@example.jp");
  await phone.post("/push", { token: OTHER });
  await add(app, 10, 11, { customer: { name: "鈴木 花子", phone: "09000001000", email: "b@example.jp" } });
  await app.settle();
  t.mock.timers.setTime(timeOf("2026-12-24", h(24)).getTime() - 2000);
  const answered = Promise.withResolvers<void>();
  out.expo = async (messages) => {
    await answered.promise;
    return answer()(messages, null);
  };
  const before = app.mails().length;
  const sending = everyMinute(app);
  await until(() => app.mails().length > before + 1 && out.sent.length > 0);
  assert.equal(app.mails().length - before, 2, "メールは、日付が変わる前に送っている");
  t.mock.timers.setTime(timeOf("2026-12-25", h(0)).getTime() + 1000);
  answered.resolve();
  await sending;
  assert.equal(new Set(out.sent.map(({ to }) => to === OTHER)).size, 1, "通知は、先の 1 人だけ");
});

/** 会員 u1（tab）と、もう 1 人の会員 b@example.jp（phone。1 台で受け取る）が、イベントに申し込んだところ */
async function twoEntered(t: TestContext) {
  const o = await receiving(t);
  const { app, tab, id } = o;
  await enter(tab, entryOf(id));
  addMember(app, { id: "m1", email: "b@example.jp", phoneNumber: null });
  const phone = app.browser();
  await signIn(app, phone, "b@example.jp");
  await phone.post("/push", { token: OTHER });
  await enter(phone, entryOf(id));
  await app.settle();
  return { ...o, phone };
}

test("ある会員のスマホを読めなくても、ほかの会員の通知は送り、メールは 2 人に届く。読めなかった会員の通知は、送り直さない", async (t) => {
  const { app, staff, id, out } = await twoEntered(t);
  const errors = t.mock.method(console, "error", () => {});
  const mails = app.mails().length;
  let failed = "";
  app.hook.before = (sql) => {
    if (failed || !sql.includes('JOIN "pushDevice"')) return;
    failed = sql;
    throw new Error("D1_ERROR: Network connection lost.");
  };
  await press(staff, `${EVENTS}/${id}/cancel`, "中止する");
  await app.settle();
  assert.ok(failed);
  // どちらの会員が先かは、決まっていない
  const sent = out.sent.map(({ to }) => to).toSorted();
  assert.deepEqual(sent, sent.includes(OTHER) ? [OTHER] : [PHONE, TABLET]);
  assert.equal(app.mails().length - mails, 2);
  assert.deepEqual(eventsOf(errors), ["push.read_failed"], "Expo の失敗（notification.push_failed）と見分けられる");
  assert.doesNotMatch(linesOf(errors).join(), /ExponentPushToken|D1_ERROR|u1|m1|@/, "だれの、どの誤りかは残さない");
  t.mock.timers.tick(MINUTE);
  await everyMinute(app);
  assert.equal(out.sent.length, sent.length);
});

test("ある会員の通知が、まとめて断られても、ほかの会員の通知は送る", async (t) => {
  const { app, staff, id, out } = await twoEntered(t);
  const errors = t.mock.method(console, "error", () => {});
  // ほかのアプリの番号が混じっているときなどの、Expo の返事
  out.expo = async () => Response.json({ errors: [{ code: "PUSH_TOO_MANY_EXPERIENCE_IDS" }] }, { status: 400 });
  await press(staff, `${EVENTS}/${id}/cancel`, "中止する");
  await app.settle();
  assert.deepEqual(out.sent.map(({ to }) => to).toSorted(), [PHONE, TABLET, OTHER].toSorted());
  assert.deepEqual(eventsOf(errors), ["notification.push_failed"]);
});

test("前の通知の返事を待つ間に、同じスマホを別の会員が使い始めたら、前の会員の通知は届かない", {
  timeout: 20_000,
}, async (t) => {
  const { app, tab, phone, staff, id, out } = await twoEntered(t);
  const answered = Promise.withResolvers<void>();
  out.expo = async (messages) => {
    await answered.promise;
    return answer()(messages, null);
  };
  await app.answerOnly(() => press(staff, `${EVENTS}/${id}/cancel`, "中止する"));
  const sending = app.settle();
  await until(() => out.sent.length > 0);
  const isSent = (token: string) => out.sent.some(({ to }) => to === token);
  // どちらの会員が先かは、決まっていない。順番を待っている会員のスマホを、別の会員が使い始める
  const [used, token] = isSent(OTHER) ? [tab, PHONE] : [phone, OTHER];
  assert.deepEqual([isSent(PHONE), isSent(OTHER)], [token === OTHER, token === PHONE]);
  await used.post("/logout");
  addMember(app, { id: "m2", email: "c@example.jp", phoneNumber: null });
  t.mock.timers.tick(MINUTE);
  await signIn(app, used, "c@example.jp");
  await used.post("/push", { token });
  answered.resolve();
  await sending;
  assert.equal(isSent(token), false);
});

test("メールを送り直しても、通知は 2 回届かない", async (t) => {
  const o = await receiving(t);
  const { app, tab, out } = o;
  const booked = await book(tab);
  t.mock.method(console, "error", () => {});
  app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "no-reply@example.jp" };
  out.mailpit = async () => new Response("", { status: 500 });
  await move(o, booked, 10);
  assert.deepEqual([out.mailed.length, out.sent.length], [1, 2]);
  out.mailpit = async () => new Response();
  t.mock.timers.tick(MINUTE);
  await everyMinute(app);
  assert.deepEqual([out.mailed.length, out.sent.length, rows(app, "mailOutbox", "id")], [2, 2, []]);
});

test("もう届かないスマホだけを、送る相手から外す。ほかの理由で送れなかったら、そのことをログに残し、次も送る", async (t) => {
  const o = await receiving(t);
  const { app, tab, out } = o;
  const booked = await book(tab);
  const errors = t.mock.method(console, "error", () => {});
  out.expo = answer({ [PHONE]: "DeviceNotRegistered", [TABLET]: "InvalidCredentials" });
  await move(o, booked, 10);
  assert.deepEqual(devices(app), [TABLET]);
  assert.deepEqual(eventsOf(errors), ["notification.push_failed"]);
  out.expo = answer({ [TABLET]: "DeviceNotRegistered" });
  await move(o, booked, 11, 2);
  assert.deepEqual([devices(app), errors.mock.callCount()], [[], 1]);
  await move(o, booked, 12, 3);
  assert.deepEqual(
    out.sent.map(({ to }) => to),
    [PHONE, TABLET, TABLET],
  );
});

test("送るのは、メールの宛先のアドレスを確かめた会員の、期限の切れていないログインのスマホだけ", async (t) => {
  const o = await receiving(t);
  const { app, tab, out } = o;
  addOther(app);
  const other = app.browser();
  await signIn(app, other, "jiro@example.jp");
  await other.post("/push", { token: OTHER });
  const booked = await book(tab);
  const sentTo = async (start: number, version: number) => {
    out.sent = [];
    await move(o, booked, start, version);
    return out.sent.map(({ to }) => to).toSorted();
  };
  assert.deepEqual(await sentTo(10, 1), [PHONE, TABLET], "ほかの会員には送らない");
  app.db
    .prepare(
      `UPDATE "session" SET "expiresAt" = ? WHERE "id" = (SELECT "sessionId" FROM "pushDevice" WHERE "token" = ?)`,
    )
    .run(new Date().toISOString(), TABLET);
  assert.deepEqual(await sentTo(11, 2), [PHONE], "期限の切れたログイン");
  app.db.exec(`UPDATE "user" SET "emailVerified" = 0 WHERE "id" = 'u1'`);
  assert.deepEqual(await sentTo(12, 3), [], "確かめていないアドレス");
  assert.equal(subjects(o).filter((subject) => subject === "予約の内容が変わりました").length, 3);
});

test("1 分ごとの処理が D1 を呼ぶ回数は、送れるだけのお知らせを送り、どのスマホにも、もう届かなかったときも、50 回に収まる", async (t) => {
  const { app, out } = await receiving(t);
  app.db.exec('DELETE FROM "pushDevice"');
  const COUNT = 20;
  for (let i = 0; i < COUNT; i++) {
    const [userId, email] = [`m${i}`, `m${i}@example.com`];
    addMember(app, { id: userId, email, phoneNumber: null });
    const { db } = app;
    db.prepare(
      `INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?1, ?2, ?1, '', '', ?1)`,
    ).run(userId, "2027-01-31T00:00:00.000Z");
    db.prepare('INSERT INTO "pushDevice" ("sessionId", "token") VALUES (?, ?)').run(userId, `ExponentPushToken[${i}]`);
    const customer = { name: "山田 太郎", phone: `0900000${1000 + i}`, email };
    await add(app, 10 + (i % 10), 11 + (i % 10), { courtId: i < 10 ? "A" : "B", customer });
  }
  t.mock.timers.setTime(timeOf("2026-12-24", h(18)).getTime());
  out.expo = async (messages) => answer({ [messages[0]?.to ?? ""]: "DeviceNotRegistered" })(messages, null);
  let count = 0;
  app.hook.before = () => {
    count++;
  };
  await everyMinute(app);
  assert.deepEqual([out.sent.length, devices(app).length], [15, COUNT - 15]);
  assert.ok(count <= 50, `${count} 回`);
});

test("設定が console なら、送る代わりに、ログに [push] の行を 1 つ出す。スマホの番号は出さない。設定が無いか、受け取るスマホが無ければ、何もしない", async (t) => {
  const o = await receiving(t);
  const { app, tab, out } = o;
  const booked = await book(tab);
  const lines = () => app.printed.filter((line) => line.startsWith("[push]"));
  app.bindings.config.push = "off";
  await move(o, booked, 10);
  assert.deepEqual(lines(), []);
  app.bindings.config.push = "console";
  await move(o, booked, 11, 2);
  const body = `うみ・Aコート\n2026年12月25日（金） 11:00〜13:00`;
  assert.deepEqual(lines(), [
    `[push] ${JSON.stringify({ title: "予約の内容が変わりました", body, path: "/reservations" })}`,
  ]);
  assert.deepEqual([out.sent, devices(app)], [[], [PHONE, TABLET]]);
  app.db.exec('DELETE FROM "pushDevice"');
  await move(o, booked, 12, 3);
  assert.equal(lines().length, 1);
});
